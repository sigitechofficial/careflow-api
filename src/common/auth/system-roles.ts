/**
 * Built-in (system) roles and how the application recognises them.
 *
 * QA-V4-001: privilege used to be decided by a role's editable display NAME, so anyone allowed to
 * rename a role could make their own role "Admin" (company-wide) or rename "Super Admin" away and lock
 * everyone out. Every built-in role now carries an immutable `identity.Role.systemKey` (backfilled by
 * migration 20270308000000_role_system_keys, set by the seed, guarded by a database trigger) and every
 * privilege decision uses the key, never the name:
 *
 * - signed-in office users carry `RequestUser.roleKeys` (system keys of the active roles they hold);
 * - database lookups of "who holds role X" filter on `role.systemKey`;
 * - a built-in role cannot be renamed, switched off or deleted, and no other role may take a built-in
 *   role's name (case-insensitive unique role names).
 *
 * The display names below are the canonical names the seed creates; they are used for messages and for
 * the seed/backfill only. `system-role-name-checks.spec.ts` fails the build if code compares role
 * names for privilege again.
 */

import { SYSTEM_ROLE, SYSTEM_ROLE_NAME, type SystemRoleKey } from '../../../prisma/seed-lib/system-role-keys';

/** Built-in role keys and canonical names (implementation in prisma/seed-lib so the seed can use them). */
export { SYSTEM_ROLE, SYSTEM_ROLE_NAME, type SystemRoleKey };

export const ALL_SYSTEM_ROLE_KEYS = Object.keys(SYSTEM_ROLE_NAME) as SystemRoleKey[];

export function isSystemRoleKey(value: unknown): value is SystemRoleKey {
  return typeof value === 'string' && (ALL_SYSTEM_ROLE_KEYS as string[]).includes(value);
}

/** Normalised form used for the case-insensitive uniqueness of role names. */
export function normaliseRoleName(name: string): string {
  return name.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();
}

/** True when `name` is (case-insensitively) the name of a built-in role. */
export function isReservedSystemRoleName(name: string): boolean {
  const n = normaliseRoleName(name);
  return ALL_SYSTEM_ROLE_KEYS.some((k) => normaliseRoleName(SYSTEM_ROLE_NAME[k]) === n);
}

/** Anything carrying the system keys of the roles it holds (a RequestUser, an actor, a loaded user). */
export type HasRoleKeys = { roleKeys?: readonly string[] | null };

export function holdsSystemRole(subject: HasRoleKeys | null | undefined, key: SystemRoleKey): boolean {
  return Boolean(subject?.roleKeys?.includes(key));
}

export function holdsAnySystemRole(subject: HasRoleKeys | null | undefined, keys: readonly SystemRoleKey[]): boolean {
  return keys.some((k) => holdsSystemRole(subject, k));
}

export function isSuperAdmin(subject: HasRoleKeys | null | undefined): boolean {
  return holdsSystemRole(subject, SYSTEM_ROLE.SUPER_ADMIN);
}

/** System keys of a list of loaded roles (`{ systemKey }` rows); custom roles have none. */
export function systemKeysOf(roles: ReadonlyArray<{ systemKey?: string | null } | null | undefined>): SystemRoleKey[] {
  const out = new Set<SystemRoleKey>();
  for (const r of roles) if (r && isSystemRoleKey(r.systemKey)) out.add(r.systemKey);
  return [...out];
}

/**
 * Built-in roles that see the whole company (ignore UserLocation). Only a Super Admin may give these
 * roles to someone, or change their permissions.
 */
export const COMPANY_WIDE_SYSTEM_ROLES: readonly SystemRoleKey[] = [
  SYSTEM_ROLE.SUPER_ADMIN,
  SYSTEM_ROLE.ADMIN,
  SYSTEM_ROLE.MASTER_STAFF_ALLOCATION,
];

/** Built-in roles that default to branch ACL (UserLocation / employment). */
export const BRANCH_SCOPED_SYSTEM_ROLES: readonly SystemRoleKey[] = [
  SYSTEM_ROLE.BRANCH_ADMIN,
  SYSTEM_ROLE.STAFF_ALLOCATION,
  SYSTEM_ROLE.REGISTERED_MANAGER,
  SYSTEM_ROLE.MANAGER,
  SYSTEM_ROLE.CARE_COORDINATOR,
  SYSTEM_ROLE.HR,
];

/** Rank of each built-in role, for "never above your own level" checks. Custom roles rank by permissions. */
export const SYSTEM_ROLE_RANK: Readonly<Partial<Record<SystemRoleKey, number>>> = {
  SUPER_ADMIN: 100,
  ADMIN: 80,
  MASTER_STAFF_ALLOCATION: 60,
  BRANCH_ADMIN: 50,
  REGISTERED_MANAGER: 45,
  MANAGER: 40,
  CARE_COORDINATOR: 30,
  HR: 30,
  STAFF_ALLOCATION: 20,
};

/** Highest built-in rank among the given system keys (0 when none: custom roles are judged by permissions). */
export function maxSystemRoleRank(keys: readonly string[] | null | undefined): number {
  let max = 0;
  for (const k of keys ?? []) {
    const rank = isSystemRoleKey(k) ? (SYSTEM_ROLE_RANK[k] ?? 10) : 0;
    if (rank > max) max = rank;
  }
  return max;
}
