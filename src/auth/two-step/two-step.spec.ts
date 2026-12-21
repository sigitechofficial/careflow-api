import * as bcrypt from 'bcrypt';
import { Logger } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { AuthService } from '../auth.service';
import { SignInLockService } from '../sign-in-lock/sign-in-lock.service';
import { UsersService } from '../../users/users.service';
import { unlockAccountByEmail } from '../sign-in-lock/unlock-account';
import { afterOfficePasswordSet } from '../sign-in-lock/sign-in-protection.util';
import { SYSTEM_ROLE } from '../../common/auth/system-roles';
import { TwoStepService } from './two-step.service';
import { fakeTwoStepDb } from './two-step.testing';
import { fromBase32, matchTotp, toBase32, totpCode, totpStep } from './totp.util';
import { TWO_STEP_MANAGER_ROLES, maskEmail, twoStepApplies, twoStepMethods } from './two-step.util';

/** SEC-1: two-step sign-in for office users. */
describe('authenticator app codes (RFC 6238)', () => {
  const secret = toBase32(Buffer.from('12345678901234567890'));
  it.each([
    [59, '94287082'],
    [1111111109, '07081804'],
    [1111111111, '14050471'],
    [1234567890, '89005924'],
    [2000000000, '69279037'],
    [20000000000, '65353130'],
  ])('the standard’s test value at %i seconds', (seconds, code) => {
    expect(totpCode(secret, totpStep(new Date(seconds * 1000)), 8)).toBe(code);
  });

  it('allows one step either side, and nothing else', () => {
    const now = new Date(1234567890_000);
    const s = totpStep(now);
    for (const d of [-1, 0, 1]) expect(matchTotp(secret, totpCode(secret, s + d), now)).toBe(s + d);
    for (const d of [-2, 2]) expect(matchTotp(secret, totpCode(secret, s + d), now)).toBeNull();
    for (const bad of ['', '12345', '1234567', 'abcdef']) expect(matchTotp(secret, bad, now)).toBeNull();
    expect(fromBase32(secret).toString()).toBe('12345678901234567890');
  });
});

describe('who is asked, and how', () => {
  it('"admins and managers" are these built-in roles, by system key', () => {
    expect([...TWO_STEP_MANAGER_ROLES].sort()).toEqual(
      [SYSTEM_ROLE.SUPER_ADMIN, SYSTEM_ROLE.ADMIN, SYSTEM_ROLE.BRANCH_ADMIN, SYSTEM_ROLE.REGISTERED_MANAGER, SYSTEM_ROLE.MANAGER].sort(),
    );
    expect(twoStepApplies('ADMINS_AND_MANAGERS', ['MANAGER'], false)).toBe(true);
    expect(twoStepApplies('ADMINS_AND_MANAGERS', ['CARE_COORDINATOR'], false)).toBe(false);
    expect(twoStepApplies('ADMINS_AND_MANAGERS', ['CARE_COORDINATOR'], true)).toBe(true);
    expect(twoStepApplies('EVERYONE', [], false)).toBe(true);
    expect(twoStepApplies('OFF', ['SUPER_ADMIN'], true)).toBe(false);
  });

  it('switching codes by email off leaves the app, or setting one up', () => {
    expect(twoStepMethods({ emailCodes: true }, false)).toEqual(['EMAIL']);
    expect(twoStepMethods({ emailCodes: true }, true)).toEqual(['TOTP', 'EMAIL', 'RECOVERY']);
    expect(twoStepMethods({ emailCodes: false }, true)).toEqual(['TOTP', 'RECOVERY']);
    expect(twoStepMethods({ emailCodes: false }, false)).toEqual([]);
    expect(maskEmail('abeeha@example.test')).toBe('ab•••@example.test');
  });
});

const ID = '6f1c2d3e-4a5b-4c6d-8e9f-0a1b2c3d4e5f';
const PASSWORD = 'Right#12345';

