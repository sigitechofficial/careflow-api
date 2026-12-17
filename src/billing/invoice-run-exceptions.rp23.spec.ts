import { BadRequestException } from '@nestjs/common';
import {
  BillingRunExportStatus,
  InvoiceRunAuditAction,
  InvoiceRunLineType,
  InvoiceRunStatus,
  Prisma,
} from '@prisma/client';
import { claimsForRunLines } from './invoice-run-claims.util';
import { InvoiceRunsService } from './invoice-runs.service';

/**
 * RP-23: exception lines never claim their visit and are never issued. Approving a run with
 * exceptions takes them off the run (reason required, audited), so the visits behind them stay
 * uninvoiced (includedInInvoiceRunId = null) and appear in the next run.
 */

type Line = {
  id: string;
  invoiceRunId: string;
  lineType: InvoiceRunLineType;
  serviceUserId: string;
  funderId: string | null;
  visitReconciliationId: string | null;
  scheduledJobCancellationId: string | null;
  timebankWeekStart: Date | null;
  visitRef: string;
  description: string;
  amount: Prisma.Decimal;
  exceptionMessage: string | null;
};

function line(id: string, su: string, recon: string, amount: string, exceptionMessage: string | null = null): Line {
  return {
    id,
    invoiceRunId: 'run-1',
    lineType: InvoiceRunLineType.VISIT_CHARGE,
    serviceUserId: su,
    funderId: exceptionMessage ? null : 'funder-1',
    visitReconciliationId: recon,
    scheduledJobCancellationId: null,
    timebankWeekStart: null,
    visitRef: `V-${recon}`,
    description: `Visit charge — V-${recon}`,
    amount: new Prisma.Decimal(amount),
    exceptionMessage,
  };
}

