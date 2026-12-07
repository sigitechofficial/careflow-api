import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { AuditLogsService } from '../audit-logs/audit-logs.service';
import { AuditModule } from '../audit-logs/enums/audit-module.enum';
import { AuditAction } from '../audit-logs/enums/audit-action.enum';
import {
  planResponsibilityChange,
  ROLE_RESPONSIBILITIES,
  scopeKeysToRevoke,
  type RoleResponsibility,
} from './role-responsibilities.catalog';
import { summariseFinancialAuthority } from './financial-authority.util';
import { SYSTEM_ROLE } from '../common/auth/system-roles';
import {
  assertCanChangeRoleDefinitions,
  assertCanEditRole,
  assertCanGrantPermissions,
  type PrivilegeActor,
} from '../roles/role-privilege.util';

/** Always hold every responsibility; never shown as a choice and never lose access. */
const ADMIN_ROLE_KEYS: string[] = [SYSTEM_ROLE.SUPER_ADMIN, SYSTEM_ROLE.ADMIN];

type RoleRow = { id: string; name: string; systemKey: string | null; keys: Set<string> };

const isAdminRole = (r: RoleRow) => ADMIN_ROLE_KEYS.includes(r.systemKey ?? '');

/**
 * Role responsibilities — give a plain-language job (e.g. "Create payroll") to roles.
 * Writes the underlying RolePermission rows, so the Roles & permissions page stays in sync.
 */
