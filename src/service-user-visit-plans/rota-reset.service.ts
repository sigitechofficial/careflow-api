import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { randomUUID } from 'crypto';
import {
  AllocationStatus,
  CarerVisitPushKind,
  EmployeeHoursApprovalStatus,
  Prisma,
  type ScheduledJobStatus,
  type VisitPlanStatus,
} from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { AuditLogsService } from '../audit-logs/audit-logs.service';
import { AuditModule } from '../audit-logs/enums/audit-module.enum';
import { AuditAction } from '../audit-logs/enums/audit-action.enum';
import type { RequestUser } from '../common/decorators/current-user.decorator';
import type { RequestAuditMeta } from '../common/utils/request-audit-meta.util';
import { OrganisationGeneralSettingsService } from '../organisation-general-settings/organisation-general-settings.service';
import {
  ROTA_RESET_OVERRIDE_PERMISSION,
  ROTA_RESET_REASON_MIN_LENGTH,
  type RotaResetPolicy,
} from '../organisation-general-settings/rota-reset-settings.util';
import { CarerVisitPushHook } from '../notifications/carer-visit-push.hook';
import {
  ROTA_RESET_KEPT_REASON_LABEL,
  ROTA_RESET_PLAN_KEPT_REASON_LABEL,
  rotaResetKeptReasons,
  rotaResetPlanKeptReason,
  type RotaResetKeptReason,
  type RotaResetPlanKeptReason,
} from './rota-reset.util';
import type { RotaResetDto } from './dto/rota-reset.dto';
import { isSuperAdmin } from '../common/auth/system-roles';

type Db = Prisma.TransactionClient | PrismaService;

/** Lists in the response are capped; the counts are always complete. */
const LIST_CAP = 200;

type JobRow = {
  id: string;
  jobName: string;
  status: ScheduledJobStatus;
  scheduledStartDateTime: Date;
  metadata: Prisma.JsonValue;
  planIds: string[];
  visitIds: string[];
  activeAllocations: Array<{ id: string; employeeId: string }>;
};

type Assessment = {
  removeJobs: JobRow[];
  keptJobs: Array<JobRow & { reasons: RotaResetKeptReason[] }>;
  removePlans: Array<{ id: string; status: VisitPlanStatus; effectiveFrom: Date }>;
  keptPlans: Array<{ id: string; status: VisitPlanStatus; effectiveFrom: Date; reason: RotaResetPlanKeptReason }>;
  pendingHoursApprovalIds: string[];
};

function hasPermission(user: Pick<RequestUser, 'roles' | 'roleKeys' | 'permissions'>, key: string): boolean {
  return Boolean(isSuperAdmin(user) || user.permissions?.includes(key));
}

