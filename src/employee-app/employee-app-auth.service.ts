import { ForbiddenException, Injectable, UnauthorizedException } from '@nestjs/common';
import {
  ACCOUNT_SUSPENDED_CODE,
  ACCOUNT_SUSPENDED_MESSAGE,
  APP_ACCESS_BLOCKED_CODE,
  APP_ACCESS_BLOCKED_MESSAGE,
  SIGNUP_DECLINED_CODE,
  SIGNUP_DECLINED_MESSAGE,
  SIGNUP_PENDING_CODE,
  SIGNUP_PENDING_MESSAGE,
} from '../carer-signup/carer-signup.constants';
import type { Request } from 'express';
import { JwtService, type JwtSignOptions } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'crypto';
import { AuditStatus } from '@prisma/client';
import { AuditLogsService } from '../audit-logs/audit-logs.service';
import { AuditModule } from '../audit-logs/enums/audit-module.enum';
import { AuditAction } from '../audit-logs/enums/audit-action.enum';
import { EmployeePortalAccountsService } from '../employees/employee-portal-accounts.service';
import { OrganisationGeneralSettingsService } from '../organisation-general-settings/organisation-general-settings.service';
import type { RequestUser } from '../common/decorators/current-user.decorator';
import { refreshTokenMatches } from '../common/utils/refresh-token-hash.util';
import { burnPasswordCompare } from '../common/utils/password.util';
import type { EmployeeAppLoginDto, EmployeeAppRefreshDto } from './dto/employee-app-auth.dto';
import { FcmPushService } from '../notifications/fcm-push.service';
import { PrismaService } from '../prisma/prisma.service';
import {
  SignInSessionsService,
  signedOutException,
} from '../auth/sign-in-sessions/sign-in-sessions.service';
import {
  loadLockdown,
  lockdownException,
} from '../auth/sign-in-sessions/emergency-lockdown';
import {
  decideShiftLogin,
  OUTSIDE_SHIFT_CODE,
  shiftRefusalMetadata,
} from './shift-login-window';

@Injectable()
export class EmployeeAppAuthService {
  constructor(
    private readonly jwtService: JwtService,
    private readonly config: ConfigService,
    private readonly auditLogs: AuditLogsService,
    private readonly portalAccounts: EmployeePortalAccountsService,
    private readonly fcm: FcmPushService,
    private readonly orgSettings: OrganisationGeneralSettingsService,
    private readonly prisma: PrismaService,
    private readonly sessions: SignInSessionsService,
  ) {}

