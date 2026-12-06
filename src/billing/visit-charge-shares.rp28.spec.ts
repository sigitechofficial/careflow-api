import { readFileSync } from 'fs';
import { join } from 'path';
import { InvoiceRunStatus, Prisma } from '@prisma/client';
import { InvoiceRunsService } from './invoice-runs.service';
import { planVisitChargeShares } from './visit-charge-shares.util';

/**
 * RP-28: a visit's charge is shared between its payers when it is priced (typed VisitChargeShare rows:
 * funding line, funder, exact amount, charge card) and invoicing copies the shares as they are: no funder
 * names, no money read from text, zero tolerance.
 * RP-21: shares are allocated by largest remainder in Decimal (always sum to the total to the penny), and a
 * visit whose splits on its day do not total 100% is not billed.
 */
const D = (v: string) => new Prisma.Decimal(v);
const money = (xs: Prisma.Decimal[]) => xs.map((x) => x.toFixed(2));
const line = (id: string, splitPercent: string | null, over: Record<string, any> = {}) => ({
  id,
  funderId: `f-${id}`,
  funderName: id === 'council' ? 'Kent Council' : 'Grace Hughes',
  splitPercent: splitPercent == null ? null : D(splitPercent),
  splitPriority: id === 'council' ? 1 : 2,
  isPrimary: id === 'council',
  ...over,
});

describe('RP-28 charge shares are planned when the visit is priced', () => {
  const inForce = [line('council', '60'), line('client', '40')];

  it('priced per funder: each funder its own card price × split %, with its card, by funding line id', () => {
    const plan = planVisitChargeShares({
      total: D('19.20'),
      inForce,
      dayKey: '2027-04-05',
      perFunder: [
        { fundingId: 'council', funderId: 'f-council', chargeCardId: 'card-la', splitPercent: 60, amount: 12, included: true },
        { fundingId: 'client', funderId: 'f-client', chargeCardId: 'card-quote', splitPercent: 40, amount: 7.2, included: true },
      ],
      chargeCardId: 'card-la',
    });
    expect(plan.issue).toBeNull();
    expect(plan.shares.map((s) => [s.serviceUserFundingId, s.funderId, s.amount.toFixed(2), s.chargeCardId])).toEqual([
      ['council', 'f-council', '12.00', 'card-la'],
      ['client', 'f-client', '7.20', 'card-quote'],
    ]);
  });

  it('a stored (frozen / manual) charge that differs from the live per-funder total is shared in those proportions, exactly', () => {
    const plan = planVisitChargeShares({
      total: D('20.00'),
      inForce,
      dayKey: '2027-04-05',
      perFunder: [
        { fundingId: 'council', funderId: 'f-council', chargeCardId: 'card-la', splitPercent: 60, amount: 12, included: true },
        { fundingId: 'client', funderId: 'f-client', chargeCardId: 'card-quote', splitPercent: 40, amount: 7.2, included: true },
      ],
      chargeCardId: null,
    });
    expect(money(plan.shares.map((s) => s.amount))).toEqual(['12.50', '7.50']);
  });

  it('priced on one card: split by the % in force (largest remainder); an incomplete split gives no shares and an issue', () => {
    const plan = planVisitChargeShares({ total: D('25.00'), inForce, dayKey: '2027-04-05', perFunder: null, chargeCardId: 'card-1' });
    expect(plan.shares.map((s) => [s.serviceUserFundingId, s.amount.toFixed(2), s.chargeCardId])).toEqual([
      ['council', '15.00', 'card-1'],
      ['client', '10.00', 'card-1'],
    ]);
    const bad = planVisitChargeShares({
      total: D('25.00'),
      inForce: [line('council', '50'), line('client', '30')],
      dayKey: '2027-04-05',
      perFunder: null,
      chargeCardId: 'card-1',
    });
    expect(bad.shares).toEqual([]);
    expect(bad.issue).toMatch(/total 80.00%/);
  });

  it('no charge (null or £0): no shares, no issue', () => {
    expect(planVisitChargeShares({ total: null, inForce, dayKey: 'd', perFunder: null, chargeCardId: null })).toEqual({ shares: [], issue: null });
    expect(planVisitChargeShares({ total: D('0'), inForce, dayKey: 'd', perFunder: null, chargeCardId: null })).toEqual({ shares: [], issue: null });
  });

  it('the shares are frozen with the charge: the database refuses any change while the visit is charge-locked', () => {
    const sql = readFileSync(join(__dirname, '..', '..', 'prisma', 'migrations', '20270304020000_visit_charge_shares', 'migration.sql'), 'utf8');
    expect(sql).toContain('BEFORE INSERT OR UPDATE OR DELETE ON "billing"."VisitChargeShare"');
    expect(sql).toContain('"chargeLockedByInvoiceRunId"');
    expect(sql).toContain("ERRCODE = 'check_violation'");
  });
});

