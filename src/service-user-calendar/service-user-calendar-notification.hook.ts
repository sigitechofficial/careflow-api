import { Injectable, Logger, Optional } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import {
  NotificationModule,
  NotificationSeverity,
  NotificationType,
  ServiceUserCalendarEventStatus,
} from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { JobHandler } from '../jobs/job-handler.registry';
import { JobRunner, runCronTick } from '../jobs/job-runner.service';
import { jobSuccess, type JobOutcome } from '../jobs/job-run.types';
import { NotificationsService } from '../notifications/notifications.service';
import { resolveManagerUserIds } from '../notifications/resolve-manager-recipients';
import { clientDisplayName } from '../notifications/visit-alert-text.util';
import {
  formatNotificationCalendarDay,
  formatNotificationDateTime,
  loadNotificationDisplay,
} from '../common/utils/notification-display.util';

type CalendarEvent = {
  id: string;
  serviceUserId: string;
  title: string;
  startDateTime: Date;
  allDay?: boolean;
  location?: string | null;
  status: ServiceUserCalendarEventStatus;
  reminderBeforeMinutes?: number | null;
  notifyKeyWorker: boolean;
  notifyNamedNurse: boolean;
  notifyManager: boolean;
  eventType?: { code: string; name: string } | null;
};

type CalendarServiceUser = {
  firstName: string | null;
  lastName: string | null;
  preferredName: string | null;
  keyWorkerId: string | null;
  namedNurseId: string | null;
  locationId: string | null;
};

export const CALENDAR_ADDED_KIND = 'calendar.added';
export const CALENDAR_REMINDER_KIND = 'calendar.reminder';
const SUBJECT = 'ServiceUserCalendarEvent';
const HREF = '/service-users/calendar';
/** How far ahead the reminder job looks (the longest reminder anyone sets). */
const MAX_REMINDER_MINUTES = 14 * 24 * 60;

/**
 * Calendar notices (NTF-031). They used to be sent on every create AND every edit (a description
 * change or a cancellation sent another "reminder"), never at the reminder time, and could not be
 * cleared. Now:
 * - "added": once when the event is created for the people it names; edits update that notice in
 *   place; cancelling or deleting resolves it. The person who added it is not told.
 * - "reminder": sent by a job at start − reminderBeforeMinutes, once per event and start time;
 *   resolved when the event is cancelled, done or its time has passed.
 */
