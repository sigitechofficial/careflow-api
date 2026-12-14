import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { VisitPlanStatus, VisitPlanStatusEventType } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { AuditLogsService } from '../audit-logs/audit-logs.service';
import { AuditModule } from '../audit-logs/enums/audit-module.enum';
import { AuditAction } from '../audit-logs/enums/audit-action.enum';
import type { RequestAuditMeta } from '../common/utils/request-audit-meta.util';
import type { RequestUser } from '../common/decorators/current-user.decorator';
import { operationalTodayIso } from '../common/utils/operational-day.util';
import { ScheduleLifecycleImpactService } from '../schedule-lifecycle-impact/schedule-lifecycle-impact.service';
import { OrganisationGeneralSettingsService } from '../organisation-general-settings/organisation-general-settings.service';
import { CarePolicyService } from '../care-policies/care-policy.service';
import {
  hasLeftCare,
  leftCareFromDay,
  statusChangeLeftCare,
  type LeftCareVisitsRule,
} from './service-user-left-care.util';

const OPEN_PLAN_STATUSES: VisitPlanStatus[] = [
  VisitPlanStatus.ACTIVE,
  VisitPlanStatus.SUSPENDED,
  VisitPlanStatus.DRAFT,
];

export type LeftCareImpact = {
  /** Deceased, Discharged or Inactive. */
  leftCare: boolean;
  statusCode: string | null;
  statusName: string | null;
  /** First day whose visits would be cancelled (YYYY-MM-DD, organisation day). */
  fromDate: string;
  futureVisits: number;
  /** More visits than the preview counts. */
  truncated: boolean;
  openPlans: number;
  rule: LeftCareVisitsRule;
};

export type LeftCareResult = {
  fromDate: string;
  visitsCancelled: number;
  plansEnded: number;
};

/**
 * SU-1: when a person stops receiving care (Deceased, Discharged, Inactive), their future visits
 * are cancelled (carers told) and their visit plans end, so nobody is sent to them. Settings ›
 * Care policies › "When a person stops receiving care" (SERVICE_USER_LEFT_CARE_VISITS): do it
 * automatically, ask the office (the profile shows what would be cancelled), or leave the rota.
 */
@Injectable()
export class ServiceUserLeftCareService {
  private readonly logger = new Logger(ServiceUserLeftCareService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditLogsService,
    private readonly scheduleImpact: ScheduleLifecycleImpactService,
    private readonly orgSettings: OrganisationGeneralSettingsService,
    @Optional() private readonly carePolicies?: CarePolicyService,
  ) {}

  async rule(): Promise<LeftCareVisitsRule> {
    if (!this.carePolicies) return 'ASK';
    const v = await this.carePolicies.value<string>(
      'SERVICE_USER_LEFT_CARE_VISITS',
    );
    return v === 'AUTO' || v === 'LEAVE' ? v : 'ASK';
  }

  private async person(id: string) {
    const su = await this.prisma.serviceUser.findFirst({
      where: { id, deletedAt: null },
      select: {
        id: true,
        firstName: true,
        lastName: true,
        dateOfDeath: true,
        status: { select: { code: true, name: true } },
      },
    });
    if (!su) throw new NotFoundException('Service user not found');
    return su;
  }

  private async fromDay(
    su: Awaited<ReturnType<ServiceUserLeftCareService['person']>>,
    requested?: string | null,
  ): Promise<string> {
    const timeZone = await this.orgSettings.getOperationalTimezone();
    try {
      return leftCareFromDay({
        requested,
        statusCode: su.status?.code,
        dateOfDeathDay: su.dateOfDeath
          ? operationalTodayIso(su.dateOfDeath, timeZone)
          : null,
        todayDay: operationalTodayIso(new Date(), timeZone),
      });
    } catch (e) {
      throw new BadRequestException(
        e instanceof Error ? e.message : 'Invalid date',
      );
    }
  }

  private openPlansWhere(serviceUserId: string, fromDay: string) {
    const from = new Date(`${fromDay}T00:00:00.000Z`);
    return {
      serviceUserId,
      status: { in: OPEN_PLAN_STATUSES },
      OR: [{ effectiveTo: null }, { effectiveTo: { gt: from } }],
    };
  }

