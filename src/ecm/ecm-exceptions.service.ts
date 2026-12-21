import { CarePolicyService } from '../care-policies/care-policy.service';
import { EcmExceptionLifecycleService } from './ecm-exception-lifecycle.service';
import {
  dayKeyInTimeZone,
  getOperationalTimeZone,
  operationalDayBounds,
} from '../common/utils/operational-day.util';
import {
  BadRequestException,
  Optional,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  AllocationStatus,
  CarerVisitPushKind,
  EcmArrivalClassification,
  EcmDurationClassification,
  EcmExceptionKind,
  EcmExceptionLifecycle,
  EcmMissedClassification,
  EcmAuditEventType,
  Prisma,
  VisitAttendanceEventType,
} from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { EcmAuditService } from './ecm-audit.service';
import { isClockOutMissing } from './open-visit.util';
import { EcmAlertService } from './ecm-alert.service';
import { resolveSlaTargets } from './ecm-sla.util';
import { isSosOutcomeCode, parseSosClosePayload, sosOutcomeLabel } from './ecm-reason-codes';
import { scheduledJobLocationScope } from './ecm-location-scope.util';
import { displayUserName, mapCarerSosAlert, parseCarerSosContext } from './carer-sos.util';
import { mapVisitCheckInMethodGrant } from './visit-check-in-method-grant.util';
import { loadCheckInMethodsByJobIds } from './ecm-check-in-method.util';
import { buildEcmCarerReasons, ecmKindUsesCarerReasons } from './ecm-carer-reasons.util';
import { loadVisitRefsByScheduledVisitIds } from '../scheduling/visit-ref-lookup.util';
import { CarerVisitPushHook } from '../notifications/carer-visit-push.hook';
import { fcmReport, type FcmSendReport } from '../notifications/fcm-send-report';
import { VisitAlertsService } from '../notifications/visit-alerts.service';
import { ecmKindLabel, humaniseCode } from '../notifications/notification-kinds';

/** Open queue includes RESOLVED so managers can still Close (audit close gate). */
const OPEN_LIFECYCLES: EcmExceptionLifecycle[] = [
  EcmExceptionLifecycle.DETECTED,
  EcmExceptionLifecycle.ALERT_GENERATED,
  EcmExceptionLifecycle.ASSIGNED,
  EcmExceptionLifecycle.ACKNOWLEDGED,
  EcmExceptionLifecycle.INVESTIGATING,
  EcmExceptionLifecycle.ACTION_TAKEN,
  EcmExceptionLifecycle.RESOLVED,
  EcmExceptionLifecycle.MANAGER_REVIEWED,
];

const ACTIVE_ALLOCATION: AllocationStatus[] = [
  AllocationStatus.PENDING_CONFIRMATION,
  AllocationStatus.ALLOCATED,
  AllocationStatus.CONFIRMED,
];

function toCoord(value: unknown): number | null {
  if (value == null) return null;
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) ? n : null;
}

/** The flat queue's priority order (A3): safety and field-security kinds first. */
const QUEUE_PRIORITY_KINDS: readonly EcmExceptionKind[] = [
  EcmExceptionKind.CARER_SOS,
  EcmExceptionKind.WELFARE_ON_ARRIVAL,
  EcmExceptionKind.LEFT_VISIT_AREA,
  EcmExceptionKind.MOCK_LOCATION,
  EcmExceptionKind.OUTSIDE_AREA_CHECK_IN_REQUEST,
  EcmExceptionKind.UNABLE_TO_START,
  EcmExceptionKind.NFC_TAG_MISMATCH,
  // After the safety kinds, before everything else: it stays until someone records the clock-out.
  EcmExceptionKind.MISSING_CHECKOUT,
];

export function queueKindRank(kind: string): number {
  const i = QUEUE_PRIORITY_KINDS.indexOf(kind as EcmExceptionKind);
  return i < 0 ? QUEUE_PRIORITY_KINDS.length : i;
}

export type QueueVisitGroup = {
  scheduledJobId: string;
  exceptionIds: string[];
  rank: number;
  overdue: boolean;
  latestAt: Date;
};

type QueueLightRow = {
  id: string;
  scheduledJobId: string;
  kind: string;
  overdue: boolean;
  createdAt: Date;
};

/** A3: each visit's queue tags: its alert kinds, OVERDUE, and MOCK_LOCATION when a check-in was mocked. */
export function queueTagsByVisit(rows: QueueLightRow[], mockedJobIds: Set<string>): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  for (const r of rows) {
    const tags = out.get(r.scheduledJobId) ?? new Set<string>();
    tags.add(r.kind);
    if (r.overdue) tags.add('OVERDUE');
    if (mockedJobIds.has(r.scheduledJobId)) tags.add('MOCK_LOCATION');
    out.set(r.scheduledJobId, tags);
  }
  return out;
}

/** A3: open alerts grouped by visit, ordered most urgent visit first (a focused visit before all). */
export function groupQueueByVisit(rows: QueueLightRow[], focusJobId?: string): QueueVisitGroup[] {
  const byJob = new Map<string, QueueVisitGroup>();
  for (const r of rows) {
    const g = byJob.get(r.scheduledJobId) ?? {
      scheduledJobId: r.scheduledJobId,
      exceptionIds: [],
      rank: Number.MAX_SAFE_INTEGER,
      overdue: false,
      latestAt: r.createdAt,
    };
    g.exceptionIds.push(r.id);
    g.rank = Math.min(g.rank, queueKindRank(r.kind));
    g.overdue = g.overdue || r.overdue;
    if (r.createdAt > g.latestAt) g.latestAt = r.createdAt;
    byJob.set(r.scheduledJobId, g);
  }
  return [...byJob.values()].sort(
    (a, b) =>
      Number(b.scheduledJobId === focusJobId) - Number(a.scheduledJobId === focusJobId) ||
      a.rank - b.rank ||
      Number(b.overdue) - Number(a.overdue) ||
      b.latestAt.getTime() - a.latestAt.getTime() ||
      a.scheduledJobId.localeCompare(b.scheduledJobId),
  );
}

/** What the office queue needs for each open alert (A3: shared by the flat and the per-visit queue). */
const QUEUE_INCLUDE = {
  visitAreaLock: true,
  checkInMethodGrant: true,
  scheduledJob: {
    select: {
      id: true,
      jobName: true,
      status: true,
      scheduledStartDateTime: true,
      scheduledEndDateTime: true,
      serviceUserId: true,
      visits: {
        where: { deletedAt: null },
        select: { id: true, actualStartDateTime: true, visitRef: true },
        orderBy: { scheduledStartDateTime: 'asc' as const },
        take: 1,
      },
      serviceUser: {
        select: { id: true, firstName: true, lastName: true, preferredName: true },
      },
      allocations: {
        where: {
          deletedAt: null,
          isActive: true,
          unallocatedAt: null,
          status: { in: ACTIVE_ALLOCATION },
        },
        select: {
          isLeadCarer: true,
          employee: {
            select: {
              id: true,
              personalDetail: {
                select: { firstName: true, lastName: true },
              },
            },
          },
        },
      },
    },
  },
} as const;

type EcmQueueRow = Prisma.EcmExceptionGetPayload<{ include: typeof QUEUE_INCLUDE }>;

/** RC2 / D3: reason code on an outside-area exception the office had already authorised. */
export const OFFICE_AUTHORISED_REASON_CODE = 'OFFICE_AUTHORISED';

export type OfficeAuthorisedCheckIn = {
  grantId: string;
  byName: string | null;
  reasonLabel: string | null;
  officeNote: string | null;
};

