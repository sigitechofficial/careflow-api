import { InvoiceRunStatus, Prisma } from '@prisma/client';
import { InvoiceRunsService } from './invoice-runs.service';

/**
 * RP-29 (remainder): a monthly invoice run silently left out people invoiced weekly (and the reverse).
 * Each calculation now records who was left out — people with approved visits in the run's period whose
 * invoice frequency is another cadence — with names and a count, returned on the run for its notice.
 */
const TZ = 'Europe/London';
const recon = (id: string, serviceUserId: string, startIso: string) => ({
  id,
  serviceUserId,
  visitRef: `V-${id}`,
  approvedBillStart: new Date(startIso),
  approvedBillEnd: new Date(new Date(startIso).getTime() + 3600_000),
  plannedStartDateTime: new Date(startIso),
  billableMinutes: 60,
  billableAmount: new Prisma.Decimal('20.00'),
  chargeCardId: 'card-1',
  serviceUserFundingId: null,
  pricingSnapshot: null,
});

async function calculate(periodStart: string, periodEnd: string, recons: any[], cadence: Record<string, string>) {
  const people: Record<string, any> = {
    'su-weekly': { id: 'su-weekly', firstName: 'Margaret', lastName: 'Hughes', preferredName: null, serviceUserNumber: 'SU-0007' },
    'su-weekly-2': { id: 'su-weekly-2', firstName: 'Robert', lastName: 'Chen', preferredName: 'Bob', serviceUserNumber: null },
    'su-monthly': { id: 'su-monthly', firstName: 'Ann', lastName: 'Smith', preferredName: null, serviceUserNumber: null },
  };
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
    visitChargeShare: { findMany: jest.fn(async () => []) },
    serviceUser: {
      findMany: jest.fn(async ({ where, select }: any) =>
        where.id.in.map((id: string) =>
          select.invoiceBillingFrequency ? { id, invoiceBillingFrequency: cadence[id] ?? 'WEEKLY' } : people[id],
        ),
      ),
    },
    serviceUserFunding: { findMany: jest.fn(async () => []) },
    serviceUserAgreedCharge: { findMany: jest.fn(async () => []) },
    scheduledJobCancellation: { findMany: jest.fn(async () => []) },
    invoiceRunClaim: { deleteMany: jest.fn(async () => ({})), findMany: jest.fn(async () => []), createMany: jest.fn(async () => ({})) },
    invoiceRunLine: { deleteMany: jest.fn(async () => ({})), createMany: jest.fn(async () => ({})) },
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
  return db.invoiceRun.updateMany.mock.calls[0][0].data.cadenceExclusions;
}

describe('RP-29 run-level notice of people left out for their invoice cadence', () => {
  it('a monthly run records the weekly-invoiced people with approved visits in its period: names, frequency, visits, count', async () => {
    const notice = await calculate(
      '2027-04-01',
      '2027-04-30',
      [
        recon('a', 'su-weekly', '2027-04-06T09:00:00Z'),
        recon('b', 'su-weekly', '2027-04-13T09:00:00Z'),
        recon('c', 'su-weekly-2', '2027-04-20T09:00:00Z'),
        recon('d', 'su-monthly', '2027-04-21T09:00:00Z'),
      ],
      { 'su-weekly': 'WEEKLY', 'su-weekly-2': 'WEEKLY', 'su-monthly': 'MONTHLY' },
    );
    expect(notice).toEqual({
      runCadence: 'MONTHLY',
      count: 2,
      serviceUsers: [
        { serviceUserId: 'su-weekly-2', name: 'Bob', serviceUserNumber: null, invoiceBillingFrequency: 'WEEKLY', approvedVisits: 1 },
        { serviceUserId: 'su-weekly', name: 'Margaret Hughes', serviceUserNumber: 'SU-0007', invoiceBillingFrequency: 'WEEKLY', approvedVisits: 2 },
      ],
    });
  });

  it('nobody left out: the notice says so (count 0)', async () => {
    const notice = await calculate('2027-04-05', '2027-04-11', [recon('a', 'su-weekly', '2027-04-06T09:00:00Z')], {
      'su-weekly': 'WEEKLY',
    });
    expect(notice).toEqual({ runCadence: 'WEEKLY', count: 0, serviceUsers: [] });
  });

  it('a late visit from before the period does not count (only visits in the run period are reported)', async () => {
    const notice = await calculate('2027-04-01', '2027-04-30', [recon('late', 'su-weekly', '2027-03-20T09:00:00Z')], {
      'su-weekly': 'WEEKLY',
    });
    expect(notice.count).toBe(0);
  });

  it('a custom-span run has no cadence filter, so no notice (cleared)', async () => {
    const notice = await calculate('2027-04-01', '2027-04-12', [recon('a', 'su-weekly', '2027-04-06T09:00:00Z')], {
      'su-weekly': 'MONTHLY',
    });
    expect(notice).toBe(Prisma.DbNull);
  });
});
