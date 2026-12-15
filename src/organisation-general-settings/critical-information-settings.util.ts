import {
  DEFAULT_LOCKDOWN_WEB_ROLES,
  parseLockdownWebRoles,
} from '../auth/sign-in-sessions/emergency-lockdown';
export type OrganisationCriticalInformationSettings = {
  generateActions: boolean;
  memorableAnswerRequired: boolean;
  lockdownWebAccess: boolean;
  lockdownCareAppAccess: boolean;
  /** Roles that can sign in during a lockdown (built-in role keys). */
  lockdownWebRoles: string[];
};

export const DEFAULT_CRITICAL_INFORMATION_SETTINGS: OrganisationCriticalInformationSettings =
  {
    generateActions: true,
    memorableAnswerRequired: false,
    lockdownWebAccess: false,
    lockdownCareAppAccess: false,
    lockdownWebRoles: [...DEFAULT_LOCKDOWN_WEB_ROLES],
  };

export function parseOrganisationCriticalInformationSettings(
  row: Partial<{
    criticalGenerateActions: boolean;
    criticalMemorableAnswerRequired: boolean;
    criticalLockdownWebAccess: boolean;
    criticalLockdownCareAppAccess: boolean;
    criticalLockdownWebRoles: unknown;
  }>,
): OrganisationCriticalInformationSettings {
  return {
    generateActions:
      row.criticalGenerateActions ?? DEFAULT_CRITICAL_INFORMATION_SETTINGS.generateActions,
    memorableAnswerRequired:
      row.criticalMemorableAnswerRequired ??
      DEFAULT_CRITICAL_INFORMATION_SETTINGS.memorableAnswerRequired,
    lockdownWebAccess:
      row.criticalLockdownWebAccess ?? DEFAULT_CRITICAL_INFORMATION_SETTINGS.lockdownWebAccess,
    lockdownCareAppAccess:
      row.criticalLockdownCareAppAccess ??
      DEFAULT_CRITICAL_INFORMATION_SETTINGS.lockdownCareAppAccess,
    lockdownWebRoles: parseLockdownWebRoles(row.criticalLockdownWebRoles),
  };
}
