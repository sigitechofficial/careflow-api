import { ConflictException } from '@nestjs/common';
import { InvoiceRunClaimKind, InvoiceRunLineType, InvoiceRunStatus, Prisma } from '@prisma/client';
import { InvoiceRunsService } from './invoice-runs.service';
import { claimsForRunLines } from './invoice-run-claims.util';
import {
  agreedChargeAmount,
  agreedChargeOccurrences,
  mondayOf,
  percentageDiscountAmount,
} from './invoice-agreed-charges.util';

/**
 * RP-19 (remainder): invoice runs bill the charges agreed with the client (carried over from the accepted
 * quote as ServiceUserAgreedCharge): a one-off set-up fee once on its date, recurring £ charges per week /
 * month, discounts as negative lines; to the payer in force on the day; claimed so they are never billed
 * twice; a one-off becomes INVOICED when its run is approved.
 */
const TZ = 'Europe/London';
const D = (v: string) => new Prisma.Decimal(v);
const day = (iso: string) => new Date(`${iso}T00:00:00.000Z`);

describe('agreed charge occurrences and amounts', () => {
  const charge = (frequency: 'ONE_OFF' | 'WEEKLY' | 'MONTHLY', from: string, to: string | null = null) => ({
    frequency,
    effectiveFrom: day(from),
    effectiveTo: to ? day(to) : null,
  });

  it('a one-off is one occurrence on its date, once that date is reached', () => {
    expect(agreedChargeOccurrences(charge('ONE_OFF', '2027-04-05'), '2027-04-11')).toEqual([
      { key: '2027-04-05', dayIso: '2027-04-05' },
    ]);
    expect(agreedChargeOccurrences(charge('ONE_OFF', '2027-04-12'), '2027-04-11')).toEqual([]);
  });

  it('a weekly charge: one occurrence per Monday-to-Sunday week in force on any day (no part weeks)', () => {
    // Starts on a Wednesday: the first week is keyed on its Monday and billed from the Wednesday.
    expect(agreedChargeOccurrences(charge('WEEKLY', '2027-04-07', '2027-04-20'), '2027-04-30')).toEqual([
      { key: '2027-04-05', dayIso: '2027-04-07' },
      { key: '2027-04-12', dayIso: '2027-04-12' },
      { key: '2027-04-19', dayIso: '2027-04-19' },
    ]);
    expect(mondayOf('2027-04-11')).toBe('2027-04-05');
  });

  it('a monthly charge: one occurrence per calendar month in force', () => {
    expect(agreedChargeOccurrences(charge('MONTHLY', '2027-01-15'), '2027-03-31').map((o) => o.key)).toEqual([
      '2027-01-01',
      '2027-02-01',
      '2027-03-01',
    ]);
  });

  it('amounts are exact: mileage = miles × rate to the penny (half up); percentage discount negative to the penny', () => {
    expect(agreedChargeAmount({ amount: null, quantity: D('12.5'), unitAmount: D('0.4500') })!.toFixed(2)).toBe('5.63');
    expect(agreedChargeAmount({ amount: D('-10'), quantity: null, unitAmount: null })!.toFixed(2)).toBe('-10.00');
    expect(percentageDiscountAmount(D('45.00'), '10').toFixed(2)).toBe('-4.50');
    expect(percentageDiscountAmount(D('33.35'), '10').toFixed(2)).toBe('-3.34');
  });

  it('every agreed-charge line claims its occurrence once; an exception line claims nothing', () => {
    const claims = claimsForRunLines(
      [
        { lineType: InvoiceRunLineType.AGREED_CHARGE, serviceUserId: 'su-1', agreedChargeId: 'c1', agreedChargeOccurrence: day('2027-04-05'), description: 'Set-up fee' },
        { lineType: InvoiceRunLineType.AGREED_CHARGE, serviceUserId: 'su-1', agreedChargeId: 'c1', agreedChargeOccurrence: day('2027-04-05'), description: 'Set-up fee' },
        { lineType: InvoiceRunLineType.AGREED_CHARGE, serviceUserId: 'su-1', agreedChargeId: 'c2', agreedChargeOccurrence: day('2027-04-05'), exceptionMessage: 'No funding' },
      ],
      new Map(),
      { claimsExceptions: false },
    );
    expect(claims).toEqual([
      expect.objectContaining({ kind: InvoiceRunClaimKind.AGREED_CHARGE, claimKey: 'AGREED_CHARGE:c1:2027-04-05', agreedChargeId: 'c1' }),
    ]);
  });
});

