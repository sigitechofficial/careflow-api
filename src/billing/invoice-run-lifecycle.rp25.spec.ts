import { ConflictException, BadRequestException } from '@nestjs/common';
import { InvoiceRunAuditAction, InvoiceRunStatus } from '@prisma/client';
import { InvoiceRunsService } from './invoice-runs.service';
import {
  INVOICE_RUN_CALCULATION_LEASE_MS,
  INVOICE_RUN_TRANSITIONS,
  canTransitionInvoiceRun,
  transitionInvoiceRun,
} from './invoice-run-state.util';

/**
 * RP-25: invoice run status changes are atomic (conditional update on the expected status, 409 when
 * someone else moved the run first), a failed calculation goes back to the status it had with the
 * error recorded, and no run stays in CALCULATING past its lease.
 */

type Row = Record<string, any> & { id: string; status: InvoiceRunStatus };

/** Evaluates the subset of Prisma where-clauses the lifecycle uses, against one row. */
function matches(row: Row, where: Record<string, any> | undefined): boolean {
  if (!where) return true;
  for (const [key, cond] of Object.entries(where)) {
    if (key === 'OR') {
      if (!(cond as Record<string, any>[]).some((c) => matches(row, c))) return false;
      continue;
    }
    const value = row[key];
    if (cond === null) {
      if (value != null) return false;
    } else if (cond instanceof Date) {
      if (!(value instanceof Date) || value.getTime() !== cond.getTime()) return false;
    } else if (typeof cond === 'object') {
      if ('in' in cond && !cond.in.includes(value)) return false;
      if ('not' in cond && cond.not === null && value == null) return false;
      if ('lte' in cond && !(value != null && value <= cond.lte)) return false;
      if ('lt' in cond && !(value != null && value < cond.lt)) return false;
    } else if (value !== cond) {
      return false;
    }
  }
  return true;
}

function makeDb(initial: Partial<Row>) {
  const row: Row = {
    id: 'run-1',
    status: InvoiceRunStatus.DRAFT,
    calculationToken: null,
    calculationStartedAt: null,
    calculationLeaseExpiresAt: null,
    calculationPreviousStatus: null,
    lastCalculationError: null,
    lastCalculationErrorAt: null,
    approvedById: null,
    lockedAt: null,
    ...initial,
  } as Row;
  const audits: Array<Record<string, any>> = [];
  const db: any = {
    invoiceRun: {
      findUnique: jest.fn(async ({ where }: any) => (where.id === row.id ? { ...row, lines: [] } : null)),
      findMany: jest.fn(async ({ where }: any) => (matches(row, where) ? [{ ...row }] : [])),
      updateMany: jest.fn(async ({ where, data }: any) => {
        if (!matches(row, where)) return { count: 0 };
        Object.assign(row, data);
        return { count: 1 };
      }),
    },
    invoiceRunAuditEvent: {
      create: jest.fn(async ({ data }: any) => {
        audits.push(data);
        return data;
      }),
    },
    $transaction: jest.fn(async (fn: (tx: any) => Promise<unknown>) => fn(db)),
  };
  return { db, row, audits };
}

function makeService(db: any) {
  const service = Object.create(InvoiceRunsService.prototype) as InvoiceRunsService;
  Object.assign(service as any, {
    prisma: db,
    logger: { error: jest.fn(), warn: jest.fn(), log: jest.fn() },
    invoiceTimebank: { recordOnLock: jest.fn(async () => undefined) },
  });
  jest.spyOn(service as any, 'getById').mockImplementation(async () => ({ data: { ok: true } }));
  return service;
}

