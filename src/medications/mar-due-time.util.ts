import type { Prisma } from '@prisma/client';
import {
  combineOperationalDateAndHm,
  dayKeyInTimeZone,
  formatHmInTimeZone,
  getOperationalTimeZone,
} from '../common/utils/operational-day.util';

/**
 * M-7: the one rule for when a MAR dose was due, for the office and the carer app.
 *
 * New records keep the due day and clock time ("2026-07-14", "08:00") next to the real instant, so nothing has
 * to be worked back from a UTC value. Records saved before that have only `scheduledDateTime`, and two writers
 * filled it differently: the carer app with the real instant, the office screens with the clock time as if it
 * were UTC (an hour late in summer time). This reads both correctly until the M-7 data script has been run.
 */
export type MarDueSource = {
  scheduledDateTime?: Date | null;
  dueDate?: Date | null;
  dueTime?: string | null;
  createdById?: string | null;
  timeGiven?: string | null;
  schedule?: { dueTime?: string | null } | null;
};

/** Columns the rule needs; spread into a `select`. */
export const MAR_DUE_SELECT = {
  scheduledDateTime: true,
  dueDate: true,
  dueTime: true,
  createdById: true,
  timeGiven: true,
  schedule: { select: { dueTime: true } },
} as const satisfies Prisma.MedicationAdministrationEventSelect;

export type MarDue = {
  /** Due day (YYYY-MM-DD) in the organisation's time zone. */
  date: string;
  /** Due clock time (HH:mm), or null when the dose has no due time. */
  hm: string | null;
  /** The real instant, or null when the dose has no due time. */
  at: Date | null;
};

const HM = /^([01]\d|2[0-3]):[0-5]\d$/;

/**
 * An old record whose due time was saved as UTC by the office screens. The medicine's own slot time settles it
 * when there is one; otherwise it is who wrote the record: only the carer app fills `timeGiven`, and only the
 * office fills `createdById`.
 */
export function isOfficeUtcDue(event: MarDueSource, timeZone: string): boolean {
  if (event.dueDate || !event.scheduledDateTime) return false;
  const utcHm = event.scheduledDateTime.toISOString().slice(11, 16);
  const localHm = formatHmInTimeZone(event.scheduledDateTime, timeZone);
  if (utcHm === localHm) return false;
  const slot = event.schedule?.dueTime?.trim();
  if (slot && slot === utcHm) return true;
  if (slot && slot === localHm) return false;
  return Boolean(event.createdById) && !event.timeGiven;
}

export function marDue(event: MarDueSource, timeZone: string): MarDue | null {
  if (event.dueDate) {
    const date = event.dueDate.toISOString().slice(0, 10);
    const hm = event.dueTime ?? null;
    return {
      date,
      hm,
      at: hm ? combineOperationalDateAndHm(date, hm, timeZone) : null,
    };
  }
  const saved = event.scheduledDateTime;
  if (!saved) return null;
  if (isOfficeUtcDue(event, timeZone)) {
    const date = saved.toISOString().slice(0, 10);
    const hm = saved.toISOString().slice(11, 16);
    return { date, hm, at: combineOperationalDateAndHm(date, hm, timeZone) };
  }
  return {
    date: dayKeyInTimeZone(saved, timeZone),
    hm: formatHmInTimeZone(saved, timeZone),
    at: saved,
  };
}

/** The due time to show or compare: `scheduledDateTime` as the real instant, for old records too. */
export function marDueAt(event: MarDueSource, timeZone: string): Date | null {
  const due = marDue(event, timeZone);
  return due?.at ?? event.scheduledDateTime ?? null;
}

/** A record as the API returns it: `scheduledDateTime` is always the real due instant. */
export function withMarDue<T extends MarDueSource>(
  event: T,
  timeZone: string,
): T {
  return { ...event, scheduledDateTime: marDueAt(event, timeZone) };
}

/** The columns a writer saves for a dose due at `hm` on `date` (no `hm`: the dose has a day but no due time). */
export function marDueColumns(
  date: string,
  hm: string | null | undefined,
  timeZone: string,
): { dueDate: Date; dueTime: string | null; scheduledDateTime: Date | null } {
  const dueTime = hm && HM.test(hm) ? hm : null;
  return {
    dueDate: new Date(`${date}T00:00:00.000Z`),
    dueTime,
    scheduledDateTime: dueTime
      ? combineOperationalDateAndHm(date, dueTime, timeZone)
      : null,
  };
}

type SettingsDb = Pick<Prisma.TransactionClient, 'organisationGeneralSettings'>;

export async function loadMarTimeZone(db: SettingsDb): Promise<string> {
  const row = await db.organisationGeneralSettings.findFirst({
    select: { timezone: true },
  });
  return getOperationalTimeZone(row?.timezone);
}
