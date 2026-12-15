import {
  CARER_WEB_LOGIN_CODE,
  CARER_WEB_LOGIN_MESSAGE,
  CarerWebLoginService,
  endCarerWebSignIns,
  isCarerOnly,
  isUserCarerOnly,
} from './carer-web-login';

/** SET-2: General settings › Service management › Prevent carer web login. */
const roleRows = [
  { userId: 'u-carer', role: { systemKey: 'CARER_DOMESTIC' } },
  { userId: 'u-senior', role: { systemKey: 'SENIOR_CARER_NURSE' } },
  { userId: 'u-senior', role: { systemKey: 'CARER_DOMESTIC' } },
  { userId: 'u-carer-coordinator', role: { systemKey: 'CARER_DOMESTIC' } },
  { userId: 'u-carer-coordinator', role: { systemKey: 'CARE_COORDINATOR' } },
  { userId: 'u-carer-custom', role: { systemKey: 'CARER_DOMESTIC' } },
  { userId: 'u-carer-custom', role: { systemKey: null } },
];

function db(prevent: boolean | null) {
  return {
    organisationGeneralSettings: {
      findFirst: jest
        .fn()
        .mockResolvedValue(
          prevent === null ? null : { preventCarerWebLogin: prevent },
        ),
    },
    userRole: {
      findMany: jest.fn(({ where }: { where: { userId?: string } }) =>
        Promise.resolve(
          roleRows.filter((r) => !where.userId || r.userId === where.userId),
        ),
      ),
    },
    authSession: { updateMany: jest.fn().mockResolvedValue({ count: 2 }) },
  };
}

describe('Prevent carer web login', () => {
  it('carer-only means every active role is a carer role (custom roles count as other)', () => {
    expect(
      isCarerOnly({ roles: ['Carer/Domestic'], roleKeys: ['CARER_DOMESTIC'] }),
    ).toBe(true);
    expect(
      isCarerOnly({
        roles: ['Senior Carer/Nurse', 'Carer/Domestic'],
        roleKeys: ['SENIOR_CARER_NURSE', 'CARER_DOMESTIC'],
      }),
    ).toBe(true);
    expect(
      isCarerOnly({
        roles: ['Carer/Domestic', 'Care Coordinator'],
        roleKeys: ['CARER_DOMESTIC', 'CARE_COORDINATOR'],
      }),
    ).toBe(false);
    expect(
      isCarerOnly({
        roles: ['Carer/Domestic', 'Abeeha custom'],
        roleKeys: ['CARER_DOMESTIC'],
      }),
    ).toBe(false);
    expect(isCarerOnly({ roles: [], roleKeys: [] })).toBe(false);
  });

  it('by user id, from their active roles', async () => {
    const d = db(true);
    expect(await isUserCarerOnly(d, 'u-carer')).toBe(true);
    expect(await isUserCarerOnly(d, 'u-senior')).toBe(true);
    expect(await isUserCarerOnly(d, 'u-carer-coordinator')).toBe(false);
    expect(await isUserCarerOnly(d, 'u-carer-custom')).toBe(false);
  });

  it('on: a carer-only request is refused with the reason; others carry on', async () => {
    const svc = new CarerWebLoginService(db(true) as never);
    await expect(
      svc.assertWebRequestAllowed({
        roles: ['Carer/Domestic'],
        roleKeys: ['CARER_DOMESTIC'],
      }),
    ).rejects.toMatchObject({
      response: {
        statusCode: 401,
        code: CARER_WEB_LOGIN_CODE,
        message: CARER_WEB_LOGIN_MESSAGE,
      },
    });
    await expect(
      svc.assertWebRequestAllowed({
        roles: ['Manager'],
        roleKeys: ['MANAGER'],
      }),
    ).resolves.toBeUndefined();
  });

  it('off (or no settings row): carers can use the website', async () => {
    for (const v of [false, null]) {
      const svc = new CarerWebLoginService(db(v) as never);
      await expect(
        svc.assertWebRequestAllowed({
          roles: ['Carer/Domestic'],
          roleKeys: ['CARER_DOMESTIC'],
        }),
      ).resolves.toBeUndefined();
    }
  });

  it('switching on ends the website sign-ins of carer-only logins only', async () => {
    const d = db(true);
    expect(await endCarerWebSignIns(d)).toBe(2);
    const [[{ where, data }]] = d.authSession.updateMany.mock.calls as [
      [{ where: { accountId: { in: string[] } }; data: object }],
    ];
    expect(where.accountId.in.sort()).toEqual(['u-carer', 'u-senior']);
    expect(where).toMatchObject({ kind: 'USER', revokedAt: null });
    expect(data).toMatchObject({ revokedReason: 'CARER_WEB_LOGIN_OFF' });
  });
});