  /** What would be cancelled and ended from `fromDate` (default: day of death, else today). */
  async impact(
    serviceUserId: string,
    fromDate?: string | null,
  ): Promise<LeftCareImpact> {
    const su = await this.person(serviceUserId);
    const from = await this.fromDay(su, fromDate);
    const [preview, openPlans, rule] = await Promise.all([
      this.scheduleImpact.previewCancelServiceUserJobsInRange({
        serviceUserId,
        fromDate: new Date(`${from}T00:00:00.000Z`),
        toDate: null,
      }),
      this.prisma.serviceUserVisitPlan.count({
        where: this.openPlansWhere(serviceUserId, from),
      }),
      this.rule(),
    ]);
    return {
      leftCare: hasLeftCare(su.status?.code),
      statusCode: su.status?.code ?? null,
      statusName: su.status?.name ?? null,
      fromDate: from,
      futureVisits: preview.jobsCancelled,
      truncated: Boolean(preview.truncated),
      openPlans,
      rule,
    };
  }

  /** Cancel the person's visits from `fromDate` (carers told) and end their open visit plans. */
  async apply(
    actor: RequestUser,
    serviceUserId: string,
    fromDate?: string | null,
    meta?: RequestAuditMeta,
  ): Promise<LeftCareResult> {
    const su = await this.person(serviceUserId);
    if (!hasLeftCare(su.status?.code)) {
      throw new BadRequestException(
        'This person still receives care. Change their status to Deceased, Discharged or Inactive first.',
      );
    }
    const from = await this.fromDay(su, fromDate);
    const fromLabel = new Date(`${from}T00:00:00.000Z`);
    const reason = `${su.firstName} ${su.lastName} is ${su.status?.name ?? 'no longer receiving care'}`;

    const visits = await this.scheduleImpact.cancelServiceUserJobsInRange(
      actor.id,
      {
        serviceUserId,
        fromDate: fromLabel,
        toDate: null,
        reason,
        source: 'service_user_left_care',
      },
      meta,
    );

    const plans = await this.prisma.serviceUserVisitPlan.findMany({
      where: this.openPlansWhere(serviceUserId, from),
      select: { id: true, effectiveFrom: true },
    });
    for (const plan of plans) {
      // A plan that had not started yet ends on its own start day.
      const effectiveTo =
        plan.effectiveFrom > fromLabel ? plan.effectiveFrom : fromLabel;
      await this.prisma.$transaction(async (tx) => {
        await tx.serviceUserVisitPlan.update({
          where: { id: plan.id },
          data: {
            status: VisitPlanStatus.ENDED,
            effectiveTo,
            updatedById: actor.id,
            suspendedAt: null,
            suspendedById: null,
          },
        });
        await tx.visitPlanStatusEvent.create({
          data: {
            visitPlanId: plan.id,
            eventType: VisitPlanStatusEventType.ENDED,
            reason,
            effectiveTo,
            cancelFutureVisits: true,
            createdById: actor.id,
          },
        });
        await this.audit.logAudit({
          tx,
          userId: actor.id,
          module: AuditModule.SERVICE_USER,
          action: AuditAction.SERVICE_USER_VISIT_PLAN_ENDED,
          recordType: 'ServiceUserVisitPlan',
          recordId: plan.id,
          metadata: {
            serviceUserId,
            reason,
            effectiveTo: effectiveTo.toISOString(),
            source: 'service_user_left_care',
          },
          ipAddress: meta?.ipAddress ?? undefined,
          userAgent: meta?.userAgent ?? undefined,
        });
      });
    }

    return {
      fromDate: from,
      visitsCancelled: visits.jobsCancelled,
      plansEnded: plans.length,
    };
  }

  /**
   * After a status change: if the person has just left care, follow the setting. Never fails the
   * status change (it is already saved); the office sees what is left on the profile.
   */
  async afterStatusChange(
    actor: RequestUser,
    serviceUserId: string,
    codeBefore: string | null,
    meta?: RequestAuditMeta,
  ): Promise<{
    applied: LeftCareResult | null;
    impact: LeftCareImpact | null;
  } | null> {
    try {
      const su = await this.person(serviceUserId);
      if (!statusChangeLeftCare(codeBefore, su.status?.code)) return null;
      const rule = await this.rule();
      if (rule === 'LEAVE') return null;
      if (rule === 'AUTO') {
        return {
          applied: await this.apply(actor, serviceUserId, null, meta),
          impact: null,
        };
      }
      return { applied: null, impact: await this.impact(serviceUserId) };
    } catch (e) {
      this.logger.warn(
        `Future visits for service user ${serviceUserId} not handled: ${String(e)}`,
      );
      return null;
    }
  }
}
