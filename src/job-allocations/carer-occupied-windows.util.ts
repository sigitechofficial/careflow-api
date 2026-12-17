import { AllocationStatus, Prisma, ScheduledJobStatus } from '@prisma/client';
import { resolveAllocationWindow } from './allocation-window.util';

/**
 * When is a carer already busy? One answer for every clash check (allocation rules,
 * visit-plan carer sync), so the office and the generator never disagree (W3, D8).
 *
 * - Planned and in-progress visits occupy their planned window. A clock-in with no
 *   clock-out never makes the carer busy for longer than that: a forgotten clock-out
 *   says nothing about where the carer is, so it can't take them off another visit.
 *   The open time is given separately (`openClockIn`), for the office's own choice when
 *   assigning by hand (setting ASSIGN_WHILE_CLOCKED_IN).
 * - Finished visits occupy the time the carer was actually there (clock-in to
 *   clock-out), by default. A visit finished early frees the rest of its slot.
 * - Cancelled, called-off and missed visits don't occupy the carer, by default.
 *
 * The two choices are admin settings (D19: `ALLOCATION_FINISHED_VISIT_BLOCKS`,
 * `ALLOCATION_CANCELLED_MISSED_BLOCKS`); callers pass the resolved policy.
 */

export type FinishedVisitOccupancy = 'ACTUAL_TIMES' | 'PLANNED_SLOT' | 'NONE';

export type CarerOccupancyPolicy = {
  finishedVisitBlocks: FinishedVisitOccupancy;
  cancelledOrMissedBlocks: boolean;
};

/** D19 defaults. */
export const DEFAULT_CARER_OCCUPANCY_POLICY: CarerOccupancyPolicy = {
  finishedVisitBlocks: 'ACTUAL_TIMES',
  cancelledOrMissedBlocks: false,
};

export const OCCUPYING_ALLOCATION_STATUSES: AllocationStatus[] = [
  AllocationStatus.PENDING_CONFIRMATION,
  AllocationStatus.ALLOCATED,
  AllocationStatus.CONFIRMED,
];

const FINISHED_JOB_STATUSES = new Set<ScheduledJobStatus>([
  ScheduledJobStatus.COMPLETED,
  ScheduledJobStatus.NOT_DELIVERED,
  ScheduledJobStatus.PARTIALLY_COMPLETED,
]);

const CANCELLED_OR_MISSED_JOB_STATUSES = new Set<ScheduledJobStatus>([
  ScheduledJobStatus.CANCELLED,
  ScheduledJobStatus.CALLED_OFF,
  ScheduledJobStatus.MISSED,
]);

export type CarerOccupiedWindow = {
  employeeId: string;
  scheduledJobId: string;
  serviceUserId: string;
  jobName: string;
  /** Visit-plan slot codes of the job's visits (to skip the slot being edited). */
  visitPlanSlotCodes: string[];
  start: Date;
  end: Date;
  basis: 'PLANNED' | 'ACTUAL' | 'IN_PROGRESS';
  /**
   * Set while the carer is clocked in with no clock-out: from the clock-in to the later of the
   * planned end and now. Not busy time; see the note at the top of this file.
   */
  openClockIn?: { since: Date; until: Date };
};

/** The fields `occupiedWindowFor` reads from one allocation row. */
export type OccupancyAllocationRow = {
  employeeId: string;
  scheduledJobId: string;
  scheduledStartDateTime: Date | null;
  scheduledEndDateTime: Date | null;
  durationMinutes: number | null;
  actualStartDateTime: Date | null;
  actualEndDateTime: Date | null;
  scheduledVisit: {
    actualStartDateTime: Date | null;
    actualEndDateTime: Date | null;
  } | null;
  scheduledJob: {
    jobName: string;
    serviceUserId: string;
    visits?: { visitPlanSlot: { slotCode: string } | null }[];
    status: ScheduledJobStatus;
    scheduledStartDateTime: Date;
    scheduledEndDateTime: Date | null;
    estimatedDurationMinutes: number | null;
  };
};

