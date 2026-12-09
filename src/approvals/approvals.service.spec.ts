/**
 * RP-37: the maker / checker mechanism. One set of rules for every kind of financial approval.
 */
import { ConflictException, ForbiddenException } from '@nestjs/common';
import { ApprovalKind, Prisma } from '@prisma/client';
import { ApprovalsService, type ApprovalHandler } from './approvals.service';
import {
  DEFAULT_FINANCIAL_APPROVAL_POLICY,
  needsSecondPerson,
  parseFinancialApprovalPolicy,
  validateFinancialApprovalPolicyInput,
} from './approval-policy';
import { snapshotHash, type ApprovalSnapshot } from './approval-snapshot.util';

type Row = Record<string, any>;

function makeDb(policy: Record<string, unknown> = {}) {
  const rows: Row[] = [];
  let seq = 0;
  const matches = (r: Row, where: Row) =>
    Object.entries(where).every(([k, v]) => {
      if (v && typeof v === 'object' && 'in' in v) return (v.in as unknown[]).includes(r[k]);
      return r[k] === v;
    });
  const db: any = {
    rows,
    organisationGeneralSettings: { findFirst: jest.fn(async () => ({ id: 'org', financialApprovalPolicy: policy })) },
    approvalRequest: {
      findFirst: jest.fn(async ({ where }: any) => rows.find((r) => matches(r, where)) ?? null),
      findMany: jest.fn(async ({ where }: any) => rows.filter((r) => matches(r, where ?? {}))),
      findUnique: jest.fn(async ({ where }: any) => rows.find((r) => r.id === where.id) ?? null),
      findUniqueOrThrow: jest.fn(async ({ where }: any) => {
        const r = rows.find((x) => x.id === where.id);
        if (!r) throw new Error('not found');
        return r;
      }),
      create: jest.fn(async ({ data }: any) => {
        const row = { id: `req-${++seq}`, decidedById: null, decidedAt: null, decisionMode: null, decisionReason: null, ...data };
        rows.push(row);
        return row;
      }),
      updateMany: jest.fn(async ({ where, data }: any) => {
        const hit = rows.filter((r) => matches(r, where));
        hit.forEach((r) => Object.assign(r, data));
        return { count: hit.length };
      }),
    },
    user: { findMany: jest.fn(async () => []) },
    $queryRaw: jest.fn(async () => []),
    $transaction: jest.fn(async (fn: any) => fn(db)),
  };
  return db;
}

function setup(policy: Record<string, unknown> = {}) {
  const db = makeDb(policy);
  const audit = { logAudit: jest.fn(async () => undefined) };
  const orgScope = {
    fromRequestUser: jest.fn(() => ({ locationIds: null, permissions: [] })),
    assertApprovalRequestInScope: jest.fn(async () => undefined),
    assertLocationAccess: jest.fn(),
  };
  const service = new ApprovalsService(db, audit as never, orgScope as never);
  // The record the request is about: its current values (what a checker would approve now).
  const record = { total: '100.00' };
  const handler: jest.Mocked<ApprovalHandler> = {
    kind: ApprovalKind.INVOICE_RUN,
    currentSnapshot: jest.fn<Promise<ApprovalSnapshot | null>, Parameters<ApprovalHandler['currentSnapshot']>>(
      async () => ({ runId: 'run-1', total: record.total }),
    ),
    apply: jest.fn<Promise<void>, Parameters<ApprovalHandler['apply']>>(async () => undefined),
    onClosed: jest.fn(async () => undefined),
    afterCommit: jest.fn(async () => undefined),
  };
  service.register(handler);
  return { db, audit, service, handler, record };
}

const approver = { id: 'checker', roles: [], permissions: ['billing.invoice_runs.approve'] } as any;
const preparer = { id: 'maker', roles: [], permissions: ['billing.invoice_runs.manage', 'billing.invoice_runs.approve'] } as any;
const superAdminMaker = { id: 'maker', roles: ['Super Admin'], roleKeys: ['SUPER_ADMIN'], permissions: [] } as any;

function ask(service: ApprovalsService, db: any, actor: any, extra: Partial<Parameters<ApprovalsService['request']>[1]> = {}) {
  return db.$transaction((tx: any) =>
    service.request(tx, {
      kind: ApprovalKind.INVOICE_RUN,
      subjectType: 'InvoiceRun',
      subjectId: 'run-1',
      title: 'Invoice run INV-1 · Nov',
      amount: new Prisma.Decimal('100.00'),
      snapshot: { runId: 'run-1', total: '100.00' },
      actor,
      preparedByIds: ['maker'],
      actorApproves: true,
      ...extra,
    }),
  );
}

