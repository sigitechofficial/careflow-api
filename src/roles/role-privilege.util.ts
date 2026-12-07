import { ForbiddenException } from '@nestjs/common';
import {
  COMPANY_WIDE_SYSTEM_ROLES,
  SYSTEM_ROLE_NAME,
  isSuperAdmin,
  isSystemRoleKey,
  maxSystemRoleRank,
  type SystemRoleKey,
} from '../common/auth/system-roles';

/**
 * Anti-escalation rules shared by role definitions (RolesService) and role assignment (UsersService).
 * QA-V4-001. These are security invariants, not configurable gates: there is no setting and no
 * override, at any role level, that lets someone give more access than they hold themselves.
 *
 * 1. Nobody grants a permission they do not hold (Super Admin holds every permission).
 * 2. Nobody edits a role whose permissions go beyond their own.
 * 3. Only a Super Admin assigns, edits or changes the permissions of a company-wide built-in role
 *    (Super Admin, Admin, Master Staff Allocation).
 * 4. Assigning or managing: a built-in role is judged by its fixed rank (never above the actor's own:
 *    Branch Admin cannot make an Admin); a custom role has no rank, so it is judged by its permissions
 *    (never one the actor does not hold).
 * 5. Role definitions (create, rename, switch off, permissions) are organisation-wide: a
 *    branch-limited office user cannot change them, whatever permissions they hold.
 * 6. A branch-limited office user manages only users whose branches are all inside their own.
 *
 * Self-service permissions (a user's own notifications, `*.me`) give no power over anyone else and are
 * left out of every comparison: otherwise a Branch Admin could not manage a carer whose role lets them
 * dismiss their own notifications.
 */
export type PrivilegeActor = {
  id: string;
  /** Display names (messages only; never used for a decision). */
  roles?: string[] | null;
  roleKeys?: string[] | null;
  permissions?: string[] | null;
  /** null/undefined = company-wide; an array (even empty) = limited to these branches. */
  assignedLocationIds?: string[] | null;
};

export type RoleForPrivilege = {
  id?: string;
  name: string;
  systemKey?: string | null;
  permissionKeys: string[];
};

export class PrivilegeEscalationError extends ForbiddenException {
  constructor(
    message: string,
    readonly code: string,
    readonly detail: Record<string, unknown> = {},
  ) {
    super({ statusCode: 403, message, error: 'Forbidden', code });
  }
}

export function isBranchLimited(actor: PrivilegeActor): boolean {
  return Array.isArray(actor.assignedLocationIds);
}

/** A permission over the holder's own items only (their notifications, `*.me`): no power over others. */
export function isSelfServicePermission(key: string): boolean {
  return key.startsWith('notifications.') || key.endsWith('.me');
}

/** Permission keys the actor does not hold (always none for a Super Admin), self-service ones aside. */
export function permissionsBeyondActor(actor: PrivilegeActor, keys: Iterable<string>): string[] {
  if (isSuperAdmin(actor)) return [];
  const held = new Set(actor.permissions ?? []);
  return [...new Set(keys)].filter((k) => !held.has(k) && !isSelfServicePermission(k)).sort();
}

function listKeys(keys: string[], max = 6): string {
  return keys.length > max ? `${keys.slice(0, max).join(', ')} and ${keys.length - max} more` : keys.join(', ');
}

/** Rule 5: only company-wide office users change role definitions. */
export function assertCanChangeRoleDefinitions(actor: PrivilegeActor): void {
  if (isBranchLimited(actor) && !isSuperAdmin(actor)) {
    throw new PrivilegeEscalationError(
      'Roles apply to every branch, so only a company-wide administrator can create or change them. Ask an Admin or Super Admin.',
      'ROLE_DEFINITION_NEEDS_COMPANY_SCOPE',
    );
  }
}

/** Rule 3 for a role definition: company-wide built-in roles are changed by a Super Admin only. */
export function assertCanEditRole(actor: PrivilegeActor, role: RoleForPrivilege): void {
  if (isSuperAdmin(actor)) return;
  if (isSystemRoleKey(role.systemKey) && COMPANY_WIDE_SYSTEM_ROLES.includes(role.systemKey)) {
    throw new PrivilegeEscalationError(
      `Only a Super Admin can change the ${role.name} role.`,
      'COMPANY_WIDE_ROLE_SUPER_ADMIN_ONLY',
      { role: role.name },
    );
  }
  const beyond = permissionsBeyondActor(actor, role.permissionKeys);
  if (beyond.length) {
    throw new PrivilegeEscalationError(
      `You can't change the ${role.name} role: it has permissions you don't hold (${listKeys(beyond)}).`,
      'ROLE_ABOVE_ACTOR',
      { role: role.name, permissionsBeyondActor: beyond },
    );
  }
}

