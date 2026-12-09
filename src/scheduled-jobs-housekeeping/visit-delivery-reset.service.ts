import { EcmExceptionLifecycleService } from '../ecm/ecm-exception-lifecycle.service';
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
  EcmExceptionKind,
  EcmExceptionLifecycle,
  NotificationModule,
  NotificationSeverity,
  NotificationType,
  Prisma,
  ScheduledJobStatus,
  ScheduledVisitStatus,
  VisitReconciliationStatus,
} from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { AuditLogsService } from '../audit-logs/audit-logs.service';
import { AuditModule } from '../audit-logs/enums/audit-module.enum';
import { AuditAction } from '../audit-logs/enums/audit-action.enum';
import type { RequestUser } from '../common/decorators/current-user.decorator';
import type { RequestAuditMeta } from '../common/utils/request-audit-meta.util';
import { isSuperAdmin } from '../common/auth/system-roles';
import { OrganisationGeneralSettingsService } from '../organisation-general-settings/organisation-general-settings.service';
import {
  VISIT_RESET_OVERRIDE_PERMISSION,
  VISIT_RESET_REASON_MIN_LENGTH,
  type VisitResetPolicy,
} from '../organisation-general-settings/visit-reset-settings.util';
import { CarerVisitPushHook } from '../notifications/carer-visit-push.hook';
import { NotificationsService } from '../notifications/notifications.service';
import { resolveManagerUserIds } from '../notifications/resolve-manager-recipients';
import { formatNotificationDateTime, loadNotificationDisplay } from '../common/utils/notification-display.util';
import {
  SAFEGUARDING_MISSED_VISIT_KIND,
  VISIT_LATE_START_KIND,
  VISIT_RESET_KIND,
  ecmNotificationKind,
} from '../notifications/notification-kinds';
import {
  applyVisitDeliveryResetMetadata,
  deliveryMetadataSnapshot,
  jobHasDeliveryToReset,
} from './visit-delivery-reset.util';

type Db = Prisma.TransactionClient | PrismaService;

/** ECM alert kinds a reset resolves (SOS and welfare-on-arrival stay open: they are about people, not the delivery). */
const ECM_RESET_KINDS = [
  'LATE_ARRIVAL', 'VERY_LATE_ARRIVAL', 'EARLY_ARRIVAL', 'EARLY_DEPARTURE', 'SHORT_VISIT', 'LONG_VISIT',
  'EXCESSIVE_OVERRUN', 'POTENTIAL_MISSED', 'CONFIRMED_MISSED', 'MISSING_CHECKOUT', 'OUTSIDE_GEOFENCE',
  'LEFT_VISIT_AREA', 'MANUAL_ATTENDANCE', 'MOCK_LOCATION', 'OUTSIDE_AREA_CHECK_IN_REQUEST', 'UNABLE_TO_START',
  'NFC_TAG_MISMATCH', 'OTHER',
].map(ecmNotificationKind);

/** SOS and welfare-on-arrival alerts are safeguarding evidence: a reset never supersedes or closes them. */
const ACTIVE_ALLOCATION: AllocationStatus[] = [
  AllocationStatus.PENDING_CONFIRMATION,
  AllocationStatus.ALLOCATED,
  AllocationStatus.CONFIRMED,
];

export const SAFEGUARDING_EXCEPTION_KINDS: EcmExceptionKind[] = [EcmExceptionKind.CARER_SOS, EcmExceptionKind.WELFARE_ON_ARRIVAL];
const CLOSED_LIFECYCLES: EcmExceptionLifecycle[] = [
  EcmExceptionLifecycle.RESOLVED,
  EcmExceptionLifecycle.MANAGER_REVIEWED,
  EcmExceptionLifecycle.CLOSED,
];

/** Blocks a manager may go past with an override reason (Settings > Dom Care and safeguarding). */
export type VisitResetBlockCode = 'SETTING_OFF' | 'OUTSIDE_WINDOW' | 'OPEN_SAFEGUARDING_ALERT';
/** Never overridable: money that has left the building, or nothing to reset. */
export type VisitResetHoldCode =
  | 'CANCELLED'
  | 'NOTHING_TO_RESET'
  | 'IN_PAY_RUN'
  | 'PAY_SETTLED'
  | 'IN_INVOICE_RUN'
  | 'CHARGE_LOCKED'
  | 'RECONCILIATION_LOCKED'
  | 'TIMEBANK_INVOICED';

