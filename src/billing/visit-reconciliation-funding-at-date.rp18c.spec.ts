import { Prisma, InvoiceRunStatus } from '@prisma/client';
import { ChargeCardsService } from './billing-cards.service';
import { InvoiceRunsService } from './invoice-runs.service';
import { VisitReconciliationsService } from './visit-reconciliations.service';

/**
 * RP-18 (reconciliation step): a visit's charge is priced on the funding in force on its UK local
 * day, a day no funding covers is a funding exception naming the day (seen in Visit reconciliation,
 * not first at invoicing), the funding line it was priced on is stored, and invoicing reuses it.
 */

const TZ = 'Europe/London';
const line = (over: Record<string, unknown>) => ({
  id: 'line',
  status: 'ACTIVE',
  isActive: true,
  funderId: 'f-croydon',
  isPrimary: true,
  splitPriority: 1,
  startDate: new Date('2026-01-01T00:00:00Z'),
  endDate: null,
  createdAt: new Date('2026-01-01T09:00:00Z'),
  packageName: null,
  defaultChargeCardId: 'card-la',
  purchaseOrderNumber: null,
  purchaseOrderExpiresAt: null,
  billingContactName: null,
  funder: { name: 'Croydon Council', defaultChargeCardId: null, contactName: 'Finance', email: 'finance@croydon.example.test' },
  ...over,
});

function snapshotFor(fundings: unknown[], currentFundingId: string | null = null) {
  const s = Object.create(VisitReconciliationsService.prototype) as VisitReconciliationsService;
  const db = { serviceUser: { findFirst: jest.fn(async () => ({ currentFundingId, fundings })) } };
  return (at: string) => (s as any).loadFundingSnapshot(db, 'su-1', new Date(at), TZ);
}

describe('RP-18 reconciliation resolves funding by the visit day', () => {
  it('funding that ended the day before the visit: no snapshot, an exception message naming the day', async () => {
    const out = await snapshotFor([
      line({ id: 'robert', endDate: new Date('2026-12-04T00:00:00Z'), status: 'ENDED', isActive: false }),
    ])('2026-12-05T09:00:00Z');
    expect(out.snapshot).toBeNull();
    expect(out.fundingLineId).toBeNull();
    expect(out.hasFunding).toBe(true);
    expect(out.issue).toBe(
      'No funding in force on 2026-12-05 — the visit cannot be charged until the funding covers that day (Funding tab)',
    );
  });

  it('a funder change: priced on the line in force that day (an ended line counts as active for its days)', async () => {
    const get = snapshotFor(
      [
        line({ id: 'council', endDate: new Date('2026-03-31T00:00:00Z'), status: 'ENDED', isActive: false }),
        line({
          id: 'private',
          funderId: 'f-private',
          startDate: new Date('2026-03-31T23:00:00Z'),
          defaultChargeCardId: 'card-private',
        }),
      ],
      'private',
    );
    const march = await get('2026-03-31T22:30:00Z'); // 23:30 BST on 31 March
    expect(march).toMatchObject({ fundingLineId: 'council', inForceIds: ['council'], issue: null });
    expect(march.snapshot).toMatchObject({ status: 'ACTIVE', defaultChargeCardId: 'card-la' });
    const april = await get('2026-03-31T23:30:00Z'); // 00:30 BST on 1 April
    expect(april).toMatchObject({ fundingLineId: 'private', inForceIds: ['private'] });
  });

  it('no funding at all keeps the existing "No funding set up" exception', async () => {
    const out = await snapshotFor([])('2026-12-05T09:00:00Z');
    expect(out).toMatchObject({ snapshot: null, hasFunding: false, issue: null });
  });

  it('the charge card comes from the funding line of the day, not the current funding', async () => {
    const card = (id: string) => ({ id, status: 'ACTIVE', rules: [] });
    const s = Object.create(ChargeCardsService.prototype) as ChargeCardsService;
    (s as any).prisma = {
      serviceUser: {
        findFirst: jest.fn(async () => ({
          id: 'su-1',
          defaultChargeCard: null,
          currentFunding: { id: 'private', defaultChargeCard: card('card-private'), funder: null },
        })),
      },
      serviceUserFunding: {
        findFirst: jest.fn(async () => ({ id: 'council', defaultChargeCard: card('card-la'), funder: null })),
      },
    };
    expect((await s.resolveForServiceUser('su-1')).data.chargeCard?.id).toBe('card-private');
    const dated = await s.resolveForServiceUser('su-1', { fundingId: 'council' });
    expect(dated.data.source).toBe('EXPLICIT_FUNDING');
    expect(dated.data.chargeCard?.id).toBe('card-la');
  });
});

