import { ConflictException } from '@nestjs/common';
import { InvoiceRunStatus, Prisma, VisitReconciliationStatus } from '@prisma/client';
import {
  CHARGE_FIELDS,
  isChargeLocked,
  statusKeepingChargeApproved,
  withoutChargeChanges,
} from './charge-lock.util';
import { InvoiceRunsService } from './invoice-runs.service';
import { VisitReconciliationsService } from './visit-reconciliations.service';

/**
 * RP-24: once an invoice run is APPROVED or later, no code path rewrites the billable fields of
 * the visits it bills. Approval sets the charge lock atomically; every writer in
 * visit-reconciliations.service strips or refuses charge changes on a locked row; a database
 * trigger refuses whatever gets past (verified against the database separately).
 */

const locked = { chargeLockedByInvoiceRunId: 'run-1', status: VisitReconciliationStatus.APPROVED_FOR_BOTH };
const unlocked = { chargeLockedByInvoiceRunId: null, status: VisitReconciliationStatus.APPROVED_FOR_BOTH };

describe('RP-24 charge lock rules', () => {
  it('an evaluation (funding change, forced recalculation, attendance correction) keeps the invoiced charge', () => {
    const evaluated = {
      billableAmount: 99.99,
      billableMinutes: 75,
      approvedBillStart: new Date('2026-03-02T09:00:00Z'),
      approvedBillEnd: new Date('2026-03-02T10:15:00Z'),
      chargeCardId: 'card-new',
      chargeCardSource: 'FUNDER',
      serviceUserFundingId: 'funding-new',
      overrunBillBasis: 'ACTUAL',
      payableAmount: 21.5,
      payableMinutes: 75,
      approvedPayStart: new Date('2026-03-02T09:00:00Z'),
      status: VisitReconciliationStatus.PENDING_REVIEW,
      lastEvaluatedAt: new Date(),
    };
    const out = withoutChargeChanges(locked, evaluated);
    for (const f of CHARGE_FIELDS) expect(out).not.toHaveProperty(f);
    expect(out).toMatchObject({ payableAmount: 21.5, payableMinutes: 75 });
    // Pay goes back to review; the charge stays approved.
    expect(out.status).toBe(VisitReconciliationStatus.APPROVED_FOR_INVOICE);
  });

  it('leaves an unlocked row untouched', () => {
    const data = { billableAmount: 10, status: VisitReconciliationStatus.PENDING_REVIEW };
    expect(withoutChargeChanges(unlocked, data)).toBe(data);
  });

  it('maps pay-side statuses so the charge stays approved, and drops a charge rejection', () => {
    expect(statusKeepingChargeApproved(VisitReconciliationStatus.APPROVED_FOR_PAY)).toBe(
      VisitReconciliationStatus.APPROVED_FOR_BOTH,
    );
    expect(statusKeepingChargeApproved(VisitReconciliationStatus.REJECTED_FOR_PAY)).toBe(
      VisitReconciliationStatus.APPROVED_FOR_INVOICE,
    );
    expect(statusKeepingChargeApproved(VisitReconciliationStatus.LOCKED)).toBe(VisitReconciliationStatus.LOCKED);
    expect(statusKeepingChargeApproved(VisitReconciliationStatus.REJECTED_FOR_INVOICE)).toBeNull();
    expect(
      withoutChargeChanges(locked, { status: VisitReconciliationStatus.REJECTED_FOR_INVOICE, approvalNotes: 'x' }),
    ).toEqual({ approvalNotes: 'x' });
  });

  it('refuses to judge a row loaded without the lock column (it would read as unlocked)', () => {
    expect(() => isChargeLocked({ status: 'PENDING_REVIEW' } as never)).toThrow('loaded without');
  });
});

