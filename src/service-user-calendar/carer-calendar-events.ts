import type {
  CalendarEventCarerVisibility,
  ServiceUserCalendarEventStatus,
} from '@prisma/client';
import {
  addDaysToOperationalIso,
  dayKeyInTimeZone,
  formatHmInTimeZone,
  operationalDayBounds,
} from '../common/utils/operational-day.util';

/**
 * Service-user calendar events as carers see them in the Care app (SU events plan, P-E2 / P-E3).
 *
 * One visibility rule for every carer feed and for the office calendar's "Carers see this" marker:
 * an event is shown when it is active, not deleted, not cancelled, and either set to "Show to carers",
 * or left on the type's setting with a type that is shown to carers. With no type and no override it is
 * hidden (nothing private is shown by accident).
 *
 * Birthdays also come from the person's date of birth, read only. They follow the Birthday type's
 * "Show to carers", and are left out on a day the office has already added a Birthday event by hand.
 */

export const CARER_EVENT_BIRTHDAY_CODE = 'BIRTHDAY';

/** Care policy: how many days after the visit day carers see in "Coming up" (0-7, default 2). */
export const CARER_EVENTS_DAYS_AHEAD_KEY = 'CARER_EVENTS_DAYS_AHEAD';
export const DEFAULT_CARER_EVENTS_DAYS_AHEAD = 2;

/** The app profile's Events section: the next 4 weeks by default, never more than 62 days. */
export const DEFAULT_CARER_CLIENT_EVENT_DAYS = 28;
export const MAX_CARER_CLIENT_EVENT_DAYS = 62;

export type CarerVisibilityType = { showToCarers: boolean } | null | undefined;

export type CarerVisibilityEvent = {
  isActive: boolean;
  deletedAt: Date | null;
  status: ServiceUserCalendarEventStatus;
  carerVisibility: CalendarEventCarerVisibility;
};

/** P-E2: the one rule for whether carers see an event. */
export function isVisibleToCarers(
  event: CarerVisibilityEvent,
  type: CarerVisibilityType,
): boolean {
  if (!event.isActive || event.deletedAt) return false;
  if (event.status === 'CANCELLED') return false;
  if (event.carerVisibility === 'SHOW') return true;
  if (event.carerVisibility === 'HIDE') return false;
  return type?.showToCarers === true;
}

/** An event in a carer feed. Times are true UTC instants plus their organisation-time day and clock. */
export type CarerCalendarEvent = {
  /** The calendar event id, or `birthday:<serviceUserId>:<YYYY-MM-DD>` for a birthday from the date of birth. */
  id: string;
  source: 'CALENDAR' | 'DATE_OF_BIRTH';
  serviceUserId: string;
  title: string;
  typeCode: string | null;
  typeName: string | null;
  typeColor: string | null;
  /** Organisation-time day the event starts (YYYY-MM-DD). */
  date: string;
  /** Organisation-time HH:mm; null when all day. */
  startTime: string | null;
  /** Organisation-time day the event ends; null when it has no end. */
  endDate: string | null;
  /** Organisation-time HH:mm; null when all day or no end. */
  endTime: string | null;
  startDateTime: string;
  endDateTime: string | null;
  allDay: boolean;
  location: string | null;
  notes: string | null;
  /** Never CANCELLED (left out). COMPLETED is shown greyed out in the app. */
  status: Exclude<ServiceUserCalendarEventStatus, 'CANCELLED'>;
  /** True when a timed event overlaps the visit's planned time (visit snapshot only; otherwise false). */
  duringVisit: boolean;
};

export type CarerEventRow = CarerVisibilityEvent & {
  id: string;
  serviceUserId: string;
  title: string;
  description: string | null;
  startDateTime: Date;
  endDateTime: Date | null;
  allDay: boolean;
  location: string | null;
  eventType: {
    code: string;
    name: string;
    color: string | null;
    showToCarers: boolean;
  } | null;
};

export type BirthdayType = {
  name: string;
  color: string | null;
  showToCarers: boolean;
  isActive: boolean;
  deletedAt: Date | null;
} | null;

export type BirthdayPerson = {
  id: string;
  firstName: string | null;
  preferredName: string | null;
  dateOfBirth: Date | null;
};

export function toCarerEvent(
  row: CarerEventRow,
  timeZone: string,
): CarerCalendarEvent {
  const start = row.startDateTime;
  const end = row.endDateTime;
  return {
    id: row.id,
    source: 'CALENDAR',
    serviceUserId: row.serviceUserId,
    title: row.title,
    typeCode: row.eventType?.code ?? null,
    typeName: row.eventType?.name ?? null,
    typeColor: row.eventType?.color ?? null,
    date: dayKeyInTimeZone(start, timeZone),
    startTime: row.allDay ? null : formatHmInTimeZone(start, timeZone),
    endDate: end ? dayKeyInTimeZone(end, timeZone) : null,
    endTime: end && !row.allDay ? formatHmInTimeZone(end, timeZone) : null,
    startDateTime: start.toISOString(),
    endDateTime: end?.toISOString() ?? null,
    allDay: row.allDay,
    location: row.location,
    notes: row.description,
    status: row.status as CarerCalendarEvent['status'],
    duringVisit: false,
  };
}

function ordinal(n: number): string {
  const rem100 = n % 100;
  if (rem100 >= 11 && rem100 <= 13) return `${n}th`;
  switch (n % 10) {
    case 1:
      return `${n}st`;
    case 2:
      return `${n}nd`;
    case 3:
      return `${n}rd`;
    default:
      return `${n}th`;
  }
}

