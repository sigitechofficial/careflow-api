import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { CrmService, payerTypeForFundingType } from './crm.service';
import { PrismaService } from '../prisma/prisma.service';
import { AuditLogsService } from '../audit-logs/audit-logs.service';
import { OrgScopeService } from '../common/org-scope/org-scope.service';
import { InitialAssessmentsService } from '../initial-assessments/initial-assessments.service';
import { QuoteBillingCarryOverService } from '../billing/quote-billing-carry-over.service';
import { CareStartReadinessService } from '../care-start-readiness/care-start-readiness.service';

function row(overrides: Record<string, unknown> = {}) {
  const now = new Date();
  return {
    id: 'e1',
    referenceNumber: 'ENQ-2026-0001',
    stage: 'CONTACTED',
    firstName: 'Jo',
    lastName: 'Bloggs',
    dateOfBirth: null,
    contactName: null,
    contactRelationship: null,
    contactPhone: null,
    contactEmail: null,
    source: 'GP',
    sourceDetail: null,
    enquiryType: null,
    urgency: 'ROUTINE',
    needs: null,
    carePlanFormIds: [],
    ownerId: null,
    locationId: null,
    assessorId: null,
    lostReasonCode: null,
    lostReason: null,
    convertedServiceUserId: null,
    recordedById: 'u1',
    stageChangedAt: now,
    createdAt: now,
    updatedAt: now,
    deletedAt: null,
    events: [],
    ...overrides,
  };
}

/** An accepted quote version on the enquiry (the agreement conversion needs). */
const ACCEPTED = { id: 'v2', status: 'ACCEPTED', versionNumber: 2, proposedStartDate: null, quotation: { quotationNumber: 'EQ-2026-0001' } };

/** Super Admin style: no branch restriction. */
const admin: any = { id: 'u1', roles: ['Super Admin'], roleKeys: ['SUPER_ADMIN'], permissions: [], assignedLocationIds: null };
/** Branch-restricted user. */
const branchUser: any = { id: 'u2', roles: ['Manager'], roleKeys: ['MANAGER'], permissions: [], assignedLocationIds: ['loc-a'] };

