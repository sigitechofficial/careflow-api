import { HttpException, HttpStatus } from '@nestjs/common';

/** USER: office website (identity.User). TEMPORARY_INSPECTOR: employees.TemporaryInspector. */
export type SignInLockKind = 'USER' | 'TEMPORARY_INSPECTOR';

export type SignInLockSettings = {
  enabled: boolean;
  afterAttempts: number;
  minutes: number;
  emailPerson: boolean;
};

/** General settings › Security: the same defaults as the database columns. */
export const DEFAULT_SIGN_IN_LOCK_SETTINGS: SignInLockSettings = {
  enabled: true,
  afterAttempts: 5,
  minutes: 15,
  emailPerson: true,
};

export const SIGN_IN_LOCK_LIMITS = {
  minAttempts: 3,
  maxAttempts: 20,
  minMinutes: 5,
  maxMinutes: 1440,
} as const;

/**
 * Wrong two-step codes are always limited, even while the password lockout is switched off: a 6-digit code has
 * only a million values, so unlimited tries would make it worthless.
 */
export const CODE_LIMIT_WHEN_LOCK_OFF = { afterAttempts: 10, minutes: 15 } as const;

export type SignInLockState = {
  failedCount: number;
  firstFailedAt: Date | null;
  lockedUntil: Date | null;
};

/**
 * One more failed sign-in. Counting starts again when the last lock has run out, or when the first failure is
 * older than the lock time. A failure that arrives while the account is already locked changes nothing.
 */
export function nextLockState(
  current: SignInLockState | null,
  now: Date,
  limit: { afterAttempts: number; minutes: number },
): { state: SignInLockState; justLocked: boolean } {
  if (current?.lockedUntil && current.lockedUntil > now)
    return { state: current, justLocked: false };
  const windowMs = limit.minutes * 60_000;
  const fresh =
    !current ||
    current.lockedUntil !== null ||
    !current.firstFailedAt ||
    now.getTime() - current.firstFailedAt.getTime() >= windowMs;
  const failedCount = fresh ? 1 : current.failedCount + 1;
  const justLocked = failedCount >= limit.afterAttempts;
  return {
    state: {
      failedCount,
      firstFailedAt: fresh ? now : current.firstFailedAt,
      lockedUntil: justLocked ? new Date(now.getTime() + windowMs) : null,
    },
    justLocked,
  };
}

/** "14:32" in the organisation's time zone (with the day when it isn't today). */
export function formatUnlockTime(at: Date, timeZone: string, now = new Date()): string {
  const day = (d: Date) => d.toLocaleDateString('en-GB', { timeZone });
  const time = at.toLocaleTimeString('en-GB', { timeZone, hour: '2-digit', minute: '2-digit' });
  return day(at) === day(now)
    ? time
    : `${time} on ${at.toLocaleDateString('en-GB', { timeZone, day: 'numeric', month: 'long' })}`;
}

/** The next full minute, so nobody is told a time at which it is still locked. */
export const roundUpToMinute = (at: Date): Date => new Date(Math.ceil(at.getTime() / 60_000) * 60_000);

/** 423: the account is locked. Says when it unlocks and who can unlock it sooner. */
export function accountLockedException(
  kind: SignInLockKind,
  lockedUntil: Date,
  timeZone: string,
): HttpException {
  const when = formatUnlockTime(roundUpToMinute(lockedUntil), timeZone);
  const who =
    kind === 'USER'
      ? 'or ask another office user to unlock it'
      : 'or ask the care provider to unlock it';
  return new HttpException(
    {
      statusCode: HttpStatus.LOCKED,
      code: 'ACCOUNT_LOCKED',
      message: `This account is locked after too many failed sign-ins. Try again at ${when}, ${who}.`,
      unlocksAt: lockedUntil.toISOString(),
    },
    HttpStatus.LOCKED,
  );
}

/**
 * Takes the lock and the count of failures off an account, with whichever Prisma client the caller holds (also
 * inside a transaction). Returns the lock that was in force, if any.
 */
export async function clearSignInLock(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- any Prisma client or transaction (and test fakes)
  db: { signInLock: { findUnique: (args: any) => Promise<any>; deleteMany: (args: any) => Promise<unknown> } },
  accountKind: SignInLockKind,
  accountId: string,
): Promise<{ lockedUntil: Date; failedCount: number } | null> {
  const row = (await db.signInLock.findUnique({
    where: { accountKind_accountId: { accountKind, accountId } },
  })) as SignInLockState | null;
  if (!row) return null;
  await db.signInLock.deleteMany({ where: { accountKind, accountId } });
  return row.lockedUntil && row.lockedUntil > new Date()
    ? { lockedUntil: row.lockedUntil, failedCount: row.failedCount }
    : null;
}

/** Locks in force now for these accounts: account id to the time it unlocks. */
export async function activeSignInLocks(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- any Prisma client (and test fakes)
  db: { signInLock: { findMany: (args: any) => Promise<any[]> } },
  accountKind: SignInLockKind,
): Promise<Map<string, { lockedUntil: string; failedCount: number }>> {
  const rows = (await db.signInLock.findMany({
    where: { accountKind, lockedUntil: { gt: new Date() } },
    select: { accountId: true, lockedUntil: true, failedCount: true },
  })) as Array<{ accountId: string; lockedUntil: Date; failedCount: number }>;
  return new Map(
    rows.map((r) => [r.accountId, { lockedUntil: r.lockedUntil.toISOString(), failedCount: r.failedCount }]),
  );
}