describe('RP-37 approval policy', () => {
  it('defaults: every kind needs a second person, for any amount', () => {
    expect(parseFinancialApprovalPolicy({})).toEqual(DEFAULT_FINANCIAL_APPROVAL_POLICY);
    for (const line of Object.values(DEFAULT_FINANCIAL_APPROVAL_POLICY)) {
      expect(line).toEqual({ requireSecondPerson: true, threshold: null });
    }
  });

  it('threshold: at or above needs a second person, below does not; no measure always does', () => {
    const line = { requireSecondPerson: true, threshold: '250.00' };
    expect(needsSecondPerson(line, new Prisma.Decimal('249.99'))).toBe(false);
    expect(needsSecondPerson(line, new Prisma.Decimal('250.00'))).toBe(true);
    expect(needsSecondPerson(line, new Prisma.Decimal('-300'))).toBe(true);
    expect(needsSecondPerson(line, null)).toBe(true);
    expect(needsSecondPerson({ requireSecondPerson: false, threshold: null }, new Prisma.Decimal('1e6'))).toBe(false);
  });

  it('validates kinds, thresholds and percentages', () => {
    expect(validateFinancialApprovalPolicyInput({ NOPE: {} })).toEqual(['Unknown approval kind "NOPE"']);
    expect(validateFinancialApprovalPolicyInput({ QUOTE: { threshold: '120' } })[0]).toContain('percentage');
    expect(validateFinancialApprovalPolicyInput({ INVOICE_RUN: { threshold: '12.345' } })[0]).toContain('2 decimal');
    expect(validateFinancialApprovalPolicyInput({ INVOICE_RUN: { requireSecondPerson: false, threshold: null } })).toEqual([]);
  });
});

describe('RP-37 asking for approval', () => {
  it('the person who prepared the record pressing Approve only asks: a pending request, nothing applied', async () => {
    const { db, service, handler } = setup();
    const out = await ask(service, db, preparer);
    expect(out.outcome).toBe('PENDING');
    expect(handler.apply).not.toHaveBeenCalled();
    expect(out.request).toMatchObject({ status: 'PENDING', requestedById: 'maker', preparedByIds: ['maker'] });
  });

  it('a Super Admin who prepared the record is no exception', async () => {
    const { db, service, handler } = setup();
    const out = await ask(service, db, superAdminMaker);
    expect(out.outcome).toBe('PENDING');
    expect(handler.apply).not.toHaveBeenCalled();
  });

  it('someone else with the approve permission approves at once (second person, maker = preparer)', async () => {
    const { db, service, handler } = setup();
    const out = await ask(service, db, approver);
    expect(out).toMatchObject({ outcome: 'APPLIED', mode: 'SECOND_PERSON' });
    expect(out.request).toMatchObject({ status: 'APPROVED', requestedById: 'maker', decidedById: 'checker' });
    expect(handler.apply).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ id: out.request.id }), expect.objectContaining({ approverId: 'checker', mode: 'SECOND_PERSON' }));
  });

  it('someone else without the approve permission only asks', async () => {
    const { db, service, handler } = setup();
    const out = await ask(service, db, { id: 'clerk', roles: [], permissions: ['billing.invoice_runs.manage'] });
    expect(out.outcome).toBe('PENDING');
    expect(out.request.preparedByIds).toEqual(['maker', 'clerk']);
    expect(handler.apply).not.toHaveBeenCalled();
  });

  it('a record with no known preparer: the actor becomes the maker and someone else must approve', async () => {
    const { db, service, handler } = setup();
    const out = await ask(service, db, approver, { preparedByIds: [] });
    expect(out.outcome).toBe('PENDING');
    expect(out.request.requestedById).toBe('checker');
    expect(handler.apply).not.toHaveBeenCalled();
  });

  it('policy off for the kind: applied now and recorded as a single-person approval', async () => {
    const { db, service, handler } = setup({ INVOICE_RUN: { requireSecondPerson: false, threshold: null } });
    const out = await ask(service, db, preparer);
    expect(out).toMatchObject({ outcome: 'APPLIED', mode: 'POLICY_SINGLE_PERSON' });
    expect(out.request).toMatchObject({ status: 'APPROVED', decidedById: 'maker', requestedById: 'maker' });
    expect(handler.apply).toHaveBeenCalledTimes(1);
  });

  it('below the threshold the maker\'s action is enough; at the threshold it waits', async () => {
    const { db, service } = setup({ INVOICE_RUN: { requireSecondPerson: true, threshold: '500.00' } });
    expect((await ask(service, db, preparer)).outcome).toBe('APPLIED');
    const big = await ask(service, db, preparer, { subjectId: 'run-2', amount: new Prisma.Decimal('500.00') });
    expect(big.outcome).toBe('PENDING');
  });

  it('a system request is approved as SYSTEM only within the policy, otherwise it waits', async () => {
    const off = setup({ INVOICE_RUN: { requireSecondPerson: false, threshold: null } });
    const ok = await ask(off.service, off.db, approver, { system: true });
    expect(ok).toMatchObject({ outcome: 'APPLIED', mode: 'SYSTEM' });
    expect(ok.request.decidedById).toBeNull();
    const on = setup();
    expect((await ask(on.service, on.db, approver, { system: true })).outcome).toBe('PENDING');
  });

  it('asking again with the same values keeps the one open request; changed values supersede it', async () => {
    const { db, service, handler } = setup();
    const first = await ask(service, db, preparer);
    const again = await ask(service, db, preparer);
    expect(again.request.id).toBe(first.request.id);
    expect(db.rows).toHaveLength(1);
    const changed = await ask(service, db, preparer, { snapshot: { runId: 'run-1', total: '120.00' } });
    expect(changed.request.id).not.toBe(first.request.id);
    expect(db.rows[0].status).toBe('SUPERSEDED');
    expect(handler.onClosed).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ id: first.request.id }), 'SUPERSEDED');
  });

  it('an approver pressing Approve on a record already waiting approves that request', async () => {
    const { db, service, handler } = setup();
    const first = await ask(service, db, preparer);
    const out = await ask(service, db, approver);
    expect(out).toMatchObject({ outcome: 'APPLIED' });
    expect(out.request.id).toBe(first.request.id);
    expect(db.rows[0]).toMatchObject({ status: 'APPROVED', decidedById: 'checker', decisionMode: 'SECOND_PERSON' });
    expect(handler.apply).toHaveBeenCalledTimes(1);
  });
});

