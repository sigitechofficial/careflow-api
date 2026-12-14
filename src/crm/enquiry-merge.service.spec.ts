import { ConflictException } from '@nestjs/common';
import type { RequestUser } from '../common/decorators/current-user.decorator';
import type { PrismaService } from '../prisma/prisma.service';
import type { AuditLogsService } from '../audit-logs/audit-logs.service';
import type { CrmService } from './crm.service';
import { EnquiryMergeService } from './enquiry-merge.service';
import { decideStageTransition } from './enquiry-stage.policy';

/** expect.objectContaining, typed (jest types it as any). */
const objectContaining = (o: Record<string, unknown>): unknown =>
  expect.objectContaining(o);
const firstAudit = (audit: AuditLogsService) =>
  (audit.logAudit as jest.Mock<unknown, [Record<string, unknown>]>).mock
    .calls[0][0];

const actor = {
  id: 'u-manager',
  permissions: ['crm.manage'],
} as unknown as RequestUser;

function enquiry(over: Record<string, unknown>) {
  return {
    id: 'e',
    referenceNumber: 'ENQ-2026-0000',
    kind: 'REFERRAL',
    stage: 'NEW',
    source: 'LOCAL_AUTHORITY',
    firstName: 'Abeeha',
    lastName: 'Journey',
    dateOfBirth: null,
    nhsNumber: null,
    addressLine: null,
    postcode: null,
    latitude: null,
    longitude: null,
    contactName: null,
    contactRelationship: null,
    contactPhone: null,
    contactEmail: null,
    needs: null,
    hoursPerWeek: null,
    visitsPerDay: null,
    requestedStartDate: null,
    fundingType: null,
    fundingTypeId: null,
    funderName: null,
    ownerId: null,
    assessmentAt: null,
    assessorId: null,
    assessmentLocation: null,
    nextAction: null,
    nextFollowUpAt: null,
    carePlanFormIds: [],
    referringOrganisation: null,
    referrerRole: null,
    referralReference: null,
    referralDate: null,
    receivedAt: null,
    createdAt: new Date('2026-12-01T09:00:00Z'),
    convertedServiceUserId: null,
    acceptedQuotationVersionId: null,
    ...over,
  };
}

function setup(
  keep: ReturnType<typeof enquiry>,
  other: ReturnType<typeof enquiry>,
) {
  const count = (n: number) => jest.fn().mockResolvedValue({ count: n });
  const tx = {
    enquiryEvent: { updateMany: count(3), create: jest.fn() },
    enquiryQuotation: { updateMany: count(1) },
    enquiryQuotationVersion: {
      updateMany: count(2),
      findMany: jest.fn().mockResolvedValue([]),
    },
    referralEmail: { updateMany: count(1), update: jest.fn() },
    enquiryFurtherReferral: {
      updateMany: count(0),
      create: jest.fn().mockImplementation(({ data }: { data: object }) => ({
        id: 'fr1',
        ...data,
      })),
    },
    quoteBillingCarryOver: { updateMany: count(0) },
    conversionSideEffect: {
      findMany: jest.fn().mockResolvedValue([]),
      updateMany: count(0),
    },
    enquiry: { update: jest.fn() },
    serviceUser: { findMany: jest.fn().mockResolvedValue([]) },
  };
  const prisma = {
    $transaction: jest.fn((fn: (t: typeof tx) => unknown) => fn(tx)),
  } as unknown as PrismaService;
  const audit = { logAudit: jest.fn() } as unknown as AuditLogsService & {
    logAudit: jest.Mock;
  };
  const transition = jest.fn().mockResolvedValue({ changed: true });
  const byId: Record<string, ReturnType<typeof enquiry>> = {
    [keep.id]: keep,
    [other.id]: other,
  };
  const crm = {
    lockInScope: jest.fn((_a: unknown, id: string) =>
      Promise.resolve(byId[id]),
    ),
    stages: { transition },
  } as unknown as CrmService;
  return {
    service: new EnquiryMergeService(prisma, audit, crm),
    tx,
    audit,
    transition,
  };
}

