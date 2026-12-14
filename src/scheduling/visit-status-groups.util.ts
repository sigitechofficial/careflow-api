import { ScheduledJobStatus, ScheduledVisitStatus } from '@prisma/client';

/**
 * Shared answers to "which statuses count as …" for visits and jobs (D1 / X24).
 *
 * `NOT_DELIVERED` is a visit the carer attended (or tried to) where care was not delivered.
 * Before D1 those visits were saved as COMPLETED with `metadata.careNotDelivered`, so every
 * list that held COMPLETED also held them. Use these groups instead of hand-written lists so a
 * new status is decided once, here:
 *
 * - **closed after attendance**: the visit is over and the carer was there. Reminders, missed-
 *   visit and missing-checkout alerts must leave it alone; worked time counts for pay and
 *   billing exactly as before D1.
 * - **care delivered**: care actually happened (fully or partly). Only these count as
 *   "completed" in KPIs, reports and the "Done" label.
 * - **terminal**: nothing more will happen on the visit (closed after attendance, missed,
 *   cancelled, called off).
 */

export const CARE_DELIVERED_VISIT_STATUSES: readonly ScheduledVisitStatus[] = [
  ScheduledVisitStatus.COMPLETED,
  ScheduledVisitStatus.PARTIALLY_COMPLETED,
];

export const CLOSED_AFTER_ATTENDANCE_VISIT_STATUSES: readonly ScheduledVisitStatus[] = [
  ...CARE_DELIVERED_VISIT_STATUSES,
  ScheduledVisitStatus.NOT_DELIVERED,
];

export const TERMINAL_VISIT_STATUSES: readonly ScheduledVisitStatus[] = [
  ...CLOSED_AFTER_ATTENDANCE_VISIT_STATUSES,
  ScheduledVisitStatus.MISSED,
  ScheduledVisitStatus.CANCELLED,
  ScheduledVisitStatus.CALLED_OFF,
];

export const CARE_DELIVERED_JOB_STATUSES: readonly ScheduledJobStatus[] = [
  ScheduledJobStatus.COMPLETED,
  ScheduledJobStatus.PARTIALLY_COMPLETED,
];

export const CLOSED_AFTER_ATTENDANCE_JOB_STATUSES: readonly ScheduledJobStatus[] = [
  ...CARE_DELIVERED_JOB_STATUSES,
  ScheduledJobStatus.NOT_DELIVERED,
];

export const TERMINAL_JOB_STATUSES: readonly ScheduledJobStatus[] = [
  ...CLOSED_AFTER_ATTENDANCE_JOB_STATUSES,
  ScheduledJobStatus.MISSED,
  ScheduledJobStatus.CANCELLED,
  ScheduledJobStatus.CALLED_OFF,
];

type StatusLike = string | null | undefined;

const has = (list: readonly string[], status: StatusLike) =>
  status != null && list.includes(status);

export function isCareDeliveredStatus(status: StatusLike): boolean {
  return has(CARE_DELIVERED_VISIT_STATUSES, status);
}

export function isClosedAfterAttendanceStatus(status: StatusLike): boolean {
  return has(CLOSED_AFTER_ATTENDANCE_VISIT_STATUSES, status);
}

export function isNotDeliveredStatus(status: StatusLike): boolean {
  return status === ScheduledVisitStatus.NOT_DELIVERED;
}

/**
 * Not-delivered from the status, or — for one release — from pre-D1 job metadata
 * (`careNotDelivered`), in case a row was written by an older build after the backfill.
 */
export function isVisitNotDelivered(
  status: StatusLike,
  metadata?: Record<string, unknown> | null,
): boolean {
  if (isNotDeliveredStatus(status)) return true;
  return metadata?.careNotDelivered === true;
}

/** Nothing more will happen on the job (closed after attendance, missed, cancelled, called off). */
export function isTerminalJobStatus(status: StatusLike): boolean {
  return has(TERMINAL_JOB_STATUSES, status);
}
