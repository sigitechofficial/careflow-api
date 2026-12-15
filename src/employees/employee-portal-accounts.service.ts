import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { Prisma, SecuritySeverity } from '@prisma/client';
import * as bcrypt from 'bcrypt';
import { endAllSignInSessions } from '../auth/sign-in-sessions/sign-in-sessions.service';
import { PrismaService } from '../prisma/prisma.service';
import { hashPassword } from '../common/utils/password.util';
import type { RequestUser } from '../common/decorators/current-user.decorator';
import { AuditLogsService } from '../audit-logs/audit-logs.service';
import { SecurityEventType } from '../audit-logs/enums/security-event.enum';
import { AuditModule } from '../audit-logs/enums/audit-module.enum';
import { AuditAction } from '../audit-logs/enums/audit-action.enum';
import { shiftLoginStatus } from '../employee-app/shift-login-window';

export const EMPLOYEE_PORTAL_SESSION_PERMISSION = 'employee.portal.session' as const;

@Injectable()
export class EmployeePortalAccountsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditLogs: AuditLogsService,
  ) {}

  async findByEmailForLogin(email: string) {
    const e = email.trim().toLowerCase();
    if (!e) return null;
    return this.prisma.employeePortalAccount.findFirst({
      where: {
        deletedAt: null,
        isEnabled: true,
        email: { equals: e, mode: 'insensitive' },
      },
      include: {
        employee: {
          select: {
            id: true,
            deletedAt: true,
            isActive: true,
            personalDetail: {
              select: {
                firstName: true,
                lastName: true,
                photoUrl: true,
              },
            },
          },
        },
      },
    });
  }

  /** A Care app sign-up waiting for, or refused, office approval (never an office-switched-off account). */
  async findAwaitingApproval(email: string) {
    const e = email.trim().toLowerCase();
    if (!e) return null;
    return this.prisma.employeePortalAccount.findFirst({
      where: {
        deletedAt: null,
        approvalStatus: { in: ['PENDING', 'DECLINED'] },
        email: { equals: e, mode: 'insensitive' },
        employee: { deletedAt: null },
      },
      select: { id: true, passwordHash: true, approvalStatus: true },
    });
  }

  /**
   * Care app account switched off (2 Dec 2026): login says why instead of "Invalid credentials" (only after the
   * right password). `suspended` = the carer is under an active incident suspension; otherwise access is just off
   * (e.g. still off after a suspension was lifted).
   */
  async findSwitchedOff(email: string) {
    const e = email.trim().toLowerCase();
    if (!e) return null;
    const row = await this.prisma.employeePortalAccount.findFirst({
      where: {
        deletedAt: null,
        isEnabled: false,
        email: { equals: e, mode: 'insensitive' },
        employee: { deletedAt: null },
      },
      select: { id: true, passwordHash: true, employeeId: true },
    });
    if (!row) return null;
    const suspended = await this.prisma.incidentCarerSuspension.count({
      where: { employeeId: row.employeeId, deletedAt: null, status: 'ACTIVE' },
    });
    return { ...row, suspended: suspended > 0 };
  }

  async findForRefresh(id: string) {
    return this.prisma.employeePortalAccount.findFirst({
      where: { id, deletedAt: null },
      select: {
        id: true,
        email: true,
        refreshTokenHash: true,
        isEnabled: true,
        deletedAt: true,
        employee: {
          select: { id: true, deletedAt: true, isActive: true },
        },
      },
    });
  }

  async verifyPassword(row: { passwordHash: string }, plain: string): Promise<boolean> {
    return bcrypt.compare(plain, row.passwordHash);
  }

  async setRefreshTokenHash(id: string, refreshTokenHash: string) {
    await this.prisma.employeePortalAccount.update({
      where: { id },
      data: { refreshTokenHash },
    });
  }

  /** The single token from before per-phone sign-ins, once it has been moved onto a sign-in of its own. */
  async clearLegacyRefreshToken(id: string) {
    await this.prisma.employeePortalAccount.update({ where: { id }, data: { refreshTokenHash: null } });
  }

  async clearRefreshToken(id: string) {
    await this.prisma.employeePortalAccount.update({
      where: { id },
      data: { refreshTokenHash: null, lastSeenAt: null },
    });
  }

  async activateSession(
    id: string,
    meta?: { ipAddress?: string | null; userAgent?: string | null },
  ) {
    const now = new Date();
    await this.prisma.employeePortalAccount.update({
      where: { id },
      data: {
        lastLoginAt: now,
        lastSeenAt: now,
        lastLoginIp: meta?.ipAddress ?? null,
        lastLoginUserAgent: meta?.userAgent ?? null,
      },
    });
  }

  async touchLastSeen(id: string) {
    await this.prisma.employeePortalAccount.update({
      where: { id },
      data: { lastSeenAt: new Date() },
    });
  }

  assertLoginable(row: {
    isEnabled: boolean;
    deletedAt: Date | null;
    employee: { deletedAt: Date | null; isActive: boolean };
  }) {
    if (row.deletedAt) throw new UnauthorizedException('Invalid credentials');
    if (!row.isEnabled) throw new UnauthorizedException('Employee app access is not enabled');
    if (row.employee.deletedAt || !row.employee.isActive) {
      throw new UnauthorizedException('Invalid credentials');
    }
  }

  /** Used by JWT strategy on every authenticated employee-app request. */
  async getAuthContextForJwt(accountId: string): Promise<RequestUser | null> {
    const row = await this.prisma.employeePortalAccount.findFirst({
      where: { id: accountId, deletedAt: null, isEnabled: true },
      select: {
        id: true,
        email: true,
        employeeId: true,
        employee: {
          select: {
            id: true,
            deletedAt: true,
            isActive: true,
            personalDetail: {
              select: {
                firstName: true,
                lastName: true,
                photoUrl: true,
              },
            },
          },
        },
      },
    });
    if (!row) return null;
    if (row.employee.deletedAt || !row.employee.isActive) return null;

    return {
      id: row.id,
      email: row.email,
      roles: ['Employee'],
      permissions: [EMPLOYEE_PORTAL_SESSION_PERMISSION],
      accountKind: 'employee',
      employeeId: row.employeeId,
      firstName: row.employee.personalDetail?.firstName,
      lastName: row.employee.personalDetail?.lastName,
      profilePhotoUrl: row.employee.personalDetail?.photoUrl ?? null,
    };
  }

  async getAdminStatus(employeeId: string) {
    await this.ensureEmployeeExists(employeeId);
    const row = await this.prisma.employeePortalAccount.findFirst({
      where: { employeeId, deletedAt: null },
      select: {
        id: true,
        email: true,
        isEnabled: true,
        shiftLoginOverrideUntil: true,
        shiftLoginOverrideReason: true,
        lastLoginAt: true,
        lastSeenAt: true,
        lastLoginUserAgent: true,
        refreshTokenHash: true,
        createdAt: true,
        updatedAt: true,
      },
    });
    if (!row) {
      const personal = await this.prisma.employeePersonalDetail.findFirst({
        where: { employeeId, deletedAt: null },
        select: { email: true },
      });
      return {
        configured: false,
        isEnabled: false,
        email: personal?.email ?? null,
        lastLoginAt: null as string | null,
        lastSeenAt: null as string | null,
        lastLoginUserAgent: null as string | null,
        hasActiveSession: false,
      };
    }
    return {
      configured: true,
      isEnabled: row.isEnabled,
      email: row.email,
      lastLoginAt: row.lastLoginAt?.toISOString() ?? null,
      lastSeenAt: row.lastSeenAt?.toISOString() ?? null,
      lastLoginUserAgent: row.lastLoginUserAgent,
      hasActiveSession:
        Boolean(row.refreshTokenHash) ||
        (await this.prisma.authSession.count({
          where: {
            kind: 'EMPLOYEE_APP',
            accountId: row.id,
            revokedAt: null,
            expiresAt: { gt: new Date() },
          },
        })) > 0,
      shiftLogin: await shiftLoginStatus(this.prisma, row),
    };
  }

  /** SET-2: let this carer sign in outside their shift times until a set time (at most 7 days), or end that. */
  async setShiftLoginOverride(
    actorUserId: string,
    employeeId: string,
    dto: { until?: string | null; reason?: string },
  ) {
    await this.ensureEmployeeExists(employeeId);
    const row = await this.prisma.employeePortalAccount.findFirst({
      where: { employeeId, deletedAt: null },
      select: {
        id: true,
        shiftLoginOverrideUntil: true,
        shiftLoginOverrideReason: true,
      },
    });
    if (!row)
      throw new NotFoundException('This person has no Care app access yet.');
    const until = dto.until ? new Date(dto.until) : null;
    const now = new Date();
    if (
      until &&
      (until <= now || until.getTime() - now.getTime() > 7 * 24 * 3_600_000)
    ) {
      throw new BadRequestException('Choose a time in the next 7 days.');
    }
    const reason = until ? dto.reason?.trim() || null : null;
    await this.prisma.$transaction(async (tx) => {
      await tx.employeePortalAccount.update({
        where: { id: row.id },
        data: {
          shiftLoginOverrideUntil: until,
          shiftLoginOverrideById: until ? actorUserId : null,
          shiftLoginOverrideReason: reason,
          updatedById: actorUserId,
        },
      });
      await this.auditLogs.logAudit({
        tx,
        userId: actorUserId,
        module: AuditModule.EMPLOYEE,
        action: until
          ? AuditAction.SHIFT_LOGIN_OVERRIDE_SET
          : AuditAction.SHIFT_LOGIN_OVERRIDE_CLEARED,
        recordType: 'EmployeePortalAccount',
        recordId: row.id,
        description: until
          ? `Allowed to sign in to the Care app outside shift times until ${until.toISOString()}${reason ? ` — ${reason}` : ''}`
          : 'Care app sign-in outside shift times ended',
        oldValues: {
          shiftLoginOverrideUntil:
            row.shiftLoginOverrideUntil?.toISOString() ?? null,
          shiftLoginOverrideReason: row.shiftLoginOverrideReason,
        },
        newValues: {
          shiftLoginOverrideUntil: until?.toISOString() ?? null,
          shiftLoginOverrideReason: reason,
        },
        metadata: { employeeId },
      });
    });
    return {
      message: until
        ? 'Carer can sign in until the time chosen'
        : 'Override ended',
      data: await this.getAdminStatus(employeeId),
    };
  }

  async upsertAdmin(
    actorUserId: string,
    employeeId: string,
    dto: { isEnabled?: boolean; email?: string },
  ) {
    await this.ensureEmployeeExists(employeeId);
    const email = dto.email?.trim().toLowerCase();
    if (email !== undefined && !email) throw new BadRequestException('Email is required');

    const existing = await this.prisma.employeePortalAccount.findFirst({
      where: { employeeId, deletedAt: null },
    });

    if (!existing) {
      if (!email) throw new BadRequestException('Email is required when enabling employee app access');
      try {
        await this.prisma.employeePortalAccount.create({
          data: {
            employeeId,
            email,
            passwordHash: await hashPassword(cryptoRandomPlaceholderPassword()),
            isEnabled: dto.isEnabled ?? false,
            createdById: actorUserId,
            updatedById: actorUserId,
          },
        });
        return this.getAdminStatus(employeeId);
      } catch (e) {
        if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
          throw new ConflictException('Employee app email already in use');
        }
        throw e;
      }
    }

    try {
      await this.prisma.employeePortalAccount.update({
        where: { id: existing.id },
        data: {
          ...(email !== undefined ? { email } : {}),
          ...(dto.isEnabled !== undefined ? { isEnabled: dto.isEnabled } : {}),
          ...(dto.isEnabled === false
            ? { refreshTokenHash: null, lastSeenAt: null }
            : {}),
          updatedById: actorUserId,
        },
      });
      if (dto.isEnabled === false) await endAllSignInSessions(this.prisma, 'EMPLOYEE_APP', existing.id, 'ACCOUNT_DISABLED');
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
        throw new ConflictException('Employee app email already in use');
      }
      throw e;
    }
    return this.getAdminStatus(employeeId);
  }

  async revokeSession(actorUserId: string, employeeId: string) {
    await this.ensureEmployeeExists(employeeId);
    const existing = await this.prisma.employeePortalAccount.findFirst({
      where: { employeeId, deletedAt: null },
    });
    if (!existing) throw new NotFoundException('Employee app account not configured for this employee');

    await this.prisma.employeePortalAccount.update({
      where: { id: existing.id },
      data: {
        refreshTokenHash: null,
        lastSeenAt: null,
        updatedById: actorUserId,
      },
    });
    await endAllSignInSessions(this.prisma, 'EMPLOYEE_APP', existing.id, 'ENDED_BY_OFFICE');
    await this.auditLogs.logSecurityEvent({
      eventType: SecurityEventType.SESSION_REVOKED,
      severity: SecuritySeverity.MEDIUM,
      description: 'Employee app session signed out by admin',
      metadata: { portalAccountId: existing.id, employeeId, actorUserId },
    });
    return this.getAdminStatus(employeeId);
  }

  private async ensureEmployeeExists(employeeId: string) {
    const emp = await this.prisma.employee.findFirst({
      where: { id: employeeId, deletedAt: null },
      select: { id: true },
    });
    if (!emp) throw new NotFoundException('Employee not found');
  }
}

function cryptoRandomPlaceholderPassword(): string {
  return `unset_${Date.now()}_${Math.random().toString(36).slice(2)}`;
}
