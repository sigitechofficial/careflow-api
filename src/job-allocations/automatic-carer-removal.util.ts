import { AllocationStatus, Prisma } from '@prisma/client';
import { AuditAction } from '../audit-logs/enums/audit-action.enum';
import { AuditModule } from '../audit-logs/enums/audit-module.enum';
import type { AuditLogsService } from '../audit-logs/audit-logs.service';

/**
 * Taking a carer off a visit without a person choosing that visit (the visit plan being copied to
 * the rota, a working pattern change). One place for all of them, so no removal can happen without
 * an audit entry that says why. Callers tell the carers once the transaction is saved:
 * `CarerVisitPushHook.notifyTakenOffVisits(removals)`.
 */
export type AutomaticRemovalSource = 'VISIT_PLAN' | 'WORKING_PATTERN';

export type AutomaticCarerRemoval = {
  allocationId: string;
  scheduledJobId: string;
  employeeId: string;
  serviceUserId: string | null;
  visitStart: Date;
  reason: string;
};

export type RemovalAudit = Pick<AuditLogsService, 'logAudit'>;

/**
 * An automatic update never takes a carer off a visit that has started: its planned start has
 * passed, or the carer has clocked in. Who was sent is then a fact, not a plan.
 */
export function automaticRemovalAllowed(
  visit: { visitStart: Date; carerClockedInAt?: Date | null },
  now: Date = new Date(),
): boolean {
  return visit.visitStart.getTime() > now.getTime() && !visit.carerClockedInAt;
}

export async function removeCarerAutomatically(
  tx: Prisma.TransactionClient,
  audit: RemovalAudit,
  params: AutomaticCarerRemoval & { userId: string | null; source: AutomaticRemovalSource },
): Promise<AutomaticCarerRemoval> {
  const reason = params.reason.slice(0, 500);
  await tx.jobAllocation.update({
    where: { id: params.allocationId },
    data: {
      status: AllocationStatus.UNALLOCATED,
      isActive: false,
      unallocatedAt: new Date(),
      unallocatedById: params.userId,
      unallocationReason: reason,
    },
  });
  await audit.logAudit({
    tx,
    userId: params.userId ?? undefined,
    module: AuditModule.SCHEDULING,
    action: AuditAction.JOB_UNALLOCATED,
    recordType: 'JobAllocation',
    recordId: params.allocationId,
    description: `Carer taken off the visit automatically: ${reason}`,
    metadata: {
      scheduledJobId: params.scheduledJobId,
      employeeId: params.employeeId,
      serviceUserId: params.serviceUserId,
      visitStart: params.visitStart.toISOString(),
      automatic: true,
      source: params.source,
      reason,
    },
  });
  return {
    allocationId: params.allocationId,
    scheduledJobId: params.scheduledJobId,
    employeeId: params.employeeId,
    serviceUserId: params.serviceUserId,
    visitStart: params.visitStart,
    reason,
  };
}
