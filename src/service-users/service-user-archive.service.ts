import { ConflictException, Injectable, Logger, NotFoundException, Optional } from '@nestjs/common';
import {
  NotificationModule,
  NotificationSeverity,
  NotificationType,
  ScheduledJobStatus,
  VisitPlanStatus,
  type Prisma,
} from '@prisma/client';
import { careflowSiteUrl } from '../account-emails/account-email-branding';
import { AuditLogsService } from '../audit-logs/audit-logs.service';
import { AuditAction } from '../audit-logs/enums/audit-action.enum';
import { AuditModule } from '../audit-logs/enums/audit-module.enum';
import { SYSTEM_ROLE } from '../common/auth/system-roles';
import type { RequestUser } from '../common/decorators/current-user.decorator';
import type { RequestAuditMeta } from '../common/utils/request-audit-meta.util';
import { MailService } from '../mail/mail.service';
import { SERVICE_USERS_ARCHIVED_KIND, SERVICE_USER_RECORD_REVIEW_KIND } from '../notifications/notification-kinds';
import { NotificationsService } from '../notifications/notifications.service';
import { resolveManagerUserIds } from '../notifications/resolve-manager-recipients';
import { clientDisplayName } from '../notifications/visit-alert-text.util';
import { PrismaService } from '../prisma/prisma.service';
import { NOT_ACTIVE_SERVICE_USER_STATUS_CODES } from './service-user-active-flag.util';
import { dueForArchive, dueForReview, namesInShort } from './service-user-archive.util';

const NOT_HAPPENING: ScheduledJobStatus[] = [
  ScheduledJobStatus.CANCELLED,
  ScheduledJobStatus.CALLED_OFF,
  ScheduledJobStatus.COMPLETED,
];
const PLAN_RUNNING: VisitPlanStatus[] = [VisitPlanStatus.ACTIVE, VisitPlanStatus.SUSPENDED];

const LEFT_CARE: Prisma.ServiceUserWhereInput = {
  deletedAt: null,
  archivedAt: null,
  status: { code: { in: [...NOT_ACTIVE_SERVICE_USER_STATUS_CODES] } },
};

const CANDIDATE_SELECT = {
  id: true,
  firstName: true,
  lastName: true,
  preferredName: true,
  locationId: true,
  serviceEndDate: true,
  dateOfDeath: true,
  leftCareAt: true,
  recordKeptAt: true,
  recordReviewDueAt: true,
} satisfies Prisma.ServiceUserSelect;

type Candidate = Prisma.ServiceUserGetPayload<{ select: typeof CANDIDATE_SELECT }>;
type Notice = 'archived' | 'review';

export type ServiceUserArchiveResult = { archived: number; heldBack: number; reviewDue: number };

/**
 * SET-2: General settings › General › "Archive people who have left care" and Privacy › "Remind us to review the
 * records of people who have left care". Run every night. Archiving marks the record so that it leaves the lists:
 * nothing is deleted or changed, it can still be opened, and it can be restored. Both start switched off.
 */
@Injectable()
export class ServiceUserArchiveService {
  private readonly logger = new Logger(ServiceUserArchiveService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditLogsService,
    @Optional() private readonly notifications?: NotificationsService,
    @Optional() private readonly mail?: MailService,
  ) {}

  async run(now = new Date()): Promise<ServiceUserArchiveResult> {
    const out: ServiceUserArchiveResult = { archived: 0, heldBack: 0, reviewDue: 0 };
    const settings = await this.prisma.organisationGeneralSettings.findFirst({
      select: {
        archiveServiceUsersEnabled: true,
        archiveServiceUserAfterMonths: true,
        privacyNonActiveReviewEnabled: true,
        privacyNonActiveServiceUserDays: true,
        privacyNotifyInternalMessage: true,
        privacyNotifyEmail: true,
      },
    });
    if (!settings?.privacyNonActiveReviewEnabled) {
      // Switched off: no record keeps a reminder.
      await this.prisma.serviceUser.updateMany({
        where: { recordReviewDueAt: { not: null } },
        data: { recordReviewDueAt: null },
      });
    }
    if (!settings || (!settings.archiveServiceUsersEnabled && !settings.privacyNonActiveReviewEnabled)) return out;

    let people = await this.leftCare();
    if (settings.archiveServiceUsersEnabled) {
      const months = settings.archiveServiceUserAfterMonths;
      const due = people.filter((p) => dueForArchive(p, months, now));
      const stillBooked = await this.stillOnRota(due.map((p) => p.id), now);
      const archived: Candidate[] = [];
      for (const p of due) {
        if (!stillBooked.has(p.id) && (await this.archive(p.id, months, now))) archived.push(p);
      }
      out.archived = archived.length;
      out.heldBack = stillBooked.size;
      await this.tell(archived, settings, 'archived', now);
      const gone = new Set(archived.map((p) => p.id));
      people = people.filter((p) => !gone.has(p.id));
    }
    if (settings.privacyNonActiveReviewEnabled) {
      const days = settings.privacyNonActiveServiceUserDays;
      const due = people.filter((p) => !p.recordReviewDueAt && dueForReview(p, days, now));
      if (due.length) {
        await this.prisma.serviceUser.updateMany({
          where: { ...LEFT_CARE, id: { in: due.map((p) => p.id) } },
          data: { recordReviewDueAt: now },
        });
      }
      out.reviewDue = due.length;
      await this.tell(due, settings, 'review', now);
    }
    return out;
  }