function isLeapYear(y: number): boolean {
  return (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
}

/**
 * Birthdays from the date of birth for each organisation day in [fromDay, toDay]. A 29 February birthday
 * falls on 28 February in other years. Dates of birth are stored as the UTC midnight of the day.
 */
export function birthdayEvents(
  person: BirthdayPerson,
  type: BirthdayType,
  fromDay: string,
  toDay: string,
  timeZone: string,
): CarerCalendarEvent[] {
  if (!person.dateOfBirth) return [];
  if (type && (!type.showToCarers || !type.isActive || type.deletedAt))
    return [];
  const dob = person.dateOfBirth;
  const birthYear = dob.getUTCFullYear();
  const month = dob.getUTCMonth() + 1;
  const day = dob.getUTCDate();
  const name = (
    person.preferredName?.trim() ||
    person.firstName?.trim() ||
    ''
  ).trim();
  const out: CarerCalendarEvent[] = [];
  const firstYear = Number(fromDay.slice(0, 4));
  const lastYear = Number(toDay.slice(0, 4));
  for (let year = firstYear; year <= lastYear; year++) {
    if (year <= birthYear) continue;
    const d = month === 2 && day === 29 && !isLeapYear(year) ? 28 : day;
    const key = `${year}-${String(month).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    if (key < fromDay || key > toDay) continue;
    const bounds = operationalDayBounds(key, timeZone);
    const age = ordinal(year - birthYear);
    out.push({
      id: `birthday:${person.id}:${key}`,
      source: 'DATE_OF_BIRTH',
      serviceUserId: person.id,
      title: name ? `${name}'s ${age} birthday` : `${age} birthday`,
      typeCode: CARER_EVENT_BIRTHDAY_CODE,
      typeName: type?.name ?? 'Birthday',
      typeColor: type?.color ?? null,
      date: key,
      startTime: null,
      endDate: key,
      endTime: null,
      startDateTime: bounds.start.toISOString(),
      endDateTime: bounds.end.toISOString(),
      allDay: true,
      location: null,
      notes: null,
      status: 'SCHEDULED',
      duringVisit: false,
    });
  }
  return out;
}

/** A Birthday event the office added by hand on this person's day (shown or not) replaces the generated one. */
export function manualBirthdayDays(
  rows: readonly CarerEventRow[],
  timeZone: string,
): Set<string> {
  const days = new Set<string>();
  for (const r of rows) {
    if (r.eventType?.code !== CARER_EVENT_BIRTHDAY_CODE) continue;
    if (!r.isActive || r.deletedAt || r.status === 'CANCELLED') continue;
    days.add(
      `${r.serviceUserId}:${dayKeyInTimeZone(r.startDateTime, timeZone)}`,
    );
  }
  return days;
}

/** Does the event touch [start, end] (inclusive)? An event with no end is a moment. */
export function overlapsRange(
  ev: { startDateTime: string; endDateTime: string | null },
  start: Date,
  end: Date,
): boolean {
  const s = new Date(ev.startDateTime).getTime();
  const e = ev.endDateTime ? new Date(ev.endDateTime).getTime() : s;
  return s <= end.getTime() && e >= start.getTime();
}

/**
 * During this visit: a timed event overlapping the visit's planned time. All-day events and birthdays
 * cover the whole day, so they are not marked (that would mark every visit).
 */
export function isDuringVisit(
  ev: Pick<CarerCalendarEvent, 'allDay' | 'startDateTime' | 'endDateTime'>,
  visitStart: Date,
  visitEnd: Date,
): boolean {
  if (ev.allDay) return false;
  const s = new Date(ev.startDateTime).getTime();
  const vs = visitStart.getTime();
  const ve = visitEnd.getTime();
  if (!ev.endDateTime) return s >= vs && s < ve;
  const e = new Date(ev.endDateTime).getTime();
  return s < ve && e > vs;
}

export function sortCarerEvents(
  events: CarerCalendarEvent[],
): CarerCalendarEvent[] {
  return [...events].sort((a, b) => {
    if (a.date !== b.date) return a.date < b.date ? -1 : 1;
    if (a.allDay !== b.allDay) return a.allDay ? -1 : 1;
    if (a.startDateTime !== b.startDateTime)
      return a.startDateTime < b.startDateTime ? -1 : 1;
    return a.title.localeCompare(b.title);
  });
}

/** The organisation days a carer feed covers: [first, last] inclusive, and their UTC bounds. */
export function dayWindow(firstDay: string, days: number, timeZone: string) {
  const lastDay = addDaysToOperationalIso(firstDay, Math.max(0, days - 1));
  return {
    firstDay,
    lastDay,
    start: operationalDayBounds(firstDay, timeZone).start,
    end: operationalDayBounds(lastDay, timeZone).end,
  };
}

/**
 * Today (events touching the visit day) and coming up (events starting in the next `daysAhead` days that
 * are not already in today).
 */
export function splitTodayAndComingUp(
  events: readonly CarerCalendarEvent[],
  visitDay: string,
  daysAhead: number,
  timeZone: string,
): { today: CarerCalendarEvent[]; comingUp: CarerCalendarEvent[] } {
  const todayBounds = operationalDayBounds(visitDay, timeZone);
  const today: CarerCalendarEvent[] = [];
  const comingUp: CarerCalendarEvent[] = [];
  const aheadEnd =
    daysAhead > 0
      ? operationalDayBounds(
          addDaysToOperationalIso(visitDay, daysAhead),
          timeZone,
        ).end
      : null;
  for (const ev of events) {
    if (overlapsRange(ev, todayBounds.start, todayBounds.end)) {
      today.push(ev);
      continue;
    }
    const s = new Date(ev.startDateTime).getTime();
    if (aheadEnd && s > todayBounds.end.getTime() && s <= aheadEnd.getTime())
      comingUp.push(ev);
  }
  return { today: sortCarerEvents(today), comingUp: sortCarerEvents(comingUp) };
}