describe('A4b: merging duplicate open enquiries', () => {
  const keep = enquiry({
    id: 'e-keep',
    referenceNumber: 'ENQ-2026-0005',
    stage: 'ASSESSMENT',
    nextFollowUpAt: new Date('2026-12-20T09:00:00Z'),
    carePlanFormIds: ['cp1'],
  });
  const other = enquiry({
    id: 'e-dup',
    referenceNumber: 'ENQ-2026-0006',
    referringOrganisation: 'Abeeha test council',
    needs: 'Abeeha test: help after a fall',
    hoursPerWeek: 10,
    postcode: 'SE10 9AA',
    nextFollowUpAt: new Date('2026-12-16T09:00:00Z'),
    carePlanFormIds: ['cp2'],
    convertedServiceUserId: 'su-1',
    acceptedQuotationVersionId: 'qv-dup',
  });

  it('moves the work, keeps the details as a further referral, closes the other as LOST / MERGED and audits it', async () => {
    const { service, tx, audit, transition } = setup(keep, other);
    const res = await service.merge(actor, 'e-keep', 'e-dup');

    for (const t of [
      tx.enquiryEvent,
      tx.enquiryQuotation,
      tx.enquiryQuotationVersion,
      tx.referralEmail,
      tx.enquiryFurtherReferral,
      tx.quoteBillingCarryOver,
    ]) {
      expect(t.updateMany).toHaveBeenCalledWith({
        where: { enquiryId: 'e-dup' },
        data: { enquiryId: 'e-keep' },
      });
    }
    expect(tx.enquiryFurtherReferral.create).toHaveBeenCalledWith({
      data: objectContaining({
        enquiryId: 'e-keep',
        mergedFromEnquiryId: 'e-dup',
        referringOrganisation: 'Abeeha test council',
        hoursPerWeek: 10,
      }),
    });
    expect(transition).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        enquiryId: 'e-dup',
        to: 'LOST',
        cause: 'MERGED',
        lost: { code: 'MERGED', detail: 'Merged into ENQ-2026-0005' },
      }),
    );
    expect(tx.enquiry.update).toHaveBeenCalledWith({
      where: { id: 'e-dup' },
      data: objectContaining({
        mergedIntoEnquiryId: 'e-keep',
        mergedById: 'u-manager',
        acceptedQuotationVersionId: null,
      }),
    });
    // blanks filled, earlier follow-up, care plans joined, the person and the accepted quote carried over
    expect(tx.enquiry.update).toHaveBeenCalledWith({
      where: { id: 'e-keep' },
      data: objectContaining({
        needs: 'Abeeha test: help after a fall',
        postcode: 'SE10 9AA',
        nextFollowUpAt: new Date('2026-12-16T09:00:00Z'),
        carePlanFormIds: ['cp1', 'cp2'],
        convertedServiceUserId: 'su-1',
        acceptedQuotationVersionId: 'qv-dup',
      }),
    });
    expect(firstAudit(audit)).toMatchObject({
      action: 'enquiry_merged',
      userId: 'u-manager',
      recordId: 'e-keep',
      metadata: objectContaining({
        keptEnquiryId: 'e-keep',
        mergedEnquiryId: 'e-dup',
        keptReference: 'ENQ-2026-0005',
        mergedReference: 'ENQ-2026-0006',
      }),
    });
    expect(res.message).toBe('ENQ-2026-0006 merged into ENQ-2026-0005');
  });

  it('never merges two different service users (flagged instead)', async () => {
    const { service, tx, transition } = setup(
      enquiry({ ...keep, convertedServiceUserId: 'su-A' }),
      enquiry({ ...other, convertedServiceUserId: 'su-B' }),
    );
    const err = await service
      .merge(actor, 'e-keep', 'e-dup')
      .catch((e: ConflictException) => e);
    expect((err as ConflictException).getResponse()).toMatchObject({
      code: 'SERVICE_USER_MERGE_NEEDED',
    });
    expect(tx.enquiryEvent.updateMany).not.toHaveBeenCalled();
    expect(transition).not.toHaveBeenCalled();
  });

  it('two accepted quotes: staff withdraw one first', async () => {
    const { service } = setup(
      enquiry({ ...keep, acceptedQuotationVersionId: 'qv-keep' }),
      other,
    );
    const err = await service
      .merge(actor, 'e-keep', 'e-dup')
      .catch((e: ConflictException) => e);
    expect((err as ConflictException).getResponse()).toMatchObject({
      code: 'BOTH_QUOTES_ACCEPTED',
    });
  });

  it('only open enquiries are merged', async () => {
    const { service } = setup(keep, enquiry({ ...other, stage: 'WON' }));
    const err = await service
      .merge(actor, 'e-keep', 'e-dup')
      .catch((e: ConflictException) => e);
    expect((err as ConflictException).getResponse()).toMatchObject({
      code: 'ENQUIRY_CLOSED',
    });
  });

  it('"Merged" is only ever set by a merge, and a merged enquiry is never moved by a milestone', () => {
    expect(
      decideStageTransition({ from: 'NEW', to: 'LOST', cause: 'MERGED' }),
    ).toEqual({ kind: 'move' });
    expect(
      decideStageTransition({ from: 'LOST', to: 'OFFER', cause: 'QUOTE_SENT' }),
    ).toMatchObject({ kind: 'skip' });
  });
});

