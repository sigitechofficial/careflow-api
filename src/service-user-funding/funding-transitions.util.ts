import { ConflictException } from '@nestjs/common';
import { FundingStatus, Prisma } from '@prisma/client';

/**
 * RP-20 / RP-37: a funding line's status moves only through these commands. Nothing else writes
 * status (create starts Pending; update has no status field).
 *
 *  - approve (maker / checker, RP-37): Pending / Unknown -> Approved (starts later) or Active;
 *  - reject: Pending / Unknown -> Rejected (with a reason);
 *  - suspend: Approved / Active -> Suspended (with a reason): not billable while suspended;
 *  - resume (maker / checker, RP-37): Suspended -> Approved / Active;
 *  - end: anything not already Ended or Rejected -> Ended (with an end date).
 */
export const FUNDING_APPROVABLE_FROM: FundingStatus[] = [FundingStatus.PENDING, FundingStatus.UNKNOWN];
export const FUNDING_REJECTABLE_FROM: FundingStatus[] = [FundingStatus.PENDING, FundingStatus.UNKNOWN];
export const FUNDING_SUSPENDABLE_FROM: FundingStatus[] = [FundingStatus.APPROVED, FundingStatus.ACTIVE];
export const FUNDING_RESUMABLE_FROM: FundingStatus[] = [FundingStatus.SUSPENDED];
export const FUNDING_ENDABLE_FROM: FundingStatus[] = [
  FundingStatus.PENDING,
  FundingStatus.UNKNOWN,
  FundingStatus.APPROVED,
  FundingStatus.ACTIVE,
  FundingStatus.SUSPENDED,
];

const LABEL: Record<FundingStatus, string> = {
  PENDING: 'pending',
  APPROVED: 'approved',
  ACTIVE: 'active',
  SUSPENDED: 'suspended',
  ENDED: 'ended',
  REJECTED: 'rejected',
  UNKNOWN: 'unknown',
};

export function fundingStatusLabel(status: FundingStatus): string {
  return LABEL[status] ?? String(status).toLowerCase();
}

function assertFrom(status: FundingStatus, allowed: FundingStatus[], action: string) {
  if (!allowed.includes(status)) {
    throw new ConflictException(
      `A ${fundingStatusLabel(status)} funding line cannot be ${action}. It can be ${action} only when it is ${allowed
        .map(fundingStatusLabel)
        .join(' or ')}.`,
    );
  }
}

export const assertFundingApprovable = (s: FundingStatus) => assertFrom(s, FUNDING_APPROVABLE_FROM, 'approved');
export const assertFundingRejectable = (s: FundingStatus) => assertFrom(s, FUNDING_REJECTABLE_FROM, 'rejected');
export const assertFundingSuspendable = (s: FundingStatus) => assertFrom(s, FUNDING_SUSPENDABLE_FROM, 'suspended');
export const assertFundingResumable = (s: FundingStatus) => assertFrom(s, FUNDING_RESUMABLE_FROM, 'resumed');
export const assertFundingEndable = (s: FundingStatus) => assertFrom(s, FUNDING_ENDABLE_FROM, 'ended');

type FundingRow = {
  id: string;
  serviceUserId: string;
  status: FundingStatus;
  fundingTypeId: string;
  funderId: string | null;
  fundingRouteId: string | null;
  startDate: Date | null;
  endDate: Date | null;
  weeklyBudget: Prisma.Decimal | null;
  hourlyRate: Prisma.Decimal | null;
  contributionAmount: Prisma.Decimal | null;
  splitPercent: Prisma.Decimal | null;
  splitPriority: number;
  purchaseOrderNumber: string | null;
  defaultChargeCardId: string | null;
};

const money = (v: Prisma.Decimal | null) => (v == null ? null : new Prisma.Decimal(v).toFixed(2));
const day = (v: Date | null) => (v ? v.toISOString().slice(0, 10) : null);

/**
 * RP-37: what a checker approves on a funding line: who pays, from and to when, how much, the split,
 * the card, and the reference / note given with the approval. Any later edit to those makes it a
 * different request.
 */
export function fundingApprovalSnapshot(
  row: FundingRow,
  asked: { approvalReference: string | null; notes: string | null; action?: 'APPROVE' | 'RESUME' },
) {
  return {
    action: asked.action ?? 'APPROVE',
    fundingId: row.id,
    serviceUserId: row.serviceUserId,
    status: row.status,
    fundingTypeId: row.fundingTypeId,
    funderId: row.funderId,
    fundingRouteId: row.fundingRouteId,
    startDate: day(row.startDate),
    endDate: day(row.endDate),
    weeklyBudget: money(row.weeklyBudget),
    hourlyRate: money(row.hourlyRate),
    contributionAmount: money(row.contributionAmount),
    splitPercent: row.splitPercent == null ? null : new Prisma.Decimal(row.splitPercent).toFixed(2),
    splitPriority: row.splitPriority,
    purchaseOrderNumber: row.purchaseOrderNumber,
    defaultChargeCardId: row.defaultChargeCardId,
    approvalReference: asked.approvalReference,
    notes: asked.notes,
  };
}
