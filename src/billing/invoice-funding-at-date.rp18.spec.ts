import { InvoiceRunStatus, Prisma } from '@prisma/client';
import { dayKeyInTimeZone } from '../common/utils/operational-day.util';
import { invoiceFundingIssue, invoiceFundingOn } from './funding-at-date.util';
import { InvoiceRunsService } from './invoice-runs.service';

/**
 * RP-18: invoicing bills a visit to the funding in force on the visit's UK local day, not to the
 * funding that is active today.
 */

const TZ = 'Europe/London';
const dayOf = (d: Date) => dayKeyInTimeZone(d, TZ);

type Funding = {
  id: string;
  serviceUserId: string;
  funderId: string | null;
  funder: { id: string; name: string } | null;
  packageName: string | null;
  startDate: Date | null;
  endDate: Date | null;
  isActive: boolean;
  status: string;
  splitPercent: Prisma.Decimal | null;
  splitPriority: number;
  isPrimary: boolean;
  createdAt: Date;
};

const funding = (over: Partial<Funding> & Pick<Funding, 'id'>): Funding => ({
  serviceUserId: 'su-1',
  funderId: over.id === 'council' ? 'f-council' : over.id === 'private' ? 'f-private' : null,
  funder:
    over.id === 'council'
      ? { id: 'f-council', name: 'Kent Council' }
      : over.id === 'private'
        ? { id: 'f-private', name: 'Self funded' }
        : null,
  packageName: null,
  startDate: null,
  endDate: null,
  isActive: true,
  status: 'ACTIVE',
  splitPercent: null,
  splitPriority: 1,
  isPrimary: true,
  createdAt: new Date('2026-01-01T09:00:00Z'),
  ...over,
});

/**
 * Council funding until 31 March, private from 1 April. Dates as stored by the app (local midnight,
 * which is 23:00 UTC the evening before during BST); the council line has since ENDED.
 */
const councilThenPrivate = () => [
  funding({
    id: 'council',
    startDate: new Date('2026-01-01T00:00:00Z'),
    endDate: new Date('2026-03-31T00:00:00Z'),
    status: 'ENDED',
    isActive: false,
  }),
  funding({ id: 'private', startDate: new Date('2026-03-31T23:00:00Z') }),
];

describe('RP-18 invoiceFundingOn (the dated resolver)', () => {
  it('a funder change mid-period: each day gets only the line whose dates contain it', () => {
    const lines = councilThenPrivate();
    expect(invoiceFundingOn(lines, '2026-03-30', dayOf).inForce.map((l) => l.id)).toEqual(['council']);
    expect(invoiceFundingOn(lines, '2026-04-02', dayOf).inForce.map((l) => l.id)).toEqual(['private']);
  });

  it('an ended line still bills the days inside its dates (late charge)', () => {
    const onDay = invoiceFundingOn(councilThenPrivate(), '2026-03-15', dayOf);
    expect(onDay.inForce.map((l) => l.id)).toEqual(['council']);
    expect(invoiceFundingIssue(onDay, (l) => l.funder?.name ?? '')).toBeNull();
  });

  it('23:30 BST the day before the new funding starts belongs to the old funder (UK local day)', () => {
    const lines = councilThenPrivate();
    const at2330Bst = new Date('2026-03-31T22:30:00Z'); // 31 Mar 23:30 BST
    const at0030Bst = new Date('2026-03-31T23:30:00Z'); // 1 Apr 00:30 BST, still 31 Mar in UTC
    expect(invoiceFundingOn(lines, dayOf(at2330Bst), dayOf).inForce.map((l) => l.id)).toEqual(['council']);
    expect(invoiceFundingOn(lines, dayOf(at0030Bst), dayOf).inForce.map((l) => l.id)).toEqual(['private']);
  });

  it('a new line added before the old one was ended does not take the old days', () => {
    const lines = [
      funding({ id: 'council', startDate: new Date('2026-01-01T00:00:00Z') }), // not ended yet
      funding({ id: 'private', startDate: new Date('2026-04-01T00:00:00Z') }),
    ];
    expect(invoiceFundingOn(lines, '2026-03-20', dayOf).inForce.map((l) => l.id)).toEqual(['council']);
  });

  it('an undated line added after the visit day, or a rejected line, does not bill it', () => {
    const lines = [
      funding({ id: 'private', createdAt: new Date('2026-04-05T10:00:00Z') }),
      funding({ id: 'council', status: 'REJECTED', startDate: new Date('2026-01-01T00:00:00Z') }),
    ];
    const onDay = invoiceFundingOn(lines, '2026-03-20', dayOf);
    expect(onDay.inForce).toEqual([]);
    expect(onDay.unclear.map((l) => l.id)).toEqual(['private']);
    expect(invoiceFundingIssue(onDay, (l) => l.funder?.name ?? '')).toContain(
      'Funding on 2026-03-20 is unclear (Self funded',
    );
  });

  it('no line at all names the day', () => {
    const onDay = invoiceFundingOn([], '2026-03-20', dayOf);
    expect(invoiceFundingIssue(onDay, () => '')).toBe('No funding in force on 2026-03-20');
  });
});