const HOLD_LABEL: Record<VisitResetHoldCode, string> = {
  CANCELLED: 'The visit is cancelled or called off. Reinstate it first.',
  NOTHING_TO_RESET: 'This visit has no clock-in or delivery to reset.',
  IN_PAY_RUN: 'Its carer pay is in a pay run. Remove it from that run first.',
  PAY_SETTLED: 'Its carer pay has been paid (closed payroll). It cannot be reset.',
  IN_INVOICE_RUN: 'Its charge is in an invoice run. Remove it from that run first.',
  CHARGE_LOCKED: 'Its charge is locked by an approved invoice run. It cannot be reset.',
  RECONCILIATION_LOCKED: 'Its pay and charge record is locked. It cannot be reset.',
  TIMEBANK_INVOICED: 'Time-bank hours from this visit are on an invoice. It cannot be reset.',
};

const SUPERSEDE_TABLES = [
  'attendanceEvents',
  'taskCompletions',
  'careConsents',
  'timelineEvents',
  'areaLocks',
  'checkInGrants',
  'ecmExceptions',
  'ecmNotificationEvidence',
  'lateVisitAlerts',
  'pushReceipts',
  'reconciliations',
  'verifications',
] as const;
type SupersedeTable = (typeof SUPERSEDE_TABLES)[number];
/** Rows only a delivery creates (monitoring exceptions and alerts are raised by the system without one). */
const DELIVERY_SIGNAL_TABLES: SupersedeTable[] = ['attendanceEvents', 'taskCompletions', 'careConsents', 'timelineEvents', 'reconciliations'];

const SUPERSEDE_LABEL: Record<SupersedeTable, string> = {
  attendanceEvents: 'clock-in / clock-out events',
  taskCompletions: 'task completions',
  careConsents: 'consent to care',
  timelineEvents: 'visit log entries',
  areaLocks: 'left-the-area locks',
  checkInGrants: 'manual check-in requests',
  ecmExceptions: 'monitoring exceptions (closed as superseded)',
  ecmNotificationEvidence: 'alert notification records',
  lateVisitAlerts: 'late-visit alerts sent',
  pushReceipts: 'carer app notices sent',
  reconciliations: 'pay and charge records (never paid or invoiced)',
  verifications: 'attendance time checks',
};

type Assessment = Awaited<ReturnType<VisitDeliveryResetService['assess']>>;

export type VisitResetConsequence = { code: 'POTENTIAL_MISSED_ALERT'; label: string };

/**
 * A visit put back to planned after its time has passed has nobody clocked in, so visit monitoring raises
 * a "potential missed visit" alert for it (to the people set to get monitoring alerts for the branch) as
 * soon as it is next checked. The preview says so, so the manager is not surprised by it.
 */
export function missedVisitConsequence(plannedStart: Date, thresholdMinutes: number | null, now: Date): VisitResetConsequence[] {
  const elapsed = Math.floor((now.getTime() - plannedStart.getTime()) / 60_000);
  if (elapsed < 0) return [];
  if (thresholdMinutes != null && elapsed < thresholdMinutes) return [];
  const threshold = thresholdMinutes != null ? `${thresholdMinutes} minutes` : 'the missed-visit time set in visit monitoring';
  return [
    {
      code: 'POTENTIAL_MISSED_ALERT',
      label:
        `The visit was due to start ${elapsed >= 120 ? `${Math.floor(elapsed / 60)} hours` : `${elapsed} minutes`} ago and nobody will be clocked in after the reset, ` +
        `so a "potential missed visit" alert will be raised for it straight away (it is due ${threshold} after the planned start) ` +
        'and sent to the people who get visit monitoring alerts for this branch. Ask the carer to deliver it, or record why it was not.',
    },
  ];
}

function hasPermission(user: Pick<RequestUser, 'roleKeys' | 'permissions'>, key: string): boolean {
  return Boolean(isSuperAdmin(user) || user.permissions?.includes(key));
}