  /** The office keeps the record: an archived one is restored, a reminder is cleared, and the count starts again. */
  async keepRecord(actor: RequestUser, id: string, meta?: RequestAuditMeta) {
    return this.prisma.$transaction(async (tx) => {
      const before = await tx.serviceUser.findFirst({
        where: { id, deletedAt: null },
        select: { archivedAt: true, recordReviewDueAt: true, recordKeptAt: true },
      });
      if (!before) throw new NotFoundException('Service user not found');
      if (!before.archivedAt && !before.recordReviewDueAt) {
        throw new ConflictException('This record is not archived or waiting to be reviewed. Refresh the page.');
      }
      const now = new Date();
      await tx.serviceUser.update({
        where: { id },
        data: { archivedAt: null, recordReviewDueAt: null, recordKeptAt: now, updatedById: actor.id },
      });
      await this.audit.logAudit({
        tx,
        userId: actor.id,
        module: AuditModule.SERVICE_USER,
        action: before.archivedAt ? AuditAction.SERVICE_USER_ARCHIVE_RESTORED : AuditAction.SERVICE_USER_RECORD_KEPT,
        recordType: 'ServiceUser',
        recordId: id,
        description: before.archivedAt ? 'Record restored from the archive' : 'Record reviewed and kept',
        oldValues: before,
        newValues: { archivedAt: null, recordReviewDueAt: null, recordKeptAt: now },
        ipAddress: meta?.ipAddress ?? undefined,
        userAgent: meta?.userAgent ?? undefined,
      });
      return { message: before.archivedAt ? 'Record restored' : 'Record kept', data: { id } };
    });
  }

  /** Everyone who has left care and isn't archived, with the best date we have for when. */
  private async leftCare(): Promise<Candidate[]> {
    const rows = await this.prisma.serviceUser.findMany({
      where: LEFT_CARE,
      select: CANDIDATE_SELECT,
      orderBy: { lastName: 'asc' },
    });
    // They left before the date was kept on the record: the audit trail has it.
    const noDate = rows.filter((r) => !r.leftCareAt).map((r) => r.id);
    if (!noDate.length) return rows;
    const changes = await this.prisma.auditLog.groupBy({
      by: ['recordId'],
      where: {
        recordType: 'ServiceUser',
        recordId: { in: noDate },
        action: AuditAction.SERVICE_USER_STATUS_CHANGED,
      },
      _max: { createdAt: true },
    });
    const changedAt = new Map(changes.map((c) => [c.recordId, c._max.createdAt]));
    return rows.map((r) => (r.leftCareAt ? r : { ...r, leftCareAt: changedAt.get(r.id) ?? null }));
  }

  /** Visits still to come, or a visit plan still running: someone must sort the rota out first. */
  private async stillOnRota(ids: string[], now: Date): Promise<Set<string>> {
    if (!ids.length) return new Set();
    const [jobs, plans] = await Promise.all([
      this.prisma.scheduledJob.findMany({
        where: {
          serviceUserId: { in: ids },
          deletedAt: null,
          scheduledStartDateTime: { gt: now },
          status: { notIn: NOT_HAPPENING },
        },
        select: { serviceUserId: true },
        distinct: ['serviceUserId'],
      }),
      this.prisma.serviceUserVisitPlan.findMany({
        where: { serviceUserId: { in: ids }, status: { in: PLAN_RUNNING } },
        select: { serviceUserId: true },
        distinct: ['serviceUserId'],
      }),
    ]);
    return new Set([...jobs, ...plans].map((r) => r.serviceUserId).filter((id): id is string => Boolean(id)));
  }

  private async archive(id: string, months: number, now: Date): Promise<boolean> {
    return this.prisma.$transaction(async (tx) => {
      // Asked again here: they may have come back into care since the list was read.
      const { count } = await tx.serviceUser.updateMany({
        where: { ...LEFT_CARE, id },
        data: { archivedAt: now, recordReviewDueAt: null },
      });
      if (!count) return false;
      await this.audit.logAudit({
        tx,
        userId: null,
        module: AuditModule.SERVICE_USER,
        action: AuditAction.SERVICE_USER_ARCHIVED,
        recordType: 'ServiceUser',
        recordId: id,
        description: `Archived automatically: left care at least ${months} month${months === 1 ? '' : 's'} ago`,
        newValues: { archivedAt: now },
        metadata: { actor: 'system', setting: 'archiveServiceUsersEnabled', months },
      });
      return true;
    });
  }