describe('RP-18 invoicing reuses the funding line the visit was priced on', () => {
  it('a visit priced on a line that no longer covers its day is an exception, not re-split silently', async () => {
    const written: any[] = [];
    const funding = (id: string, funderId: string, name: string, start: string, isPrimary: boolean) => ({
      id,
      serviceUserId: 'su-1',
      funderId,
      funder: { id: funderId, name },
      packageName: null,
      startDate: new Date(start),
      endDate: null,
      isActive: true,
      status: 'ACTIVE',
      splitPercent: null,
      splitPriority: isPrimary ? 1 : 2,
      isPrimary,
      createdAt: new Date('2026-01-01T00:00:00Z'),
    });
    const fundings = [
      funding('council', 'f-council', 'Kent Council', '2026-01-01T00:00:00Z', true),
      funding('private', 'f-private', 'Self funded', '2026-04-01T00:00:00Z', false),
    ];
    const recon = (id: string, pricedOn: string) => ({
      id,
      serviceUserId: 'su-1',
      visitRef: `V-${id}`,
      approvedBillStart: new Date('2026-03-25T09:00:00Z'),
      approvedBillEnd: new Date('2026-03-25T10:00:00Z'),
      plannedStartDateTime: new Date('2026-03-25T09:00:00Z'),
      billableMinutes: 60,
      billableAmount: new Prisma.Decimal('25.00'),
      chargeCardId: 'card-1',
      pricingSnapshot: null,
      serviceUserFundingId: pricedOn,
    });
    const db: any = {
      invoiceRun: {
        findUnique: jest.fn(async () => ({
          id: 'run-1',
          status: InvoiceRunStatus.CALCULATING,
          periodStart: new Date('2026-03-23T00:00:00Z'),
          periodEnd: new Date('2026-03-29T00:00:00Z'),
        })),
        findMany: jest.fn(async () => []),
        updateMany: jest.fn(async () => ({ count: 1 })),
      },
      visitReconciliation: { findMany: jest.fn(async () => [recon('ok', 'council'), recon('moved', 'private')]) },
      // RP-28: priced before shares were kept (a sole payer in force is billed the whole charge).
      visitChargeShare: { findMany: jest.fn(async () => []) },
      serviceUser: { findMany: jest.fn(async () => [{ id: 'su-1', invoiceBillingFrequency: 'WEEKLY' }]) },
      serviceUserFunding: { findMany: jest.fn(async () => fundings) },
      scheduledJobCancellation: { findMany: jest.fn(async () => []) },
      // RP-19: no agreed charges in these cases.
      serviceUserAgreedCharge: { findMany: jest.fn(async () => []) },
      invoiceRunClaim: {
        deleteMany: jest.fn(async () => ({})),
        findMany: jest.fn(async () => []),
        createMany: jest.fn(async () => ({})),
      },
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
    await (s as any).calculateUnderLease('u1', 'run-1', {
      token: 't',
      previousStatus: InvoiceRunStatus.DRAFT,
      renew: async () => undefined,
    });
    expect(written.map((l) => [l.visitReconciliationId, l.funderId, Number(l.amount)])).toEqual([
      ['ok', 'f-council', 25],
      ['moved', null, 0],
    ]);
    expect(written[1].exceptionMessage).toBe(
      'Priced on Self funded, which no longer covers 2026-03-25. Re-evaluate the visit in Visit reconciliation so it is priced on the funding in force that day',
    );
  });
});