function asRecord(v: Prisma.JsonValue | null | undefined): Record<string, unknown> {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

/**
 * JRY-183: "Reset to planned" for one visit, without destroying care evidence.
 *
 * The earlier delivery is kept: every delivery row (clock events, tasks, consent, log, area locks,
 * check-in requests, monitoring exceptions and their notices, late alerts, push receipts, the pay and
 * charge record) is marked superseded by a VisitDeliveryReset row that records who, when, why, any
 * override and a snapshot of the reset state. The visit returns to planned and can be delivered again;
 * everything that works out the current delivery ignores superseded rows, while the visit history,
 * audit and CQC evidence still show them.
 *
 * Never changed by a reset: SOS and welfare alerts (an open one blocks the reset unless a manager
 * overrides), medication (MAR), observations and body maps (clinical records, corrected one by one).
 * Never reset: a visit whose pay or charge is in a run, paid, charge-locked, locked or invoiced through
 * the time bank. Needs scheduling.visit.reset and a reason; the Settings > Dom Care switch and window,
 * and an open SOS / welfare alert, can be passed only with scheduling.visit.reset.override and an
 * override reason, audited as a distinct action.
 */
@Injectable()
export class VisitDeliveryResetService {
  private readonly logger = new Logger(VisitDeliveryResetService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditLogsService,
    private readonly orgSettings: OrganisationGeneralSettingsService,
    @Optional() private readonly carerPush?: CarerVisitPushHook,
    @Optional() private readonly notifications?: NotificationsService,
    @Optional() private lifecycle?: EcmExceptionLifecycleService,
  ) {}

  /** A1: alert state changes go through the lifecycle service (bell follows, D5). */
  private get exceptionLifecycle(): EcmExceptionLifecycleService {
    return (this.lifecycle ??= new EcmExceptionLifecycleService(this.prisma, this.notifications));
  }

  /** Everything the preview shows and the reset re-checks inside its transaction. */
  async assess(db: Db, jobId: string, now: Date, policy: VisitResetPolicy) {
    const job = await db.scheduledJob.findFirst({
      where: { id: jobId, deletedAt: null, isActive: true },
      select: {
        id: true,
        jobName: true,
        status: true,
        serviceUserId: true,
        requiredCarers: true,
        scheduledStartDateTime: true,
        scheduledEndDateTime: true,
        metadata: true,
        serviceUser: { select: { firstName: true, lastName: true, preferredName: true, locationId: true } },
        visits: {
          where: { deletedAt: null },
          select: { id: true, status: true, actualStartDateTime: true, actualEndDateTime: true },
        },
        allocations: {
          where: { deletedAt: null, isActive: true },
          select: { id: true, employeeId: true, status: true, actualStartDateTime: true, actualEndDateTime: true },
        },
        // RP-93: task resets are numbered per task; visit attempts count visit resets only.
        deliveryResets: {
          where: { scope: 'VISIT' },
          orderBy: { attemptNumber: 'asc' },
          select: { id: true, attemptNumber: true, resetAt: true, reason: true, overrideUsed: true, resetById: true },
        },
      },
    });
    if (!job) throw new NotFoundException('Scheduled job not found');
    const visitIds = job.visits.map((v) => v.id);
    const current = { scheduledJobId: jobId, supersededByResetId: null };

    const [
      attendanceEvents,
      taskCompletions,
      careConsents,
      timelineEvents,
      areaLocks,
      checkInGrants,
      exceptions,
      notificationEvidence,
      lateVisitAlerts,
      pushReceipts,
      reconciliations,
      medicationEvents,
      observations,
      bodyMaps,
      timebankCharges,
      verifications,
      evaluation,
    ] = await Promise.all([
      db.visitAttendanceEvent.findMany({ where: current, select: { id: true } }),
      db.scheduledVisitTaskCompletion.findMany({ where: current, select: { id: true } }),
      // RP-94: a voided consent is already set aside with its own reason; only the current record is superseded.
      db.visitCareConsent.findMany({ where: { ...current, voidedAt: null }, select: { id: true } }),
      db.visitTimelineEvent.findMany({ where: current, select: { id: true } }),
      db.visitAreaLock.findMany({ where: current, select: { id: true } }),
      db.visitCheckInMethodGrant.findMany({ where: current, select: { id: true } }),
      db.ecmException.findMany({
        where: current,
        select: { id: true, kind: true, lifecycle: true, title: true, createdAt: true },
      }),
      db.ecmNotificationEvidence.findMany({ where: current, select: { id: true, ecmExceptionId: true } }),
      db.lateVisitAlertLog.findMany({ where: current, select: { id: true } }),
      db.carerVisitPushReceipt.findMany({ where: current, select: { id: true } }),
      db.visitReconciliation.findMany({
        where: current,
        select: {
          id: true,
          status: true,
          scheduledVisitId: true,
          includedInPayrollRunId: true,
          paidByUkPayrollRunId: true,
          includedInInvoiceRunId: true,
          chargeLockedByInvoiceRunId: true,
          _count: { select: { payrollRunLines: true, invoiceRunLines: true } },
          invoiceRunClaim: { select: { id: true } },
        },
      }),
      visitIds.length
        ? db.medicationAdministrationEvent.findMany({ where: { visitId: { in: visitIds }, deletedAt: null }, select: { id: true } })
        : Promise.resolve([] as Array<{ id: string }>),
      db.serviceUserObservation.findMany({
        where: { serviceUserId: job.serviceUserId, deletedAt: null, payload: { path: ['scheduledJobId'], equals: jobId } },
        select: { id: true },
      }),
      db.bodyMapRecord.findMany({
        where: { serviceUserId: job.serviceUserId, observationDetails: { path: ['scheduledJobId'], equals: jobId } },
        select: { id: true },
      }),
      db.serviceUserTimebankCharge.count({ where: { scheduledJobId: jobId } }),
      db.visitAttendanceVerification.findMany({ where: current, select: { id: true } }),
      db.ecmVisitEvaluation.findUnique({ where: { scheduledJobId: jobId }, select: { missedVisitThresholdMinutes: true } }),
    ]);

    const safeguarding = exceptions.filter((e) => SAFEGUARDING_EXCEPTION_KINDS.includes(e.kind));
    const safeguardingIds = new Set(safeguarding.map((e) => e.id));
    const supersededExceptions = exceptions.filter((e) => !safeguardingIds.has(e.id));
    const openSafeguarding = safeguarding.filter((e) => !CLOSED_LIFECYCLES.includes(e.lifecycle));

    const ids: Record<SupersedeTable, string[]> = {
      attendanceEvents: attendanceEvents.map((r) => r.id),
      taskCompletions: taskCompletions.map((r) => r.id),
      careConsents: careConsents.map((r) => r.id),
      timelineEvents: timelineEvents.map((r) => r.id),
      areaLocks: areaLocks.map((r) => r.id),
      checkInGrants: checkInGrants.map((r) => r.id),
      ecmExceptions: supersededExceptions.map((r) => r.id),
      // Notices of an SOS / welfare alert stay with that alert.
      ecmNotificationEvidence: notificationEvidence
        .filter((r) => !r.ecmExceptionId || !safeguardingIds.has(r.ecmExceptionId))
        .map((r) => r.id),
      lateVisitAlerts: lateVisitAlerts.map((r) => r.id),
      pushReceipts: pushReceipts.map((r) => r.id),
      reconciliations: reconciliations.map((r) => r.id),
      verifications: verifications.map((r) => r.id),
    };

    // Hard holds: never overridable.
    const holds = new Set<VisitResetHoldCode>();
    if (job.status === ScheduledJobStatus.CANCELLED || job.status === ScheduledJobStatus.CALLED_OFF) holds.add('CANCELLED');
    for (const r of reconciliations) {
      if (r.includedInPayrollRunId || r._count.payrollRunLines > 0) holds.add('IN_PAY_RUN');
      if (r.paidByUkPayrollRunId) holds.add('PAY_SETTLED');
      if (r.includedInInvoiceRunId || r._count.invoiceRunLines > 0 || r.invoiceRunClaim) holds.add('IN_INVOICE_RUN');
      if (r.chargeLockedByInvoiceRunId) holds.add('CHARGE_LOCKED');
      if (r.status === VisitReconciliationStatus.LOCKED) holds.add('RECONCILIATION_LOCKED');
    }
    if (timebankCharges > 0) holds.add('TIMEBANK_INVOICED');
    const metadata = asRecord(job.metadata);
    const employeeApp = asRecord(metadata.employeeApp as Prisma.JsonValue);
    const checkIns = asRecord(employeeApp.checkIns as Prisma.JsonValue);
    const hasDelivery =
      jobHasDeliveryToReset({
        status: job.status,
        allocations: job.allocations,
        visits: job.visits,
        checkIn: employeeApp.checkIn ?? (Object.keys(checkIns).length > 0 ? checkIns : null),
      }) || DELIVERY_SIGNAL_TABLES.some((t) => ids[t].length > 0);
    if (!hasDelivery && !holds.has('CANCELLED')) holds.add('NOTHING_TO_RESET');

    // Overridable blocks.
    const blocks: Array<{ code: VisitResetBlockCode; label: string }> = [];
    if (!policy.enabled) {
      blocks.push({ code: 'SETTING_OFF', label: 'Visit reset is turned off in Settings › General › Dom Care.' });
    }
    const hoursSinceStart = (now.getTime() - job.scheduledStartDateTime.getTime()) / 3_600_000;
    if (hoursSinceStart > policy.windowHours) {
      blocks.push({
        code: 'OUTSIDE_WINDOW',
        label: `The visit was planned to start ${Math.floor(hoursSinceStart)} hours ago, more than the ${policy.windowHours} hours allowed in Settings › General › Dom Care.`,
      });
    }
    if (openSafeguarding.length) {
      blocks.push({
        code: 'OPEN_SAFEGUARDING_ALERT',
        label: `${openSafeguarding.length} SOS or welfare alert${openSafeguarding.length === 1 ? ' is' : 's are'} still open on this visit. It stays open and on the visit whatever happens; deal with it first, or override.`,
      });
    }

    // What follows the reset that a manager should expect (not a block).
    const consequences = missedVisitConsequence(job.scheduledStartDateTime, evaluation?.missedVisitThresholdMinutes ?? null, now);

    return {
      job,
      visitIds,
      ids,
      consequences,
      exceptions: supersededExceptions,
      safeguarding,
      openSafeguarding,
      reconciliations,
      holds: [...holds],
      blocks,
      kept: {
        safeguardingAlerts: safeguarding.map((e) => ({ id: e.id, kind: e.kind, lifecycle: e.lifecycle, title: e.title })),
        medicationEventIds: medicationEvents.map((r) => r.id),
        observationIds: observations.map((r) => r.id),
        bodyMapIds: bodyMaps.map((r) => r.id),
      },
    };
  }

  private summary(a: Assessment, policy: VisitResetPolicy) {
    return {
      supersede: SUPERSEDE_TABLES.map((t) => ({ key: t, label: SUPERSEDE_LABEL[t], count: a.ids[t].length })).filter((r) => r.count > 0),
      kept: {
        safeguardingAlerts: a.kept.safeguardingAlerts,
        medicationEvents: a.kept.medicationEventIds.length,
        observations: a.kept.observationIds.length,
        bodyMaps: a.kept.bodyMapIds.length,
      },
      holds: a.holds.map((code) => ({ code, label: HOLD_LABEL[code] })),
      blocks: a.blocks,
      consequences: a.consequences,
      setting: policy,
    };
  }

  private serviceUserName(a: Assessment): string {
    const su = a.job.serviceUser;
    return su ? su.preferredName?.trim() || `${su.firstName} ${su.lastName}`.trim() : 'this person';
  }

  async preview(user: RequestUser, jobId: string) {
    const policy = await this.orgSettings.getVisitResetPolicy();
    const now = new Date();
    const a = await this.assess(this.prisma, jobId, now, policy);
    const canOverride = hasPermission(user, VISIT_RESET_OVERRIDE_PERMISSION);
    const requiresOverride = a.blocks.length > 0;
    return {
      data: {
        scheduledJobId: jobId,
        jobName: a.job.jobName,
        serviceUserName: this.serviceUserName(a),
        plannedStart: a.job.scheduledStartDateTime.toISOString(),
        asOf: now.toISOString(),
        nextAttemptNumber: a.job.deliveryResets.length + 1,
        previousResets: a.job.deliveryResets.map((r) => ({
          id: r.id,
          attemptNumber: r.attemptNumber,
          resetAt: r.resetAt.toISOString(),
          reason: r.reason,
          override: r.overrideUsed,
        })),
        requiresOverride,
        canOverride,
        canReset: a.holds.length === 0 && (!requiresOverride || canOverride),
        reasonMinLength: VISIT_RESET_REASON_MIN_LENGTH,
        ...this.summary(a, policy),
      },
    };
  }

  /** Resets the visit; returns the reset id. The caller maps the updated visit for the response. */
  async reset(
    user: RequestUser,
    jobId: string,
    dto: { reason: string; overrideReason?: string },
    meta?: RequestAuditMeta,
  ) {
    const reason = dto.reason?.trim() ?? '';
    if (reason.length < VISIT_RESET_REASON_MIN_LENGTH) {
      throw new BadRequestException(`Give a reason of at least ${VISIT_RESET_REASON_MIN_LENGTH} characters for resetting this visit`);
    }
    const overrideReason = dto.overrideReason?.trim() ?? '';
    const policy = await this.orgSettings.getVisitResetPolicy();
    const now = new Date();
    const resetId = randomUUID();

    const result = await this.prisma.$transaction(
      async (tx) => {
        // Hold the visit so a check-in, completion or pricing cannot slip in between deciding and resetting.
        await tx.$queryRaw`SELECT "id" FROM "scheduling"."ScheduledJob" WHERE "id" = ${jobId}::uuid FOR UPDATE`;
        const a = await this.assess(tx, jobId, now, policy);

        if (a.holds.length) {
          throw new BadRequestException({
            code: 'VISIT_RESET_NOT_ALLOWED',
            message: a.holds.map((h) => HOLD_LABEL[h]).join(' '),
            holds: a.holds,
          });
        }
        const override = a.blocks.length > 0;
        if (override) {
          const canOverride = hasPermission(user, VISIT_RESET_OVERRIDE_PERMISSION);
          const why = a.blocks.map((b) => b.label).join(' ');
          if (!canOverride) {
            throw new ForbiddenException({
              code: 'VISIT_RESET_OVERRIDE_NOT_ALLOWED',
              message: `${why} Only a manager with ${VISIT_RESET_OVERRIDE_PERMISSION} can override.`,
              blocks: a.blocks,
              canOverride: false,
            });
          }
          if (overrideReason.length < VISIT_RESET_REASON_MIN_LENGTH) {
            throw new ForbiddenException({
              code: 'VISIT_RESET_OVERRIDE_REASON_REQUIRED',
              message: `${why} As a manager you can still reset by giving an override reason of at least ${VISIT_RESET_REASON_MIN_LENGTH} characters.`,
              blocks: a.blocks,
              canOverride: true,
            });
          }
        }

        const job = a.job;
        const attemptNumber = job.deliveryResets.length + 1;
        const evaluation = await tx.ecmVisitEvaluation.findUnique({
          where: { scheduledJobId: jobId },
          select: {
            id: true,
            actualCheckInAt: true,
            actualCheckOutAt: true,
            actualDurationMinutes: true,
            startVarianceMinutes: true,
            endVarianceMinutes: true,
            durationVarianceMinutes: true,
          },
        });
        const completedActions = await tx.visitAction.findMany({
          where: { scheduledJobId: jobId, deletedAt: null, OR: [{ completedAt: { not: null } }, { status: { not: null } }] },
          select: { id: true, completedAt: true, completedById: true, status: true },
        });
        const openExceptionIds = a.exceptions.filter((e) => !CLOSED_LIFECYCLES.includes(e.lifecycle)).map((e) => e.id);
        const supersededJson = Object.fromEntries(
          SUPERSEDE_TABLES.map((t) => [t, { count: a.ids[t].length, ids: a.ids[t] }]),
        );

        // 1. The reset record (immutable), written first: every superseded row points to it.
        await tx.visitDeliveryReset.create({
          data: {
            id: resetId,
            scheduledJobId: jobId,
            serviceUserId: job.serviceUserId,
            attemptNumber,
            reason,
            overrideUsed: override,
            overrideReason: override ? overrideReason : null,
            overriddenBlocks: a.blocks.map((b) => b.code),
            priorJobStatus: job.status,
            priorSnapshot: {
              job: { status: job.status, delivery: deliveryMetadataSnapshot(asRecord(job.metadata)) },
              visits: job.visits,
              allocations: job.allocations,
              ecmEvaluation: evaluation,
              visitActions: completedActions,
              closedExceptionIds: openExceptionIds,
            } as unknown as Prisma.InputJsonValue,
            superseded: supersededJson as Prisma.InputJsonValue,
            kept: a.kept as unknown as Prisma.InputJsonValue,
            resetById: user.id,
            resetAt: now,
          },
        });

        // 2. Supersede the earlier delivery (kept, never deleted).
        const mark = { supersededByResetId: resetId, supersededAt: now };
        const byIds = (t: SupersedeTable) => ({ id: { in: a.ids[t] }, supersededByResetId: null });
        if (openExceptionIds.length) {
          await this.exceptionLifecycle.transitionMany(
            openExceptionIds,
            EcmExceptionLifecycle.CLOSED,
            { userId: user.id },
            {
              tx,
              at: now,
              data: {
                resolutionNote: `Superseded: the visit was reset to planned (attempt ${attemptNumber}). ${reason}`.slice(0, 2000),
              },
            },
          );
        }
        await tx.visitAttendanceEvent.updateMany({ where: byIds('attendanceEvents'), data: mark });
        await tx.scheduledVisitTaskCompletion.updateMany({ where: byIds('taskCompletions'), data: mark });
        await tx.visitCareConsent.updateMany({ where: byIds('careConsents'), data: mark });
        await tx.visitTimelineEvent.updateMany({ where: byIds('timelineEvents'), data: mark });
        await tx.visitAreaLock.updateMany({ where: byIds('areaLocks'), data: mark });
        await tx.visitCheckInMethodGrant.updateMany({ where: byIds('checkInGrants'), data: mark });
        await tx.ecmException.updateMany({ where: byIds('ecmExceptions'), data: mark });
        await tx.ecmNotificationEvidence.updateMany({ where: byIds('ecmNotificationEvidence'), data: mark });
        await tx.lateVisitAlertLog.updateMany({ where: byIds('lateVisitAlerts'), data: mark });
        await tx.carerVisitPushReceipt.updateMany({ where: byIds('pushReceipts'), data: mark });
        await tx.visitAttendanceVerification.updateMany({ where: byIds('verifications'), data: mark });
        if (a.ids.reconciliations.length) {
          await tx.visitReconciliation.updateMany({
            where: byIds('reconciliations'),
            data: { ...mark, status: VisitReconciliationStatus.SUPERSEDED, evidenceChangedReason: `Visit reset to planned: ${reason}`.slice(0, 500), evidenceChangedAt: now },
          });
          await tx.financeException.updateMany({
            where: { visitReconciliationId: { in: a.ids.reconciliations }, resolvedAt: null },
            data: { resolvedAt: now, resolvedById: user.id },
          });
        }
        const failures = await tx.payEvaluationFailure.findMany({
          where: {
            status: 'OPEN',
            OR: [
              { scheduledJobId: jobId },
              ...(a.visitIds.length ? [{ scheduledVisitId: { in: a.visitIds } }] : []),
              ...(a.ids.reconciliations.length ? [{ visitReconciliationId: { in: a.ids.reconciliations } }] : []),
            ],
          },
          select: { id: true, history: true },
        });
        for (const f of failures) {
          const history = Array.isArray(f.history) ? (f.history as Prisma.JsonArray) : [];
          await tx.payEvaluationFailure.update({
            where: { id: f.id },
            data: {
              status: 'DISMISSED',
              resolution: 'SUPERSEDED_BY_VISIT_RESET',
              resolvedAt: now,
              resolvedById: user.id,
              history: [...history, { at: now.toISOString(), action: 'SUPERSEDED_BY_VISIT_RESET', byUserId: user.id, note: reason }] as Prisma.InputJsonValue,
            },
          });
        }

        // 3. Back to planned (the prior values are in the snapshot above).
        await tx.scheduledVisit.updateMany({
          where: { scheduledJobId: jobId, deletedAt: null, isActive: true },
          data: { status: ScheduledVisitStatus.PLANNED, actualStartDateTime: null, actualEndDateTime: null, updatedById: user.id },
        });
        await tx.jobAllocation.updateMany({
          where: { scheduledJobId: jobId, deletedAt: null, isActive: true },
          data: { actualStartDateTime: null, actualEndDateTime: null },
        });
        if (evaluation) {
          await tx.ecmVisitEvaluation.update({
            where: { id: evaluation.id },
            data: {
              actualCheckInAt: null,
              actualCheckOutAt: null,
              actualDurationMinutes: null,
              startVarianceMinutes: null,
              endVarianceMinutes: null,
              durationVarianceMinutes: null,
            },
          });
        }
        if (completedActions.length) {
          await tx.visitAction.updateMany({
            where: { id: { in: completedActions.map((x) => x.id) } },
            data: { completedAt: null, completedById: null, status: null },
          });
        }
        const activeAllocations = job.allocations.filter((x) => ACTIVE_ALLOCATION.includes(x.status)).length;
        const nextStatus =
          activeAllocations >= job.requiredCarers
            ? ScheduledJobStatus.ALLOCATED
            : activeAllocations > 0
              ? ScheduledJobStatus.NEEDS_ATTENTION
              : ScheduledJobStatus.UNALLOCATED;
        const metadata = applyVisitDeliveryResetMetadata(asRecord(job.metadata), {
          resetAt: now.toISOString(),
          reason,
          resetById: user.id,
          resetId,
          attemptNumber,
        });
        await tx.scheduledJob.update({
          where: { id: jobId },
          data: { status: nextStatus, metadata: metadata as Prisma.InputJsonValue, updatedById: user.id },
        });

        // 4. Audit: counts and ids of everything superseded, what was kept, and any override.
        const counts = Object.fromEntries(SUPERSEDE_TABLES.map((t) => [t, a.ids[t].length]));
        await this.audit.logAudit({
          tx,
          userId: user.id,
          module: AuditModule.SCHEDULING,
          action: override ? AuditAction.SCHEDULED_JOB_DELIVERY_RESET_BY_OVERRIDE : AuditAction.SCHEDULED_JOB_DELIVERY_RESET,
          recordType: 'ScheduledJob',
          recordId: jobId,
          description: `${override ? 'Visit reset to planned by override' : 'Visit reset to planned'} (attempt ${attemptNumber}) for ${this.serviceUserName(a)}: earlier delivery kept and marked superseded`,
          oldValues: {
            status: job.status,
            visitStatuses: job.visits.map((v) => v.status),
          },
          newValues: { status: nextStatus, superseded: counts },
          metadata: {
            resetId,
            attemptNumber,
            reason,
            override,
            overrideReason: override ? overrideReason : null,
            overriddenBlocks: a.blocks.map((b) => b.code),
            setting: policy,
            supersededIds: Object.fromEntries(SUPERSEDE_TABLES.map((t) => [t, a.ids[t]])),
            closedExceptionIds: openExceptionIds,
            kept: a.kept,
          },
          ipAddress: meta?.ipAddress,
          userAgent: meta?.userAgent,
        });

        return { a, attemptNumber, override, counts, nextStatus, closedExceptionIds: openExceptionIds };
      },
      { timeout: 60_000 },
    );

    // Alerts about the earlier delivery (late, missed, safeguarding, ECM exceptions) stop being current.
    await this.notifications
      ?.resolve({
        subjectType: 'ScheduledJob',
        subjectId: result.a.job.id,
        kinds: [VISIT_LATE_START_KIND, SAFEGUARDING_MISSED_VISIT_KIND, ...ECM_RESET_KINDS],
        reason: 'Visit reset to planned',
        resolvedById: user.id,
      })
      .catch((err) => this.logger.warn(`Visit reset alert resolve failed for job ${result.a.job.id}: ${String(err)}`));
    // A1 / D5: after commit, the bell shows the closed alerts as handled by the person who reset.
    await this.exceptionLifecycle.publishHandled(
      result.closedExceptionIds,
      EcmExceptionLifecycle.CLOSED,
      { userId: user.id },
      now,
    );
    this.notify(result.a, resetId, result.attemptNumber, reason, result.override, user.id);
    return {
      resetId,
      attemptNumber: result.attemptNumber,
      override: result.override,
      superseded: result.counts,
      kept: {
        safeguardingAlerts: result.a.kept.safeguardingAlerts.length,
        medicationEvents: result.a.kept.medicationEventIds.length,
        observations: result.a.kept.observationIds.length,
        bodyMaps: result.a.kept.bodyMapIds.length,
      },
    };
  }

  /** Carers on the visit get a carer-app notice; the branch's managers an in-app notification. */
  private notify(a: Assessment, resetId: string, attempt: number, reason: string, override: boolean, actorId: string) {
    const employeeIds = [...new Set(a.job.allocations.map((x) => x.employeeId))];
    if (this.carerPush && employeeIds.length) {
      try {
        this.carerPush.notify({
          employeeIds,
          kind: CarerVisitPushKind.VISIT_CHANGE,
          title: 'Visit reset',
          body: `"${a.job.jobName}" was reset to planned by the office. Open it again to deliver it.`,
          scheduledJobId: a.job.id,
          serviceUserId: a.job.serviceUserId,
        });
      } catch (err) {
        this.logger.warn(`Visit reset push failed for job ${a.job.id}: ${(err as Error).message}`);
      }
    }
    if (!this.notifications) return;
    void (async () => {
      try {
        const managers = await resolveManagerUserIds(this.prisma as never, {
          locationId: a.job.serviceUser?.locationId ?? null,
          excludeUserId: actorId,
        });
        if (!managers.length) return;
        await this.notifications!.notifyUsers({
          recipientUserIds: managers,
          type: NotificationType.SYSTEM_MESSAGE,
          title: `${override ? 'Visit reset by manager override' : 'Visit reset to planned'} — ${this.serviceUserName(a)}`,
          message: `Planned ${formatNotificationDateTime(a.job.scheduledStartDateTime, await loadNotificationDisplay(this.prisma))}. Reset attempt ${attempt}; the earlier delivery is kept in the visit history. Reason: ${reason}`.slice(0, 1000),
          kind: VISIT_RESET_KIND,
          subject: { type: 'ScheduledJob', id: a.job.id },
          module: NotificationModule.SCHEDULING,
          severity: override ? NotificationSeverity.WARNING : NotificationSeverity.INFO,
          recordType: 'ScheduledJob',
          recordId: a.job.id,
          metadata: { resetId, attemptNumber: attempt, override },
        });
      } catch (err) {
        this.logger.warn(`Visit reset office notify failed for job ${a.job.id}: ${(err as Error).message}`);
      }
    })();
  }
}
