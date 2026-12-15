import { Injectable, Logger, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../prisma/prisma.service';
import { MailService } from '../mail/mail.service';
import { TextMessageService } from '../text-messages/text-message.service';
import { CarePolicyService } from '../care-policies/care-policy.service';
import { resolveManagerUserIds } from '../notifications/resolve-manager-recipients';
import { SYSTEM_ROLE } from '../common/auth/system-roles';

/** How each outside channel is set up, for ECM health and the settings page (D6: never pretend to send). */
export type OfficeAlertChannelStatus = {
  email: { mode: string; configured: boolean; warning: string | null };
  text: { mode: string; configured: boolean; warning: string | null };
};

export type OfficeAlertSendOutcome = { sent: number; skipped: string | null };

/**
 * A6 / A12 (D6): office alerts by email and text. Email goes to the office users the alert was
 * routed to; a text goes to whoever is on call for the branch right now (Scheduling › On call).
 * Both go through Administration › Message delivery (kinds "visit-alerts", "alert-digest" and
 * "on-call-alerts"), so an organisation can switch them off or limit who gets them.
 * Never throws: a failed email or text never fails the alert itself.
 */
@Injectable()
export class OfficeAlertDeliveryService {
  private readonly logger = new Logger(OfficeAlertDeliveryService.name);

  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly mail?: MailService,
    @Optional() private readonly text?: TextMessageService,
    @Optional() private readonly config?: ConfigService,
    @Optional() private readonly carePolicies?: CarePolicyService,
  ) {}

  channelStatus(): OfficeAlertChannelStatus {
    const mailMode = this.config?.get<string>('mail.mode', 'log') ?? 'log';
    const mailReady = Boolean(this.mail?.isConfigured()) && mailMode !== 'log';
    const textMode = this.text?.mode ?? 'off';
    return {
      email: {
        mode: mailMode,
        configured: mailReady,
        warning: mailReady
          ? null
          : this.config?.get<boolean>('mail.realSendingBlocked')
            ? 'Real email is blocked on this server (D33), so alert emails and the daily digest are written to the API log.'
            : 'Email is not set up (MAIL_MODE is "log"), so alert emails and the daily digest are written to the API log, not sent.',
      },
      text: {
        mode: textMode,
        configured: textMode === 'live',
        warning:
          textMode === 'live'
            ? null
            : textMode === 'off'
              ? 'Texts are switched off (TEXT_MESSAGE_MODE=off): the on-call person is not texted about urgent alerts.'
              : 'No text provider is set up, so texts to the on-call person are written to the API log, not sent.',
      },
    };
  }

  /** Full link into the admin app, when ADMIN_APP_URL is set. */
  adminLink(path: string): string | null {
    const base = (this.config?.get<string>('app.adminAppUrl') ?? '')
      .trim()
      .replace(/\/+$/, '');
    return base ? `${base}${path.startsWith('/') ? path : `/${path}`}` : null;
  }

  /** Emails the office users (by user id) an alert or digest. */
  async emailUsers(
    userIds: string[],
    mail: {
      subject: string;
      text: string;
      html?: string;
      kind: 'visit-alerts' | 'alert-digest';
    },
  ): Promise<OfficeAlertSendOutcome> {
    if (!this.mail) return { sent: 0, skipped: 'Email is not available' };
    const ids = [...new Set(userIds)].filter(Boolean);
    if (!ids.length) return { sent: 0, skipped: 'Nobody to email' };
    const users = await this.prisma.user.findMany({
      where: { id: { in: ids }, isActive: true, deletedAt: null },
      select: { email: true },
    });
    const to = [
      ...new Set(
        users
          .map((u) => u.email?.trim())
          .filter((e): e is string => Boolean(e)),
      ),
    ];
    if (!to.length) return { sent: 0, skipped: 'No email addresses' };
    try {
      await this.mail.send({
        to,
        subject: mail.subject,
        text: mail.text,
        html: mail.html,
        kind: mail.kind,
      });
      return { sent: to.length, skipped: null };
    } catch (err) {
      this.logger.warn(
        `Office alert email not sent (${mail.kind}): ${(err as Error).message}`,
      );
      return { sent: 0, skipped: (err as Error).message };
    }
  }

  /** People on call for this branch now (branch shifts, plus organisation-wide shifts). */
  async onCallEmployeeIds(
    locationId: string | null,
    at = new Date(),
  ): Promise<string[]> {
    const shifts = await this.prisma.onCallShift.findMany({
      where: {
        deletedAt: null,
        startsAt: { lte: at },
        endsAt: { gt: at },
        OR: [{ locationId: null }, ...(locationId ? [{ locationId }] : [])],
      },
      select: { employeeId: true, locationId: true, tier: true },
      orderBy: [{ tier: 'asc' }, { startsAt: 'asc' }],
    });
    // A branch's own on-call comes before an organisation-wide one.
    const ordered = [
      ...shifts.filter((s) => s.locationId === locationId),
      ...shifts.filter((s) => s.locationId !== locationId),
    ];
    return [...new Set(ordered.map((s) => s.employeeId))];
  }

  /**
   * OC-1: who is texted when nobody is on call (Care policies › If nobody is on call, text):
   * the Registered Manager, or them and the branch's managers, as staff records with a mobile.
   * Office accounts carry no phone number: the person's staff record is found through their
   * Care app account.
   */
  private async fallbackEmployeeIds(
    locationId: string | null,
  ): Promise<{ employeeIds: string[]; who: string | null }> {
    const mode = this.carePolicies
      ? await this.carePolicies.value<string>('ON_CALL_FALLBACK_TEXT', { locationId })
      : 'NOBODY';
    if (mode === 'NOBODY') return { employeeIds: [], who: null };
    const roleKeys =
      mode === 'MANAGERS'
        ? [SYSTEM_ROLE.REGISTERED_MANAGER, SYSTEM_ROLE.MANAGER]
        : [SYSTEM_ROLE.REGISTERED_MANAGER];
    const who = mode === 'MANAGERS' ? 'the Registered Manager and managers' : 'the Registered Manager';
    const userIds = await resolveManagerUserIds(this.prisma as never, { locationId, roleKeys });
    if (!userIds.length) return { employeeIds: [], who };
    const accounts = await this.prisma.employeePortalAccount.findMany({
      where: { userId: { in: userIds } },
      select: { employeeId: true },
    });
    return { employeeIds: [...new Set(accounts.map((a) => a.employeeId))], who };
  }

  /** Texts whoever is on call for the branch; when nobody is, the fallback people (OC-1). */
  async textOnCall(
    locationId: string | null,
    body: string,
  ): Promise<OfficeAlertSendOutcome> {
    if (!this.text) return { sent: 0, skipped: 'Texts are not available' };
    let employeeIds = await this.onCallEmployeeIds(locationId);
    let fallbackWho: string | null = null;
    if (!employeeIds.length) {
      const fallback = await this.fallbackEmployeeIds(locationId);
      if (!fallback.who)
        return { sent: 0, skipped: 'Nobody is on call for this branch now' };
      if (!fallback.employeeIds.length)
        return {
          sent: 0,
          skipped: `Nobody is on call, and ${fallback.who} could not be texted (no office account linked to a staff record)`,
        };
      employeeIds = fallback.employeeIds;
      fallbackWho = fallback.who;
      body = `Nobody is on call. ${body}`.slice(0, 480);
    }
    const people = await this.prisma.employeePersonalDetail.findMany({
      where: { employeeId: { in: employeeIds } },
      select: { mobileTelephone: true },
    });
    const numbers = [
      ...new Set(
        people
          .map((p) => p.mobileTelephone?.trim())
          .filter((n): n is string => Boolean(n)),
      ),
    ];
    if (!numbers.length)
      return {
        sent: 0,
        skipped: fallbackWho
          ? `Nobody is on call, and ${fallbackWho} has no mobile number on their staff record`
          : 'The on-call person has no mobile number',
      };
    let sent = 0;
    let lastReason: string | null = null;
    for (const to of numbers) {
      const result = await this.text.send({ to, body, kind: 'on-call-alerts' });
      if (result.sent) sent += 1;
      else lastReason = result.reason;
    }
    return { sent, skipped: sent ? null : lastReason };
  }
}
