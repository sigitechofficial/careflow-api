import { DEFAULT_SIGN_IN_LOCK_SETTINGS } from '../auth/sign-in-lock/sign-in-lock.util';
import { DEFAULT_TWO_STEP_SETTINGS, TWO_STEP_MODES, type TwoStepMode } from '../auth/two-step/two-step.util';

/** SEC-1: General settings › Sign-in security. */
export type OrganisationSignInSecuritySettings = {
  lockEnabled: boolean;
  lockAfterAttempts: number;
  lockMinutes: number;
  lockEmailPerson: boolean;
  twoStepMode: TwoStepMode;
  twoStepEmailCodes: boolean;
  twoStepTrustedDeviceDays: number;
};

export function parseOrganisationSignInSecuritySettings(
  row: Partial<{
    signInLockEnabled: boolean;
    signInLockAfterAttempts: number;
    signInLockMinutes: number;
    signInLockEmailPerson: boolean;
    twoStepMode: string;
    twoStepEmailCodes: boolean;
    twoStepTrustedDeviceDays: number;
  }>,
): OrganisationSignInSecuritySettings {
  const lock = DEFAULT_SIGN_IN_LOCK_SETTINGS;
  return {
    lockEnabled: row.signInLockEnabled ?? lock.enabled,
    lockAfterAttempts: row.signInLockAfterAttempts ?? lock.afterAttempts,
    lockMinutes: row.signInLockMinutes ?? lock.minutes,
    lockEmailPerson: row.signInLockEmailPerson ?? lock.emailPerson,
    twoStepMode: TWO_STEP_MODES.find((m) => m === row.twoStepMode) ?? DEFAULT_TWO_STEP_SETTINGS.mode,
    twoStepEmailCodes: row.twoStepEmailCodes ?? DEFAULT_TWO_STEP_SETTINGS.emailCodes,
    twoStepTrustedDeviceDays: row.twoStepTrustedDeviceDays ?? DEFAULT_TWO_STEP_SETTINGS.trustedDeviceDays,
  };
}
