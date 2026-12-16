import * as bcrypt from 'bcrypt';
import { HttpException, Logger, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { AuthService } from '../auth.service';
import { UsersService } from '../../users/users.service';
import { TemporaryInspectorsService } from '../../temporary-inspectors/temporary-inspectors.service';
import { SignInLockService } from './sign-in-lock.service';
import { fakeSignInLockDb, fakeTwoStep } from './sign-in-lock.testing';
import { accountLockedException, formatUnlockTime, nextLockState } from './sign-in-lock.util';
import { unlockAccountByEmail } from './unlock-account';
import { buildAccountLockedEmail } from './account-security-emails.content';

/** SEC-1: an office account or inspector login is locked after too many failed sign-ins in a row. */
const ID = '6f1c2d3e-4a5b-4c6d-8e9f-0a1b2c3d4e5f';
const limit = { afterAttempts: 5, minutes: 15 };
const at = (min: number) => new Date(Date.UTC(2026, 11, 16, 10, min));

describe('nextLockState', () => {
  it('locks on the fifth failure in a row, for 15 minutes', () => {
    let state = null as ReturnType<typeof nextLockState>['state'] | null;
    for (let i = 0; i < 4; i++) {
      const r = nextLockState(state, at(i), limit);
      expect(r.justLocked).toBe(false);
      state = r.state;
    }
    const fifth = nextLockState(state, at(4), limit);
    expect(fifth.justLocked).toBe(true);
    expect(fifth.state).toMatchObject({ failedCount: 5, lockedUntil: at(19) });
    // Already locked: nothing more is counted and the lock isn't made longer.
    expect(nextLockState(fifth.state, at(10), limit)).toEqual({ state: fifth.state, justLocked: false });
    // After it runs out, counting starts again.
    expect(nextLockState(fifth.state, at(20), limit).state).toMatchObject({ failedCount: 1, lockedUntil: null });
  });

  it('forgets failures older than the lock time', () => {
    const old = { failedCount: 4, firstFailedAt: at(0), lockedUntil: null };
    expect(nextLockState(old, at(14), limit).justLocked).toBe(true);
    expect(nextLockState(old, at(15), limit).state.failedCount).toBe(1);
  });
});

describe('what the person is told', () => {
  it('423 with the unlock time in the organisation’s time zone', () => {
    const until = new Date(Date.UTC(2027, 5, 1, 13, 32));
    const e = accountLockedException('USER', until, 'Europe/London');
    expect(e.getStatus()).toBe(423);
    expect(e.getResponse()).toMatchObject({ code: 'ACCOUNT_LOCKED', unlocksAt: until.toISOString() });
    expect(formatUnlockTime(until, 'Europe/London', until)).toBe('14:32');
    expect(formatUnlockTime(until, 'Europe/London', at(0))).toBe('14:32 on 1 June');
  });

  it('the email has no link of any kind for a password', () => {
    const email = buildAccountLockedEmail({
      firstName: 'Abeeha',
      email: 'abeeha@example.test',
      failedCount: 5,
      lockedAt: '10:04',
      unlocksAt: '10:19',
      branding: { organisation: 'Care Co' } as never,
    });
    expect(email.text).toContain('locked at 10:04 after 5 failed sign-ins');
    expect(email.text).not.toMatch(/http|reset/i);
    expect(email.html).not.toMatch(/reset-password|href=/i);
  });
});

function setup(settings: Record<string, unknown> | null = null) {
  jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  const db = fakeSignInLockDb(settings);
  const audit = {
    getRequestMeta: () => ({ ipAddress: '2.2.2.2', userAgent: 'jest' }),
    logAudit: jest.fn(async () => undefined),
    logSecurityEvent: jest.fn(async () => undefined),
    logFailedLogin: jest.fn(async () => undefined),
    logLogin: jest.fn(async () => undefined),
  };
  const lock = new SignInLockService(db, audit as never, { send: jest.fn() } as never);
  return { db, audit, lock };
}

describe('office sign-in', () => {
  const user = { id: ID, email: 'abeeha@example.test', firstName: 'Abeeha', passwordHash: bcrypt.hashSync('Right#1', 4) };
  function withAuth(settings: Record<string, unknown> | null = null) {
    const s = setup(settings);
    const start = jest.fn(async () => ({ signedOut: 0 }));
    const auth = new AuthService(
      {
        findActiveByEmail: async (e: string) => (e === user.email ? user : null),
        findByEmail: async () => null,
      } as never,
      new JwtService({ secret: 'x' }),
      { get: (k: string) => (k.includes('EXPIRES') ? '7d' : 'secret') } as never,
      s.audit as never,
      {} as never,
      {} as never,
      s.db,
      {} as never,
      { newSessionId: () => 'sid', start } as never,
      s.lock,
      fakeTwoStep() as never,
    );
    const login = (password: string, email = user.email) => auth.login({ email, password }, {} as never);
    return { ...s, login, start };
  }
  const status = (p: Promise<unknown>) => p.then(() => 200, (e: HttpException) => e.getStatus());

  it('the fifth wrong password locks it; then even the right one is refused, and it is audited once', async () => {
    const { login, db, audit, start } = withAuth();
    for (let i = 0; i < 4; i++) expect(await status(login('no'))).toBe(401);
    expect(await status(login('no'))).toBe(423);
    expect(await status(login('Right#1'))).toBe(423);
    expect(start).not.toHaveBeenCalled();
    expect(audit.logAudit).toHaveBeenCalledTimes(1);
    expect(audit.logAudit).toHaveBeenCalledWith(expect.objectContaining({ action: 'account_locked', recordId: ID }));
    expect(audit.logFailedLogin).toHaveBeenLastCalledWith(expect.objectContaining({ reason: 'account_locked' }));
    db.rows[0].lockedUntil = new Date(Date.now() - 1);
    expect(await status(login('Right#1'))).toBe(200);
    expect(db.rows).toHaveLength(0);
  });

  it('a right password clears the count', async () => {
    const { login, db } = withAuth();
    for (let i = 0; i < 4; i++) await status(login('no'));
    expect(await status(login('Right#1'))).toBe(200);
    expect(db.rows).toHaveLength(0);
    expect(await status(login('no'))).toBe(401);
  });

  it('an unknown email is never counted', async () => {
    const { login, db } = withAuth();
    for (let i = 0; i < 6; i++) expect(await status(login('no', 'nobody@example.test'))).toBe(401);
    expect(db.rows).toHaveLength(0);
  });

  it('follows the settings: switched off, or another number', async () => {
    const off = withAuth({ signInLockEnabled: false });
    for (let i = 0; i < 8; i++) expect(await status(off.login('no'))).toBe(401);
    const three = withAuth({ signInLockAfterAttempts: 3, signInLockMinutes: 60 });
    await status(three.login('no'));
    await status(three.login('no'));
    expect(await status(three.login('no'))).toBe(423);
    expect(three.db.rows[0].lockedUntil.getTime() - Date.now()).toBeGreaterThan(59 * 60_000);
  });

  it('wrong two-step codes stay limited while the password lockout is off', async () => {
    const { lock } = setup({ signInLockEnabled: false });
    const account = { kind: 'USER' as const, id: ID };
    for (let i = 0; i < 9; i++) expect(await lock.recordFailure(account, {}, 'CODE')).toBeNull();
    expect(await lock.recordFailure(account, {}, 'CODE')).toBeInstanceOf(Date);
  });

  it('a right password that arrives as guesses lock the account is refused too', async () => {
    const { login, lock, start } = withAuth();
    jest.spyOn(lock, 'clearAfterSignIn').mockResolvedValue(new Date(Date.now() + 60_000));
    expect(await status(login('Right#1'))).toBe(423);
    expect(start).not.toHaveBeenCalled();
  });
});

describe('temporary inspector sign-in', () => {
  it('is locked by the same rule', async () => {
    const s = setup({ signInLockAfterAttempts: 3 });
    const auth = new AuthService(
      {} as never,
      {} as never,
      {} as never,
      s.audit as never,
      {
        isInspectorLoginAllowed: async () => true,
        findByUsernameForLogin: async () => ({ id: ID, username: 'abeeha.inspector' }),
        assertLoginable: () => undefined,
        verifyPassword: async () => false,
      } as never,
      {} as never,
      s.db,
      {} as never,
      {} as never,
      s.lock,
      fakeTwoStep() as never,
    );
    const go = () => auth.temporaryInspectorLogin({ username: 'abeeha.inspector', password: 'no' } as never, {} as never);
    await expect(go()).rejects.toBeInstanceOf(UnauthorizedException);
    await expect(go()).rejects.toBeInstanceOf(UnauthorizedException);
    await expect(go()).rejects.toMatchObject({ status: 423 });
    await expect(go()).rejects.toMatchObject({ status: 423 });
    expect(s.db.rows[0].accountKind).toBe('TEMPORARY_INSPECTOR');
  });
});

describe('unlocking', () => {
  const locked = (db: ReturnType<typeof fakeSignInLockDb>, accountKind = 'USER') =>
    db.rows.push({ accountKind, accountId: ID, failedCount: 5, firstFailedAt: new Date(), lockedUntil: new Date(Date.now() + 600_000) });
  const target = (roleKey: string) => ({
    id: ID,
    email: 'abeeha@example.test',
    userRoles: [{ role: { name: roleKey, systemKey: roleKey, rolePermissions: [] } }],
    userLocations: [],
  });

  it('another office user can, and it is audited; nobody can unlock themselves', async () => {
    const { db, audit } = setup();
    db.user = { findFirst: async () => target('MANAGER') };
    const users = new UsersService(db, audit as never);
    locked(db);
    const admin = { id: 'admin', roleKeys: ['ADMIN'], permissions: [], assignedLocationIds: null } as never;
    await expect(users.unlockSignIn({ id: ID, roleKeys: ['SUPER_ADMIN'], permissions: [] } as never, ID)).rejects.toMatchObject({ status: 403 });
    expect(db.rows).toHaveLength(1);
    expect((await users.unlockSignIn(admin, ID)).data.wasLocked).toBe(true);
    expect(db.rows).toHaveLength(0);
    expect(audit.logAudit).toHaveBeenCalledWith(expect.objectContaining({ userId: 'admin', action: 'account_unlocked', recordId: ID }));
    expect((await users.unlockSignIn(admin, ID)).data.wasLocked).toBe(false);
  });

  it('only a Super Admin can unlock a Super Admin', async () => {
    const { db, audit } = setup();
    db.user = { findFirst: async () => target('SUPER_ADMIN') };
    const users = new UsersService(db, audit as never);
    locked(db);
    await expect(users.unlockSignIn({ id: 'admin', roleKeys: ['ADMIN'], permissions: [], assignedLocationIds: null } as never, ID)).rejects.toMatchObject({ status: 403 });
    expect(db.rows).toHaveLength(1);
  });

  it('an inspector login can be unlocked by the office', async () => {
    const { db, audit } = setup();
    db.temporaryInspector = { findFirst: async () => ({ username: 'abeeha.inspector' }) };
    locked(db, 'TEMPORARY_INSPECTOR');
    const svc = new TemporaryInspectorsService(db, {} as never, audit as never);
    expect((await svc.unlockSignIn('admin', ID)).data.wasLocked).toBe(true);
    expect(audit.logAudit).toHaveBeenCalledWith(expect.objectContaining({ recordType: 'TemporaryInspector', action: 'account_unlocked' }));
  });

  it('the server command only takes the lock off, and is audited with who ran it', async () => {
    const { db } = setup();
    const create = jest.fn(async () => undefined);
    const update = jest.fn();
    db.user = { findFirst: async () => ({ id: ID }), update, updateMany: update };
    db.auditLog = { create };
    locked(db);
    expect(await unlockAccountByEmail(db, ' Abeeha@example.test ', 'Abeeha')).toEqual({ found: true, wasLocked: true, twoStep: 'NOT_ASKED' });
    expect(db.rows).toHaveLength(0);
    expect(update).not.toHaveBeenCalled();
    expect(create).toHaveBeenCalledWith({ data: expect.objectContaining({ action: 'account_unlocked', metadata: { route: 'server-command', operator: 'Abeeha' } }) });
    expect(await unlockAccountByEmail(db, 'abeeha@example.test', 'Abeeha')).toEqual({ found: true, wasLocked: false, twoStep: 'NOT_ASKED' });
    expect(create).toHaveBeenCalledTimes(1);
    db.user.findFirst = async () => null;
    expect((await unlockAccountByEmail(db, 'x@example.test', 'Abeeha')).found).toBe(false);
  });
});
