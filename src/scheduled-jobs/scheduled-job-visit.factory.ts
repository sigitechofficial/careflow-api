import { Prisma, ScheduledVisitStatus } from '@prisma/client';
import { auditSnapshot } from '../common/utils/audit-snapshot.util';
import type { AuditLogsService } from '../audit-logs/audit-logs.service';
import { AuditModule } from '../audit-logs/enums/audit-module.enum';
import { AuditAction } from '../audit-logs/enums/audit-action.enum';

/**
 * Every scheduled job has at least one scheduled visit row. The carer app, ECM,
 * attendance, timeline, MAR and billing all work on the visit, so a job without one
 * can't be opened, checked in to or monitored ("Visit has no scheduled visit rows", W1).
 *
 * Code that creates a job outside the visit-plan generator creates it through
 * `createScheduledJobWithVisits`, so the job and its visit rows are written in the same
 * transaction. The visit-plan generator writes its own visit rows (they carry the plan
 * slot, medication and notes flags); `scheduled-job-visit.invariant.spec.ts` lists the
 * only files allowed to call `scheduledJob.create` directly, so a new path can't skip
 * the visit.
 */

export type ScheduledJobVisitInput = {
  visitName: string;
  scheduledStartDateTime: Date;
  scheduledEndDateTime: Date | null;
  status?: ScheduledVisitStatus;
  requiredCarers?: number;
  notes?: string | null;
};

export type ScheduledJobAuditContext = {
  audit: Pick<AuditLogsService, 'logAudit'>;
  userId: string | null;
  /** Written to the audit metadata, e.g. 'schedule_build' or 'special_visit'. */
  source?: string;
  ipAddress?: string | null;
  userAgent?: string | null;
};

/** The primary visit mirrors the job: same name, times and number of carers. */
export function primaryVisitForJob(job: {
  jobName: string;
  scheduledStartDateTime: Date;
  scheduledEndDateTime: Date | null;
  requiredCarers?: number | null;
}): ScheduledJobVisitInput {
  return {
    visitName: job.jobName,
    scheduledStartDateTime: job.scheduledStartDateTime,
    scheduledEndDateTime: job.scheduledEndDateTime,
    requiredCarers: job.requiredCarers ?? 1,
  };
}

export async function createScheduledJobWithVisits<
  TInclude extends Prisma.ScheduledJobInclude | undefined = undefined,
>(
  tx: Prisma.TransactionClient,
  input: {
    data: Prisma.ScheduledJobUncheckedCreateInput;
    include?: TInclude;
    /** Leave out (or empty) for one primary visit that mirrors the job. */
    visits?: ScheduledJobVisitInput[];
    auditContext: ScheduledJobAuditContext;
  },
) {
  const job = await tx.scheduledJob.create({
    data: input.data,
    ...(input.include ? { include: input.include } : {}),
  });
  const { auditContext } = input;
  const metadata = auditContext.source
    ? { source: auditContext.source }
    : undefined;

  await auditContext.audit.logAudit({
    tx,
    userId: auditContext.userId ?? undefined,
    module: AuditModule.SCHEDULING,
    action: AuditAction.SCHEDULED_JOB_CREATED,
    recordType: 'ScheduledJob',
    recordId: job.id,
    newValues: auditSnapshot(job),
    ...(metadata ? { metadata } : {}),
    ipAddress: auditContext.ipAddress ?? undefined,
    userAgent: auditContext.userAgent ?? undefined,
  });

  const visitInputs = input.visits?.length
    ? input.visits
    : [
        primaryVisitForJob({
          jobName: job.jobName,
          scheduledStartDateTime: job.scheduledStartDateTime,
          scheduledEndDateTime: job.scheduledEndDateTime,
          requiredCarers: job.requiredCarers,
        }),
      ];

  const visits = [];
  for (const v of visitInputs) {
    const visit = await tx.scheduledVisit.create({
      data: {
        scheduledJobId: job.id,
        serviceUserId: job.serviceUserId,
        visitName: v.visitName.trim(),
        scheduledStartDateTime: v.scheduledStartDateTime,
        scheduledEndDateTime: v.scheduledEndDateTime,
        status: v.status ?? ScheduledVisitStatus.PLANNED,
        requiredCarers: v.requiredCarers ?? job.requiredCarers ?? 1,
        notes: v.notes?.trim() || null,
        createdById: auditContext.userId ?? null,
      },
    });
    await auditContext.audit.logAudit({
      tx,
      userId: auditContext.userId ?? undefined,
      module: AuditModule.SCHEDULING,
      action: AuditAction.SCHEDULED_VISIT_CREATED,
      recordType: 'ScheduledVisit',
      recordId: visit.id,
      newValues: auditSnapshot(visit),
      ...(metadata ? { metadata } : {}),
      ipAddress: auditContext.ipAddress ?? undefined,
      userAgent: auditContext.userAgent ?? undefined,
    });
    visits.push(visit);
  }

  return { job, visits };
}
