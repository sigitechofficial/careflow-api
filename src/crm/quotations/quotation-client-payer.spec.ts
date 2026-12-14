import { BadRequestException, ConflictException } from '@nestjs/common';
import { QuotationsService } from './quotations.service';

/** Recording who pays the client share, and why the client pays on a council-funded enquiry (RP-19 follow-up). */
describe('QuotationsService — client payer and client-pays reason', () => {
  const version: any = {
    id: 'v1',
    quotationId: 'q1',
    versionNumber: 1,
    status: 'ACCEPTED',
    locationId: null,
    quotation: { quotationNumber: 'EQ-2027-0001' },
    fundings: [],
    fundingCategory: 'PRIVATE',
    weeklyTotal: 300,
    clientWeeklyLiability: 300,
    pricingSnapshot: null,
    clientPayerName: null,
    clientPayerRelationship: null,
    clientPayerEmail: null,
    clientPayerPhone: null,
    clientPayerAddressLine1: null,
    clientPayerAddressLine2: null,
    clientPayerTown: null,
    clientPayerPostcode: null,
    clientPaysReason: null,
  };
  const tx: any = {
    enquiryQuotationVersion: { findFirst: jest.fn(), update: jest.fn() },
    quoteBillingCarryOver: { findUnique: jest.fn() },
    serviceUserFundingType: { findUnique: jest.fn() },
    enquiryEvent: { create: jest.fn() },
  };
  const prisma: any = { $transaction: jest.fn((cb: any) => cb(tx)) };
  const audit = { logAudit: jest.fn() };
  const crm = { getInScope: jest.fn() };
  const service = new QuotationsService(prisma, audit as never, { assertLocationAccess: jest.fn(), fromRequestUser: jest.fn() } as never, crm as never, {} as never, {} as never, {} as never, {} as never, {} as never);
  const actor: any = { id: 'u1' };
  const dto = { name: ' David Hughes ', relationship: 'Son', email: 'd@example.test', addressLine1: '5 Oak Road', postcode: 'tn23 1ab' };

  beforeEach(() => {
    jest.clearAllMocks();
    tx.enquiryQuotationVersion.findFirst.mockResolvedValue({ ...version });
    tx.quoteBillingCarryOver.findUnique.mockResolvedValue(null);
    crm.getInScope.mockResolvedValue({ id: 'e1', kind: 'REFERRAL', fundingTypeId: 'route-la' });
    jest.spyOn(service, 'getVersion').mockResolvedValue({ data: {} } as never);
  });

  it('records the paying person on an accepted version, with a timeline event and audit', async () => {
    await service.setClientPayer(actor, 'e1', 'q1', 'v1', dto);
    expect(tx.enquiryQuotationVersion.update).toHaveBeenCalledWith({
      where: { id: 'v1' },
      data: expect.objectContaining({ clientPayerName: 'David Hughes', clientPayerRelationship: 'Son', clientPayerPostcode: 'TN23 1AB', clientPayerPhone: null }),
    });
    expect(tx.enquiryEvent.create.mock.calls[0][0].data.action).toBe('Payer recorded');
    expect(audit.logAudit).toHaveBeenCalled();
  });

  it('needs an email or a phone, refuses a closed version, and refuses once billing was set up from it', async () => {
    await expect(service.setClientPayer(actor, 'e1', 'q1', 'v1', { ...dto, email: '' })).rejects.toThrow(BadRequestException);
    tx.enquiryQuotationVersion.findFirst.mockResolvedValueOnce({ ...version, status: 'SUPERSEDED' });
    await expect(service.setClientPayer(actor, 'e1', 'q1', 'v1', dto)).rejects.toThrow(ConflictException);
    tx.quoteBillingCarryOver.findUnique.mockResolvedValueOnce({ id: 'c1' });
    await expect(service.setClientPayer(actor, 'e1', 'q1', 'v1', dto)).rejects.toThrow(/Funding tab/);
  });

  it('records why the client pays only when the enquiry is third-party funded', async () => {
    tx.serviceUserFundingType.findUnique.mockResolvedValue({ name: 'Local authority — spot purchase', billingFundingType: { code: 'LOCAL_AUTHORITY' } });
    await service.recordClientPaysReason(actor, 'e1', 'q1', 'v1', { reason: '  Over the capital threshold until reassessed  ' });
    expect(tx.enquiryQuotationVersion.update).toHaveBeenCalledWith({
      where: { id: 'v1' },
      data: expect.objectContaining({ clientPaysReason: 'Over the capital threshold until reassessed', clientPaysReasonById: 'u1' }),
    });
    expect(tx.enquiryEvent.create.mock.calls[0][0].data.action).toBe('Client pays recorded');

    tx.serviceUserFundingType.findUnique.mockResolvedValue({ name: 'Self-funded', billingFundingType: { code: 'SELF_FUNDED' } });
    await expect(service.recordClientPaysReason(actor, 'e1', 'q1', 'v1', { reason: 'not needed here at all' })).rejects.toThrow(BadRequestException);
  });
});
