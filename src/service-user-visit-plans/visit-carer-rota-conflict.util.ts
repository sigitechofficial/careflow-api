import { Prisma } from '@prisma/client';
import {
  loadCarerOccupiedWindows,
  type CarerOccupancyPolicy,
} from '../job-allocations/carer-occupied-windows.util';

export const CARER_ROTA_CONFLICT_MESSAGE =
  'This carer already has a visit at that time. Choose another time or carer.';

/** RT3 (run 23): the visit that is in the way, so the office can open it. */
export type CarerRotaConflict = {
  scheduledJobId: string;
  jobName: string;
  start: string;
  end: string;
  /** IN_PROGRESS: the carer is still clocked in to it (no clock-out yet). */
  basis: 'PLANNED' | 'ACTUAL' | 'IN_PROGRESS';
  stillClockedIn: boolean;
};

function dayAndTime(at: Date, timeZone: string | undefined): string {
  const tz = timeZone || 'Europe/London';
  const day = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', timeZone: tz }).format(at);
  const time = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: tz }).format(at);
  return `${day}, ${time}`;
}

/** RT3: names the visit in the way and why (still clocked in, or booked at that time). */
export function carerRotaConflictMessage(
  window: {
    jobName: string;
    start: Date;
    end: Date;
    basis: 'PLANNED' | 'ACTUAL' | 'IN_PROGRESS';
    openClockIn?: { since: Date };
  },
  timeZone?: string,
): string {
  if (window.basis === 'IN_PROGRESS') {
    return `This carer is still clocked in to ${window.jobName} (since ${dayAndTime(window.openClockIn?.since ?? window.start, timeZone)}). Clock them out of that visit first, or choose another carer.`;
  }
  const endTime = dayAndTime(window.end, timeZone).split(', ')[1];
  return `This carer already has ${window.jobName} at ${dayAndTime(window.start, timeZone)}–${endTime}. Choose another time or carer.`;
}

/** Assigning by hand while the carer is still clocked in elsewhere, when the setting allows it. */
export function carerStillClockedInWarning(
  window: { jobName: string; openClockIn: { since: Date } },
  timeZone?: string,
): string {
  return `This carer is still clocked in to ${window.jobName} (since ${dayAndTime(window.openClockIn.since, timeZone)}). You can assign them, but record the clock-out on that visit.`;
}

export function carerRotaConflictOf(window: {
  scheduledJobId: string;
  jobName: string;
  start: Date;
  end: Date;
  basis: 'PLANNED' | 'ACTUAL' | 'IN_PROGRESS';
}): CarerRotaConflict {
  return {
    scheduledJobId: window.scheduledJobId,
    jobName: window.jobName,
    start: window.start.toISOString(),
    end: window.end.toISOString(),
    basis: window.basis,
    stillClockedIn: window.basis === 'IN_PROGRESS',
  };
}

type RotaConflictDb = Pick<Prisma.TransactionClient, 'jobAllocation'>;

export function visitWindowFromSchedule(
  scheduledStartDateTime: Date,
  scheduledEndDateTime: Date | null,
): { jobStart: Date; jobEnd: Date } {
  const jobStart = scheduledStartDateTime;
  let jobEnd = scheduledEndDateTime;
  if (!jobEnd || jobEnd.getTime() <= jobStart.getTime()) {
    jobEnd = new Date(jobStart.getTime() + 60 * 60 * 1000);
  }
  return { jobStart, jobEnd };
}

/**
 * Carers already busy during [jobStart, jobEnd), with the names of the clashing visits.
 * Uses the same occupancy rules as the allocation checks (finished visits block their
 * actual times, cancelled/missed don't, by default: D8/D19), so the generator and the
 * office see the same clashes.
 */
export async function findRotaConflictsByEmployee(
  db: RotaConflictDb,
  employeeIds: string[],
  jobStart: Date,
  jobEnd: Date,
  excludeScheduledJobId?: string,
  policy?: CarerOccupancyPolicy,
): Promise<Map<string, string[]>> {
  const conflicts = new Map<string, string[]>();
  const windows = await loadCarerOccupiedWindows(db, {
    employeeIds,
    from: jobStart,
    to: jobEnd,
    excludeScheduledJobId,
    policy,
    take: 500,
  });

  for (const window of windows) {
    const list = conflicts.get(window.employeeId) ?? [];
    if (!list.includes(window.jobName)) list.push(window.jobName);
    conflicts.set(window.employeeId, list);
  }

  return conflicts;
}

export function formatCarerRotaConflictWarning(
  employeeName: string,
  conflictingJobNames: string[] = [],
): string {
  if (!conflictingJobNames.length) {
    return `${employeeName}: ${CARER_ROTA_CONFLICT_MESSAGE}`;
  }
  return `${employeeName}: ${CARER_ROTA_CONFLICT_MESSAGE} (${conflictingJobNames.join(', ')})`;
}

export function filterEmployeeIdsWithoutRotaConflict(
  employeeIds: string[],
  conflictsByEmployee: Map<string, string[]>,
  employeeNameById: Map<string, string>,
): { employeeIds: string[]; warnings: string[] } {
  const warnings: string[] = [];
  const allowed: string[] = [];

  for (const employeeId of employeeIds) {
    const conflictingJobs = conflictsByEmployee.get(employeeId);
    if (conflictingJobs?.length) {
      const name = employeeNameById.get(employeeId) ?? employeeId;
      warnings.push(formatCarerRotaConflictWarning(name, conflictingJobs));
      continue;
    }
    allowed.push(employeeId);
  }

  return { employeeIds: allowed, warnings };
}
