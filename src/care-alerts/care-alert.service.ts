import { CarePolicyService } from '../care-policies/care-policy.service';
import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import {
  EcmAuditEventType,
  EcmExceptionKind,
  EcmExceptionLifecycle,
  NotificationModule,
  NotificationSeverity,
  NotificationType,
  Prisma,
} from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';
import { resolveManagerUserIds } from '../notifications/resolve-manager-recipients';
import {
  EcmAlertService,
  OFFICE_ALERT_ROLE_KEYS,
} from '../ecm/ecm-alert.service';
import { EcmAuditService } from '../ecm/ecm-audit.service';
import { resolveSlaTargets } from '../ecm/ecm-sla.util';
import {
  type CareAlertKind,
  type CareAlertRouteResolver,
  type CarerAction,
  criticalityForTier,
  DefaultCareAlertRouteResolver,
} from './care-alert-policy';

export const CARE_ALERT_ROUTE_RESOLVER = Symbol('CARE_ALERT_ROUTE_RESOLVER');

const OPEN_LIFECYCLES: EcmExceptionLifecycle[] = [
  EcmExceptionLifecycle.DETECTED,
  EcmExceptionLifecycle.ALERT_GENERATED,
  EcmExceptionLifecycle.ASSIGNED,
  EcmExceptionLifecycle.ACKNOWLEDGED,
  EcmExceptionLifecycle.INVESTIGATING,
  EcmExceptionLifecycle.ACTION_TAKEN,
];

export type RaiseCareAlertInput = {
  kind: CareAlertKind;
  serviceUserId: string;
  /** Visit-bound alerts also appear on the ECM live board and exception queue. */
  scheduledJobId?: string | null;
  /** The record that caused it (observation, body-map record, handover…). */
  sourceType: string;
  sourceId: string;
  /** Leads with what happened: "Critical reading: SpO2 88 %". */
  title: string;
  detail: string;
  employeeId?: string | null;
  employeeName?: string | null;
  /** Extra context kept on the alert for the office (values, thresholds…). */
  context?: Record<string, unknown>;
};

export type CareAlertResult = {
  /** True only when at least one office user was actually notified, or the alert is on the board. */
  officeAlerted: boolean;
  alertId: string | null;
  tier: string;
  channels: string[];
  carerAction: CarerAction;
};

const NOT_RAISED = (
  carerAction: CarerAction,
  tier: string,
): CareAlertResult => ({
  officeAlerted: false,
  alertId: null,
  tier,
  channels: [],
  carerAction,
});

/**
 * One way for a care event to reach the office (RC4). Before this, only ECM attendance,
 * medicines and incidents could alert anyone, each with its own hook; critical
 * observations, NEWS2 scores, body-map safeguarding and urgent handovers reached no one
 * (OB1, OB2, BM4, OB10).
 *
 * The route (urgent / bell / digest / none, carer action, popup) comes from policy.
 * Visit-bound alerts become ECM exceptions, so they share the board, the queue, SLA
 * timers and the lifecycle (acknowledge, resolve, "Handled by X"). Alerts outside a
 * visit go straight to the branch's office users as notifications.
 *
 * Never throws: a failure is logged and reported back as `officeAlerted: false`, so the
 * caller (and the carer) is never told the office knows when it doesn't.
 */
@Injectable()
export class CareAlertService {
  private readonly logger = new Logger(CareAlertService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly ecmAlerts: EcmAlertService,
    private readonly ecmAudit: EcmAuditService,
    @Optional() private readonly notifications?: NotificationsService,
    @Optional()
    @Inject(CARE_ALERT_ROUTE_RESOLVER)
    private readonly routes: CareAlertRouteResolver = new DefaultCareAlertRouteResolver(),
    /** A10 / D19: response targets from the organisation's alert settings. */
    @Optional() private readonly slaSource?: CarePolicyService,
  ) {}

  async raise(input: RaiseCareAlertInput): Promise<CareAlertResult> {
    let carerAction: CarerAction = 'NONE';
    let tier = 'NONE';
    try {
      const su = await this.prisma.serviceUser.findFirst({
        where: { id: input.serviceUserId },
        select: {
          locationId: true,
          firstName: true,
          lastName: true,
          preferredName: true,
        },
      });
      if (!su) return NOT_RAISED(carerAction, tier);

      const route = await this.routes.resolve(input.kind, {
        serviceUserId: input.serviceUserId,
        locationId: su.locationId,
      });
      carerAction = route.carerAction;
      tier = route.tier;
      if (route.tier === 'NONE') return NOT_RAISED(carerAction, tier);

      const context = {
        ...(input.context ?? {}),
        sourceType: input.sourceType,
        sourceId: input.sourceId,
        employeeId: input.employeeId ?? null,
        employeeName: input.employeeName ?? null,
        carerAction: route.carerAction,
        tier: route.tier,
      };

      if (input.scheduledJobId) {
        return await this.raiseOnVisit(input, route, context);
      }
      return await this.raiseOffVisit(input, route, su, context);
    } catch (err) {
      this.logger.error(
        `Care alert ${input.kind} for ${input.sourceType} ${input.sourceId} failed: ${String(err)}`,
      );
      return NOT_RAISED(carerAction, tier);
    }
  }