  /**
   * One message per branch and night to the Privacy Officers of the branch, or its Registered Managers and Admins
   * when there is none. An email never names anyone. A message that fails never undoes the night's work.
   */
  private async tell(
    people: Candidate[],
    settings: { privacyNotifyInternalMessage: boolean; privacyNotifyEmail: boolean },
    what: Notice,
    now: Date,
  ): Promise<void> {
    if (!people.length || (!settings.privacyNotifyInternalMessage && !settings.privacyNotifyEmail)) return;
    const byBranch = new Map<string | null, Candidate[]>();
    for (const p of people) byBranch.set(p.locationId, [...(byBranch.get(p.locationId) ?? []), p]);
    const emailCounts = new Map<string, number>();
    const kind = what === 'archived' ? SERVICE_USERS_ARCHIVED_KIND : SERVICE_USER_RECORD_REVIEW_KIND;
    const href = `/service-users/all?list=${what}`;
    for (const [locationId, group] of byBranch) {
      try {
        const recipients = await this.recipients(locationId);
        if (!recipients.length) continue;
        for (const id of recipients) emailCounts.set(id, (emailCounts.get(id) ?? 0) + group.length);
        if (!settings.privacyNotifyInternalMessage || !this.notifications) continue;
        if (!(await this.notifications.isKindEnabled(kind))) continue;
        const names = namesInShort(group.map((p) => clientDisplayName(p)));
        const message =
          what === 'archived'
            ? `${names}. They left care and were archived automatically. Nothing was deleted: the records can be opened and restored.`
            : `${names}. They have left care. Check each record and keep it only if it is still needed.`;
        await this.notifications.notifyUsers({
          recipientUserIds: recipients,
          type: NotificationType.SERVICE_USER_UPDATED,
          title: heading(what, group.length),
          message: message.slice(0, 1000),
          module: NotificationModule.SERVICE_USER,
          severity: NotificationSeverity.INFO,
          recordType: 'ServiceUser',
          recordId: group.length === 1 ? group[0].id : undefined,
          kind,
          dedupeKey: `${kind}:${locationId ?? 'none'}:${now.toISOString().slice(0, 10)}`,
          metadata: { href, eventType: kind, count: group.length },
        });
      } catch (e) {
        this.logger.warn(`Privacy notice failed: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    if (!settings.privacyNotifyEmail) return;
    await this.email(emailCounts, what, href).catch((e) =>
      this.logger.warn(`Privacy emails failed: ${e instanceof Error ? e.message : String(e)}`),
    );
  }

  private async recipients(locationId: string | null): Promise<string[]> {
    const officers = await resolveManagerUserIds(this.prisma, {
      locationId,
      roleKeys: [SYSTEM_ROLE.PRIVACY_OFFICER],
    });
    if (officers.length) return officers;
    return resolveManagerUserIds(this.prisma, {
      locationId,
      roleKeys: [SYSTEM_ROLE.REGISTERED_MANAGER, SYSTEM_ROLE.ADMIN],
    });
  }

  private async email(counts: Map<string, number>, what: Notice, href: string): Promise<void> {
    if (!this.mail || !counts.size) return;
    const users = await this.prisma.user.findMany({
      where: { id: { in: [...counts.keys()] }, deletedAt: null, isActive: true },
      select: { id: true, email: true },
    });
    const site = careflowSiteUrl();
    const where = site ? `See them here: ${site}${href}` : 'Sign in to CareFlow to see them.';
    for (const u of users) {
      const to = u.email?.trim();
      if (!to) continue;
      const n = counts.get(u.id) ?? 0;
      const said =
        what === 'archived'
          ? `${n === 1 ? '1 person who left care was' : `${n} people who left care were`} archived automatically last night.\n` +
            'Nothing was deleted: the records can be opened and restored.'
          : `${n === 1 ? '1 person has' : `${n} people have`} left care and their records are due a review.\n` +
            'Check each record and keep it only if it is still needed.';
      await this.mail
        .send({ kind: 'privacy-records', to, subject: heading(what, n), text: `${said}\n\n${where}\n` })
        .catch((e) => this.logger.warn(`Privacy email failed: ${e instanceof Error ? e.message : String(e)}`));
    }
  }
}

function heading(what: Notice, n: number): string {
  return `${n} service user record${n === 1 ? '' : 's'} ${what === 'archived' ? 'archived' : 'to review'}`;
}