/** "Office authorised Manual check-in (GPS not working) · by Sam Office — note". */
export function officeAuthorisedNote(auth: OfficeAuthorisedCheckIn): string {
  const reason = auth.reasonLabel ? ` (${auth.reasonLabel})` : '';
  const by = auth.byName ? ` · by ${auth.byName}` : '';
  const note = auth.officeNote ? ` — ${auth.officeNote}` : '';
  return `Office authorised Manual check-in${reason}${by}${note}`;
}

@Injectable()
export class EcmExceptionsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: EcmAuditService,
    private readonly alerts: EcmAlertService,
    private readonly carerPush: CarerVisitPushHook,
    @Optional() private readonly visitAlerts?: VisitAlertsService,
    @Optional() private lifecycle?: EcmExceptionLifecycleService,
    /** A10 / D19: response targets from the organisation's alert settings. */
    @Optional() private readonly slaSource?: CarePolicyService,
  ) {}

  /** A1: every alert state change goes through the lifecycle service (bell follows, D5). */
  private get exceptionLifecycle(): EcmExceptionLifecycleService {
    return (this.lifecycle ??= new EcmExceptionLifecycleService(this.prisma, undefined));
  }

  /**
   * Ensure open exceptions exist for classifications on the evaluation (idempotent by kind).
   */
  async syncFromEvaluation(evaluationId: string) {
    const evaluation = await this.prisma.ecmVisitEvaluation.findUnique({
      where: { id: evaluationId },
      include: {
        scheduledJob: { select: { metadata: true, status: true } },
      },
    });
    if (!evaluation) return [];

    const jobMeta =
      evaluation.scheduledJob.metadata &&
      typeof evaluation.scheduledJob.metadata === 'object' &&
      !Array.isArray(evaluation.scheduledJob.metadata)
        ? (evaluation.scheduledJob.metadata as Record<string, unknown>)
        : {};
    const missedReasonCode =
      typeof jobMeta.missedReasonCode === 'string' ? jobMeta.missedReasonCode : null;
    const missedReasonLabel =
      typeof jobMeta.missedReasonLabel === 'string'
        ? jobMeta.missedReasonLabel
        : missedReasonCode;
    const missedReasonNotes =
      typeof jobMeta.missedReasonNotes === 'string' ? jobMeta.missedReasonNotes : null;
    const confirmedMissedDetail = [missedReasonLabel, missedReasonNotes]
      .filter(Boolean)
      .join(' — ') || undefined;

    const desired: {
      kind: EcmExceptionKind;
      title: string;
      detail?: string;
      reasonCode?: string | null;
      /** RC2 / D3: the office already authorised this (Manual check-in outside the area). */
      officeAuthorised?: OfficeAuthorisedCheckIn;
    }[] = [];

    if (evaluation.arrivalClassification === EcmArrivalClassification.LATE_ARRIVAL) {
      desired.push({
        kind: EcmExceptionKind.LATE_ARRIVAL,
        title: 'Late arrival',
        detail:
          evaluation.startVarianceMinutes != null
            ? `Start variance +${evaluation.startVarianceMinutes} minutes`
            : undefined,
      });
    }
    if (evaluation.arrivalClassification === EcmArrivalClassification.VERY_LATE_ARRIVAL) {
      desired.push({
        kind: EcmExceptionKind.VERY_LATE_ARRIVAL,
        title: 'Very late arrival',
        detail:
          evaluation.startVarianceMinutes != null
            ? `Start variance +${evaluation.startVarianceMinutes} minutes`
            : undefined,
      });
    }
    if (evaluation.arrivalClassification === EcmArrivalClassification.EARLY_ARRIVAL) {
      desired.push({
        kind: EcmExceptionKind.EARLY_ARRIVAL,
        title: 'Early arrival',
      });
    }
    if (evaluation.durationClassification === EcmDurationClassification.SHORT_VISIT) {
      desired.push({ kind: EcmExceptionKind.SHORT_VISIT, title: 'Short visit' });
    }
    if (evaluation.durationClassification === EcmDurationClassification.LONG_VISIT) {
      desired.push({ kind: EcmExceptionKind.LONG_VISIT, title: 'Long visit' });
    }
    if (evaluation.durationClassification === EcmDurationClassification.EXCESSIVE_OVERRUN) {
      desired.push({
        kind: EcmExceptionKind.EXCESSIVE_OVERRUN,
        title: 'Excessive overrun',
      });
    }
    if (evaluation.missedClassification === EcmMissedClassification.POTENTIAL_MISSED) {
      desired.push({
        kind: EcmExceptionKind.POTENTIAL_MISSED,
        title: 'Potential missed visit',
      });
    }
    if (evaluation.missedClassification === EcmMissedClassification.CONFIRMED_MISSED) {
      desired.push({
        kind: EcmExceptionKind.CONFIRMED_MISSED,
        title: 'Confirmed missed visit',
        detail: confirmedMissedDetail,
        reasonCode: missedReasonCode,
      });
    }
    if (evaluation.operationalExceptionCodes.includes('OUTSIDE_GEOFENCE')) {
      const officeAuthorised = await this.officeAuthorisedLeadCheckIn(evaluation.scheduledJobId);
      desired.push({
        kind: EcmExceptionKind.OUTSIDE_GEOFENCE,
        title: 'Outside geofence attendance',
        ...(officeAuthorised ? { officeAuthorised } : {}),
      });
    }
    if (evaluation.operationalExceptionCodes.includes('MANUAL_ATTENDANCE')) {
      desired.push({
        kind: EcmExceptionKind.MANUAL_ATTENDANCE,
        title: 'Admin completed visit',
      });
    }
    if (evaluation.operationalExceptionCodes.includes('MOCK_LOCATION')) {
      desired.push({
        kind: EcmExceptionKind.MOCK_LOCATION,
        title: 'Mock location flagged',
      });
    }
    if (isClockOutMissing(evaluation, evaluation.scheduledJob.status)) {
      desired.push({
        kind: EcmExceptionKind.MISSING_CHECKOUT,
        title: 'Missing check-out',
      });
    }

    const createdOrExisting = [];
    for (const item of desired) {
      if (item.officeAuthorised) {
        const row = await this.recordOfficeAuthorisedException(evaluation, item, item.officeAuthorised);
        if (row) createdOrExisting.push(row);
        continue;
      }
      const sla = await resolveSlaTargets(this.slaSource, evaluation.criticality, {
        scheduledJobId: evaluation.scheduledJobId,
      });
      // Cron scans, admin list refreshes and visit-detail loads can evaluate the
      // same job concurrently. Serialise check-then-create per (job, kind) with a
      // transaction-scoped advisory lock so only one open exception (and one
      // office notification) is ever raised.
      const { open, row } = await this.prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`ecm-exception:${evaluation.scheduledJobId}:${item.kind}`}))`;
        const existing = await tx.ecmException.findFirst({
          where: {
            scheduledJobId: evaluation.scheduledJobId,
            kind: item.kind,
            lifecycle: { in: OPEN_LIFECYCLES },
          },
        });
        if (existing) return { open: existing, row: null };
        const created = await tx.ecmException.create({
          data: {
            scheduledJobId: evaluation.scheduledJobId,
            ecmVisitEvaluationId: evaluation.id,
            kind: item.kind,
            lifecycle: EcmExceptionLifecycle.DETECTED,
            // One vocabulary: the queue, the bell and the audit trail name the kind the same way.
            title: ecmKindLabel(item.kind),
            detail: item.detail,
            reasonCode: item.reasonCode ?? null,
            responseTargetMinutes: sla.responseTargetMinutes,
            escalationDeadlineAt:
              sla.escalationMinutes > 0
                ? new Date(Date.now() + sla.escalationMinutes * 60_000)
                : new Date(),
          },
        });
        return { open: null, row: created };
      });
      if (open) {
        if (
          item.kind === EcmExceptionKind.CONFIRMED_MISSED &&
          (item.detail || item.reasonCode) &&
          (open.detail !== item.detail || open.reasonCode !== (item.reasonCode ?? null))
        ) {
          const updated = await this.prisma.ecmException.update({
            where: { id: open.id },
            data: {
              detail: item.detail ?? open.detail,
              reasonCode: item.reasonCode ?? open.reasonCode,
            },
          });
          createdOrExisting.push(updated);
        } else {
          createdOrExisting.push(open);
        }
        continue;
      }
      if (!row) continue;
      await this.audit.append({
        eventType: EcmAuditEventType.EXCEPTION_DETECTED,
        scheduledJobId: evaluation.scheduledJobId,
        ecmExceptionId: row.id,
        summary: `${ecmKindLabel(row.kind)} detected`,
        detail: { title: row.title, detail: row.detail },
      });
      await this.alerts.applySlaAndAlert({
        exceptionId: row.id,
        criticality: evaluation.criticality,
        notify: true,
      });
      createdOrExisting.push(row);
    }

    await this.clearStaleExceptions(
      evaluation.scheduledJobId,
      evaluation.id,
      desired.map(d => d.kind),
      evaluation.missedClassification,
    );

    // Alerts follow the visit: anything this evaluation cleared is resolved in the bell too.
    await this.visitAlerts?.reconcileSafe(evaluation.scheduledJobId);
    return createdOrExisting;
  }

  /**
   * RC2 / D3: the visit's first current check-in, when it used an office authorisation (Manual
   * check-in authorised by the office), with who authorised it and why.
   */
  private async officeAuthorisedLeadCheckIn(
    scheduledJobId: string,
  ): Promise<OfficeAuthorisedCheckIn | null> {
    const event = await this.prisma.visitAttendanceEvent.findFirst({
      where: { scheduledJobId, eventType: 'CHECK_IN', supersededByResetId: null },
      orderBy: { occurredAt: 'asc' },
      select: {
        checkInMethodGrant: {
          select: {
            id: true,
            decidedByName: true,
            officeNote: true,
            officeReason: { select: { label: true } },
          },
        },
      },
    });
    const grant = event?.checkInMethodGrant;
    if (!grant) return null;
    return {
      grantId: grant.id,
      byName: grant.decidedByName,
      reasonLabel: grant.officeReason?.label ?? null,
      officeNote: grant.officeNote?.trim() || null,
    };
  }

  /**
   * RC2 / D3: an office-authorised Manual check-in outside the area is still recorded (evidence for
   * inspections and commissioners), but already resolved and closed, naming who authorised it and
   * why, and nobody is alerted (the office already decided; A2). Recorded once per visit.
   */
  private async recordOfficeAuthorisedException(
    evaluation: { id: string; scheduledJobId: string },
    item: { kind: EcmExceptionKind; title: string },
    auth: OfficeAuthorisedCheckIn,
  ) {
    const note = officeAuthorisedNote(auth);
    const { existing, created } = await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`ecm-exception:${evaluation.scheduledJobId}:${item.kind}`}))`;
      const found = await tx.ecmException.findFirst({
        where: {
          scheduledJobId: evaluation.scheduledJobId,
          kind: item.kind,
          OR: [{ lifecycle: { in: OPEN_LIFECYCLES } }, { reasonCode: OFFICE_AUTHORISED_REASON_CODE }],
        },
      });
      if (found) return { existing: found, created: null };
      const now = new Date();
      const row = await tx.ecmException.create({
        data: {
          scheduledJobId: evaluation.scheduledJobId,
          ecmVisitEvaluationId: evaluation.id,
          kind: item.kind,
          lifecycle: EcmExceptionLifecycle.CLOSED,
          title: `${item.title} (office authorised)`,
          detail: note,
          reasonCode: OFFICE_AUTHORISED_REASON_CODE,
          resolutionNote: note,
          firstActionAt: now,
          resolvedAt: now,
          closedAt: now,
          escalationDeadlineAt: now,
          context: { officeAuthorised: true, checkInMethodGrantId: auth.grantId },
        },
      });
      return { existing: null, created: row };
    });
    if (existing) return existing;
    await this.audit.append({
      eventType: EcmAuditEventType.EXCEPTION_DETECTED,
      scheduledJobId: evaluation.scheduledJobId,
      ecmExceptionId: created.id,
      summary: `Exception recorded as office authorised: ${created.kind}`,
      detail: { title: created.title, detail: note, checkInMethodGrantId: auth.grantId },
    });
    return created;
  }

  /**
   * Close open exceptions whose kinds are no longer justified by the evaluation.
   * Miss kinds are always eligible when classification is NONE; other kinds (e.g.
   * MISSING_CHECKOUT) clear when office completion / re-eval no longer desires them.
   * RESOLVED alone still appears in listOpen — close after resolve.
   */
  private async clearStaleExceptions(
    scheduledJobId: string,
    evaluationId: string,
    desiredKinds: EcmExceptionKind[],
    missedClassification: EcmMissedClassification,
  ) {
    const keep = new Set(desiredKinds);
    // Defensive: if miss classification still set, never drop that miss kind early.
    if (missedClassification === EcmMissedClassification.POTENTIAL_MISSED) {
      keep.add(EcmExceptionKind.POTENTIAL_MISSED);
    }
    if (missedClassification === EcmMissedClassification.CONFIRMED_MISSED) {
      keep.add(EcmExceptionKind.CONFIRMED_MISSED);
    }

    const open = await this.prisma.ecmException.findMany({
      where: {
        scheduledJobId,
        lifecycle: { in: OPEN_LIFECYCLES },
      },
    });
    const stale = open.filter(
      row =>
        row.kind !== EcmExceptionKind.LEFT_VISIT_AREA &&
        row.kind !== EcmExceptionKind.CARER_SOS &&
        row.kind !== EcmExceptionKind.OUTSIDE_AREA_CHECK_IN_REQUEST &&
        row.kind !== EcmExceptionKind.UNABLE_TO_START &&
        row.kind !== EcmExceptionKind.NFC_TAG_MISMATCH &&
        row.kind !== EcmExceptionKind.WELFARE_ON_ARRIVAL &&
        !keep.has(row.kind),
    );
    if (stale.length === 0) return;

    for (const row of stale) {
      const resolved =
        row.lifecycle === EcmExceptionLifecycle.RESOLVED ||
        row.lifecycle === EcmExceptionLifecycle.MANAGER_REVIEWED
          ? row
          : await this.exceptionLifecycle.transition(row.id, EcmExceptionLifecycle.RESOLVED, { systemLabel: 'the system (not needed after the visit was re-checked)' }, {
              data: {
                reasonCode: 'CLEARED_BY_REEVALUATION',
                resolutionNote:
                  'Exception cleared after visit outcome / re-evaluation.',
                resolvedAt: new Date(),
                resolvedById: null,
                firstActionAt: row.firstActionAt ?? new Date(),
                ecmVisitEvaluationId: evaluationId,
              },
            });

      if (resolved.lifecycle !== EcmExceptionLifecycle.CLOSED) {
        await this.exceptionLifecycle.transition(resolved.id, EcmExceptionLifecycle.CLOSED, { systemLabel: 'the system (not needed after the visit was re-checked)' }, {
          data: {
            closedAt: new Date(),
            closedById: null,
          },
        });
      }

      await this.audit.append({
        eventType: EcmAuditEventType.EXCEPTION_CLOSED,
        scheduledJobId,
        ecmExceptionId: row.id,
        summary: `${ecmKindLabel(row.kind)} cleared: no longer applies after the visit was re-checked`,
        detail: {
          reasonCode: 'CLEARED_BY_REEVALUATION',
          previousLifecycle: row.lifecycle,
          previousKind: row.kind,
          evaluationId,
          missedClassification,
        },
      });
    }
  }

  async raiseUnableToStart(params: {
    scheduledJobId: string;
    employeeId: string;
    reasonCode: string;
    reasonLabel: string;
    notes: string;
    /** RC1 / D2: reported without clocking in (an arrival attempt). */
    beforeClockIn?: boolean;
  }) {
    const existing = await this.prisma.ecmException.findFirst({
      where: {
        scheduledJobId: params.scheduledJobId,
        kind: EcmExceptionKind.UNABLE_TO_START,
        lifecycle: { in: OPEN_LIFECYCLES },
      },
      select: { id: true },
    });
    if (existing) return existing;

    const job = await this.prisma.scheduledJob.findFirst({
      where: { id: params.scheduledJobId, deletedAt: null },
      select: { ecmEvaluation: { select: { id: true, criticality: true } } },
    });
    const sla = await resolveSlaTargets(
      this.slaSource,
      job?.ecmEvaluation?.criticality ?? 'PRIORITY',
      { scheduledJobId: params.scheduledJobId },
    );
    const title = `Unable to start — ${params.reasonLabel}`;
    const detail = params.notes.trim() || params.reasonLabel;
    const exception = await this.prisma.ecmException.create({
      data: {
        scheduledJobId: params.scheduledJobId,
        ecmVisitEvaluationId: job?.ecmEvaluation?.id ?? null,
        kind: EcmExceptionKind.UNABLE_TO_START,
        lifecycle: EcmExceptionLifecycle.DETECTED,
        title,
        detail,
        context: {
          employeeId: params.employeeId,
          reasonCode: params.reasonCode,
          reasonLabel: params.reasonLabel,
          notes: params.notes,
          beforeClockIn: params.beforeClockIn ?? false,
        } as Prisma.InputJsonValue,
        responseTargetMinutes: sla.responseTargetMinutes,
        escalationDeadlineAt:
          sla.escalationMinutes > 0
            ? new Date(Date.now() + sla.escalationMinutes * 60_000)
            : new Date(),
      },
    });
    await this.audit.append({
      eventType: EcmAuditEventType.EXCEPTION_DETECTED,
      scheduledJobId: params.scheduledJobId,
      ecmExceptionId: exception.id,
      actorUserId: null,
      summary: title,
      detail: {
        employeeId: params.employeeId,
        reasonCode: params.reasonCode,
      },
    });
    await this.alerts.applySlaAndAlert({
      exceptionId: exception.id,
      criticality: job?.ecmEvaluation?.criticality ?? 'PRIORITY',
      notify: true,
    });
    return exception;
  }

  /**
   * The carer's answers at clock-in were worrying (welfare outcome amber or red, the person not seen, or the
   * carer asked for a manager to review). One open alert per visit; a later clock-in on the same visit adds to it.
   */
  async raiseWelfareOnArrival(params: {
    scheduledJobId: string;
    employeeId: string;
    welfareLabel: string | null;
    welfareTone: string | null;
    personSeen: boolean | null;
    requiresManagerReview: boolean;
    accessViaKeySafe: boolean | null;
  }) {
    const reasons = [
      params.welfareLabel ? params.welfareLabel : null,
      params.personSeen === false ? 'Person not seen' : null,
      params.requiresManagerReview ? 'Needs a manager to review' : null,
    ].filter((r): r is string => Boolean(r));
    const title = `Welfare concern on arrival${params.welfareLabel ? ` — ${params.welfareLabel}` : ''}`;
    const detail = [
      ...reasons,
      params.accessViaKeySafe ? 'Got in using the key safe' : null,
    ].filter(Boolean).join('. ') + '.';
    const context = {
      employeeId: params.employeeId,
      reasonLabel: reasons.join(', '),
      welfareLabel: params.welfareLabel,
      welfareTone: params.welfareTone,
      personSeen: params.personSeen,
      requiresManagerReview: params.requiresManagerReview,
    };

    const existing = await this.prisma.ecmException.findFirst({
      where: {
        scheduledJobId: params.scheduledJobId,
        kind: EcmExceptionKind.WELFARE_ON_ARRIVAL,
        lifecycle: { in: OPEN_LIFECYCLES },
      },
      select: { id: true },
    });
    if (existing) {
      return this.prisma.ecmException.update({
        where: { id: existing.id },
        data: { title, detail, context: context as Prisma.InputJsonValue },
        select: { id: true },
      });
    }

    const job = await this.prisma.scheduledJob.findFirst({
      where: { id: params.scheduledJobId, deletedAt: null },
      select: { ecmEvaluation: { select: { id: true, criticality: true } } },
    });
    // A person found on the floor or not seen is urgent whatever the visit's usual criticality.
    const criticality =
      params.welfareTone === 'bad' || params.personSeen === false
        ? 'TIME_CRITICAL'
        : (job?.ecmEvaluation?.criticality ?? 'PRIORITY');
    const sla = await resolveSlaTargets(this.slaSource, criticality, {
      scheduledJobId: params.scheduledJobId,
    });
    const exception = await this.prisma.ecmException.create({
      data: {
        scheduledJobId: params.scheduledJobId,
        ecmVisitEvaluationId: job?.ecmEvaluation?.id ?? null,
        kind: EcmExceptionKind.WELFARE_ON_ARRIVAL,
        lifecycle: EcmExceptionLifecycle.DETECTED,
        title,
        detail,
        context: context as Prisma.InputJsonValue,
        responseTargetMinutes: sla.responseTargetMinutes,
        escalationDeadlineAt:
          sla.escalationMinutes > 0
            ? new Date(Date.now() + sla.escalationMinutes * 60_000)
            : new Date(),
      },
    });
    await this.audit.append({
      eventType: EcmAuditEventType.EXCEPTION_DETECTED,
      scheduledJobId: params.scheduledJobId,
      ecmExceptionId: exception.id,
      actorUserId: null,
      summary: title,
      detail: context,
    });
    await this.alerts.applySlaAndAlert({
      exceptionId: exception.id,
      criticality,
      notify: true,
    });
    return exception;
  }

  /**
   * Carer scanned an NFC tag that is not an ACTIVE tag of this visit's client.
   * One open exception per visit; repeat attempts are counted in `context`.
   */
  async raiseNfcTagMismatch(params: {
    scheduledJobId: string;
    employeeId: string;
    uid: string;
    /** Why it didn't match, for the office. */
    detail: string;
    source: 'CHECK_IN' | 'APP_REPORT';
  }) {
    const now = new Date().toISOString();
    const existing = await this.prisma.ecmException.findFirst({
      where: {
        scheduledJobId: params.scheduledJobId,
        kind: EcmExceptionKind.NFC_TAG_MISMATCH,
        lifecycle: { in: OPEN_LIFECYCLES },
      },
      select: { id: true, context: true },
    });
    if (existing) {
      const ctx = (existing.context ?? {}) as Record<string, unknown>;
      const attempts = typeof ctx.attempts === 'number' ? ctx.attempts + 1 : 2;
      return this.prisma.ecmException.update({
        where: { id: existing.id },
        data: {
          detail: `${params.detail} (${attempts} attempts)`,
          context: {
            ...ctx,
            attempts,
            lastUid: params.uid,
            lastEmployeeId: params.employeeId,
            lastSource: params.source,
            lastAt: now,
          } as Prisma.InputJsonValue,
        },
        select: { id: true },
      });
    }

    const job = await this.prisma.scheduledJob.findFirst({
      where: { id: params.scheduledJobId, deletedAt: null },
      select: { ecmEvaluation: { select: { id: true, criticality: true } } },
    });
    const sla = await resolveSlaTargets(
      this.slaSource,
      job?.ecmEvaluation?.criticality ?? 'PRIORITY',
      { scheduledJobId: params.scheduledJobId },
    );
    const title = 'Wrong NFC tag scanned';
    const exception = await this.prisma.ecmException.create({
      data: {
        scheduledJobId: params.scheduledJobId,
        ecmVisitEvaluationId: job?.ecmEvaluation?.id ?? null,
        kind: EcmExceptionKind.NFC_TAG_MISMATCH,
        lifecycle: EcmExceptionLifecycle.DETECTED,
        title,
        detail: params.detail,
        context: {
          employeeId: params.employeeId,
          uid: params.uid,
          source: params.source,
          attempts: 1,
          firstAt: now,
        } as Prisma.InputJsonValue,
        responseTargetMinutes: sla.responseTargetMinutes,
        escalationDeadlineAt:
          sla.escalationMinutes > 0
            ? new Date(Date.now() + sla.escalationMinutes * 60_000)
            : new Date(),
      },
    });
    await this.audit.append({
      eventType: EcmAuditEventType.EXCEPTION_DETECTED,
      scheduledJobId: params.scheduledJobId,
      ecmExceptionId: exception.id,
      actorUserId: null,
      summary: title,
      detail: { employeeId: params.employeeId, uid: params.uid, source: params.source },
    });
    await this.alerts.applySlaAndAlert({
      exceptionId: exception.id,
      criticality: job?.ecmEvaluation?.criticality ?? 'PRIORITY',
      notify: true,
    });
    return exception;
  }

  async listOpen(limit = 50, serviceUserId?: string, locationId?: string) {
    await this.alerts.refreshOverdueFlags(200);
    const suWhere =
      serviceUserId || locationId
        ? {
            scheduledJob: {
              deletedAt: null,
              ...(serviceUserId ? { serviceUserId } : {}),
              ...(locationId ? scheduledJobLocationScope(locationId) : {}),
            },
          }
        : {};
    // Every visit's LEFT_VISIT_AREA card must appear — do not let the page
    // limit hide a later same-day lock behind older exceptions.
    const [sosRows, welfareRows, areaRows, mockRows, checkInRequestRows, unableToStartRows, nfcMismatchRows, otherRows] =
      await Promise.all([
      this.prisma.ecmException.findMany({
        where: {
          kind: EcmExceptionKind.CARER_SOS,
          lifecycle: { in: OPEN_LIFECYCLES },
          ...suWhere,
        },
        orderBy: [{ createdAt: 'desc' }],
        include: QUEUE_INCLUDE,
      }),
      // A worrying arrival (found on the floor, not seen, manager review asked) is never hidden by the page limit.
      this.prisma.ecmException.findMany({
        where: {
          kind: EcmExceptionKind.WELFARE_ON_ARRIVAL,
          lifecycle: { in: OPEN_LIFECYCLES },
          ...suWhere,
        },
        orderBy: [{ createdAt: 'desc' }],
        include: QUEUE_INCLUDE,
      }),
      this.prisma.ecmException.findMany({
        where: {
          kind: EcmExceptionKind.LEFT_VISIT_AREA,
          lifecycle: { in: OPEN_LIFECYCLES },
          ...suWhere,
        },
        orderBy: [{ createdAt: 'desc' }],
        include: QUEUE_INCLUDE,
      }),
      this.prisma.ecmException.findMany({
        where: {
          kind: EcmExceptionKind.MOCK_LOCATION,
          lifecycle: { in: OPEN_LIFECYCLES },
          ...suWhere,
        },
        orderBy: [{ createdAt: 'desc' }],
        include: QUEUE_INCLUDE,
      }),
      this.prisma.ecmException.findMany({
        where: {
          kind: EcmExceptionKind.OUTSIDE_AREA_CHECK_IN_REQUEST,
          lifecycle: { in: OPEN_LIFECYCLES },
          ...suWhere,
        },
        orderBy: [{ createdAt: 'desc' }],
        include: QUEUE_INCLUDE,
      }),
      this.prisma.ecmException.findMany({
        where: {
          kind: EcmExceptionKind.UNABLE_TO_START,
          lifecycle: { in: OPEN_LIFECYCLES },
          ...suWhere,
        },
        orderBy: [{ createdAt: 'desc' }],
        include: QUEUE_INCLUDE,
      }),
      // Wrong NFC tag is a field security event — never hide it behind the page limit.
      this.prisma.ecmException.findMany({
        where: {
          kind: EcmExceptionKind.NFC_TAG_MISMATCH,
          lifecycle: { in: OPEN_LIFECYCLES },
          ...suWhere,
        },
        orderBy: [{ createdAt: 'desc' }],
        include: QUEUE_INCLUDE,
      }),
      this.prisma.ecmException.findMany({
        where: {
          kind: {
            notIn: [
              EcmExceptionKind.CARER_SOS,
              EcmExceptionKind.WELFARE_ON_ARRIVAL,
              EcmExceptionKind.LEFT_VISIT_AREA,
              EcmExceptionKind.MOCK_LOCATION,
              EcmExceptionKind.OUTSIDE_AREA_CHECK_IN_REQUEST,
              EcmExceptionKind.UNABLE_TO_START,
              EcmExceptionKind.NFC_TAG_MISMATCH,
            ],
          },
          lifecycle: { in: OPEN_LIFECYCLES },
          ...suWhere,
        },
        orderBy: [{ overdue: 'desc' }, { createdAt: 'desc' }],
        take: Math.min(limit, 100),
        include: QUEUE_INCLUDE,
      }),
    ]);
    const reservedIds = new Set(
      [
        ...sosRows,
        ...welfareRows,
        ...areaRows,
        ...mockRows,
        ...checkInRequestRows,
        ...unableToStartRows,
        ...nfcMismatchRows,
      ].map(
        (row) => row.id,
      ),
    );
    const rows = [
      ...sosRows,
      ...welfareRows,
      ...areaRows,
      ...mockRows,
      ...checkInRequestRows,
      ...unableToStartRows,
      ...nfcMismatchRows,
      ...otherRows.filter((row) => !reservedIds.has(row.id)),
    ];
    return { data: await this.mapQueueRows(rows) };
  }

  /** One queue card per alert: visit, client, carers, check-in location, area lock, SOS, reasons. */
  private async mapQueueRows(rows: EcmQueueRow[]) {
    const mockedJobIds = await this.mockedVisitJobIds(
      rows.map((row) => row.scheduledJobId),
    );
    const checkInLocations = await this.loadCheckInLocationsByJobIds(
      rows.map((row) => row.scheduledJobId),
    );
    // Shown next to the clock-in location, e.g. NFC-verified but GPS outside the area, and (RC2)
    // the trust summary for every visit with a check-in, also a Manual one without a location.
    const checkInMethods = await loadCheckInMethodsByJobIds(
      this.prisma,
      rows.map((row) => row.scheduledJobId),
    );
    const visitIds = rows
      .map((row) => row.scheduledJob.visits[0]?.id)
      .filter((id): id is string => Boolean(id));
    const visitRefs = await loadVisitRefsByScheduledVisitIds(this.prisma, visitIds);
    // Carer's own early / late / early-finish reason for the queue card (read-only).
    const reasonJobIds = [
      ...new Set(
        rows.filter((row) => ecmKindUsesCarerReasons(row.kind)).map((row) => row.scheduledJobId),
      ),
    ];
    const reasonJobMeta =
      reasonJobIds.length === 0
        ? new Map<string, unknown>()
        : new Map(
            (
              await this.prisma.scheduledJob.findMany({
                where: { id: { in: reasonJobIds } },
                select: { id: true, metadata: true },
              })
            ).map((job) => [job.id, job.metadata as unknown] as const),
          );
    const ackIds = [
      ...new Set(
        rows.map((row) => row.acknowledgedById).filter((id): id is string => Boolean(id)),
      ),
    ];
    const ackUsers =
      ackIds.length === 0
        ? []
        : await this.prisma.user.findMany({
            where: { id: { in: ackIds } },
            select: { id: true, firstName: true, lastName: true, email: true },
          });
    const ackNames = new Map(
      ackUsers.map((user) => [user.id, displayUserName(user) ?? user.id]),
    );
    const orgSettings = await this.prisma.organisationGeneralSettings.findFirst({
      select: { timezone: true },
    });
    const timeZone = getOperationalTimeZone(orgSettings?.timezone);
    return rows.map((r) => {
        const start = r.scheduledJob.scheduledStartDateTime;
        const end = r.scheduledJob.scheduledEndDateTime;
        const carers = r.scheduledJob.allocations.map((a) => {
          const name = [a.employee.personalDetail?.firstName, a.employee.personalDetail?.lastName]
            .filter(Boolean)
            .join(' ')
            .trim();
          return {
            employeeId: a.employee.id,
            name: name || a.employee.id,
            isLeadCarer: a.isLeadCarer,
          };
        });
        return {
          id: r.id,
          scheduledJobId: r.scheduledJobId,
          kind: r.kind,
          lifecycle: r.lifecycle,
          title: r.title,
          detail: r.detail,
          overdue: r.overdue,
          responseTargetMinutes: r.responseTargetMinutes,
          escalationDeadlineAt: r.escalationDeadlineAt?.toISOString() ?? null,
          acknowledgedAt: r.acknowledgedAt?.toISOString() ?? null,
          acknowledgedById: r.acknowledgedById,
          acknowledgedByName: r.acknowledgedById
            ? ackNames.get(r.acknowledgedById) ?? null
            : null,
          createdAt: r.createdAt.toISOString(),
          jobName: r.scheduledJob.jobName,
          jobStatus: r.scheduledJob.status,
          visitRef:
            (r.scheduledJob.visits[0]?.id
              ? visitRefs.get(r.scheduledJob.visits[0]!.id)
              : null) ??
            r.scheduledJob.visits[0]?.visitRef ??
            null,
          plannedDate: dayKeyInTimeZone(start, timeZone),
          plannedStartDateTime: start.toISOString(),
          plannedEndDateTime: end?.toISOString() ?? null,
          carers,
          serviceUserId: r.scheduledJob.serviceUserId,
          serviceUserName:
            r.scheduledJob.serviceUser.preferredName?.trim() ||
            [r.scheduledJob.serviceUser.firstName, r.scheduledJob.serviceUser.lastName]
              .filter(Boolean)
              .join(' '),
          /** Queue card heading: legal name with preferred name in brackets. */
          serviceUserFullName: (() => {
            const su = r.scheduledJob.serviceUser;
            const legal = [su.firstName, su.lastName].filter(Boolean).join(' ').trim();
            const preferred = su.preferredName?.trim();
            const same = (a?: string | null) => Boolean(a && preferred && a.trim().toLowerCase() === preferred.toLowerCase());
            return legal && preferred && !same(legal) && !same(su.firstName)
              ? `${legal} (${preferred})`
              : legal || preferred || '';
          })(),
          clockedInAt:
            r.scheduledJob.visits[0]?.actualStartDateTime?.toISOString() ?? null,
          hasMockLocation:
            r.kind === EcmExceptionKind.MOCK_LOCATION ||
            mockedJobIds.has(r.scheduledJobId) ||
            (r.kind === EcmExceptionKind.CARER_SOS &&
              Boolean(parseCarerSosContext(r.context).isMockedLocation)),
          areaLock: r.visitAreaLock
            ? {
                status: r.visitAreaLock.status,
                lockedAt: r.visitAreaLock.lockedAt.toISOString(),
                allowedAt: r.visitAreaLock.allowedAt?.toISOString() ?? null,
                allowedByName: r.visitAreaLock.allowedByName,
                allowNote: r.visitAreaLock.allowNote,
                employeeId: r.visitAreaLock.employeeId,
                latitude: toCoord(r.visitAreaLock.latitude),
                longitude: toCoord(r.visitAreaLock.longitude),
                distanceMeters: r.visitAreaLock.distanceMeters,
              }
            : null,
          checkInLocation: (() => {
            const loc = checkInLocations.get(r.scheduledJobId);
            if (!loc) return null;
            const method = checkInMethods.get(r.scheduledJobId);
            return {
              ...loc,
              methodCode: method?.code ?? null,
              methodLabel: method?.label ?? null,
            };
          })(),
          // RC2 / A3: "Office authorised Manual · by X" / "Mock location" on the queue card.
          attendanceTrust: checkInMethods.get(r.scheduledJobId)?.trust ?? null,
          sos:
            r.kind === EcmExceptionKind.CARER_SOS
              ? mapCarerSosAlert(r, {
                  acknowledgedByName: r.acknowledgedById
                    ? ackNames.get(r.acknowledgedById) ?? null
                    : null,
                })
              : null,
          carerReasons: ecmKindUsesCarerReasons(r.kind)
            ? buildEcmCarerReasons({
                kind: r.kind,
                metadata: reasonJobMeta.get(r.scheduledJobId),
                carers,
              })
            : [],
          checkInMethodRequest: r.checkInMethodGrant
            ? mapVisitCheckInMethodGrant(r.checkInMethodGrant, {
                employeeName:
                  carers.find((c) => c.employeeId === r.checkInMethodGrant?.employeeId)
                    ?.name ?? null,
              })
            : null,
        };
      });
  }

  /**
   * A3: the office queue grouped by visit and paged per visit, so a visit's newer alerts can't
   * fall off the page (A13) and each card shows every tag. Visits are ordered by their most
   * urgent alert (safety kinds first, as in the flat queue), then response overdue, then newest.
   */
  async listQueueByVisit(opts: {
    page?: number;
    limit?: number;
    serviceUserId?: string;
    locationId?: string;
    /** Inclusive planned days (YYYY-MM-DD) in the organisation's zone. */
    dateFrom?: string;
    dateTo?: string;
    /** Only visits with this tag: an alert kind, OVERDUE or MOCK_LOCATION. */
    tag?: string;
    /** Notification deep link: this visit goes first on page 1, so paging can't hide it. */
    focusJobId?: string;
  }) {
    await this.alerts.refreshOverdueFlags(200);
    const page = Math.max(1, Math.floor(opts.page ?? 1));
    let planned: Prisma.DateTimeFilter | undefined;
    if (opts.dateFrom || opts.dateTo) {
      const tz = getOperationalTimeZone(
        (await this.prisma.organisationGeneralSettings.findFirst({ select: { timezone: true } }))?.timezone,
      );
      planned = {
        ...(opts.dateFrom ? { gte: operationalDayBounds(opts.dateFrom, tz).start } : {}),
        ...(opts.dateTo ? { lte: operationalDayBounds(opts.dateTo, tz).end } : {}),
      };
    }
    const limit = Math.min(100, Math.max(1, Math.floor(opts.limit ?? 25)));
    const where: Prisma.EcmExceptionWhereInput = {
      lifecycle: { in: OPEN_LIFECYCLES },
      ...(opts.serviceUserId || opts.locationId || planned
        ? {
            scheduledJob: {
              deletedAt: null,
              // A visit still missing its clock-out is shown whatever period is chosen.
              ...(planned
                ? {
                    OR: [
                      { scheduledStartDateTime: planned },
                      {
                        ecmExceptions: {
                          some: {
                            kind: EcmExceptionKind.MISSING_CHECKOUT,
                            lifecycle: { in: OPEN_LIFECYCLES },
                          },
                        },
                      },
                    ],
                  }
                : {}),
              ...(opts.serviceUserId ? { serviceUserId: opts.serviceUserId } : {}),
              // In AND: the location filter may have an OR of its own.
              ...(opts.locationId ? { AND: [scheduledJobLocationScope(opts.locationId)] } : {}),
            },
          }
        : {}),
    };
    const light = await this.prisma.ecmException.findMany({
      where,
      select: { id: true, scheduledJobId: true, kind: true, overdue: true, createdAt: true },
    });
    const mocked = await this.mockedVisitJobIds(light.map((r) => r.scheduledJobId));
    const allGroups = groupQueueByVisit(light, opts.focusJobId);
    const tagsByJob = queueTagsByVisit(light, mocked);
    const tagCounts: Record<string, number> = {};
    for (const tags of tagsByJob.values()) {
      for (const t of tags) tagCounts[t] = (tagCounts[t] ?? 0) + 1;
    }
    const tag = opts.tag && opts.tag !== 'all' ? opts.tag : null;
    const groups = tag
      ? allGroups.filter((g) => tagsByJob.get(g.scheduledJobId)?.has(tag))
      : allGroups;
    const pageGroups = groups.slice((page - 1) * limit, page * limit);
    const ids = pageGroups.flatMap((g) => g.exceptionIds);
    const rows = ids.length
      ? await this.prisma.ecmException.findMany({
          where: { id: { in: ids } },
          include: QUEUE_INCLUDE,
          orderBy: [{ createdAt: 'desc' }],
        })
      : [];
    const mapped = await this.mapQueueRows(rows);
    const byJob = new Map<string, typeof mapped>();
    for (const m of mapped) {
      const list = byJob.get(m.scheduledJobId) ?? [];
      list.push(m);
      byJob.set(m.scheduledJobId, list);
    }
    return {
      data: pageGroups.map((g) => {
        const exceptions = (byJob.get(g.scheduledJobId) ?? []).sort(
          (a, b) => queueKindRank(a.kind) - queueKindRank(b.kind) || b.createdAt.localeCompare(a.createdAt),
        );
        const first = exceptions[0];
        return {
          scheduledJobId: g.scheduledJobId,
          openCount: exceptions.length,
          overdueCount: exceptions.filter((e) => e.overdue).length,
          /** Every open alert kind on the visit, most urgent first. */
          tags: [...new Set(exceptions.map((e) => e.kind))],
          topKind: first?.kind ?? null,
          latestAt: g.latestAt.toISOString(),
          jobName: first?.jobName ?? null,
          jobStatus: first?.jobStatus ?? null,
          visitRef: first?.visitRef ?? null,
          plannedDate: first?.plannedDate ?? null,
          plannedStartDateTime: first?.plannedStartDateTime ?? null,
          plannedEndDateTime: first?.plannedEndDateTime ?? null,
          serviceUserId: first?.serviceUserId ?? null,
          serviceUserName: first?.serviceUserName ?? null,
          serviceUserFullName: first?.serviceUserFullName ?? null,
          carers: first?.carers ?? [],
          clockedInAt: first?.clockedInAt ?? null,
          checkInLocation: first?.checkInLocation ?? null,
          hasMockLocation: exceptions.some((e) => e.hasMockLocation),
          exceptions,
        };
      }),
      meta: {
        page,
        limit,
        total: groups.length,
        totalPages: Math.max(1, Math.ceil(groups.length / limit)),
        openAlerts: light.length,
        /** Visits with open alerts before the tag filter. */
        totalVisits: allGroups.length,
        /** Visits per tag across every page (A13: counts never limited to one page). */
        tagCounts,
      },
    };
  }

  async acknowledge(id: string, userId: string, note?: string) {
    const row = await this.requireOpen(id);
    const firstAck = !row.acknowledgedAt;
    const updated = await this.exceptionLifecycle.transition(id, EcmExceptionLifecycle.ACKNOWLEDGED, { userId }, {
      data: {
        acknowledgedAt: new Date(),
        acknowledgedById: userId,
        ownerUserId: row.ownerUserId ?? userId,
        firstActionAt: row.firstActionAt ?? new Date(),
        resolutionNote: note?.trim() || row.resolutionNote,
      },
    });
    await this.audit.append({
      eventType: EcmAuditEventType.EXCEPTION_ACKNOWLEDGED,
      scheduledJobId: updated.scheduledJobId,
      ecmExceptionId: updated.id,
      actorUserId: userId,
      summary: `${ecmKindLabel(updated.kind)} acknowledged`,
      detail: { note: note ?? null },
    });
    let fcm: FcmSendReport;
    if (!firstAck) {
      fcm = fcmReport({ ready: false, reason: 'NOT_FIRST_ACK' });
    } else if (updated.kind !== EcmExceptionKind.CARER_SOS) {
      fcm = fcmReport({ ready: false, reason: 'NOT_SOS' });
    } else if ((updated.context as { test?: unknown } | null)?.test === true) {
      // A test SOS (Administration › Test office alerts): the carer named on it never hears about it.
      fcm = fcmReport({ ready: false, reason: 'HELD', error: 'Test alert: the carer is not notified.' });
    } else {
      const employeeId = parseCarerSosContext(updated.context).employeeId?.trim();
      if (!employeeId) {
        fcm = fcmReport({ ready: false, reason: 'NO_EMPLOYEE' });
      } else {
        fcm = await this.carerPush.notifySafe({
          employeeIds: [employeeId],
          kind: CarerVisitPushKind.SOS_ACKNOWLEDGED,
          title: 'Office acknowledged your SOS',
          body: 'The office has seen your alert and is responding.',
          scheduledJobId: updated.scheduledJobId,
        });
      }
    }
    return { ...updated, fcm };
  }

  async resolve(id: string, userId: string, reasonCode: string, note?: string) {
    const row = await this.requireOpen(id);
    if (!reasonCode?.trim()) {
      throw new BadRequestException('reasonCode is required');
    }
    await this.assertClockOutRecorded(row);
    if (row.kind === EcmExceptionKind.CARER_SOS) {
      const outcome = reasonCode.trim().toUpperCase();
      if (!isSosOutcomeCode(outcome) && !sosOutcomeLabel(outcome)) {
        throw new BadRequestException('Choose a SOS outcome');
      }
      reasonCode = outcome;
    }
    const updated = await this.exceptionLifecycle.transition(id, EcmExceptionLifecycle.RESOLVED, { userId }, {
      data: {
        reasonCode: reasonCode.trim(),
        resolutionNote: note?.trim() || null,
        resolvedAt: new Date(),
        resolvedById: userId,
        firstActionAt: row.firstActionAt ?? new Date(),
      },
    });
    await this.audit.append({
      eventType: EcmAuditEventType.EXCEPTION_RESOLVED,
      scheduledJobId: updated.scheduledJobId,
      ecmExceptionId: updated.id,
      actorUserId: userId,
      summary: `${ecmKindLabel(updated.kind)} resolved: ${humaniseCode(reasonCode.trim())}`,
      detail: { reasonCode: reasonCode.trim(), note: note ?? null },
    });
    await this.visitAlerts?.reconcileSafe(updated.scheduledJobId);
    return updated;
  }

  async closeSos(
    id: string,
    userId: string,
    actionCode: string,
    outcomeCode: string,
    note?: string,
    actionNote?: string,
  ) {
    const row = await this.requireOpen(id);
    if (row.kind !== EcmExceptionKind.CARER_SOS) {
      throw new BadRequestException('Only a carer SOS can be closed with an outcome');
    }
    if (!row.acknowledgedAt) {
      throw new BadRequestException('Acknowledge the SOS before closing');
    }
    const parsed = parseSosClosePayload(actionCode, outcomeCode, note, actionNote);
    if (!parsed.ok) throw new BadRequestException(parsed.message);

    const now = new Date();
    const nextContext = {
      ...parseCarerSosContext(row.context),
      officeActionCode: parsed.actionCode,
      officeActionNote: parsed.actionNote,
    };
    const updated = await this.exceptionLifecycle.transition(id, EcmExceptionLifecycle.CLOSED, { userId }, {
      data: {
        reasonCode: parsed.outcomeCode,
        resolutionNote: parsed.note ?? row.resolutionNote,
        context: nextContext as Prisma.InputJsonValue,
        resolvedAt: row.resolvedAt ?? now,
        resolvedById: row.resolvedById ?? userId,
        closedAt: now,
        closedById: userId,
        firstActionAt: row.firstActionAt ?? now,
      },
    });
    await this.audit.append({
      eventType: EcmAuditEventType.EXCEPTION_RESOLVED,
      scheduledJobId: updated.scheduledJobId,
      ecmExceptionId: updated.id,
      actorUserId: userId,
      summary: `${ecmKindLabel(updated.kind)} resolved: ${humaniseCode(parsed.outcomeCode)}`,
      detail: {
        actionCode: parsed.actionCode,
        reasonCode: parsed.outcomeCode,
        note: parsed.note,
      },
    });
    await this.audit.append({
      eventType: EcmAuditEventType.EXCEPTION_CLOSED,
      scheduledJobId: updated.scheduledJobId,
      ecmExceptionId: updated.id,
      actorUserId: userId,
      summary: `${ecmKindLabel(updated.kind)} closed: ${humaniseCode(parsed.outcomeCode)}`,
      detail: {
        actionCode: parsed.actionCode,
        reasonCode: parsed.outcomeCode,
        note: parsed.note,
      },
    });
    await this.visitAlerts?.reconcileSafe(updated.scheduledJobId);
    return updated;
  }

  async listSosForVisit(scheduledJobId: string) {
    const rows = await this.prisma.ecmException.findMany({
      where: { scheduledJobId, kind: EcmExceptionKind.CARER_SOS },
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        title: true,
        detail: true,
        lifecycle: true,
        createdAt: true,
        context: true,
        acknowledgedAt: true,
        acknowledgedById: true,
        reasonCode: true,
        resolutionNote: true,
        closedAt: true,
        closedById: true,
      },
    });
    const nameIds = [
      ...new Set(
        rows
          .flatMap((row) => [row.acknowledgedById, row.closedById])
          .filter((id): id is string => Boolean(id)),
      ),
    ];
    const users =
      nameIds.length === 0
        ? []
        : await this.prisma.user.findMany({
            where: { id: { in: nameIds } },
            select: { id: true, firstName: true, lastName: true, email: true },
          });
    const names = new Map(users.map((user) => [user.id, displayUserName(user) ?? user.id]));
    return {
      data: rows.map((row) =>
        mapCarerSosAlert(row, {
          acknowledgedByName: row.acknowledgedById
            ? names.get(row.acknowledgedById) ?? null
            : null,
          closedByName: row.closedById ? names.get(row.closedById) ?? null : null,
        }),
      ),
    };
  }

  async close(id: string, userId: string, note?: string) {
    const row = await this.prisma.ecmException.findUnique({ where: { id } });
    if (!row) throw new NotFoundException('Exception not found');
    if (
      row.lifecycle !== EcmExceptionLifecycle.RESOLVED &&
      row.lifecycle !== EcmExceptionLifecycle.MANAGER_REVIEWED
    ) {
      throw new BadRequestException('Resolve the exception before closing');
    }
    await this.assertClockOutRecorded(row);
    const updated = await this.exceptionLifecycle.transition(id, EcmExceptionLifecycle.CLOSED, { userId }, {
      data: {
        closedAt: new Date(),
        closedById: userId,
        resolutionNote: note?.trim() || row.resolutionNote,
      },
    });
    await this.audit.append({
      eventType: EcmAuditEventType.EXCEPTION_CLOSED,
      scheduledJobId: updated.scheduledJobId,
      ecmExceptionId: updated.id,
      actorUserId: userId,
      summary: `${ecmKindLabel(updated.kind)} closed`,
      detail: { note: note ?? null },
    });
    await this.visitAlerts?.reconcileSafe(updated.scheduledJobId);
    return updated;
  }

  /** A missing clock-out alert goes away by recording the clock-out, not by closing the alert. */
  private async assertClockOutRecorded(row: { kind: EcmExceptionKind; scheduledJobId: string }) {
    if (row.kind !== EcmExceptionKind.MISSING_CHECKOUT) return;
    const evaluation = await this.prisma.ecmVisitEvaluation.findUnique({
      where: { scheduledJobId: row.scheduledJobId },
      select: {
        actualCheckInAt: true,
        actualCheckOutAt: true,
        plannedEndDateTime: true,
        scheduledJob: { select: { status: true } },
      },
    });
    if (!evaluation || !isClockOutMissing(evaluation, evaluation.scheduledJob.status)) return;
    throw new BadRequestException(
      'This visit still has no clock-out. Record the clock-out on the visit; the alert then closes by itself.',
    );
  }

  private async requireOpen(id: string) {
    const row = await this.prisma.ecmException.findUnique({ where: { id } });
    if (!row) throw new NotFoundException('Exception not found');
    if (!OPEN_LIFECYCLES.includes(row.lifecycle)) {
      throw new BadRequestException(`Exception is already ${row.lifecycle}`);
    }
    return row;
  }

  private async loadCheckInLocationsByJobIds(jobIds: string[]): Promise<
    Map<
      string,
      {
        latitude: number
        longitude: number
        accuracyMeters: number | null
        distanceMeters: number | null
        outsideGeofence: boolean
        isMockLocation: boolean
        occurredAt: string
        employeeId: string
      }
    >
  > {
    const unique = [...new Set(jobIds.filter(Boolean))];
    const map = new Map<
      string,
      {
        latitude: number
        longitude: number
        accuracyMeters: number | null
        distanceMeters: number | null
        outsideGeofence: boolean
        isMockLocation: boolean
        occurredAt: string
        employeeId: string
      }
    >();
    if (unique.length === 0) return map;
    const events = await this.prisma.visitAttendanceEvent.findMany({
      where: {
        supersededByResetId: null,
        scheduledJobId: { in: unique },
        eventType: VisitAttendanceEventType.CHECK_IN,
      },
      orderBy: { occurredAt: 'desc' },
      select: {
        scheduledJobId: true,
        employeeId: true,
        occurredAt: true,
        latitude: true,
        longitude: true,
        accuracyMeters: true,
        distanceMeters: true,
        outsideGeofence: true,
        isMockLocation: true,
      },
    });
    for (const event of events) {
      if (map.has(event.scheduledJobId)) continue;
      const latitude = toCoord(event.latitude);
      const longitude = toCoord(event.longitude);
      if (latitude == null || longitude == null) continue;
      map.set(event.scheduledJobId, {
        latitude,
        longitude,
        accuracyMeters: toCoord(event.accuracyMeters),
        distanceMeters: event.distanceMeters,
        outsideGeofence: event.outsideGeofence,
        isMockLocation: event.isMockLocation,
        occurredAt: event.occurredAt.toISOString(),
        employeeId: event.employeeId,
      });
    }
    return map;
  }

  private async mockedVisitJobIds(jobIds: string[]): Promise<Set<string>> {
    const unique = [...new Set(jobIds.filter(Boolean))];
    if (unique.length === 0) return new Set();
    const events = await this.prisma.visitAttendanceEvent.findMany({
      where: {
        supersededByResetId: null,
        scheduledJobId: { in: unique },
        isMockLocation: true,
      },
      select: { scheduledJobId: true },
    });
    return new Set(events.map((event) => event.scheduledJobId));
  }
}
