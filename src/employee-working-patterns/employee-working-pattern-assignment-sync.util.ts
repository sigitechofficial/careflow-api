import {
  AllocationStatus,
  Prisma,
  ScheduledVisitStatus,
  type PrismaClient,
} from '@prisma/client';
import {
  employmentToPatternContext,
  isEmployeeAvailableForVisit,
  type EmployeePatternContext,
} from '../service-user-visit-plans/visit-plan-carer-job-fit.util';
import {
  automaticRemovalAllowed,
  removeCarerAutomatically,
  type AutomaticCarerRemoval,
  type RemovalAudit,
} from '../job-allocations/automatic-carer-removal.util';
import { syncJobAllocationStatus } from '../service-user-visit-plans/visit-plan-slot-carer-sync.util';
import {
  dayKeyInTimeZone,
  operationalDayBounds,
} from '../common/utils/operational-day.util';

const ACTIVE_ALLOCATION_STATUSES: AllocationStatus[] = [
  AllocationStatus.PENDING_CONFIRMATION,
  AllocationStatus.ALLOCATED,
  AllocationStatus.CONFIRMED,
];

const SYNCABLE_VISIT_STATUSES: ScheduledVisitStatus[] = [
  ScheduledVisitStatus.PLANNED,
  ScheduledVisitStatus.NEEDS_ATTENTION,
];

function visitEndDateTime(start: Date, end: Date | null): Date {
  if (end && end.getTime() > start.getTime()) return end;
  return new Date(start.getTime() + 60 * 60 * 1000);
}

/** Start (true UTC) of the organisation-local calendar day containing `fromDate` (default now). */
function assignmentSyncFromDateTime(fromDate: Date | undefined, timeZone: string): Date {
  const instant = fromDate ?? new Date();
  return operationalDayBounds(dayKeyInTimeZone(instant, timeZone), timeZone).start;
}

type AllocationVisitRow = {
  id: string;
  scheduledJobId: string;
  scheduledStartDateTime: Date;
  scheduledEndDateTime: Date | null;
  scheduledJob: { serviceUserId: string };
};

async function loadFutureAllocationsForEmployee(
  prisma: PrismaClient | Prisma.TransactionClient,
  employeeId: string,
  from: Date,
): Promise<Array<{ id: string; scheduledVisit: AllocationVisitRow | null }>> {
  const rows = await prisma.jobAllocation.findMany({
    where: {
      employeeId,
      deletedAt: null,
      isActive: true,
      status: { in: ACTIVE_ALLOCATION_STATUSES },
      scheduledVisit: {
        deletedAt: null,
        scheduledStartDateTime: { gte: from },
        status: { in: SYNCABLE_VISIT_STATUSES },
        scheduledJob: { deletedAt: null },
      },
    },
    select: {
      id: true,
      actualStartDateTime: true,
      scheduledVisit: {
        select: {
          id: true,
          scheduledJobId: true,
          scheduledStartDateTime: true,
          scheduledEndDateTime: true,
          scheduledJob: { select: { serviceUserId: true } },
        },
      },
    },
  });
  // Visits already started keep their carer, so they are not counted in the preview either.
  return rows.filter(
    (row) =>
      row.scheduledVisit !== null &&
      automaticRemovalAllowed({
        visitStart: row.scheduledVisit.scheduledStartDateTime,
        carerClockedInAt: row.actualStartDateTime,
      }),
  );
}

function visitOutsidePattern(
  patternContext: EmployeePatternContext,
  visit: AllocationVisitRow,
  timeZone: string,
): boolean {
  return !isEmployeeAvailableForVisit(
    patternContext.patterns,
    patternContext.cycleConfig,
    visit.scheduledStartDateTime,
    visitEndDateTime(visit.scheduledStartDateTime, visit.scheduledEndDateTime),
    timeZone,
  );
}

export async function countScheduledVisitsToUnassignForPattern(
  prisma: PrismaClient | Prisma.TransactionClient,
  employeeId: string,
  patternContext: EmployeePatternContext,
  timeZone: string,
  fromDateTime?: Date,
): Promise<number> {
  const from = assignmentSyncFromDateTime(fromDateTime, timeZone);
  const allocations = await loadFutureAllocationsForEmployee(prisma, employeeId, from);
  let count = 0;
  for (const allocation of allocations) {
    const visit = allocation.scheduledVisit;
    if (!visit) continue;
    if (visitOutsidePattern(patternContext, visit, timeZone)) count += 1;
  }
  return count;
}

export async function loadEmployeePatternContext(
  prisma: PrismaClient | Prisma.TransactionClient,
  employeeId: string,
): Promise<EmployeePatternContext | null> {
  const employee = await prisma.employee.findFirst({
    where: { id: employeeId, deletedAt: null },
    include: {
      personalDetail: true,
      employment: true,
      workingPatterns: { where: { deletedAt: null, isActive: true } },
    },
  });
  if (!employee) return null;
  return employmentToPatternContext(employee);
}

export async function syncEmployeeJobAllocationsAfterPatternChange(
  tx: Prisma.TransactionClient,
  params: {
    employeeId: string;
    userId: string;
    respectWorkingPattern: boolean;
    /** Organisation timezone (OrganisationGeneralSettings.timezone). */
    timeZone: string;
    fromDateTime?: Date;
    /** Every carer taken off a visit is written here, with the reason. */
    audit: RemovalAudit;
  },
): Promise<{ visitsUpdated: number; allocationsRemoved: number; removed: AutomaticCarerRemoval[] }> {
  if (!params.respectWorkingPattern) {
    return { visitsUpdated: 0, allocationsRemoved: 0, removed: [] };
  }

  const patternContext = await loadEmployeePatternContext(tx, params.employeeId);
  if (!patternContext) return { visitsUpdated: 0, allocationsRemoved: 0, removed: [] };

  const from = assignmentSyncFromDateTime(params.fromDateTime, params.timeZone);
  const allocations = await loadFutureAllocationsForEmployee(tx, params.employeeId, from);

  const removed: AutomaticCarerRemoval[] = [];
  const touchedJobs = new Set<string>();

  for (const allocation of allocations) {
    const visit = allocation.scheduledVisit;
    if (!visit || !visitOutsidePattern(patternContext, visit, params.timeZone)) continue;

    removed.push(
      await removeCarerAutomatically(tx, params.audit, {
        allocationId: allocation.id,
        scheduledJobId: visit.scheduledJobId,
        employeeId: params.employeeId,
        serviceUserId: visit.scheduledJob.serviceUserId,
        visitStart: visit.scheduledStartDateTime,
        reason: 'The visit is outside the carer’s new working pattern',
        userId: params.userId,
        source: 'WORKING_PATTERN',
      }),
    );
    touchedJobs.add(visit.scheduledJobId);
  }

  for (const jobId of touchedJobs) {
    await syncJobAllocationStatus(tx, jobId, params.userId);
  }

  return { visitsUpdated: touchedJobs.size, allocationsRemoved: removed.length, removed };
}