  private async raiseOnVisit(
    input: RaiseCareAlertInput,
    route: { tier: string; carerAction: CarerAction; dialog: boolean },
    context: Record<string, unknown>,
  ): Promise<CareAlertResult> {
    const kind = input.kind as EcmExceptionKind;
    const jobId = input.scheduledJobId!;

    // One open alert per source record and kind (a re-save doesn't ring the office twice).
    const existing = await this.prisma.ecmException.findFirst({
      where: {
        scheduledJobId: jobId,
        kind,
        lifecycle: { in: OPEN_LIFECYCLES },
        context: { path: ['sourceId'], equals: input.sourceId },
      },
      select: { id: true },
    });
    if (existing) {
      return {
        officeAlerted: true,
        alertId: existing.id,
        tier: route.tier,
        channels: ['board'],
        carerAction: route.carerAction,
      };
    }

    const criticality = criticalityForTier(route.tier as never);
    const sla = await resolveSlaTargets(this.slaSource, criticality, {
      scheduledJobId: input.scheduledJobId ?? null,
      serviceUserId: input.serviceUserId,
    });
    const job = await this.prisma.scheduledJob.findFirst({
      where: { id: jobId },
      select: { ecmEvaluation: { select: { id: true } } },
    });
    const exception = await this.prisma.ecmException.create({
      data: {
        scheduledJobId: jobId,
        ecmVisitEvaluationId: job?.ecmEvaluation?.id ?? null,
        kind,
        lifecycle: EcmExceptionLifecycle.DETECTED,
        title: input.title,
        detail: input.detail,
        context: context as Prisma.InputJsonValue,
        responseTargetMinutes: sla.responseTargetMinutes,
        escalationDeadlineAt:
          sla.escalationMinutes > 0
            ? new Date(Date.now() + sla.escalationMinutes * 60_000)
            : new Date(),
      },
    });
    await this.ecmAudit.append({
      eventType: EcmAuditEventType.EXCEPTION_DETECTED,
      scheduledJobId: jobId,
      ecmExceptionId: exception.id,
      actorUserId: null,
      summary: input.title,
      detail: { kind, sourceType: input.sourceType, sourceId: input.sourceId },
    });

    const notify = route.tier === 'URGENT' || route.tier === 'BELL';
    const alerted = await this.ecmAlerts.applySlaAndAlert({
      exceptionId: exception.id,
      criticality,
      notify,
      route: { urgent: route.tier === 'URGENT', dialog: route.dialog },
    });
    const notified = alerted?.notifiedRecipientCount ?? 0;
    return {
      // DIGEST: on the board and queue for the office, no bell. Bell / urgent: someone was notified.
      officeAlerted: notify ? notified > 0 : true,
      alertId: exception.id,
      tier: route.tier,
      channels: notify && notified > 0 ? ['board', 'bell'] : ['board'],
      carerAction: route.carerAction,
    };
  }

  private async raiseOffVisit(
    input: RaiseCareAlertInput,
    route: { tier: string; carerAction: CarerAction; dialog: boolean },
    su: {
      locationId: string | null;
      firstName: string | null;
      lastName: string | null;
      preferredName: string | null;
    },
    context: Record<string, unknown>,
  ): Promise<CareAlertResult> {
    if (route.tier === 'DIGEST' || !this.notifications) {
      // Outside a visit there is no board row; a digest-only alert is left to the digest.
      return NOT_RAISED(route.carerAction, route.tier);
    }
    const recipients = await resolveManagerUserIds(this.prisma, {
      locationId: su.locationId,
      roleKeys: OFFICE_ALERT_ROLE_KEYS,
    });
    if (!recipients.length) return NOT_RAISED(route.carerAction, route.tier);
    const name =
      su.preferredName?.trim() ||
      [su.firstName, su.lastName].filter(Boolean).join(' ') ||
      'Service user';
    const urgent = route.tier === 'URGENT';
    const notification = await this.notifications.notifyUsers({
      recipientUserIds: recipients,
      type: NotificationType.SECURITY_ALERT,
      title: `${input.title} — ${name}`,
      message: input.detail,
      module: NotificationModule.SERVICE_USER,
      severity: urgent
        ? NotificationSeverity.CRITICAL
        : NotificationSeverity.WARNING,
      recordType: input.sourceType,
      recordId: input.sourceId,
      metadata: {
        kind: input.kind,
        urgent,
        dialog: route.dialog,
        serviceUserId: input.serviceUserId,
        ...context,
      },
    });
    return {
      officeAlerted: notification.recipientCount > 0,
      alertId: notification.id,
      tier: route.tier,
      channels: ['bell'],
      carerAction: route.carerAction,
    };
  }
}
