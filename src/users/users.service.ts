import { ORGANISATION_GENERAL_SETTINGS_ID } from '../organisation-general-settings/organisation-general-settings.constants';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { randomBytes } from 'crypto';
import { Prisma } from '@prisma/client';
import { hashPassword } from '../common/utils/password.util';
import { endAllSignInSessions } from '../auth/sign-in-sessions/sign-in-sessions.service';
import { activeSignInLocks, clearSignInLock } from '../auth/sign-in-lock/sign-in-lock.util';
import { afterOfficePasswordSet } from '../auth/sign-in-lock/sign-in-protection.util';
import { PrismaService } from '../prisma/prisma.service';
import { AuditLogsService } from '../audit-logs/audit-logs.service';
import { AuditModule } from '../audit-logs/enums/audit-module.enum';
import { AuditAction } from '../audit-logs/enums/audit-action.enum';
import { resolveScopeType } from '../common/org-scope/org-scope.types';
import { INDEPENDENT_REVIEWER_ROLE, SURVEY_REVIEW_PERMISSION, isReviewerOnly } from '../common/auth/independent-reviewer';
import {
  assertNoOtherOfficeUserWithEmail,
  findOfficeUserByEmail,
  normaliseAccountEmail,
} from '../common/email/account-email.util';
import {
  BRANCH_SCOPED_SYSTEM_ROLES,
  COMPANY_WIDE_SYSTEM_ROLES,
  SYSTEM_ROLE,
  isSystemRoleKey,
  maxSystemRoleRank,
  systemKeysOf,
} from '../common/auth/system-roles';
import {
  PrivilegeEscalationError,
  assertCanAssignRoles,
  assertCanManageUser,
  isBranchLimited,
  type PrivilegeActor,
} from '../roles/role-privilege.util';
import { CarePolicyService } from '../care-policies/care-policy.service';
import {
  assertOfficeUserAccess,
  officeUserAccessGap,
  OFFICE_USER_NO_ACCESS_RULE,
  type OfficeUserNoAccessMode,
} from './office-user-access.util';

/** An office user acting on another (from the signed-in RequestUser). */
export type UserAdminActor = PrivilegeActor & { roles?: string[] };

/** Roles and permissions that count for a user: active, not deleted roles and permissions only. */
const ACTIVE_ROLE_WITH_PERMISSIONS = {
  where: { role: { deletedAt: null, isActive: true } },
  include: {
    role: {
      include: {
        rolePermissions: {
          where: { permission: { deletedAt: null, isActive: true } },
          include: { permission: { select: { key: true } } },
        },
      },
    },
  },
} as const;

