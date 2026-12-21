import { ORGANISATION_GENERAL_SETTINGS_ID } from '../organisation-general-settings/organisation-general-settings.constants';
import { Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { AuditLogsService } from '../audit-logs/audit-logs.service';
import { AuditAction } from '../audit-logs/enums/audit-action.enum';
import { AuditModule } from '../audit-logs/enums/audit-module.enum';
import { SYSTEM_ROLE, isSystemRoleKey, systemKeysOf } from '../common/auth/system-roles';
import { assertCanAssignRoles, PrivilegeEscalationError } from '../roles/role-privilege.util';
import {
  ADMIN_LEVEL_SYSTEM_ROLES,
  RBAC_LEVEL_TO_SYSTEM_ROLE,
  SYSTEM_ROLES_MANAGED_BY_EMPLOYMENT_RBAC,
} from './rbac-employment-sync.config';

export type RbacSyncOutcome =
  | { kind: 'skipped'; reason: string; userId?: string }
  | { kind: 'assigned'; userId: string; roleName: string };

@Injectable()
export class RbacEmploymentSyncService {
  private readonly logger = new Logger(RbacEmploymentSyncService.name);

  constructor(private readonly audit: AuditLogsService) {}

  /**
   * When an employee's personal email matches an active office login, align that login's
   * identity roles with the employment `RBACLevel` using {@link RBAC_LEVEL_TO_IDENTITY_ROLE_NAME}.
   *
   * Safety rules (an email match alone proves nothing about who owns the login):
   * - Only **admin-approved** logins are touched: made by a signed-in office user (`createdById`
   *   set) or already holding at least one role an administrator gave them. A login nobody in the
   *   office made or approved is never given roles from a staff record.
   * - Super Admins and independent-reviewer accounts are never modified.
   * - Admin-level and company-wide roles ({@link ADMIN_LEVEL_SYSTEM_ROLES}) and custom roles are never
   *   granted silently: if the RBAC level maps to one the login does not already hold, nothing changes
   *   and the skip is audited, so an administrator must give that role on purpose in Office users.
   * - No escalation (QA-V4-001): the person saving the staff record must be allowed to give the role
   *   themselves (same rule as Office users: rank and permissions within their own).
   * - Roles are recognised by system key, never by display name.
   * - With no access level on the staff record (new starter, employment not filled in) roles are left
   *   as they are; the sync never strips access just because the level is blank.
   * Every change or deliberate skip is written to the audit log.
   * Runs inside the caller's transaction for atomicity with employment save.
   */
  async syncUserRolesForEmployee(
    tx: Prisma.TransactionClient,
    employeeId: string,
    actorUserId?: string | null,
  ): Promise<RbacSyncOutcome> {
    const employee = await tx.employee.findFirst({
      where: { id: employeeId, deletedAt: null },
      include: {
        personalDetail: { select: { email: true } },
        employment: { include: { rbacLevel: { select: { name: true } } } },
      },
    });
    if (!employee) return { kind: 'skipped', reason: 'employee_not_found' };
    const email = employee.personalDetail?.email?.trim();
    if (!email) return { kind: 'skipped', reason: 'no_personal_email' };

    const user = await tx.user.findFirst({
      where: {
        email: { equals: email, mode: 'insensitive' },
        deletedAt: null,
        isActive: true,
      },
      select: {
        id: true,
        createdById: true,
        userRoles: { select: { role: { select: { id: true, name: true, systemKey: true } } } },
      },
    });
    if (!user) return { kind: 'skipped', reason: 'no_matching_login' };

    const heldRoleNames = new Set(user.userRoles.map((ur) => ur.role.name));
    const heldRoleIds = new Set(user.userRoles.map((ur) => ur.role.id));
    const heldKeys = systemKeysOf(user.userRoles.map((ur) => ur.role));
    const rbacLevelName = employee.employment?.rbacLevel?.name?.trim() ?? null;
    const targetKey = rbacLevelName ? (RBAC_LEVEL_TO_SYSTEM_ROLE[rbacLevelName] ?? null) : null;
    // A level that is not mapped falls through to a role with exactly that name.
    const targetRole = rbacLevelName
      ? await tx.role.findFirst({
          where: targetKey
            ? { systemKey: targetKey, deletedAt: null, isActive: true }
            : { name: rbacLevelName, deletedAt: null, isActive: true },
          select: {
            id: true,
            name: true,
            systemKey: true,
            rolePermissions: {
              where: { permission: { deletedAt: null, isActive: true } },
              select: { permission: { select: { key: true } } },
            },
          },
        })
      : null;
    const targetRoleName = targetRole?.name ?? rbacLevelName;

    const skip = async (reason: string, description: string): Promise<RbacSyncOutcome> => {
      this.logger.warn(`RBAC sync skipped (${reason}) for user ${user.id}, employee ${employeeId}.`);
      await this.audit.logAudit({
        tx,
        userId: actorUserId ?? undefined,
        module: AuditModule.USER,
        action: AuditAction.USER_ROLE_SYNC_SKIPPED,
        recordType: 'User',
        recordId: user.id,
        description,
        metadata: { employeeId, reason, rbacLevel: rbacLevelName, targetRole: targetRoleName },
      });
      return { kind: 'skipped', reason, userId: user.id };
    };

    if (heldKeys.includes(SYSTEM_ROLE.SUPER_ADMIN)) {
      return { kind: 'skipped', reason: 'super_admin', userId: user.id };
    }
    if (heldKeys.includes(SYSTEM_ROLE.INDEPENDENT_REVIEWER)) {
      return { kind: 'skipped', reason: 'independent_reviewer', userId: user.id };
    }

    // No access level on the staff record (e.g. a new starter whose employment is not filled in yet):
    // leave the login's roles alone rather than stripping access an administrator gave.
    if (!rbacLevelName) {
      return { kind: 'skipped', reason: 'no_access_level', userId: user.id };
    }

    const adminApproved = Boolean(user.createdById) || heldRoleNames.size > 0;
    if (!adminApproved) {
      return skip(
        'login_not_admin_approved',
        'Staff record access level not applied: the office login with this email was not made or approved by an administrator.',
      );
    }

    if (!targetRole) {
      this.logger.warn(
        `RBAC sync could not assign role "${targetRoleName}" — no active identity Role for level "${rbacLevelName}" (employee ${employeeId}).`,
      );
      return { kind: 'skipped', reason: 'target_role_missing', userId: user.id };
    }

    const alreadyHeld = heldRoleIds.has(targetRole.id);
    const manualOnly =
      !isSystemRoleKey(targetRole.systemKey) || ADMIN_LEVEL_SYSTEM_ROLES.includes(targetRole.systemKey);
    if (manualOnly && !alreadyHeld) {
      return skip(
        'admin_level_role_needs_manual_grant',
        `Staff record access level "${rbacLevelName}" maps to the role "${targetRole.name}", which is never given automatically. An administrator must give it in Office users.`,
      );
    }

    // The person saving the staff record must be allowed to give this role themselves.
    if (!alreadyHeld) {
      const refusal = await this.actorRefusal(tx, actorUserId, {
        id: targetRole.id,
        name: targetRole.name,
        systemKey: targetRole.systemKey,
        permissionKeys: targetRole.rolePermissions.map((rp) => rp.permission.key),
      });
      if (refusal) {
        return skip(
          'actor_cannot_assign_role',
          `Staff record access level "${rbacLevelName}" not applied: ${refusal}`,
        );
      }
    }

    const managedRoles = await tx.role.findMany({
      where: { systemKey: { in: [...SYSTEM_ROLES_MANAGED_BY_EMPLOYMENT_RBAC] }, deletedAt: null, isActive: true },
      select: { id: true },
    });
    const managedRoleIds = managedRoles.map((r) => r.id);
    const before = Array.from(heldRoleNames).sort();

    const otherManagedRoleIds = managedRoleIds.filter((id) => id !== targetRole.id);
    // SET-2: with one role per person, a role an administrator gave stays and the access level adds no second one.
    const keptRoleIds = [...heldRoleIds].filter((id) => id !== targetRole.id && !managedRoleIds.includes(id));
    if (!alreadyHeld && keptRoleIds.length > 0) {
      const settings = await tx.organisationGeneralSettings.findUnique({
        where: { id: ORGANISATION_GENERAL_SETTINGS_ID },
        select: { allowMultipleRoles: true },
      });
      if (settings?.allowMultipleRoles === false) {
        return skip(
          'one_role_per_person',
          `Staff record access level "${rbacLevelName}" not applied: your organisation allows one role per person and this login already has another.`,
        );
      }
    }
    if (otherManagedRoleIds.length > 0) {
      await tx.userRole.deleteMany({
        where: { userId: user.id, roleId: { in: otherManagedRoleIds } },
      });
    }
    await tx.userRole.upsert({
      where: { userId_roleId: { userId: user.id, roleId: targetRole.id } },
      update: {},
      create: { userId: user.id, roleId: targetRole.id },
    });

    const afterRows = await tx.userRole.findMany({
      where: { userId: user.id },
      select: { role: { select: { name: true } } },
    });
    const after = afterRows.map((r) => r.role.name).sort();
    if (before.join('|') !== after.join('|')) {
      await this.audit.logAudit({
        tx,
        userId: actorUserId ?? undefined,
        module: AuditModule.USER,
        action: AuditAction.USER_ROLE_SYNCED_FROM_EMPLOYMENT,
        recordType: 'User',
        recordId: user.id,
        description: `Office login roles set from staff record access level "${rbacLevelName}".`,
        oldValues: { roles: before },
        newValues: { roles: after },
        metadata: { employeeId, rbacLevel: rbacLevelName, targetRole: targetRoleName },
      });
    }
    this.logger.log(
      `RBAC sync set identity role "${targetRole.name}" for user ${user.id} from employee ${employeeId}.`,
    );
    return { kind: 'assigned', userId: user.id, roleName: targetRole.name };
  }

  /** Why the person saving the staff record may not give this role (null = they may). No actor = system job. */
  private async actorRefusal(
    tx: Prisma.TransactionClient,
    actorUserId: string | null | undefined,
    role: { id: string; name: string; systemKey: string | null; permissionKeys: string[] },
  ): Promise<string | null> {
    if (!actorUserId) return null;
    const actor = await tx.user.findFirst({
      where: { id: actorUserId, deletedAt: null },
      select: {
        id: true,
        userRoles: {
          where: { role: { deletedAt: null, isActive: true } },
          select: {
            role: {
              select: {
                systemKey: true,
                rolePermissions: {
                  where: { permission: { deletedAt: null, isActive: true } },
                  select: { permission: { select: { key: true } } },
                },
              },
            },
          },
        },
      },
    });
    if (!actor) return 'the person saving the staff record could not be found.';
    try {
      assertCanAssignRoles(
        {
          id: actor.id,
          roleKeys: systemKeysOf(actor.userRoles.map((ur) => ur.role)),
          permissions: actor.userRoles.flatMap((ur) => ur.role.rolePermissions.map((rp) => rp.permission.key)),
        },
        [role],
      );
      return null;
    } catch (e) {
      if (e instanceof PrivilegeEscalationError) return e.message;
      throw e;
    }
  }


}