describe('RP-28 invoicing copies the stored shares as they are', () => {
  const TZ = 'Europe/London';
  const funding = (id: string, funderName: string, splitPercent: string | null, isPrimary: boolean) => ({
    id,
    serviceUserId: 'su-1',
    funderId: `f-${id}`,
    funder: { id: `f-${id}`, name: funderName },
    packageName: null,
    startDate: new Date('2027-01-01T00:00:00Z'),
    endDate: null,
    isActive: true,
    status: 'ACTIVE',
    splitPercent: splitPercent == null ? null : D(splitPercent),
    splitPriority: isPrimary ? 1 : 2,
    isPrimary,
    createdAt: new Date('2027-01-01T09:00:00Z'),
  });
  const recon = (amount: string, serviceUserFundingId: string | null = 'council') => ({
    id: 'r1',
    serviceUserId: 'su-1',
    visitRef: 'V-1',
    approvedBillStart: new Date('2027-04-06T09:00:00Z'),
    approvedBillEnd: new Date('2027-04-06T10:00:00Z'),
    plannedStartDateTime: new Date('2027-04-06T09:00:00Z'),
    billableMinutes: 60,
    billableAmount: D(amount),
    chargeCardId: 'card-la',
    serviceUserFundingId,
    // A pricing snapshot whose text would mislead a name/text-based split: it is never read.
    pricingSnapshot: { funderClientCharges: [{ funderName: 'Kent Council', shareAmount: '£99.99' }] },
  });
  const share = (fundingId: string, amount: string, chargeCardId: string) => ({
    id: `s-${fundingId}`,
    visitReconciliationId: 'r1',
    serviceUserFundingId: fundingId,
    funderId: `f-${fundingId}`,
    amount: D(amount),
    chargeCardId,
    splitPercent: fundingId === 'council' ? D('60') : D('40'),
  });

  async function calculate(fundings: any[], recons: any[], shares: any[]) {
    const written: any[] = [];
    const db: any = {
      invoiceRun: {
        findUnique: jest.fn(async () => ({
          id: 'run-1',
          status: InvoiceRunStatus.CALCULATING,
          periodStart: new Date('2027-04-05T00:00:00Z'),
          periodEnd: new Date('2027-04-11T00:00:00Z'),
        })),
        findMany: jest.fn(async () => []),
        updateMany: jest.fn(async () => ({ count: 1 })),
      },
      visitReconciliation: { findMany: jest.fn(async () => recons) },
      visitChargeShare: { findMany: jest.fn(async () => shares) },
      serviceUser: { findMany: jest.fn(async () => [{ id: 'su-1', invoiceBillingFrequency: 'WEEKLY' }]) },
      serviceUserFunding: { findMany: jest.fn(async () => fundings) },
      serviceUserAgreedCharge: { findMany: jest.fn(async () => []) },
      scheduledJobCancellation: { findMany: jest.fn(async () => []) },
      invoiceRunClaim: { deleteMany: jest.fn(async () => ({})), findMany: jest.fn(async () => []), createMany: jest.fn(async () => ({})) },
      invoiceRunLine: {
        deleteMany: jest.fn(async () => ({})),
        createMany: jest.fn(async ({ data }: any) => written.push(...data)),
      },
      serviceUserTimebankCharge: { groupBy: jest.fn(async () => []) },
      invoiceRunAuditEvent: { create: jest.fn(async () => ({})) },
      $executeRaw: jest.fn(async () => 1),
    };
    db.$transaction = jest.fn(async (fn: any) => fn(db));
    const s = Object.create(InvoiceRunsService.prototype) as InvoiceRunsService;
    Object.assign(s as any, {
      prisma: db,
      orgSettings: { getOperationalTimezone: jest.fn(async () => TZ) },
      invoiceTimebank: { addLines: jest.fn(async () => 0) },
      logger: { warn: jest.fn(), error: jest.fn() },
    });
    jest.spyOn(s as any, 'syncInvoiceDocuments').mockResolvedValue(undefined);
    await (s as any).calculateUnderLease('u1', 'run-1', { token: 't', previousStatus: InvoiceRunStatus.DRAFT, renew: async () => undefined });
    return written.map((l) => [l.serviceUserFundingId, l.funderId, new Prisma.Decimal(l.amount).toFixed(2), l.chargeCardId, l.exceptionMessage ?? null]);
  }

  const mixed = (councilName = 'Kent Council') => [funding('council', councilName, '60', true), funding('client', 'Grace Hughes', '40', false)];

  it('one line per share: funding line, funder, exact amount and the card each share was priced on; they sum to the charge', async () => {
    expect(await calculate(mixed(), [recon('19.20')], [share('council', '12.00', 'card-la'), share('client', '7.20', 'card-quote')])).toEqual([
      ['council', 'f-council', '12.00', 'card-la', null],
      ['client', 'f-client', '7.20', 'card-quote', null],
    ]);
  });

  it('renaming a funder changes nothing (attribution is by id; the snapshot text is never read)', async () => {
    const before = await calculate(mixed(), [recon('19.20')], [share('council', '12.00', 'card-la'), share('client', '7.20', 'card-quote')]);
    const after = await calculate(mixed('Kent County Council (renamed)'), [recon('19.20')], [share('council', '12.00', 'card-la'), share('client', '7.20', 'card-quote')]);
    expect(after).toEqual(before);
  });

  it('zero tolerance: shares a penny away from the charge make the visit an exception, nothing is billed', async () => {
    const lines = await calculate(mixed(), [recon('19.21')], [share('council', '12.00', 'card-la'), share('client', '7.20', 'card-quote')]);
    expect(lines).toEqual([[null, null, '0.00', 'card-la', expect.stringContaining("The payers' shares (£19.20) do not add up to the visit's charge (£19.21)")]]);
  });

  it('a share naming a line not in force on the visit day (RP-18) is an exception', async () => {
    const ended = [{ ...funding('council', 'Kent Council', '60', true), endDate: new Date('2027-04-01T00:00:00Z') }, funding('client', 'Grace Hughes', '100', false)];
    const lines = await calculate(ended, [recon('19.20')], [share('council', '12.00', 'card-la'), share('client', '7.20', 'card-quote')]);
    expect(lines[0]![4]).toMatch(/Priced for Kent Council, which has no funding in force on 2027-04-06/);
  });

  it('priced before shares were kept: a sole payer in force is billed the whole charge; several payers need a re-evaluation', async () => {
    expect(await calculate([funding('council', 'Kent Council', null, true)], [recon('25.00')], [])).toEqual([
      ['council', 'f-council', '25.00', 'card-la', null],
    ]);
    const lines = await calculate(mixed(), [recon('25.00')], []);
    expect(lines).toEqual([[null, null, '0.00', 'card-la', expect.stringContaining('priced before each payer\'s share was kept and 2 funding lines are in force on 2027-04-06')]]);
  });
});

