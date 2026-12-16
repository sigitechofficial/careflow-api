import { createHash, randomBytes, randomInt } from 'crypto';
import { keyedHash } from '../../common/utils/field-encryption.util';
import { SYSTEM_ROLE, type SystemRoleKey } from '../../common/auth/system-roles';

export const TWO_STEP_MODES = ['OFF', 'ADMINS_AND_MANAGERS', 'EVERYONE'] as const;
export type TwoStepMode = (typeof TWO_STEP_MODES)[number];

export type TwoStepSettings = {
  mode: TwoStepMode;
  /** Codes by email as well as from an authenticator app. */
  emailCodes: boolean;
  /** How long a trusted device isn't asked again (0 = always ask). */
  trustedDeviceDays: number;
};

/** General settings › Sign-in security: the same defaults as the database columns. */
export const DEFAULT_TWO_STEP_SETTINGS: TwoStepSettings = { mode: 'OFF', emailCodes: true, trustedDeviceDays: 14 };

/** Who "admins and managers" are: decided by the built-in role's system key, never by a role's name. */
export const TWO_STEP_MANAGER_ROLES: readonly SystemRoleKey[] = [
  SYSTEM_ROLE.SUPER_ADMIN,
  SYSTEM_ROLE.ADMIN,
  SYSTEM_ROLE.BRANCH_ADMIN,
  SYSTEM_ROLE.REGISTERED_MANAGER,
  SYSTEM_ROLE.MANAGER,
];

/**
 * Does this person need a code to sign in? Someone who set up an authenticator app themselves is asked as well,
 * unless the organisation has two-step sign-in switched off.
 */
export function twoStepApplies(mode: TwoStepMode, roleKeys: readonly string[], enrolled: boolean): boolean {
  if (mode === 'OFF') return false;
  if (mode === 'EVERYONE' || enrolled) return true;
  return roleKeys.some((k) => (TWO_STEP_MANAGER_ROLES as readonly string[]).includes(k));
}

export const TWO_STEP_METHODS = ['TOTP', 'EMAIL', 'RECOVERY'] as const;
export type TwoStepMethod = (typeof TWO_STEP_METHODS)[number];

/** The ways this person can give a code. Empty: they must set up an authenticator app first. */
export function twoStepMethods(settings: Pick<TwoStepSettings, 'emailCodes'>, enrolled: boolean): TwoStepMethod[] {
  return [
    ...(enrolled ? (['TOTP'] as const) : []),
    ...(settings.emailCodes ? (['EMAIL'] as const) : []),
    ...(enrolled ? (['RECOVERY'] as const) : []),
  ];
}

export const CHALLENGE_MINUTES = 10;
export const MAX_CODE_ATTEMPTS = 5;
export const MAX_EMAILS_PER_CHALLENGE = 3;
export const MAX_EMAILS_PER_HOUR = 10;
export const RECOVERY_CODE_COUNT = 10;

export const newEmailCode = (): string => String(randomInt(0, 1_000_000)).padStart(6, '0');
export const emailCodeHash = (challengeId: string, code: string): string => keyedHash(`email-code:${challengeId}:${code}`);

/** No letters or digits that look alike (I, L, O, U, 0, 1). */
const RECOVERY_ALPHABET = 'ABCDEFGHJKMNPQRSTVWXYZ23456789';
export function newRecoveryCodes(): string[] {
  return Array.from({ length: RECOVERY_CODE_COUNT }, () => {
    const c = Array.from({ length: 10 }, () => RECOVERY_ALPHABET[randomInt(RECOVERY_ALPHABET.length)]).join('');
    return `${c.slice(0, 5)}-${c.slice(5)}`;
  });
}
export const recoveryCodeHash = (userId: string, code: string): string =>
  keyedHash(`recovery:${userId}:${code.toUpperCase().replace(/[^A-Z0-9]/g, '')}`);

export const newDeviceToken = (): string => randomBytes(32).toString('base64url');
export const deviceTokenHash = (token: string): string => createHash('sha256').update(token).digest('hex');

/** "ab•••@example.test": enough to know which inbox, without showing the address to someone who only has the password. */
export function maskEmail(email: string): string {
  const [name, domain] = email.split('@');
  return `${name.slice(0, name.length > 3 ? 2 : 1)}•••@${domain ?? ''}`;
}

/** "Chrome on Windows", for the list of trusted devices. */
export function describeUserAgent(ua: string | null | undefined): string {
  if (!ua) return 'Unknown browser';
  const first = (pairs: Array<[RegExp, string]>) => pairs.find(([re]) => re.test(ua))?.[1];
  const browser =
    first([[/Edg\//, 'Edge'], [/OPR\//, 'Opera'], [/Firefox\//, 'Firefox'], [/Chrome\//, 'Chrome'], [/Safari\//, 'Safari']]) ?? 'Browser';
  const os = first([[/Windows/, 'Windows'], [/Android/, 'Android'], [/iPhone|iPad/, 'iPhone or iPad'], [/Mac OS X/, 'Mac'], [/Linux/, 'Linux']]);
  return os ? `${browser} on ${os}` : browser;
}

/* eslint-disable @typescript-eslint/no-explicit-any -- any Prisma client or transaction (and test fakes) */
type DeleteMany = { deleteMany: (args: any) => Promise<{ count: number }> };

/** Forgets every trusted device of an office user. */
export async function clearTrustedDevices(db: { trustedDevice: DeleteMany }, userId: string): Promise<number> {
  return (await db.trustedDevice.deleteMany({ where: { userId } })).count;
}

/** Removes someone's authenticator app, recovery codes and trusted devices. False when there was nothing. */
export async function resetTwoStep(
  db: { userTwoStep: DeleteMany; trustedDevice: DeleteMany; signInChallenge: DeleteMany },
  userId: string,
): Promise<boolean> {
  const app = await db.userTwoStep.deleteMany({ where: { userId } });
  const devices = await clearTrustedDevices(db, userId);
  await db.signInChallenge.deleteMany({ where: { userId } });
  return app.count + devices > 0;
}