  async login(dto: EmployeeAppLoginDto, req: Request) {
    const meta = this.auditLogs.getRequestMeta(req);
    // SET-2: General settings › Emergency lockdown › Care app. Org-wide, so it says nothing about the account.
    if ((await loadLockdown(this.prisma)).app) {
      await burnPasswordCompare(dto.password);
      await this.auditLogs.logFailedLogin({
        channel: 'employee_app',
        reason: 'emergency_lockdown',
        identifier: dto.email.trim().toLowerCase(),
        recordType: 'EmployeePortalAccount',
        description: 'Failed employee app login — emergency lockdown is on',
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
        metadata: { email: dto.email.trim().toLowerCase() },
      });
      throw lockdownException('app');
    }
    const row = await this.portalAccounts.findByEmailForLogin(dto.email);
    if (!row) {
      // A Care app sign-up still waiting for (or refused) office approval: with the right password,
      // say so instead of "Invalid credentials". A wrong password gets the usual answer.
      const awaiting = await this.portalAccounts.findAwaitingApproval(dto.email);
      if (awaiting && (await this.portalAccounts.verifyPassword(awaiting, dto.password))) {
        const declined = awaiting.approvalStatus === 'DECLINED';
        throw new ForbiddenException({
          statusCode: 403,
          code: declined ? SIGNUP_DECLINED_CODE : SIGNUP_PENDING_CODE,
          message: declined ? SIGNUP_DECLINED_MESSAGE : SIGNUP_PENDING_MESSAGE,
        });
      }
      // App access switched off (under an active incident suspension, or still off after one): with the right
      // password, say so instead of "Invalid credentials".
      const switchedOff = awaiting ? null : await this.portalAccounts.findSwitchedOff(dto.email);
      if (switchedOff && (await this.portalAccounts.verifyPassword(switchedOff, dto.password))) {
        await this.auditLogs.logFailedLogin({
          channel: 'employee_app',
          reason: 'inactive',
          identifier: dto.email.trim().toLowerCase(),
          recordType: 'EmployeePortalAccount',
          recordId: switchedOff.id,
          description: switchedOff.suspended
            ? 'Failed employee app login — carer suspended'
            : 'Failed employee app login — app access switched off',
          ipAddress: meta.ipAddress,
          userAgent: meta.userAgent,
          metadata: { portalAccountId: switchedOff.id, suspended: switchedOff.suspended },
        });
        throw new ForbiddenException({
          statusCode: 403,
          code: switchedOff.suspended ? ACCOUNT_SUSPENDED_CODE : APP_ACCESS_BLOCKED_CODE,
          message: switchedOff.suspended ? ACCOUNT_SUSPENDED_MESSAGE : APP_ACCESS_BLOCKED_MESSAGE,
        });
      }
      if (!awaiting && !switchedOff) await burnPasswordCompare(dto.password);
      await this.auditLogs.logFailedLogin({
        channel: 'employee_app',
        reason: 'unknown_user',
        identifier: dto.email.trim().toLowerCase(),
        recordType: 'EmployeePortalAccount',
        description: 'Failed employee app login — unknown email',
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
        metadata: { email: dto.email.trim().toLowerCase() },
      });
      throw new UnauthorizedException('Invalid credentials');
    }

    try {
      this.portalAccounts.assertLoginable(row);
    } catch {
      await burnPasswordCompare(dto.password);
      await this.auditLogs.logFailedLogin({
        channel: 'employee_app',
        reason: 'inactive',
        identifier: dto.email.trim().toLowerCase(),
        recordType: 'EmployeePortalAccount',
        recordId: row.id,
        description: 'Failed employee app login — disabled or inactive',
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
        metadata: { portalAccountId: row.id },
      });
      throw new UnauthorizedException('Invalid credentials');
    }

    const ok = await this.portalAccounts.verifyPassword(row, dto.password);
    if (!ok) {
      await this.auditLogs.logFailedLogin({
        channel: 'employee_app',
        reason: 'bad_password',
        identifier: dto.email.trim().toLowerCase(),
        recordType: 'EmployeePortalAccount',
        recordId: row.id,
        description: 'Failed employee app login — bad password',
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
        metadata: { portalAccountId: row.id },
      });
      throw new UnauthorizedException('Invalid credentials');
    }

    // SET-2: General settings › Restrict login to shift times (the office can let one carer in for a while).
    const outsideShift = await this.shiftLoginRefusal(row.id, row.employeeId);
    if (outsideShift) {
      await this.auditLogs.logFailedLogin({
        channel: 'employee_app',
        reason: 'outside_shift_times',
        identifier: dto.email.trim().toLowerCase(),
        recordType: 'EmployeePortalAccount',
        recordId: row.id,
        description: `Failed employee app login — outside shift times (${outsideShift.reason})`,
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
        metadata: shiftRefusalMetadata(row.id, outsideShift),
        auditMetadata: shiftRefusalMetadata(row.id, outsideShift),
      });
      throw new ForbiddenException({
        statusCode: 403,
        code: OUTSIDE_SHIFT_CODE,
        message: outsideShift.message,
      });
    }

    // This phone's own sign-in. Over the organisation's Care app device limit, the oldest phone is signed out
    // (the newest sign-in always wins) and told why.
    const sessionId = this.sessions.newSessionId();
    const tokens = await this.issueTokens(row.id, sessionId);
    await this.sessions.start('EMPLOYEE_APP', row.id, sessionId, tokens.refreshToken, this.refreshExpiry(tokens.refreshToken), meta);
    await this.portalAccounts.activateSession(row.id, {
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
    });

    await this.auditLogs.logLogin({
      userId: undefined,
      email: row.email,
      event: 'login_success',
      status: AuditStatus.SUCCESS,
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
    });
    await this.auditLogs.logAudit({
      userId: undefined,
      module: AuditModule.AUTH,
      action: AuditAction.LOGIN_SUCCESS,
      recordType: 'EmployeePortalAccount',
      recordId: row.id,
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      status: AuditStatus.SUCCESS,
      metadata: { portalAccountId: row.id, employeeId: row.employeeId, channel: 'employee_app' },
    });

    return {
      message: 'Login successful',
      data: {
        accessToken: tokens.accessToken,
        refreshToken: tokens.refreshToken,
        employeeId: row.employeeId,
        email: row.email,
        firstName: row.employee.personalDetail?.firstName ?? null,
        lastName: row.employee.personalDetail?.lastName ?? null,
      },
    };
  }