function setup(settings: Record<string, unknown>, roleKey = 'MANAGER') {
  const logged: string[] = [];
  for (const m of ['log', 'warn', 'error', 'debug'] as const)
    jest.spyOn(Logger.prototype, m).mockImplementation((x: unknown) => void logged.push(String(x)));
  process.env.ADMIN_APP_URL ||= 'https://careflow.example.test';
  const user = {
    id: ID,
    email: 'abeeha@example.test',
    firstName: 'Abeeha',
    isActive: true,
    passwordHash: bcrypt.hashSync(PASSWORD, 4),
    userRoles: [{ role: { systemKey: roleKey, name: roleKey, rolePermissions: [] } }],
    userLocations: [],
  };
  const db = fakeTwoStepDb(user, settings);
  const audit = {
    getRequestMeta: () => ({ ipAddress: '2.2.2.2', userAgent: 'Mozilla/5.0 (Windows NT 10.0) Chrome/130' }),
    logAudit: jest.fn(async () => undefined),
    logSecurityEvent: jest.fn(async () => undefined),
    logFailedLogin: jest.fn(async () => undefined),
    logLogin: jest.fn(async () => undefined),
  };
  const mail = { send: jest.fn(async (_m: { text: string; subject: string; kind: string }) => ({ messageId: '1', mode: 'log' })) };
  const lock = new SignInLockService(db, audit as never, mail as never);
  const users = new UsersService(db, audit as never);
  const twoStep = new TwoStepService(db, audit as never, mail as never, lock, users);
  const start = jest.fn(async () => ({ signedOut: 0 }));
  const auth = new AuthService(
    { findActiveByEmail: async () => user, findById: async () => user } as never,
    new JwtService({ secret: 'x' }),
    { get: (k: string) => (k.includes('EXPIRES') ? '7d' : 'secret') } as never,
    audit as never,
    {} as never,
    {} as never,
    db,
    mail as never,
    { newSessionId: () => 'sid', start } as never,
    lock,
    twoStep,
  );
  const req = {} as never;
  const login = async (trustedDevice?: string) =>
    (await auth.login({ email: user.email, password: PASSWORD, trustedDevice }, req)).data as Record<string, any>;
  const verify = async (challengeId: string, method: string, code: string, rememberDevice = false) =>
    (await auth.verifySignInCode({ challengeId, method, code, rememberDevice } as never, req)).data as Record<string, any>;
  const emailed = () => (mail.send.mock.calls.filter(([m]) => m.kind === 'sign-in-codes').at(-1)![0].text.match(/\b\d{6}\b/) ?? [])[0]!;
  const app = async () => {
    const { setUpKey } = await twoStep.beginSetUp(ID, { currentPassword: PASSWORD }, {});
    const { recoveryCodes } = await twoStep.confirmSetUp(ID, totpCode(setUpKey, totpStep(new Date()) - 1), {});
    return { setUpKey, recoveryCodes, code: (d = 0) => totpCode(setUpKey, totpStep(new Date()) + d) };
  };
  return { db, audit, mail, lock, twoStep, auth, users, user, start, login, verify, emailed, app, logged, req };
}
const ON = { twoStepMode: 'ADMINS_AND_MANAGERS', twoStepEmailCodes: true, twoStepTrustedDeviceDays: 14 };

