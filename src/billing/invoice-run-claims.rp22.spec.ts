import { ConflictException } from '@nestjs/common';
import {
  InvoiceRunClaimKind,
  InvoiceRunLineType,
  InvoiceRunStatus,
  Prisma,
} from '@prisma/client';
import {
  claimForRun,
  claimsForRunLines,
  InvoiceRunClaimConflictException,
  loadChargedWeekCounts,
  timebankWeekRef,
} from './invoice-run-claims.util';
import { InvoiceRunsService } from './invoice-runs.service';

/**
 * RP-22: a visit (and a charged cancellation, and a timebank week settlement) can only ever be
 * claimed by one invoice run; the database refuses a second claim and Lock fails naming what another
 * run owns.
 */

type Claim = { claimKey: string; invoiceRunId: string; visitReconciliationId: string | null };

/** In-memory claim table with the same unique rules as the database (claimKey, visit id). */
function makeClaimStore() {
  const rows: Claim[] = [];
  const p2002 = () =>
    new Prisma.PrismaClientKnownRequestError('Unique constraint failed on claimKey', {
      code: 'P2002',
      clientVersion: 'test',
    });
  const runNumbers: Record<string, string> = { weekly: 'INV-1001', 'run-A': 'INV-1002' };
  const tx: any = {
    $executeRaw: jest.fn(async () => 1),
    invoiceRun: {
      findMany: jest.fn(async ({ where }: any) =>
        where.id.in.map((id: string) => ({ id, invoiceNumber: runNumbers[id] ?? null })),
      ),
    },
    invoiceRunClaim: {
      findMany: jest.fn(async ({ where }: any) =>
        rows.filter((r) => where.claimKey.in.includes(r.claimKey)).map((r) => ({ ...r })),
      ),
      deleteMany: jest.fn(async ({ where }: any) => {
        const keep = rows.filter(
          (r) => !(r.invoiceRunId === where.invoiceRunId && !where.claimKey.notIn.includes(r.claimKey)),
        );
        const removed = rows.length - keep.length;
        rows.splice(0, rows.length, ...keep);
        return { count: removed };
      }),
      createMany: jest.fn(async ({ data }: any) => {
        for (const d of data) {
          if (rows.some((r) => r.claimKey === d.claimKey)) throw p2002();
          if (d.visitReconciliationId && rows.some((r) => r.visitReconciliationId === d.visitReconciliationId)) {
            throw p2002();
          }
        }
        rows.push(...data.map((d: any) => ({ claimKey: d.claimKey, invoiceRunId: d.invoiceRunId, visitReconciliationId: d.visitReconciliationId })));
        return { count: data.length };
      }),
    },
  };
  return { rows, tx };
}

const visitLine = (recon: string, funding: string, extra: Record<string, unknown> = {}) => ({
  lineType: InvoiceRunLineType.VISIT_CHARGE,
  visitReconciliationId: recon,
  scheduledJobCancellationId: null,
  serviceUserId: 'su-1',
  serviceUserFundingId: funding,
  visitRef: `V-${recon}`,
  exceptionMessage: null,
  ...extra,
});