/** In-memory run + lines + claims + documents; $transaction rolls back on error like the database. */
function makeDb(status: InvoiceRunStatus, lines: Line[]) {
  const state = {
    run: {
      id: 'run-1',
      status,
      approvedById: null as string | null,
      serviceUserCount: 0,
      funderCount: 0,
      netTotal: new Prisma.Decimal(0),
      exceptionCount: lines.filter((l) => l.exceptionMessage).length,
      exportStatus: BillingRunExportStatus.NOT_STARTED as BillingRunExportStatus,
    } as Record<string, any>,
    lines: [...lines],
    claims: [] as Array<{ claimKey: string; invoiceRunId: string; visitReconciliationId: string | null }>,
    // RP-34: one invoice per person and payer.
    documents: [...new Set(lines.map((l) => `${l.serviceUserId}|${(l as any).funderId ?? 'direct'}`))].map((k, i) => ({
      id: `doc-${i}`,
      serviceUserId: k.split('|')[0],
      payerKey: k.split('|')[1],
      total: new Prisma.Decimal(0),
      dueDate: new Date('2026-01-31'),
      paymentTerms: 'Net 30',
      _count: { allocations: 0 },
    })) as Array<Record<string, any>>,
    audits: [] as Array<Record<string, any>>,
    lastNumber: 1000,
    recons: new Map<string, { id: string; includedInInvoiceRunId: string | null; chargeLockedByInvoiceRunId: string | null }>(
      lines
        .filter((l) => l.visitReconciliationId)
        .map((l) => [
          l.visitReconciliationId!,
          { id: l.visitReconciliationId!, includedInInvoiceRunId: null, chargeLockedByInvoiceRunId: null },
        ]),
    ),
  };
  const withException = (where: any) => (l: Line) =>
    where.exceptionMessage?.not === null ? l.exceptionMessage != null : true;
  const db: any = {
    $executeRaw: jest.fn(async () => 1),
    // BL-4: the invoice number sequence.
    $queryRaw: jest.fn(async () => [{ lastValue: ++state.lastNumber }]),
    invoiceRun: {
      findUnique: jest.fn(async () => ({ ...state.run })),
      findUniqueOrThrow: jest.fn(async () => ({ ...state.run })),
      updateMany: jest.fn(async ({ where, data }: any) => {
        if (!where.status.in.includes(state.run.status)) return { count: 0 };
        Object.assign(state.run, data);
        return { count: 1 };
      }),
      update: jest.fn(async ({ data }: any) => Object.assign(state.run, data)),
    },
    invoiceRunLine: {
      findMany: jest.fn(async ({ where }: any) => state.lines.filter(withException(where)).map((l) => ({ ...l }))),
      deleteMany: jest.fn(async ({ where }: any) => {
        const before = state.lines.length;
        state.lines = state.lines.filter((l) => !withException(where)(l));
        return { count: before - state.lines.length };
      }),
    },
    invoiceRunClaim: {
      findMany: jest.fn(async ({ where }: any) => state.claims.filter((c) => where.claimKey.in.includes(c.claimKey))),
      createMany: jest.fn(async ({ data }: any) => {
        state.claims.push(...data.map((d: any) => ({ claimKey: d.claimKey, invoiceRunId: d.invoiceRunId, visitReconciliationId: d.visitReconciliationId })));
        return { count: data.length };
      }),
      deleteMany: jest.fn(async ({ where }: any) => {
        if (where.claimKey?.notIn) {
          state.claims = state.claims.filter(
            (c) => !(c.invoiceRunId === where.invoiceRunId && !where.claimKey.notIn.includes(c.claimKey)),
          );
          return { count: 0 };
        }
        const recons: string[] = where.OR?.[0]?.visitReconciliationId?.in ?? [];
        state.claims = state.claims.filter((c) => !(c.visitReconciliationId && recons.includes(c.visitReconciliationId)));
        return { count: 0 };
      }),
    },
    invoiceDocument: {
      findMany: jest.fn(async ({ where }: any) =>
        where && 'invoiceNumber' in where ? state.documents.filter((d) => !d.invoiceNumber) : [...state.documents],
      ),
      count: jest.fn(async ({ where }: any) => state.documents.filter((d) => d.invoiceNumber === where.invoiceNumber).length),
      delete: jest.fn(async ({ where }: any) => {
        state.documents = state.documents.filter((d) => d.id !== where.id);
        return {};
      }),
      update: jest.fn(async ({ where, data }: any) => Object.assign(state.documents.find((d) => d.id === where.id)!, data)),
      create: jest.fn(async ({ data }: any) => state.documents.push({ id: `doc-new-${state.documents.length}`, ...data })),
    },
    serviceUserTimebankCharge: { groupBy: jest.fn(async () => []) },
    // L4-M6-011: the payer shares the lines were priced from (unchanged since calculation).
    visitChargeShare: {
      findMany: jest.fn(async () =>
        state.lines.map((l: any) => ({ visitReconciliationId: l.visitReconciliationId, serviceUserFundingId: l.serviceUserFundingId, amount: l.amount })),
      ),
    },
    visitReconciliation: {
      updateMany: jest.fn(async ({ where, data }: any) => {
        let count = 0;
        if (where.chargeLockedByInvoiceRunId !== undefined && where.NOT) {
          // Release path: visits locked by the run that it no longer claims.
          const runId = where.chargeLockedByInvoiceRunId;
          for (const r of state.recons.values()) {
            const claimed = state.claims.some((c) => c.invoiceRunId === runId && c.visitReconciliationId === r.id);
            if (r.chargeLockedByInvoiceRunId === runId && !claimed) {
              Object.assign(r, data);
              count += 1;
            }
          }
          return { count };
        }
        if (where.invoiceRunClaim) {
          // RP-24 charge lock: every visit the run claims.
          const runId = where.invoiceRunClaim.is.invoiceRunId;
          for (const c of state.claims.filter((c) => c.invoiceRunId === runId && c.visitReconciliationId)) {
            const r = state.recons.get(c.visitReconciliationId!);
            if (r && r.chargeLockedByInvoiceRunId === null) {
              Object.assign(r, data);
              count += 1;
            }
          }
          return { count };
        }
        for (const id of where.id.in) {
          const r = state.recons.get(id);
          if (r && r.includedInInvoiceRunId === null) {
            r.includedInInvoiceRunId = data.includedInInvoiceRunId;
            count += 1;
          }
        }
        return { count };
      }),
      findMany: jest.fn(async ({ where }: any) =>
        where.id.in
          .map((id: string) => state.recons.get(id))
          .filter((r: any) => r && r.includedInInvoiceRunId !== where.NOT.includedInInvoiceRunId),
      ),
    },
    scheduledJobCancellation: { updateMany: jest.fn(), findMany: jest.fn(async () => []) },
    invoiceRunAuditEvent: {
      create: jest.fn(async ({ data }: any) => {
        state.audits.push(data);
        return data;
      }),
    },
  };
  db.$transaction = jest.fn(async (fn: any) => {
    const snapshot = JSON.stringify({ ...state, recons: [...state.recons.entries()] });
    try {
      return await fn(db);
    } catch (err) {
      const restored = JSON.parse(snapshot);
      state.run = restored.run;
      state.lines = restored.lines.map((l: any) => ({ ...l, amount: new Prisma.Decimal(l.amount) }));
      state.claims = restored.claims;
      state.documents = restored.documents;
      state.audits = restored.audits;
      state.recons = new Map(restored.recons);
      throw err;
    }
  });
  return { db, state };
}

