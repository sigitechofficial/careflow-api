import { Prisma, ScheduledJobStatus } from '@prisma/client';

/**
 * SU Visits tab groups (2 Dec 2026, user decisions): All, Completed, Upcoming, In progress, Past.
 * - Completed: job COMPLETED / PARTIALLY_COMPLETED.
 * - In progress: job IN_PROGRESS.
 * - Upcoming: starts after now and still to happen (not cancelled / called off / missed / done).
 * - Past: start time has passed and not completed or in progress (missed, cancelled, not recorded).
 * Cancelled visits still ahead count only in All.
 */
export const SU_VISIT_BUCKET_KEYS = ['all', 'completed', 'upcoming', 'inProgress', 'past'] as const;
export type SuVisitBucketKey = (typeof SU_VISIT_BUCKET_KEYS)[number];

const DONE: ScheduledJobStatus[] = [ScheduledJobStatus.COMPLETED, ScheduledJobStatus.PARTIALLY_COMPLETED];
const NOT_UPCOMING: ScheduledJobStatus[] = [
  // Not delivered is over but not "completed": it shows under Past (D1).
  ScheduledJobStatus.NOT_DELIVERED,
  ...DONE,
  ScheduledJobStatus.IN_PROGRESS,
  ScheduledJobStatus.CANCELLED,
  ScheduledJobStatus.CALLED_OFF,
  ScheduledJobStatus.MISSED,
];

/** Extra where for one group (AND it with the SU / period / scope where). */
export function suVisitBucketWhere(bucket: SuVisitBucketKey, now: Date): Prisma.ScheduledJobWhereInput {
  switch (bucket) {
    case 'completed':
      return { status: { in: DONE } };
    case 'inProgress':
      return { status: ScheduledJobStatus.IN_PROGRESS };
    case 'upcoming':
      return { scheduledStartDateTime: { gt: now }, status: { notIn: NOT_UPCOMING } };
    case 'past':
      return {
        scheduledStartDateTime: { lte: now },
        status: { notIn: [...DONE, ScheduledJobStatus.IN_PROGRESS] },
      };
    default:
      return {};
  }
}
