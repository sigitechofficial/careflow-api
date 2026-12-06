import { ConflictException } from '@nestjs/common';
import { VisitReconciliationStatus } from '@prisma/client';
import { chargeFrozenMessage, type InvoiceRef } from './invoice-lock-messages.util';

/**
 * RP-24: once an invoice run is approved, the charge side of each visit it bills is frozen.
 *
 * Approving the run (and locking it, for runs approved before this existed) sets
 * `chargeLockedByInvoiceRunId` / `chargeLockedAt` on the visit reconciliation in the approval
 * transaction. From then on no code path may change what was invoiced: the billable columns below,
 * or a status that says the charge is not approved. Until credit notes exist (RP-27) finance corrects
 * a wrong invoiced charge in the accounts system (see invoice-lock-messages.util).
 *
 * Enforced twice: writers strip or refuse charge changes on a locked row (this file), and a database
 * trigger (migration 20270301000300_visit_reconciliation_charge_lock) rejects any update that would
 * still change them, whatever code path sends it.
 */

/** Columns that make up the invoiced charge of a visit. */
export const CHARGE_FIELDS = [
  'billableMinutes',
  'billableAmount',
  'approvedBillStart',
  'approvedBillEnd',
  'chargeCardId',
  'chargeCardSource',
  'overrunBillBasis',
  'currency',
  'serviceUserFundingId',
] as const;

/** Statuses that keep the charge approved (pay can still move: LOCKED is the payroll lock). */
export const CHARGE_APPROVED_STATUSES: readonly VisitReconciliationStatus[] = [
  VisitReconciliationStatus.APPROVED_FOR_INVOICE,
  VisitReconciliationStatus.APPROVED_FOR_BOTH,
  VisitReconciliationStatus.LOCKED,
];

/** Required, so a row loaded without the column cannot be passed by mistake (it would read as unlocked). */
export type ChargeLockable = {
  chargeLockedByInvoiceRunId: string | null;
};

export function isChargeLocked(row: ChargeLockable | null | undefined): boolean {
  if (row && !('chargeLockedByInvoiceRunId' in row)) {
    throw new Error('Charge lock checked on a visit reconciliation loaded without chargeLockedByInvoiceRunId');
  }
  return Boolean(row?.chargeLockedByInvoiceRunId);
}

/**
 * The status a charge-locked visit takes when a pay-side change asks for `status`: the pay part
 * moves, the charge stays approved (back to review becomes "invoice approved, pay not approved").
 * Returns null when the change would withdraw the charge itself (rejected for invoice).
 */
export function statusKeepingChargeApproved(
  status: VisitReconciliationStatus,
): VisitReconciliationStatus | null {
  switch (status) {
    case VisitReconciliationStatus.APPROVED_FOR_INVOICE:
    case VisitReconciliationStatus.APPROVED_FOR_BOTH:
    case VisitReconciliationStatus.LOCKED:
      return status;
    case VisitReconciliationStatus.APPROVED_FOR_PAY:
      return VisitReconciliationStatus.APPROVED_FOR_BOTH;
    // Pay not (or no longer) approved; the invoiced charge stands.
    case VisitReconciliationStatus.PENDING_REVIEW:
    case VisitReconciliationStatus.REQUIRES_MANAGER_APPROVAL:
    case VisitReconciliationStatus.REJECTED_FOR_PAY:
      return VisitReconciliationStatus.APPROVED_FOR_INVOICE;
    case VisitReconciliationStatus.REJECTED_FOR_INVOICE:
      return null;
    default:
      return null;
  }
}

/**
 * An update for a visit with the charge side taken out when the visit's charge is locked: the
 * billable columns are dropped and a status change keeps the charge approved. Pay-side fields pass
 * through. Unlocked rows get `data` back unchanged.
 */
export function withoutChargeChanges<T extends Record<string, unknown>>(
  row: ChargeLockable & { status?: VisitReconciliationStatus },
  data: T,
): T {
  if (!isChargeLocked(row)) return data;
  const copy: Record<string, unknown> = { ...data };
  for (const field of CHARGE_FIELDS) delete copy[field];
  const status = copy.status as VisitReconciliationStatus | undefined;
  if (status !== undefined) {
    const kept = statusKeepingChargeApproved(status);
    if (kept) copy.status = kept;
    else delete copy.status;
  }
  return copy as T;
}

/** 409 for a person's edit to the charge of a visit that is on an approved invoice run. */
export function chargeLockedConflict(ref: InvoiceRef): ConflictException {
  return new ConflictException(chargeFrozenMessage(ref, 'visit'));
}

/** True when `data` would change any charge column. */
export function touchesCharge(data: Record<string, unknown>): boolean {
  return CHARGE_FIELDS.some((f) => data[f] !== undefined);
}
