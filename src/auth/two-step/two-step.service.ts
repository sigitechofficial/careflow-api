import {
  BadRequestException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { randomUUID } from 'crypto';
import { SecuritySeverity } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { MailService } from '../../mail/mail.service';
import { AuditLogsService } from '../../audit-logs/audit-logs.service';
import { AuditModule } from '../../audit-logs/enums/audit-module.enum';
import { AuditAction } from '../../audit-logs/enums/audit-action.enum';
import { SecurityEventType } from '../../audit-logs/enums/security-event.enum';
import { loadAccountEmailBranding } from '../../account-emails/account-email-branding';
import { decryptFieldValue, encryptFieldValue } from '../../common/utils/field-encryption.util';
import { verifyPassword } from '../../common/utils/password.util';
import { systemKeysOf } from '../../common/auth/system-roles';
import { UsersService, type UserAdminActor } from '../../users/users.service';
import { SignInLockService, type SignInLockAccount } from '../sign-in-lock/sign-in-lock.service';
import { buildSignInCodeEmail, buildTwoStepResetEmail } from '../sign-in-lock/account-security-emails.content';
import { matchTotp, newTotpSecret, otpauthUrl } from './totp.util';
import {
  CHALLENGE_MINUTES,
  DEFAULT_TWO_STEP_SETTINGS,
  MAX_CODE_ATTEMPTS,
  MAX_EMAILS_PER_CHALLENGE,
  MAX_EMAILS_PER_HOUR,
  TWO_STEP_MODES,
  describeUserAgent,
  deviceTokenHash,
  emailCodeHash,
  maskEmail,
  newDeviceToken,
  newEmailCode,
  newRecoveryCodes,
  recoveryCodeHash,
  resetTwoStep,
  twoStepApplies,
  twoStepMethods,
  type TwoStepMethod,
  type TwoStepMode,
  type TwoStepSettings,
} from './two-step.util';

type RequestMeta = { ipAddress?: string | null; userAgent?: string | null };
type Person = { id: string; email: string; firstName: string | null; passwordHash: string; roleKeys: string[] };
type Proof = { currentPassword: string; code?: string };

/** How long to wait for the mail server before telling the person to check their inbox anyway. */
const EMAIL_WAIT_MS = 10_000;
const DAY_MS = 86_400_000;

export const SIGN_IN_TIMED_OUT_MESSAGE = 'This sign-in has timed out. Enter your email and password again.';
const WRONG_CODE_MESSAGE = 'That code isn’t right. Check it and try again.';

const timedOut = () =>
  new UnauthorizedException({ statusCode: 401, code: 'SIGN_IN_STEP_EXPIRED', message: SIGN_IN_TIMED_OUT_MESSAGE });

const tooManyCodes = (message: string) =>
  new HttpException({ statusCode: 429, code: 'TOO_MANY_CODES', message }, HttpStatus.TOO_MANY_REQUESTS);

const lockAccount = (p: Person): SignInLockAccount => ({ kind: 'USER', id: p.id, email: p.email, firstName: p.firstName });

/**
 * SEC-1: the second step of signing in to the office website: a code from an authenticator app, by email, or a
 * recovery code (General settings › Sign-in security). Codes, secrets and recovery codes are never logged or audited.
 */
@Injectable()
export class TwoStepService {
  private readonly logger = new Logger(TwoStepService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditLogsService,
    private readonly mail: MailService,
    private readonly lock: SignInLockService,
    private readonly users: UsersService,
  ) {}

  async settings(): Promise<TwoStepSettings> {
    const row = await this.prisma.organisationGeneralSettings.findFirst({
      select: { twoStepMode: true, twoStepEmailCodes: true, twoStepTrustedDeviceDays: true },
    });
    const d = DEFAULT_TWO_STEP_SETTINGS;
    return {
      mode: TWO_STEP_MODES.includes(row?.twoStepMode as TwoStepMode) ? (row!.twoStepMode as TwoStepMode) : d.mode,
      emailCodes: row?.twoStepEmailCodes ?? d.emailCodes,
      trustedDeviceDays: row?.twoStepTrustedDeviceDays ?? d.trustedDeviceDays,
    };
  }

  // ---- Signing in ---------------------------------------------------------------------------------------------

  /**
   * After a right password. Null: no code needed (switched off, not for this person, or a trusted device).
   * Otherwise what to ask for; no tokens are given until it is answered.
   */
  async begin(userId: string, deviceToken: string | undefined, meta: RequestMeta) {
    const settings = await this.settings();
    if (settings.mode === 'OFF') return null;
    const person = await this.person(userId);
    if (!person) throw timedOut();
    const enrolled = Boolean((await this.enrolment(userId))?.enrolledAt);
    if (!twoStepApplies(settings.mode, person.roleKeys, enrolled)) return null;
    if (deviceToken && (await this.useTrustedDevice(userId, deviceToken, settings, meta))) return null;

    const methods = twoStepMethods(settings, enrolled);
    const now = Date.now();
    await this.prisma.signInChallenge.deleteMany({ where: { userId, createdAt: { lt: new Date(now - 3_600_000) } } });
    const challenge = await this.prisma.signInChallenge.create({
      data: {
        id: randomUUID(),
        userId,
        purpose: methods.length ? 'VERIFY' : 'ENROL',
        expiresAt: new Date(now + CHALLENGE_MINUTES * 60_000),
      },
    });
    return {
      step: methods.length ? ('SECOND_FACTOR' as const) : ('SECOND_FACTOR_ENROL' as const),
      challengeId: challenge.id,
      methods,
      ...(methods.includes('EMAIL') ? { emailHint: maskEmail(person.email) } : {}),
      trustedDeviceDays: settings.trustedDeviceDays,
      expiresAt: challenge.expiresAt.toISOString(),
    };
  }

  /** Emails a code for this sign-in. A new code replaces the last one. */
  async sendEmailCode(challengeId: string) {
    const { challenge, person } = await this.openChallenge(challengeId, 'VERIFY');
    if (!(await this.settings()).emailCodes)
      throw new BadRequestException('Codes by email are switched off. Use your authenticator app.');
    const lastHour = await this.prisma.signInChallenge.aggregate({
      where: { userId: person.id, createdAt: { gt: new Date(Date.now() - 3_600_000) } },
      _sum: { emailsSent: true },
    });
    if ((lastHour._sum.emailsSent ?? 0) >= MAX_EMAILS_PER_HOUR)
      throw tooManyCodes('Too many codes have been emailed. Wait an hour, or use another way to sign in.');

    const code = newEmailCode();
    const claimed = await this.prisma.signInChallenge.updateMany({
      where: { id: challenge.id, consumedAt: null, emailsSent: { lt: MAX_EMAILS_PER_CHALLENGE } },
      data: { emailCodeHash: emailCodeHash(challenge.id, code), emailsSent: { increment: 1 } },
    });
    if (claimed.count !== 1)
      throw tooManyCodes(`Only ${MAX_EMAILS_PER_CHALLENGE} codes can be emailed for one sign-in. Use the last one, or start again.`);

    const branding = await loadAccountEmailBranding(this.prisma);
    if (!branding) {
      this.logger.error('Sign-in code not sent: no CareFlow site address configured (ADMIN_APP_URL)');
      throw this.codeNotSent();
    }
    const minutes = Math.max(1, Math.floor((challenge.expiresAt.getTime() - Date.now()) / 60_000));
    const email = buildSignInCodeEmail({ firstName: person.firstName, email: person.email, code, minutes, branding });
    const sending = this.mail.send({
      kind: 'sign-in-codes',
      to: person.email,
      subject: email.subject,
      text: email.text,
      html: email.html,
      skipBcc: true,
      secretBody: true,
    });
    let timer: NodeJS.Timeout | undefined;
    const waited = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, EMAIL_WAIT_MS);
    });
    sending.catch(() => undefined);
    try {
      await Promise.race([sending, waited]);
    } catch (err) {
      this.logger.warn(`Sign-in code not sent to user ${person.id}: ${err instanceof Error ? err.message : String(err)}`);
      throw this.codeNotSent();
    } finally {
      clearTimeout(timer);
    }
    return { sentTo: maskEmail(person.email), expiresAt: challenge.expiresAt.toISOString() };
  }

  /** Checks the code. Returns who may now be signed in. Wrong codes count towards the account lockout. */
  async verify(challengeId: string, method: TwoStepMethod, code: string, meta: RequestMeta): Promise<{ userId: string }> {
    const { challenge, person } = await this.openChallenge(challengeId, 'VERIFY');
    const enrolled = Boolean((await this.enrolment(person.id))?.enrolledAt);
    if (!twoStepMethods(await this.settings(), enrolled).includes(method))
      throw new BadRequestException('That way of signing in isn’t available. Choose another.');
    // Each try is claimed before it is checked, so tries sent at the same moment can't go over the limit.
    const attempts = await this.claimAttempt(challenge.id);

    const right =
      method === 'EMAIL'
        ? challenge.emailCodeHash !== null &&
          challenge.emailCodeHash === emailCodeHash(challenge.id, code.replace(/\s/g, ''))
        : await this.useAppOrRecoveryCode(person.id, method, code);
    if (!right) {
      await this.audit.logFailedLogin({
        channel: 'staff',
        reason: 'wrong_code',
        identifier: person.email,
        userId: person.id,
        recordType: 'User',
        recordId: person.id,
        description: 'Failed login — wrong two-step code',
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
        metadata: { method },
      });
      const locked = await this.lock.recordFailure(lockAccount(person), meta, 'CODE');
      if (locked) throw await this.lock.exception('USER', locked);
      if (attempts >= MAX_CODE_ATTEMPTS) throw timedOut();
      throw new UnauthorizedException({ statusCode: 401, code: 'WRONG_CODE', message: WRONG_CODE_MESSAGE });
    }
    await this.consume(challenge.id);
    if (method === 'RECOVERY')
      await this.auditOwn(person.id, AuditAction.RECOVERY_CODE_USED, 'Signed in with a recovery code', meta);
    return { userId: person.id };
  }

  /** Forced set-up at sign-in: codes by email are off and this person has no authenticator app yet. */
  async beginEnrolAtSignIn(challengeId: string) {
    const { person } = await this.openChallenge(challengeId, 'ENROL');
    return this.newSecret(person);
  }

  async confirmEnrolAtSignIn(challengeId: string, code: string, meta: RequestMeta) {
    const { challenge, person } = await this.openChallenge(challengeId, 'ENROL');
    if ((await this.enrolment(person.id))?.enrolledAt) throw timedOut();
    await this.claimAttempt(challenge.id);
    const recoveryCodes = await this.confirmSecret(person.id, code, meta);
    await this.consume(challenge.id);
    return { userId: person.id, recoveryCodes };
  }

  /** "Remember this device": the token is given once and only its hash is kept. Null when the setting is 0 days. */
  async trustDevice(userId: string, meta: RequestMeta): Promise<{ token: string; expiresAt: string } | null> {
    const { trustedDeviceDays } = await this.settings();
    if (trustedDeviceDays <= 0) return null;
    const token = newDeviceToken();
    const expiresAt = new Date(Date.now() + trustedDeviceDays * DAY_MS);
    await this.prisma.trustedDevice.deleteMany({ where: { userId, expiresAt: { lte: new Date() } } });
    await this.prisma.trustedDevice.create({
      data: {
        id: randomUUID(),
        userId,
        tokenHash: deviceTokenHash(token),
        userAgent: meta.userAgent?.slice(0, 500) ?? null,
        ipAddress: meta.ipAddress?.slice(0, 100) ?? null,
        expiresAt,
      },
    });
    const name = describeUserAgent(meta.userAgent);
    await this.auditOwn(userId, AuditAction.TRUSTED_DEVICE_ADDED, `Trusted device added: ${name}`, meta);
    return { token, expiresAt: expiresAt.toISOString() };
  }

  // ---- The person's own account page --------------------------------------------------------------------------

  async status(userId: string) {
    const [settings, row, person, devices] = await Promise.all([
      this.settings(),
      this.enrolment(userId),
      this.person(userId),
      this.prisma.trustedDevice.findMany({
        where: { userId, expiresAt: { gt: new Date() } },
        orderBy: { lastUsedAt: 'desc' },
      }),
    ]);
    const enrolled = Boolean(row?.enrolledAt);
    return {
      mode: settings.mode,
      /** They are asked for a code when they sign in. */
      applies: twoStepApplies(settings.mode, person?.roleKeys ?? [], enrolled),
      emailCodes: settings.emailCodes,
      authenticatorSetUpAt: row?.enrolledAt?.toISOString() ?? null,
      recoveryCodesLeft: enrolled ? (row?.recoveryCodeHashes.length ?? 0) : 0,
      trustedDeviceDays: settings.trustedDeviceDays,
      trustedDevices: devices
        .filter((d) => this.deviceStillTrusted(d, settings))
        .map((d) => ({
          id: d.id,
          name: describeUserAgent(d.userAgent),
          ipAddress: d.ipAddress,
          addedAt: d.createdAt.toISOString(),
          lastUsedAt: d.lastUsedAt.toISOString(),
        })),
    };
  }

  async beginSetUp(userId: string, proof: Proof, meta: RequestMeta) {
    if ((await this.settings()).mode === 'OFF')
      throw new BadRequestException('Two-step sign-in is switched off for your organisation.');
    return this.newSecret(await this.proveOwn(userId, proof, meta));
  }

  async confirmSetUp(userId: string, code: string, meta: RequestMeta) {
    return { recoveryCodes: await this.confirmSecret(userId, code, meta) };
  }

  async replaceRecoveryCodes(userId: string, proof: Proof, meta: RequestMeta) {
    if (!(await this.enrolment(userId))?.enrolledAt)
      throw new BadRequestException('Set up an authenticator app first.');
    await this.proveOwn(userId, proof, meta);
    const recoveryCodes = newRecoveryCodes();
    await this.prisma.userTwoStep.update({
      where: { userId },
      data: { recoveryCodeHashes: recoveryCodes.map((c) => recoveryCodeHash(userId, c)) },
    });
    await this.auditOwn(
      userId,
      AuditAction.RECOVERY_CODES_CREATED,
      'New recovery codes created; the old ones stopped working',
      meta,
    );
    return { recoveryCodes };
  }

  async forgetDevice(userId: string, deviceId: string, meta: RequestMeta) {
    const gone = await this.prisma.trustedDevice.deleteMany({ where: { id: deviceId, userId } });
    if (!gone.count) throw new NotFoundException('That device is no longer trusted.');
    await this.auditOwn(userId, AuditAction.TRUSTED_DEVICE_REMOVED, 'Trusted device removed', meta);
  }

  // ---- The office ---------------------------------------------------------------------------------------------

  /**
   * Someone lost their phone: their authenticator app, recovery codes and trusted devices are removed. Never your
   * own, and a Super Admin's needs another Super Admin.
   */
  async officeReset(actor: UserAdminActor, userId: string, meta: RequestMeta) {
    if (actor.id === userId)
      throw new ForbiddenException(
        'You can’t reset your own two-step sign-in. Use a recovery code, or ask another office user.',
      );
    const target = await this.users.assertCanManageById(actor, userId, 'users.resetTwoStep');
    if (!(await resetTwoStep(this.prisma, userId)))
      return {
        message: 'Nothing to reset: they have no authenticator app or trusted device',
        data: { id: userId, wasReset: false },
      };
    const description = `Two-step sign-in reset for ${target.email}`;
    await this.audit.logAudit({
      userId: actor.id,
      module: AuditModule.USER,
      action: AuditAction.TWO_STEP_RESET,
      recordType: 'User',
      recordId: userId,
      description,
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      metadata: { route: 'users.resetTwoStep' },
    });
    await this.audit.logSecurityEvent({
      userId,
      eventType: SecurityEventType.MFA_DISABLED,
      severity: SecuritySeverity.HIGH,
      description,
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      metadata: { resetById: actor.id },
    });
    void this.emailReset(target);
    return { message: 'Two-step sign-in reset', data: { id: userId, wasReset: true } };
  }

  // ---- Inside -------------------------------------------------------------------------------------------------

  private codeNotSent() {
    return new ServiceUnavailableException({
      statusCode: 503,
      code: 'SIGN_IN_CODE_NOT_SENT',
      message: 'The code couldn’t be emailed. Try again, or use another way to sign in.',
    });
  }

  private async person(userId: string): Promise<Person | null> {
    const u = await this.prisma.user.findFirst({
      where: { id: userId, isActive: true, deletedAt: null },
      select: {
        id: true,
        email: true,
        firstName: true,
        passwordHash: true,
        userRoles: {
          where: { role: { deletedAt: null, isActive: true } },
          select: { role: { select: { systemKey: true } } },
        },
      },
    });
    if (!u) return null;
    const { userRoles, ...rest } = u;
    return { ...rest, roleKeys: systemKeysOf(userRoles.map((r) => r.role)) };
  }

  private enrolment(userId: string) {
    return this.prisma.userTwoStep.findUnique({ where: { userId } });
  }

  /** A sign-in step that can still be answered, for a person who isn't locked. */
  private async openChallenge(id: string, purpose: 'VERIFY' | 'ENROL') {
    const challenge = await this.prisma.signInChallenge.findUnique({ where: { id } });
    if (!challenge || challenge.purpose !== purpose || challenge.consumedAt || challenge.expiresAt <= new Date())
      throw timedOut();
    const person = await this.person(challenge.userId);
    if (!person) throw timedOut();
    const locked = await this.lock.lockedUntil('USER', person.id);
    if (locked) throw await this.lock.exception('USER', locked);
    return { challenge, person };
  }

  private async claimAttempt(id: string): Promise<number> {
    const claimed = await this.prisma.signInChallenge.updateMany({
      where: { id, consumedAt: null, expiresAt: { gt: new Date() }, attempts: { lt: MAX_CODE_ATTEMPTS } },
      data: { attempts: { increment: 1 } },
    });
    if (claimed.count !== 1) throw timedOut();
    const row = await this.prisma.signInChallenge.findUnique({ where: { id }, select: { attempts: true } });
    return row?.attempts ?? MAX_CODE_ATTEMPTS;
  }

  /** One sign-in per answered step, also when it is answered twice at the same moment. */
  private async consume(id: string): Promise<void> {
    const done = await this.prisma.signInChallenge.updateMany({
      where: { id, consumedAt: null },
      data: { consumedAt: new Date() },
    });
    if (done.count !== 1) throw timedOut();
  }

  /** Checks an authenticator app or recovery code and uses it up, so neither ever works twice. */
  private async useAppOrRecoveryCode(userId: string, method: 'TOTP' | 'RECOVERY', code: string): Promise<boolean> {
    if (method === 'RECOVERY') {
      const hash = recoveryCodeHash(userId, code);
      const used = await this.prisma.$executeRaw`
        UPDATE "identity"."UserTwoStep"
        SET "recoveryCodeHashes" = array_remove("recoveryCodeHashes", ${hash}), "updatedAt" = ${new Date()}
        WHERE "userId" = ${userId}::uuid AND "enrolledAt" IS NOT NULL AND ${hash} = ANY("recoveryCodeHashes")`;
      return used === 1;
    }
    const row = await this.enrolment(userId);
    if (!row?.enrolledAt || !row.encryptedSecret) return false;
    const step = matchTotp(decryptFieldValue(row.encryptedSecret), code.replace(/\s/g, ''), new Date());
    if (step === null) return false;
    const used = await this.prisma.userTwoStep.updateMany({
      where: { userId, OR: [{ lastTotpStep: null }, { lastTotpStep: { lt: step } }] },
      data: { lastTotpStep: step },
    });
    return used.count === 1;
  }

  /** The password, and a code when an authenticator app is already set up: so a borrowed screen can't replace it. */
  private async proveOwn(userId: string, proof: Proof, meta: RequestMeta): Promise<Person> {
    const person = await this.person(userId);
    if (!person) throw new NotFoundException('User not found');
    const locked = await this.lock.lockedUntil('USER', userId);
    if (locked) throw await this.lock.exception('USER', locked);
    const refuse = async (message: string) => {
      const now = await this.lock.recordFailure(lockAccount(person), meta, 'CODE');
      if (now) throw await this.lock.exception('USER', now);
      throw new BadRequestException(message);
    };
    if (!(await verifyPassword(proof.currentPassword, person.passwordHash)))
      await refuse('Your current password isn’t right.');
    if ((await this.enrolment(userId))?.enrolledAt) {
      const code = proof.code?.trim() ?? '';
      if (!code) throw new BadRequestException('Enter a code from your current authenticator app, or a recovery code.');
      const method = /^\d{6}$/.test(code.replace(/\s/g, '')) ? 'TOTP' : 'RECOVERY';
      if (!(await this.useAppOrRecoveryCode(userId, method, code))) await refuse(WRONG_CODE_MESSAGE);
    }
    return person;
  }

  private async newSecret(person: Person) {
    const secret = newTotpSecret();
    const pendingEncryptedSecret = encryptFieldValue(secret);
    await this.prisma.userTwoStep.upsert({
      where: { userId: person.id },
      create: { userId: person.id, pendingEncryptedSecret },
      update: { pendingEncryptedSecret },
    });
    return { setUpKey: secret, otpauthUrl: otpauthUrl(secret, person.email, 'CareFlow') };
  }

  private async confirmSecret(userId: string, code: string, meta: RequestMeta): Promise<string[]> {
    const startAgain = () => new BadRequestException('Start setting up your authenticator app again.');
    const row = await this.enrolment(userId);
    if (!row?.pendingEncryptedSecret) throw startAgain();
    const step = matchTotp(decryptFieldValue(row.pendingEncryptedSecret), code.replace(/\s/g, ''), new Date());
    if (step === null)
      throw new BadRequestException(
        'That code isn’t right. Check your phone sets its clock automatically, then enter the newest code.',
      );
    const recoveryCodes = newRecoveryCodes();
    const done = await this.prisma.userTwoStep.updateMany({
      where: { userId, pendingEncryptedSecret: row.pendingEncryptedSecret },
      data: {
        encryptedSecret: row.pendingEncryptedSecret,
        pendingEncryptedSecret: null,
        enrolledAt: new Date(),
        // The code just used can't be used again to sign in.
        lastTotpStep: step,
        recoveryCodeHashes: recoveryCodes.map((c) => recoveryCodeHash(userId, c)),
      },
    });
    if (done.count !== 1) throw startAgain();
    await this.auditOwn(userId, AuditAction.TWO_STEP_ENROLLED, 'Authenticator app set up for two-step sign-in', meta);
    return recoveryCodes;
  }

  /** The setting may have been made shorter since the device was trusted. */
  private deviceStillTrusted(d: { createdAt: Date; expiresAt: Date }, settings: TwoStepSettings): boolean {
    const now = Date.now();
    return d.expiresAt.getTime() > now && d.createdAt.getTime() + settings.trustedDeviceDays * DAY_MS > now;
  }

  private async useTrustedDevice(userId: string, token: string, settings: TwoStepSettings, meta: RequestMeta) {
    const row = await this.prisma.trustedDevice.findUnique({ where: { tokenHash: deviceTokenHash(token) } });
    if (!row || row.userId !== userId || !this.deviceStillTrusted(row, settings)) return false;
    await this.prisma.trustedDevice.updateMany({
      where: { id: row.id },
      data: { lastUsedAt: new Date(), ...(meta.ipAddress ? { ipAddress: meta.ipAddress.slice(0, 100) } : {}) },
    });
    return true;
  }

  private auditOwn(userId: string, action: AuditAction, description: string, meta: RequestMeta) {
    return this.audit.logAudit({
      userId,
      module: AuditModule.AUTH,
      action,
      recordType: 'User',
      recordId: userId,
      description,
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
    });
  }

  private async emailReset(target: { id: string; email: string; firstName: string | null }) {
    try {
      const branding = await loadAccountEmailBranding(this.prisma);
      if (!branding) throw new Error('No CareFlow site address configured');
      const email = buildTwoStepResetEmail({ firstName: target.firstName, email: target.email, branding });
      await this.mail.send({
        kind: 'account',
        to: target.email,
        subject: email.subject,
        text: email.text,
        html: email.html,
        skipBcc: true,
      });
    } catch (err) {
      this.logger.warn(
        `Two-step reset email could not be sent for ${target.id}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
}
