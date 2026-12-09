import { Injectable, Logger, Optional } from '@nestjs/common';
import { AllocationStatus, EcmExceptionLifecycle, ScheduledJobStatus } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { NotificationsService } from './notifications.service';
import {
  SAFEGUARDING_MISSED_VISIT_KIND,
  VISIT_LATE_START_KIND,
  VISIT_UNALLOCATED_KIND,
  ecmKindLabel,
} from './notification-kinds';
import {
  type NotificationDisplay,
  formatNotificationTime,
  loadNotificationDisplay,
} from '../common/utils/notification-display.util';
import { type VisitAlertVisit, clientDisplayName } from './visit-alert-text.util';
import { COMPANY_WIDE_SYSTEM_ROLES, SYSTEM_ROLE, type SystemRoleKey } from '../common/auth/system-roles';
import { MailService } from '../mail/mail.service';
import { MAX_TEXT_MESSAGE_LENGTH, TextMessageService } from '../text-messages/text-message.service';

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** Plain, readable alert email: the same title and words as the bell, and one button to open it. */
export function visitAlertEmailHtml(title: string, message: string, link: string | null): string {
  return `<div style="font-family:Arial,sans-serif;font-size:14px;color:#1f2937;max-width:560px">
<p style="font-size:16px;font-weight:bold;margin:0 0 8px">${escapeHtml(title)}</p>
<p style="margin:0 0 16px">${escapeHtml(message)}</p>
${link ? `<p style="margin:0 0 16px"><a href="${escapeHtml(link)}" style="background:#0f766e;color:#fff;padding:8px 14px;border-radius:6px;text-decoration:none">Open in CareFlow</a></p>` : ''}
<p style="font-size:12px;color:#6b7280;margin:0">You can change which alerts you get by email in CareFlow: Notifications › Preferences.</p>
</div>`;
}

/** Built-in office roles alerted about visits (by system key, never by display name). */
export const OFFICE_ALERT_ROLE_KEYS: SystemRoleKey[] = [
  SYSTEM_ROLE.SUPER_ADMIN,
  SYSTEM_ROLE.ADMIN,
  SYSTEM_ROLE.BRANCH_ADMIN,
  SYSTEM_ROLE.MANAGER,
  SYSTEM_ROLE.CARE_COORDINATOR,
  SYSTEM_ROLE.STAFF_ALLOCATION,
  SYSTEM_ROLE.MASTER_STAFF_ALLOCATION,
];

/** Subject type every visit alert shares, so the bell can group and the reconciler can resolve them. */
export const VISIT_SUBJECT = 'ScheduledJob';

/** An ECM alert stays current only while its exception is still being worked. */
const ALERT_WORTHY_LIFECYCLES: ReadonlySet<EcmExceptionLifecycle> = new Set([
  EcmExceptionLifecycle.DETECTED,
  EcmExceptionLifecycle.ALERT_GENERATED,
  EcmExceptionLifecycle.ASSIGNED,
  EcmExceptionLifecycle.ACKNOWLEDGED,
  EcmExceptionLifecycle.INVESTIGATING,
  EcmExceptionLifecycle.ACTION_TAKEN,
]);

const ACTIVE_ALLOCATION: AllocationStatus[] = [
  AllocationStatus.PENDING_CONFIRMATION,
  AllocationStatus.ALLOCATED,
  AllocationStatus.CONFIRMED,
];

const ENDED_STATUSES: ReadonlySet<ScheduledJobStatus> = new Set([
  ScheduledJobStatus.CANCELLED,
  ScheduledJobStatus.CALLED_OFF,
]);

const DONE_STATUSES: ReadonlySet<ScheduledJobStatus> = new Set([
  ScheduledJobStatus.COMPLETED,
  ScheduledJobStatus.PARTIALLY_COMPLETED,
]);

/** Kinds that say "nobody has turned up yet": all of them stop being true at check-in. */
const NOT_STARTED_ECM_KINDS = new Set(['POTENTIAL_MISSED']);

/**
 * Office alerts about a visit follow the visit.
 *
 * Every alert about a visit carries the visit as its subject. After anything that can change the
 * visit's state (evaluation, check-in, outcome, exception handled, reset, cancellation) the
 * reconciler re-checks each open alert against the visit and resolves the ones that are no longer
 * true, with the reason staff see in the bell: "Checked in at 13:42", "Escalated to Potential
 * missed visit", "Visit cancelled", "Handled in the exception queue". A sweep runs every five
 * minutes as a safety net for paths that change a visit without calling it.
 */