describe('RP-28 a manual charge is shared again in the same write', () => {
  const { VisitReconciliationsService } = jest.requireActual('./visit-reconciliations.service');
  const fundings = [
    { id: 'council', status: 'ACTIVE', isActive: true, funderId: 'f-council', isPrimary: true, splitPriority: 1, splitPercent: new Prisma.Decimal('60'), startDate: new Date('2027-01-01T00:00:00Z'), endDate: null, createdAt: new Date('2027-01-01T00:00:00Z'), packageName: null, defaultChargeCardId: 'card-la', purchaseOrderNumber: null, purchaseOrderExpiresAt: null, billingContactName: null, funder: { name: 'Kent Council', defaultChargeCardId: null, contactName: null, email: null } },
    { id: 'client', status: 'ACTIVE', isActive: true, funderId: 'f-client', isPrimary: false, splitPriority: 2, splitPercent: new Prisma.Decimal('40'), startDate: new Date('2027-01-01T00:00:00Z'), endDate: null, createdAt: new Date('2027-01-01T00:00:00Z'), packageName: null, defaultChargeCardId: 'card-quote', purchaseOrderNumber: null, purchaseOrderExpiresAt: null, billingContactName: null, funder: { name: 'Grace Hughes', defaultChargeCardId: null, contactName: null, email: null } },
  ];
  function harness(current: any[]) {
    const created: any[] = [];
    const db: any = {
      serviceUser: { findFirst: jest.fn(async () => ({ currentFundingId: null, fundings })) },
      visitChargeShare: {
        findMany: jest.fn(async () => current),
        deleteMany: jest.fn(async () => ({ count: current.length })),
        createMany: jest.fn(async ({ data }: any) => created.push(...data)),
      },
    };
    const s = Object.create(VisitReconciliationsService.prototype);
    Object.assign(s, { orgSettings: { getOperationalTimezone: jest.fn(async () => 'Europe/London') } });
    const row = { id: 'r1', serviceUserId: 'su-1', approvedBillStart: new Date('2027-04-06T09:00:00Z'), plannedStartDateTime: new Date('2027-04-06T09:00:00Z'), chargeCardId: 'card-la' };
    return { s, db, row, created };
  }

  it('keeps a per-funder priced visit in its proportions (12.00 / 7.20 → 12.50 / 7.50 for £20.00)', async () => {
    const h = harness([
      { serviceUserFundingId: 'council', funderId: 'f-council', chargeCardId: 'card-la', splitPercent: new Prisma.Decimal('60'), amount: new Prisma.Decimal('12.00') },
      { serviceUserFundingId: 'client', funderId: 'f-client', chargeCardId: 'card-quote', splitPercent: new Prisma.Decimal('40'), amount: new Prisma.Decimal('7.20') },
    ]);
    expect(await h.s.reshareCharge(h.db, h.row, new Prisma.Decimal('20.00'))).toBeNull();
    expect(h.created.map((c: any) => [c.serviceUserFundingId, c.amount.toFixed(2), c.chargeCardId])).toEqual([
      ['council', '12.50', 'card-la'],
      ['client', '7.50', 'card-quote'],
    ]);
  });

  it('without earlier shares, splits by the % in force on the visit day', async () => {
    const h = harness([]);
    await h.s.reshareCharge(h.db, h.row, new Prisma.Decimal('33.33'));
    expect(h.created.map((c: any) => [c.serviceUserFundingId, c.amount.toFixed(2)])).toEqual([
      ['council', '20.00'],
      ['client', '13.33'],
    ]);
  });
});
