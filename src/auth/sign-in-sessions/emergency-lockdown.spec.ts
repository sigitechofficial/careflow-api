import {
  countLockdownWebUsers,
  DEFAULT_LOCKDOWN_WEB_ROLES,
  EmergencyLockdownService,
  endSignInsForLockdown,
  isLockdownWebExempt,
  LOCKDOWN_APP_MESSAGE,
  LOCKDOWN_CODE,
  LOCKDOWN_WEB_MESSAGE,
  loadLockdown,
  parseLockdownWebRoles,
} from './emergency-lockdown';

const ADMINS = DEFAULT_LOCKDOWN_WEB_ROLES;

/** SET-2: General settings › Critical information › Emergency lockdown. */
function db(
  settings: {
    criticalLockdownWebAccess?: boolean;
    criticalLockdownCareAppAccess?: boolean;
    criticalLockdownWebRoles?: string[];
  } | null,
  exemptUserIds: string[] = [],
) {
  return {
    organisationGeneralSettings: {
      findFirst: jest.fn().mockResolvedValue(settings),
    },
    userRole: {
      findMany: jest.fn(({ where }: { where: { userId?: string } }) =>
        Promise.resolve(
          exemptUserIds
            .filter((id) => !where.userId || where.userId === id)
            .map((userId) => ({ userId })),
        ),
      ),
    },
    authSession: { updateMany: jest.fn().mockResolvedValue({ count: 3 }) },
  };
}

async function rejection(p: Promise<unknown>) {
  try {
    await p;
  } catch (e) {
    return (
      e as { getStatus: () => number; getResponse: () => unknown }
    ).getResponse();
  }
  throw new Error('expected a refusal');
}

describe('Emergency lockdown', () => {
  it('no settings row: both switches off', async () => {
    expect(await loadLockdown(db(null))).toEqual({
      web: false,
      app: false,
      webRoles: ['SUPER_ADMIN', 'ADMIN'],
    });
  });

  it('by default Super Admins and Admins are exempt from the web lockdown; other roles are not', () => {
    expect(isLockdownWebExempt({ roleKeys: ['SUPER_ADMIN'] }, ADMINS)).toBe(
      true,
    );
    expect(isLockdownWebExempt({ roleKeys: ['ADMIN'] }, ADMINS)).toBe(true);
    expect(
      isLockdownWebExempt(
        { roleKeys: ['MANAGER', 'CARE_COORDINATOR'] },
        ADMINS,
      ),
    ).toBe(false);
    expect(isLockdownWebExempt({ roleKeys: [] }, ADMINS)).toBe(false);
  });

  it('Roles that can sign in during a lockdown: the saved list decides, built-in roles only', async () => {
    expect(
      parseLockdownWebRoles(['MANAGER', 'Abeeha custom', 'MANAGER']),
    ).toEqual(['MANAGER']);
    expect(parseLockdownWebRoles(null)).toEqual(['SUPER_ADMIN', 'ADMIN']);
    const svc = new EmergencyLockdownService(
      db({
        criticalLockdownWebAccess: true,
        criticalLockdownWebRoles: ['MANAGER'],
      }) as never,
    );
    await expect(
      svc.assertWebRequestAllowed({ roleKeys: ['MANAGER'] }),
    ).resolves.toBeUndefined();
    await expect(
      svc.assertWebRequestAllowed({ roleKeys: ['ADMIN'] }),
    ).rejects.toThrow(LOCKDOWN_WEB_MESSAGE);
  });

  it('counts active people holding the roles (none chosen: nobody)', async () => {
    const count = jest.fn<Promise<number>, [unknown]>().mockResolvedValue(2);
    expect(await countLockdownWebUsers({ user: { count } }, ['MANAGER'])).toBe(
      2,
    );
    expect(count.mock.calls[0][0]).toMatchObject({
      where: {
        deletedAt: null,
        isActive: true,
        userRoles: { some: { role: { systemKey: { in: ['MANAGER'] } } } },
      },
    });
    expect(await countLockdownWebUsers({ user: { count } }, [])).toBe(0);
  });

  it('web on: a manager is refused (sign-in and requests) with the reason; an Admin carries on', async () => {
    const svc = new EmergencyLockdownService(
      db({ criticalLockdownWebAccess: true }, ['u-admin']) as never,
    );
    expect(await rejection(svc.assertWebSignInAllowed('u-manager'))).toEqual({
      statusCode: 401,
      code: LOCKDOWN_CODE,
      message: LOCKDOWN_WEB_MESSAGE,
    });
    await expect(
      svc.assertWebSignInAllowed('u-admin'),
    ).resolves.toBeUndefined();
    await expect(
      svc.assertWebRequestAllowed({ roleKeys: ['MANAGER'] }),
    ).rejects.toThrow(LOCKDOWN_WEB_MESSAGE);
    await expect(
      svc.assertWebRequestAllowed({ roleKeys: ['SUPER_ADMIN'] }),
    ).resolves.toBeUndefined();
    // The app is not locked by the web switch.
    await expect(svc.assertAppAllowed()).resolves.toBeUndefined();
  });

  it('app on: every app sign-in and request is refused; the website is not affected', async () => {
    const svc = new EmergencyLockdownService(
      db({ criticalLockdownCareAppAccess: true }) as never,
    );
    expect(await rejection(svc.assertAppAllowed())).toEqual({
      statusCode: 401,
      code: LOCKDOWN_CODE,
      message: LOCKDOWN_APP_MESSAGE,
    });
    await expect(
      svc.assertWebRequestAllowed({ roleKeys: ['MANAGER'] }),
    ).resolves.toBeUndefined();
  });

  it('the switches are read at most every few seconds', async () => {
    const d = db({ criticalLockdownWebAccess: false });
    const svc = new EmergencyLockdownService(d as never);
    await svc.state();
    await svc.state();
    expect(d.organisationGeneralSettings.findFirst).toHaveBeenCalledTimes(1);
  });

  it('switching web on ends the website sign-ins of everyone but the exempt; app on ends every app sign-in', async () => {
    const d = db(null, ['u-admin', 'u-super']);
    expect(
      await endSignInsForLockdown(d, { web: true, app: true }, ADMINS),
    ).toEqual({
      web: 3,
      app: 3,
    });
    const calls = d.authSession.updateMany.mock.calls as [
      [{ where: Record<string, unknown>; data: Record<string, unknown> }],
    ];
    expect(calls[0][0].where).toEqual({
      kind: 'USER',
      revokedAt: null,
      accountId: { notIn: ['u-admin', 'u-super'] },
    });
    expect(calls[0][0].data).toMatchObject({
      revokedReason: 'EMERGENCY_LOCKDOWN',
    });
    expect(
      (calls as unknown as Array<[{ where: unknown }]>)[1][0].where,
    ).toEqual({ kind: 'EMPLOYEE_APP', revokedAt: null });
  });

  it('nothing switched on: no sign-in is ended', async () => {
    const d = db(null);
    expect(
      await endSignInsForLockdown(d, { web: false, app: false }, ADMINS),
    ).toEqual({
      web: 0,
      app: 0,
    });
    expect(d.authSession.updateMany).not.toHaveBeenCalled();
  });
});