describe('RP-25 invoice run transition table', () => {
  it('only allows SENT from LOCKED (APPROVED cannot skip the lock)', () => {
    const toSent = (Object.keys(INVOICE_RUN_TRANSITIONS) as InvoiceRunStatus[]).filter((s) =>
      canTransitionInvoiceRun(s, InvoiceRunStatus.SENT),
    );
    expect(toSent.sort()).toEqual([
      InvoiceRunStatus.LOCKED,
      InvoiceRunStatus.PAID,
      InvoiceRunStatus.PART_PAID,
    ]);
    expect(canTransitionInvoiceRun(InvoiceRunStatus.APPROVED, InvoiceRunStatus.SENT)).toBe(false);
  });

  it('cannot recalculate an approved or locked run', () => {
    for (const s of [InvoiceRunStatus.APPROVED, InvoiceRunStatus.LOCKED, InvoiceRunStatus.SENT]) {
      expect(canTransitionInvoiceRun(s, InvoiceRunStatus.CALCULATING)).toBe(false);
    }
  });

  it('refuses a change the table forbids (programming error), before touching the database', async () => {
    const { db } = makeDb({ status: InvoiceRunStatus.APPROVED });
    await expect(
      transitionInvoiceRun(db, { id: 'run-1', from: InvoiceRunStatus.APPROVED, to: InvoiceRunStatus.SENT }),
    ).rejects.toThrow('not allowed');
    expect(db.invoiceRun.updateMany).not.toHaveBeenCalled();
  });

  it('gives 409 when the run is no longer in the expected status', async () => {
    const { db, row } = makeDb({ status: InvoiceRunStatus.LOCKED });
    await expect(
      transitionInvoiceRun(db, { id: 'run-1', from: InvoiceRunStatus.APPROVED, to: InvoiceRunStatus.LOCKED }),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(row.status).toBe(InvoiceRunStatus.LOCKED);
  });
});

describe('RP-25 concurrent requests on one run', () => {
  it('two locks at the same time: one succeeds, the other gets 409 and runs no side effects', async () => {
    const { db, row } = makeDb({ status: InvoiceRunStatus.APPROVED });
    const service = makeService(db);
    db.invoiceRunLine = { findMany: jest.fn(async () => []) };
    db.visitReconciliation = { updateMany: jest.fn(async () => ({ count: 0 })) };
    db.scheduledJobCancellation = { updateMany: jest.fn(async () => ({ count: 0 })) };
    db.invoiceRunClaim = {
      findMany: jest.fn(async () => []),
      createMany: jest.fn(async () => ({ count: 0 })),
      deleteMany: jest.fn(async () => ({ count: 0 })),
    };
    db.$executeRaw = jest.fn(async () => 1);
    const results = await Promise.allSettled([service.lock('u1', 'run-1'), service.lock('u2', 'run-1')]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const rejected = results.filter((r) => r.status === 'rejected') as PromiseRejectedResult[];
    expect(rejected).toHaveLength(1);
    expect(rejected[0].reason).toBeInstanceOf(ConflictException);
    expect(row.status).toBe(InvoiceRunStatus.LOCKED);
    expect((service as any).invoiceTimebank.recordOnLock).toHaveBeenCalledTimes(1);
  });

  it('a calculation in progress makes Approve give 409 (and Lock cannot start)', async () => {
    const { db, row } = makeDb({ status: InvoiceRunStatus.READY_FOR_REVIEW });
    const service = makeService(db);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    jest.spyOn(service as any, 'calculateUnderLease').mockImplementation(async (...args: any[]) => {
      await gate;
      const lease = args[2];
      await transitionInvoiceRun(db, {
        id: 'run-1',
        from: InvoiceRunStatus.CALCULATING,
        to: InvoiceRunStatus.READY_FOR_REVIEW,
        where: { calculationToken: lease.token },
        data: { calculationToken: null, calculationLeaseExpiresAt: null, calculationPreviousStatus: null },
      });
    });
    const calc = service.calculate('u1', 'run-1');
    await new Promise((r) => setImmediate(r));
    expect(row.status).toBe(InvoiceRunStatus.CALCULATING);
    await expect(service.approve({ id: 'u2' } as any, 'run-1')).rejects.toBeInstanceOf(BadRequestException);
    // Even if the approve read happened before the calculation started, its guarded update fails.
    await expect(
      transitionInvoiceRun(db, {
        id: 'run-1',
        from: [InvoiceRunStatus.READY_FOR_REVIEW, InvoiceRunStatus.EXCEPTION_FOUND],
        to: InvoiceRunStatus.APPROVED,
      }),
    ).rejects.toBeInstanceOf(ConflictException);
    await expect(service.lock('u2', 'run-1')).rejects.toBeInstanceOf(BadRequestException);
    release();
    await calc;
    expect(row.status).toBe(InvoiceRunStatus.READY_FOR_REVIEW);
  });

  it('a second Calculate while one holds a live lease gets 409', async () => {
    const { db } = makeDb({
      status: InvoiceRunStatus.CALCULATING,
      calculationToken: 'other',
      calculationLeaseExpiresAt: new Date(Date.now() + 60_000),
      calculationPreviousStatus: InvoiceRunStatus.DRAFT,
    });
    const service = makeService(db);
    await expect(service.calculate('u1', 'run-1')).rejects.toBeInstanceOf(ConflictException);
  });
});

describe('RP-25 calculation failure and lease', () => {
  it('a forced error during calculation restores the previous status and records the error', async () => {
    const { db, row, audits } = makeDb({ status: InvoiceRunStatus.READY_FOR_REVIEW });
    const service = makeService(db);
    jest
      .spyOn(service as any, 'calculateUnderLease')
      .mockRejectedValue(new Error('Unique constraint failed on InvoiceRunLine'));
    await expect(service.calculate('u1', 'run-1')).rejects.toThrow('Unique constraint failed');
    expect(row.status).toBe(InvoiceRunStatus.READY_FOR_REVIEW);
    expect(row.lastCalculationError).toBe('Unique constraint failed on InvoiceRunLine');
    expect(row.lastCalculationErrorAt).toBeInstanceOf(Date);
    expect(row.calculationToken).toBeNull();
    expect(row.calculationLeaseExpiresAt).toBeNull();
    expect(audits.map((a) => a.action)).toEqual([InvoiceRunAuditAction.CALCULATION_FAILED]);
    expect(audits[0].metadata).toEqual({ restoredStatus: InvoiceRunStatus.READY_FOR_REVIEW });
  });

  it('a failed calculation that no longer holds the run does not overwrite whoever took it over', async () => {
    const { db, row } = makeDb({ status: InvoiceRunStatus.DRAFT });
    const service = makeService(db);
    jest.spyOn(service as any, 'calculateUnderLease').mockImplementation(async () => {
      // The lease was released and another calculation took the run.
      Object.assign(row, { calculationToken: 'someone-else', status: InvoiceRunStatus.CALCULATING });
      throw new ConflictException('lease lost');
    });
    await expect(service.calculate('u1', 'run-1')).rejects.toBeInstanceOf(ConflictException);
    expect(row.status).toBe(InvoiceRunStatus.CALCULATING);
    expect(row.calculationToken).toBe('someone-else');
  });

  it('starts a calculation with a lease, the previous status and a token', async () => {
    const { db, row } = makeDb({ status: InvoiceRunStatus.EXCEPTION_FOUND });
    const service = makeService(db);
    const seen: any[] = [];
    jest.spyOn(service as any, 'calculateUnderLease').mockImplementation(async () => {
      seen.push({ ...row });
      throw new Error('stop');
    });
    const before = Date.now();
    await expect(service.calculate('u1', 'run-1')).rejects.toThrow('stop');
    expect(seen[0].status).toBe(InvoiceRunStatus.CALCULATING);
    expect(seen[0].calculationPreviousStatus).toBe(InvoiceRunStatus.EXCEPTION_FOUND);
    expect(typeof seen[0].calculationToken).toBe('string');
    const expires = (seen[0].calculationLeaseExpiresAt as Date).getTime();
    expect(expires).toBeGreaterThanOrEqual(before + INVOICE_RUN_CALCULATION_LEASE_MS);
  });

  it('the recovery job puts back a run whose lease has passed, with the reason', async () => {
    const { db, row, audits } = makeDb({
      status: InvoiceRunStatus.CALCULATING,
      calculationToken: 'dead',
      calculationStartedAt: new Date('2026-12-06T10:00:00Z'),
      calculationLeaseExpiresAt: new Date('2026-12-06T10:10:00Z'),
      calculationPreviousStatus: InvoiceRunStatus.EXCEPTION_FOUND,
    });
    const service = makeService(db);
    const out = await service.recoverStaleCalculations(new Date('2026-12-06T10:11:00Z'));
    expect(out.released).toEqual(['run-1']);
    expect(row.status).toBe(InvoiceRunStatus.EXCEPTION_FOUND);
    expect(row.lastCalculationError).toContain('stopped without finishing');
    expect(row.calculationToken).toBeNull();
    expect(audits[0]).toMatchObject({
      action: InvoiceRunAuditAction.CALCULATION_FAILED,
      actorUserId: null,
      metadata: { restoredStatus: InvoiceRunStatus.EXCEPTION_FOUND, leaseExpired: true },
    });
  });

  it('the recovery job leaves a calculation whose lease is still live', async () => {
    const { db, row } = makeDb({
      status: InvoiceRunStatus.CALCULATING,
      calculationToken: 'alive',
      calculationLeaseExpiresAt: new Date('2026-12-06T10:20:00Z'),
      calculationPreviousStatus: InvoiceRunStatus.DRAFT,
    });
    const service = makeService(db);
    const out = await service.recoverStaleCalculations(new Date('2026-12-06T10:11:00Z'));
    expect(out.released).toEqual([]);
    expect(row.status).toBe(InvoiceRunStatus.CALCULATING);
  });

  it('a run stuck before leases existed (no lease, no previous status) goes back to DRAFT', async () => {
    const { db, row } = makeDb({ status: InvoiceRunStatus.CALCULATING });
    const service = makeService(db);
    const out = await service.recoverStaleCalculations(new Date());
    expect(out.released).toEqual(['run-1']);
    expect(row.status).toBe(InvoiceRunStatus.DRAFT);
  });

  it('Calculate on a run whose lease has passed releases it, then calculates', async () => {
    const { db, row, audits } = makeDb({
      status: InvoiceRunStatus.CALCULATING,
      calculationToken: 'dead',
      calculationLeaseExpiresAt: new Date(Date.now() - 1000),
      calculationPreviousStatus: InvoiceRunStatus.READY_FOR_REVIEW,
    });
    const service = makeService(db);
    jest.spyOn(service as any, 'calculateUnderLease').mockImplementation(async (...args: any[]) => {
      expect(row.calculationToken).not.toBe('dead');
      expect(row.calculationPreviousStatus).toBe(InvoiceRunStatus.READY_FOR_REVIEW);
      await transitionInvoiceRun(db, {
        id: 'run-1',
        from: InvoiceRunStatus.CALCULATING,
        to: InvoiceRunStatus.DRAFT,
        where: { calculationToken: args[2].token },
      });
    });
    await service.calculate('u1', 'run-1');
    expect(row.status).toBe(InvoiceRunStatus.DRAFT);
    expect(audits[0].action).toBe(InvoiceRunAuditAction.CALCULATION_FAILED);
  });
});

describe('RP-25 / RP-26 mark sent', () => {
  it('refuses an APPROVED run (lock first) and gives 409 to the second of two concurrent sends', async () => {
    const approved = makeDb({ status: InvoiceRunStatus.APPROVED });
    await expect(makeService(approved.db).markSent('u1', 'run-1')).rejects.toThrow(
      'Lock the invoice run before marking it as sent',
    );
    expect(approved.row.status).toBe(InvoiceRunStatus.APPROVED);

    const locked = makeDb({ status: InvoiceRunStatus.LOCKED, lockedAt: new Date() });
    const service = makeService(locked.db);
    const results = await Promise.allSettled([service.markSent('u1', 'run-1'), service.markSent('u2', 'run-1')]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(locked.row.status).toBe(InvoiceRunStatus.SENT);
  });

  it('refuses a SENT run (no "resend" through mark sent)', async () => {
    const { db } = makeDb({ status: InvoiceRunStatus.SENT, lockedAt: new Date() });
    await expect(makeService(db).markSent('u1', 'run-1')).rejects.toBeInstanceOf(BadRequestException);
  });
});
