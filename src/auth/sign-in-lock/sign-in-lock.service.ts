import { Injectable, Logger } from '@nestjs/common';
import { AuditStatus, SecuritySeverity } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { MailService } from '../../mail/mail.service';
import { AuditLogsService } from '../../audit-logs/audit-logs.service';
import { AuditModule } from '../../audit-logs/enums/audit-module.enum';
import { AuditAction } from '../../audit-logs/enums/audit-action.enum';
import { SecurityEventType } from '../../audit-logs/enums/security-event.enum';
import { loadAccountEmailBranding } from '../../account-emails/account-email-branding';
import { loadOperationalTimeZone } from '../../visit-tasks/visit-task-window.util';
import { buildAccountLockedEmail } from './account-security-emails.content';
import {
  CODE_LIMIT_WHEN_LOCK_OFF,
  DEFAULT_SIGN_IN_LOCK_SETTINGS,
  accountLockedException,
  formatUnlockTime,
  nextLockState,
  roundUpToMinute,
  type SignInLockKind,
  type SignInLockSettings,
  type SignInLockState,
} from './sign-in-lock.util';

export type SignInLockAccount = {
  kind: SignInLockKind;
  id: string;
  /** Where the "your account was locked" email goes. Temporary inspectors have none. */
  email?: string | null;
  firstName?: string | null;
};

type RequestMeta = { ipAddress?: string | null; userAgent?: string | null };

/**
 * SEC-1: locks an office account or a temporary inspector login after too many failed sign-ins in a row
 * (General settings › Security). Only known accounts are counted, so unknown emails cannot fill the table.
 */
@Injectable()
export class SignInLockService {
  private readonly logger = new Logger(SignInLockService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditLogsService,
    private readonly mail: MailService,
  ) {}

  async settings(): Promise<SignInLockSettings> {
    const row = await this.prisma.organisationGeneralSettings.findFirst({
      select: {
        signInLockEnabled: true,
        signInLockAfterAttempts: true,
        signInLockMinutes: true,
        signInLockEmailPerson: true,
      },
    });
    const d = DEFAULT_SIGN_IN_LOCK_SETTINGS;
    return {
      enabled: row?.signInLockEnabled ?? d.enabled,
      afterAttempts: row?.signInLockAfterAttempts ?? d.afterAttempts,
      minutes: row?.signInLockMinutes ?? d.minutes,
      emailPerson: row?.signInLockEmailPerson ?? d.emailPerson,
    };
  }

  /** When the account is locked now: the time it unlocks. */
  async lockedUntil(kind: SignInLockKind, accountId: string): Promise<Date | null> {
    const row = await this.prisma.signInLock.findUnique({
      where: { accountKind_accountId: { accountKind: kind, accountId } },
      select: { lockedUntil: true },
    });
    return row?.lockedUntil && row.lockedUntil > new Date() ? row.lockedUntil : null;
  }

  async exception(kind: SignInLockKind, lockedUntil: Date) {
    return accountLockedException(kind, lockedUntil, await loadOperationalTimeZone(this.prisma));
  }

  /**
   * Counts one failed sign-in. Returns the time the account unlocks when it is now locked, else null.
   * `step` CODE is a wrong two-step code: always limited, also while the password lockout is switched off.
   */
  async recordFailure(
    account: SignInLockAccount,
    meta: RequestMeta,
    step: 'PASSWORD' | 'CODE' = 'PASSWORD',
  ): Promise<Date | null> {
    const settings = await this.settings();
    if (!settings.enabled && step === 'PASSWORD') return null;
    const limit = settings.enabled ? settings : CODE_LIMIT_WHEN_LOCK_OFF;
    const now = new Date();
    const where = { accountKind_accountId: { accountKind: account.kind, accountId: account.id } };

    // One row lock per account, so guesses sent at the same moment are each counted.
    const { state, justLocked } = await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`
        INSERT INTO "identity"."SignInLock" ("accountKind", "accountId", "failedCount", "updatedAt")
        VALUES (${account.kind}, ${account.id}::uuid, 0, ${now})
        ON CONFLICT ("accountKind", "accountId") DO NOTHING`;
      await tx.$queryRaw`
        SELECT 1 FROM "identity"."SignInLock"
        WHERE "accountKind" = ${account.kind} AND "accountId" = ${account.id}::uuid FOR UPDATE`;
      const current = (await tx.signInLock.findUnique({ where })) as SignInLockState | null;
      const next = nextLockState(current, now, limit);
      await tx.signInLock.update({
        where,
        data: {
          failedCount: next.state.failedCount,
          firstFailedAt: next.state.firstFailedAt,
          lockedUntil: next.state.lockedUntil,
          updatedAt: now,
        },
      });
      return next;
    });

    if (justLocked && state.lockedUntil) {
      await this.onLocked(account, state.failedCount, state.lockedUntil, meta);
      if (settings.emailPerson && account.email)
        void this.emailLocked(account, state.failedCount, now, state.lockedUntil);
    }
    return state.lockedUntil;
  }

  /**
   * A full sign-in clears the count. Returns the unlock time instead when the account was locked in the meantime
   * (guesses sent at the same moment as the right password), so that sign-in must be refused too.
   */
  async clearAfterSignIn(kind: SignInLockKind, accountId: string): Promise<Date | null> {
    await this.prisma.signInLock.deleteMany({
      where: {
        accountKind: kind,
        accountId,
        OR: [{ lockedUntil: null }, { lockedUntil: { lte: new Date() } }],
      },
    });
    return this.lockedUntil(kind, accountId);
  }

  private async onLocked(account: SignInLockAccount, failedCount: number, lockedUntil: Date, meta: RequestMeta) {
    const staff = account.kind === 'USER';
    const common = {
      userId: staff ? account.id : undefined,
      description: `${staff ? 'Office account' : 'Temporary inspector login'} locked after ${failedCount} failed sign-ins`,
      ipAddress: meta.ipAddress ?? undefined,
      userAgent: meta.userAgent ?? undefined,
      metadata: { failedCount, lockedUntil: lockedUntil.toISOString() },
    };
    await this.audit.logAudit({
      ...common,
      module: AuditModule.AUTH,
      action: AuditAction.ACCOUNT_LOCKED,
      recordType: staff ? 'User' : 'TemporaryInspector',
      recordId: account.id,
      status: AuditStatus.SUCCESS,
    });
    await this.audit.logSecurityEvent({
      ...common,
      eventType: SecurityEventType.ACCOUNT_LOCKED,
      severity: SecuritySeverity.HIGH,
    });
  }

  /** Never delays or fails the sign-in answer. */
  private async emailLocked(account: SignInLockAccount, failedCount: number, at: Date, lockedUntil: Date) {
    try {
      const branding = await loadAccountEmailBranding(this.prisma);
      if (!branding) throw new Error('No CareFlow site address configured');
      const timeZone = await loadOperationalTimeZone(this.prisma);
      const email = buildAccountLockedEmail({
        firstName: account.firstName ?? null,
        email: account.email!,
        failedCount,
        lockedAt: formatUnlockTime(at, timeZone, at),
        unlocksAt: formatUnlockTime(roundUpToMinute(lockedUntil), timeZone, at),
        branding,
      });
      await this.mail.send({
        kind: 'account',
        to: account.email!,
        subject: email.subject,
        text: email.text,
        html: email.html,
        skipBcc: true,
      });
    } catch (err) {
      this.logger.warn(
        `Account locked email could not be sent for ${account.id}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
}