@Injectable()
export class VisitAlertsService {
  private readonly logger = new Logger(VisitAlertsService.name);

  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly notifications?: NotificationsService,
    @Optional() private readonly mail?: MailService,
    @Optional() private readonly texts?: TextMessageService,
  ) {}

  /**
   * Email and text copies of an office alert (NTF-024), sent only when the bell alert was newly raised,
   * so a re-run never emails twice. Email goes to the alert's recipients who have not opted out of it;
   * texts only to those who opted in and have a mobile number on their staff record. Both honour
   * Administration › Message delivery (kind "visit-alerts"). Never throws.
   */
  async sendChannels(params: {
    kind: string;
    title: string;
    message: string;
    href: string | null;
    recipientUserIds: string[];
    email: boolean;
    text: boolean;
  }): Promise<{ emailed: number; texted: number }> {
    const out = { emailed: 0, texted: 0 };
    if (!this.notifications || !params.recipientUserIds.length) return out;
    try {
      if (params.email && this.mail) {
        const ids = await this.notifications.channelRecipients(params.recipientUserIds, params.kind, 'EMAIL');
        const users = ids.length
          ? await this.prisma.user.findMany({
              where: { id: { in: ids }, deletedAt: null, isActive: true },
              select: { email: true },
            })
          : [];
        const base = (process.env.ADMIN_APP_URL ?? '').trim().replace(/\/+$/, '');
        const link = params.href && base ? `${base}${params.href}` : null;
        for (const u of users) {
          if (!u.email) continue;
          try {
            await this.mail.send({
              to: u.email,
              subject: params.title,
              text: `${params.message}${link ? `\n\nOpen it: ${link}` : ''}\n\nYou can change which alerts you get by email in CareFlow: Notifications › Preferences.`,
              html: visitAlertEmailHtml(params.title, params.message, link),
              kind: 'visit-alerts',
            });
            out.emailed++;
          } catch (err) {
            this.logger.warn(`Visit alert email not sent (${(err as Error).name}): ${(err as Error).message}`);
          }
        }
      }
      if (params.text && this.texts) {
        const ids = await this.notifications.channelRecipients(params.recipientUserIds, params.kind, 'TEXT');
        const users = ids.length
          ? await this.prisma.user.findMany({ where: { id: { in: ids }, deletedAt: null, isActive: true }, select: { email: true } })
          : [];
        const emails = users.map((u) => u.email).filter(Boolean);
        const people = emails.length
          ? await this.prisma.employeePersonalDetail.findMany({
              where: { email: { in: emails, mode: 'insensitive' }, deletedAt: null },
              select: { mobileTelephone: true },
            })
          : [];
        const body = `${params.title}. ${params.message}`.slice(0, MAX_TEXT_MESSAGE_LENGTH);
        for (const p of people) {
          if (!p.mobileTelephone) continue;
          const r = await this.texts.send({ to: p.mobileTelephone, body, kind: 'visit-alerts' });
          if (r.sent) out.texted++;
        }
      }
    } catch (err) {
      this.logger.warn(`Visit alert channels failed (${params.kind}): ${String(err)}`);
    }
    return out;
  }

  display(): Promise<NotificationDisplay> {
    return loadNotificationDisplay(this.prisma);
  }

  /** The visit as an alert describes it: client, planned window, carers, visit reference, branch. */
  async loadVisit(scheduledJobId: string): Promise<(VisitAlertVisit & { locationId: string | null }) | null> {
    const job = await this.prisma.scheduledJob.findUnique({
      where: { id: scheduledJobId },
      select: {
        id: true,
        scheduledStartDateTime: true,
        scheduledEndDateTime: true,
        serviceUser: { select: { firstName: true, lastName: true, preferredName: true, locationId: true } },
        visits: { where: { deletedAt: null }, select: { visitRef: true }, take: 1, orderBy: { createdAt: 'asc' } },
        allocations: {
          where: { deletedAt: null, isActive: true, status: { in: ACTIVE_ALLOCATION } },
          select: { employeeId: true, isLeadCarer: true },
        },
      },
    });
    if (!job) return null;
    const employeeIds = job.allocations
      .slice()
      .sort((a, b) => Number(b.isLeadCarer) - Number(a.isLeadCarer))
      .map((a) => a.employeeId);
    const carerNames = await this.employeeNames([...new Set(employeeIds)]);
    return {
      scheduledJobId: job.id,
      clientName: clientDisplayName(job.serviceUser),
      plannedStart: job.scheduledStartDateTime,
      plannedEnd: job.scheduledEndDateTime,
      carerNames,
      visitRef: job.visits[0]?.visitRef ?? null,
      locationId: job.serviceUser?.locationId ?? null,
    };
  }

  /**
   * Office users alerted about a visit: active users holding one of the office roles, limited to the
   * visit's branch. Company-wide roles (Super Admin, Admin, Master Staff Allocation) and users with
   * no branch rows see every branch. The person who caused the event is left out.
   */
  async officeRecipients(opts: {
    locationId: string | null;
    excludeUserIds?: (string | null | undefined)[];
    /** A narrower audience than the office roles (e.g. who may confirm allocations). */
    roleKeys?: SystemRoleKey[];
    /** A6 (setting ALERT_ORG_WIDE_ROLES): leave out company-wide roles for alerts that are not urgent. */
    excludeCompanyWide?: boolean;
  }): Promise<string[]> {
    const users = await this.prisma.user.findMany({
      where: {
        deletedAt: null,
        isActive: true,
        userRoles: { some: { role: { systemKey: { in: opts.roleKeys ?? OFFICE_ALERT_ROLE_KEYS }, deletedAt: null } } },
      },
      select: {
        id: true,
        userRoles: { select: { role: { select: { systemKey: true } } } },
      },
    });
    if (!users.length) return [];
    const locRows = await this.prisma.userLocation.findMany({
      where: { userId: { in: users.map((u) => u.id) } },
      select: { userId: true, locationId: true },
    });
    const branchesOf = new Map<string, string[]>();
    for (const r of locRows) branchesOf.set(r.userId, [...(branchesOf.get(r.userId) ?? []), r.locationId]);
    const exclude = new Set((opts.excludeUserIds ?? []).filter((x): x is string => Boolean(x)));
    return users
      .filter((u) => {
        if (exclude.has(u.id)) return false;
        const companyWide = u.userRoles.some((ur) => COMPANY_WIDE_SYSTEM_ROLES.includes(ur.role.systemKey as SystemRoleKey));
        if (companyWide) return !opts.excludeCompanyWide;
        const branches = branchesOf.get(u.id);
        if (!branches?.length || !opts.locationId) return true;
        return branches.includes(opts.locationId);
      })
      .map((u) => u.id);
  }

  /** "First Last" for each employee, in the order given. */
  async employeeNames(employeeIds: string[]): Promise<string[]> {
    if (!employeeIds.length) return [];
    const rows = await this.prisma.employeePersonalDetail.findMany({
      where: { employeeId: { in: employeeIds } },
      select: { employeeId: true, firstName: true, lastName: true },
    });
    const byId = new Map(rows.map((r) => [r.employeeId, `${r.firstName ?? ''} ${r.lastName ?? ''}`.trim()]));
    return employeeIds.map((id) => byId.get(id)).filter((n): n is string => Boolean(n));
  }

  /**
   * Resolve every open alert on this visit that is no longer true. Safe to call any time, as often
   * as needed: it only ever resolves, never sends. Returns how many alerts were resolved.
   */
  async reconcile(scheduledJobId: string): Promise<number> {
    if (!this.notifications) return 0;
    const open = await this.prisma.notification.findMany({
      where: { subjectType: VISIT_SUBJECT, subjectId: scheduledJobId, resolvedAt: null, kind: { not: null } },
      select: { id: true, kind: true, recordType: true, recordId: true, metadata: true, createdAt: true },
    });
    if (!open.length) return 0;

    const job = await this.prisma.scheduledJob.findUnique({
      where: { id: scheduledJobId },
      select: {
        status: true,
        deletedAt: true,
        isActive: true,
        metadata: true,
        visits: { where: { deletedAt: null }, select: { actualStartDateTime: true } },
        allocations: { where: { deletedAt: null }, select: { actualStartDateTime: true } },
        ecmEvaluation: { select: { actualCheckInAt: true } },
      },
    });
    const exceptionIds = open.filter((n) => n.recordType === 'EcmException' && n.recordId).map((n) => n.recordId!);
    const exceptions = exceptionIds.length
      ? await this.prisma.ecmException.findMany({
          where: { id: { in: exceptionIds } },
          select: { id: true, kind: true, lifecycle: true, reasonCode: true, supersededByResetId: true, createdAt: true },
        })
      : [];
    const exceptionById = new Map(exceptions.map((e) => [e.id, e]));
    const openEscalation = await this.prisma.ecmException.findFirst({
      where: {
        scheduledJobId,
        kind: { in: ['POTENTIAL_MISSED', 'CONFIRMED_MISSED'] },
        lifecycle: { in: [...ALERT_WORTHY_LIFECYCLES] },
        supersededByResetId: null,
      },
      orderBy: { createdAt: 'desc' },
      select: { kind: true },
    });

    const display = await this.display();
    const checkIns = [
      ...(job?.visits.map((v) => v.actualStartDateTime) ?? []),
      ...(job?.allocations.map((a) => a.actualStartDateTime) ?? []),
      job?.ecmEvaluation?.actualCheckInAt ?? null,
    ].filter((d): d is Date => Boolean(d));
    const firstCheckIn = checkIns.length ? new Date(Math.min(...checkIns.map((d) => d.getTime()))) : null;
    const status = job?.status ?? null;
    const meta = job?.metadata && typeof job.metadata === 'object' && !Array.isArray(job.metadata)
      ? (job.metadata as Record<string, unknown>)
      : {};
    const decision = typeof meta.safeguardingDecision === 'string' ? meta.safeguardingDecision : null;

    /** Why the visit itself no longer needs a "not started" alert, if it doesn't. */
    const visitMovedOn = (): string | null => {
      if (!job || job.deletedAt || !job.isActive) return 'Visit removed from the rota';
      if (status && ENDED_STATUSES.has(status)) {
        return status === ScheduledJobStatus.CALLED_OFF ? 'Visit called off' : 'Visit cancelled';
      }
      if (firstCheckIn) return `Checked in at ${formatNotificationTime(firstCheckIn, display)}`;
      if (status && DONE_STATUSES.has(status)) return 'Visit completed';
      return null;
    };

    let resolved = 0;
    for (const n of open) {
      let reason: string | null = null;
      if (n.kind === VISIT_UNALLOCATED_KIND) {
        const allocated = await this.prisma.jobAllocation.findFirst({
          where: { scheduledJobId, deletedAt: null, isActive: true, status: { in: ACTIVE_ALLOCATION } },
          select: { employeeId: true },
        });
        if (allocated) {
          const [name] = await this.employeeNames([allocated.employeeId]);
          reason = `Carer allocated${name ? `: ${name}` : ''}`;
        } else if (!job || job.deletedAt || !job.isActive || (status && ENDED_STATUSES.has(status))) {
          reason = visitMovedOn();
        }
      } else if (n.kind === VISIT_LATE_START_KIND) {
        reason = visitMovedOn();
        if (!reason && openEscalation) reason = `Escalated to ${ecmKindLabel(openEscalation.kind)}`;
      } else if (n.kind === SAFEGUARDING_MISSED_VISIT_KIND) {
        const source = (n.metadata as Record<string, unknown> | null)?.source;
        if (decision) {
          reason = `Safeguarding decision recorded: ${decision === 'RAISED' ? 'concern raised' : 'not required'}`;
        } else if (!job || job.deletedAt || (status && ENDED_STATUSES.has(status))) {
          reason = visitMovedOn();
        } else if (source === 'NOT_CHECKED_IN' && (firstCheckIn || (status && DONE_STATUSES.has(status)))) {
          reason = visitMovedOn();
        }
      } else if (n.kind?.startsWith('ecm.') && n.recordType === 'EcmException') {
        const ex = n.recordId ? exceptionById.get(n.recordId) : undefined;
        if (!ex) {
          reason = 'The exception no longer exists';
        } else if (ex.supersededByResetId) {
          reason = 'Visit reset to planned';
        } else if (!ALERT_WORTHY_LIFECYCLES.has(ex.lifecycle)) {
          if (ex.reasonCode === 'CLEARED_BY_REEVALUATION') {
            reason = (NOT_STARTED_ECM_KINDS.has(ex.kind) ? visitMovedOn() : null) ?? 'No longer applies after the visit was re-checked';
          } else {
            reason = 'Handled in the exception queue';
          }
        }
      }
      if (!reason) continue;
      resolved += await this.notifications.resolve({ ids: [n.id], reason });
    }
    if (resolved) this.logger.log(`Visit alerts reconciled job=${scheduledJobId} resolved=${resolved}`);
    return resolved;
  }

  /** Reconcile, never throwing: alert housekeeping must not fail the action that triggered it. */
  async reconcileSafe(scheduledJobId: string): Promise<number> {
    try {
      return await this.reconcile(scheduledJobId);
    } catch (err) {
      this.logger.warn(`Visit alert reconcile failed job=${scheduledJobId}: ${String(err)}`);
      return 0;
    }
  }

  /** Safety net (every five minutes): reconcile visits that still have open alerts. */
  async sweepOpen(limit = 200): Promise<{ visits: number; resolved: number }> {
    const rows = await this.prisma.notification.findMany({
      where: { subjectType: VISIT_SUBJECT, resolvedAt: null, kind: { not: null }, subjectId: { not: null } },
      distinct: ['subjectId'],
      select: { subjectId: true },
      orderBy: { createdAt: 'asc' },
      take: limit,
    });
    let resolved = 0;
    for (const r of rows) resolved += await this.reconcileSafe(r.subjectId!);
    return { visits: rows.length, resolved };
  }
}
