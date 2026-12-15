import {
  BadRequestException,
  ForbiddenException,
  UnauthorizedException,
} from '@nestjs/common';
import { OrgScopeService } from '../common/org-scope/org-scope.service';
import { ServiceUserPortalAccountsService } from './service-user-portal-accounts.service';
import { ServiceUserPortalService } from './service-user-portal.service';
import {
  hasPortalSharingAuthorisation,
  loadPortalSharing,
  PORTAL_NO_SHARING_AUTHORISATION_MESSAGE,
  PORTAL_SWITCHED_OFF_MESSAGE,
} from './portal-sharing.util';

/** SET-2: General settings › Optional › Family Portal. */
const SU = '11111111-1111-4111-8111-111111111111';

type Settings = {
  optionalFamilyPortalEnabled?: boolean;
  optionalFamilySharingAuthRequired?: boolean;
  optionalFamilyShareCarePlans?: boolean;
  optionalFamilyShareVisitInfo?: unknown;
};

function setup(
  settings: Settings | null,
  opts: { personEmail?: string; agreement?: boolean; account?: object } = {},
) {
  const account = opts.account ?? null;
  const prisma = {
    organisationGeneralSettings: {
      findFirst: jest.fn().mockResolvedValue(settings),
    },
    serviceUser: {
      findFirst: jest.fn().mockResolvedValue({
        id: SU,
        email: opts.personEmail ?? 'abeeha.person@example.test',
        firstName: 'Abeeha',
        lastName: 'Portal',
        preferredName: null,
        profilePhotoUrl: null,
        deletedAt: null,
        isActive: true,
      }),
    },
    serviceUserSharingAgreement: {
      findFirst: jest
        .fn()
        .mockResolvedValue(opts.agreement ? { id: 'agr-1' } : null),
    },
    serviceUserPortalAccount: {
      findFirst: jest.fn().mockResolvedValue(account),
      create: jest.fn().mockResolvedValue({ id: 'acc-1' }),
      update: jest.fn().mockResolvedValue({ id: 'acc-1' }),
    },
  };
  const service = new ServiceUserPortalAccountsService(
    prisma as never,
    new OrgScopeService(prisma as never),
  );
  return { prisma, service };
}

const liveAccount = (email = 'abeeha.daughter@example.test') => ({
  id: 'acc-1',
  email,
  serviceUserId: SU,
  isEnabled: true,
  deletedAt: null,
  serviceUser: {
    id: SU,
    firstName: 'Abeeha',
    lastName: 'Portal',
    preferredName: null,
    profilePhotoUrl: null,
    deletedAt: null,
    isActive: true,
  },
});

describe('loadPortalSharing', () => {
  it('no settings row: the column defaults (portal on, no authorisation needed, all shared)', async () => {
    const { prisma } = setup(null);
    expect(await loadPortalSharing(prisma as never)).toEqual({
      enabled: true,
      sharingAuthRequired: false,
      shareCarePlans: true,
      shareVisitNotes: true,
      shareMedicinesGiven: true,
    });
  });

  it('reads each switch, and the visit information ticks', async () => {
    const { prisma } = setup({
      optionalFamilyPortalEnabled: false,
      optionalFamilySharingAuthRequired: true,
      optionalFamilyShareCarePlans: false,
      optionalFamilyShareVisitInfo: {
        recordedNotes: false,
        medications: true,
        checklists: true,
      },
    });
    expect(await loadPortalSharing(prisma as never)).toEqual({
      enabled: false,
      sharingAuthRequired: true,
      shareCarePlans: false,
      shareVisitNotes: false,
      shareMedicinesGiven: true,
    });
  });
});

describe('hasPortalSharingAuthorisation', () => {
  it("the person's own email needs no agreement", async () => {
    const { prisma } = setup(null, {
      personEmail: 'Abeeha.Person@example.test',
    });
    expect(
      await hasPortalSharingAuthorisation(
        prisma as never,
        SU,
        'abeeha.person@example.test',
      ),
    ).toBe(true);
    expect(prisma.serviceUserSharingAgreement.findFirst).not.toHaveBeenCalled();
  });

  it('another email needs a live agreement through the Portal channel with that contact', async () => {
    const { prisma } = setup(null, { agreement: true });
    const now = new Date('2026-12-15T10:00:00Z');
    expect(
      await hasPortalSharingAuthorisation(
        prisma as never,
        SU,
        'abeeha.daughter@example.test',
        now,
      ),
    ).toBe(true);
    const [[{ where }]] = prisma.serviceUserSharingAgreement.findFirst.mock
      .calls as [[{ where: Record<string, unknown> }]];
    expect(where).toMatchObject({
      serviceUserId: SU,
      deletedAt: null,
      stoppedAt: null,
      channels: { has: 'PORTAL' },
      startsOn: { lte: new Date('2026-12-15T00:00:00Z') },
      contact: {
        is: {
          deletedAt: null,
          email: {
            equals: 'abeeha.daughter@example.test',
            mode: 'insensitive',
          },
        },
      },
    });
    expect(where.OR).toEqual([
      { endsOn: null },
      { endsOn: { gte: new Date('2026-12-15T00:00:00Z') } },
    ]);
  });

  it('no agreement: not authorised', async () => {
    const { prisma } = setup(null);
    expect(
      await hasPortalSharingAuthorisation(
        prisma as never,
        SU,
        'someone@example.test',
      ),
    ).toBe(false);
  });
});