describe('invoice run calculation bills agreed charges', () => {
  type Charge = Record<string, any>;
  const clientLine = (over: Record<string, any> = {}) => ({
    id: 'line-client',
    serviceUserId: 'su-1',
    funderId: 'payer-grace',
    funder: { id: 'payer-grace', name: 'Grace Hughes (paying for Margaret Hughes)' },
    packageName: null,
    startDate: day('2027-04-05'),
    endDate: null,
    isActive: true,
    status: 'ACTIVE',
    splitPercent: null,
    splitPriority: 1,
    isPrimary: true,
    createdAt: new Date('2027-04-01T09:00:00Z'),
    deletedAt: null,
    ...over,
  });
  // As the quote carry-over creates them: the £50 set-up fee and a 10% weekly discount, billed to the client line.
  const setupFee = (over: Charge = {}): Charge => ({
    id: 'charge-setup',
    serviceUserId: 'su-1',
    serviceUserFundingId: 'line-client',
    kind: 'SETUP_FEE',
    description: 'Set-up fee',
    frequency: 'ONE_OFF',
    amount: D('50.00'),
    percent: null,
    quantity: null,
    unitAmount: null,
    effectiveFrom: day('2027-04-05'),
    effectiveTo: null,
    status: 'ACTIVE',
    deletedAt: null,
    ...over,
  });
  const weeklyDiscount = (over: Charge = {}): Charge => ({
    ...setupFee(),
    id: 'charge-discount',
    kind: 'DISCOUNT',
    description: 'Family discount',
    frequency: 'WEEKLY',
    amount: null,
    percent: D('10.0000'),
    ...over,
  });
  const recon = (id: string, startIso: string, amount: string) => ({
    id,
    serviceUserId: 'su-1',
    visitRef: `V-${id}`,
    approvedBillStart: new Date(startIso),
    approvedBillEnd: new Date(new Date(startIso).getTime() + 3600_000),
    plannedStartDateTime: new Date(startIso),
    billableMinutes: 60,
    billableAmount: D(amount),
    chargeCardId: 'card-quote',
    serviceUserFundingId: 'line-client',
    pricingSnapshot: null,
  });

  /** Claims held by any run, keyed by claimKey (persist across calculations, like the table). */
  function world(charges: Charge[], fundings = [clientLine()]) {
    const claims = new Map<string, { invoiceRunId: string; agreedChargeId: string | null; claimKey: string }>();
    return { charges, fundings, claims };
  }

  async function calculate(
    w: ReturnType<typeof world>,
    runId: string,
    periodStart: string,
    periodEnd: string,
    recons: any[],
    opts: { cadence?: string; openRuns?: Array<{ periodStart: Date; periodEnd: Date }>; shares?: any[] } = {},
  ) {
    const written: any[] = [];
    const db: any = {
      invoiceRun: {
        findUnique: jest.fn(async () => ({
          id: runId,
          status: InvoiceRunStatus.CALCULATING,
          periodStart: day(periodStart),
          periodEnd: day(periodEnd),
        })),
        findMany: jest.fn(async () => opts.openRuns ?? []),
        updateMany: jest.fn(async () => ({ count: 1 })),
      },
      visitReconciliation: { findMany: jest.fn(async () => recons) },
      // RP-28: stored charge shares (none unless a case sets them).
      visitChargeShare: { findMany: jest.fn(async () => opts.shares ?? []) },
      serviceUser: { findMany: jest.fn(async () => [{ id: 'su-1', invoiceBillingFrequency: opts.cadence ?? 'WEEKLY' }]) },
      serviceUserFunding: { findMany: jest.fn(async () => w.fundings) },
      serviceUserAgreedCharge: {
        findMany: jest.fn(async () => w.charges.filter((c) => c.status === 'ACTIVE' && !c.deletedAt)),
      },
      scheduledJobCancellation: { findMany: jest.fn(async () => []) },
      invoiceRunClaim: {
        deleteMany: jest.fn(async ({ where }: any) => {
          for (const [k, v] of w.claims) if (v.invoiceRunId === where.invoiceRunId) w.claims.delete(k);
          return { count: 0 };
        }),
        findMany: jest.fn(async ({ where }: any) =>
          [...w.claims.values()].filter((c) =>
            where.claimKey?.in
              ? where.claimKey.in.includes(c.claimKey)
              : where.agreedChargeId?.in.includes(c.agreedChargeId) && c.invoiceRunId !== where.invoiceRunId?.not,
          ),
        ),
        createMany: jest.fn(async ({ data }: any) => {
          for (const c of data) w.claims.set(c.claimKey, c);
          return { count: data.length };
        }),
      },
      invoiceRunLine: {
        deleteMany: jest.fn(async () => ({ count: 0 })),
        createMany: jest.fn(async ({ data }: any) => {
          written.push(...data);
          return { count: data.length };
        }),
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
    await (s as any).calculateUnderLease('u1', runId, { token: 't', previousStatus: InvoiceRunStatus.DRAFT, renew: async () => undefined });
    const runUpdate = db.invoiceRun.updateMany.mock.calls[0][0].data;
    return { lines: written, netTotal: runUpdate.netTotal as Prisma.Decimal, exceptionCount: runUpdate.exceptionCount };
  }

  const view = (lines: any[]) =>
    lines.map((l) => [l.lineType, l.description, new Prisma.Decimal(l.amount).toFixed(2), l.funderId, l.exceptionMessage ?? null]);

  it('a converted quote with a £50 set-up fee and a 10% weekly discount: both on the first invoice, exactly once', async () => {
    const w = world([setupFee(), weeklyDiscount()]);
    const first = await calculate(w, 'run-1', '2027-04-05', '2027-04-11', [
      recon('r1', '2027-04-05T09:00:00Z', '18.00'),
      recon('r2', '2027-04-07T09:00:00Z', '27.00'),
    ]);
    expect(view(first.lines)).toEqual([
      ['VISIT_CHARGE', 'Visit charge — V-r1 (Grace Hughes (paying for Margaret Hughes))', '18.00', 'payer-grace', null],
      ['VISIT_CHARGE', 'Visit charge — V-r2 (Grace Hughes (paying for Margaret Hughes))', '27.00', 'payer-grace', null],
      ['AGREED_CHARGE', 'Set-up fee (2027-04-05)', '50.00', 'payer-grace', null],
      ['AGREED_CHARGE', 'Family discount (10% of £45.00)', '-4.50', 'payer-grace', null],
    ]);
    expect(first.netTotal.toFixed(2)).toBe('90.50');
    expect(first.lines.find((l) => l.agreedChargeId === 'charge-setup').serviceUserFundingId).toBe('line-client');
    expect([...w.claims.keys()]).toEqual(
      expect.arrayContaining(['VISIT:r1', 'VISIT:r2', 'AGREED_CHARGE:charge-setup:2027-04-05', 'AGREED_CHARGE:charge-discount:2027-04-05']),
    );

    // Calculating the same run again replaces its own lines and claims: still once.
    const again = await calculate(w, 'run-1', '2027-04-05', '2027-04-11', [
      recon('r1', '2027-04-05T09:00:00Z', '18.00'),
      recon('r2', '2027-04-07T09:00:00Z', '27.00'),
    ]);
    expect(again.lines.filter((l) => l.agreedChargeId === 'charge-setup')).toHaveLength(1);

    // The next week's run: the set-up fee is not billed again (claimed by run 1, and INVOICED once run 1 is
    // approved); the discount applies to that week's care.
    const second = await calculate(w, 'run-2', '2027-04-12', '2027-04-18', [recon('r3', '2027-04-13T09:00:00Z', '18.00')]);
    expect(view(second.lines)).toEqual([
      ['VISIT_CHARGE', 'Visit charge — V-r3 (Grace Hughes (paying for Margaret Hughes))', '18.00', 'payer-grace', null],
      ['AGREED_CHARGE', 'Family discount (10% of £18.00)', '-1.80', 'payer-grace', null],
    ]);
  });

  it('a weekly £ charge on a monthly run: one line per week in force; a one-off dated before the period is a late charge', async () => {
    const mileage = setupFee({
      id: 'charge-mileage',
      kind: 'MILEAGE',
      description: 'Mileage',
      frequency: 'WEEKLY',
      amount: null,
      quantity: D('10'),
      unitAmount: D('0.4500'),
      effectiveFrom: day('2027-04-05'),
    });
    const w = world([mileage, setupFee({ effectiveFrom: day('2027-03-29') })], [clientLine({ startDate: day('2027-03-01') })]);
    const res = await calculate(w, 'run-m', '2027-04-01', '2027-04-30', [], { cadence: 'MONTHLY' });
    expect(view(res.lines)).toEqual([
      ['AGREED_CHARGE', 'Mileage (week of 2027-04-05)', '4.50', 'payer-grace', null],
      ['AGREED_CHARGE', 'Mileage (week of 2027-04-12)', '4.50', 'payer-grace', null],
      ['AGREED_CHARGE', 'Mileage (week of 2027-04-19)', '4.50', 'payer-grace', null],
      ['AGREED_CHARGE', 'Mileage (week of 2027-04-26)', '4.50', 'payer-grace', null],
      ['AGREED_CHARGE', 'Late charge — Set-up fee (2027-03-29)', '50.00', 'payer-grace', null],
    ]);
  });

  it('an occurrence another run already claimed, or whose day another open run covers, is left to that run', async () => {
    const w = world([setupFee()]);
    w.claims.set('AGREED_CHARGE:charge-setup:2027-04-05', { invoiceRunId: 'other', agreedChargeId: 'charge-setup', claimKey: 'AGREED_CHARGE:charge-setup:2027-04-05' });
    expect((await calculate(w, 'run-1', '2027-04-05', '2027-04-11', [])).lines).toEqual([]);

    const w2 = world([setupFee()]);
    const covered = await calculate(w2, 'run-next', '2027-04-12', '2027-04-18', [], {
      openRuns: [{ periodStart: day('2027-04-05'), periodEnd: day('2027-04-11') }],
    });
    expect(covered.lines).toEqual([]);
  });

  it('a person on another cadence is not billed by this run (their own cadence run bills them)', async () => {
    const w = world([setupFee()]);
    expect((await calculate(w, 'run-1', '2027-04-01', '2027-04-30', [], { cadence: 'WEEKLY' })).lines).toEqual([]);
  });

  it('no funding in force for the payer on the day: an exception line that claims nothing', async () => {
    const w = world([setupFee()], [clientLine({ startDate: day('2027-04-10') })]);
    const res = await calculate(w, 'run-1', '2027-04-05', '2027-04-11', []);
    expect(res.exceptionCount).toBe(1);
    expect(view(res.lines)).toEqual([
      [
        'AGREED_CHARGE',
        'Set-up fee (2027-04-05)',
        '0.00',
        null,
        expect.stringContaining('Set-up fee: its payer (Grace Hughes (paying for Margaret Hughes)) has no funding in force on 2027-04-05'),
      ],
    ]);
    expect([...w.claims.keys()]).toEqual([]);
  });

  it('a charge with no payer line named goes to the primary line in force on its day', async () => {
    const council = clientLine({ id: 'line-council', funderId: 'kent', funder: { id: 'kent', name: 'Kent' }, isPrimary: false, splitPercent: D('60') });
    const client = clientLine({ splitPercent: D('40') });
    const w = world([setupFee({ serviceUserFundingId: null })], [council, client]);
    const res = await calculate(w, 'run-1', '2027-04-05', '2027-04-11', []);
    expect(view(res.lines)).toEqual([['AGREED_CHARGE', 'Set-up fee (2027-04-05)', '50.00', 'payer-grace', null]]);
  });
});

describe('approving a run makes its one-off agreed charges INVOICED, atomically', () => {
  function tx(count: number) {
    return {
      invoiceRunLine: { findMany: jest.fn(async () => [{ agreedChargeId: 'charge-setup' }, { agreedChargeId: 'charge-setup' }]) },
      serviceUserAgreedCharge: { updateMany: jest.fn(async () => ({ count })) },
    } as any;
  }

  it('moves ACTIVE → INVOICED with the run, only from ACTIVE', async () => {
    const t = tx(1);
    const at = new Date('2027-04-12T10:00:00Z');
    await (InvoiceRunsService.prototype as any).markOneOffAgreedChargesInvoiced.call({}, t, 'run-1', at);
    expect(t.serviceUserAgreedCharge.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ['charge-setup'] }, status: 'ACTIVE', deletedAt: null },
      data: { status: 'INVOICED', invoicedAt: at, invoiceRunId: 'run-1' },
    });
  });

  it('409 when one was cancelled or invoiced elsewhere since the calculation (the approval rolls back)', async () => {
    await expect(
      (InvoiceRunsService.prototype as any).markOneOffAgreedChargesInvoiced.call({}, tx(0), 'run-1', new Date()),
    ).rejects.toBeInstanceOf(ConflictException);
  });
});
