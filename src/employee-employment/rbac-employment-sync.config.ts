import { SYSTEM_ROLE, SYSTEM_ROLE_NAME, type SystemRoleKey } from '../common/auth/system-roles';

/**
 * Maps lookup `RBACLevel.name` (employment) → the built-in identity role it stands for, by system key
 * (QA-V4-001: never by role display name). Extend when new RBAC levels are seeded. A level that is not
 * listed falls through to a role with exactly that name; such a role is never given automatically
 * (an administrator gives it in Office users).
 */
export const RBAC_LEVEL_TO_SYSTEM_ROLE: Readonly<Record<string, SystemRoleKey>> = {
  'Group Administrator': SYSTEM_ROLE.ADMIN,
  Administrator: SYSTEM_ROLE.ADMIN,
  Manager: SYSTEM_ROLE.MANAGER,
  'Privacy Officer': SYSTEM_ROLE.ADMIN,
  'Operation Management': SYSTEM_ROLE.MANAGER,
  'Staff Allocation': SYSTEM_ROLE.STAFF_ALLOCATION,
  'Master Staff Allocation': SYSTEM_ROLE.MASTER_STAFF_ALLOCATION,
  'Branch Administrator': SYSTEM_ROLE.BRANCH_ADMIN,
  'Senior Carer/Nurse': SYSTEM_ROLE.SENIOR_CARER_NURSE,
  'Carer/Domestic': SYSTEM_ROLE.CARER_DOMESTIC,
};

/** Display name of the identity role an RBAC level stands for (for messages and policy targeting). */
export const RBAC_LEVEL_TO_IDENTITY_ROLE_NAME: Readonly<Record<string, string>> = Object.fromEntries(
  Object.entries(RBAC_LEVEL_TO_SYSTEM_ROLE).map(([level, key]) => [level, SYSTEM_ROLE_NAME[key]]),
);

/** Built-in roles that employment RBAC sync may remove/replace for a linked user. */
export const SYSTEM_ROLES_MANAGED_BY_EMPLOYMENT_RBAC: readonly SystemRoleKey[] = [
  ...new Set(Object.values(RBAC_LEVEL_TO_SYSTEM_ROLE)),
];

/**
 * Built-in roles the employment RBAC sync never grants on its own: the admin roles and every
 * company-wide role. If a staff record's RBAC level maps to one of these and the login does not already
 * hold it, an administrator must give it on purpose in Office users (the sync audits the skip).
 */
export const ADMIN_LEVEL_SYSTEM_ROLES: readonly SystemRoleKey[] = [
  SYSTEM_ROLE.SUPER_ADMIN,
  SYSTEM_ROLE.ADMIN,
  SYSTEM_ROLE.BRANCH_ADMIN,
  SYSTEM_ROLE.MASTER_STAFF_ALLOCATION,
];