describe('RP-22 claims for run lines', () => {
  it('one claim per visit even when several funders share it; one per cancellation', () => {
    const claims = claimsForRunLines(
      [
        visitLine('r1', 'f1'),
        visitLine('r1', 'f2'),
        { ...visitLine('r1', 'f1'), lineType: InvoiceRunLineType.TIMEBANK_USED },
        {
          lineType: InvoiceRunLineType.LATE_CANCELLATION,
          visitReconciliationId: null,
          scheduledJobCancellationId: 'c1',
          serviceUserId: 'su-1',
          visitRef: 'Job A',
        },
      ],
      new Map(),
      { claimsExceptions: true },
    );
    expect(claims.map((c) => [c.kind, c.claimKey])).toEqual([
      [InvoiceRunClaimKind.VISIT, 'VISIT:r1'],
      [InvoiceRunClaimKind.LATE_CANCELLATION, 'CANCELLATION:c1'],
    ]);
  });

  it('a timebank week is claimed as its next settlement; an exception week line claims nothing', () => {
    const week = new Date('2026-10-26T00:00:00Z');
    const lines = [
      { lineType: InvoiceRunLineType.TIMEBANK_HOURS, serviceUserId: 'su-1', timebankWeekStart: week },
      { lineType: InvoiceRunLineType.TIMEBANK_HOURS, serviceUserId: 'su-1', timebankWeekStart: week },
      {
        lineType: InvoiceRunLineType.TIMEBANK_HOURS,
        serviceUserId: 'su-2',
        timebankWeekStart: week,
        exceptionMessage: 'No active funding contract',
      },
    ];
    const claims = claimsForRunLines(lines, new Map([[timebankWeekRef('su-1', '2026-10-26'), 2]]), {
      claimsExceptions: true,
    });
    expect(claims.map((c) => c.claimKey)).toEqual(['TIMEBANK_WEEK:su-1:2026-10-26:3']);
  });

  it('counts CHARGED rows per service user and week for the settlement number', async () => {
    const groupBy = jest.fn(async () => [
      { serviceUserId: 'su-1', weekStart: new Date('2026-10-26T00:00:00Z'), _count: { _all: 2 } },
    ]);
    const counts = await loadChargedWeekCounts({ serviceUserTimebankCharge: { groupBy } } as any, [
      { lineType: InvoiceRunLineType.TIMEBANK_HOURS, serviceUserId: 'su-1', timebankWeekStart: '2026-10-26' },
    ]);
    expect(counts.get(timebankWeekRef('su-1', '2026-10-26'))).toBe(2);
    expect(groupBy).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ kind: 'CHARGED' }) }),
    );
  });
});

describe('RP-22 claiming for a run', () => {
  const claimsFor = (...recons: string[]) =>
    claimsForRunLines(recons.map((r) => visitLine(r, 'f1')), new Map(), { claimsExceptions: true });

  it('a second run cannot claim a visit the first run holds: 409 naming the visit, nothing claimed', async () => {
    const { rows, tx } = makeClaimStore();
    await claimForRun(tx, 'weekly', claimsFor('r1', 'r2'));
    const err = await claimForRun(tx, 'monthly', claimsFor('r2', 'r3')).catch((e) => e);
    expect(err).toBeInstanceOf(InvoiceRunClaimConflictException);
    expect(err).toBeInstanceOf(ConflictException);
    expect(err.conflicts).toEqual([
      { claimKey: 'VISIT:r2', invoiceRunId: 'weekly', label: 'visit V-r2', invoiceNumber: 'INV-1001' },
    ]);
    expect(err.message).toBe(
      'visit V-r2 is already billed on invoice run INV-1001. Calculate this run again to leave it out.',
    );
    expect(rows.map((r) => [r.claimKey, r.invoiceRunId])).toEqual([
      ['VISIT:r1', 'weekly'],
      ['VISIT:r2', 'weekly'],
    ]);
  });

  it('claims already held by the same run are kept (recalculate / lock is idempotent)', async () => {
    const { rows, tx } = makeClaimStore();
    await claimForRun(tx, 'weekly', claimsFor('r1'));
    await claimForRun(tx, 'weekly', claimsFor('r1', 'r2'));
    expect(rows.map((r) => r.claimKey)).toEqual(['VISIT:r1', 'VISIT:r2']);
  });

  it('two runs racing past the check: the unique constraint refuses the second (reported as 409)', async () => {
    const { rows, tx } = makeClaimStore();
    // Both read "nobody holds r1" before either writes.
    const findMany = tx.invoiceRunClaim.findMany;
    tx.invoiceRunClaim.findMany = jest.fn(async () => []);
    const results = await Promise.allSettled([
      claimForRun(tx, 'weekly', claimsFor('r1')),
      claimForRun(tx, 'monthly', claimsFor('r1')),
    ]);
    tx.invoiceRunClaim.findMany = findMany;
    expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    const rejected = results.find((r) => r.status === 'rejected') as PromiseRejectedResult;
    expect(rejected.reason).toBeInstanceOf(InvoiceRunClaimConflictException);
    expect(rows).toHaveLength(1);
  });

  it('takes the claim lock in the transaction before reading claims', async () => {
    const { tx } = makeClaimStore();
    await claimForRun(tx, 'weekly', claimsFor('r1'));
    expect(tx.$executeRaw).toHaveBeenCalledTimes(1);
    expect(tx.$executeRaw.mock.invocationCallOrder[0]).toBeLessThan(
      tx.invoiceRunClaim.findMany.mock.invocationCallOrder[0],
    );
  });
});