describe('A4b: Add to this referral', () => {
  it('adds a further referral to the open enquiry, logs it, and puts an inbox email on it', async () => {
    const open = enquiry({
      id: 'e-open',
      referenceNumber: 'ENQ-2026-0006',
      stage: 'ASSESSMENT',
    });
    const { service, tx, audit } = setup(open, enquiry({ id: 'unused' }));
    const res = await service.addFurtherReferral(
      actor,
      'e-open',
      {
        referringOrganisation: 'Abeeha test GP',
        needs: 'Abeeha test: second referral',
        hoursPerWeek: 7,
      },
      undefined,
      { referralEmailId: 'mail-1' },
    );
    expect(tx.enquiryFurtherReferral.create).toHaveBeenCalledWith({
      data: objectContaining({
        enquiryId: 'e-open',
        referringOrganisation: 'Abeeha test GP',
        reason: 'Abeeha test: second referral',
        hoursPerWeek: 7,
        referralEmailId: 'mail-1',
      }),
    });
    expect(tx.referralEmail.update).toHaveBeenCalledWith({
      where: { id: 'mail-1' },
      data: objectContaining({
        enquiryId: 'e-open',
        status: 'ENQUIRY_CREATED',
      }),
    });
    expect(tx.enquiryEvent.create).toHaveBeenCalledWith({
      data: objectContaining({
        enquiryId: 'e-open',
        action: 'Further referral added',
        note: 'Abeeha test GP · 7 h/week · Abeeha test: second referral · from the referral inbox',
      }),
    });
    expect(firstAudit(audit)).toMatchObject({
      action: 'enquiry_further_referral_added',
      recordId: 'e-open',
    });
    expect(res.data.referenceNumber).toBe('ENQ-2026-0006');
  });

  it('is refused on a closed enquiry', async () => {
    const { service } = setup(
      enquiry({ id: 'e-won', stage: 'WON' }),
      enquiry({ id: 'x' }),
    );
    const err = await service
      .addFurtherReferral(actor, 'e-won', {})
      .catch((e: ConflictException) => e);
    expect((err as ConflictException).getResponse()).toMatchObject({
      code: 'ENQUIRY_CLOSED',
    });
  });
});