@Injectable()
export class RoleResponsibilitiesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditLogsService,
  ) {}

  private async loadRoles(): Promise<RoleRow[]> {
    const roles = await this.prisma.role.findMany({
      where: { deletedAt: null },
      select: {
        id: true,
        name: true,
        systemKey: true,
        rolePermissions: { select: { permission: { select: { key: true } } } },
      },
      orderBy: { name: 'asc' },
    });
    return roles.map((r) => ({
      id: r.id,
      name: r.name,
      systemKey: r.systemKey,
      keys: new Set(r.rolePermissions.map((rp) => rp.permission.key)),
    }));
  }

  private summarise(
    responsibility: RoleResponsibility,
    roles: RoleRow[],
    existingKeys: Set<string>,
  ) {
    // The whole job: its own permissions and the access it needs to use them.
    const act = [...responsibility.act, ...(responsibility.scope ?? [])].filter((k) =>
      existingKeys.has(k),
    );
    // Financial authorisation is not implied by an admin role, so admin roles are a choice there.
    const choosable = responsibility.explicitOnly
      ? roles
      : roles.filter((r) => !isAdminRole(r));
    const held = (r: RoleRow) => act.filter((k) => r.keys.has(k)).length;
    return {
      key: responsibility.key,
      label: responsibility.label,
      description: responsibility.description,
      explicitOnly: Boolean(responsibility.explicitOnly),
      /** Roles that can do the whole job today. */
      roleIds: choosable
        .filter((r) => act.length > 0 && held(r) === act.length)
        .map((r) => r.id),
      /** Roles that can do part of it (saving will give them all of it, or remove it). */
      partialRoleIds: choosable
        .filter((r) => held(r) > 0 && held(r) < act.length)
        .map((r) => r.id),
    };
  }

  private async existingPermissionKeys() {
    const rows = await this.prisma.permission.findMany({
      where: { deletedAt: null },
      select: { id: true, key: true },
    });
    return new Map(rows.map((p) => [p.key, p.id]));
  }

  async list() {
    const [roles, permissionIds] = await Promise.all([
      this.loadRoles(),
      this.existingPermissionKeys(),
    ]);
    const existing = new Set(permissionIds.keys());
    return {
      message: 'Role responsibilities',
      data: {
        adminRoles: roles
          .filter((r) => isAdminRole(r))
          .map((r) => r.name),
        /** Admin roles as a choice, for the jobs an admin role does not hold automatically. */
        adminRoleOptions: roles
          .filter((r) => isAdminRole(r))
          .map((r) => ({ id: r.id, name: r.name })),
        roles: roles
          .filter((r) => !isAdminRole(r))
          .map((r) => ({ id: r.id, name: r.name })),
        responsibilities: ROLE_RESPONSIBILITIES.map((x) =>
          this.summarise(x, roles, existing),
        ),
      },
    };
  }

  /**
   * Which active users can prepare, approve, close, pay and audit carer pay today, and where
   * nobody can. Read-only: nobody is given anything here.
   */
  async financialAuthority() {
    const users = await this.prisma.user.findMany({
      where: { deletedAt: null, isActive: true },
      select: {
        id: true,
        firstName: true,
        lastName: true,
        email: true,
        userRoles: {
          where: { role: { deletedAt: null } },
          select: {
            role: {
              select: {
                name: true,
                systemKey: true,
                rolePermissions: { select: { permission: { select: { key: true } } } },
              },
            },
          },
        },
      },
      orderBy: [{ firstName: 'asc' }, { lastName: 'asc' }],
    });
    return {
      message: 'Financial authority',
      data: summariseFinancialAuthority(
        users.map((u) => ({
          id: u.id,
          name: [u.firstName, u.lastName].filter(Boolean).join(' ').trim() || u.email,
          roles: u.userRoles.map((ur) => ({
            name: ur.role.name,
            systemKey: ur.role.systemKey,
            permissions: ur.role.rolePermissions.map((rp) => rp.permission.key),
          })),
        })),
      ),
    };
  }

  async assign(actor: PrivilegeActor, key: string, roleIds: string[]) {
    const actorId = actor.id;
    assertCanChangeRoleDefinitions(actor);
    const responsibility = ROLE_RESPONSIBILITIES.find((x) => x.key === key);
    if (!responsibility)
      throw new NotFoundException('Responsibility not found');

    const [roles, permissionIds] = await Promise.all([
      this.loadRoles(),
      this.existingPermissionKeys(),
    ]);
    const existing = new Set(permissionIds.keys());
    const before = this.summarise(responsibility, roles, existing);

    const adminIds = responsibility.explicitOnly
      ? []
      : roles.filter((r) => isAdminRole(r)).map((r) => r.id);
    const known = new Set(roles.map((r) => r.id));
    const selected = [...new Set(roleIds)].filter(
      (id) => known.has(id) && !adminIds.includes(id),
    );
    const plan = planResponsibilityChange(
      responsibility,
      roles.map((r) => r.id),
      selected,
      adminIds,
    );
    // QA-V4-001: no escalation through responsibilities either. Every role whose permissions change must be
    // one the actor may edit, and nothing is given that the actor does not hold.
    for (const change of [...plan.grant, ...plan.revoke]) {
      const role = roles.find((r) => r.id === change.roleId);
      if (!role) continue;
      assertCanEditRole(actor, { name: role.name, systemKey: role.systemKey, permissionKeys: [...role.keys] });
    }
    for (const g of plan.grant) {
      const role = roles.find((r) => r.id === g.roleId);
      assertCanGrantPermissions(actor, role?.name ?? 'this', g.keys);
    }
    const idsFor = (keys: string[]) =>
      keys
        .map((k) => permissionIds.get(k))
        .filter((id): id is string => Boolean(id));

    await this.prisma.$transaction(async (tx) => {
      for (const g of plan.grant) {
        const ids = idsFor(g.keys);
        if (ids.length) {
          await tx.rolePermission.createMany({
            data: ids.map((permissionId) => ({
              roleId: g.roleId,
              permissionId,
            })),
            skipDuplicates: true,
          });
        }
      }
      for (const r of plan.revoke) {
        const held = roles.find((role) => role.id === r.roleId)?.keys ?? new Set<string>();
        const remaining = new Set([...held].filter((k) => !r.keys.includes(k)));
        const ids = idsFor([...r.keys, ...scopeKeysToRevoke(responsibility, remaining)]);
        if (ids.length) {
          await tx.rolePermission.deleteMany({
            where: { roleId: r.roleId, permissionId: { in: ids } },
          });
        }
      }
    });

    const nameById = new Map(roles.map((r) => [r.id, r.name]));
    await this.audit.logAudit({
      userId: actorId,
      module: AuditModule.ROLE,
      action: AuditAction.ROLE_RESPONSIBILITY_UPDATED,
      recordType: 'RoleResponsibility',
      recordId: key,
      description: `"${responsibility.label}" given to ${
        selected.map((id) => nameById.get(id)).join(', ') || 'admins only'
      }`,
      oldValues: { roles: before.roleIds.map((id) => nameById.get(id)) },
      newValues: { roles: selected.map((id) => nameById.get(id)) },
    });

    const after = this.summarise(
      responsibility,
      await this.loadRoles(),
      existing,
    );
    return { message: 'Responsibility saved', data: after };
  }
}