describe('RP-24 approving a run sets the charge lock in the approval transaction', () => {
  it('locks every visit the run claims, guarded on not already locked', async () => {
    const run = { id: 'run-1', status: InvoiceRunStatus.READY_FOR_REVIEW as InvoiceRunStatus };
    const reconUpdateMany = jest.fn(async () => ({ count: 2 }));
    const db: any = {
      invoiceRun: {
        findUnique: jest.fn(async () => ({ ...run })),
        updateMany: jest.fn(async ({ where, data }: any) => {
          if (!where.status.in.includes(run.status)) return { count: 0 };
          Object.assign(run, data);
          return { count: 1 };
        }),
      },
      invoiceRunLine: { findMany: jest.fn(async () => []) },
      invoiceDocument: { findMany: jest.fn(async () => []) },
      visitReconciliation: { updateMany: reconUpdateMany },
      invoiceRunAuditEvent: { create: jest.fn(async () => ({})) },
    };
    const order: string[] = [];
    db.$transaction = jest.fn(async (fn: any) => {
      order.push('begin');
      const out = await fn(db);
      order.push('commit');
      return out;
    });
    reconUpdateMany.mockImplementation(async () => {
      order.push('lock-charges');
      return { count: 2 };
    });
    const s = Object.create(InvoiceRunsService.prototype) as InvoiceRunsService;
    (s as any).prisma = db;
    jest.spyOn(s as any, 'getById').mockResolvedValue({ data: {} });
    // RP-37: the approval itself runs inside the decision's transaction (ApprovalsService).
    await db.$transaction((tx: any) => s.approveRun(tx, 'run-1', 'u1', null, new Date()));
    expect(run.status).toBe(InvoiceRunStatus.APPROVED);
    expect(reconUpdateMany).toHaveBeenCalledWith({
      where: { invoiceRunClaim: { is: { invoiceRunId: 'run-1' } }, chargeLockedByInvoiceRunId: null },
      data: { chargeLockedByInvoiceRunId: 'run-1', chargeLockedAt: expect.any(Date) },
    });
    expect(order).toEqual(['begin', 'lock-charges', 'commit']);
  });
});

describe('RP-24 visit reconciliation writers refuse charge edits on a locked visit', () => {
  function service(row: Record<string, unknown>) {
    const s = Object.create(VisitReconciliationsService.prototype) as VisitReconciliationsService;
    const db: any = {
      visitReconciliation: {
        findUnique: jest.fn(async () => ({
          id: 'vr-1',
          status: VisitReconciliationStatus.APPROVED_FOR_BOTH,
          includedInInvoiceRunId: null,
          billableAmount: new Prisma.Decimal('40.00'),
          overrunMinutes: 20,
          approvalNotes: null,
          paidByUkPayrollRunId: null,
          includedInPayrollRunId: null,
          ...row,
        })),
      },
      invoiceRun: { findUnique: jest.fn(async () => ({ invoiceNumber: 'INV-1042', periodLabel: 'Week ending 08 Mar 2026' })) },
      invoiceRunLine: { findFirst: jest.fn(async () => null) },
      serviceUser: { findUnique: jest.fn(async () => ({ locationId: 'loc-1', firstName: 'A', lastName: 'B' })) },
      $transaction: jest.fn(async () => {
        throw new Error('REACHED_WRITE');
      }),
    };
    (s as any).prisma = db;
    return { s, db };
  }

  it('setting the billable amount by hand: 409 naming the invoice', async () => {
    const { s } = service({ chargeLockedByInvoiceRunId: 'run-1' });
    const err = await s.setBillableAmount({ id: 'u1' } as any, 'vr-1', { billableAmount: 55 } as any).catch((e) => e);
    expect(err).toBeInstanceOf(ConflictException);
    expect(err.message).toContain('INV-1042');
  });

  it('editing the bill window: 409; a pay-only edit is still allowed through', async () => {
    const { s } = service({ chargeLockedByInvoiceRunId: 'run-1' });
    await expect(
      s.update('vr-1', { approvedBillStart: '2026-03-02T09:00:00Z' } as any),
    ).rejects.toBeInstanceOf(ConflictException);
    await expect(s.update('vr-1', { approvalNotes: 'checked' } as any)).rejects.toThrow('REACHED_WRITE');
  });

  it('rejecting the charge: 409', async () => {
    const { s } = service({ chargeLockedByInvoiceRunId: 'run-1' });
    await expect(s.reject('u1', 'vr-1', { scope: 'INVOICE' } as any)).rejects.toBeInstanceOf(ConflictException);
  });

  it('a charge-only overrun decision: 409', async () => {
    const { s } = service({ chargeLockedByInvoiceRunId: 'run-1' });
    await expect(
      s.approveOverrun('u1', 'vr-1', { applyTo: 'CHARGE', timeBasis: 'ACTUAL' } as any),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('an unlocked visit is not affected', async () => {
    const { s } = service({ chargeLockedByInvoiceRunId: null });
    await expect(s.setBillableAmount({ id: 'u1' } as any, 'vr-1', { billableAmount: 55 } as any)).rejects.toThrow('REACHED_WRITE');
  });
});
