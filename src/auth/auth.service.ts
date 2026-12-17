import { BadRequestException, Injectable, Logger, UnauthorizedException } from '@nestjs/common';
import type { Request } from 'express';
import { createHash, randomBytes, randomUUID } from 'crypto';
import { JwtService, type JwtSignOptions } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import * as bcrypt from 'bcrypt';
import { AuditStatus, SecuritySeverity } from '@prisma/client';
import { UsersService } from '../users/users.service';
import { AuditLogsService } from '../audit-logs/audit-logs.service';
import { AuditModule } from '../audit-logs/enums/audit-module.enum';
import { AuditAction } from '../audit-logs/enums/audit-action.enum';
import { SecurityEventType } from '../audit-logs/enums/security-event.enum';
import { LoginDto } from './dto/login.dto';
import { RefreshTokenDto } from './dto/refresh-token.dto';
import { ForgotPasswordDto } from './dto/forgot-password.dto';
import { ResetPasswordDto } from './dto/reset-password.dto';
import { ChangePasswordDto } from './dto/change-password.dto';
import { UpdateProfileDto } from './dto/update-profile.dto';
import { TemporaryInspectorLoginDto } from './dto/temporary-inspector-login.dto';
import { ServiceUserPortalLoginDto } from './dto/service-user-portal-login.dto';
import {
  INSPECTOR_LOGIN_OFF_MESSAGE,
  TemporaryInspectorsService,
} from '../temporary-inspectors/temporary-inspectors.service';
import { ServiceUserPortalAccountsService } from '../service-user-portal/service-user-portal-accounts.service';
import type { RequestUser } from '../common/decorators/current-user.decorator';
import {
  hashRefreshToken,
  refreshTokenMatches,
} from '../common/utils/refresh-token-hash.util';
import { burnPasswordCompare } from '../common/utils/password.util';
import {
  loadPortalSharing,
  PORTAL_SWITCHED_OFF_MESSAGE,
} from '../service-user-portal/portal-sharing.util';
import { PrismaService } from '../prisma/prisma.service';
import { MailService } from '../mail/mail.service';
import { SignInSessionsService, endAllSignInSessions } from './sign-in-sessions/sign-in-sessions.service';
import { SignInLockService } from './sign-in-lock/sign-in-lock.service';
import { afterOfficePasswordSet } from './sign-in-lock/sign-in-protection.util';
import { TwoStepService } from './two-step/two-step.service';
import type { ConfirmEnrolSignInDto, VerifySignInCodeDto } from './two-step/dto/two-step.dto';
import { loadAccountEmailBranding, type AccountEmailBranding } from '../account-emails/account-email-branding';
import {
  buildPasswordResetEmail,
  setPasswordLink,
} from '../account-emails/staff-account-emails.content';
import {
  isUserLockdownWebExempt,
  loadLockdown,
  lockdownException,
} from './sign-in-sessions/emergency-lockdown';
import {
  carerWebLoginException,
  isCarerWebLoginPrevented,
  isUserCarerOnly,
} from './sign-in-sessions/carer-web-login';

export const PASSWORD_RESET_REQUESTED_MESSAGE =
  'If the email exists, a reset link will be sent';
export const PASSWORD_RESET_INVALID_MESSAGE =
  'This reset link is invalid or has expired.';
export const PASSWORD_RESET_COMPLETED_MESSAGE =
  'Your password has been reset. You can now sign in with your new password.';
export const PASSWORD_RESET_TOKEN_TTL_MINUTES = 60;
/** A new account's invitation to choose its own password (the same single-use link, longer to answer). */
export const ACCOUNT_INVITE_TOKEN_TTL_HOURS = 72;
/** Max reset tokens created per user in a rolling hour; further requests are silently skipped. */
export const PASSWORD_RESET_MAX_TOKENS_PER_HOUR = 3;
const PASSWORD_RESET_DEV_URL_BASE = 'http://localhost:5173';

/** Which accounts a set-password link is for (see AuthService.issueSetPasswordToken). */
export type SetPasswordTarget = { userId?: string | null; portalAccountId?: string | null };

export type IssuedSetPasswordLink = {
  rawToken: string;
  /** Where set-password links open (PASSWORD_RESET_URL_BASE), for callers that choose the page themselves. */
  urlBase: string;
  link: string;
  userId: string | null;
  portalAccountId: string | null;
  coversWebsite: boolean;
  coversApp: boolean;
  expiresInHours: number;
};

