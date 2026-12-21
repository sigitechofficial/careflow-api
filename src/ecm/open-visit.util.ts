import { Prisma, ScheduledJobStatus } from '@prisma/client';

/** Visits that are over (or not real yet): a missing clock-out on them needs nothing from the office. */
export const VISIT_OVER_STATUSES: ScheduledJobStatus[] = [
  ScheduledJobStatus.COMPLETED,
  ScheduledJobStatus.PARTIALLY_COMPLETED,
  ScheduledJobStatus.NOT_DELIVERED,
  ScheduledJobStatus.CANCELLED,
  ScheduledJobStatus.CALLED_OFF,
  ScheduledJobStatus.MISSED,
  ScheduledJobStatus.DRAFT,
];

/** Clocked in, planned end passed, no clock-out. One definition for the alert, its closing and the lists. */
export function isClockOutMissing(
  evaluation: {
    actualCheckInAt: Date | null;
    actualCheckOutAt: Date | null;
    plannedEndDateTime: Date | null;
  },
  jobStatus: ScheduledJobStatus,
  now: Date = new Date(),
): boolean {
  return (
    evaluation.actualCheckInAt !== null &&
    evaluation.actualCheckOutAt === null &&
    evaluation.plannedEndDateTime !== null &&
    evaluation.plannedEndDateTime.getTime() < now.getTime() &&
    !VISIT_OVER_STATUSES.includes(jobStatus)
  );
}

/** The same rule as a database filter (the job status goes on the scheduled job). */
export function clockOutMissingWhere(now: Date) {
  return {
    actualCheckInAt: { not: null },
    actualCheckOutAt: null,
    plannedEndDateTime: { lt: now },
  } satisfies Prisma.EcmVisitEvaluationWhereInput;
}