  async refresh(dto: EmployeeAppRefreshDto, req: Request) {
    const meta = this.auditLogs.getRequestMeta(req);
    let payload: { sub: string; typ?: string; sid?: string };
    try {
      payload = (await this.jwtService.verifyAsync(dto.refreshToken, {
        secret: this.config.get<string>('JWT_REFRESH_TOKEN_SECRET'),
      })) as { sub: string; typ?: string; sid?: string };
    } catch {
      throw new UnauthorizedException('Invalid refresh token');
    }

    if (payload.typ !== 'emp') {
      throw new UnauthorizedException('Invalid refresh token');
    }
    // SET-2: General settings › Emergency lockdown › Care app.
    if ((await loadLockdown(this.prisma)).app) throw lockdownException('app');

    // A phone signed out by the office (suspension, app access off…) is told why, with a code (3 Dec 2026).
    if (payload.sid) {
      const ended = await this.sessions.endedReason(payload.sid);
      if (ended) throw signedOutException(ended);
    }

    const row = await this.portalAccounts.findForRefresh(payload.sub);
    if (!row) throw new UnauthorizedException('Invalid refresh token');
    this.portalAccounts.assertLoginable(row);
    // SET-2: Restrict login to shift times: renewal stops when the shift window closes.
    const outsideShift = await this.shiftLoginRefusal(row.id, row.employee.id);
    if (outsideShift) {
      await this.auditLogs.logFailedLogin({
        channel: 'employee_app',
        reason: 'outside_shift_times',
        identifier: row.email,
        recordType: 'EmployeePortalAccount',
        recordId: row.id,
        description: `Employee app renewal refused — outside shift times (${outsideShift.reason})`,
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
        metadata: shiftRefusalMetadata(row.id, outsideShift),
        auditMetadata: shiftRefusalMetadata(row.id, outsideShift),
      });
      throw new UnauthorizedException({
        statusCode: 401,
        code: OUTSIDE_SHIFT_CODE,
        message: outsideShift.message,
      });
    }

    let tokens: { accessToken: string; refreshToken: string };
    if (payload.sid) {
      tokens = await this.issueTokens(row.id, payload.sid);
      await this.sessions.rotate('EMPLOYEE_APP', row.id, payload.sid, dto.refreshToken, tokens.refreshToken, this.refreshExpiry(tokens.refreshToken), meta);
    } else {
      // Signed in before per-phone sign-ins: the old single token, moved onto a sign-in of its own.
      if (!row.refreshTokenHash || !refreshTokenMatches(dto.refreshToken, row.refreshTokenHash)) {
        throw new UnauthorizedException('Invalid refresh token');
      }
      const sessionId = this.sessions.newSessionId();
      tokens = await this.issueTokens(row.id, sessionId);
      await this.sessions.start('EMPLOYEE_APP', row.id, sessionId, tokens.refreshToken, this.refreshExpiry(tokens.refreshToken), meta);
      await this.portalAccounts.clearLegacyRefreshToken(row.id);
    }
    await this.portalAccounts.touchLastSeen(row.id);

    await this.auditLogs.logLogin({
      userId: undefined,
      email: row.email,
      event: 'refresh_token_used',
      status: AuditStatus.SUCCESS,
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
    });
    await this.auditLogs.logAudit({
      userId: undefined,
      module: AuditModule.AUTH,
      action: AuditAction.REFRESH_TOKEN_USED,
      recordType: 'EmployeePortalAccount',
      recordId: row.id,
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      metadata: { channel: 'employee_app' },
    });

    return {
      message: 'Token refreshed',
      data: {
        accessToken: tokens.accessToken,
        refreshToken: tokens.refreshToken,
      },
    };
  }