@Injectable()
export class ServiceUserCalendarNotificationHook {
  private readonly logger = new Logger(ServiceUserCalendarNotificationHook.name);

  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly notifications?: NotificationsService,
    @Optional() private readonly jobRunner?: JobRunner,
  ) {}

  /** Key worker / named nurse (when ticked) and the client's branch managers (when ticked). */
  async recipientsFor(event: CalendarEvent, su: CalendarServiceUser, excludeUserId?: string | null): Promise<string[]> {
    const ids = new Set<string>();
    if (event.notifyKeyWorker && su.keyWorkerId) {
      const uid = await this.userIdForEmployee(su.keyWorkerId);
      if (uid) ids.add(uid);
    }
    if (event.notifyNamedNurse && su.namedNurseId) {
      const uid = await this.userIdForEmployee(su.namedNurseId);
      if (uid) ids.add(uid);
    }
    if (event.notifyManager) {
      for (const id of await resolveManagerUserIds(this.prisma as never, { locationId: su.locationId })) ids.add(id);
    }
    if (excludeUserId) ids.delete(excludeUserId);
    return [...ids];
  }

  private async userIdForEmployee(employeeId: string): Promise<string | null> {
    const pd = await this.prisma.employeePersonalDetail.findFirst({
      where: { employeeId, deletedAt: null, email: { not: null } },
      select: { email: true },
    });
    if (!pd?.email) return null;
    const user = await this.prisma.user.findFirst({
      where: { email: { equals: pd.email, mode: 'insensitive' }, deletedAt: null, isActive: true },
      select: { id: true },
    });
    return user?.id ?? null;
  }

  private async when(event: CalendarEvent): Promise<string> {
    const display = await loadNotificationDisplay(this.prisma);
    const at = event.allDay
      ? `${formatNotificationCalendarDay(event.startDateTime, display)} (all day)`
      : formatNotificationDateTime(event.startDateTime, display);
    return `${at}${event.location?.trim() ? `, ${event.location.trim()}` : ''}`;
  }

  /** "GP appointment" (the event type), else the event's own title. */
  private what(event: CalendarEvent): string {
    return event.eventType?.name?.trim() || event.title.trim() || 'Event';
  }

  /** Created or edited: one "added" notice per event, kept up to date; cancelled resolves it. */
  async onEventSaved(event: CalendarEvent, su: CalendarServiceUser, actorUserId?: string | null): Promise<void> {
    if (!this.notifications) return;
    try {
      if (event.status === ServiceUserCalendarEventStatus.CANCELLED) {
        await this.onEventGone(event.id, 'Cancelled', actorUserId);
        return;
      }
      if (!event.notifyKeyWorker && !event.notifyNamedNurse && !event.notifyManager) return;
      const recipients = await this.recipientsFor(event, su, actorUserId);
      if (!recipients.length) return;
      const title = `${this.what(event)} — ${clientDisplayName(su)}`;
      const extra = event.eventType?.name && event.title.trim() && event.title.trim() !== event.eventType.name ? ` ${event.title.trim()}.` : '';
      await this.notifications.notifyUsers({
        recipientUserIds: recipients,
        type: this.typeFor(event.eventType?.code),
        title,
        message: `Added to the calendar for ${await this.when(event)}.${extra}`,
        module: NotificationModule.SERVICE_CARE,
        severity: NotificationSeverity.INFO,
        recordType: SUBJECT,
        recordId: event.id,
        kind: CALENDAR_ADDED_KIND,
        subject: { type: SUBJECT, id: event.id },
        dedupeKey: `calendar-added:${event.id}`,
        refreshOpen: true,
        createdById: actorUserId ?? undefined,
        metadata: { href: HREF, serviceUserId: event.serviceUserId, calendarEventId: event.id },
      });
    } catch (err) {
      this.logger.warn(`Calendar notice failed for event ${event.id}: ${(err as Error).message}`);
    }
  }

  /** Deleted, cancelled, done or missed: its notices are answered for everyone. */
  async onEventGone(eventId: string, reason: string, actorUserId?: string | null): Promise<void> {
    if (!this.notifications) return;
    await this.notifications
      .resolve({ subjectType: SUBJECT, subjectId: eventId, reason, resolvedById: actorUserId ?? null })
      .catch((err) => this.logger.warn(`Calendar notice resolve failed for ${eventId}: ${String(err)}`));
  }

  @Cron('*/5 * * * *', { timeZone: 'UTC' })
  async handleReminders(): Promise<void> {
    await runCronTick(this.jobRunner, 'calendar-reminders', () => this.runReminderJob());
  }

  @JobHandler('calendar-reminders')
  async runReminderJob(): Promise<JobOutcome> {
    return jobSuccess(await this.runReminders());
  }

  /** Every 5 minutes: send due reminders, and resolve reminders whose event has passed. */
  async runReminders(now = new Date()): Promise<{ sent: number; resolved: number }> {
    const out = { sent: 0, resolved: 0 };
    if (!this.notifications) return out;
    try {
      const events = await this.prisma.serviceUserCalendarEvent.findMany({
        where: {
          deletedAt: null,
          isActive: true,
          status: ServiceUserCalendarEventStatus.SCHEDULED,
          reminderBeforeMinutes: { gt: 0 },
          startDateTime: { gt: now, lte: new Date(now.getTime() + MAX_REMINDER_MINUTES * 60_000) },
        },
        include: {
          eventType: { select: { code: true, name: true } },
          serviceUser: {
            select: { firstName: true, lastName: true, preferredName: true, keyWorkerId: true, namedNurseId: true, locationId: true },
          },
        },
        take: 500,
      });
      for (const e of events) {
        const remindAt = e.startDateTime.getTime() - (e.reminderBeforeMinutes ?? 0) * 60_000;
        if (remindAt > now.getTime()) continue;
        const recipients = await this.recipientsFor(e, e.serviceUser);
        if (!recipients.length) continue;
        const sent = await this.notifications.notifyUsers({
          recipientUserIds: recipients,
          type: this.typeFor(e.eventType?.code),
          title: `Reminder: ${this.what(e)} — ${clientDisplayName(e.serviceUser)}`,
          message: `${await this.when(e)}.`,
          module: NotificationModule.SERVICE_CARE,
          severity: NotificationSeverity.INFO,
          recordType: SUBJECT,
          recordId: e.id,
          kind: CALENDAR_REMINDER_KIND,
          subject: { type: SUBJECT, id: e.id },
          dedupeKey: `calendar-reminder:${e.id}:${e.startDateTime.toISOString()}`,
          metadata: { href: HREF, serviceUserId: e.serviceUserId, calendarEventId: e.id },
        });
        if (sent.id && !sent.deduped) out.sent += 1;
      }
      // Reminders for events that have started are history.
      const passed = await this.prisma.notification.findMany({
        where: { kind: CALENDAR_REMINDER_KIND, resolvedAt: null, subjectType: SUBJECT },
        select: { id: true, subjectId: true },
        take: 500,
      });
      for (const n of passed) {
        if (!n.subjectId) continue;
        const ev = await this.prisma.serviceUserCalendarEvent.findUnique({
          where: { id: n.subjectId },
          select: { startDateTime: true, status: true, deletedAt: true },
        });
        const reason = !ev || ev.deletedAt
          ? 'Removed from the calendar'
          : ev.status !== ServiceUserCalendarEventStatus.SCHEDULED
            ? `Now ${ev.status.toLowerCase()}`
            : ev.startDateTime.getTime() < now.getTime()
              ? 'The time has passed'
              : null;
        if (reason) out.resolved += await this.notifications.resolve({ ids: [n.id], reason });
      }
    } catch (err) {
      this.logger.warn(`Calendar reminders failed: ${String(err)}`);
    }
    return out;
  }

  private typeFor(code?: string | null): NotificationType {
    switch (code) {
      case 'BIRTHDAY':
        return NotificationType.BIRTHDAY_REMINDER;
      case 'GP_APPOINTMENT':
        return NotificationType.GP_APPOINTMENT_REMINDER;
      case 'HOSPITAL_APPOINTMENT':
        return NotificationType.HOSPITAL_APPOINTMENT_REMINDER;
      case 'CARE_REVIEW':
        return NotificationType.CARE_REVIEW_REMINDER;
      case 'MEDICATION_REVIEW':
        return NotificationType.MEDICATION_REVIEW_REMINDER;
      case 'ASSESSMENT':
        return NotificationType.ASSESSMENT_DUE_REMINDER;
      default:
        return NotificationType.APPOINTMENT_REMINDER;
    }
  }
}
