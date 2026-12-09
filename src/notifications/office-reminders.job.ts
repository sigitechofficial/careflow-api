import { Injectable, Logger, Optional } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import {
  AllocationStatus,
  CqcNotificationStatus,
  NotificationModule,
  NotificationSeverity,
  NotificationType,
  ScheduledJobStatus,
} from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { NotificationsService } from './notifications.service';
import { VisitAlertsService, VISIT_SUBJECT } from './visit-alerts.service';
import { visitAlertTitle, visitWhen } from './visit-alert-text.util';
import { CQC_DEADLINE_KIND, VISIT_UNALLOCATED_KIND, kindConfigNumber } from './notification-kinds';
import { resolveManagerUserIds } from './resolve-manager-recipients';
import { formatNotificationDateTime } from '../common/utils/notification-display.util';
import { ServiceUserCalendarNotificationHook } from '../service-user-calendar/service-user-calendar-notification.hook';
import { typeSpec } from '../cqc-notifications/cqc-notification-types.util';
import { JobHandler } from '../jobs/job-handler.registry';
import { JobRunner, runCronTick } from '../jobs/job-runner.service';
import { jobSuccess, type JobOutcome } from '../jobs/job-run.types';

const ACTIVE_ALLOCATION: AllocationStatus[] = [
  AllocationStatus.PENDING_CONFIRMATION,
  AllocationStatus.ALLOCATED,
  AllocationStatus.CONFIRMED,
];
const NOT_ON_ROTA: ScheduledJobStatus[] = [
  ScheduledJobStatus.CANCELLED,
  ScheduledJobStatus.CALLED_OFF,
  ScheduledJobStatus.COMPLETED,
  ScheduledJobStatus.DRAFT,
];
const OPEN_CQC: CqcNotificationStatus[] = [CqcNotificationStatus.DRAFT, CqcNotificationStatus.READY];
const CQC_SUBJECT = 'CqcNotification';

/**
 * Office reminders, every five minutes (NTF-031, NTF-037, NTF-038):
 * - client calendar reminders at their reminder time;
 * - "Visit has no carer" a set time before an unallocated visit (Settings › Alerts, default 24 hours),
 *   so the problem is seen before it turns into a "potential missed visit";
 * - CQC statutory notifications coming due (default 6 hours before) and overdue, until submitted.
 */