describe('CrmService', () => {
  let service: CrmService;
  const audit = { logAudit: jest.fn() };
  const initialAssessments = { createSubmission: jest.fn() };
  const quoteBilling = { applyInTx: jest.fn().mockResolvedValue({ status: 'NO_ACCEPTED_QUOTE' }) };
  const careStart = {
    lockServiceUser: jest.fn(),
    assertCanStartCare: jest.fn(),
    evaluate: jest.fn(),
  };

  const prisma: any = {
    // RC17: services read the organisation time zone (none saved → platform default).
    organisationGeneralSettings: { findFirst: jest.fn().mockResolvedValue(null) },
    enquiry: { findFirst: jest.fn(), update: jest.fn(), findMany: jest.fn(), updateMany: jest.fn(), findUniqueOrThrow: jest.fn(), findUnique: jest.fn() },
    roleTask: { count: jest.fn(), create: jest.fn(), updateMany: jest.fn() },
    conversionSideEffect: { upsert: jest.fn().mockResolvedValue({ id: 'se1' }) },
    role: { findMany: jest.fn() },
    user: { findMany: jest.fn() },
    serviceUserFundingType: { findMany: jest.fn() },
    location: { findMany: jest.fn() },
    carePathwayForm: { findMany: jest.fn() },
    referralEmail: { findMany: jest.fn().mockResolvedValue([]) },
    serviceUser: { findFirst: jest.fn(), findMany: jest.fn(), create: jest.fn(), update: jest.fn(), findUniqueOrThrow: jest.fn() },
    serviceUserAddress: { create: jest.fn(), upsert: jest.fn(), findUnique: jest.fn(), update: jest.fn() },
    serviceUserStatus: { findFirst: jest.fn() },
    serviceUserAssignment: { create: jest.fn(), updateMany: jest.fn(), findFirst: jest.fn() },
    initialAssessmentSubmission: { findMany: jest.fn() },
    enquiryNumberSequence: { upsert: jest.fn() },
    enquiryEvent: { create: jest.fn() },
    enquiryConversionRequest: { findUnique: jest.fn(), create: jest.fn() },
    serviceUserContact: { findMany: jest.fn(), create: jest.fn() },
    relationshipType: { findFirst: jest.fn() },
    enquiryQuotationVersion: { findFirst: jest.fn() },
    $queryRaw: jest.fn().mockResolvedValue([]),
    $transaction: jest.fn(),
  };

  beforeEach(async () => {
    jest.clearAllMocks();
    prisma.user.findMany.mockResolvedValue([]);
    prisma.serviceUserFundingType.findMany.mockResolvedValue([]);
    prisma.location.findMany.mockResolvedValue([]);
    prisma.carePathwayForm.findMany.mockResolvedValue([]);
    prisma.enquiry.findMany.mockResolvedValue([]);
    prisma.serviceUser.findMany.mockResolvedValue([]);
    prisma.initialAssessmentSubmission.findMany.mockResolvedValue([]);
    prisma.$transaction.mockImplementation((cb: (tx: unknown) => unknown) => cb(prisma));
    prisma.enquiry.updateMany.mockResolvedValue({ count: 1 });
    prisma.enquiry.findUnique.mockResolvedValue({ acceptedQuotationVersionId: 'v2' });
    prisma.enquiry.findUniqueOrThrow.mockImplementation(async () => row());
    prisma.roleTask.count.mockResolvedValue(0);
    prisma.roleTask.updateMany.mockResolvedValue({ count: 0 });
    careStart.lockServiceUser.mockResolvedValue({ id: 'su-old', statusCode: 'PRE_ADMISSION' });
    prisma.serviceUserContact.findMany.mockResolvedValue([]);
    prisma.relationshipType.findFirst.mockResolvedValue(null);
    prisma.enquiryQuotationVersion.findFirst.mockResolvedValue(ACCEPTED);
    careStart.evaluate.mockResolvedValue({ ready: false, blocking: ['ASSESSMENT'] });
    careStart.assertCanStartCare.mockResolvedValue({ ready: true, blocking: [] });
    prisma.serviceUser.findUniqueOrThrow.mockResolvedValue({ statusId: 'status-pre' });
    const moduleRef = await Test.createTestingModule({
      providers: [
        CrmService,
        OrgScopeService,
        { provide: PrismaService, useValue: prisma },
        { provide: AuditLogsService, useValue: audit },
        { provide: InitialAssessmentsService, useValue: initialAssessments },
        { provide: QuoteBillingCarryOverService, useValue: quoteBilling },
        { provide: CareStartReadinessService, useValue: careStart },
      ],
    }).compile();
    service = moduleRef.get(CrmService);
  });

  /* ─── stage moves ─── */

  it('rejects a LOST move without a reason code', async () => {
    prisma.enquiry.findFirst.mockResolvedValue(row());
    await expect(service.move(admin, 'e1', { stage: 'LOST' } as any)).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.enquiry.update).not.toHaveBeenCalled();
  });

  it('requires details when the lost reason is OTHER', async () => {
    prisma.enquiry.findFirst.mockResolvedValue(row());
    await expect(
      service.move(admin, 'e1', { stage: 'LOST', lostReasonCode: 'OTHER' } as any),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('stores the lost reason code and labels the timeline note (through the stage service, compare-and-set)', async () => {
    prisma.enquiry.findFirst.mockResolvedValue(row());
    await service.move(admin, 'e1', { stage: 'LOST', lostReasonCode: 'PRICE' } as any);
    const call = prisma.enquiry.updateMany.mock.calls[0][0];
    expect(call.where).toEqual(expect.objectContaining({ id: 'e1', stage: 'CONTACTED' }));
    expect(call.data).toEqual(expect.objectContaining({ stage: 'LOST', lostReasonCode: 'PRICE' }));
    expect(prisma.enquiryEvent.create).toHaveBeenCalledWith({ data: expect.objectContaining({ action: 'Moved to LOST', note: 'Price / cost' }) });
    expect(audit.logAudit).toHaveBeenCalledWith(expect.objectContaining({ action: 'enquiry_stage_changed', metadata: expect.objectContaining({ cause: 'MANUAL' }) }));
  });

  it('RP-05: moves between open stages by hand, but never to Won (that is conversion)', async () => {
    prisma.enquiry.findFirst.mockResolvedValue(row({ stage: 'OFFER' }));
    await service.move(admin, 'e1', { stage: 'CONTACTED' } as any);
    expect(prisma.enquiry.updateMany.mock.calls[0][0].data.stage).toBe('CONTACTED');
    prisma.enquiry.updateMany.mockClear();
    const err = await service.move(admin, 'e1', { stage: 'WON' } as any).catch((e) => e);
    expect(err).toBeInstanceOf(BadRequestException);
    expect(err.getResponse()).toEqual(expect.objectContaining({ code: 'ENQUIRY_WON_NEEDS_CONVERSION' }));
    expect(prisma.enquiry.updateMany).not.toHaveBeenCalled();
  });

  it('RP-05: a won enquiry never moves (409 with guidance); a lost one moves only when reopened by a manager', async () => {
    prisma.enquiry.findFirst.mockResolvedValue(row({ stage: 'WON', convertedServiceUserId: 'su1' }));
    const won = await service.move(admin, 'e1', { stage: 'LOST', lostReasonCode: 'PRICE' } as any).catch((e) => e);
    expect(won.getStatus()).toBe(409);
    expect(won.getResponse().code).toBe('ENQUIRY_WON_TERMINAL');
    prisma.enquiry.findFirst.mockResolvedValue(row({ stage: 'LOST' }));
    const lost = await service.move(admin, 'e1', { stage: 'CONTACTED' } as any).catch((e) => e);
    expect(lost.getResponse().code).toBe('ENQUIRY_LOST_REOPEN');
    const noPerm = await service.reopen(admin, 'e1', { reason: 'Family called back, wants care' }).catch((e) => e);
    expect(noPerm.getStatus()).toBe(403);
    const manager = { ...admin, permissions: [...(admin.permissions ?? []), 'crm.enquiries.reopen'] };
    const short = await service.reopen(manager, 'e1', { reason: 'short' }).catch((e) => e);
    expect(short).toBeInstanceOf(BadRequestException);
    expect(prisma.enquiry.updateMany).not.toHaveBeenCalled();
    await service.reopen(manager, 'e1', { stage: 'ASSESSMENT' as any, reason: 'Family called back, wants care' });
    expect(prisma.enquiry.updateMany.mock.calls[0][0].data).toEqual(expect.objectContaining({ stage: 'ASSESSMENT', lostReasonCode: null, lostReason: null }));
    expect(audit.logAudit).toHaveBeenCalledWith(expect.objectContaining({ action: 'enquiry_reopened', metadata: expect.objectContaining({ reason: 'Family called back, wants care' }) }));
  });

  it('RP-05: Request conversion raises one task per role that can convert, once, and conversion closes them', async () => {
    prisma.enquiry.findFirst.mockResolvedValue(row({ stage: 'OFFER', locationId: 'loc-a' }));
    prisma.role.findMany.mockResolvedValue([{ id: 'r-rm' }, { id: 'r-m' }]);
    const res = await service.requestConversion(admin, 'e1', { note: 'Quote accepted today' });
    expect(res.data).toEqual({ requested: true, openTasks: 2 });
    expect(prisma.roleTask.create).toHaveBeenCalledTimes(2);
    expect(prisma.roleTask.create.mock.calls[0][0].data).toEqual(expect.objectContaining({ sourceType: 'ENQUIRY_CONVERSION_REQUEST', sourceId: 'e1', roleId: 'r-rm', locationId: 'loc-a', link: '/crm/e1' }));
    prisma.roleTask.count.mockResolvedValue(2);
    prisma.roleTask.create.mockClear();
    const again = await service.requestConversion(admin, 'e1', {});
    expect(again.data.requested).toBe(false);
    expect(prisma.roleTask.create).not.toHaveBeenCalled();
  });

  describe('RP-09 assessment visit outcome', () => {
    it('is recorded only after the visit time, on the booking, timeline and audit log', async () => {
      prisma.enquiry.findFirst.mockResolvedValue(row({ stage: 'ASSESSMENT', assessmentAt: new Date(Date.now() + 3_600_000) }));
      await expect(service.recordAssessmentOutcome(admin, 'e1', { outcome: 'ATTENDED' })).rejects.toThrow(/has not happened yet/);
      prisma.enquiry.findFirst.mockResolvedValue(row({ stage: 'ASSESSMENT', assessmentAt: new Date(Date.now() - 3_600_000) }));
      await service.recordAssessmentOutcome(admin, 'e1', { outcome: 'NO_SHOW', note: 'Nobody home' });
      const data = prisma.enquiry.update.mock.calls[0][0].data;
      expect(data).toEqual(expect.objectContaining({ assessmentOutcome: 'NO_SHOW', assessmentOutcomeById: 'u1', assessmentOutcomeNote: 'Nobody home' }));
      expect(data.events.create.action).toBe('Assessment visit did not happen');
      expect(data.events.create.note).toMatch(/Book the visit again/);
      expect(audit.logAudit).toHaveBeenCalledWith(expect.objectContaining({ action: 'enquiry_assessment_outcome_recorded' }));
    });

    it('needs a booking, and a decided enquiry is left alone', async () => {
      prisma.enquiry.findFirst.mockResolvedValue(row({ assessmentAt: null }));
      await expect(service.recordAssessmentOutcome(admin, 'e1', { outcome: 'ATTENDED' })).rejects.toThrow(/No assessment visit is booked/);
      prisma.enquiry.findFirst.mockResolvedValue(row({ stage: 'WON', assessmentAt: new Date(Date.now() - 1000) }));
      await expect(service.recordAssessmentOutcome(admin, 'e1', { outcome: 'ATTENDED' })).rejects.toThrow(/decided/);
    });

    it('rebooking the visit clears the previous outcome', async () => {
      prisma.enquiry.findFirst.mockResolvedValue(row({ assessmentAt: new Date('2026-12-01T10:00:00Z'), assessmentOutcome: 'NO_SHOW' }));
      prisma.enquiry.update.mockResolvedValue(row({ assessmentAt: new Date('2026-12-09T10:00:00Z') }));
      await service.update(admin, 'e1', { assessmentAt: '2026-12-09T10:00:00.000Z' } as any);
      expect(prisma.enquiry.update.mock.calls[0][0].data).toEqual(expect.objectContaining({ assessmentOutcome: null, assessmentOutcomeAt: null }));
    });
  });

  /* ─── update events ─── */

  it('stores care requirements and funding on update', async () => {
    prisma.enquiry.findFirst.mockResolvedValue(row());
    prisma.enquiry.update.mockResolvedValue(row({ hoursPerWeek: 14 }));
    await service.update(admin, 'e1', { hoursPerWeek: 14, fundingTypeId: 'ft-1' } as any);
    const call = prisma.enquiry.update.mock.calls[0][0];
    expect(call.data).toEqual(expect.objectContaining({ hoursPerWeek: 14, fundingTypeId: 'ft-1' }));
    expect(call.data.events.create).toEqual([expect.objectContaining({ action: 'Details updated' })]);
  });

  it('copies changed person details to the linked Pre-admission service user', async () => {
    prisma.enquiry.findFirst.mockResolvedValue(row({ convertedServiceUserId: 'su-1', postcode: 'AB1 2CD' }));
    prisma.enquiry.update.mockResolvedValue(
      row({ convertedServiceUserId: 'su-1', firstName: 'Tufal', lastName: 'Marwat', postcode: 'AB1 2CD' }),
    );
    prisma.serviceUser.findFirst.mockResolvedValue({ id: 'su-1' });
    await service.update(admin, 'e1', { firstName: 'Tufal', lastName: 'Marwat', postcode: 'AB1 2CD' } as any);
    expect(prisma.serviceUser.findFirst.mock.calls[0][0].where).toEqual(
      expect.objectContaining({ id: 'su-1', status: { code: 'PRE_ADMISSION' } }),
    );
    // The unchanged postcode is not copied.
    expect(prisma.serviceUser.update.mock.calls[0][0].data).toEqual(
      expect.objectContaining({ firstName: 'Tufal', lastName: 'Marwat' }),
    );
    expect(prisma.serviceUserAddress.upsert).not.toHaveBeenCalled();
  });

  it('leaves a service user that is no longer Pre-admission alone', async () => {
    prisma.enquiry.findFirst.mockResolvedValue(row({ convertedServiceUserId: 'su-1' }));
    prisma.enquiry.update.mockResolvedValue(row({ convertedServiceUserId: 'su-1', firstName: 'Tufal' }));
    prisma.serviceUser.findFirst.mockResolvedValue(null);
    await service.update(admin, 'e1', { firstName: 'Tufal' } as any);
    expect(prisma.serviceUser.update).not.toHaveBeenCalled();
  });

  it('stores the chosen care plans and returns their names', async () => {
    prisma.enquiry.findFirst.mockResolvedValue(row());
    prisma.enquiry.update.mockResolvedValue(row({ carePlanFormIds: ['cp-1', 'cp-gone'] }));
    prisma.carePathwayForm.findMany.mockResolvedValue([{ id: 'cp-1', name: 'Mobility' }]);
    const res = await service.update(admin, 'e1', { carePlanFormIds: ['cp-1', 'cp-gone'] } as any);
    const call = prisma.enquiry.update.mock.calls[0][0];
    expect(call.data.carePlanFormIds).toEqual(['cp-1', 'cp-gone']);
    expect(call.data.events.create).toEqual([expect.objectContaining({ action: 'Details updated' })]);
    // A care plan that no longer exists is left out of the named list.
    expect(res.data.carePlans).toEqual([{ id: 'cp-1', name: 'Mobility' }]);
  });

  it('treats the same care plans in another order as no change', async () => {
    prisma.enquiry.findFirst.mockResolvedValue(row({ carePlanFormIds: ['cp-1', 'cp-2'] }));
    prisma.enquiry.update.mockResolvedValue(row({ carePlanFormIds: ['cp-2', 'cp-1'] }));
    await service.update(admin, 'e1', { carePlanFormIds: ['cp-2', 'cp-1'] } as any);
    const call = prisma.enquiry.update.mock.calls[0]?.[0];
    expect(call?.data?.events?.create ?? []).toEqual([]);
  });

  it('writes an "Assigned to" event when the owner changes', async () => {
    prisma.enquiry.findFirst.mockResolvedValue(row({ ownerId: null }));
    prisma.user.findMany.mockResolvedValue([{ id: 'owner-1', firstName: 'Ayesha', lastName: 'Khan' }]);
    prisma.enquiry.update.mockResolvedValue(row({ ownerId: 'owner-1' }));
    await service.update(admin, 'e1', { ownerId: 'owner-1' } as any);
    const events = prisma.enquiry.update.mock.calls[0][0].data.events.create;
    expect(events).toEqual([expect.objectContaining({ action: 'Assigned to Ayesha Khan' })]);
  });

  it('writes "Assessment booked" and "Quote recorded" events', async () => {
    prisma.enquiry.findFirst.mockResolvedValue(row());
    prisma.enquiry.update.mockResolvedValue(row());
    await service.update(admin, 'e1', {
      assessmentAt: '2026-11-02T10:00:00.000Z',
      assessmentLocation: 'Home',
      quoteWeeklyAmount: 420,
    } as any);
    const events = prisma.enquiry.update.mock.calls[0][0].data.events.create;
    expect(events).toEqual([
      expect.objectContaining({ action: 'Assessment booked' }),
      expect.objectContaining({ action: 'Quote recorded', note: '£420.00/week' }),
    ]);
  });

  it('writes no event when nothing changed', async () => {
    prisma.enquiry.findFirst.mockResolvedValue(row({ firstName: 'Jo' }));
    prisma.enquiry.update.mockResolvedValue(row());
    await service.update(admin, 'e1', { firstName: 'Jo' } as any);
    expect(prisma.enquiry.update.mock.calls[0][0].data.events).toBeUndefined();
  });

  /* ─── branch scoping ─── */

  it('limits a branch user to their branches plus enquiries they recorded', async () => {
    await service.list(branchUser, {} as any);
    const where = prisma.enquiry.findMany.mock.calls[0][0].where;
    expect(JSON.stringify(where)).toContain('"locationId":{"in":["loc-a"]}');
    expect(JSON.stringify(where)).toContain('"recordedById":"u2"');
  });

  it('does not restrict a company-wide user', async () => {
    await service.list(admin, {} as any);
    const where = prisma.enquiry.findMany.mock.calls[0][0].where;
    expect(JSON.stringify(where)).not.toContain('locationId');
  });

  it('returns not found for an enquiry outside the branch scope', async () => {
    prisma.enquiry.findFirst.mockResolvedValue(null);
    await expect(service.getById(branchUser, 'e9')).rejects.toBeInstanceOf(NotFoundException);
  });

  it('defaults a new enquiry to the user\'s only branch', async () => {
    prisma.enquiryNumberSequence.upsert.mockResolvedValue({ lastValue: 9 });
    prisma.enquiry.create = jest.fn().mockResolvedValue(row({ locationId: 'loc-a' }));
    await service.create(branchUser, { firstName: 'A', lastName: 'B' } as any);
    expect(prisma.enquiry.create.mock.calls[0][0].data.locationId).toBe('loc-a');
  });

  it('records a referral with its details, and an enquiry without them', async () => {
    prisma.enquiryNumberSequence.upsert.mockResolvedValue({ lastValue: 10 });
    prisma.enquiry.create = jest.fn().mockResolvedValue(row({ kind: 'REFERRAL' }));
    const referral = {
      firstName: 'A',
      lastName: 'B',
      kind: 'REFERRAL',
      referringOrganisation: 'Croydon Council Adult Social Care',
      referrerRole: 'Social worker',
      referralReference: 'ASC-123',
      referralDate: '2026-10-29',
    };
    const res = await service.create(branchUser, referral as any);
    const data = prisma.enquiry.create.mock.calls[0][0].data;
    expect(data).toMatchObject({ kind: 'REFERRAL', referringOrganisation: 'Croydon Council Adult Social Care', referralReference: 'ASC-123' });
    expect(data.referralDate).toEqual(new Date('2026-10-29'));
    expect(data.events.create).toEqual([expect.objectContaining({ action: 'Referral created' })]);
    expect(res.message).toBe('Referral created');

    await service.create(branchUser, { ...referral, kind: 'ENQUIRY' } as any);
    expect(prisma.enquiry.create.mock.calls[1][0].data).toMatchObject({ kind: 'ENQUIRY', referringOrganisation: null, referralDate: null });
  });

  describe('A4b: a new referral for someone whose enquiry is already open', () => {
    const open = {
      id: 'e-open',
      referenceNumber: 'ENQ-2026-0006',
      kind: 'REFERRAL',
      stage: 'ASSESSMENT',
      firstName: 'Abeeha',
      lastName: 'Journey',
      dateOfBirth: new Date('1941-03-12'),
      postcode: 'SE10 9AA',
      nhsNumber: null,
      receivedAt: new Date('2026-12-14T09:00:00Z'),
      createdAt: new Date('2026-12-14T09:00:00Z'),
      referringOrganisation: 'Abeeha test council',
      contactName: null,
    };
    const person = { firstName: 'abeeha', lastName: 'JOURNEY', dateOfBirth: '1941-03-12', locationId: 'loc-a' };

    it('is refused with the notice naming the open enquiry; nothing is created', async () => {
      prisma.enquiry.findMany.mockResolvedValueOnce([open]);
      prisma.enquiry.create = jest.fn();
      const err = await service.create(admin, person as any).catch((e: any) => e);
      expect(err.status).toBe(409);
      expect(err.response.code).toBe('OPEN_ENQUIRY_EXISTS');
      expect(err.response.message).toMatch(/^This person's referral is already in our system: ENQ-2026-0006, opened 14 Dec 2026, stage Assessment\.$/);
      expect(err.response.matches[0]).toMatchObject({ id: 'e-open', reasons: ['DATE_OF_BIRTH'], match: 'Same name and date of birth' });
      expect(prisma.enquiry.create).not.toHaveBeenCalled();
      // only OPEN enquiries are searched
      expect(JSON.stringify(prisma.enquiry.findMany.mock.calls.at(-1)[0].where)).toContain('"notIn":["WON","LOST"]');
    });

    it('"Not the same person" creates the enquiry and records the reason', async () => {
      prisma.enquiry.findMany.mockResolvedValueOnce([open]);
      prisma.enquiryNumberSequence.upsert.mockResolvedValue({ lastValue: 11 });
      prisma.enquiry.create = jest.fn().mockResolvedValue(row());
      await service.create(admin, { ...person, notSamePersonReason: 'Abeeha test: different person, other address' } as any);
      const events = prisma.enquiry.create.mock.calls[0][0].data.events.create;
      expect(events[1]).toMatchObject({
        action: 'Not the same person',
        note: 'Checked against ENQ-2026-0006 (same name and date of birth): Abeeha test: different person, other address',
      });
    });

    it('a same name with a different date of birth and postcode is not a match', async () => {
      prisma.enquiry.findMany.mockResolvedValueOnce([{ ...open, dateOfBirth: new Date('1950-01-01'), postcode: 'N1 1AA' }]);
      prisma.enquiryNumberSequence.upsert.mockResolvedValue({ lastValue: 12 });
      prisma.enquiry.create = jest.fn().mockResolvedValue(row());
      await service.create(admin, { ...person, postcode: 'SE1 1AA' } as any);
      expect(prisma.enquiry.create).toHaveBeenCalled();
    });
  });

  it('clears the referral details when a referral is changed to an enquiry', async () => {
    prisma.enquiry.findFirst.mockResolvedValue(row({ kind: 'REFERRAL', referringOrganisation: 'NHS Trust', referralReference: 'X1' }));
    prisma.enquiry.update.mockResolvedValue(row());
    await service.update(admin, 'e1', { kind: 'ENQUIRY' } as any);
    expect(prisma.enquiry.update.mock.calls[0][0].data).toMatchObject({
      kind: 'ENQUIRY',
      referringOrganisation: null,
      referralReference: null,
    });
  });

  it('rejects a branch the user cannot access', async () => {
    await expect(
      service.create(branchUser, { firstName: 'A', lastName: 'B', locationId: 'loc-z' } as any),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('requires the branch that received the enquiry', async () => {
    await expect(service.create(admin, { firstName: 'A', lastName: 'B' } as any)).rejects.toThrow(
      'Choose the branch that received this enquiry',
    );
    await expect(service.update(admin, 'e1', { locationId: null } as any)).rejects.toBeInstanceOf(BadRequestException);
  });

  /* ─── link + duplicates ─── */

  it('carries the given accepted quote version into billing when the person is made active', async () => {
    prisma.enquiry.findFirst.mockResolvedValue(row({ locationId: 'loc-a' }));
    prisma.serviceUserStatus.findFirst.mockResolvedValue({ id: 'status-active' });
    prisma.serviceUser.create.mockResolvedValue({ id: 'su-new', firstName: 'Jo', lastName: 'Bloggs', statusId: 'status-active', locationId: 'loc-a' });
    quoteBilling.applyInTx.mockResolvedValueOnce({ status: 'APPLIED', quotationVersionId: 'v2', carryOverId: 'c1', summary: {} });
    const res = await service.activateServiceUser(admin, 'e1', { serviceStartDate: null, quotationVersionId: 'v2' });
    expect(quoteBilling.applyInTx).toHaveBeenCalledWith(prisma, {
      actorId: 'u1',
      serviceUserId: 'su-new',
      enquiryId: 'e1',
      quotationVersionId: 'v2',
      meta: undefined,
    });
    expect(res).toEqual(expect.objectContaining({ serviceUserId: 'su-new', created: true, billing: expect.objectContaining({ status: 'APPLIED' }) }));
  });

  /* ─── RP-12: care-start readiness on conversion ─── */

  it('RP-12: makes the person Active only after care-start readiness passes, after billing is carried over', async () => {
    prisma.enquiry.findFirst.mockResolvedValue(row({ locationId: 'loc-a' }));
    prisma.serviceUserStatus.findFirst.mockResolvedValue({ id: 'status-active' });
    prisma.serviceUser.create.mockResolvedValue({ id: 'su-new', firstName: 'Jo', lastName: 'Bloggs', statusId: 'status-pre', locationId: 'loc-a' });
    const order: string[] = [];
    quoteBilling.applyInTx.mockImplementationOnce(async () => { order.push('billing'); return { status: 'APPLIED' }; });
    careStart.assertCanStartCare.mockImplementationOnce(async () => { order.push('readiness'); return { ready: true, blocking: [] }; });
    const res = await service.activateServiceUser(admin, 'e1', { serviceStartDate: null, override: { reason: 'x' } });
    expect(order).toEqual(['billing', 'readiness']);
    expect(careStart.assertCanStartCare).toHaveBeenCalledWith(prisma, admin, 'su-new', expect.objectContaining({ context: 'CONVERSION', override: { reason: 'x' } }));
    // Created Pre-admission, then made Active.
    expect(prisma.serviceUserStatus.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { code: 'PRE_ADMISSION', isActive: true } }));
    expect(prisma.serviceUser.update).toHaveBeenCalledWith({ where: { id: 'su-new' }, data: { statusId: 'status-active', updatedById: 'u1' } });
    expect(res.readiness).toEqual(expect.objectContaining({ ready: true }));
  });

  it('RP-12: a refused readiness check stops the conversion before the person is made Active', async () => {
    prisma.enquiry.findFirst.mockResolvedValue(row({ locationId: 'loc-a' }));
    prisma.serviceUserStatus.findFirst.mockResolvedValue({ id: 'status-active' });
    prisma.serviceUser.create.mockResolvedValue({ id: 'su-new', firstName: 'Jo', lastName: 'Bloggs', statusId: 'status-pre', locationId: 'loc-a' });
    careStart.assertCanStartCare.mockRejectedValueOnce(new ConflictException({ code: 'CARE_START_NOT_READY' }));
    await expect(service.activateServiceUser(admin, 'e1', { serviceStartDate: null })).rejects.toBeInstanceOf(ConflictException);
    expect(prisma.serviceUser.update).not.toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ statusId: 'status-active' }) }));
  });

  it('RP-12: never re-activates a deceased or discharged person from the enquiry', async () => {
    prisma.enquiry.findFirst.mockResolvedValue(row({ locationId: 'loc-a', convertedServiceUserId: 'su-old' }));
    prisma.serviceUserStatus.findFirst.mockResolvedValue({ id: 'status-active' });
    careStart.lockServiceUser.mockResolvedValueOnce({ id: 'su-old', statusCode: 'DECEASED' });
    await expect(service.activateServiceUser(admin, 'e1', { serviceStartDate: null })).rejects.toBeInstanceOf(ConflictException);
    expect(prisma.serviceUser.update).not.toHaveBeenCalled();
    expect(quoteBilling.applyInTx).not.toHaveBeenCalled();
  });

  it('RP-12: refuses to start care from a Lost enquiry', async () => {
    prisma.enquiry.findFirst.mockResolvedValue(row({ locationId: 'loc-a', stage: 'LOST' }));
    await expect(service.activateServiceUser(admin, 'e1', { serviceStartDate: null })).rejects.toBeInstanceOf(ConflictException);
    expect(prisma.serviceUser.create).not.toHaveBeenCalled();
  });

  it('RP-12: an already Active linked person is not re-checked (repeat conversion only completes billing)', async () => {
    prisma.enquiry.findFirst.mockResolvedValue(row({ locationId: 'loc-a', convertedServiceUserId: 'su-old', stage: 'WON' }));
    prisma.serviceUserStatus.findFirst.mockResolvedValue({ id: 'status-active' });
    careStart.lockServiceUser.mockResolvedValueOnce({ id: 'su-old', statusCode: 'ACTIVE' });
    prisma.serviceUser.findFirst.mockResolvedValue({ statusId: 'status-active', dateOfBirth: null, locationId: 'loc-a', fundingTypeId: null, serviceStartDate: null });
    prisma.serviceUserAddress.findUnique = jest.fn().mockResolvedValue({ id: 'a1', latitude: 1 });
    await service.activateServiceUser(admin, 'e1', { serviceStartDate: null });
    expect(careStart.assertCanStartCare).not.toHaveBeenCalled();
  });

  /* ─── RP-10: the one conversion ─── */

  describe('RP-10 convert', () => {
    beforeEach(() => {
      prisma.serviceUserStatus.findFirst.mockResolvedValue({ id: 'st' });
      prisma.serviceUser.create.mockResolvedValue({ id: 'su-new', firstName: 'Jo', lastName: 'Bloggs', statusId: 'st-pre', locationId: 'loc-a' });
    });

    it('needs an accepted quote or a commissioning confirmation (409, nothing created)', async () => {
      prisma.enquiry.findFirst.mockResolvedValue(row({ locationId: 'loc-a' }));
      prisma.enquiryQuotationVersion.findFirst.mockResolvedValue(null);
      const err = await service.convert(admin, 'e1', {}).catch((e) => e);
      expect(err).toBeInstanceOf(ConflictException);
      expect(err.getResponse().code).toBe('CONVERSION_NEEDS_AGREEMENT');
      expect(prisma.serviceUser.create).not.toHaveBeenCalled();
    });

    it('refuses a quote version that is not accepted', async () => {
      prisma.enquiry.findFirst.mockResolvedValue(row({ locationId: 'loc-a' }));
      prisma.enquiryQuotationVersion.findFirst.mockResolvedValue({ ...ACCEPTED, status: 'SENT' });
      await expect(service.convert(admin, 'e1', { quotationVersionId: 'v2' })).rejects.toBeInstanceOf(ConflictException);
    });

    it('converts a council-commissioned package on its confirmation: recorded on the enquiry, Won, Pre-admission, no quote billing', async () => {
      prisma.enquiry.findFirst.mockResolvedValue(row({ locationId: 'loc-a', kind: 'REFERRAL', referringOrganisation: 'RBG' }));
      prisma.enquiryQuotationVersion.findFirst.mockResolvedValue(null);
      const res = await service.convert(admin, 'e1', { commissioning: { reference: 'CP-1234' } });
      const commissioning = prisma.enquiry.update.mock.calls[0][0].data;
      expect(commissioning).toEqual(expect.objectContaining({ commissioningReference: 'CP-1234', commissionedBy: 'RBG', commissioningRecordedById: 'u1' }));
      const won = prisma.enquiry.update.mock.calls[1][0].data;
      expect(won).toEqual(expect.objectContaining({ convertedServiceUserId: 'su-new' }));
      // RP-05: Won is written by the stage service with the CONVERSION cause.
      expect(prisma.enquiry.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ stage: 'WON' }) }));
      expect(audit.logAudit).toHaveBeenCalledWith(expect.objectContaining({ action: 'enquiry_stage_changed', metadata: expect.objectContaining({ cause: 'CONVERSION' }) }));
      expect(prisma.roleTask.updateMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ sourceType: 'ENQUIRY_CONVERSION_REQUEST', sourceId: 'e1' }), data: { status: 'DONE' } }));
      expect(quoteBilling.applyInTx).not.toHaveBeenCalled();
      expect(careStart.assertCanStartCare).not.toHaveBeenCalled();
      expect(res).toEqual(expect.objectContaining({ serviceUserId: 'su-new', created: true, activated: false, status: 'PRE_ADMISSION' }));
      expect(res.readiness).toEqual(expect.objectContaining({ blocking: ['ASSESSMENT'] }));
    });

    it('a self-funded enquiry cannot be converted on a commissioning confirmation', async () => {
      prisma.enquiry.findFirst.mockResolvedValue(row({ locationId: 'loc-a', fundingTypeId: 'route-self' }));
      prisma.enquiryQuotationVersion.findFirst.mockResolvedValue(null);
      prisma.serviceUserFundingType.findUnique = jest.fn().mockResolvedValue({ billingFundingType: { code: 'SELF_FUNDED' } });
      await expect(service.convert(admin, 'e1', { commissioning: { reference: 'CP-1' } })).rejects.toBeInstanceOf(BadRequestException);
    });

    it('with an accepted quote: carries billing from that version and, with activate, applies care-start readiness', async () => {
      prisma.enquiry.findFirst.mockResolvedValue(row({ locationId: 'loc-a' }));
      await service.convert(admin, 'e1', { activate: true, override: { reason: 'r' } });
      expect(quoteBilling.applyInTx).toHaveBeenCalledWith(prisma, expect.objectContaining({ quotationVersionId: 'v2', serviceUserId: 'su-new' }));
      expect(careStart.assertCanStartCare).toHaveBeenCalledWith(prisma, admin, 'su-new', expect.objectContaining({ context: 'CONVERSION' }));
    });

    it('the same field set from the enquiry on a new person and on the linked Pre-admission person', async () => {
      const enquiry = row({ locationId: 'loc-a', dateOfBirth: new Date('1940-01-01'), fundingTypeId: 'f1', addressLine: '1 High St', postcode: 'SE10 9AA', latitude: 51.4, longitude: 0.01, requestedStartDate: new Date('2026-12-20') });
      prisma.enquiry.findFirst.mockResolvedValue(enquiry);
      await service.convert(admin, 'e1', {});
      expect(prisma.serviceUser.create.mock.calls[0][0].data).toEqual(expect.objectContaining({
        firstName: 'Jo', lastName: 'Bloggs', dateOfBirth: enquiry.dateOfBirth, locationId: 'loc-a', fundingTypeId: 'f1',
        serviceStartDate: enquiry.requestedStartDate, sourceEnquiryId: 'e1',
      }));
      expect(prisma.serviceUserAddress.create.mock.calls[0][0].data).toEqual(expect.objectContaining({ addressLine1: '1 High St', postcode: 'SE10 9AA', latitude: 51.4 }));

      jest.clearAllMocks();
      prisma.$transaction.mockImplementation((cb: (tx: unknown) => unknown) => cb(prisma));
      prisma.enquiry.findFirst.mockResolvedValue({ ...enquiry, convertedServiceUserId: 'su-old' });
      prisma.enquiryQuotationVersion.findFirst.mockResolvedValue(ACCEPTED);
      prisma.serviceUserStatus.findFirst.mockResolvedValue({ id: 'st' });
      careStart.lockServiceUser.mockResolvedValue({ id: 'su-old', statusCode: 'PRE_ADMISSION' });
      careStart.evaluate.mockResolvedValue(null);
      prisma.serviceUser.findFirst.mockResolvedValue({ dateOfBirth: null, locationId: null, fundingTypeId: null, serviceStartDate: null, sourceEnquiryId: null });
      prisma.serviceUserAssignment.findFirst.mockResolvedValue(null);
      prisma.serviceUserAddress.findUnique.mockResolvedValue(null);
      prisma.serviceUserContact.findMany.mockResolvedValue([]);
      await service.convert(admin, 'e1', {});
      expect(prisma.serviceUser.update.mock.calls[0][0].data).toEqual(expect.objectContaining({
        dateOfBirth: enquiry.dateOfBirth, locationId: 'loc-a', fundingTypeId: 'f1', serviceStartDate: enquiry.requestedStartDate, sourceEnquiryId: 'e1',
      }));
      expect(prisma.serviceUserAssignment.create).toHaveBeenCalledWith({ data: { serviceUserId: 'su-old', locationId: 'loc-a', createdById: 'u1' } });
      expect(prisma.serviceUserAddress.create.mock.calls[0][0].data).toEqual(expect.objectContaining({ addressLine1: '1 High St', latitude: 51.4 }));
    });
  });

  /* ─── RP-56: the referrer is a professional contact, never family ─── */

  it('RP-56: the referral contact becomes a professional contact with organisation, role and reference', async () => {
    prisma.enquiry.findFirst.mockResolvedValue(row({
      locationId: 'loc-a', kind: 'REFERRAL', contactName: 'Priya Shah', contactRelationship: 'social worker',
      referringOrganisation: 'RBG Adult Social Care', referrerRole: 'Social worker', referralReference: 'ASC-77812',
      contactEmail: 'priya@council.test',
    }));
    prisma.serviceUserStatus.findFirst.mockResolvedValue({ id: 'st' });
    prisma.relationshipType.findFirst.mockResolvedValue({ id: 'rt-sw', code: 'SOCIAL_WORKER' });
    prisma.serviceUser.create.mockResolvedValue({ id: 'su-new', firstName: 'Jo', lastName: 'Bloggs', statusId: 'st', locationId: 'loc-a' });
    await service.startInitialAssessment(admin, 'e1');
    expect(prisma.relationshipType.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { code: 'SOCIAL_WORKER', isActive: true } }));
    expect(prisma.serviceUserContact.create).toHaveBeenCalledTimes(1);
    expect(prisma.serviceUserContact.create.mock.calls[0][0].data).toEqual(expect.objectContaining({
      firstName: 'Priya Shah', isProfessional: true, isPrimary: false, organisation: 'RBG Adult Social Care',
      role: 'Social worker', professionalReference: 'ASC-77812', sourceEnquiryId: 'e1',
    }));
  });

  it('RP-56: the family enquiry contact is the primary family contact; a family payer on the accepted quote is added; "Self" is not', async () => {
    prisma.enquiry.findFirst.mockResolvedValue(row({ locationId: 'loc-a', kind: 'ENQUIRY', contactName: 'Ann Bloggs', contactRelationship: 'Daughter' }));
    prisma.serviceUserStatus.findFirst.mockResolvedValue({ id: 'st' });
    prisma.relationshipType.findFirst.mockImplementation(async ({ where }: any) => {
      const name = where.OR?.[1]?.name?.equals?.toLowerCase();
      return name === 'daughter' ? { id: 'rt-d', code: 'DAUGHTER' } : name === 'son' ? { id: 'rt-s', code: 'SON' } : null;
    });
    prisma.enquiryQuotationVersion.findFirst.mockResolvedValue({ clientPayerName: 'Tom Bloggs', clientPayerRelationship: 'Son', clientPayerEmail: 't@x.test' });
    prisma.serviceUser.create.mockResolvedValue({ id: 'su-new', firstName: 'Jo', lastName: 'Bloggs', statusId: 'st', locationId: 'loc-a' });
    await service.startInitialAssessment(admin, 'e1');
    const made = prisma.serviceUserContact.create.mock.calls.map((c: any[]) => c[0].data);
    expect(made).toEqual([
      expect.objectContaining({ firstName: 'Ann', lastName: 'Bloggs', isProfessional: false, isPrimary: true, relationshipTypeId: 'rt-d' }),
      expect.objectContaining({ firstName: 'Tom', lastName: 'Bloggs', isProfessional: false, isPrimary: false, relationshipTypeId: 'rt-s' }),
    ]);
    prisma.serviceUserContact.create.mockClear();
    prisma.enquiry.findFirst.mockResolvedValue(row({ locationId: 'loc-a', kind: 'REFERRAL', contactName: null }));
    prisma.enquiryQuotationVersion.findFirst.mockResolvedValue({ clientPayerName: 'Jo Bloggs', clientPayerRelationship: 'Self' });
    await service.startInitialAssessment(admin, 'e1');
    expect(prisma.serviceUserContact.create).not.toHaveBeenCalled();
  });

  it('starts the full initial assessment on a new Pre-admission service user without marking the enquiry Won', async () => {
    prisma.enquiry.findFirst.mockResolvedValue(row({ locationId: 'loc-a', fundingTypeId: 'f1' }));
    prisma.serviceUserStatus.findFirst.mockResolvedValue({ id: 'status-pre' });
    prisma.serviceUser.create.mockResolvedValue({ id: 'su-new', firstName: 'Jo', lastName: 'Bloggs', statusId: 'status-pre', locationId: 'loc-a' });
    const res = await service.startInitialAssessment(admin, 'e1');
    expect(res.data).toEqual({ serviceUserId: 'su-new', created: true });
    expect(prisma.serviceUser.create.mock.calls[0][0].data).toEqual(
      expect.objectContaining({ firstName: 'Jo', lastName: 'Bloggs', statusId: 'status-pre', locationId: 'loc-a', fundingTypeId: 'f1' }),
    );
    const update = prisma.enquiry.update.mock.calls[0][0].data;
    expect(update.convertedServiceUserId).toBe('su-new');
    expect(update.stage).toBeUndefined();
    // RP-13: the draft assessment is recorded as a side effect in the same transaction (made after commit).
    expect(initialAssessments.createSubmission).not.toHaveBeenCalled();
    expect(prisma.conversionSideEffect.upsert).toHaveBeenCalledWith(expect.objectContaining({
      create: expect.objectContaining({ enquiryId: 'e1', serviceUserId: 'su-new', kind: 'INITIAL_ASSESSMENT_DRAFT', createdById: 'u1' }),
    }));
  });

  it('opens the linked service user instead of creating another one', async () => {
    prisma.enquiry.findFirst.mockResolvedValue(row({ convertedServiceUserId: 'su-old' }));
    const res = await service.startInitialAssessment(admin, 'e1');
    expect(res.data).toEqual({ serviceUserId: 'su-old', created: false });
    expect(prisma.serviceUser.create).not.toHaveBeenCalled();
    expect(initialAssessments.createSubmission).not.toHaveBeenCalled();
  });

  it('maps each funder to the quote payer type from its funding type', () => {
    expect(payerTypeForFundingType('LOCAL_AUTHORITY')).toBe('LOCAL_AUTHORITY');
    expect(payerTypeForFundingType('NHS')).toBe('NHS');
    expect(payerTypeForFundingType('SELF_FUNDED')).toBe('PRIVATE_CLIENT');
    expect(payerTypeForFundingType('DIRECT_PAYMENT')).toBe('OTHER');
    expect(payerTypeForFundingType(null)).toBe('OTHER');
  });

  it('RP-11: an Idempotency-Key replays the first response and is refused for another request', async () => {
    prisma.enquiry.findFirst.mockResolvedValue(row({ locationId: 'loc-a' }));
    prisma.enquiryConversionRequest.findUnique.mockResolvedValueOnce({
      enquiryId: 'e1', action: 'ACTIVATE', response: { serviceUserId: 'su-first', created: true },
    });
    const res = await service.activateServiceUser(admin, 'e1', { serviceStartDate: null, idempotencyKey: 'k1' });
    expect(res).toEqual({ serviceUserId: 'su-first', created: true });
    expect(prisma.serviceUser.create).not.toHaveBeenCalled();
    prisma.enquiryConversionRequest.findUnique.mockResolvedValueOnce({ enquiryId: 'e-other', action: 'ACTIVATE', response: {} });
    await expect(service.activateServiceUser(admin, 'e1', { serviceStartDate: null, idempotencyKey: 'k1' })).rejects.toBeInstanceOf(ConflictException);
  });

  it('RP-11: the first request with a key stores its response in the same transaction', async () => {
    prisma.enquiry.findFirst.mockResolvedValue(row({ locationId: 'loc-a' }));
    prisma.enquiryConversionRequest.findUnique.mockResolvedValueOnce(null);
    prisma.serviceUserStatus.findFirst.mockResolvedValue({ id: 'st' });
    prisma.serviceUser.create.mockResolvedValue({ id: 'su-new', firstName: 'Jo', lastName: 'Bloggs', statusId: 'st', locationId: 'loc-a' });
    await service.startInitialAssessment(admin, 'e1', undefined, 'k2');
    expect(prisma.serviceUser.create.mock.calls[0][0].data.sourceEnquiryId).toBe('e1');
    expect(prisma.enquiryConversionRequest.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ idempotencyKey: 'k2', enquiryId: 'e1', action: 'INITIAL_ASSESSMENT', serviceUserId: 'su-new' }),
    });
  });

  it('finds duplicates by name + date of birth and by phone, ignoring a different DOB', async () => {
    prisma.enquiry.findMany.mockResolvedValue([
      { id: 'a', referenceNumber: 'ENQ-1', firstName: 'Jo', lastName: 'Bloggs', stage: 'NEW', dateOfBirth: new Date('1940-05-02'), contactPhone: null },
      { id: 'b', referenceNumber: 'ENQ-2', firstName: 'Jo', lastName: 'Bloggs', stage: 'NEW', dateOfBirth: new Date('1950-01-01'), contactPhone: null },
    ]);
    prisma.serviceUser.findMany.mockResolvedValue([
      { id: 's1', firstName: 'Other', lastName: 'Person', dateOfBirth: null, phone: '07700 900 123', mobile: null },
    ]);
    const res = await service.duplicates(admin, {
      firstName: 'jo', lastName: 'BLOGGS', dateOfBirth: '1940-05-02', phone: '07700900123',
    });
    expect(res.data.enquiries.map(e => e.id)).toEqual(['a']);
    expect(res.data.serviceUsers.map(s => s.id)).toEqual(['s1']);
  });

  it('counts only open, overdue follow-ups as due', async () => {
    const past = new Date(Date.now() - 86_400_000);
    const future = new Date(Date.now() + 86_400_000);
    prisma.enquiry.findMany.mockResolvedValue([
      { stage: 'CONTACTED', nextFollowUpAt: past, lostReasonCode: null },
      { stage: 'ASSESSMENT', nextFollowUpAt: future, lostReasonCode: null },
      { stage: 'WON', nextFollowUpAt: past, lostReasonCode: null },
      { stage: 'LOST', nextFollowUpAt: null, lostReasonCode: 'PRICE' },
    ]);
    const res = await service.summary(admin);
    expect(res.data.followUpsDue).toBe(1);
    expect(res.data.lostByReason).toEqual({ PRICE: 1 });
  });
  describe('A4 duplicate person from an enquiry', () => {
    const existing = {
      id: 'su-old',
      firstName: 'Jo',
      lastName: 'Bloggs',
      dateOfBirth: new Date('1940-01-01'),
      status: { name: 'Active', code: 'ACTIVE' },
      address: { postcode: 'SE10 9AA' },
    };
    const enquiry = () => row({ locationId: 'loc-a', dateOfBirth: new Date('1940-01-01'), postcode: 'SE10 9AA' });
    beforeEach(() => {
      prisma.serviceUserStatus.findFirst.mockResolvedValue({ id: 'st' });
      prisma.serviceUser.create.mockResolvedValue({ id: 'su-new', firstName: 'Jo', lastName: 'Bloggs', statusId: 'st-pre', locationId: 'loc-a' });
      // the name + date of birth lookup, then the in-scope visibility lookup
      prisma.serviceUser.findMany.mockResolvedValueOnce([existing]).mockResolvedValueOnce([{ id: 'su-old' }]);
    });

    it('Start initial assessment refuses to make a second person and lists the match (nothing created)', async () => {
      prisma.enquiry.findFirst.mockResolvedValue(enquiry());
      const err = await service.startInitialAssessment(admin, 'e1').catch((e) => e);
      expect(err).toBeInstanceOf(ConflictException);
      expect(err.getResponse()).toEqual(expect.objectContaining({
        code: 'DUPLICATE_SERVICE_USER',
        matches: [expect.objectContaining({ id: 'su-old', name: 'Jo Bloggs', dateOfBirth: '1940-01-01', status: 'Active' })],
        otherBranchMatches: 0,
      }));
      expect(prisma.serviceUser.create).not.toHaveBeenCalled();
    });

    it('Convert and Pre-admission run the same check', async () => {
      prisma.enquiry.findFirst.mockResolvedValue(enquiry());
      await expect(service.convert(admin, 'e1', {})).rejects.toBeInstanceOf(ConflictException);
      prisma.serviceUser.findMany.mockReset();
      prisma.serviceUser.findMany.mockResolvedValueOnce([existing]).mockResolvedValueOnce([]);
      const err = await service.createPreAdmissionServiceUser(branchUser, 'e1').catch((e) => e);
      // a match in a branch this user cannot see is only counted
      expect(err.getResponse()).toEqual(expect.objectContaining({ matches: [], otherBranchMatches: 1 }));
      expect(prisma.serviceUser.create).not.toHaveBeenCalled();
    });

    it('creates the person when the client confirms it is a different person', async () => {
      prisma.enquiry.findFirst.mockResolvedValue(enquiry());
      await service.startInitialAssessment(admin, 'e1', undefined, null, { confirmDuplicate: true });
      expect(prisma.serviceUser.create).toHaveBeenCalled();
    });

    it('Link to existing person links the enquiry to them, with an event and an audit entry', async () => {
      // the enquiry, then "another live enquiry for this person": none
      prisma.enquiry.findFirst.mockResolvedValueOnce(enquiry()).mockResolvedValueOnce(null);
      prisma.serviceUser.findFirst.mockResolvedValue({ id: 'su-old', firstName: 'Jo', lastName: 'Bloggs', status: { code: 'ACTIVE' } });
      const res = await service.linkExistingServiceUser(admin, 'e1', 'su-old');
      expect(res.data).toEqual({ serviceUserId: 'su-old', linked: true });
      expect(prisma.enquiry.update.mock.calls[0][0].data).toEqual(expect.objectContaining({ convertedServiceUserId: 'su-old' }));
      expect(audit.logAudit).toHaveBeenCalledWith(expect.objectContaining({ action: 'enquiry_linked_to_service_user', recordId: 'e1' }));
      expect(prisma.serviceUser.create).not.toHaveBeenCalled();
    });

    it('A4a: links a person whose earlier enquiry is won or lost: only another OPEN enquiry blocks', async () => {
      prisma.enquiry.findFirst.mockResolvedValueOnce(enquiry()).mockResolvedValueOnce(null);
      prisma.serviceUser.findFirst.mockResolvedValue({ id: 'su-old', firstName: 'Jo', lastName: 'Bloggs', status: { code: 'ACTIVE' } });
      await service.linkExistingServiceUser(admin, 'e1', 'su-old');
      const otherQuery = prisma.enquiry.findFirst.mock.calls[1][0].where;
      expect(otherQuery).toEqual(expect.objectContaining({
        convertedServiceUserId: 'su-old',
        stage: { notIn: ['WON', 'LOST'] },
        id: { not: 'e1' },
      }));
      expect(prisma.serviceUser.create).not.toHaveBeenCalled();
    });

    it('A4a: Start initial assessment on a referral linked to someone in care starts their reassessment, never a new person or status', async () => {
      prisma.serviceUser.findMany.mockReset();
      prisma.enquiry.findFirst.mockResolvedValue(row({ ...enquiry(), convertedServiceUserId: 'su-old' }));
      prisma.serviceUser.findFirst.mockResolvedValue({ status: { code: 'ACTIVE' } });
      const res = await service.startInitialAssessment(admin, 'e1');
      expect(res.data).toEqual({ serviceUserId: 'su-old', created: false, reassessment: true });
      expect(prisma.conversionSideEffect.upsert).toHaveBeenCalledWith(expect.objectContaining({
        create: expect.objectContaining({ enquiryId: 'e1', serviceUserId: 'su-old', kind: 'INITIAL_ASSESSMENT_DRAFT' }),
      }));
      expect(prisma.enquiryEvent.create).toHaveBeenCalledWith({ data: expect.objectContaining({ action: 'Reassessment started' }) });
      expect(prisma.serviceUser.create).not.toHaveBeenCalled();
      expect(prisma.serviceUser.update).not.toHaveBeenCalled();
    });

    it('A4a: a Pre-admission person made from this enquiry is not a reassessment (unchanged)', async () => {
      prisma.serviceUser.findMany.mockReset();
      prisma.enquiry.findFirst.mockResolvedValue(row({ ...enquiry(), convertedServiceUserId: 'su-new' }));
      prisma.serviceUser.findFirst.mockResolvedValue({ status: { code: 'PRE_ADMISSION' } });
      const res = await service.startInitialAssessment(admin, 'e1');
      expect(res.data).toEqual({ serviceUserId: 'su-new', created: false });
      expect(prisma.conversionSideEffect.upsert).not.toHaveBeenCalled();
    });

    it('will not link a person who already has another OPEN enquiry; names that enquiry', async () => {
      prisma.enquiry.findFirst
        .mockResolvedValueOnce(enquiry())
        .mockResolvedValueOnce({ id: 'e0', referenceNumber: 'ENQ-2026-0000' });
      prisma.serviceUser.findFirst.mockResolvedValue({ id: 'su-old', firstName: 'Jo', lastName: 'Bloggs', status: { code: 'ACTIVE' } });
      const err = await service.linkExistingServiceUser(admin, 'e1', 'su-old').catch((e) => e);
      expect(err.getResponse()).toEqual(expect.objectContaining({ code: 'SERVICE_USER_HAS_ENQUIRY', enquiryId: 'e0', referenceNumber: 'ENQ-2026-0000' }));
      expect(prisma.enquiry.update).not.toHaveBeenCalled();
    });

    it('will not link a deceased person, or an enquiry already linked to someone else', async () => {
      prisma.enquiry.findFirst.mockResolvedValue(enquiry());
      prisma.serviceUser.findFirst.mockResolvedValue({ id: 'su-old', firstName: 'Jo', lastName: 'Bloggs', status: { code: 'DECEASED' } });
      await expect(service.linkExistingServiceUser(admin, 'e1', 'su-old')).rejects.toBeInstanceOf(ConflictException);
      prisma.enquiry.findFirst.mockResolvedValue(row({ convertedServiceUserId: 'su-other' }));
      await expect(service.linkExistingServiceUser(admin, 'e1', 'su-old')).rejects.toBeInstanceOf(ConflictException);
      expect(prisma.enquiry.update).not.toHaveBeenCalled();
    });

    it('converting a linked existing person keeps their own source enquiry', async () => {
      prisma.enquiry.findFirst.mockResolvedValue(enquiry());
      // the enquiry was linked to su-old, who was made from an earlier enquiry
      prisma.enquiry.findFirst.mockResolvedValue(row({ ...enquiry(), convertedServiceUserId: 'su-old' }));
      careStart.lockServiceUser.mockResolvedValue({ id: 'su-old', statusCode: 'ACTIVE' });
      prisma.serviceUser.findFirst.mockResolvedValue({ dateOfBirth: existing.dateOfBirth, locationId: 'loc-a', fundingTypeId: null, serviceStartDate: null, sourceEnquiryId: 'e0' });
      prisma.serviceUserAddress.findUnique.mockResolvedValue({ id: 'a1', latitude: 1 });
      await service.convert(admin, 'e1', {});
      const fill = prisma.serviceUser.update.mock.calls.find((c: any[]) => c[0].where.id === 'su-old')[0].data;
      expect(fill.sourceEnquiryId).toBe('e0');
      expect(prisma.serviceUser.create).not.toHaveBeenCalled();
    });

    it('possible people: the same matches for the enquiry page; none once it is linked', async () => {
      prisma.enquiry.findFirst.mockResolvedValue(enquiry());
      const res = await service.possiblePeople(admin, 'e1');
      expect(res.data.matches).toEqual([expect.objectContaining({ id: 'su-old' })]);
      prisma.enquiry.findFirst.mockResolvedValue(row({ convertedServiceUserId: 'su-old' }));
      expect((await service.possiblePeople(admin, 'e1')).data.matches).toEqual([]);
    });
  });
});