describe('signing in', () => {
  it('switched off (the default), or not for this person: a password is enough, as before', async () => {
    for (const s of [setup({}), setup(ON, 'CARE_COORDINATOR')]) {
      expect((await s.login()).accessToken).toBeTruthy();
      expect(s.db.signInChallenge.rows).toHaveLength(0);
    }
  });

  it('a right password gives no tokens until the emailed code is entered, once', async () => {
    const s = setup(ON);
    const step = await s.login();
    expect(step).toMatchObject({ step: 'SECOND_FACTOR', methods: ['EMAIL'], emailHint: 'ab•••@example.test' });
    expect(step.accessToken).toBeUndefined();
    expect(s.start).not.toHaveBeenCalled();
    await s.twoStep.sendEmailCode(step.challengeId);
    const code = s.emailed();
    expect((await s.verify(step.challengeId, 'EMAIL', code)).accessToken).toBeTruthy();
    await expect(s.verify(step.challengeId, 'EMAIL', code)).rejects.toMatchObject({ status: 401 });
    expect(s.start).toHaveBeenCalledTimes(1);
  });

  it('never logs, audits or puts in a subject a code, secret or recovery code', async () => {
    const s = setup(ON);
    const a = await s.app();
    const step = await s.login();
    await s.twoStep.sendEmailCode(step.challengeId);
    const code = s.emailed();
    await s.verify(step.challengeId, 'EMAIL', code);
    const kept = JSON.stringify([s.logged, s.audit.logAudit.mock.calls, s.audit.logSecurityEvent.mock.calls, s.mail.send.mock.calls.map(([m]) => m.subject), s.db.userTwoStep.rows, s.db.signInChallenge.rows]);
    for (const secret of [code, a.setUpKey, ...a.recoveryCodes]) expect(kept).not.toContain(secret);
    expect(s.mail.send).toHaveBeenCalledWith(expect.objectContaining({ secretBody: true, skipBcc: true }));
  });

  it('wrong codes count towards the lockout: the fifth locks the account', async () => {
    const s = setup(ON);
    const step = await s.login();
    for (let i = 0; i < 4; i++) await expect(s.verify(step.challengeId, 'EMAIL', '000000')).rejects.toMatchObject({ status: 401 });
    await expect(s.verify(step.challengeId, 'EMAIL', '000000')).rejects.toMatchObject({ status: 423 });
    await expect(s.login()).rejects.toMatchObject({ status: 423 });
  });

  it('a right password alone doesn’t clear the count of wrong codes', async () => {
    const s = setup(ON);
    for (let i = 0; i < 4; i++) {
      const step = await s.login();
      await expect(s.verify(step.challengeId, 'EMAIL', '000000')).rejects.toMatchObject({ status: 401 });
    }
    const step = await s.login();
    await expect(s.verify(step.challengeId, 'EMAIL', '000000')).rejects.toMatchObject({ status: 423 });
  });

  it('a step that ran out is refused, and only 3 codes are emailed for one sign-in', async () => {
    const s = setup(ON);
    const step = await s.login();
    for (let i = 0; i < 3; i++) await s.twoStep.sendEmailCode(step.challengeId);
    await expect(s.twoStep.sendEmailCode(step.challengeId)).rejects.toMatchObject({ status: 429 });
    s.db.signInChallenge.rows[0].expiresAt = new Date(Date.now() - 1);
    await expect(s.verify(step.challengeId, 'EMAIL', s.emailed())).rejects.toMatchObject({ status: 401 });
  });

  it('an authenticator code works once; a recovery code works once', async () => {
    const s = setup(ON);
    const a = await s.app();
    const first = await s.login();
    expect(first.methods).toEqual(['TOTP', 'EMAIL', 'RECOVERY']);
    const code = a.code();
    expect((await s.verify(first.challengeId, 'TOTP', code)).accessToken).toBeTruthy();
    const second = await s.login();
    await expect(s.verify(second.challengeId, 'TOTP', code)).rejects.toMatchObject({ status: 401 });
    expect((await s.verify(second.challengeId, 'RECOVERY', a.recoveryCodes[0].toLowerCase())).accessToken).toBeTruthy();
    const third = await s.login();
    await expect(s.verify(third.challengeId, 'RECOVERY', a.recoveryCodes[0])).rejects.toMatchObject({ status: 401 });
    expect((await s.twoStep.status(ID)).recoveryCodesLeft).toBe(9);
  });

  it('codes by email off: set up an authenticator app first, then signed in with recovery codes shown once', async () => {
    const s = setup({ ...ON, twoStepEmailCodes: false });
    const step = await s.login();
    expect(step).toMatchObject({ step: 'SECOND_FACTOR_ENROL', methods: [] });
    await expect(s.twoStep.sendEmailCode(step.challengeId)).rejects.toMatchObject({ status: 401 });
    const { setUpKey } = await s.twoStep.beginEnrolAtSignIn(step.challengeId);
    const confirm = (code: string) => s.auth.confirmEnrolAtSignIn({ challengeId: step.challengeId, code }, s.req);
    await expect(confirm('000000')).rejects.toMatchObject({ status: 400 });
    const done = await confirm(totpCode(setUpKey, totpStep(new Date())));
    expect(done.data.accessToken).toBeTruthy();
    expect(done.data.recoveryCodes).toHaveLength(10);
    expect((await s.login()).methods).toEqual(['TOTP', 'RECOVERY']);
  });
});