describe('RP-22 calculate and lock', () => {
  function service(db: any) {
    const s = Object.create(InvoiceRunsService.prototype) as InvoiceRunsService;
    Object.assign(s as any, {
      prisma: db,
      logger: { warn: jest.fn(), error: jest.fn(), log: jest.fn() },
      invoiceTimebank: { recordOnLock: jest.fn(async () => undefined) },
    });
    jest.spyOn(s as any, 'getById').mockResolvedValue({ data: {} });
    return s;
  }

  function lockDb(opts: { reconHeldBy?: string | null; claimHeldBy?: string }) {
    const store = makeClaimStore();
    if (opts.claimHeldBy) {
      store.rows.push({ claimKey: 'VISIT:r1', invoiceRunId: opts.claimHeldBy, visitReconciliationId: 'r1' });
    }
    const recon = { id: 'r1', includedInInvoiceRunId: opts.reconHeldBy ?? null };
    const run = { id: 'run-B', status: InvoiceRunStatus.APPROVED as InvoiceRunStatus, approvedById: 'u0' };
    const db: any = {
      ...store.tx,
      invoiceRun: {
        ...store.tx.invoiceRun,
        findUnique: jest.fn(async () => ({ ...run })),
        updateMany: jest.fn(async ({ where, data }: any) => {
          if (!where.status.in.includes(run.status)) return { count: 0 };
          Object.assign(run, data);
          return { count: 1 };
        }),
      },
      invoiceRunLine: {
        findMany: jest.fn(async () => [visitLine('r1', 'f1')]),
      },
      serviceUserTimebankCharge: { groupBy: jest.fn(async () => []) },
      visitReconciliation: {
        updateMany: jest.fn(async ({ where, data }: any) => {
          if (recon.includedInInvoiceRunId === null && where.includedInInvoiceRunId === null) {
            recon.includedInInvoiceRunId = data.includedInInvoiceRunId;
            return { count: 1 };
          }
          return { count: 0 };
        }),
        findMany: jest.fn(async ({ where }: any) =>
          recon.includedInInvoiceRunId !== where.NOT.includedInInvoiceRunId ? [{ ...recon }] : [],
        ),
      },
      scheduledJobCancellation: { updateMany: jest.fn(), findMany: jest.fn(async () => []) },
      invoiceRunAuditEvent: { create: jest.fn(async () => ({})) },
    };
    // The real transaction rolls back on error; the test checks the error and what was attempted.
    db.$transaction = jest.fn(async (fn: any) => fn(db));
    return { db, store, recon, run };
  }

  it('Lock marks every visit of the run as invoiced by it and keeps its claim', async () => {
    const { db, store, recon } = lockDb({});
    await service(db).lock('u1', 'run-B');
    expect(recon.includedInInvoiceRunId).toBe('run-B');
    expect(store.rows).toEqual([{ claimKey: 'VISIT:r1', invoiceRunId: 'run-B', visitReconciliationId: 'r1' }]);
  });

  it('Lock fails with 409 naming the visit when another run claims it', async () => {
    const { db } = lockDb({ claimHeldBy: 'run-A' });
    const err = await service(db).lock('u1', 'run-B').catch((e) => e);
    expect(err).toBeInstanceOf(InvoiceRunClaimConflictException);
    expect(err.message).toContain('This run cannot be locked: visit V-r1 is already billed on invoice run INV-1002');
    expect(err.message).toContain('Contact CareAdmin support');
    expect(db.visitReconciliation.updateMany).not.toHaveBeenCalled();
  });

  it('Lock fails with 409 (instead of skipping the visit) when another run already invoiced it', async () => {
    const { db } = lockDb({ reconHeldBy: 'run-A' });
    const err = await service(db).lock('u1', 'run-B').catch((e) => e);
    expect(err).toBeInstanceOf(InvoiceRunClaimConflictException);
    expect(err.conflicts[0]).toMatchObject({ label: 'visit V-r1', invoiceRunId: 'run-A', invoiceNumber: 'INV-1002' });
    expect(err.context).toBe('lock');
  });

  it('Calculate works the run out again when another run claimed some visits while it ran', async () => {
    const row: any = { id: 'run-1', status: InvoiceRunStatus.DRAFT };
    const db: any = {
      invoiceRun: {
        findUnique: jest.fn(async () => ({ ...row })),
        updateMany: jest.fn(async ({ where, data }: any) => {
          if (where.status?.in && !where.status.in.includes(row.status)) return { count: 0 };
          if (where.calculationToken !== undefined && where.calculationToken !== row.calculationToken) return { count: 0 };
          Object.assign(row, data);
          return { count: 1 };
        }),
      },
      invoiceRunAuditEvent: { create: jest.fn(async () => ({})) },
    };
    db.$transaction = jest.fn(async (fn: any) => fn(db));
    const s = service(db);
    const conflict = new InvoiceRunClaimConflictException([
      { claimKey: 'VISIT:r1', label: 'visit V-r1', invoiceRunId: 'run-2', invoiceNumber: 'INV-1003' },
    ]);
    const under = jest
      .spyOn(s as any, 'calculateUnderLease')
      .mockRejectedValueOnce(conflict)
      .mockImplementationOnce(async () => {
        Object.assign(row, { status: InvoiceRunStatus.READY_FOR_REVIEW, calculationToken: null });
      });
    await s.calculate('u1', 'run-1');
    expect(under).toHaveBeenCalledTimes(2);
    expect(row.status).toBe(InvoiceRunStatus.READY_FOR_REVIEW);
  });

  it('Calculate gives up with 409 after repeated claim conflicts and puts the run back', async () => {
    const row: any = { id: 'run-1', status: InvoiceRunStatus.READY_FOR_REVIEW };
    const db: any = {
      invoiceRun: {
        findUnique: jest.fn(async () => ({ ...row })),
        updateMany: jest.fn(async ({ where, data }: any) => {
          if (where.status?.in && !where.status.in.includes(row.status)) return { count: 0 };
          if (where.calculationToken !== undefined && where.calculationToken !== row.calculationToken) return { count: 0 };
          Object.assign(row, data);
          return { count: 1 };
        }),
      },
      invoiceRunAuditEvent: { create: jest.fn(async () => ({})) },
    };
    db.$transaction = jest.fn(async (fn: any) => fn(db));
    const s = service(db);
    const conflict = new InvoiceRunClaimConflictException([
      { claimKey: 'VISIT:r1', label: 'visit V-r1', invoiceRunId: 'run-2', invoiceNumber: 'INV-1003' },
    ]);
    const under = jest.spyOn(s as any, 'calculateUnderLease').mockRejectedValue(conflict);
    await expect(s.calculate('u1', 'run-1')).rejects.toBeInstanceOf(InvoiceRunClaimConflictException);
    expect(under).toHaveBeenCalledTimes(3);
    expect(row.status).toBe(InvoiceRunStatus.READY_FOR_REVIEW);
    expect(row.lastCalculationError).toContain('visit V-r1');
  });
});
