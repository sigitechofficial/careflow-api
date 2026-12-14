import {
  addDaysToOperationalIso,
  combineOperationalDateAndHm,
  dayKeyInTimeZone,
  formatHmInTimeZone,
} from '../common/utils/operational-day.util';

/** Clock skew allowed between the phone and the server before a time counts as "in the future". */
export const DOSE_TIME_FUTURE_SKEW_MS = 5 * 60_000;
/** A few minutes before clock-in still counts as the visit (phone clocks drift; the carer taps late). */
export const DOSE_TIME_CLOCK_IN_SKEW_MS = 5 * 60_000;

/**
 * MD6 (on JRY-79): a scheduled dose is due at its slot time ("08:00") on the day nearest the visit, in the
 * organisation's timezone. PRN doses have no due time (null).
 */
export function doseDueAt(
  visitStart: Date,
  dueTime: string | null | undefined,
  timeZone: string,
): Date | null {
  if (!dueTime || !/^\d{2}:\d{2}$/.test(dueTime.trim())) return null;
  const day = dayKeyInTimeZone(visitStart, timeZone);
  let best: Date | null = null;
  for (const delta of [-1, 0, 1]) {
    const at = combineOperationalDateAndHm(
      addDaysToOperationalIso(day, delta),
      dueTime.trim(),
      timeZone,
    );
    if (Number.isNaN(at.getTime())) continue;
    if (
      !best ||
      Math.abs(at.getTime() - visitStart.getTime()) <
        Math.abs(best.getTime() - visitStart.getTime())
    ) {
      best = at;
    }
  }
  return best;
}

export type DoseTimeCheck =
  | { ok: true; beforeClockIn: boolean }
  | {
      ok: false;
      code:
        | 'DOSE_TIME_IN_FUTURE'
        | 'DOSE_TIME_BEFORE_CLOCK_IN'
        | 'DOSE_TIME_NOTE_REQUIRED';
      message: string;
    };

/**
 * MD4: the given time must be real. Never in the future; not before clock-in unless the office allows
 * "earlier with a note", and then no further back than its limit.
 */
export function checkDoseGivenTime(input: {
  givenAt: Date;
  now: Date;
  clockInAt: Date | null;
  rule: string;
  maxMinutesBeforeClockIn: number;
  note: string | null | undefined;
  timeZone: string;
}): DoseTimeCheck {
  if (
    input.givenAt.getTime() >
    input.now.getTime() + DOSE_TIME_FUTURE_SKEW_MS
  ) {
    return {
      ok: false,
      code: 'DOSE_TIME_IN_FUTURE',
      message: 'The time given can’t be later than now.',
    };
  }
  if (!input.clockInAt) return { ok: true, beforeClockIn: false };
  const earliestInVisit =
    input.clockInAt.getTime() - DOSE_TIME_CLOCK_IN_SKEW_MS;
  if (input.givenAt.getTime() >= earliestInVisit)
    return { ok: true, beforeClockIn: false };
  const clockIn = formatHmInTimeZone(input.clockInAt, input.timeZone);
  if (input.rule !== 'EARLIER_WITH_NOTE') {
    return {
      ok: false,
      code: 'DOSE_TIME_BEFORE_CLOCK_IN',
      message: `The time given can’t be before you clocked in (${clockIn}). Check the time, or tell the office if the dose was given before the visit.`,
    };
  }
  if (
    input.givenAt.getTime() <
    input.clockInAt.getTime() - input.maxMinutesBeforeClockIn * 60_000
  ) {
    return {
      ok: false,
      code: 'DOSE_TIME_BEFORE_CLOCK_IN',
      message: `The time given is more than ${input.maxMinutesBeforeClockIn} minutes before you clocked in (${clockIn}). Tell the office.`,
    };
  }
  if (!input.note?.trim()) {
    return {
      ok: false,
      code: 'DOSE_TIME_NOTE_REQUIRED',
      message: `The time given is before you clocked in (${clockIn}). Add a note saying why.`,
    };
  }
  return { ok: true, beforeClockIn: true };
}