describe('RP-18 invoice run calculation bills each visit by its day', () => {
  type Recon = {
    id: string;
    serviceUserId: string;
    visitRef: string;
    approvedBillStart: Date;
    approvedBillEnd: Date;
    plannedStartDateTime: Date;
    billableMinutes: number;
    billableAmount: Prisma.Decimal;
    chargeCardId: string;
    pricingSnapshot: Prisma.JsonValue | null;
  };
  const recon = (id: string, startIso: string, amount: string, snapshot: Prisma.JsonValue | null = null): Recon => ({
    id,
    serviceUserId: 'su-1',
    visitRef: `V-${id}`,
    approvedBillStart: new Date(startIso),
    approvedBillEnd: new Date(new Date(startIso).getTime() + 3600_000),
    plannedStartDateTime: new Date(startIso),
    billableMinutes: 60,
    billableAmount: new Prisma.Decimal(amount),
    chargeCardId: 'card-1',
    pricingSnapshot: snapshot,
  });

  async function calculate(periodStart: string, periodEnd: string, recons: Recon[], fundings: Funding[], shares?: any[]) {
    const written: any[] = [];
    const db: any = {
      invoiceRun: {
        findUnique: jest.fn(async () => ({
          id: 'run-1',
          status: InvoiceRunStatus.CALCULATING,
          periodStart: new Date(`${periodStart}T00:00:00Z`),
          periodEnd: new Date(`${periodEnd}T00:00:00Z`),
        })),
        findMany: jest.fn(async () => []),
        updateMany: jest.fn(async () => ({ count: 1 })),
      },
      visitReconciliation: { findMany: jest.fn(async () => recons) },
      // RP-28: stored charge shares (none unless a case sets them).
      visitChargeShare: { findMany: jest.fn(async () => shares ?? []) },
      serviceUser: { findMany: jest.fn(async () => [{ id: 'su-1', invoiceBillingFrequency: 'WEEKLY' }]) },
      serviceUserFunding: { findMany: jest.fn(async () => fundings) },
      scheduledJobCancellation: { findMany: jest.fn(async () => []) },
      // RP-19: no agreed charges in these cases.
      serviceUserAgreedCharge: { findMany: jest.fn(async () => []) },
      invoiceRunClaim: {
        deleteMany: jest.fn(async () => ({ count: 0 })),
        findMany: jest.fn(async () => []),
        createMany: jest.fn(async () => ({ count: 0 })),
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
    await (s as any).calculateUnderLease('u1', 'run-1', {
      token: 't',
      previousStatus: InvoiceRunStatus.DRAFT,
      renew: async () => undefined,
    });
    return written;
  }

  const summary = (lines: any[]) =>
    lines.map((l) => [l.visitReconciliationId, l.funderId, Number(l.amount), l.exceptionMessage ?? null]);

  it('a funder change mid-period: visits before go to the council, visits after to the private payer', async () => {
    const lines = await calculate(
      '2026-03-30',
      '2026-04-05',
      [recon('r-mar30', '2026-03-30T09:00:00Z', '25.00'), recon('r-apr02', '2026-04-02T09:00:00Z', '30.00')],
      councilThenPrivate(),
    );
    expect(summary(lines)).toEqual([
      ['r-mar30', 'f-council', 25, null],
      ['r-apr02', 'f-private', 30, null],
    ]);
  });

  it('a late charge (March visit approved late, April run) is billed to the council line that has since ended', async () => {
    const lines = await calculate('2026-04-06', '2026-04-12', [recon('r-late', '2026-03-20T10:00:00Z', '40.00')], councilThenPrivate());
    expect(summary(lines)).toEqual([['r-late', 'f-council', 40, null]]);
    expect(lines[0].description).toContain('Late charge (visit on 2026-03-20)');
  });

  it('a visit at 23:30 BST on the day before private funding starts is billed to the council', async () => {
    const lines = await calculate(
      '2026-03-30',
      '2026-04-05',
      [recon('r-2330', '2026-03-31T22:30:00Z', '18.00'), recon('r-0030', '2026-03-31T23:30:00Z', '19.00')],
      councilThenPrivate(),
    );
    expect(summary(lines)).toEqual([
      ['r-2330', 'f-council', 18, null],
      ['r-0030', 'f-private', 19, null],
    ]);
  });

  it('a pricing snapshot share for a funder not in force on the day is not trusted', async () => {
    const snapshot = { funderClientCharges: [{ funderName: 'Self funded', shareAmount: '£25.00' }] };
    const lines = await calculate('2026-03-23', '2026-03-29', [recon('r1', '2026-03-25T09:00:00Z', '25.00', snapshot)], councilThenPrivate());
    expect(summary(lines)).toEqual([['r1', 'f-council', 25, null]]);
    expect(lines[0].description).toContain('(Kent Council)');
  });

  it('a visit on a day with no funding in force is an exception naming the day', async () => {
    const lines = await calculate(
      '2026-03-23',
      '2026-03-29',
      [recon('r1', '2026-03-25T09:00:00Z', '25.00')],
      [funding({ id: 'private', startDate: new Date('2026-03-31T23:00:00Z') })],
    );
    expect(summary(lines)).toEqual([['r1', null, 0, 'No funding in force on 2026-03-25']]);
  });
});

describe('RP-18 bill-to and payment terms follow the funding the invoice billed', () => {
  it('bill-to uses the funding line the run lines were billed to, not the latest line of that funder', async () => {
    const line = (id: string, po: string, start: string) => ({
      id,
      serviceUserId: 'su-1',
      funderId: 'f-council',
      startDate: new Date(start),
      endDate: null,
      status: 'ACTIVE',
      updatedAt: new Date(start),
      billingContactName: null,
      billingContactEmail: null,
      billingAddressLine1: null,
      billingAddressLine2: null,
      billingTown: null,
      billingCounty: null,
      billingPostcode: null,
      purchaseOrderNumber: po,
      fundingReference: null,
    });
    const s = Object.create(InvoiceRunsService.prototype) as InvoiceRunsService;
    (s as any).prisma = {
      funder: {
        findMany: jest.fn(async () => [
          { id: 'f-council', name: 'Kent Council', contactName: null, email: null, addressLine1: null, addressLine2: null, town: null, county: null, postcode: null },
        ]),
      },
      serviceUserFunding: {
        findMany: jest.fn(async () => [line('old', 'PO-MARCH', '2026-01-01T00:00:00Z'), line('new', 'PO-APRIL', '2026-04-01T00:00:00Z')]),
      },
    };
    const out = await (s as any).withBillTo(
      [{ serviceUserId: 'su-1', funders: [{ funderId: 'f-council' }] }],
      new Date('2026-04-01T00:00:00Z'),
      new Date('2026-04-30T00:00:00Z'),
      new Map([['su-1|f-council', new Set(['old'])]]),
    );
    expect(out[0].billTo.purchaseOrderNumber).toBe('PO-MARCH');
  });

  it("payment terms come from the funder the invoice bills most, not today's current funding", async () => {
    const s = Object.create(InvoiceRunsService.prototype) as InvoiceRunsService;
    const db: any = {
      invoiceRunLine: {
        groupBy: jest.fn(async () => [
          { serviceUserId: 'su-1', funderId: 'f-council', _sum: { amount: new Prisma.Decimal('80.00') } },
          { serviceUserId: 'su-1', funderId: 'f-private', _sum: { amount: new Prisma.Decimal('20.00') } },
        ]),
      },
      funder: {
        findMany: jest.fn(async () => [
          { id: 'f-council', paymentTerms: 'Net 30' },
          { id: 'f-private', paymentTerms: 'Due on receipt' },
        ]),
      },
      serviceUser: { findMany: jest.fn(async () => []) },
    };
    const terms = await (s as any).resolvePaymentTermsByServiceUser(db, ['su-1'], 'run-1');
    expect(terms.get('su-1')).toBe('Net 30');
    expect(db.serviceUser.findMany).not.toHaveBeenCalled();
  });
});