/** The window one allocation occupies under the policy, or null when it doesn't block. */
export function occupiedWindowFor(
  row: OccupancyAllocationRow,
  policy: CarerOccupancyPolicy,
  now: Date = new Date(),
): CarerOccupiedWindow | null {
  const status = row.scheduledJob.status;
  const planned = resolveAllocationWindow(row, row.scheduledJob);
  const base = {
    employeeId: row.employeeId,
    scheduledJobId: row.scheduledJobId,
    serviceUserId: row.scheduledJob.serviceUserId,
    jobName: row.scheduledJob.jobName,
    visitPlanSlotCodes: (row.scheduledJob.visits ?? [])
      .map((v) => v.visitPlanSlot?.slotCode)
      .filter((c): c is string => Boolean(c)),
  };
  // The carer's own clock times first; the visit's when the carer row has none.
  const actualStart =
    row.actualStartDateTime ?? row.scheduledVisit?.actualStartDateTime ?? null;
  const actualEnd =
    row.actualEndDateTime ?? row.scheduledVisit?.actualEndDateTime ?? null;

  if (CANCELLED_OR_MISSED_JOB_STATUSES.has(status)) {
    return policy.cancelledOrMissedBlocks
      ? { ...base, ...planned, basis: 'PLANNED' }
      : null;
  }

  if (FINISHED_JOB_STATUSES.has(status)) {
    if (policy.finishedVisitBlocks === 'NONE') return null;
    if (
      policy.finishedVisitBlocks === 'ACTUAL_TIMES' &&
      actualStart &&
      actualEnd &&
      actualEnd > actualStart
    ) {
      return { ...base, start: actualStart, end: actualEnd, basis: 'ACTUAL' };
    }
    // Finished without clock times (e.g. closed by the office): the plan is all we know.
    return {
      ...base,
      start: planned.start,
      end: planned.end,
      basis: 'PLANNED',
    };
  }

  if (actualStart && !actualEnd) {
    const until = new Date(Math.max(planned.end.getTime(), now.getTime()));
    return {
      ...base,
      start: planned.start,
      end: planned.end,
      basis: 'IN_PROGRESS',
      openClockIn: { since: actualStart, until },
    };
  }

  return { ...base, start: planned.start, end: planned.end, basis: 'PLANNED' };
}

type OccupancyDb = Pick<Prisma.TransactionClient, 'jobAllocation'>;

/**
 * Every window in which these carers are busy that overlaps [from, to). The database
 * filter is wide on purpose (planned OR actual times overlap), because a finished visit
 * can run outside its planned slot; the exact window is decided in `occupiedWindowFor`.
 * `includeOpenClockIns` also returns visits the carer is still clocked in to during
 * [from, to) although their planned time is over. Only for checks that warn a person.
 */
export async function loadCarerOccupiedWindows(
  db: OccupancyDb,
  params: {
    employeeIds: string[];
    from: Date;
    to: Date;
    excludeScheduledJobId?: string;
    policy?: CarerOccupancyPolicy;
    now?: Date;
    take?: number;
    includeOpenClockIns?: boolean;
  },
): Promise<CarerOccupiedWindow[]> {
  const ids = [...new Set(params.employeeIds.filter((id) => id.trim()))];
  if (!ids.length) return [];
  const { from, to } = params;
  const policy = params.policy ?? DEFAULT_CARER_OCCUPANCY_POLICY;
  const now = params.now ?? new Date();

  const rows = await db.jobAllocation.findMany({
    where: {
      employeeId: { in: ids },
      deletedAt: null,
      isActive: true,
      status: { in: OCCUPYING_ALLOCATION_STATUSES },
      ...(params.excludeScheduledJobId
        ? { scheduledJobId: { not: params.excludeScheduledJobId } }
        : {}),
      scheduledJob: { deletedAt: null, isActive: true },
      OR: [
        {
          scheduledJob: {
            scheduledStartDateTime: { lt: to },
            OR: [
              { scheduledEndDateTime: { gt: from } },
              { scheduledEndDateTime: null },
            ],
          },
        },
        {
          actualStartDateTime: { lt: to },
          OR: [
            { actualEndDateTime: { gt: from } },
            { actualEndDateTime: null },
          ],
        },
        {
          scheduledVisit: {
            actualStartDateTime: { lt: to },
            OR: [
              { actualEndDateTime: { gt: from } },
              { actualEndDateTime: null },
            ],
          },
        },
      ],
    },
    select: {
      employeeId: true,
      scheduledJobId: true,
      scheduledStartDateTime: true,
      scheduledEndDateTime: true,
      durationMinutes: true,
      actualStartDateTime: true,
      actualEndDateTime: true,
      scheduledVisit: {
        select: { actualStartDateTime: true, actualEndDateTime: true },
      },
      scheduledJob: {
        select: {
          jobName: true,
          serviceUserId: true,
          visits: {
            where: { deletedAt: null },
            select: { visitPlanSlot: { select: { slotCode: true } } },
          },
          status: true,
          scheduledStartDateTime: true,
          scheduledEndDateTime: true,
          estimatedDurationMinutes: true,
        },
      },
    },
    take: params.take ?? 2000,
  });

  return rows
    .map((row) => occupiedWindowFor(row, policy, now))
    .filter(
      (w): w is CarerOccupiedWindow =>
        w !== null &&
        ((w.start < to && w.end > from) ||
          (params.includeOpenClockIns === true &&
            w.openClockIn !== undefined &&
            w.openClockIn.since < to &&
            w.openClockIn.until > from)),
    );
}
