import { Injectable, Logger, Optional } from '@nestjs/common';
import { EmployeeAppApprovalStatus, ServiceUserCalendarEventStatus } from '@prisma/client';
import { CarePolicyService } from '../care-policies/care-policy.service';
import { CALENDAR_CARE_APP_NOTICES_KEY, DEFAULT_CALENDAR_CARE_APP_NOTICES } from '../care-policies/care-policy.catalog';
import { FcmPushService } from '../notifications/fcm-push.service';
import { PrismaService } from '../prisma/prisma.service';

/** The push type and inbox kind of every calendar notice. The app opens it as a message (nothing else to open). */
export const CALENDAR_APP_NOTICE_TYPE = 'CALENDAR_EVENT';
/** Administration › Message delivery switch. */
export const CALENDAR_PUSH_KIND = 'calendar-events';

type Stage = 'added' | 'changed' | 'reminder' | 'cancelled';

export type CalendarAppEvent = {
  id: string;
  serviceUserId: string;
  title: string;
  startDateTime: Date;
  allDay?: boolean;
  location?: string | null;
};

type Told = { employeeId: string; stage: Stage; signature: string };

/** What a carer would act on: a change to the notes or the ticks is not news. */
function signatureOf(event: CalendarAppEvent): string {
  return [event.startDateTime.toISOString(), event.allDay ? 'all-day' : 'timed', event.location?.trim() ?? '', event.title.trim()].join('|');
}

/**
 * CAL-2: a service user's event, told to their key worker / named nurse in the Care app.
 *
 * The website bell can update and clear a notice; a phone cannot, so the app gets a new one only when there is
 * something to act on: added, moved, reminder due, cancelled. What was sent is read back from the carer's own
 * inbox rows, so saving twice, editing the notes or running the reminder job again sends nothing.
 */
@Injectable()
export class CalendarAppNoticesService {
  private readonly logger = new Logger(CalendarAppNoticesService.name);

  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly push?: FcmPushService,
    @Optional() private readonly carePolicies?: CarePolicyService,
  ) {}

  /** Care policy "Tell key workers and named nurses in the Care app". */
  async enabled(): Promise<boolean> {
    const v = this.carePolicies
      ? await this.carePolicies.value<string | null>(CALENDAR_CARE_APP_NOTICES_KEY)
      : null;
    return (v ?? DEFAULT_CALENDAR_CARE_APP_NOTICES) === 'ON';
  }

  /** Those of these employees who can sign in to the Care app now (not left, suspended or switched off). */
  async withCareApp(employeeIds: string[]): Promise<Set<string>> {
    if (!employeeIds.length) return new Set();
    const rows = await this.prisma.employeePortalAccount.findMany({
      where: {
        employeeId: { in: employeeIds },
        deletedAt: null,
        isEnabled: true,
        approvalStatus: EmployeeAppApprovalStatus.APPROVED,
        employee: { deletedAt: null, isActive: true },
      },
      select: { employeeId: true },
    });
    return new Set(rows.map((r) => r.employeeId));
  }

  /** Added, or moved to another time or place. Nothing for an event that has already started. */
  async saved(event: CalendarAppEvent, employeeIds: string[], heading: string, when: string, now = new Date()): Promise<void> {
    if (event.startDateTime.getTime() <= now.getTime() || !employeeIds.length || !(await this.enabled())) return;
    const told = await this.told(event.id);
    const signature = signatureOf(event);
    const added: string[] = [];
    const changed: string[] = [];
    for (const id of await this.withCareApp(employeeIds)) {
      const last = told.find((t) => t.employeeId === id);
      if (!last || last.stage === 'cancelled') added.push(id);
      else if (last.signature !== signature) changed.push(id);
    }
    await this.send(added, 'added', event, heading, `Added to the calendar for ${when}.`);
    await this.send(changed, 'changed', event, `Changed: ${heading}`, `Now ${when}.`);
  }

  /** Returns how many people were reminded. */
  async reminder(event: CalendarAppEvent, employeeIds: string[], heading: string, when: string): Promise<number> {
    if (!employeeIds.length || !(await this.enabled())) return 0;
    const signature = signatureOf(event);
    const done = new Set(
      (await this.told(event.id)).filter((t) => t.stage === 'reminder' && t.signature === signature).map((t) => t.employeeId),
    );
    const due = [...(await this.withCareApp(employeeIds))].filter((id) => !done.has(id));
    await this.send(due, 'reminder', event, `Reminder: ${heading}`, `${when}.`);
    return due.length;
  }

  /** Cancelled, rescheduled or removed before it started: tell everyone who was told about it. */
  async calledOff(event: CalendarAppEvent, status: ServiceUserCalendarEventStatus | 'REMOVED', heading: string, when: string, now = new Date()): Promise<void> {
    if (event.startDateTime.getTime() <= now.getTime()) return;
    const latest = new Map<string, Told>();
    for (const t of await this.told(event.id)) if (!latest.has(t.employeeId)) latest.set(t.employeeId, t);
    const ids = [...latest.values()].filter((t) => t.stage !== 'cancelled').map((t) => t.employeeId);
    if (!ids.length) return;
    const text =
      status === ServiceUserCalendarEventStatus.RESCHEDULED
        ? `No longer ${when}. The office is rearranging it.`
        : `It was planned for ${when}. You do not need to do anything.`;
    const prefix = status === ServiceUserCalendarEventStatus.RESCHEDULED ? 'Being rearranged' : 'Cancelled';
    // Sent even with the setting off since: they were told it was on.
    await this.send([...(await this.withCareApp(ids))], 'cancelled', event, `${prefix}: ${heading}`, text);
  }

  /** What each carer was sent about this event, newest first. */
  private async told(eventId: string): Promise<Told[]> {
    const rows = await this.prisma.employeeNotification.findMany({
      where: { kind: CALENDAR_APP_NOTICE_TYPE, data: { path: ['calendarEventId'], equals: eventId } },
      orderBy: { createdAt: 'desc' },
      select: { employeeId: true, data: true },
    });
    return rows.map((r) => {
      const d = (r.data ?? {}) as Record<string, string>;
      return { employeeId: r.employeeId, stage: d.stage as Stage, signature: d.signature ?? '' };
    });
  }

  private async send(employeeIds: string[], stage: Stage, event: CalendarAppEvent, title: string, body: string): Promise<void> {
    if (!employeeIds.length || !this.push) return;
    try {
      await this.push.sendToEmployees(
        employeeIds,
        {
          title,
          body,
          data: {
            type: CALENDAR_APP_NOTICE_TYPE,
            calendarEventId: event.id,
            serviceUserId: event.serviceUserId,
            stage,
            signature: signatureOf(event),
          },
        },
        CALENDAR_PUSH_KIND,
      );
    } catch (err) {
      this.logger.warn(`Care app calendar notice failed for event ${event.id}: ${(err as Error).message}`);
    }
  }
}
