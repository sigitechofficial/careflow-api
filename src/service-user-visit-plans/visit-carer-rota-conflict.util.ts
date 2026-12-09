import { Prisma } from '@prisma/client';
import {
  loadCarerOccupiedWindows,
  type CarerOccupancyPolicy,
} from '../job-allocations/carer-occupied-windows.util';

export const CARER_ROTA_CONFLICT_MESSAGE =
  'Carer has already a visit, please use another slot';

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
