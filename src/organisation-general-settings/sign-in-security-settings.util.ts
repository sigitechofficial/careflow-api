import { DEFAULT_SIGN_IN_LOCK_SETTINGS } from '../auth/sign-in-lock/sign-in-lock.util';

/** SEC-1: General settings › Sign-in security. */
export type OrganisationSignInSecuritySettings = {
  lockEnabled: boolean;
  lockAfterAttempts: number;
  lockMinutes: number;
  lockEmailPerson: boolean;
};

export function parseOrganisationSignInSecuritySettings(
  row: Partial<{
    signInLockEnabled: boolean;
    signInLockAfterAttempts: number;
    signInLockMinutes: number;
    signInLockEmailPerson: boolean;
  }>,
): OrganisationSignInSecuritySettings {
  const lock = DEFAULT_SIGN_IN_LOCK_SETTINGS;
  return {
    lockEnabled: row.signInLockEnabled ?? lock.enabled,
    lockAfterAttempts: row.signInLockAfterAttempts ?? lock.afterAttempts,
    lockMinutes: row.signInLockMinutes ?? lock.minutes,
    lockEmailPerson: row.signInLockEmailPerson ?? lock.emailPerson,
  };
}