type PasswordResetUser = {
  id: string;
  email: string;
  firstName: string | null;
};

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  constructor(
    private readonly usersService: UsersService,
    private readonly jwtService: JwtService,
    private readonly config: ConfigService,
    private readonly auditLogs: AuditLogsService,
    private readonly temporaryInspectorsService: TemporaryInspectorsService,
    private readonly serviceUserPortalAccountsService: ServiceUserPortalAccountsService,
    private readonly prisma: PrismaService,
    private readonly mailService: MailService,
    private readonly sessions: SignInSessionsService,
    private readonly signInLock: SignInLockService,
    private readonly twoStep: TwoStepService,
  ) {}

  async login(dto: LoginDto, req: Request) {
    const meta = this.auditLogs.getRequestMeta(req);
    const user = await this.usersService.findActiveByEmail(dto.email);
    if (!user) {
      await burnPasswordCompare(dto.password);
      const inactive = await this.usersService
        .findByEmail(dto.email)
        .catch(() => null);
      await this.auditLogs.logFailedLogin({
        channel: 'staff',
        reason: inactive ? 'inactive' : 'unknown_user',
        identifier: dto.email,
        userId: inactive?.id,
        recordType: 'User',
        recordId: inactive?.id,
        description: inactive
          ? 'Failed login — inactive account'
          : 'Failed login — unknown email',
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
        metadata: { email: dto.email },
      });
      throw new UnauthorizedException('Invalid credentials');
    }

    // SEC-1: General settings › Sign-in security. A locked account is refused whatever the password.
    const lockedUntil = await this.signInLock.lockedUntil('USER', user.id);
    if (lockedUntil) {
      await burnPasswordCompare(dto.password);
      await this.refuseLockedUser(user, lockedUntil, meta);
    }

    const ok = await bcrypt.compare(dto.password, user.passwordHash);
    if (!ok) {
      await this.auditLogs.logFailedLogin({
        channel: 'staff',
        reason: 'bad_password',
        identifier: dto.email,
        userId: user.id,
        recordType: 'User',
        recordId: user.id,
        description: 'Failed login — bad password',
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
        metadata: { email: user.email },
      });
      const nowLocked = await this.signInLock.recordFailure(
        { kind: 'USER', id: user.id, email: user.email, firstName: user.firstName },
        meta,
      );
      if (nowLocked) throw await this.signInLock.exception('USER', nowLocked);
      throw new UnauthorizedException('Invalid credentials');
    }

    await this.assertMaySignIn(user, meta);

    // SEC-1: General settings › Sign-in security › Two-step sign-in. No tokens until the code is right.
    const step = await this.twoStep.begin(user.id, dto.trustedDevice, meta);
    if (step) {
      return {
        message: step.step === 'SECOND_FACTOR' ? 'Enter your sign-in code' : 'Set up your authenticator app',
        data: step,
      };
    }
    return { message: 'Login successful', data: await this.completeSignIn(user, meta) };
  }

  /** SEC-1: the second step of signing in: a code from the authenticator app, by email, or a recovery code. */
  async verifySignInCode(dto: VerifySignInCodeDto, req: Request) {
    const meta = this.auditLogs.getRequestMeta(req);
    const { userId } = await this.twoStep.verify(dto.challengeId, dto.method, dto.code, meta);
    const tokens = await this.completeSignIn(await this.userAfterSecondStep(userId, meta), meta, dto.method);
    const trustedDevice = dto.rememberDevice ? await this.twoStep.trustDevice(userId, meta) : null;
    return { message: 'Login successful', data: { ...tokens, trustedDevice } };
  }

  /** SEC-1: first sign-in for someone who must use an authenticator app: set it up, then they are signed in. */
  async confirmEnrolAtSignIn(dto: ConfirmEnrolSignInDto, req: Request) {
    const meta = this.auditLogs.getRequestMeta(req);
    const { userId, recoveryCodes } = await this.twoStep.confirmEnrolAtSignIn(dto.challengeId, dto.code, meta);
    const tokens = await this.completeSignIn(await this.userAfterSecondStep(userId, meta), meta, 'TOTP');
    const trustedDevice = dto.rememberDevice ? await this.twoStep.trustDevice(userId, meta) : null;
    return { message: 'Login successful', data: { ...tokens, trustedDevice, recoveryCodes } };
  }

  /** The account again: it may have been switched off, or a lockdown switched on, while they found the code. */
  private async userAfterSecondStep(userId: string, meta: { ipAddress?: string | null; userAgent?: string | null }) {
    const user = await this.usersService.findById(userId);
    if (!user?.isActive) throw new UnauthorizedException('Invalid credentials');
    await this.assertMaySignIn(user, meta);
    return user;
  }

  /** Organisation settings that keep a person with the right password out. */
  private async assertMaySignIn(
    user: { id: string; email: string },
    meta: { ipAddress?: string | null; userAgent?: string | null },
  ): Promise<void> {
    // SET-2: General settings › Emergency lockdown › Web. Roles that can sign in during a lockdown still can.
    const lockdown = await loadLockdown(this.prisma);
    if (
      lockdown.web &&
      !(await isUserLockdownWebExempt(this.prisma, user.id, lockdown.webRoles))
    ) {
      await this.auditLogs.logFailedLogin({
        channel: 'staff',
        reason: 'emergency_lockdown',
        identifier: user.email,
        userId: user.id,
        recordType: 'User',
        recordId: user.id,
        description: 'Failed login — emergency lockdown is on',
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
        metadata: { email: user.email },
      });
      throw lockdownException('web');
    }

    // SET-2: General settings › Prevent carer web login (carer-only logins use the Care app).
    if (
      (await isCarerWebLoginPrevented(this.prisma)) &&
      (await isUserCarerOnly(this.prisma, user.id))
    ) {
      await this.auditLogs.logFailedLogin({
        channel: 'staff',
        reason: 'carer_web_login_off',
        identifier: user.email,
        userId: user.id,
        recordType: 'User',
        recordId: user.id,
        description: 'Failed login — carer accounts cannot use the website',
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
        metadata: { email: user.email },
      });
      throw carerWebLoginException();
    }

  }

  /** Everything was right: clears the failed sign-ins and starts this browser's sign-in. */
  private async completeSignIn(
    user: { id: string; email: string },
    meta: { ipAddress?: string | null; userAgent?: string | null },
    secondStep?: string,
  ) {
    const lockedMeanwhile = await this.signInLock.clearAfterSignIn('USER', user.id);
    if (lockedMeanwhile) await this.refuseLockedUser(user, lockedMeanwhile, meta);

    // This browser's own sign-in: others stay signed in, up to the organisation's device limit.
    const sessionId = this.sessions.newSessionId();
    const tokens = await this.issueTokens(user.id, sessionId);
    await this.sessions.start('USER', user.id, sessionId, tokens.refreshToken, this.refreshExpiry(tokens.refreshToken), meta);

    await this.auditLogs.logLogin({
      userId: user.id,
      email: user.email,
      event: 'login_success',
      status: AuditStatus.SUCCESS,
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
    });
    await this.auditLogs.logAudit({
      userId: user.id,
      module: AuditModule.AUTH,
      action: AuditAction.LOGIN_SUCCESS,
      recordType: 'User',
      recordId: user.id,
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      status: AuditStatus.SUCCESS,
      ...(secondStep ? { metadata: { secondStep } } : {}),
    });

    return { accessToken: tokens.accessToken, refreshToken: tokens.refreshToken };
  }

  private async refuseLockedUser(
    user: { id: string; email: string },
    lockedUntil: Date,
    meta: { ipAddress?: string | null; userAgent?: string | null },
  ): Promise<never> {
    await this.auditLogs.logFailedLogin({
      channel: 'staff',
      reason: 'account_locked',
      identifier: user.email,
      userId: user.id,
      recordType: 'User',
      recordId: user.id,
      description: 'Failed login — account is locked after too many failed sign-ins',
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      metadata: { email: user.email, lockedUntil: lockedUntil.toISOString() },
    });
    throw await this.signInLock.exception('USER', lockedUntil);
  }

  private async refuseLockedInspector(
    row: { id: string; username: string },
    lockedUntil: Date,
    meta: { ipAddress?: string | null; userAgent?: string | null },
  ): Promise<never> {
    await this.auditLogs.logFailedLogin({
      channel: 'temporary_inspector',
      reason: 'account_locked',
      identifier: row.username,
      identifierType: 'username',
      recordType: 'TemporaryInspector',
      recordId: row.id,
      description: 'Failed temporary inspector login — locked after too many failed sign-ins',
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      metadata: { temporaryInspectorId: row.id, lockedUntil: lockedUntil.toISOString() },
    });
    throw await this.signInLock.exception('TEMPORARY_INSPECTOR', lockedUntil);
  }

  async temporaryInspectorLogin(dto: TemporaryInspectorLoginDto, req: Request) {
    const meta = this.auditLogs.getRequestMeta(req);
    // SET-2: General settings › Allow inspector login. Org-wide, so the message says nothing about the account.
    if (!(await this.temporaryInspectorsService.isInspectorLoginAllowed())) {
      await burnPasswordCompare(dto.password);
      await this.auditLogs.logFailedLogin({
        channel: 'temporary_inspector',
        reason: 'switched_off',
        identifier: dto.username.trim(),
        identifierType: 'username',
        recordType: 'TemporaryInspector',
        description:
          'Failed temporary inspector login — inspector login is switched off in General settings',
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
        metadata: { username: dto.username.trim() },
      });
      throw new UnauthorizedException(INSPECTOR_LOGIN_OFF_MESSAGE);
    }
    const row = await this.temporaryInspectorsService.findByUsernameForLogin(
      dto.username,
    );
    if (!row) {
      await burnPasswordCompare(dto.password);
      await this.auditLogs.logFailedLogin({
        channel: 'temporary_inspector',
        reason: 'unknown_user',
        identifier: dto.username.trim(),
        identifierType: 'username',
        recordType: 'TemporaryInspector',
        description: 'Failed temporary inspector login — unknown username',
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
        metadata: { username: dto.username.trim() },
      });
      throw new UnauthorizedException('Invalid credentials');
    }

    try {
      this.temporaryInspectorsService.assertLoginable(row);
    } catch {
      await burnPasswordCompare(dto.password);
      await this.auditLogs.logFailedLogin({
        channel: 'temporary_inspector',
        reason: 'inactive',
        identifier: dto.username.trim(),
        identifierType: 'username',
        recordType: 'TemporaryInspector',
        recordId: row.id,
        description: 'Failed temporary inspector login — outside validity or inactive',
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
        metadata: { temporaryInspectorId: row.id },
      });
      throw new UnauthorizedException('Invalid credentials');
    }

    // SEC-1: the same lockout as office accounts (no two-step sign-in for inspectors).
    const lockedUntil = await this.signInLock.lockedUntil('TEMPORARY_INSPECTOR', row.id);
    if (lockedUntil) {
      await burnPasswordCompare(dto.password);
      await this.refuseLockedInspector(row, lockedUntil, meta);
    }

    const ok = await this.temporaryInspectorsService.verifyPassword(row, dto.password);
    if (!ok) {
      await this.auditLogs.logFailedLogin({
        channel: 'temporary_inspector',
        reason: 'bad_password',
        identifier: dto.username.trim(),
        identifierType: 'username',
        recordType: 'TemporaryInspector',
        recordId: row.id,
        description: 'Failed temporary inspector login — bad password',
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
        metadata: { temporaryInspectorId: row.id },
      });
      const nowLocked = await this.signInLock.recordFailure({ kind: 'TEMPORARY_INSPECTOR', id: row.id }, meta);
      if (nowLocked) throw await this.signInLock.exception('TEMPORARY_INSPECTOR', nowLocked);
      throw new UnauthorizedException('Invalid credentials');
    }
    const lockedMeanwhile = await this.signInLock.clearAfterSignIn('TEMPORARY_INSPECTOR', row.id);
    if (lockedMeanwhile) await this.refuseLockedInspector(row, lockedMeanwhile, meta);

    const tokens = await this.issueTemporaryInspectorTokens(row.id);
    const refreshTokenHash = hashRefreshToken(tokens.refreshToken);
    await this.temporaryInspectorsService.setRefreshTokenHash(row.id, refreshTokenHash);

    await this.auditLogs.logLogin({
      userId: undefined,
      email: row.username,
      event: 'login_success',
      status: AuditStatus.SUCCESS,
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
    });
    await this.auditLogs.logAudit({
      userId: undefined,
      module: AuditModule.AUTH,
      action: AuditAction.LOGIN_SUCCESS,
      recordType: 'TemporaryInspector',
      recordId: row.id,
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      status: AuditStatus.SUCCESS,
      metadata: { temporaryInspectorId: row.id, username: row.username },
    });

    return {
      message: 'Login successful',
      data: {
        accessToken: tokens.accessToken,
        refreshToken: tokens.refreshToken,
      },
    };
  }

  async serviceUserPortalLogin(dto: ServiceUserPortalLoginDto, req: Request) {
    const meta = this.auditLogs.getRequestMeta(req);
    // SET-2: General settings › Family Portal Enabled. Org-wide, so the message says nothing about the account.
    if (!(await loadPortalSharing(this.prisma)).enabled) {
      await burnPasswordCompare(dto.password);
      await this.auditLogs.logFailedLogin({
        channel: 'service_user_portal',
        reason: 'switched_off',
        identifier: dto.email.trim().toLowerCase(),
        recordType: 'ServiceUserPortalAccount',
        description:
          'Failed service user portal login — the family portal is switched off in General settings',
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
        metadata: { email: dto.email.trim().toLowerCase() },
      });
      throw new UnauthorizedException(PORTAL_SWITCHED_OFF_MESSAGE);
    }
    const row = await this.serviceUserPortalAccountsService.findByEmailForLogin(
      dto.email,
    );
    if (!row) {
      await burnPasswordCompare(dto.password);
      await this.auditLogs.logFailedLogin({
        channel: 'service_user_portal',
        reason: 'unknown_user',
        identifier: dto.email.trim().toLowerCase(),
        recordType: 'ServiceUserPortalAccount',
        description: 'Failed service user portal login — unknown email',
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
        metadata: { email: dto.email.trim().toLowerCase() },
      });
      throw new UnauthorizedException('Invalid credentials');
    }

    try {
      this.serviceUserPortalAccountsService.assertLoginable(row);
    } catch {
      await burnPasswordCompare(dto.password);
      await this.auditLogs.logFailedLogin({
        channel: 'service_user_portal',
        reason: 'inactive',
        identifier: dto.email.trim().toLowerCase(),
        recordType: 'ServiceUserPortalAccount',
        recordId: row.id,
        description: 'Failed service user portal login — disabled or inactive',
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
        metadata: { portalAccountId: row.id },
      });
      throw new UnauthorizedException('Invalid credentials');
    }

    const ok = await this.serviceUserPortalAccountsService.verifyPassword(row, dto.password);
    if (!ok) {
      await this.auditLogs.logFailedLogin({
        channel: 'service_user_portal',
        reason: 'bad_password',
        identifier: dto.email.trim().toLowerCase(),
        recordType: 'ServiceUserPortalAccount',
        recordId: row.id,
        description: 'Failed service user portal login — bad password',
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
        metadata: { portalAccountId: row.id },
      });
      throw new UnauthorizedException('Invalid credentials');
    }

    // SET-2: a sharing authorisation, when required, is checked only after the password (it is about this account).
    const refusal =
      await this.serviceUserPortalAccountsService.portalRefusal(row);
    if (refusal) {
      await this.auditLogs.logFailedLogin({
        channel: 'service_user_portal',
        reason: 'switched_off',
        identifier: dto.email.trim().toLowerCase(),
        recordType: 'ServiceUserPortalAccount',
        recordId: row.id,
        description: `Failed service user portal login — ${refusal}`,
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
        metadata: { portalAccountId: row.id },
      });
      throw new UnauthorizedException(refusal);
    }

    const tokens = await this.issueServiceUserPortalTokens(row.id);
    const refreshTokenHash = hashRefreshToken(tokens.refreshToken);
    await this.serviceUserPortalAccountsService.setRefreshTokenHash(row.id, refreshTokenHash);
    await this.serviceUserPortalAccountsService.touchLastLogin(row.id);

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
      recordType: 'ServiceUserPortalAccount',
      recordId: row.id,
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      status: AuditStatus.SUCCESS,
      metadata: { portalAccountId: row.id, serviceUserId: row.serviceUserId },
    });

    return {
      message: 'Login successful',
      data: {
        accessToken: tokens.accessToken,
        refreshToken: tokens.refreshToken,
      },
    };
  }

  async refresh(dto: RefreshTokenDto, req: Request) {
    const meta = this.auditLogs.getRequestMeta(req);
    const payload = (await this.jwtService.verifyAsync(dto.refreshToken, {
      secret: this.config.get<string>('JWT_REFRESH_TOKEN_SECRET'),
    })) as { sub: string; typ?: string; sid?: string };

    if (payload.typ === 'ti') {
      const row = await this.temporaryInspectorsService.findForRefresh(payload.sub);
      if (!row?.refreshTokenHash) throw new UnauthorizedException('Invalid refresh token');
      const ok = refreshTokenMatches(dto.refreshToken, row.refreshTokenHash);
      if (!ok) throw new UnauthorizedException('Invalid refresh token');
      this.temporaryInspectorsService.assertLoginable(row);
      if (!(await this.temporaryInspectorsService.isInspectorLoginAllowed())) {
        throw new UnauthorizedException(INSPECTOR_LOGIN_OFF_MESSAGE);
      }

      const tokens = await this.issueTemporaryInspectorTokens(row.id);
      const refreshTokenHash = hashRefreshToken(tokens.refreshToken);
      await this.temporaryInspectorsService.setRefreshTokenHash(row.id, refreshTokenHash);

      await this.auditLogs.logLogin({
        userId: undefined,
        email: row.username,
        event: 'refresh_token_used',
        status: AuditStatus.SUCCESS,
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
      });
      await this.auditLogs.logAudit({
        userId: undefined,
        module: AuditModule.AUTH,
        action: AuditAction.REFRESH_TOKEN_USED,
        recordType: 'TemporaryInspector',
        recordId: row.id,
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
      });

      return {
        message: 'Token refreshed',
        data: {
          accessToken: tokens.accessToken,
          refreshToken: tokens.refreshToken,
        },
      };
    }

    if (payload.typ === 'su') {
      const row = await this.serviceUserPortalAccountsService.findForRefresh(payload.sub);
      if (!row?.refreshTokenHash) throw new UnauthorizedException('Invalid refresh token');
      const ok = refreshTokenMatches(dto.refreshToken, row.refreshTokenHash);
      if (!ok) throw new UnauthorizedException('Invalid refresh token');
      this.serviceUserPortalAccountsService.assertLoginable(row);
      const portalRefusal =
        await this.serviceUserPortalAccountsService.portalRefusal(row);
      if (portalRefusal) throw new UnauthorizedException(portalRefusal);

      const tokens = await this.issueServiceUserPortalTokens(row.id);
      const refreshTokenHash = hashRefreshToken(tokens.refreshToken);
      await this.serviceUserPortalAccountsService.setRefreshTokenHash(row.id, refreshTokenHash);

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
        recordType: 'ServiceUserPortalAccount',
        recordId: row.id,
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
      });

      return {
        message: 'Token refreshed',
        data: {
          accessToken: tokens.accessToken,
          refreshToken: tokens.refreshToken,
        },
      };
    }

    if (payload.typ === 'emp') {
      throw new UnauthorizedException('Use /employee-app/auth/refresh for employee app tokens');
    }

    const user = await this.usersService.findById(payload.sub);
    if (!user || !user.isActive || user.deletedAt)
      throw new UnauthorizedException('Invalid refresh token');
    // SET-2: General settings › Emergency lockdown › Web.
    const lockdown = await loadLockdown(this.prisma);
    if (
      lockdown.web &&
      !(await isUserLockdownWebExempt(this.prisma, user.id, lockdown.webRoles))
    ) {
      throw lockdownException('web');
    }
    // SET-2: General settings › Prevent carer web login.
    if (
      (await isCarerWebLoginPrevented(this.prisma)) &&
      (await isUserCarerOnly(this.prisma, user.id))
    ) {
      throw carerWebLoginException();
    }

    let tokens: { accessToken: string; refreshToken: string };
    if (payload.sid) {
      tokens = await this.issueTokens(user.id, payload.sid);
      await this.sessions.rotate('USER', user.id, payload.sid, dto.refreshToken, tokens.refreshToken, this.refreshExpiry(tokens.refreshToken), meta);
    } else {
      // Signed in before per-device sign-ins: the old single token, moved onto a sign-in of its own.
      if (!user.refreshTokenHash || !refreshTokenMatches(dto.refreshToken, user.refreshTokenHash)) {
        throw new UnauthorizedException('Invalid refresh token');
      }
      const sessionId = this.sessions.newSessionId();
      tokens = await this.issueTokens(user.id, sessionId);
      await this.sessions.start('USER', user.id, sessionId, tokens.refreshToken, this.refreshExpiry(tokens.refreshToken), meta);
      await this.usersService.clearRefreshToken(user.id);
    }

    await this.auditLogs.logLogin({
      userId: user.id,
      email: user.email,
      event: 'refresh_token_used',
      status: AuditStatus.SUCCESS,
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
    });
    await this.auditLogs.logAudit({
      userId: user.id,
      module: AuditModule.AUTH,
      action: AuditAction.REFRESH_TOKEN_USED,
      recordType: 'User',
      recordId: user.id,
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
    });

    return {
      message: 'Token refreshed',
      data: {
        accessToken: tokens.accessToken,
        refreshToken: tokens.refreshToken,
      },
    };
  }

  async changePassword(userId: string, dto: ChangePasswordDto, req: Request) {
    const meta = this.auditLogs.getRequestMeta(req);
    const user = await this.usersService.findById(userId);
    if (!user) throw new UnauthorizedException('User not found');

    const ok = await bcrypt.compare(dto.currentPassword, user.passwordHash);
    if (!ok) throw new UnauthorizedException('Current password is incorrect');

    const passwordHash = await bcrypt.hash(dto.newPassword, 12);
    await this.usersService.updatePassword(userId, passwordHash);
    await this.syncLinkedAppPassword(userId, passwordHash);

    await this.auditLogs.logAudit({
      userId,
      module: AuditModule.AUTH,
      action: AuditAction.PASSWORD_CHANGED,
      recordType: 'User',
      recordId: userId,
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
    });
    await this.auditLogs.logSecurityEvent({
      userId,
      eventType: SecurityEventType.PASSWORD_CHANGED,
      severity: SecuritySeverity.MEDIUM,
      description: 'User changed password',
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
    });

    return { message: 'Password changed', data: {} };
  }

  /**
   * One password for both: when an office login's password changes, the same person's Care app account gets the
   * same password, and its phones are signed out (as for any password change).
   */
  private async syncLinkedAppPassword(userId: string, passwordHash: string): Promise<void> {
    const linked = await this.prisma.employeePortalAccount.findFirst({
      where: { userId, deletedAt: null },
      select: { id: true },
    });
    if (!linked) return;
    await this.prisma.employeePortalAccount.update({
      where: { id: linked.id },
      data: { passwordHash, refreshTokenHash: null, lastSeenAt: null, passwordSetAt: new Date() },
    });
    await endAllSignInSessions(this.prisma, 'EMPLOYEE_APP', linked.id, 'PASSWORD_CHANGED');
  }

  async updateProfile(userId: string, dto: UpdateProfileDto, req: Request) {
    const meta = this.auditLogs.getRequestMeta(req);
    const existing = await this.usersService.findById(userId);
    if (!existing) throw new UnauthorizedException('User not found');

    const email = dto.email?.trim();
    const emailChanged =
      Boolean(email) && email!.toLowerCase() !== existing.email.toLowerCase();
    if (emailChanged) {
      if (
        !dto.currentPassword ||
        !(await bcrypt.compare(dto.currentPassword, existing.passwordHash))
      ) {
        throw new UnauthorizedException(
          'Enter your current password to change your email',
        );
      }
      await this.usersService.assertEmailAvailable(email!, userId);
    }

    let updated = await this.usersService.updateProfile(userId, {
      firstName: dto.firstName,
      lastName: dto.lastName,
    });
    if (emailChanged)
      updated = await this.usersService.updateEmail(userId, email!);

    await this.auditLogs.logAudit({
      userId,
      module: AuditModule.USER,
      action: AuditAction.USER_PROFILE_UPDATED,
      recordType: 'User',
      recordId: userId,
      oldValues: {
        firstName: existing.firstName,
        lastName: existing.lastName,
        email: existing.email,
      },
      newValues: {
        firstName: updated.firstName,
        lastName: updated.lastName,
        email: updated.email,
      },
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
    });

    const ctx = await this.usersService.getAuthContext(userId);
    return { message: 'Profile updated', data: ctx };
  }

  async getMyLoginHistory(userId: string, limit = 50) {
    return this.auditLogs.findLoginHistory({
      userId,
      limit,
      page: 1,
      sortBy: 'createdAt',
      sortOrder: 'desc',
    });
  }

  async forgotPassword(dto: ForgotPasswordDto, req: Request) {
    const meta = this.auditLogs.getRequestMeta(req);
    const email = dto.email.trim();
    let userId: string | undefined;
    try {
      const user = await this.findUserForPasswordReset(email);
      userId = user?.id;
      if (user) await this.issuePasswordReset(user, meta.ipAddress);
    } catch (err) {
      // Never let a failure reveal whether the account exists.
      this.logger.error(
        `Password reset request failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    }

    await this.auditLogs.logSecurityEvent({
      userId,
      eventType: SecurityEventType.PASSWORD_RESET_REQUESTED,
      severity: SecuritySeverity.LOW,
      description: 'Password reset requested',
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      metadata: { email },
    });
    return { message: PASSWORD_RESET_REQUESTED_MESSAGE, data: {} };
  }

  /**
   * Care app "Forgot password": the same single-use link as the website's (60 minutes), opening the set-password
   * page. When the person also has an office login, the link sets one password for both. Never reveals whether an
   * account exists: the answer is the same either way, and the email is sent without waiting for it.
   */
  async forgotAppPassword(dto: ForgotPasswordDto, req: Request) {
    const meta = this.auditLogs.getRequestMeta(req);
    const email = dto.email.trim();
    let portalAccountId: string | undefined;
    try {
      const account = await this.prisma.employeePortalAccount.findFirst({
        where: {
          email: { equals: email, mode: 'insensitive' },
          deletedAt: null,
          isEnabled: true,
          employee: { deletedAt: null, isActive: true },
        },
        select: { id: true, email: true, employee: { select: { personalDetail: { select: { firstName: true } } } } },
      });
      portalAccountId = account?.id;
      if (account) {
        const issued = await this.issueSetPasswordToken({ portalAccountId: account.id }, { invite: false, requestedIp: meta.ipAddress });
        if (issued) {
          await this.sendResetEmail({
            to: account.email,
            firstName: account.employee.personalDetail?.firstName ?? null,
            link: issued.link,
            access: issued.coversWebsite ? 'both' : 'app',
            kind: 'app-password-reset',
            accountId: account.id,
          });
        }
      }
    } catch (err) {
      this.logger.error(`Care app password reset request failed: ${err instanceof Error ? err.message : String(err)}`);
    }

    await this.auditLogs.logSecurityEvent({
      eventType: SecurityEventType.PASSWORD_RESET_REQUESTED,
      severity: SecuritySeverity.LOW,
      description: 'Care app password reset requested',
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      metadata: { email, channel: 'employee_app', ...(portalAccountId ? { portalAccountId } : {}) },
    });
    return { message: PASSWORD_RESET_REQUESTED_MESSAGE, data: {} };
  }

  /**
   * Sets the password from a set-password link (a reset, or a new account's invitation). A link can cover an office
   * login, a Care app account, or both: every account it covers that can still sign in gets the same new password
   * (one password for both), and is signed out on every device.
   */
  async resetPassword(dto: ResetPasswordDto, req: Request) {
    const meta = this.auditLogs.getRequestMeta(req);
    const tokenHash = hashPasswordResetToken(dto.token);
    const now = new Date();
    const row = await this.prisma.passwordResetToken.findUnique({
      where: { tokenHash },
      select: {
        id: true,
        userId: true,
        employeePortalAccountId: true,
        usedAt: true,
        expiresAt: true,
        user: { select: { isActive: true, deletedAt: true } },
        employeePortalAccount: {
          select: { isEnabled: true, deletedAt: true, employee: { select: { isActive: true, deletedAt: true } } },
        },
      },
    });
    const userId = row?.userId && row.user?.isActive && !row.user.deletedAt ? row.userId : null;
    const portal = row?.employeePortalAccount;
    const portalAccountId =
      row?.employeePortalAccountId && portal?.isEnabled && !portal.deletedAt && portal.employee?.isActive && !portal.employee.deletedAt
        ? row.employeePortalAccountId
        : null;
    if (!row || row.usedAt || row.expiresAt <= now || (!userId && !portalAccountId)) {
      throw new BadRequestException(PASSWORD_RESET_INVALID_MESSAGE);
    }

    const passwordHash = await bcrypt.hash(dto.newPassword, 12);
    await this.prisma.$transaction(async (tx) => {
      // Conditional claim so two concurrent requests cannot both use the same token.
      const claimed = await tx.passwordResetToken.updateMany({
        where: { id: row.id, usedAt: null, expiresAt: { gt: now } },
        data: { usedAt: now },
      });
      if (claimed.count !== 1) {
        throw new BadRequestException(PASSWORD_RESET_INVALID_MESSAGE);
      }

      if (userId) {
        // Same effect as UsersService.updatePassword: new hash, and every device signed out.
        const updated = await tx.user.updateMany({
          where: { id: userId, isActive: true, deletedAt: null },
          data: { passwordHash, refreshTokenHash: null, passwordSetAt: now },
        });
        if (updated.count !== 1) {
          throw new BadRequestException(PASSWORD_RESET_INVALID_MESSAGE);
        }
        await endAllSignInSessions(tx, 'USER', userId, 'PASSWORD_CHANGED');
        // SEC-1: they proved they own the email address, so a lock from wrong passwords ends too.
        await afterOfficePasswordSet(tx, userId);
        await tx.passwordResetToken.updateMany({
          where: { userId, usedAt: null },
          data: { usedAt: now },
        });
      }
      if (portalAccountId) {
        const updated = await tx.employeePortalAccount.updateMany({
          where: { id: portalAccountId, isEnabled: true, deletedAt: null },
          data: { passwordHash, refreshTokenHash: null, lastSeenAt: null, passwordSetAt: now },
        });
        if (updated.count !== 1) {
          throw new BadRequestException(PASSWORD_RESET_INVALID_MESSAGE);
        }
        await endAllSignInSessions(tx, 'EMPLOYEE_APP', portalAccountId, 'PASSWORD_CHANGED');
        await tx.passwordResetToken.updateMany({
          where: { employeePortalAccountId: portalAccountId, usedAt: null },
          data: { usedAt: now },
        });
      }

      await this.auditLogs.logAudit({
        tx,
        userId: userId ?? undefined,
        module: AuditModule.AUTH,
        action: AuditAction.PASSWORD_RESET_COMPLETED,
        recordType: userId ? 'User' : 'EmployeePortalAccount',
        recordId: userId ?? portalAccountId!,
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
        ...(portalAccountId ? { metadata: { portalAccountId, onePassword: Boolean(userId) } } : {}),
      });
      await this.auditLogs.logSecurityEvent({
        tx,
        userId: userId ?? undefined,
        eventType: SecurityEventType.PASSWORD_RESET_COMPLETED,
        severity: SecuritySeverity.MEDIUM,
        description:
          userId && portalAccountId
            ? 'Password set via emailed link (website and Care app)'
            : portalAccountId
              ? 'Care app password set via emailed link'
              : 'Password reset completed via emailed link',
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
        ...(portalAccountId ? { metadata: { portalAccountId } } : {}),
      });
    });

    const accounts: Array<'website' | 'app'> = [...(userId ? (['website'] as const) : []), ...(portalAccountId ? (['app'] as const) : [])];
    return { message: PASSWORD_RESET_COMPLETED_MESSAGE, data: { accounts } };
  }

  /** Active, non-deleted user by email (case-insensitive; an exact-case match wins if several exist). */
  private async findUserForPasswordReset(
    email: string,
  ): Promise<PasswordResetUser | null> {
    const matches = await this.prisma.user.findMany({
      where: {
        email: { equals: email, mode: 'insensitive' },
        deletedAt: null,
        isActive: true,
      },
      select: { id: true, email: true, firstName: true },
      take: 5,
    });
    if (matches.length <= 1) return matches[0] ?? null;
    return matches.find((u) => u.email === email) ?? null;
  }

  /**
   * A new account (e.g. an independent survey reviewer's) chooses its own password: the password
   * reset link, worded as an invitation and valid for ACCOUNT_INVITE_TOKEN_TTL_HOURS. Nobody ever
   * sets or sees the password. Returns false when no link could be sent (no reset address configured
   * or too many links this hour); the person can still use "Forgot password" later.
   */
  async sendAccountInvite(
    user: PasswordResetUser,
    opts: { requestedIp?: string | null; purpose: string },
  ): Promise<boolean> {
    return this.issuePasswordReset(user, opts.requestedIp ?? null, { purpose: opts.purpose });
  }

  /**
   * A single-use set-password link for an office login, a Care app account, or both (one password for both).
   * Given only one of them, the same person's other account is included when it can sign in (an office login's
   * linked Care app account, a Care app account's linked office login); pass null to leave it out. Earlier unused
   * links for these accounts stop working. Returns null when no link may be made: no set-password address
   * configured, or PASSWORD_RESET_MAX_TOKENS_PER_HOUR reached. Stores only the token's hash.
   */
  async issueSetPasswordToken(
    target: SetPasswordTarget,
    opts: { invite: boolean; requestedIp?: string | null },
  ): Promise<IssuedSetPasswordLink | null> {
    let userId = target.userId ?? null;
    let portalAccountId = target.portalAccountId ?? null;
    if (target.portalAccountId === undefined && userId) {
      const linked = await this.prisma.employeePortalAccount.findFirst({
        where: { userId, deletedAt: null, isEnabled: true, employee: { deletedAt: null, isActive: true } },
        select: { id: true },
      });
      portalAccountId = linked?.id ?? null;
    }
    if (target.userId === undefined && portalAccountId) {
      const account = await this.prisma.employeePortalAccount.findFirst({
        where: { id: portalAccountId },
        select: { user: { select: { id: true, isActive: true, deletedAt: true } } },
      });
      const u = account?.user;
      userId = u && u.isActive && !u.deletedAt ? u.id : null;
    }
    if (!userId && !portalAccountId) return null;

    const now = new Date();
    const since = { gt: new Date(now.getTime() - 60 * 60 * 1000) };
    const [userCount, appCount] = await Promise.all([
      userId ? this.prisma.passwordResetToken.count({ where: { userId, createdAt: since } }) : Promise.resolve(0),
      portalAccountId
        ? this.prisma.passwordResetToken.count({ where: { employeePortalAccountId: portalAccountId, createdAt: since } })
        : Promise.resolve(0),
    ]);
    if (Math.max(userCount, appCount) >= PASSWORD_RESET_MAX_TOKENS_PER_HOUR) {
      this.logger.warn(
        `Password reset per-account limit reached for ${userId ? `user ${userId}` : `app account ${portalAccountId}`}; not sending another link`,
      );
      return null;
    }

    const urlBase = this.getPasswordResetUrlBase();
    if (!urlBase) {
      this.logger.error(
        'PASSWORD_RESET_URL_BASE is not configured; password reset email not sent',
      );
      return null;
    }

    const rawToken = randomBytes(32).toString('base64url');
    const ttlMs = (opts.invite ? ACCOUNT_INVITE_TOKEN_TTL_HOURS * 60 : PASSWORD_RESET_TOKEN_TTL_MINUTES) * 60 * 1000;
    await this.prisma.$transaction([
      ...(userId ? [this.prisma.passwordResetToken.updateMany({ where: { userId, usedAt: null }, data: { usedAt: now } })] : []),
      ...(portalAccountId
        ? [this.prisma.passwordResetToken.updateMany({ where: { employeePortalAccountId: portalAccountId, usedAt: null }, data: { usedAt: now } })]
        : []),
      this.prisma.passwordResetToken.create({
        data: {
          userId,
          ...(portalAccountId ? { employeePortalAccountId: portalAccountId } : {}),
          tokenHash: hashPasswordResetToken(rawToken),
          expiresAt: new Date(now.getTime() + ttlMs),
          requestedIp: opts.requestedIp ?? null,
        },
      }),
    ]);

    return {
      rawToken,
      urlBase,
      link: setPasswordLink(urlBase, rawToken, Boolean(userId)),
      userId,
      portalAccountId,
      coversWebsite: Boolean(userId),
      coversApp: Boolean(portalAccountId),
      expiresInHours: opts.invite ? ACCOUNT_INVITE_TOKEN_TTL_HOURS : PASSWORD_RESET_TOKEN_TTL_MINUTES / 60,
    };
  }

  /** Branding for account emails, from Company Details and this API's settings. */
  async accountEmailBranding(): Promise<AccountEmailBranding | null> {
    const env: Record<string, string | undefined> = {};
    for (const key of ['ADMIN_APP_URL', 'PASSWORD_RESET_URL_BASE', 'NODE_ENV', 'MAIL_LOGO_URL', 'API_PUBLIC_URL']) {
      env[key] = this.config.get<string>(key) ?? (key === 'NODE_ENV' ? process.env.NODE_ENV : undefined);
    }
    return loadAccountEmailBranding(this.prisma, env);
  }

  private async issuePasswordReset(
    user: PasswordResetUser,
    requestedIp: string | null,
    invite?: { purpose: string },
  ): Promise<boolean> {
    // An independent reviewer's invitation never includes a Care app account.
    const issued = await this.issueSetPasswordToken(
      invite ? { userId: user.id, portalAccountId: null } : { userId: user.id },
      { invite: Boolean(invite), requestedIp },
    );
    if (!issued) return false;

    if (invite) {
      // Not awaited: a slow or failing mail provider must not change the response (timing or status).
      void this.mailService
        .send({
          kind: 'account',
          to: user.email,
          ...buildAccountInviteEmail(user.firstName, issued.link, invite.purpose),
          // The invitation link signs in as this user: never copy it to MAIL_BCC.
          skipBcc: true,
        })
        .catch((err: unknown) => {
          this.logger.warn(
            `Password reset email could not be sent for user ${user.id}: ${err instanceof Error ? err.message : String(err)}`,
          );
        });
      return true;
    }
    await this.sendResetEmail({
      to: user.email,
      firstName: user.firstName,
      link: issued.link,
      access: issued.coversApp ? 'both' : 'website',
      kind: 'account',
      accountId: user.id,
    });
    return true;
  }

  /**
   * Builds the email (reading Company Details) and hands it to the mail service without waiting for it: a slow or
   * failing mail provider must not change the response (timing or status). Never throws.
   */
  private async sendResetEmail(input: {
    to: string;
    firstName: string | null;
    link: string;
    access: 'website' | 'app' | 'both';
    kind: string;
    accountId: string;
  }): Promise<void> {
    const failed = (err: unknown) =>
      this.logger.warn(
        `Password reset email could not be sent for account ${input.accountId}: ${err instanceof Error ? err.message : String(err)}`,
      );
    try {
      const branding = await this.accountEmailBranding();
      if (!branding) throw new Error('No CareFlow site address configured (ADMIN_APP_URL / PASSWORD_RESET_URL_BASE)');
      const email = buildPasswordResetEmail({
        access: input.access,
        firstName: input.firstName,
        email: input.to,
        link: input.link,
        linkMinutes: PASSWORD_RESET_TOKEN_TTL_MINUTES,
        branding,
      });
      void this.mailService
        .send({
          kind: input.kind,
          to: input.to,
          subject: email.subject,
          text: email.text,
          html: email.html,
          // The reset link signs in as this person: never copy it to MAIL_BCC.
          skipBcc: true,
        })
        .catch(failed);
    } catch (err) {
      failed(err);
    }
  }

  private getPasswordResetUrlBase(): string | null {
    const configured = (
      this.config.get<string>('PASSWORD_RESET_URL_BASE') ?? ''
    )
      .trim()
      .replace(/\/+$/, '');
    if (configured) return configured;
    const nodeEnv = this.config.get<string>('NODE_ENV') ?? process.env.NODE_ENV;
    return nodeEnv === 'production' ? null : PASSWORD_RESET_DEV_URL_BASE;
  }

  async logout(user: RequestUser, req: Request) {
    const meta = this.auditLogs.getRequestMeta(req);
    if (user.accountKind === 'temporary_inspector') {
      await this.temporaryInspectorsService.clearRefreshToken(user.id);
      await this.auditLogs.logLogin({
        userId: undefined,
        email: user.username ?? user.email,
        event: 'logout',
        status: AuditStatus.SUCCESS,
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
      });
      await this.auditLogs.logAudit({
        userId: undefined,
        module: AuditModule.AUTH,
        action: AuditAction.LOGOUT,
        recordType: 'TemporaryInspector',
        recordId: user.id,
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
      });
      return { message: 'Logout successful', data: {} };
    }

    if (user.accountKind === 'service_user') {
      await this.serviceUserPortalAccountsService.clearRefreshToken(user.id);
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
        recordType: 'ServiceUserPortalAccount',
        recordId: user.id,
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
        metadata: { serviceUserId: user.serviceUserId },
      });
      return { message: 'Logout successful', data: {} };
    }

    if (user.accountKind === 'employee') {
      throw new UnauthorizedException('Use /employee-app/auth/logout for employee app sessions');
    }

    const dbUser = await this.usersService.findById(user.id);
    // This browser only: the person stays signed in on their other devices.
    await this.sessions.end(user.sessionId, 'SIGNED_OUT');
    await this.auditLogs.logLogin({
      userId: user.id,
      email: dbUser?.email ?? user.email,
      event: 'logout',
      status: AuditStatus.SUCCESS,
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
    });
    await this.auditLogs.logAudit({
      userId: user.id,
      module: AuditModule.AUTH,
      action: AuditAction.LOGOUT,
      recordType: 'User',
      recordId: user.id,
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
    });
    return { message: 'Logout successful', data: {} };
  }

  /** When a refresh token stops working (its exp), for the sign-in's expiry. */
  private refreshExpiry(refreshToken: string): Date {
    const exp = (this.jwtService.decode(refreshToken) as { exp?: number } | null)?.exp;
    return new Date(exp ? exp * 1000 : Date.now() + 7 * 86400000);
  }

  /** Tokens for one signed-in browser (sid: the AuthSession), checked on every request and renewal. */
  private async issueTokens(userId: string, sessionId: string) {
    const accessToken = await this.jwtService.signAsync({ sub: userId, sid: sessionId });

    const refreshSignOptions = {
      secret: this.config.get<string>('JWT_REFRESH_TOKEN_SECRET'),
      expiresIn: this.config.get<string>('JWT_REFRESH_TOKEN_EXPIRES_IN', '7d'),
      // Unique per issue so two tokens minted in the same second never share a hash.
      jwtid: randomUUID(),
    } as JwtSignOptions;

    const refreshToken = await this.jwtService.signAsync({ sub: userId, sid: sessionId }, refreshSignOptions);

    return { accessToken, refreshToken };
  }

  private async issueTemporaryInspectorTokens(inspectorId: string) {
    const accessToken = await this.jwtService.signAsync({ sub: inspectorId, typ: 'ti' });

    const refreshSignOptions = {
      secret: this.config.get<string>('JWT_REFRESH_TOKEN_SECRET'),
      expiresIn: this.config.get<string>('JWT_REFRESH_TOKEN_EXPIRES_IN', '7d'),
      // Unique per issue so two tokens minted in the same second never share a hash.
      jwtid: randomUUID(),
    } as JwtSignOptions;

    const refreshToken = await this.jwtService.signAsync({ sub: inspectorId, typ: 'ti' }, refreshSignOptions);

    return { accessToken, refreshToken };
  }

  private async issueServiceUserPortalTokens(accountId: string) {
    const accessToken = await this.jwtService.signAsync({ sub: accountId, typ: 'su' });

    const refreshSignOptions = {
      secret: this.config.get<string>('JWT_REFRESH_TOKEN_SECRET'),
      expiresIn: this.config.get<string>('JWT_REFRESH_TOKEN_EXPIRES_IN', '7d'),
      // Unique per issue so two tokens minted in the same second never share a hash.
      jwtid: randomUUID(),
    } as JwtSignOptions;

    const refreshToken = await this.jwtService.signAsync({ sub: accountId, typ: 'su' }, refreshSignOptions);

    return { accessToken, refreshToken };
  }
}

export function hashPasswordResetToken(rawToken: string): string {
  return createHash('sha256').update(rawToken, 'utf8').digest('hex');
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function buildAccountInviteEmail(firstName: string | null, link: string, purpose: string) {
  const name = firstName?.trim();
  const greeting = name ? `Hi ${name},` : 'Hi,';
  const intro = `A Careflow account has been made for you ${purpose}. Use the link below to choose your password:`;
  const expiry = `This link expires in ${ACCOUNT_INVITE_TOKEN_TTL_HOURS} hours and can be used once. After that, use "Forgot password" on the sign-in page.`;
  const ignore = "If you weren't expecting this, you can ignore this email.";
  const text = [greeting, '', intro, '', link, '', expiry, '', ignore].join('\n');
  const href = escapeHtml(link);
  const html = [
    `<p>${escapeHtml(greeting)}</p>`,
    `<p>${escapeHtml(intro)}</p>`,
    `<p><a href="${href}">Choose your password</a></p>`,
    `<p style="word-break:break-all;font-size:12px;color:#555">${href}</p>`,
    `<p>${escapeHtml(expiry)}</p>`,
    `<p>${escapeHtml(ignore)}</p>`,
  ].join('\n');
  return { subject: 'Your Careflow account', text, html };
}