@Injectable()
export class OfficeRemindersJob {
  private readonly logger = new Logger(OfficeRemindersJob.name);

  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly notifications?: NotificationsService,
    @Optional() private readonly visitAlerts?: VisitAlertsService,
    @Optional() private readonly calendar?: ServiceUserCalendarNotificationHook,
    @Optional() private readonly jobRunner?: JobRunner,
  ) {}

  @Cron('*/5 * * * *', { timeZone: 'UTC' })
  async handle(): Promise<void> {
    await runCronTick(this.jobRunner, 'office-reminders', () => this.run());
  }

  @JobHandler('office-reminders')
  async run(now = new Date()): Promise<JobOutcome> {
    const calendar = (await this.calendar?.runReminders(now).catch(() => null)) ?? null;
    const unallocated = await this.unallocatedVisits(now).catch((e) => {
      this.logger.warn(`Unallocated visit alerts failed: ${String(e)}`);
      return null;
    });
    const cqc = await this.cqcDeadlines(now).catch((e) => {
      this.logger.warn(`CQC deadline alerts failed: ${String(e)}`);
      return null;
    });
    return jobSuccess({ calendar, unallocated, cqc });
  }

  /** Visits starting soon with nobody allocated: one alert per visit and start time, to its branch's office. */
  async unallocatedVisits(now = new Date()): Promise<{ alerted: number }> {
    if (!this.notifications || !this.visitAlerts) return { alerted: 0 };
    if (!(await this.notifications.isKindEnabled(VISIT_UNALLOCATED_KIND))) return { alerted: 0 };
    const hours = await kindConfigNumber(this.prisma, VISIT_UNALLOCATED_KIND, 'hoursBefore', 24);
    const jobs = await this.prisma.scheduledJob.findMany({
      where: {
        deletedAt: null,
        isActive: true,
        status: { notIn: NOT_ON_ROTA },
        scheduledStartDateTime: { gt: now, lte: new Date(now.getTime() + hours * 3_600_000) },
        allocations: { none: { deletedAt: null, isActive: true, status: { in: ACTIVE_ALLOCATION } } },
      },
      select: { id: true, scheduledStartDateTime: true },
      orderBy: { scheduledStartDateTime: 'asc' },
      take: 200,
    });
    const display = await this.visitAlerts.display();
    // Same email/text switches as the other visit alerts (Dom Care settings), per person (NTF-024).
    const org = await this.prisma.organisationGeneralSettings.findFirst({
      select: { domLateVisitAlertEmail: true, domLateVisitAlertText: true },
    });
    let alerted = 0;
    for (const job of jobs) {
      const visit = await this.visitAlerts.loadVisit(job.id);
      if (!visit) continue;
      const recipients = await this.visitAlerts.officeRecipients({ locationId: visit.locationId });
      if (!recipients.length) continue;
      const sent = await this.notifications.notifyUsers({
        recipientUserIds: recipients,
        type: NotificationType.SCHEDULE_UNALLOCATED_VISIT,
        title: visitAlertTitle('Visit has no carer', visit),
        message: `Planned ${visitWhen(visit, display)}. Allocate a carer in the rota.${visit.visitRef ? ` Visit ${visit.visitRef}.` : ''}`,
        module: NotificationModule.SCHEDULING,
        severity: NotificationSeverity.WARNING,
        recordType: 'ScheduledJob',
        recordId: job.id,
        kind: VISIT_UNALLOCATED_KIND,
        subject: { type: VISIT_SUBJECT, id: job.id },
        dedupeKey: `visit-unallocated:${job.id}:${job.scheduledStartDateTime.toISOString()}`,
        metadata: { kind: 'UNALLOCATED', scheduledJobId: job.id, href: `/scheduling/visits/${job.id}` },
      });
      if (sent.id && !sent.deduped) {
        alerted += 1;
        if (org?.domLateVisitAlertEmail || org?.domLateVisitAlertText) {
          await this.visitAlerts.sendChannels({
            kind: VISIT_UNALLOCATED_KIND,
            title: visitAlertTitle('Visit has no carer', visit),
            message: `Planned ${visitWhen(visit, display)}. Allocate a carer in the rota.`,
            href: `/scheduling/visits/${job.id}`,
            recipientUserIds: recipients,
            email: Boolean(org.domLateVisitAlertEmail),
            text: Boolean(org.domLateVisitAlertText),
          });
        }
      }
    }
    return { alerted };
  }

  /** CQC statutory notifications: "due" before the 24-hour target, "overdue" after it, resolved once sent. */
  async cqcDeadlines(now = new Date()): Promise<{ due: number; overdue: number; resolved: number }> {
    const out = { due: 0, overdue: 0, resolved: 0 };
    if (!this.notifications) return out;
    // Resolve what is no longer open.
    const open = await this.prisma.notification.findMany({
      where: { kind: CQC_DEADLINE_KIND, resolvedAt: null, subjectType: CQC_SUBJECT },
      select: { id: true, subjectId: true },
      take: 500,
    });
    for (const n of open) {
      if (!n.subjectId) continue;
      const row = await this.prisma.cqcNotification.findUnique({ where: { id: n.subjectId }, select: { status: true } });
      if (!row || !OPEN_CQC.includes(row.status)) {
        out.resolved += await this.notifications.resolve({
          ids: [n.id],
          reason: !row ? 'Removed' : `Now ${row.status.toLowerCase().replace('_', ' ')}`,
        });
      }
    }
    if (!(await this.notifications.isKindEnabled(CQC_DEADLINE_KIND))) return out;
    const hours = await kindConfigNumber(this.prisma, CQC_DEADLINE_KIND, 'hoursBefore', 6);
    const rows = await this.prisma.cqcNotification.findMany({
      where: { status: { in: OPEN_CQC }, dueAt: { lte: new Date(now.getTime() + hours * 3_600_000) } },
      select: { id: true, type: true, dueAt: true, locationId: true },
      take: 200,
    });
    const display = await (this.visitAlerts?.display() ?? Promise.resolve(null));
    for (const r of rows) {
      const overdue = r.dueAt.getTime() <= now.getTime();
      const label = typeSpec(r.type)?.label ?? 'Statutory notification';
      const recipients = await resolveManagerUserIds(this.prisma as never, { locationId: r.locationId });
      if (!recipients.length) continue;
      const due = display ? formatNotificationDateTime(r.dueAt, display) : r.dueAt.toISOString();
      const sent = await this.notifications.notifyUsers({
        recipientUserIds: recipients,
        type: NotificationType.SYSTEM_MESSAGE,
        title: `${overdue ? 'CQC notification overdue' : 'CQC notification due'}: ${label}`,
        message: overdue
          ? `It was due ${due}. Submit it to CQC now and record it in CQC notifications.`
          : `Due ${due}. Submit it to CQC and record it in CQC notifications.`,
        module: NotificationModule.SYSTEM,
        severity: overdue ? NotificationSeverity.CRITICAL : NotificationSeverity.WARNING,
        recordType: CQC_SUBJECT,
        recordId: r.id,
        kind: CQC_DEADLINE_KIND,
        subject: { type: CQC_SUBJECT, id: r.id },
        dedupeKey: `cqc-deadline:${r.id}:${overdue ? 'overdue' : 'due'}`,
        metadata: { href: '/governance/cqc-notifications', cqcNotificationId: r.id, stage: overdue ? 'OVERDUE' : 'DUE' },
      });
      if (sent.id && !sent.deduped) {
        if (overdue) {
          out.overdue += 1;
          const earlier = await this.prisma.notification.findMany({
            where: { kind: CQC_DEADLINE_KIND, subjectType: CQC_SUBJECT, subjectId: r.id, resolvedAt: null, id: { not: sent.id } },
            select: { id: true },
          });
          if (earlier.length) await this.notifications.resolve({ ids: earlier.map((e) => e.id), reason: 'Now overdue' });
        } else {
          out.due += 1;
        }
      }
    }
    return out;
  }
}