describe('trusted devices', () => {
  it('skip the code for the days in the setting, on that account only, and a new password forgets them', async () => {
    const s = setup(ON);
    const step = await s.login();
    await s.twoStep.sendEmailCode(step.challengeId);
    const { trustedDevice } = await s.verify(step.challengeId, 'EMAIL', s.emailed(), true);
    expect((await s.login(trustedDevice.token)).accessToken).toBeTruthy();
    expect((await s.login('something-else')).step).toBe('SECOND_FACTOR');
    expect((await s.twoStep.status(ID)).trustedDevices).toEqual([expect.objectContaining({ name: 'Chrome on Windows' })]);
    // The office makes the setting shorter: a device trusted 8 days ago no longer counts.
    s.db.trustedDevice.rows[0].createdAt = new Date(Date.now() - 8 * 86_400_000);
    s.db.settings.twoStepTrustedDeviceDays = 7;
    expect((await s.login(trustedDevice.token)).step).toBe('SECOND_FACTOR');
    s.db.settings.twoStepTrustedDeviceDays = 14;
    await afterOfficePasswordSet(s.db, ID);
    expect((await s.login(trustedDevice.token)).step).toBe('SECOND_FACTOR');
  });

  it('0 days: never remembered', async () => {
    const s = setup({ ...ON, twoStepTrustedDeviceDays: 0 });
    const step = await s.login();
    await s.twoStep.sendEmailCode(step.challengeId);
    expect((await s.verify(step.challengeId, 'EMAIL', s.emailed(), true)).trustedDevice).toBeNull();
  });
});

describe('the server command with --lost-phone', () => {
  it('resets two-step sign-in for the only Super Admin, and is refused for anyone else', async () => {
    const s = setup(ON, 'SUPER_ADMIN');
    await s.app();
    const create = jest.fn(async () => undefined);
    s.db.auditLog = { create };
    s.db.user.findMany = async () => [{ id: ID }, { id: 'another' }];
    s.db.user.findFirst = async () => s.user;
    const run = () => unlockAccountByEmail(s.db, s.user.email, 'Abeeha', { lostPhone: true });
    expect((await run()).twoStep).toBe('REFUSED');
    expect(s.db.userTwoStep.rows).toHaveLength(1);
    s.db.user.findMany = async () => [{ id: ID }];
    expect((await run()).twoStep).toBe('RESET');
    expect(s.db.userTwoStep.rows).toHaveLength(0);
    expect(create).toHaveBeenCalledTimes(1);
    expect(create).toHaveBeenCalledWith({ data: expect.objectContaining({ action: 'two_step_reset', metadata: { route: 'server-command', operator: 'Abeeha' } }) });
  });
});

describe('the person’s own page, and the office', () => {
  it('replacing the app needs the password and a code from the old one', async () => {
    const s = setup(ON);
    await expect(s.twoStep.beginSetUp(ID, { currentPassword: 'no' }, {})).rejects.toMatchObject({ status: 400 });
    const a = await s.app();
    await expect(s.twoStep.beginSetUp(ID, { currentPassword: PASSWORD }, {})).rejects.toMatchObject({ status: 400 });
    await s.twoStep.beginSetUp(ID, { currentPassword: PASSWORD, code: a.code() }, {});
    // Until the new one is confirmed, the old one still works.
    expect((await s.login()).methods).toContain('TOTP');
    const fresh = await s.twoStep.replaceRecoveryCodes(ID, { currentPassword: PASSWORD, code: a.recoveryCodes[0] }, {});
    const step = await s.login();
    await expect(s.verify(step.challengeId, 'RECOVERY', a.recoveryCodes[1])).rejects.toMatchObject({ status: 401 });
    expect((await s.verify(step.challengeId, 'RECOVERY', fresh.recoveryCodes[0])).accessToken).toBeTruthy();
  });

  it('the office resets someone else’s, audited and emailed; never their own; a Super Admin’s needs a Super Admin', async () => {
    const s = setup(ON);
    await s.app();
    const admin = { id: 'admin', roleKeys: ['ADMIN'], permissions: [], assignedLocationIds: null } as never;
    await expect(s.twoStep.officeReset({ id: ID, roleKeys: ['SUPER_ADMIN'], permissions: [] } as never, ID, {})).rejects.toMatchObject({ status: 403 });
    expect((await s.twoStep.officeReset(admin, ID, {})).data.wasReset).toBe(true);
    expect(s.db.userTwoStep.rows).toHaveLength(0);
    expect(s.audit.logAudit).toHaveBeenCalledWith(expect.objectContaining({ userId: 'admin', action: 'two_step_reset', recordId: ID }));
    await new Promise((r) => setImmediate(r));
    expect(s.mail.send).toHaveBeenCalledWith(expect.objectContaining({ subject: 'Your two-step sign-in was reset' }));
    expect((await s.login()).methods).toEqual(['EMAIL']);

    const boss = setup(ON, 'SUPER_ADMIN');
    await boss.app();
    await expect(boss.twoStep.officeReset(admin, ID, {})).rejects.toMatchObject({ status: 403 });
    expect(boss.db.userTwoStep.rows).toHaveLength(1);
  });
});