function asRecord(v: Prisma.JsonValue): Record<string, unknown> {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

/**
 * RP-90: "Reset this person's rota" — the governed replacement for the developer wipe.
 *
 * Removes (soft delete, like deleting an extra visit before it starts) one person's future, unworked
 * visits and their carer allocations, and soft-deletes their draft or unstarted plans. It never
 * touches a visit that is in the past, inside the notice window, started, checked in, worked, priced,
 * charge-locked, on an invoice, paid or in the timebank. Needs scheduling.rota.reset and a reason;
 * while Settings > Dom Care has rota reset turned off, only a manager with
 * scheduling.rota.reset.override can go ahead, with an override reason (audited as a distinct action).
 */
@Injectable()
export class RotaResetService {
  private readonly logger = new Logger(RotaResetService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditLogsService,
    private readonly orgSettings: OrganisationGeneralSettingsService,
    @Optional() private readonly carerPush?: CarerVisitPushHook,
  ) {}

  private async serviceUserName(serviceUserId: string): Promise<string> {
    const su = await this.prisma.serviceUser.findFirst({
      where: { id: serviceUserId, deletedAt: null },
      select: { firstName: true, lastName: true, preferredName: true },
    });
    if (!su) throw new NotFoundException('Service user not found');
    return su.preferredName?.trim() || `${su.firstName} ${su.lastName}`.trim();
  }

  /** Classify every live job and plan of this person into "remove" and "keep, because…". */
  private async assess(db: Db, serviceUserId: string, now: Date, policy: RotaResetPolicy): Promise<Assessment> {
    const [jobs, plans] = await Promise.all([
      db.scheduledJob.findMany({
        where: { serviceUserId, deletedAt: null },
        orderBy: { scheduledStartDateTime: 'asc' },
        select: {
          id: true,
          jobName: true,
          status: true,
          scheduledStartDateTime: true,
          metadata: true,
          visits: {
            where: { deletedAt: null },
            select: {
              id: true,
              status: true,
              actualStartDateTime: true,
              actualEndDateTime: true,
              visitPlanSlot: { select: { visitPlanId: true } },
            },
          },
          allocations: {
            where: { deletedAt: null, isActive: true },
            select: { id: true, employeeId: true },
          },
          cancellation: {
            select: { includedInInvoiceRunId: true, _count: { select: { invoiceLines: true } } },
          },
          _count: {
            select: {
              attendanceEvents: true,
              visitTaskCompletions: true,
              actions: true,
              voiceNotes: true,
              careConsents: true,
              timebankEntries: true,
            },
          },
        },
      }),
      db.serviceUserVisitPlan.findMany({
        where: { serviceUserId, deletedAt: null },
        select: { id: true, status: true, effectiveFrom: true },
        orderBy: { effectiveFrom: 'asc' },
      }),
    ]);

    const reconciliations = jobs.length
      ? await db.visitReconciliation.findMany({
          where: { scheduledJobId: { in: jobs.map((j) => j.id) } },
          select: {
            scheduledJobId: true,
            chargeLockedByInvoiceRunId: true,
            includedInInvoiceRunId: true,
            includedInPayrollRunId: true,
            paidByUkPayrollRunId: true,
          },
        })
      : [];
    const recByJob = new Map<string, typeof reconciliations>();
    for (const r of reconciliations) {
      const list = recByJob.get(r.scheduledJobId) ?? [];
      list.push(r);
      recByJob.set(r.scheduledJobId, list);
    }

    const removeJobs: JobRow[] = [];
    const keptJobs: Assessment['keptJobs'] = [];
    for (const j of jobs) {
      const row: JobRow = {
        id: j.id,
        jobName: j.jobName,
        status: j.status,
        scheduledStartDateTime: j.scheduledStartDateTime,
        metadata: j.metadata,
        planIds: [...new Set(j.visits.map((v) => v.visitPlanSlot?.visitPlanId).filter((x): x is string => !!x))],
        visitIds: j.visits.map((v) => v.id),
        activeAllocations: j.allocations,
      };
      const reasons = rotaResetKeptReasons(
        {
          id: j.id,
          status: j.status,
          scheduledStartDateTime: j.scheduledStartDateTime,
          visits: j.visits,
          attendanceEvents: j._count.attendanceEvents,
          careRecords: j._count.visitTaskCompletions + j._count.actions + j._count.voiceNotes + j._count.careConsents,
          timebankEntries: j._count.timebankEntries,
          reconciliations: recByJob.get(j.id) ?? [],
          cancellationOnInvoice: Boolean(
            j.cancellation && (j.cancellation.includedInInvoiceRunId || j.cancellation._count.invoiceLines > 0),
          ),
        },
        now,
        policy.noticeHours,
      );
      if (reasons.length) keptJobs.push({ ...row, reasons });
      else removeJobs.push(row);
    }

    const planIdsWithKeptVisits = new Set(keptJobs.flatMap((j) => j.planIds));
    const removePlans: Assessment['removePlans'] = [];
    const keptPlans: Assessment['keptPlans'] = [];
    for (const p of plans) {
      const reason = rotaResetPlanKeptReason(p, now, planIdsWithKeptVisits);
      if (reason) keptPlans.push({ ...p, reason });
      else removePlans.push(p);
    }

    const pendingHoursApprovalIds = removePlans.length
      ? (
          await db.employeeHoursApproval.findMany({
            where: {
              serviceUserId,
              status: EmployeeHoursApprovalStatus.PENDING,
              visitPlanId: { in: removePlans.map((p) => p.id) },
            },
            select: { id: true },
          })
        ).map((a) => a.id)
      : [];

    return { removeJobs, keptJobs, removePlans, keptPlans, pendingHoursApprovalIds };
  }

  private summarise(a: Assessment) {
    const byReason = new Map<RotaResetKeptReason, number>();
    for (const j of a.keptJobs) for (const r of j.reasons) byReason.set(r, (byReason.get(r) ?? 0) + 1);
    return {
      remove: {
        visits: a.removeJobs.reduce((n, j) => n + j.visitIds.length, 0),
        jobs: a.removeJobs.length,
        allocations: a.removeJobs.reduce((n, j) => n + j.activeAllocations.length, 0),
        plans: a.removePlans.length,
        pendingHoursApprovals: a.pendingHoursApprovalIds.length,
        items: a.removeJobs.slice(0, LIST_CAP).map((j) => ({
          scheduledJobId: j.id,
          jobName: j.jobName,
          start: j.scheduledStartDateTime.toISOString(),
          status: j.status,
          carers: j.activeAllocations.length,
        })),
        plansRemoved: a.removePlans.map((p) => ({
          planId: p.id,
          status: p.status,
          effectiveFrom: p.effectiveFrom.toISOString(),
        })),
      },
      kept: {
        visits: a.keptJobs.length,
        byReason: [...byReason.entries()].map(([code, count]) => ({
          code,
          label: ROTA_RESET_KEPT_REASON_LABEL[code],
          count,
        })),
        items: a.keptJobs.slice(0, LIST_CAP).map((j) => ({
          scheduledJobId: j.id,
          jobName: j.jobName,
          start: j.scheduledStartDateTime.toISOString(),
          status: j.status,
          reasons: j.reasons,
        })),
        plans: a.keptPlans.map((p) => ({
          planId: p.id,
          status: p.status,
          effectiveFrom: p.effectiveFrom.toISOString(),
          reason: p.reason,
          label: ROTA_RESET_PLAN_KEPT_REASON_LABEL[p.reason],
        })),
      },
      listsCapped: a.removeJobs.length > LIST_CAP || a.keptJobs.length > LIST_CAP,
    };
  }

  /** What a reset would remove and keep right now, and whether this person may run it. Changes nothing. */
  async preview(user: RequestUser, serviceUserId: string) {
    const name = await this.serviceUserName(serviceUserId);
    const policy = await this.orgSettings.getRotaResetPolicy();
    const now = new Date();
    const a = await this.assess(this.prisma, serviceUserId, now, policy);
    const canOverride = hasPermission(user, ROTA_RESET_OVERRIDE_PERMISSION);
    return {
      data: {
        serviceUserId,
        serviceUserName: name,
        asOf: now.toISOString(),
        setting: policy,
        requiresOverride: !policy.enabled,
        canOverride,
        canReset: policy.enabled || canOverride,
        reasonMinLength: ROTA_RESET_REASON_MIN_LENGTH,
        ...this.summarise(a),
      },
    };
  }

  async reset(user: RequestUser, serviceUserId: string, dto: RotaResetDto, meta?: RequestAuditMeta) {
    const reason = dto.reason?.trim() ?? '';
    if (reason.length < ROTA_RESET_REASON_MIN_LENGTH) {
      throw new BadRequestException(
        `Give a reason of at least ${ROTA_RESET_REASON_MIN_LENGTH} characters for resetting this person's rota`,
      );
    }
    const policy = await this.orgSettings.getRotaResetPolicy();
    const overrideReason = dto.overrideReason?.trim() ?? '';
    const override = !policy.enabled;
    if (override) {
      const canOverride = hasPermission(user, ROTA_RESET_OVERRIDE_PERMISSION);
      if (!overrideReason) {
        throw new ForbiddenException({
          code: 'ROTA_RESET_DISABLED',
          message: canOverride
            ? 'Rota reset is turned off in Settings > Dom Care. As a manager you can still reset by giving an override reason.'
            : 'Rota reset is turned off in Settings > Dom Care. Ask a manager, or someone who can edit General settings.',
          canOverride,
        });
      }
      if (!canOverride) {
        throw new ForbiddenException({
          code: 'ROTA_RESET_OVERRIDE_NOT_ALLOWED',
          message: `Rota reset is turned off in Settings > Dom Care, and only a manager with ${ROTA_RESET_OVERRIDE_PERMISSION} can override it`,
          canOverride: false,
        });
      }
      if (overrideReason.length < ROTA_RESET_REASON_MIN_LENGTH) {
        throw new BadRequestException(
          `Give an override reason of at least ${ROTA_RESET_REASON_MIN_LENGTH} characters`,
        );
      }
    }

    const name = await this.serviceUserName(serviceUserId);
    const resetId = randomUUID();
    const now = new Date();
    const unallocationReason = `Rota reset: ${reason}`.slice(0, 500);

    const { assessment, summary } = await this.prisma.$transaction(
      async (tx) => {
        // Hold this person's live jobs and plans so a check-in, pricing or plan change cannot slip in
        // between deciding what is safe to remove and removing it.
        await tx.$queryRaw`SELECT "id" FROM "scheduling"."ScheduledJob" WHERE "serviceUserId" = ${serviceUserId}::uuid AND "deletedAt" IS NULL FOR UPDATE`;
        await tx.$queryRaw`SELECT "id" FROM "service_users"."ServiceUserVisitPlan" WHERE "serviceUserId" = ${serviceUserId}::uuid AND "deletedAt" IS NULL FOR UPDATE`;

        const a = await this.assess(tx, serviceUserId, now, policy);
        const jobIds = a.removeJobs.map((j) => j.id);

        if (jobIds.length) {
          await tx.jobAllocation.updateMany({
            where: { scheduledJobId: { in: jobIds }, deletedAt: null, isActive: true },
            data: {
              status: AllocationStatus.UNALLOCATED,
              isActive: false,
              isLeadCarer: false,
              unallocatedAt: now,
              unallocatedById: user.id,
              unallocationReason,
            },
          });
          await tx.scheduledVisit.updateMany({
            where: { scheduledJobId: { in: jobIds }, deletedAt: null },
            data: { deletedAt: now, deletedById: user.id, isActive: false, updatedById: user.id },
          });
          for (const j of a.removeJobs) {
            await tx.scheduledJob.update({
              where: { id: j.id },
              data: {
                deletedAt: now,
                deletedById: user.id,
                isActive: false,
                updatedById: user.id,
                metadata: {
                  ...asRecord(j.metadata),
                  rotaReset: { resetId, at: now.toISOString(), byUserId: user.id, reason, override },
                } as Prisma.InputJsonValue,
              },
            });
          }
        }

        if (a.removePlans.length) {
          await tx.serviceUserVisitPlan.updateMany({
            where: { id: { in: a.removePlans.map((p) => p.id) }, deletedAt: null },
            data: { deletedAt: now, isActive: false, updatedById: user.id },
          });
        }
        if (a.pendingHoursApprovalIds.length) {
          await tx.employeeHoursApproval.updateMany({
            where: { id: { in: a.pendingHoursApprovalIds }, status: EmployeeHoursApprovalStatus.PENDING },
            data: {
              status: EmployeeHoursApprovalStatus.CANCELLED,
              decidedById: user.id,
              decidedAt: now,
              decisionNotes: `Visit plan removed by rota reset: ${reason}`,
            },
          });
        }

        // The plan's own history shows the reset too (Versions & audit).
        const removedByPlan = new Map<string, number>();
        for (const j of a.removeJobs) for (const p of j.planIds) removedByPlan.set(p, (removedByPlan.get(p) ?? 0) + 1);
        for (const p of a.removePlans) if (!removedByPlan.has(p.id)) removedByPlan.set(p.id, 0);
        for (const [planId, visits] of removedByPlan) {
          const planRemoved = a.removePlans.some((p) => p.id === planId);
          await tx.visitPlanAmendment.create({
            data: {
              visitPlanId: planId,
              reason: `Rota reset${override ? ' (manager override)' : ''}: ${visits} future visit${visits === 1 ? '' : 's'} removed${planRemoved ? ' and this draft or unstarted plan removed' : ''} — ${reason}`,
              snapshotBefore: {} as Prisma.InputJsonValue,
              snapshotAfter: { rotaReset: { resetId, visitsRemoved: visits, planRemoved, override } } as Prisma.InputJsonValue,
              amendedById: user.id,
            },
          });
        }

        const s = this.summarise(a);
        await this.audit.logAudit({
          tx,
          userId: user.id,
          module: AuditModule.SCHEDULING,
          action: override ? AuditAction.SERVICE_USER_ROTA_RESET_BY_OVERRIDE : AuditAction.SERVICE_USER_ROTA_RESET,
          recordType: 'ServiceUser',
          recordId: serviceUserId,
          description: override
            ? `Rota reset by override for ${name}: ${s.remove.visits} future visit(s) and ${s.remove.plans} plan(s) removed, ${s.kept.visits} visit(s) kept`
            : `Rota reset for ${name}: ${s.remove.visits} future visit(s) and ${s.remove.plans} plan(s) removed, ${s.kept.visits} visit(s) kept`,
          newValues: {
            removed: {
              visits: s.remove.visits,
              jobs: s.remove.jobs,
              allocations: s.remove.allocations,
              plans: s.remove.plans,
              pendingHoursApprovals: s.remove.pendingHoursApprovals,
            },
            kept: { visits: s.kept.visits, byReason: s.kept.byReason.map(({ code, count }) => ({ code, count })) },
          },
          metadata: {
            resetId,
            serviceUserId,
            serviceUserName: name,
            reason,
            override,
            overrideReason: override ? overrideReason : null,
            setting: policy,
            removedScheduledJobIds: jobIds,
            removedPlanIds: a.removePlans.map((p) => p.id),
            keptScheduledJobIds: a.keptJobs.map((j) => j.id),
          },
          ipAddress: meta?.ipAddress,
          userAgent: meta?.userAgent,
        });
        return { assessment: a, summary: s };
      },
      { timeout: 60_000 },
    );

    this.notifyCarers(assessment.removeJobs, serviceUserId);

    return {
      message: `${override ? 'Rota reset by override' : 'Rota reset'} for ${name}: ${summary.remove.visits} future visit${summary.remove.visits === 1 ? '' : 's'} removed, ${summary.kept.visits} kept`,
      data: {
        resetId,
        serviceUserId,
        serviceUserName: name,
        override,
        setting: policy,
        removed: summary.remove,
        kept: summary.kept,
        listsCapped: summary.listsCapped,
      },
    };
  }

  /** Same "Visit removed" push carers get when an extra visit is deleted. */
  private notifyCarers(jobs: JobRow[], serviceUserId: string) {
    if (!this.carerPush) return;
    for (const j of jobs) {
      const employeeIds = [...new Set(j.activeAllocations.map((a) => a.employeeId))];
      if (!employeeIds.length) continue;
      try {
        this.carerPush.notify({
          employeeIds,
          kind: CarerVisitPushKind.VISIT_REMOVED,
          title: 'Visit removed',
          body: `"${j.jobName}" has been removed from your rota.`,
          scheduledJobId: j.id,
          serviceUserId,
        });
      } catch (err) {
        this.logger.warn(`Rota reset push failed for job ${j.id}: ${(err as Error).message}`);
      }
    }
  }
}