/** Rule 1: every permission being given must be one the actor holds. */
export function assertCanGrantPermissions(actor: PrivilegeActor, roleName: string, added: string[]): void {
  const beyond = permissionsBeyondActor(actor, added);
  if (beyond.length) {
    throw new PrivilegeEscalationError(
      `You can't give the ${roleName} role permissions you don't hold yourself (${listKeys(beyond)}).`,
      'PERMISSION_ABOVE_ACTOR',
      { role: roleName, permissionsBeyondActor: beyond },
    );
  }
}

/** Rules 2–4 for assigning a set of roles to a user. */
export function assertCanAssignRoles(actor: PrivilegeActor, roles: RoleForPrivilege[]): void {
  if (isSuperAdmin(actor)) return;
  const companyWide = roles.filter(
    (r) => isSystemRoleKey(r.systemKey) && COMPANY_WIDE_SYSTEM_ROLES.includes(r.systemKey as SystemRoleKey),
  );
  if (companyWide.length) {
    throw new PrivilegeEscalationError(
      `Only a Super Admin can give the ${companyWide.map((r) => r.name).join(', ')} role.`,
      'COMPANY_WIDE_ROLE_SUPER_ADMIN_ONLY',
      { roles: companyWide.map((r) => r.name) },
    );
  }
  const keys = roles.map((r) => r.systemKey).filter((k): k is string => Boolean(k));
  if (maxSystemRoleRank(keys) > maxSystemRoleRank(actor.roleKeys)) {
    throw new PrivilegeEscalationError('Cannot assign a role above your privilege level', 'ROLE_RANK_ABOVE_ACTOR', {
      roles: roles.map((r) => r.name),
    });
  }
  // Custom roles have no rank: they are judged by their permissions.
  const beyond = permissionsBeyondActor(
    actor,
    roles.filter((r) => !isSystemRoleKey(r.systemKey)).flatMap((r) => r.permissionKeys),
  );
  if (beyond.length) {
    throw new PrivilegeEscalationError(
      `Cannot assign a role above your privilege level: it gives permissions you don't hold (${listKeys(beyond)}).`,
      'ROLE_PERMISSIONS_ABOVE_ACTOR',
      { roles: roles.map((r) => r.name), permissionsBeyondActor: beyond },
    );
  }
}

/**
 * Rules 4 and 6 for changing an existing user (roles, branches, profile, password): never a Super Admin,
 * never a built-in rank above the actor's, never someone whose custom roles give permissions the actor
 * does not hold (that would be an account takeover route to more access), only inside the actor's branches.
 */
export function assertCanManageUser(
  actor: PrivilegeActor,
  target: { roleKeys: string[]; customRolePermissionKeys: string[]; locationIds: string[] },
): void {
  if (isSuperAdmin(actor)) return;
  if (target.roleKeys.includes('SUPER_ADMIN')) {
    throw new PrivilegeEscalationError(
      `Only a Super Admin can change a ${SYSTEM_ROLE_NAME.SUPER_ADMIN}.`,
      'TARGET_SUPER_ADMIN',
    );
  }
  if (maxSystemRoleRank(target.roleKeys) > maxSystemRoleRank(actor.roleKeys)) {
    throw new PrivilegeEscalationError('Cannot modify a user with higher privilege', 'TARGET_RANK_ABOVE_ACTOR');
  }
  const beyond = permissionsBeyondActor(actor, target.customRolePermissionKeys);
  if (beyond.length) {
    throw new PrivilegeEscalationError(
      `Cannot modify a user with higher privilege: their roles give permissions you don't hold (${listKeys(beyond)}).`,
      'TARGET_PERMISSIONS_ABOVE_ACTOR',
      { permissionsBeyondActor: beyond },
    );
  }
  if (isBranchLimited(actor)) {
    const allowed = new Set(actor.assignedLocationIds ?? []);
    // A user with no branch yet (just added) may be set up by a branch office; anyone else must sit
    // entirely inside the actor's branches, because roles and logins apply in all of their branches.
    if (target.locationIds.length > 0 && target.locationIds.some((id) => !allowed.has(id))) {
      throw new PrivilegeEscalationError('User is outside your branch scope', 'TARGET_OUTSIDE_BRANCH_SCOPE');
    }
  }
}