@Injectable()
export class UsersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditLogsService,
    private readonly carePolicies: CarePolicyService,
  ) {}

  private noAccessMode(): Promise<OfficeUserNoAccessMode> {
    return this.carePolicies.value<OfficeUserNoAccessMode>(OFFICE_USER_NO_ACCESS_RULE);
  }

  /**
   * A new office user with their roles and branches in one go (U-2). The roles and branches are checked before
   * anything is saved, and the person is taken out again if giving them fails, so nobody is left behind with an
   * account that opens an empty system.
   */
  async createOfficeUser(
    actor: UserAdminActor & { permissions?: string[] },
    data: Parameters<UsersService['createInvited']>[0] & {
      roleNames?: string[];
      locationIds?: string[];
      confirmNoAccess?: boolean;
    },
  ) {
    const { roleNames, locationIds = [], confirmNoAccess = false, ...profile } = data;
    const names = [...new Set((roleNames ?? []).map((n) => n.trim()).filter(Boolean))];
    if ((names.length || locationIds.length) && !(actor.permissions ?? []).includes('roles.manage')) {
      throw new ForbiddenException('You cannot give roles or branches. Ask someone who manages roles.');
    }
    const mode = await this.noAccessMode();
    // A caller that says nothing about roles (older screens) gives them in a second step: only "Refuse" stops it.
    if (roleNames || mode === 'REFUSE') {
      const roles = names.length
        ? await this.prisma.role.findMany({
            where: { name: { in: names }, deletedAt: null, isActive: true },
            select: { systemKey: true },
          })
        : [];
      const staffRecordBranches = locationIds.length
        ? null
        : await this.employmentLocationIdsForEmail(normaliseAccountEmail(profile.email));
      assertOfficeUserAccess(
        officeUserAccessGap({
          roleCount: names.length,
          roleKeys: systemKeysOf(roles),
          branchCount: locationIds.length,
          staffRecordBranchCount: staffRecordBranches?.length ?? 0,
        }),
        mode,
        confirmNoAccess,
      );
    }

    const user = await this.createInvited(profile);
    try {
      if (names.length) await this.setUserRoles(actor, user.id, names, true);
      if (locationIds.length) await this.setUserLocations(actor, user.id, locationIds, true);
    } catch (e) {
      await this.prisma.$transaction([
        this.prisma.userLocation.deleteMany({ where: { userId: user.id } }),
        this.prisma.userRole.deleteMany({ where: { userId: user.id } }),
        this.prisma.user.delete({ where: { id: user.id } }),
      ]);
      throw e;
    }
    return user;
  }

  async create(data: {
    email: string;
    username?: string;
    firstName?: string;
    lastName?: string;
    passwordHash: string;
    /** The signed-in office user who made this login (marks it as admin-approved). */
    createdById?: string;
  }) {
    // U-1: one address whatever the case typed; refused when another office user has it.
    const email = normaliseAccountEmail(data.email);
    await assertNoOtherOfficeUserWithEmail(this.prisma, email);
    return this.prisma.user.create({
      data: {
        createdById: data.createdById,
        email,
        username: data.username,
        firstName: data.firstName,
        lastName: data.lastName,
        passwordHash: data.passwordHash,
      },
    });
  }

  /** An office user waiting to choose their password (from the welcome email): nobody knows the one stored. */
  async createInvited(data: { email: string; username?: string; firstName?: string; lastName?: string; password?: string; createdById?: string }) {
    // U-1: stored lower-case, and refused when another office user has it in any case (the database
    // index alone compares exact text, so "HR@…" used to pass next to "hr@…").
    const email = normaliseAccountEmail(data.email);
    await assertNoOtherOfficeUserWithEmail(this.prisma, email);
    try {
      return await this.prisma.user.create({
        data: {
          createdById: data.createdById,
          email,
          username: data.username?.trim() || undefined,
          firstName: data.firstName?.trim() || undefined,
          lastName: data.lastName?.trim() || undefined,
          // A password typed by the office, else one nobody knows until they choose theirs from the email.
          passwordHash: await hashPassword(data.password ?? `unset:${randomBytes(32).toString('base64url')}`),
          passwordSetAt: data.password ? new Date() : null,
        },
      });
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
        throw new ConflictException('Another office user already uses this email or username');
      }
      throw e;
    }
  }

  /**
   * Office user for an HTTP response (GET /users/:id): profile, roles and branch assignments only.
   * Never returns credential columns.
   */
  findPublicById(id: string) {
    return this.prisma.user.findFirst({
      where: { id, deletedAt: null },
      select: {
        id: true,
        email: true,
        username: true,
        firstName: true,
        lastName: true,
        isActive: true,
        createdAt: true,
        updatedAt: true,
        userRoles: { select: { role: { select: { id: true, name: true, description: true } } } },
        userLocations: { select: { locationId: true, location: { select: { id: true, name: true } } } },
      },
    });
  }

  /**
   * INTERNAL: the full row, including `passwordHash` and `refreshTokenHash`, for the auth flows
   * (refresh, change password, logout). Never return it from a controller. Use {@link findPublicById}.
   */
  findById(id: string) {
    return this.prisma.user.findFirst({
      where: { id, deletedAt: null },
      include: {
        userRoles: { include: { role: true } },
        userLocations: { select: { locationId: true, location: { select: { id: true, name: true } } } },
      },
    });
  }

  /** U-1: ignores the case it was typed in (sign-in, password reset). */
  findByEmail(email: string) {
    return findOfficeUserByEmail(this.prisma, email);
  }

  findActiveByEmail(email: string) {
    return findOfficeUserByEmail(this.prisma, email, { activeOnly: true });
  }

  async setRefreshTokenHash(userId: string, refreshTokenHash: string) {
    await this.prisma.user.update({
      where: { id: userId },
      data: { refreshTokenHash },
    });
  }

  async clearRefreshToken(userId: string) {
    await this.prisma.user.update({
      where: { id: userId },
      data: { refreshTokenHash: null },
    });
  }

  async updatePassword(userId: string, passwordHash: string) {
    await this.prisma.user.update({
      where: { id: userId },
      data: { passwordHash, refreshTokenHash: null },
    });
    await endAllSignInSessions(this.prisma, 'USER', userId, 'PASSWORD_CHANGED');
    await afterOfficePasswordSet(this.prisma, userId);
  }

  async updateProfile(userId: string, data: { firstName?: string; lastName?: string }) {
    return this.prisma.user.update({
      where: { id: userId },
      data: {
        ...(data.firstName !== undefined ? { firstName: data.firstName.trim() || null } : {}),
        ...(data.lastName !== undefined ? { lastName: data.lastName.trim() || null } : {}),
        updatedAt: new Date(),
      },
    });
  }

  /** Another (non-deleted) user already signs in with this email (case-insensitive). */
  async assertEmailAvailable(email: string, exceptUserId: string) {
    await assertNoOtherOfficeUserWithEmail(this.prisma, email, exceptUserId);
  }

  async updateEmail(userId: string, email: string) {
    return this.prisma.user.update({
      where: { id: userId },
      data: { email: normaliseAccountEmail(email) },
    });
  }

  /**
   * Admin edit of an office user: name and sign-in email. Same privilege / branch rules as changing roles.
   * Nobody sets someone else's password: they choose it from an emailed link.
   */
  async updateOfficeUser(
    actor: UserAdminActor,
    userId: string,
    data: {
      firstName?: string;
      lastName?: string;
      email?: string;
      password?: string;
    },
  ) {
    const target = await this.loadManagedTarget(userId);
    await this.assertCanManageTarget(actor, target, 'users.update');

    // U-1: stored lower-case; an email that differs only in case is saved lower-case too.
    const email = data.email?.trim()
      ? normaliseAccountEmail(data.email)
      : undefined;
    const emailChanged = Boolean(email) && email !== target.email;
    if (emailChanged) await this.assertEmailAvailable(email!, userId);
    const passwordHash = data.password ? await hashPassword(data.password) : undefined;

    const updated = await this.prisma.user.update({
      where: { id: userId },
      data: {
        ...(data.firstName !== undefined
          ? { firstName: data.firstName.trim() || null }
          : {}),
        ...(data.lastName !== undefined
          ? { lastName: data.lastName.trim() || null }
          : {}),
        ...(emailChanged ? { email } : {}),
        ...(passwordHash ? { passwordHash, passwordSetAt: new Date(), refreshTokenHash: null } : {}),
      },
    });
    if (passwordHash) {
      // A new password signs them out on every device; one password: their linked Care app account gets it too.
      await endAllSignInSessions(this.prisma, 'USER', userId, 'PASSWORD_CHANGED');
      // SEC-1: the office gave them a new password, so a lock from wrong passwords ends too.
      await afterOfficePasswordSet(this.prisma, userId);
      const linked = await this.prisma.employeePortalAccount.findFirst({ where: { userId, deletedAt: null }, select: { id: true } });
      if (linked) {
        await this.prisma.employeePortalAccount.update({
          where: { id: linked.id },
          data: { passwordHash, passwordSetAt: new Date(), refreshTokenHash: null, lastSeenAt: null },
        });
        await endAllSignInSessions(this.prisma, 'EMPLOYEE_APP', linked.id, 'PASSWORD_CHANGED');
      }
    }

    await this.audit.logAudit({
      userId: actor.id,
      module: AuditModule.USER,
      action: AuditAction.USER_PROFILE_UPDATED,
      recordType: 'User',
      recordId: userId,
      description: `Office user ${updated.email} updated${passwordHash ? ' (new password set by the office)' : ''}`,
      oldValues: {
        firstName: target.firstName,
        lastName: target.lastName,
        email: target.email,
      },
      newValues: {
        firstName: updated.firstName,
        lastName: updated.lastName,
        email: updated.email,
        passwordChanged: Boolean(passwordHash),
      },
    });
    return updated;
  }

  async getAuthContext(userId: string) {
    const user = await this.prisma.user.findFirst({
      where: { id: userId, deletedAt: null, isActive: true },
      include: {
        // A switched-off or deleted role, and a deleted permission, give nothing.
        userRoles: ACTIVE_ROLE_WITH_PERMISSIONS,
        userLocations: {
          select: {
            locationId: true,
            location: { select: { id: true, name: true } },
          },
        },
      },
    });
    if (!user) return null;

    const roles = user.userRoles.map((ur) => ur.role.name);
    // Privilege comes from the immutable system key of each built-in role, never from its name (QA-V4-001).
    const roleKeys = systemKeysOf(user.userRoles.map((ur) => ur.role));
    const permissions = Array.from(
      new Set(
        user.userRoles.flatMap((ur) =>
          ur.role.rolePermissions.map((rp) => rp.permission.key),
        ),
      ),
    );
    // An independent survey reviewer (only role "Independent reviewer", no branch) may record answers
    // on the surveys granted, and only while a grant is live. A staff account never gets it.
    if (isReviewerOnly({ roles, roleKeys }) && !user.userLocations.length) {
      const now = new Date();
      const reviewing = await this.prisma.surveyReviewerGrant.count({
        where: { userId: user.id, revokedAt: null, validFrom: { lte: now }, validTo: { gte: now }, survey: { deletedAt: null } },
      });
      if (reviewing && !permissions.includes(SURVEY_REVIEW_PERMISSION)) permissions.push(SURVEY_REVIEW_PERMISSION);
    }

    const explicitLocationIds = user.userLocations.map((ul) => ul.locationId);
    const assignedLocationIds = await this.resolveAssignedLocationIds({
      email: user.email,
      roleKeys,
      explicitLocationIds,
    });
    // If locations are restricted, expose branch scope even for legacy roles (e.g. HR).
    const scopeType =
      assignedLocationIds !== null ? 'branch' : resolveScopeType(roleKeys);

    const assignedLocations =
      assignedLocationIds === null
        ? null
        : await this.resolveAssignedLocationLabels(
            assignedLocationIds,
            user.userLocations.map((ul) => ul.location),
          );

    return {
      id: user.id,
      email: user.email,
      firstName: user.firstName ?? undefined,
      lastName: user.lastName ?? undefined,
      username: user.username ?? undefined,
      roles,
      roleKeys,
      permissions,
      accountKind: 'user' as const,
      /** null = unrestricted (all locations). Array = header picker + API ACL. */
      assignedLocationIds,
      /** Same as assignedLocationIds with display names for the header (null when unrestricted). */
      assignedLocations,
      scopeType,
    };
  }

  private async resolveAssignedLocationLabels(
    locationIds: string[],
    alreadyLoaded: Array<{ id: string; name: string }>,
  ): Promise<Array<{ id: string; name: string }>> {
    if (!locationIds.length) return [];
    const byId = new Map(alreadyLoaded.map((l) => [l.id, l.name]));
    const missing = locationIds.filter((id) => !byId.has(id));
    if (missing.length) {
      const rows = await this.prisma.location.findMany({
        where: { id: { in: missing }, deletedAt: null },
        select: { id: true, name: true },
      });
      for (const row of rows) byId.set(row.id, row.name);
    }
    return locationIds.map((id) => ({
      id,
      name: byId.get(id)?.trim() || 'Location',
    }));
  }

  /**
   * Super Admin / Admin / Master Staff Allocation: always unrestricted (null).
   * Everyone else:
   *   1) explicit UserLocation rows
   *   2) else employment locations via email match
   *   3) else [] — header shows no branches (never company-wide by default)
   */
  private async resolveAssignedLocationIds(params: {
    email: string;
    roleKeys: string[];
    explicitLocationIds: string[];
  }): Promise<string[] | null> {
    // Company/platform built-in roles (by system key, never by name) ignore UserLocation.
    if (COMPANY_WIDE_SYSTEM_ROLES.some((k) => params.roleKeys.includes(k))) {
      return null;
    }

    if (params.explicitLocationIds.length) {
      return [...new Set(params.explicitLocationIds)];
    }

    const employmentIds = await this.employmentLocationIdsForEmail(params.email);
    if (employmentIds?.length) return employmentIds;

    // Manager / HR / Care Coordinator / Branch Admin / Staff Allocation, etc.:
    // no assignment ⇒ no branch access (do not fall back to "all locations").
    return [];
  }

  private async employmentLocationIdsForEmail(email: string): Promise<string[] | null> {
    const personal = await this.prisma.employeePersonalDetail.findFirst({
      where: {
        email: { equals: email, mode: 'insensitive' },
        employee: { deletedAt: null },
      },
      select: {
        employee: {
          select: {
            employment: {
              select: {
                locationId: true,
                baseLocationId: true,
                floorLocations: { select: { locationId: true } },
              },
            },
          },
        },
      },
    });

    const employment = personal?.employee?.employment;
    if (!employment) return null;

    const ids = new Set<string>();
    if (employment.locationId) ids.add(employment.locationId);
    if (employment.baseLocationId) ids.add(employment.baseLocationId);
    for (const floor of employment.floorLocations) {
      ids.add(floor.locationId);
    }
    return ids.size ? [...ids] : null;
  }

  /** The user being changed, with the roles and permissions that count for privilege checks. */
  private async loadManagedTarget(userId: string) {
    const target = await this.prisma.user.findFirst({
      where: { id: userId, deletedAt: null },
      include: { userRoles: ACTIVE_ROLE_WITH_PERMISSIONS, userLocations: true },
    });
    if (!target) throw new NotFoundException('User not found');
    return target;
  }

  /** QA-V4-001: an office user changes only users at or below their own access, inside their branches. */
  private async assertCanManageTarget(
    actor: UserAdminActor,
    target: Awaited<ReturnType<UsersService['loadManagedTarget']>>,
    route: string,
  ) {
    try {
      assertCanManageUser(actor, {
        roleKeys: systemKeysOf(target.userRoles.map((ur) => ur.role)),
        customRolePermissionKeys: target.userRoles
          .filter((ur) => !isSystemRoleKey(ur.role.systemKey))
          .flatMap((ur) => ur.role.rolePermissions.map((rp) => rp.permission.key)),
        locationIds: target.userLocations.map((ul) => ul.locationId),
      });
    } catch (e) {
      await this.auditRefusal(actor, target.id, route, e);
      throw e;
    }
  }

  /** A refused escalation attempt is a security event: record who tried what. */
  private async auditRefusal(actor: UserAdminActor, targetUserId: string, route: string, e: unknown, attempted?: unknown) {
    if (!(e instanceof PrivilegeEscalationError)) return;
    await this.audit.logAudit({
      userId: actor.id,
      module: AuditModule.USER,
      action: AuditAction.PRIVILEGE_ESCALATION_REFUSED,
      recordType: 'User',
      recordId: targetUserId,
      description: e.message,
      newValues: attempted === undefined ? undefined : { attempted },
      metadata: { route, code: e.code, ...e.detail, actorRoleKeys: actor.roleKeys ?? [] },
    });
  }

  /** The user, once it is certain this office user may manage them (a refusal is audited). */
  async assertCanManageById(actor: UserAdminActor, userId: string, route: string) {
    const target = await this.loadManagedTarget(userId);
    await this.assertCanManageTarget(actor, target, route);
    return { id: target.id, email: target.email, firstName: target.firstName };
  }

  /** SEC-1: another office user takes the lock off before it runs out. Only people you can manage. */
  async unlockSignIn(actor: UserAdminActor, userId: string) {
    if (actor.id === userId) throw new ForbiddenException('Ask another office user to unlock your account.');
    const target = await this.assertCanManageById(actor, userId, 'users.unlock');
    const lock = await clearSignInLock(this.prisma, 'USER', userId);
    if (!lock) return { message: 'This account isn’t locked', data: { id: userId, wasLocked: false } };
    await this.audit.logAudit({
      userId: actor.id,
      module: AuditModule.USER,
      action: AuditAction.ACCOUNT_UNLOCKED,
      recordType: 'User',
      recordId: userId,
      description: `Office user ${target.email} unlocked`,
      oldValues: { lockedUntil: lock.lockedUntil.toISOString(), failedCount: lock.failedCount },
      metadata: { route: 'users.unlock' },
    });
    return { message: 'Account unlocked', data: { id: userId, wasLocked: true } };
  }

  async listUsers(actor?: UserAdminActor) {
    const rows = await this.prisma.user.findMany({
      where: { deletedAt: null },
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        email: true,
        username: true,
        firstName: true,
        lastName: true,
        isActive: true,
        createdAt: true,
        passwordSetAt: true,
        userRoles: { select: { role: { select: { id: true, name: true, systemKey: true } } } },
        twoStep: { select: { enrolledAt: true } },
        userLocations: {
          select: { locationId: true, location: { select: { id: true, name: true } } },
        },
      },
    });

    const gapOf = (u: (typeof rows)[number], staffRecordBranchCount = 0) =>
      officeUserAccessGap({
        roleCount: u.userRoles.length,
        roleKeys: systemKeysOf(u.userRoles.map((ur) => ur.role)),
        branchCount: u.userLocations.length,
        staffRecordBranchCount,
      });
    // Only those who look like they have no branch need their staff record checked.
    const branchesFromStaffRecord = new Map<string, number>();
    for (const u of rows.filter((r) => gapOf(r) === 'NO_BRANCH')) {
      branchesFromStaffRecord.set(u.id, (await this.employmentLocationIdsForEmail(u.email))?.length ?? 0);
    }

    const locks = await activeSignInLocks(this.prisma, 'USER');
    let mapped = rows.map((u) => ({
      id: u.id,
      email: u.email,
      username: u.username,
      firstName: u.firstName,
      lastName: u.lastName,
      isActive: u.isActive,
      createdAt: u.createdAt,
      /** Invited, and has not chosen a password yet. */
      invitePending: !u.passwordSetAt,
      /** U-2: they can sign in but see nothing (no role, or no branch for a role that works by branch). */
      accessGap: gapOf(u, branchesFromStaffRecord.get(u.id)),
      /** SEC-1: locked after too many failed sign-ins: when it unlocks by itself, and how many there were. */
      signInLock: locks.get(u.id) ?? null,
      /** SEC-1: when they set up an authenticator app for two-step sign-in (null: not set up). */
      authenticatorSetUpAt: u.twoStep?.enrolledAt ?? null,
      roles: u.userRoles.map((ur) => ur.role),
      locations: u.userLocations.map((ul) => ul.location),
      scopeType: resolveScopeType(systemKeysOf(u.userRoles.map((ur) => ur.role))),
    }));

    if (actor && isBranchLimited(actor)) {
      const allowed = new Set(actor.assignedLocationIds ?? []);
      const actorRank = maxSystemRoleRank(actor.roleKeys);
      mapped = mapped.filter((u) => {
        const rank = maxSystemRoleRank(systemKeysOf(u.roles));
        if (rank > actorRank) return false;
        // Show users in actor branches, or not yet assigned (so Branch Admin can finish setup).
        if (u.locations.length === 0) return rank <= actorRank;
        return u.locations.some((l) => allowed.has(l.id));
      });
    }

    return { data: mapped };
  }

  /**
   * Replace identity roles for a user. Enforces privilege escalation rules.
   */
  async setUserRoles(actor: UserAdminActor, userId: string, roleNames: string[], confirmNoAccess = false) {
    const target = await this.loadManagedTarget(userId);
    await this.assertCanManageTarget(actor, target, 'users.setRoles');

    const uniqueNames = [...new Set(roleNames.map((n) => n.trim()).filter(Boolean))];
    const roles = await this.prisma.role.findMany({
      where: { name: { in: uniqueNames }, deletedAt: null, isActive: true },
      include: {
        rolePermissions: {
          where: { permission: { deletedAt: null, isActive: true } },
          include: { permission: { select: { key: true } } },
        },
      },
    });
    if (roles.length !== uniqueNames.length) {
      const found = new Set(roles.map((r) => r.name));
      const missing = uniqueNames.filter((n) => !found.has(n));
      throw new BadRequestException(`Unknown role(s): ${missing.join(', ')}`);
    }

    // No escalation (QA-V4-001): only roles whose rank and permissions are within the actor's own, and
    // only a Super Admin gives Super Admin, Admin or Master Staff Allocation. Decided by system key.
    try {
      assertCanAssignRoles(
        actor,
        roles.map((r) => ({
          id: r.id,
          name: r.name,
          systemKey: r.systemKey,
          permissionKeys: r.rolePermissions.map((rp) => rp.permission.key),
        })),
      );
    } catch (e) {
      await this.auditRefusal(actor, userId, 'users.setRoles', e, { roles: uniqueNames });
      throw e;
    }

    const oldRoles = target.userRoles.map((ur) => ur.role.name);
    const oldKeys = systemKeysOf(target.userRoles.map((ur) => ur.role));
    const newKeys = systemKeysOf(roles);
    // Never leave the organisation without an active Super Admin (lock-out).
    if (oldKeys.includes(SYSTEM_ROLE.SUPER_ADMIN) && !newKeys.includes(SYSTEM_ROLE.SUPER_ADMIN)) {
      const others = await this.prisma.userRole.count({
        where: {
          userId: { not: userId },
          user: { deletedAt: null, isActive: true },
          role: { systemKey: SYSTEM_ROLE.SUPER_ADMIN, deletedAt: null, isActive: true },
        },
      });
      if (others === 0) {
        throw new BadRequestException('This is the only active Super Admin. Give another person Super Admin first.');
      }
    }
    // Independent survey reviewer accounts stay separate from staff accounts both ways: the role is
    // never combined with another, a staff account never becomes one, and one never gets staff roles
    // (an account made by "Add a reviewer" must not become a way round who may create staff users).
    const wasReviewer = oldRoles.length === 1 && oldKeys[0] === SYSTEM_ROLE.INDEPENDENT_REVIEWER;
    const toReviewer = newKeys.includes(SYSTEM_ROLE.INDEPENDENT_REVIEWER);
    if (toReviewer && uniqueNames.length > 1) {
      throw new BadRequestException(`The ${INDEPENDENT_REVIEWER_ROLE} role is never combined with another role.`);
    }
    if (toReviewer && !wasReviewer) {
      throw new BadRequestException('A staff account cannot be made an independent reviewer. Use "Add a reviewer" on the survey instead.');
    }
    if (wasReviewer && uniqueNames.length && !toReviewer) {
      throw new BadRequestException('An independent reviewer account cannot be given staff roles. Make a separate staff account.');
    }

    // U-2: taking every role away leaves someone who can sign in and open nothing. Branches are saved separately.
    if (!roles.length) {
      assertOfficeUserAccess('NO_ROLE', await this.noAccessMode(), confirmNoAccess);
    }
    // SET-2: General settings › Employee › Allow more than one role. Saving the roles they already have is allowed.
    if (uniqueNames.length > 1 && uniqueNames.some((n) => !oldRoles.includes(n)) && !(await this.moreThanOneRoleAllowed())) {
      throw new BadRequestException(
        'Choose one role. Your organisation allows one role per person (General settings › Employee › Allow more than one role).',
      );
    }

    await this.prisma.$transaction(async (tx) => {
      await tx.userRole.deleteMany({ where: { userId } });
      if (roles.length) {
        await tx.userRole.createMany({
          data: roles.map((r) => ({ userId, roleId: r.id })),
        });
      }
    });

    await this.audit.logAudit({
      userId: actor.id,
      module: AuditModule.USER,
      action: AuditAction.USER_ROLE_CHANGED,
      recordType: 'User',
      recordId: userId,
      oldValues: { roles: oldRoles, roleKeys: oldKeys },
      newValues: { roles: uniqueNames, roleKeys: newKeys },
      metadata: { route: 'users.setRoles', actorRoleKeys: actor.roleKeys ?? [] },
    });

    // Branch-scoped roles without locations: warn via empty ACL (Branch Admin).
    const needsBranch =
      !newKeys.some((k) => COMPANY_WIDE_SYSTEM_ROLES.includes(k)) &&
      (newKeys.some((k) => BRANCH_SCOPED_SYSTEM_ROLES.includes(k)) || roles.some((r) => !isSystemRoleKey(r.systemKey)));

    return {
      message: 'Roles updated',
      data: {
        userId,
        roles: uniqueNames,
        requiresBranchAssignment: needsBranch,
      },
    };
  }

  private async moreThanOneRoleAllowed(): Promise<boolean> {
    const settings = await this.prisma.organisationGeneralSettings.findUnique({
      where: { id: ORGANISATION_GENERAL_SETTINGS_ID },
      select: { allowMultipleRoles: true },
    });
    return settings?.allowMultipleRoles !== false;
  }

  /** Replace UserLocation rows for branch-scoped authorization. */
  async setUserLocations(
    actor: UserAdminActor,
    userId: string,
    locationIds: string[],
    confirmNoAccess = false,
  ) {
    const target = await this.loadManagedTarget(userId);
    await this.assertCanManageTarget(actor, target, 'users.setLocations');

    const uniqueIds = [...new Set(locationIds.filter(Boolean))];
    if (uniqueIds.length) {
      const locations = await this.prisma.location.findMany({
        where: { id: { in: uniqueIds }, deletedAt: null, isActive: true },
        select: { id: true },
      });
      if (locations.length !== uniqueIds.length) {
        throw new BadRequestException('One or more location ids are invalid');
      }
    }

    // Branch-scoped actors may only assign branches they themselves can access.
    if (isBranchLimited(actor)) {
      const allowed = new Set(actor.assignedLocationIds ?? []);
      if (uniqueIds.some((id) => !allowed.has(id))) {
        const err = new PrivilegeEscalationError('Cannot assign a branch outside your scope', 'BRANCH_OUTSIDE_SCOPE');
        await this.auditRefusal(actor, userId, 'users.setLocations', err, { locationIds: uniqueIds });
        throw err;
      }
      // Branch actors must assign at least one of their branches (no company-wide empty ACL via this path).
      if (uniqueIds.length === 0) {
        throw new BadRequestException('Select at least one branch in your scope');
      }
    }

    // U-2: a branch role with no branch sees nothing (unless their staff record gives the branches).
    if (!uniqueIds.length && target.userRoles.length) {
      const staffRecordBranches = await this.employmentLocationIdsForEmail(target.email);
      const gap = officeUserAccessGap({
        roleCount: target.userRoles.length,
        roleKeys: systemKeysOf(target.userRoles.map((ur) => ur.role)),
        branchCount: 0,
        staffRecordBranchCount: staffRecordBranches?.length ?? 0,
      });
      if (gap) assertOfficeUserAccess(gap, await this.noAccessMode(), confirmNoAccess);
    }

    const oldIds = target.userLocations.map((ul) => ul.locationId);

    await this.prisma.$transaction(async (tx) => {
      await tx.userLocation.deleteMany({ where: { userId } });
      if (uniqueIds.length) {
        await tx.userLocation.createMany({
          data: uniqueIds.map((locationId) => ({ userId, locationId })),
        });
      }
    });

    await this.audit.logAudit({
      userId: actor.id,
      module: AuditModule.USER,
      action:
        uniqueIds.length >= oldIds.length
          ? AuditAction.USER_LOCATION_ASSIGNED
          : AuditAction.USER_LOCATION_REMOVED,
      recordType: 'UserLocation',
      recordId: userId,
      oldValues: { locationIds: oldIds },
      newValues: { locationIds: uniqueIds },
      metadata: { route: 'users.setLocations' },
    });

    return {
      message: 'Branch assignments updated',
      data: { userId, locationIds: uniqueIds },
    };
  }
}