/** RP-37: the approval itself runs inside the decision's transaction (ApprovalsService decides). */
function approveRun(db: any, s: InvoiceRunsService, reason: string | null = null) {
  return db.$transaction((tx: any) => s.approveRun(tx, 'run-1', 'u1', reason, new Date()));
}

function service(db: any) {
  const s = Object.create(InvoiceRunsService.prototype) as InvoiceRunsService;
  Object.assign(s as any, {
    prisma: db,
    logger: { warn: jest.fn(), error: jest.fn(), log: jest.fn() },
    invoiceTimebank: { recordOnLock: jest.fn(async () => undefined) },
  });
  jest.spyOn(s as any, 'getById').mockResolvedValue({ data: {} });
  jest.spyOn(s as any, 'resolvePaymentTermsByServiceUser').mockResolvedValue(new Map());
  return s;
}

describe('BL-4 invoices are numbered when the run is approved', () => {
  const ready = () =>
    makeDb(InvoiceRunStatus.READY_FOR_REVIEW, [line('l1', 'su-1', 'r1', '50.00'), line('l2', 'su-2', 'r2', '20.00')]);

  it('a draft has no numbers; approval gives each invoice one, and the run its first', async () => {
    const { db, state } = ready();
    await (service(db) as any).syncInvoiceDocuments(db, 'run-1', ['su-1', 'su-2']);
    expect(state.documents.every((d) => !d.invoiceNumber)).toBe(true);
    expect(state.lastNumber).toBe(1000);

    await approveRun(db, service(db));
    expect(state.documents.map((d) => d.invoiceNumber)).toEqual(['INV-1001', 'INV-1002']);
    expect(state.run.invoiceNumber).toBe('INV-1001');
  });

  it('a person dropped by a recalculation uses no number up', async () => {
    const { db, state } = ready();
    state.lines = state.lines.filter((l) => l.serviceUserId !== 'su-1');
    await (service(db) as any).syncInvoiceDocuments(db, 'run-1', ['su-2']);
    await approveRun(db, service(db));
    expect(state.documents.map((d) => [d.serviceUserId, d.invoiceNumber])).toEqual([['su-2', 'INV-1001']]);
  });

  it('a draft made before the change keeps the numbers it already has', async () => {
    const { db, state } = ready();
    Object.assign(state.run, { invoiceNumber: 'INV-900', sequenceValue: 900 });
    state.documents[0]!.invoiceNumber = 'INV-900';
    await approveRun(db, service(db));
    expect(state.documents.map((d) => d.invoiceNumber)).toEqual(['INV-900', 'INV-1001']);
    expect(state.run.invoiceNumber).toBe('INV-900');
  });

  it('a number held by an empty draft goes to its first invoice', async () => {
    const { db, state } = ready();
    Object.assign(state.run, { invoiceNumber: 'INV-900', sequenceValue: 900 });
    await approveRun(db, service(db));
    expect(state.documents.map((d) => d.invoiceNumber)).toEqual(['INV-900', 'INV-1001']);
  });
});

describe('RP-23 exception lines never claim', () => {
  it('a visit with an exception line is not claimed by the run that calculated it', () => {
    const claims = claimsForRunLines(
      [line('l1', 'su-1', 'r1', '50.00'), line('l2', 'su-2', 'r2', '0', 'No active funding contract')],
      new Map(),
      { claimsExceptions: false },
    );
    expect(claims.map((c) => c.claimKey)).toEqual(['VISIT:r1']);
  });
});

