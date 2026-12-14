import { InvoiceRunStatus, Prisma } from '@prisma/client';
import { InvoiceRunsService } from './invoice-runs.service';

/**
 * RP-26 (follow-up): an invoice's email recipient is its bill-to, from the one resolver the run
 * page and the PDF use. A funding line without its own billing details sends to the funder's billing
 * email; a line with its own contact sends to that contact.
 */

const fundingLine = (own: { name?: string; email?: string } = {}) => ({
  id: 'line-1',
  serviceUserId: 'su-1',
  funderId: 'f-croydon',
  startDate: new Date('2026-01-01T00:00:00Z'),
  endDate: null,
  status: 'ACTIVE',
  updatedAt: new Date('2026-01-01T00:00:00Z'),
  billingContactName: own.name ?? null,
  billingContactEmail: own.email ?? null,
  billingAddressLine1: null,
  billingAddressLine2: null,
  billingTown: null,
  billingCounty: null,
  billingPostcode: null,
  purchaseOrderNumber: null,
  fundingReference: null,
});

function service(fundings: unknown[], lines: unknown[] = [
  { amount: new Prisma.Decimal('108.00'), funderId: 'f-croydon', serviceUserFundingId: 'line-1' },
]) {
  const s = Object.create(InvoiceRunsService.prototype) as InvoiceRunsService;
  (s as any).prisma = {
    invoiceRun: {
      findUnique: jest.fn(async () => ({
        id: 'run-1',
        periodLabel: 'Week ending 06 Dec 2026',
        periodStart: new Date('2026-11-30T00:00:00Z'),
        periodEnd: new Date('2026-12-06T00:00:00Z'),
        status: InvoiceRunStatus.LOCKED,
        currency: 'GBP',
      })),
    },
    serviceUser: {
      findFirst: jest.fn(async () => ({
        id: 'su-1',
        firstName: 'Michael',
        lastName: 'Patel',
        preferredName: null,
        serviceUserNumber: 'SU-1',
        email: 'michael@example.test',
      })),
    },
    invoiceRunLine: { findMany: jest.fn(async () => lines) },
    serviceUserFunding: { findMany: jest.fn(async () => fundings) },
    funder: {
      findMany: jest.fn(async () => [
        {
          id: 'f-croydon',
          name: 'Croydon Council',
          contactName: 'Finance',
          email: 'finance@croydon.example.test',
          addressLine1: '1 Town Hall',
          addressLine2: null,
          town: 'Croydon',
          county: null,
          postcode: 'CR0 1NX',
        },
      ]),
    },
  };
  return s;
}

describe('RP-26 recipient = bill-to', () => {
  it("a funding line with no billing details of its own sends to the funder's billing email", async () => {
    const out = await service([fundingLine()]).getServiceUserEmailPreview('run-1', 'su-1');
    expect(out.data.funders).toEqual([
      expect.objectContaining({
        funderName: 'Croydon Council',
        defaultToEmail: 'finance@croydon.example.test',
        subtotal: '£108.00',
      }),
    ]);
    expect(out.data.defaultToEmail).toBe('finance@croydon.example.test');
  });

  it("a funding line with its own billing contact sends to that contact", async () => {
    const out = await service([
      fundingLine({ name: 'Appointee', email: 'Appointee@Example.test' }),
    ]).getServiceUserEmailPreview('run-1', 'su-1');
    expect(out.data.funders[0].defaultToEmail).toBe('appointee@example.test');
  });

  it('direct / family lines use the funding line\'s own contact, or have no recipient', async () => {
    const direct = { ...fundingLine({ email: 'family@example.test' }), funderId: null, id: 'line-d' };
    const out = await service([direct], [
      { amount: new Prisma.Decimal('20.00'), funderId: null, serviceUserFundingId: 'line-d' },
    ]).getServiceUserEmailPreview('run-1', 'su-1');
    expect(out.data.funders[0]).toMatchObject({ funderName: 'Direct / family', defaultToEmail: 'family@example.test' });

    const none = await service([{ ...fundingLine(), funderId: null, id: 'line-d' }], [
      { amount: new Prisma.Decimal('20.00'), funderId: null, serviceUserFundingId: 'line-d' },
    ]).getServiceUserEmailPreview('run-1', 'su-1');
    expect(none.data.funders[0].defaultToEmail).toBeNull();
  });

  it('the run page bill-to and the email recipient agree', async () => {
    const s = service([fundingLine()]);
    const [summary] = await (s as any).withBillTo(
      [{ serviceUserId: 'su-1', funders: [{ funderId: 'f-croydon' }] }],
      new Date('2026-11-30T00:00:00Z'),
      new Date('2026-12-06T00:00:00Z'),
    );
    const preview = await s.getServiceUserEmailPreview('run-1', 'su-1');
    expect(summary.billTo.email).toBe(preview.data.funders[0].defaultToEmail);
  });
});