describe('RP-37 deciding a request', () => {
  async function pending() {
    const ctx = setup();
    const out = await ask(ctx.service, ctx.db, preparer);
    return { ...ctx, id: out.request.id };
  }

  it('the maker cannot approve their own request (403), Super Admin included', async () => {
    const { service, id, handler } = await pending();
    await expect(service.approve(preparer, id, undefined)).rejects.toBeInstanceOf(ForbiddenException);
    await expect(service.approve(superAdminMaker, id, undefined)).rejects.toBeInstanceOf(ForbiddenException);
    expect(handler.apply).not.toHaveBeenCalled();
  });

  it('anyone who prepared the record cannot approve it either', async () => {
    const ctx = setup();
    const out = await ask(ctx.service, ctx.db, { id: 'clerk', roles: [], permissions: [] }, { preparedByIds: ['calculator'] });
    await expect(
      ctx.service.approve({ id: 'calculator', roles: [], permissions: ['billing.invoice_runs.approve'] } as any, out.request.id, undefined),
    ).rejects.toThrow('You prepared this record');
  });

  it('needs the kind\'s approve permission', async () => {
    const { service, id } = await pending();
    await expect(service.approve({ id: 'other', roles: [], permissions: [] } as any, id, undefined)).rejects.toThrow(
      'billing.invoice_runs.approve',
    );
  });

  it('a checker approves: the change is applied, the request decided and audited, follow-up work runs', async () => {
    const { service, id, handler, db, audit } = await pending();
    await service.approve(approver, id, 'Checked against the rota');
    expect(handler.apply).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ id }), expect.objectContaining({ approverId: 'checker' }));
    expect(db.rows[0]).toMatchObject({ status: 'APPROVED', decidedById: 'checker', decisionMode: 'SECOND_PERSON', decisionReason: 'Checked against the rota' });
    expect(audit.logAudit).toHaveBeenLastCalledWith(expect.objectContaining({ action: 'financial_approval_approved', module: 'BILLING' }));
    expect(handler.afterCommit).toHaveBeenCalledTimes(1);
  });

  it('the record changed since it was asked: 409, nothing applied, the request superseded', async () => {
    const { service, id, handler, db, record } = await pending();
    record.total = '150.00';
    await expect(service.approve(approver, id, undefined)).rejects.toBeInstanceOf(ConflictException);
    expect(handler.apply).not.toHaveBeenCalled();
    expect(db.rows[0].status).toBe('SUPERSEDED');
  });

  it('a decided request cannot be decided again', async () => {
    const { service, id } = await pending();
    await service.approve(approver, id, undefined);
    await expect(service.approve({ ...approver, id: 'third' }, id, undefined)).rejects.toBeInstanceOf(ConflictException);
  });

  it('reject needs a reason, is by a checker, and closes the request', async () => {
    const { service, id, handler, db } = await pending();
    await expect(service.reject(approver, id, 'no')).rejects.toThrow('at least 5');
    await expect(service.reject(preparer, id, 'Wrong period')).rejects.toBeInstanceOf(ForbiddenException);
    await service.reject(approver, id, 'Wrong period');
    expect(db.rows[0]).toMatchObject({ status: 'REJECTED', decidedById: 'checker', decisionReason: 'Wrong period' });
    expect(handler.onClosed).toHaveBeenCalledWith(expect.anything(), expect.anything(), 'REJECTED');
    expect(handler.apply).not.toHaveBeenCalled();
  });

  it('the maker can withdraw; someone without the approve permission who did not ask cannot', async () => {
    const { service, id, db } = await pending();
    await expect(service.cancel({ id: 'stranger', roles: [], permissions: [] } as any, id, undefined)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    await service.cancel({ id: 'maker', roles: [], permissions: [] } as any, id, 'Calculated the wrong period');
    expect(db.rows[0].status).toBe('CANCELLED');
  });

  it('snapshots are compared by canonical hash (key order and money format do not matter)', () => {
    expect(snapshotHash({ a: 1, b: new Prisma.Decimal('2.50') })).toBe(snapshotHash({ b: '2.5', a: 1 }));
  });
});