describe('RP-23 approving a run with exceptions', () => {
  const lines = () => [
    line('l1', 'su-1', 'r1', '50.10'),
    line('l2', 'su-1', 'r3', '20.20'),
    line('l3', 'su-2', 'r2', '0', 'No active funding contract'),
  ];

  it('is refused without a reason, and nothing changes', async () => {
    const { db, state } = makeDb(InvoiceRunStatus.EXCEPTION_FOUND, lines());
    const err = await approveRun(db, service(db)).catch((e: unknown) => e as Error);
    expect(err).toBeInstanceOf(BadRequestException);
    expect(err.message).toContain('1 exception line');
    expect(state.run.status).toBe(InvoiceRunStatus.EXCEPTION_FOUND);
    expect(state.lines).toHaveLength(3);
  });

  it('with a reason: takes the exception lines off, recomputes totals exactly, and audits it', async () => {
    const { db, state } = makeDb(InvoiceRunStatus.EXCEPTION_FOUND, lines());
    await approveRun(db, service(db), 'Funding for su-2 is being set up');
    expect(state.run.status).toBe(InvoiceRunStatus.APPROVED);
    expect(state.lines.map((l) => l.id)).toEqual(['l1', 'l2']);
    expect((state.run.netTotal as Prisma.Decimal).toFixed(2)).toBe('70.30');
    expect(state.run).toMatchObject({ exceptionCount: 0, serviceUserCount: 1, funderCount: 1 });
    expect(state.run.exportStatus).toBe(BillingRunExportStatus.READY_TO_RENDER);
    // su-2 only had the exception: no invoice for them on this run.
    expect(state.documents.map((d) => d.serviceUserId)).toEqual(['su-1']);
    const excluded = state.audits.find((a) => a.action === InvoiceRunAuditAction.EXCEPTIONS_EXCLUDED);
    expect(excluded).toMatchObject({
      actorUserId: 'u1',
      metadata: {
        reason: 'Funding for su-2 is being set up',
        lines: [
          expect.objectContaining({
            visitReconciliationId: 'r2',
            visitRef: 'V-r2',
            exceptionMessage: 'No active funding contract',
            amount: '0.00',
          }),
        ],
      },
    });
    const approved = state.audits.find((a) => a.action === InvoiceRunAuditAction.APPROVED);
    expect(approved?.metadata).toEqual({ exceptionsExcluded: 1, reason: 'Funding for su-2 is being set up' });
  });

  it('a run with no exceptions approves without a reason and keeps every line', async () => {
    const { db, state } = makeDb(InvoiceRunStatus.READY_FOR_REVIEW, lines().slice(0, 2));
    await approveRun(db, service(db));
    expect(state.run.status).toBe(InvoiceRunStatus.APPROVED);
    expect(state.lines).toHaveLength(2);
    expect(state.audits.map((a) => a.action)).toEqual([InvoiceRunAuditAction.APPROVED]);
  });

  it('after approve and lock, the exception visit is not invoiced and is free for the next run', async () => {
    const { db, state } = makeDb(InvoiceRunStatus.EXCEPTION_FOUND, lines());
    const s = service(db);
    await approveRun(db, s, 'Funding to follow');
    await s.lock('u1', 'run-1');
    expect(state.run.status).toBe(InvoiceRunStatus.LOCKED);
    expect(state.recons.get('r1')!.includedInInvoiceRunId).toBe('run-1');
    expect(state.recons.get('r3')!.includedInInvoiceRunId).toBe('run-1');
    expect(state.recons.get('r2')!.includedInInvoiceRunId).toBeNull();
    expect(state.claims.map((c) => c.claimKey).sort()).toEqual(['VISIT:r1', 'VISIT:r3']);
  });

  it('locking an older approved run that still has exception lines never marks those visits', async () => {
    const { db, state } = makeDb(InvoiceRunStatus.APPROVED, lines());
    await service(db).lock('u1', 'run-1');
    expect(state.recons.get('r2')!.includedInInvoiceRunId).toBeNull();
    expect(state.claims.some((c) => c.claimKey === 'VISIT:r2')).toBe(false);
  });

  it('locking a run that still claims (and charge-locks) an exception visit gives it up through the release path', async () => {
    const { db, state } = makeDb(InvoiceRunStatus.APPROVED, lines());
    // Claimed and charge-locked before exception lines stopped claiming (migration backfill).
    state.claims.push({ claimKey: 'VISIT:r2', invoiceRunId: 'run-1', visitReconciliationId: 'r2' });
    state.recons.get('r2')!.chargeLockedByInvoiceRunId = 'run-1';
    await service(db).lock('u1', 'run-1');
    expect(state.claims.some((c) => c.claimKey === 'VISIT:r2')).toBe(false);
    expect(state.recons.get('r2')).toMatchObject({ includedInInvoiceRunId: null, chargeLockedByInvoiceRunId: null });
    const configCalls = db.$executeRaw.mock.calls.filter((c: any[]) => String(c[0].join('?')).includes('careflow.charge_lock_release'));
    expect(configCalls).toHaveLength(2);
    expect(configCalls[0][1]).toBe('run-1');
  });
});

describe('L4-M6-011 a charge changed after calculation is never frozen at a different amount', () => {
  it('approval is refused and nothing changes when a visit share no longer matches its line', async () => {
    const { db, state } = makeDb(InvoiceRunStatus.READY_FOR_REVIEW, [line('l1', 'su-1', 'r1', '50.10')]);
    db.visitChargeShare.findMany.mockResolvedValue([{ visitReconciliationId: 'r1', serviceUserFundingId: (state.lines[0] as any).serviceUserFundingId, amount: new Prisma.Decimal('55.00') }]);
    const err = await approveRun(db, service(db)).catch((e: unknown) => e);
    expect(String(err)).toContain('changed after this run was calculated');
    expect(state.run.status).toBe(InvoiceRunStatus.READY_FOR_REVIEW);
  });
});
