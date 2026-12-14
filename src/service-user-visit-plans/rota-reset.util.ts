/**
 * RP-90: what "Reset this person's rota" may remove, and what it must keep.
 *
 * A reset only removes future, unworked visits and draft or unstarted plans. Anything that is in the
 * past, started, checked in, worked, priced, charge-locked, on an invoice or paid is kept, so care
 * records, billing and payroll never lose a row. Pure functions: the service loads the rows, these decide.
 */
import type { ScheduledJobStatus, ScheduledVisitStatus, VisitPlanStatus } from '@prisma/client';

export type RotaResetKeptReason =
  | 'IN_THE_PAST'
  | 'WITHIN_NOTICE_WINDOW'
  | 'COMPLETED'
  | 'CHECKED_IN'
  | 'ALREADY_CANCELLED'
  | 'MISSED_OR_NEEDS_ATTENTION'
  | 'CARE_RECORDED'
  | 'PRICED'
  | 'CHARGE_LOCKED'
  | 'ON_INVOICE'
  | 'PAID'
  | 'IN_TIMEBANK';

export const ROTA_RESET_KEPT_REASON_LABEL: Record<RotaResetKeptReason, string> = {
  IN_THE_PAST: 'Visit time has passed',
  WITHIN_NOTICE_WINDOW: 'Starts within the notice window set in Settings > Dom Care',
  COMPLETED: 'Visit completed',
  CHECKED_IN: 'A carer has checked in or the visit has started',
  ALREADY_CANCELLED: 'Already cancelled or called off (kept as a record)',
  MISSED_OR_NEEDS_ATTENTION: 'Marked missed or needs attention',
  CARE_RECORDED: 'Care has been recorded against it (tasks, notes, consent or actions)',
  PRICED: 'Priced for pay or billing (visit reconciliation exists)',
  CHARGE_LOCKED: 'Charge locked by an approved invoice run',
  ON_INVOICE: 'On an invoice',
  PAID: 'Included in a pay run',
  IN_TIMEBANK: "Counted in the person's timebank",
};

/** Job statuses a reset may remove. Everything else already records something that happened. */
const REMOVABLE_JOB_STATUSES: ReadonlySet<ScheduledJobStatus> = new Set<ScheduledJobStatus>([
  'DRAFT',
  'UNALLOCATED',
  'ALLOCATED',
]);

export type RotaResetJobFacts = {
  id: string;
  status: ScheduledJobStatus;
  scheduledStartDateTime: Date;
  visits: Array<{
    status: ScheduledVisitStatus;
    actualStartDateTime: Date | null;
    actualEndDateTime: Date | null;
  }>;
  /** Check-ins / attendance evidence. */
  attendanceEvents: number;
  /** Care recorded: task completions, visit actions, voice notes, consents. */
  careRecords: number;
  timebankEntries: number;
  reconciliations: Array<{
    chargeLockedByInvoiceRunId: string | null;
    includedInInvoiceRunId: string | null;
    includedInPayrollRunId: string | null;
    paidByUkPayrollRunId: string | null;
  }>;
  /** Invoice lines that point at this job's cancellation (late-cancellation charge). */
  cancellationOnInvoice: boolean;
};

/** Every reason this job must be kept; an empty list means the reset may remove it. */
export function rotaResetKeptReasons(
  job: RotaResetJobFacts,
  now: Date,
  noticeHours: number,
): RotaResetKeptReason[] {
  const reasons: RotaResetKeptReason[] = [];
  const start = job.scheduledStartDateTime.getTime();
  if (start <= now.getTime()) reasons.push('IN_THE_PAST');
  else if (start <= now.getTime() + noticeHours * 3_600_000) reasons.push('WITHIN_NOTICE_WINDOW');

  const visitStatuses = new Set(job.visits.map((v) => v.status));
  if (job.status === 'COMPLETED' || job.status === 'PARTIALLY_COMPLETED' || job.status === 'NOT_DELIVERED' || visitStatuses.has('COMPLETED') || visitStatuses.has('PARTIALLY_COMPLETED') || visitStatuses.has('NOT_DELIVERED')) {
    reasons.push('COMPLETED');
  }
  if (
    job.status === 'IN_PROGRESS' ||
    visitStatuses.has('STARTED') ||
    job.attendanceEvents > 0 ||
    job.visits.some((v) => v.actualStartDateTime || v.actualEndDateTime)
  ) {
    reasons.push('CHECKED_IN');
  }
  if (job.status === 'CANCELLED' || job.status === 'CALLED_OFF' || visitStatuses.has('CANCELLED') || visitStatuses.has('CALLED_OFF')) {
    reasons.push('ALREADY_CANCELLED');
  }
  if (job.status === 'MISSED' || job.status === 'NEEDS_ATTENTION' || visitStatuses.has('MISSED') || visitStatuses.has('NEEDS_ATTENTION')) {
    reasons.push('MISSED_OR_NEEDS_ATTENTION');
  }
  if (job.careRecords > 0) reasons.push('CARE_RECORDED');
  if (job.reconciliations.length > 0) reasons.push('PRICED');
  if (job.reconciliations.some((r) => r.chargeLockedByInvoiceRunId)) reasons.push('CHARGE_LOCKED');
  if (job.reconciliations.some((r) => r.includedInInvoiceRunId) || job.cancellationOnInvoice) reasons.push('ON_INVOICE');
  if (job.reconciliations.some((r) => r.includedInPayrollRunId || r.paidByUkPayrollRunId)) reasons.push('PAID');
  if (job.timebankEntries > 0) reasons.push('IN_TIMEBANK');

  // Any status outside the removable set that no rule above named is still kept.
  if (!reasons.length && !REMOVABLE_JOB_STATUSES.has(job.status)) reasons.push('MISSED_OR_NEEDS_ATTENTION');
  return reasons;
}

export type RotaResetPlanKeptReason = 'IN_FORCE' | 'ENDED' | 'HAS_KEPT_VISITS';

export const ROTA_RESET_PLAN_KEPT_REASON_LABEL: Record<RotaResetPlanKeptReason, string> = {
  IN_FORCE: 'The plan has started; change it with amend, suspend or end on the plan',
  ENDED: 'Ended plan (kept as history)',
  HAS_KEPT_VISITS: 'Visits that were kept belong to this plan',
};

export type RotaResetPlanFacts = {
  id: string;
  status: VisitPlanStatus;
  effectiveFrom: Date;
};

/**
 * A plan the reset may remove is draft data or a plan that has not started yet, with no kept visit on it.
 * A plan in force, an ended plan, or one that kept visits point at stays.
 */
export function rotaResetPlanKeptReason(
  plan: RotaResetPlanFacts,
  now: Date,
  planIdsWithKeptVisits: ReadonlySet<string>,
): RotaResetPlanKeptReason | null {
  if (planIdsWithKeptVisits.has(plan.id)) return 'HAS_KEPT_VISITS';
  if (plan.status === 'DRAFT') return null;
  if (plan.status === 'ENDED') return 'ENDED';
  return plan.effectiveFrom.getTime() > now.getTime() ? null : 'IN_FORCE';
}