  async logout(user: RequestUser, req: Request, deviceToken?: string) {
    const meta = this.auditLogs.getRequestMeta(req);
    if (deviceToken?.trim() && user.employeeId) {
      await this.fcm.deleteToken(user.employeeId, deviceToken);
    }
    // This phone only: other phones (where allowed) stay signed in.
    await this.sessions.end(user.sessionId, 'SIGNED_OUT');
    if (!(await this.sessions.activeCount('EMPLOYEE_APP', user.id))) await this.portalAccounts.clearRefreshToken(user.id);
    await this.auditLogs.logLogin({
      userId: undefined,
      email: user.email,
      event: 'logout',
      status: AuditStatus.SUCCESS,
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
    });
    await this.auditLogs.logAudit({
      userId: undefined,
      module: AuditModule.AUTH,
      action: AuditAction.LOGOUT,
      recordType: 'EmployeePortalAccount',
      recordId: user.id,
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      metadata: { employeeId: user.employeeId, channel: 'employee_app' },
    });
    return { message: 'Logout successful', data: {} };
  }

  async me(user: RequestUser) {
    const employment = user.employeeId
      ? await this.prisma.employeeEmployment.findFirst({
          where: { employeeId: user.employeeId, deletedAt: null },
          select: {
            employeeNumber: true,
            jobTitle: { select: { name: true } },
            role: { select: { name: true } },
            location: { select: { name: true } },
            baseLocation: { select: { name: true } },
          },
        })
      : null;
    return {
      data: {
        accountId: user.id,
        employeeId: user.employeeId,
        email: user.email,
        firstName: user.firstName ?? null,
        lastName: user.lastName ?? null,
        profilePhotoUrl: user.profilePhotoUrl ?? null,
        accountKind: user.accountKind,
        roles: user.roles,
        permissions: user.permissions,
        jobTitle: employment?.jobTitle?.name ?? employment?.role?.name ?? null,
        branch: employment?.location?.name ?? employment?.baseLocation?.name ?? null,
        employeeNumber: employment?.employeeNumber ?? null,
      },
    };
  }

  /** When a refresh token stops working (its exp), for the sign-in's expiry. */
  private refreshExpiry(refreshToken: string): Date {
    const exp = (this.jwtService.decode(refreshToken) as { exp?: number } | null)?.exp;
    return new Date(exp ? exp * 1000 : Date.now() + 7 * 86400000);
  }

  /** Tokens for one signed-in phone (sid: the AuthSession), checked on every request and renewal. */
  /**
   * SET-2: General settings › Restrict login to shift times, with the office's per-carer override
   * (EmployeePortalAccount.shiftLoginOverrideUntil). Null when the carer may sign in now.
   */
  private async shiftLoginRefusal(accountId: string, employeeId: string) {
    const settings = await this.prisma.organisationGeneralSettings.findFirst({
      select: {
        restrictLoginToShiftTimes: true,
        shiftAccessMinutesBefore: true,
        shiftAccessMinutesAfter: true,
      },
    });
    if (!settings?.restrictLoginToShiftTimes) return null;
    const now = new Date();
    const account = await this.prisma.employeePortalAccount.findUnique({
      where: { id: accountId },
      select: { shiftLoginOverrideUntil: true },
    });
    if (
      account?.shiftLoginOverrideUntil &&
      account.shiftLoginOverrideUntil > now
    )
      return null;
    const decision = await decideShiftLogin(this.prisma, {
      employeeId,
      now,
      timeZone: await this.orgSettings.getOperationalTimezone(),
      minutesBefore: settings.shiftAccessMinutesBefore,
      minutesAfter: settings.shiftAccessMinutesAfter,
    });
    return decision.allowed ? null : decision;
  }

  private async issueTokens(accountId: string, sessionId: string) {
    const accessToken = await this.jwtService.signAsync({ sub: accountId, typ: 'emp', sid: sessionId });

    const refreshSignOptions = {
      secret: this.config.get<string>('JWT_REFRESH_TOKEN_SECRET'),
      expiresIn: this.config.get<string>('JWT_REFRESH_TOKEN_EXPIRES_IN', '7d'),
      // Unique per issue so two tokens minted in the same second never share a hash.
      jwtid: randomUUID(),
    } as JwtSignOptions;

    const refreshToken = await this.jwtService.signAsync(
      { sub: accountId, typ: 'emp', sid: sessionId },
      refreshSignOptions,
    );

    return { accessToken, refreshToken };
  }
}
