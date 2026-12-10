import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { AuditLogsService } from '../audit-logs/audit-logs.service';
import { AuditModule } from '../audit-logs/enums/audit-module.enum';
import { AuditAction } from '../audit-logs/enums/audit-action.enum';
import { INDEPENDENT_REVIEWER_ROLE } from '../common/auth/independent-reviewer';
import {
  SYSTEM_ROLE,
  isReservedSystemRoleName,
  isSystemRoleKey,
  normaliseRoleName,
} from '../common/auth/system-roles';
import {
  PrivilegeEscalationError,
  assertCanChangeRoleDefinitions,
  assertCanEditRole,
  assertCanGrantPermissions,
  type PrivilegeActor,
} from './role-privilege.util';

/** Plain explanation shown for a built-in role (admin "locked" badge). */
export const SYSTEM_ROLE_LOCK_REASON =
  'Built-in role: CareFlow recognises it by a fixed key, so it cannot be renamed, switched off or deleted. Its permissions can be changed by people allowed to.';

const MAX_ROLE_NAME = 80;

/**
 * Roles & permissions (QA-V4-001).
 *
 * - Built-in roles carry an immutable `systemKey`; they cannot be renamed, switched off or deleted
 *   (also enforced by the database trigger `identity.role_system_guard`).
 * - Role names are unique, case-insensitively, and no role may take a built-in role's name.
 * - Role definitions are organisation-wide: only company-wide office users change them, never beyond
 *   their own permissions, and only a Super Admin changes a company-wide built-in role.
 * - Every change, and every refused attempt, is audited with old and new values.
 */
