import { OrganisationGeneralSettingsService } from './organisation-general-settings.service';
import { parseOrganisationSignInSecuritySettings } from './sign-in-security-settings.util';

/** SEC-1: General settings › Sign-in security. */
const existing = {
  id: '00000000-0000-4000-8000-000000000002',
  domCheckInGpsEnabled: true,
  signInLockEnabled: true,
  signInLockAfterAttempts: 5,
  signInLockMinutes: 15,
  signInLockEmailPerson: true,
  twoStepMode: 'OFF',
  twoStepEmailCodes: true,
  twoStepTrustedDeviceDays: 14,
  updatedAt: new Date(),
};
const EDITOR = { id: 'a', roles: ['Admin'], roleKeys: ['ADMIN'], permissions: ['settings.general.update'] };

function setup(mailReady = true) {
  const prisma = {
    organisationGeneralSettings: {
      findUnique: jest.fn(async () => existing),
      update: jest.fn(async ({ data }: { data: Record<string, unknown> }) => ({ ...existing, ...data })),
    },
    scheduleArea: { findMany: jest.fn(async () => []) },
    $transaction: jest.fn(),
  };
  prisma.$transaction.mockImplementation(async (fn: (tx: typeof prisma) => unknown) => fn(prisma));
  const audit = { logAudit: jest.fn(async () => ({})) };
  const service = new OrganisationGeneralSettingsService(prisma as never, audit as never, { isConfigured: () => mailReady } as never);
  return { prisma, audit, service };
}

describe('sign-in security settings', () => {
  it('starts with the lockout on (5 tries, 15 minutes) and two-step sign-in off', () => {
    expect(parseOrganisationSignInSecuritySettings({})).toEqual({
      lockEnabled: true,
      lockAfterAttempts: 5,
      lockMinutes: 15,
      lockEmailPerson: true,
      twoStepMode: 'OFF',
      twoStepEmailCodes: true,
      twoStepTrustedDeviceDays: 14,
    });
  });

  it('only someone who can edit General settings can change them, and the change is audited', async () => {
    const { service, prisma, audit } = setup();
    await expect(service.update({ id: 'l', roles: [], permissions: ['lookups.manage'] }, { signInLockEnabled: false })).rejects.toMatchObject({ status: 403 });
    expect(prisma.organisationGeneralSettings.update).not.toHaveBeenCalled();
    await service.update(EDITOR, { twoStepMode: 'ADMINS_AND_MANAGERS' });
    expect(audit.logAudit).toHaveBeenCalledWith(
      expect.objectContaining({ oldValues: { twoStepMode: 'OFF' }, newValues: { twoStepMode: 'ADMINS_AND_MANAGERS' } }),
    );
  });

  it('can’t be switched on when the codes could never arrive, or nothing could be encrypted', async () => {
    const { service } = setup(false);
    await expect(service.update(EDITOR, { twoStepMode: 'EVERYONE' })).rejects.toMatchObject({ status: 400 });
    await service.update(EDITOR, { twoStepMode: 'EVERYONE', twoStepEmailCodes: false });
    const { NODE_ENV, FIELD_ENCRYPTION_KEY } = process.env;
    process.env.NODE_ENV = 'production';
    delete process.env.FIELD_ENCRYPTION_KEY;
    try {
      await expect(setup().service.update(EDITOR, { twoStepMode: 'EVERYONE' })).rejects.toMatchObject({ status: 400 });
    } finally {
      process.env.NODE_ENV = NODE_ENV;
      if (FIELD_ENCRYPTION_KEY !== undefined) process.env.FIELD_ENCRYPTION_KEY = FIELD_ENCRYPTION_KEY;
    }
  });
});
