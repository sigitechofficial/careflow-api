import { ConflictException } from '@nestjs/common';
import { InvoiceRunStatus, Prisma } from '@prisma/client';

/**
 * RP-25: the invoice run lifecycle as one explicit table. Every status change goes through
 * `transitionInvoiceRun`, which is a conditional update on the statuses a change may come from: if
 * another request moved the run first, the update matches nothing and the caller gets a 409, so two
 * requests can never both act on the same run state (e.g. Calculate and Lock at the same time).
 *
 *   DRAFT ─► CALCULATING ─► DRAFT | EXCEPTION_FOUND | READY_FOR_REVIEW   (or back to where it was)
 *   EXCEPTION_FOUND | READY_FOR_REVIEW ─► CALCULATING (recalculate) | APPROVED
 *   APPROVED ─► LOCKED ─► SENT ◄─► PART_PAID ◄─► PAID                     (payments move these)
 *
 * SENT is reachable from LOCKED only (RP-26): the lock is what claims the visits and records the
 * timebank weeks, so a run cannot be issued without it. DISPUTED has no transitions yet: nothing in
 * the product sets it, and corrections go through credit notes (RP-27).
 */
export const INVOICE_RUN_TRANSITIONS: Readonly<
  Record<InvoiceRunStatus, readonly InvoiceRunStatus[]>
> = {
  [InvoiceRunStatus.DRAFT]: [InvoiceRunStatus.CALCULATING],
  [InvoiceRunStatus.CALCULATING]: [
    InvoiceRunStatus.DRAFT,
    InvoiceRunStatus.EXCEPTION_FOUND,
    InvoiceRunStatus.READY_FOR_REVIEW,
  ],
  [InvoiceRunStatus.EXCEPTION_FOUND]: [
    InvoiceRunStatus.CALCULATING,
    InvoiceRunStatus.APPROVED,
  ],
  [InvoiceRunStatus.READY_FOR_REVIEW]: [
    InvoiceRunStatus.CALCULATING,
    InvoiceRunStatus.APPROVED,
  ],
  [InvoiceRunStatus.APPROVED]: [InvoiceRunStatus.LOCKED],
  [InvoiceRunStatus.LOCKED]: [InvoiceRunStatus.SENT],
  [InvoiceRunStatus.SENT]: [InvoiceRunStatus.PART_PAID, InvoiceRunStatus.PAID],
  [InvoiceRunStatus.PART_PAID]: [InvoiceRunStatus.SENT, InvoiceRunStatus.PAID],
  [InvoiceRunStatus.PAID]: [InvoiceRunStatus.SENT, InvoiceRunStatus.PART_PAID],
  [InvoiceRunStatus.DISPUTED]: [],
};

/** Statuses a run can be calculated (or recalculated) from. */
export const CALCULABLE_INVOICE_RUN_STATUSES: readonly InvoiceRunStatus[] = [
  InvoiceRunStatus.DRAFT,
  InvoiceRunStatus.EXCEPTION_FOUND,
  InvoiceRunStatus.READY_FOR_REVIEW,
];

/** How long a calculation may hold a run before it is treated as stopped. Renewed while it works. */
export const INVOICE_RUN_CALCULATION_LEASE_MS = 10 * 60 * 1000;
/** A working calculation renews its lease when this much of it has passed. */
export const INVOICE_RUN_CALCULATION_RENEW_AFTER_MS = 60 * 1000;

export function canTransitionInvoiceRun(
  from: InvoiceRunStatus,
  to: InvoiceRunStatus,
): boolean {
  return INVOICE_RUN_TRANSITIONS[from].includes(to);
}

type InvoiceRunUpdater = {
  invoiceRun: {
    updateMany(args: {
      where: Prisma.InvoiceRunWhereInput;
      data: Prisma.InvoiceRunUpdateManyMutationInput;
    }): Promise<{ count: number }>;
  };
};

export type InvoiceRunTransition = {
  id: string;
  /** The status(es) the caller expects the run to be in. Each must be allowed to move to `to`. */
  from: InvoiceRunStatus | readonly InvoiceRunStatus[];
  to: InvoiceRunStatus;
  /** Other fields written in the same update. */
  data?: Omit<Prisma.InvoiceRunUpdateManyMutationInput, 'status'>;
  /** Extra conditions (e.g. the calculation token) the run must still meet. */
  where?: Prisma.InvoiceRunWhereInput;
  /** Shown with the 409 when the run was no longer in an expected state. */
  conflictMessage?: string;
};

/**
 * Moves a run from one of `from` to `to` in a single conditional update. Use it inside the
 * transaction that does the change's side effects, so the status and the side effects commit
 * together. Throws ConflictException (409) when the run is no longer in an expected status (or no
 * longer meets `where`): someone else changed it first.
 */
export async function transitionInvoiceRun(
  db: InvoiceRunUpdater,
  t: InvoiceRunTransition,
): Promise<void> {
  const from = (Array.isArray(t.from) ? t.from : [t.from]) as InvoiceRunStatus[];
  const invalid = from.filter((s) => !canTransitionInvoiceRun(s, t.to));
  if (invalid.length || !from.length) {
    // A programming error, not a user error: the code asked for a change the lifecycle forbids.
    throw new Error(
      `Invoice run transition not allowed: ${invalid.join(', ') || '(none)'} -> ${t.to}`,
    );
  }
  const result = await db.invoiceRun.updateMany({
    where: { ...(t.where ?? {}), id: t.id, status: { in: from } },
    data: { ...(t.data ?? {}), status: t.to },
  });
  if (result.count === 0) {
    throw new ConflictException(
      t.conflictMessage ??
        'This invoice run was changed by someone else. Reload it and try again.',
    );
  }
}
