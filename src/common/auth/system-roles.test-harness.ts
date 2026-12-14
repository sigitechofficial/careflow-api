import { ALL_SYSTEM_ROLE_KEYS, SYSTEM_ROLE_NAME, type SystemRoleKey } from './system-roles';

/**
 * Tests only: the system keys a signed-in user holding roles with these canonical names would carry
 * (what UsersService.getAuthContext derives from identity.Role.systemKey). Never use in application code:
 * privilege comes from the stored key, not from a name.
 */
export function roleKeysForNames(names: readonly string[]): SystemRoleKey[] {
  return ALL_SYSTEM_ROLE_KEYS.filter((k) => names.includes(SYSTEM_ROLE_NAME[k]));
}