describe('Portal sessions follow the Family Portal settings', () => {
  it('portal on: an open session works', async () => {
    const { service } = setup(
      { optionalFamilyPortalEnabled: true },
      { account: liveAccount() },
    );
    expect((await service.getAuthContextForJwt('acc-1'))?.accountKind).toBe(
      'service_user',
    );
  });

  it('portal off: open sessions are refused with the reason', async () => {
    const { service } = setup(
      { optionalFamilyPortalEnabled: false },
      { account: liveAccount() },
    );
    await expect(service.getAuthContextForJwt('acc-1')).rejects.toThrow(
      new UnauthorizedException(PORTAL_SWITCHED_OFF_MESSAGE),
    );
  });

  it('authorisation required and the agreement stopped: the session ends', async () => {
    const { service } = setup(
      {
        optionalFamilyPortalEnabled: true,
        optionalFamilySharingAuthRequired: true,
      },
      { account: liveAccount(), agreement: false },
    );
    await expect(service.getAuthContextForJwt('acc-1')).rejects.toThrow(
      new UnauthorizedException(PORTAL_NO_SHARING_AUTHORISATION_MESSAGE),
    );
  });
});

describe('Giving portal access follows the Family Portal settings', () => {
  it('portal off: access cannot be switched on, and nothing is saved', async () => {
    const { prisma, service } = setup({ optionalFamilyPortalEnabled: false });
    await expect(
      service.upsertAdmin('u-1', SU, {
        isEnabled: true,
        email: 'abeeha.daughter@example.test',
      }),
    ).rejects.toThrow(ForbiddenException);
    expect(prisma.serviceUserPortalAccount.create).not.toHaveBeenCalled();
  });

  it('portal off: access can still be switched off', async () => {
    const { prisma, service } = setup(
      { optionalFamilyPortalEnabled: false },
      {
        account: {
          ...liveAccount(),
          lastLoginAt: null,
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      },
    );
    await service.upsertAdmin('u-1', SU, { isEnabled: false });
    expect(prisma.serviceUserPortalAccount.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ isEnabled: false }) as unknown,
      }),
    );
  });

  it('authorisation required: refused for an email with no sharing agreement', async () => {
    const { prisma, service } = setup({
      optionalFamilySharingAuthRequired: true,
    });
    await expect(
      service.upsertAdmin('u-1', SU, {
        isEnabled: true,
        email: 'abeeha.daughter@example.test',
      }),
    ).rejects.toThrow(BadRequestException);
    expect(prisma.serviceUserPortalAccount.create).not.toHaveBeenCalled();
  });

  it("authorisation required: allowed for the person's own email", async () => {
    const { prisma, service } = setup({
      optionalFamilySharingAuthRequired: true,
    });
    await service.upsertAdmin('u-1', SU, {
      isEnabled: true,
      email: 'abeeha.person@example.test',
    });
    expect(prisma.serviceUserPortalAccount.create).toHaveBeenCalled();
  });
});

describe('Portal content follows the Family Portal sharing settings', () => {
  const visit = {
    id: 'v-1',
    visitName: 'Abeeha morning visit',
    scheduledStartDateTime: new Date('2026-12-14T08:00:00Z'),
    scheduledEndDateTime: null,
    actualStartDateTime: null,
    actualEndDateTime: null,
    status: 'COMPLETED',
    notes: 'Abeeha had breakfast.',
    allocations: [],
    scheduledJob: { allocations: [] },
  };
  const event = {
    id: 'e-1',
    status: 'GIVEN',
    statusCode: null,
    medication: { medicationName: 'Abeeha test medicine' },
    administeredBy: null,
    notGivenReason: null,
    scheduledDateTime: null,
    actualDateTime: new Date('2026-12-14T08:05:00Z'),
    createdAt: new Date('2026-12-14T08:05:00Z'),
    isPrn: false,
    round: null,
    schedule: null,
  };
  function portal(settings: Settings | null) {
    const prisma = {
      organisationGeneralSettings: {
        findFirst: jest.fn().mockResolvedValue(settings),
      },
      serviceUser: { findFirst: jest.fn().mockResolvedValue({ id: SU }) },
      scheduledVisit: { findMany: jest.fn().mockResolvedValue([visit]) },
      serviceUserMedication: { findMany: jest.fn().mockResolvedValue([]) },
      medicationAdministrationEvent: {
        findMany: jest.fn().mockResolvedValue([event]),
      },
    };
    return new ServiceUserPortalService(
      prisma as never,
      {} as never,
      {} as never,
    );
  }

  it('visit notes are shown when Recorded Notes is ticked, and left out when not', async () => {
    expect((await portal(null).getCompletedVisits(SU)).data[0].notes).toBe(
      'Abeeha had breakfast.',
    );
    const off = portal({
      optionalFamilyShareVisitInfo: { recordedNotes: false },
    });
    expect((await off.getCompletedVisits(SU)).data[0].notes).toBeNull();
  });

  it('medicines given are shown when Medications is ticked, and left out when not', async () => {
    const on = await portal(null).getMedications(SU);
    expect(on.data.medicinesGivenShared).toBe(true);
    expect(on.data.timeline).toHaveLength(1);
    const off = await portal({
      optionalFamilyShareVisitInfo: { medications: false },
    }).getMedications(SU);
    expect(off.data.medicinesGivenShared).toBe(false);
    expect(off.data.timeline).toEqual([]);
  });
});
