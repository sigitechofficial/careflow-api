import { Injectable, Optional } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { CarePolicyService } from '../care-policies/care-policy.service';
import {
  addDaysToOperationalIso,
  operationalDayBounds,
} from '../common/utils/operational-day.util';
import {
  CARER_EVENT_BIRTHDAY_CODE,
  CARER_EVENTS_DAYS_AHEAD_KEY,
  DEFAULT_CARER_EVENTS_DAYS_AHEAD,
  birthdayEvents,
  dayWindow,
  isDuringVisit,
  isVisibleToCarers,
  manualBirthdayDays,
  overlapsRange,
  sortCarerEvents,
  splitTodayAndComingUp,
  toCarerEvent,
  type CarerCalendarEvent,
  type CarerEventRow,
} from '../service-user-calendar/carer-calendar-events';

const rowSelect = {
  id: true,
  serviceUserId: true,
  title: true,
  description: true,
  startDateTime: true,
  endDateTime: true,
  allDay: true,
  location: true,
  status: true,
  isActive: true,
  deletedAt: true,
  carerVisibility: true,
  eventType: {
    select: { code: true, name: true, color: true, showToCarers: true },
  },
} satisfies Prisma.ServiceUserCalendarEventSelect;

export type CarerVisitEvents = {
  /** Events on the visit's day (organisation time). */
  today: CarerCalendarEvent[];
  /** Events starting in the next `daysAhead` days after the visit day. */
  comingUp: CarerCalendarEvent[];
  /** Care policy "Events shown to carers: days ahead" for this person (0-7). */
  daysAhead: number;
};

/**
 * SU events for carers (P-E3, P-E4, P-E5): the events a carer sees for the people they visit. Callers
 * check access first (the visit is the carer's, or the person is on their round).
 */
@Injectable()
export class CarerCalendarEventsService {
  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly carePolicies?: CarePolicyService,
  ) {}

  /** Care policy CARER_EVENTS_DAYS_AHEAD for this person (person, then branch, then organisation). */
  async daysAhead(serviceUserId: string): Promise<number> {
    if (!this.carePolicies) return DEFAULT_CARER_EVENTS_DAYS_AHEAD;
    const v = await this.carePolicies.value<number | null>(
      CARER_EVENTS_DAYS_AHEAD_KEY,
      { serviceUserId },
    );
    return typeof v === 'number' ? v : DEFAULT_CARER_EVENTS_DAYS_AHEAD;
  }

  /**
   * Visible events for these people touching [start, end], with birthdays from the date of birth for the
   * organisation days [firstDay, lastDay].
   */
  async visibleEvents(
    serviceUserIds: readonly string[],
    firstDay: string,
    lastDay: string,
    timeZone: string,
  ): Promise<CarerCalendarEvent[]> {
    if (serviceUserIds.length === 0) return [];
    const start = operationalDayBounds(firstDay, timeZone).start;
    const end = operationalDayBounds(lastDay, timeZone).end;
    const [rows, people, birthdayType] = await Promise.all([
      this.prisma.serviceUserCalendarEvent.findMany({
        where: {
          serviceUserId: { in: [...serviceUserIds] },
          deletedAt: null,
          isActive: true,
          status: { not: 'CANCELLED' },
          startDateTime: { lte: end },
          OR: [
            { endDateTime: { gte: start } },
            { endDateTime: null, startDateTime: { gte: start } },
          ],
        },
        orderBy: { startDateTime: 'asc' },
        select: rowSelect,
      }),
      this.prisma.serviceUser.findMany({
        where: { id: { in: [...serviceUserIds] } },
        select: {
          id: true,
          firstName: true,
          preferredName: true,
          dateOfBirth: true,
        },
      }),
      this.prisma.calendarEventType.findUnique({
        where: { code: CARER_EVENT_BIRTHDAY_CODE },
        select: {
          name: true,
          color: true,
          showToCarers: true,
          isActive: true,
          deletedAt: true,
        },
      }),
    ]);
    const typed = rows as CarerEventRow[];
    const handAddedBirthdays = manualBirthdayDays(typed, timeZone);
    const events: CarerCalendarEvent[] = typed
      .filter((r) => isVisibleToCarers(r, r.eventType))
      .map((r) => toCarerEvent(r, timeZone))
      .filter((ev) => overlapsRange(ev, start, end));
    for (const person of people) {
      for (const b of birthdayEvents(
        person,
        birthdayType,
        firstDay,
        lastDay,
        timeZone,
      )) {
        if (!handAddedBirthdays.has(`${person.id}:${b.date}`)) events.push(b);
      }
    }
    return sortCarerEvents(events);
  }

  /** The visit snapshot's `serviceUserEvents`: the visit day, and coming up, with "during this visit". */
  async forVisit(input: {
    serviceUserId: string;
    visitDay: string;
    visitStart: Date;
    visitEnd: Date;
    timeZone: string;
  }): Promise<CarerVisitEvents> {
    const daysAhead = await this.daysAhead(input.serviceUserId);
    const lastDay = addDaysToOperationalIso(input.visitDay, daysAhead);
    const events = await this.visibleEvents(
      [input.serviceUserId],
      input.visitDay,
      lastDay,
      input.timeZone,
    );
    const { today, comingUp } = splitTodayAndComingUp(
      events,
      input.visitDay,
      daysAhead,
      input.timeZone,
    );
    return {
      today: today.map((ev) => ({
        ...ev,
        duringVisit: isDuringVisit(ev, input.visitStart, input.visitEnd),
      })),
      comingUp,
      daysAhead,
    };
  }

  /** Schedule badge counts per person for a day: events that day, and coming up (care policy days ahead). */
  async countsForDay(
    serviceUserIds: readonly string[],
    day: string,
    timeZone: string,
  ): Promise<Map<string, { today: number; comingUp: number }>> {
    const counts = new Map<string, { today: number; comingUp: number }>();
    const ids = [...new Set(serviceUserIds)];
    if (ids.length === 0) return counts;
    const ahead = new Map<string, number>();
    await Promise.all(
      ids.map(async (id) => ahead.set(id, await this.daysAhead(id))),
    );
    const maxAhead = Math.max(0, ...ahead.values());
    const events = await this.visibleEvents(
      ids,
      day,
      addDaysToOperationalIso(day, maxAhead),
      timeZone,
    );
    for (const id of ids) {
      const mine = events.filter((ev) => ev.serviceUserId === id);
      const { today, comingUp } = splitTodayAndComingUp(
        mine,
        day,
        ahead.get(id) ?? 0,
        timeZone,
      );
      counts.set(id, { today: today.length, comingUp: comingUp.length });
    }
    return counts;
  }

  /** The app profile's Events section: `days` organisation days from `firstDay`. */
  async forClient(
    serviceUserId: string,
    firstDay: string,
    days: number,
    timeZone: string,
  ) {
    const w = dayWindow(firstDay, days, timeZone);
    const events = await this.visibleEvents(
      [serviceUserId],
      w.firstDay,
      w.lastDay,
      timeZone,
    );
    return { from: w.firstDay, to: w.lastDay, events };
  }
}