@Injectable()
export class RolesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditLogsService,
  ) {}

  list() {
    return this.prisma.role.findMany({
      where: { deletedAt: null },
      orderBy: { name: 'asc' },
      include: {
        rolePermissions: {
          where: { permission: { deletedAt: null } },
          include: { permission: { select: { id: true, key: true, description: true } } },
        },
        _count: { select: { userRoles: true } },
      },
    });
  }

  async listMapped() {
    const rows = await this.list();
    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      description: r.description,
      isActive: r.isActive,
      /** Built-in role key (null for roles the organisation made). */
      systemKey: r.systemKey,
      isSystem: isSystemRoleKey(r.systemKey),
      /** Why name and on/off cannot be changed (null when they can). */
      lockedReason: isSystemRoleKey(r.systemKey) ? SYSTEM_ROLE_LOCK_REASON : null,
      createdAt: r.createdAt,
      updatedAt: r.updatedAt,
      userCount: r._count.userRoles,
      permissions: r.rolePermissions.map((rp) => ({
        id: rp.permission.id,
        key: rp.permission.key,
        description: rp.permission.description,
      })),
    }));
  }

  async create(actor: PrivilegeActor, data: { name: string; description?: string }) {
    const name = this.cleanName(data.name);
    await this.guarded(actor, null, 'roles.create', { name }, async () => {
      assertCanChangeRoleDefinitions(actor);
    });
    await this.assertNameAvailable(name);
    const role = await this.prisma.role
      .create({
        data: { name, description: data.description?.trim() || null, createdById: actor.id, updatedById: actor.id },
      })
      .catch((e) => this.rethrowNameTaken(e, name));
    await this.audit.logAudit({
      userId: actor.id,
      module: AuditModule.ROLE,
      action: AuditAction.ROLE_CREATED,
      recordType: 'Role',
      recordId: role.id,
      description: `Role "${role.name}" created`,
      newValues: { name: role.name, description: role.description, isActive: role.isActive },
      metadata: { actorRoleKeys: actor.roleKeys ?? [] },
    });
    return role;
  }

  async update(actor: PrivilegeActor, id: string, data: { name?: string; description?: string; isActive?: boolean }) {
    const role = await this.loadRole(id);
    const name = data.name !== undefined ? this.cleanName(data.name) : undefined;
    const renaming = name !== undefined && name !== role.name;
    const switchingOff = data.isActive === false && role.isActive;
    const attempted = { name, description: data.description, isActive: data.isActive };

    await this.guarded(actor, role.id, 'roles.update', attempted, async () => {
      assertCanChangeRoleDefinitions(actor);
      assertCanEditRole(actor, this.forPrivilege(role));
      if (isSystemRoleKey(role.systemKey) && (renaming || data.isActive !== undefined && data.isActive !== role.isActive)) {
        throw new PrivilegeEscalationError(
          `The ${role.name} role is built in: it cannot be renamed or switched off. ${SYSTEM_ROLE_LOCK_REASON}`,
          'SYSTEM_ROLE_LOCKED',
          { role: role.name, systemKey: role.systemKey },
        );
      }
    });
    if (renaming) await this.assertNameAvailable(name!, role.id);

    const updated = await this.prisma.role
      .update({
        where: { id },
        data: {
          ...(renaming ? { name } : {}),
          ...(data.description !== undefined ? { description: data.description.trim() || null } : {}),
          ...(data.isActive !== undefined ? { isActive: data.isActive } : {}),
          updatedById: actor.id,
        },
      })
      .catch((e) => this.rethrowNameTaken(e, name ?? role.name));

    await this.audit.logAudit({
      userId: actor.id,
      module: AuditModule.ROLE,
      action: AuditAction.ROLE_UPDATED,
      recordType: 'Role',
      recordId: role.id,
      description: switchingOff
        ? `Role "${role.name}" switched off (${role._count.userRoles} user(s) lose its permissions)`
        : `Role "${role.name}" updated`,
      oldValues: { name: role.name, description: role.description, isActive: role.isActive },
      newValues: { name: updated.name, description: updated.description, isActive: updated.isActive },
      metadata: { systemKey: role.systemKey, usersHoldingRole: role._count.userRoles, actorRoleKeys: actor.roleKeys ?? [] },
    });
    return updated;
  }

  async setPermissions(actor: PrivilegeActor, roleId: string, permissionKeys: string[]) {
    const role = await this.loadRole(roleId);
    const uniqueKeys = [...new Set(permissionKeys.map((k) => k.trim()).filter(Boolean))];

    if (role.systemKey === SYSTEM_ROLE.INDEPENDENT_REVIEWER && uniqueKeys.length) {
      throw new BadRequestException(`The ${INDEPENDENT_REVIEWER_ROLE} role has no permissions: access comes only from each survey's grant.`);
    }

    const permissions = uniqueKeys.length
      ? await this.prisma.permission.findMany({
          where: { key: { in: uniqueKeys }, deletedAt: null },
          select: { id: true, key: true },
        })
      : [];
    if (permissions.length !== uniqueKeys.length) {
      const found = new Set(permissions.map((p) => p.key));
      const missing = uniqueKeys.filter((k) => !found.has(k));
      throw new BadRequestException(`Unknown permission keys: ${missing.join(', ')}`);
    }

    const before = role.rolePermissions.map((rp) => rp.permission.key).sort();
    const beforeSet = new Set(before);
    const added = uniqueKeys.filter((k) => !beforeSet.has(k)).sort();
    const removed = before.filter((k) => !uniqueKeys.includes(k));

    // No escalation: an organisation-wide actor, allowed to edit this role (company-wide built-in roles:
    // Super Admin only; never a role above their own permissions), giving only permissions they hold.
    await this.guarded(actor, role.id, 'roles.setPermissions', { added, removed }, async () => {
      assertCanChangeRoleDefinitions(actor);
      assertCanEditRole(actor, this.forPrivilege(role));
      assertCanGrantPermissions(actor, role.name, added);
    });

    await this.prisma.$transaction(async (tx) => {
      await tx.rolePermission.deleteMany({ where: { roleId } });
      if (permissions.length > 0) {
        await tx.rolePermission.createMany({
          data: permissions.map((p) => ({ roleId, permissionId: p.id })),
        });
      }
      await tx.role.update({ where: { id: roleId }, data: { updatedById: actor.id } });
      if (added.length || removed.length) {
        await this.audit.logAudit({
          tx,
          userId: actor.id,
          module: AuditModule.PERMISSION,
          action: added.length ? AuditAction.PERMISSION_ASSIGNED : AuditAction.PERMISSION_REMOVED,
          recordType: 'Role',
          recordId: role.id,
          description: `Permissions of role "${role.name}" changed: ${added.length} added, ${removed.length} removed`,
          oldValues: { permissions: before },
          newValues: { permissions: [...uniqueKeys].sort() },
          metadata: {
            added,
            removed,
            systemKey: role.systemKey,
            usersHoldingRole: role._count.userRoles,
            actorRoleKeys: actor.roleKeys ?? [],
          },
        });
      }
    });

    return this.listMapped().then((rows) => rows.find((r) => r.id === roleId)!);
  }

  // ─── helpers ──────────────────────────────────────────────────────────────

  private async loadRole(id: string) {
    const role = await this.prisma.role.findFirst({
      where: { id, deletedAt: null },
      include: {
        rolePermissions: {
          where: { permission: { deletedAt: null } },
          include: { permission: { select: { key: true } } },
        },
        _count: { select: { userRoles: true } },
      },
    });
    if (!role) throw new NotFoundException('Role not found');
    return role;
  }

  private forPrivilege(role: Awaited<ReturnType<RolesService['loadRole']>>) {
    return {
      id: role.id,
      name: role.name,
      systemKey: role.systemKey,
      permissionKeys: role.rolePermissions.map((rp) => rp.permission.key),
    };
  }

  private cleanName(raw: string): string {
    const name = raw.normalize('NFKC').trim().replace(/\s+/g, ' ');
    if (!name) throw new BadRequestException('Give the role a name.');
    if (name.length > MAX_ROLE_NAME) throw new BadRequestException(`A role name is at most ${MAX_ROLE_NAME} characters.`);
    return name;
  }

  /** Unique (case-insensitive) among all roles, and never a built-in role's name. */
  private async assertNameAvailable(name: string, exceptId?: string) {
    if (isReservedSystemRoleName(name)) {
      throw new ConflictException(`"${name}" is the name of a built-in role. Choose another name.`);
    }
    const others = await this.prisma.role.findMany({
      where: { name: { equals: name, mode: 'insensitive' }, ...(exceptId ? { NOT: { id: exceptId } } : {}) },
      select: { id: true, name: true },
    });
    if (others.some((r) => normaliseRoleName(r.name) === normaliseRoleName(name))) {
      throw new ConflictException(`A role called "${name}" already exists.`);
    }
  }

  private rethrowNameTaken(e: unknown, name: string): never {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
      throw new ConflictException(`A role called "${name}" already exists.`);
    }
    if (e instanceof Prisma.PrismaClientUnknownRequestError && /CF_ROLE_/.test(e.message)) {
      throw new ConflictException('Built-in roles cannot be renamed, switched off or deleted.');
    }
    throw e;
  }

  /** Runs the privilege checks; a refusal is audited as a security event, then rethrown. */
  private async guarded(
    actor: PrivilegeActor,
    roleId: string | null,
    route: string,
    attempted: Record<string, unknown>,
    check: () => Promise<void>,
  ) {
    try {
      await check();
    } catch (e) {
      if (e instanceof PrivilegeEscalationError) {
        await this.audit.logAudit({
          userId: actor.id,
          module: AuditModule.ROLE,
          action: AuditAction.PRIVILEGE_ESCALATION_REFUSED,
          recordType: 'Role',
          recordId: roleId ?? undefined,
          description: e.message,
          newValues: { attempted },
          metadata: { route, code: e.code, ...e.detail, actorRoleKeys: actor.roleKeys ?? [] },
        });
      }
      throw e;
    }
  }
}
