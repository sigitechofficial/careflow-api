import {
  addDaysToOperationalIso,
  combineOperationalDateAndHm,
  dayKeyInTimeZone,
  startOfOperationalDayUtc,
} from '../common/utils/operational-day.util';

/**
 * OC-1: out-of-office hours with no first-line on-call cover.
 *
 * Out of hours = before the office opens and after it closes on each day (organisation time
 * zone, so BST/GMT changes are handled), and all day at weekends unless the office opens then.
 * A gap is any part of that time with no first-line shift for the branch (a branch shift or an
 * organisation-wide one). Gaps shorter than `minGapMinutes` are ignored (e.g. a 5-minute handover).
 */
export type OfficeHours = { opens: number; closes: number; weekendOpen: boolean };
export type CoverPeriod = { from: Date; to: Date };

const hm = (hour: number) => `${String(hour).padStart(2, '0')}:00`;

function isWeekend(dayIso: string): boolean {
  const dow = new Date(`${dayIso}T12:00:00Z`).getUTCDay();
  return dow === 0 || dow === 6;
}

/** Out-of-hours periods overlapping [rangeFrom, rangeTo), joined across midnight and clipped to the range. */
export function outOfHoursPeriods(
  rangeFrom: Date,
  rangeTo: Date,
  hours: OfficeHours,
  timeZone: string,
): CoverPeriod[] {
  const periods: CoverPeriod[] = [];
  const push = (from: Date, to: Date) => {
    if (to.getTime() <= from.getTime()) return;
    const last = periods[periods.length - 1];
    if (last && last.to.getTime() >= from.getTime()) {
      if (to.getTime() > last.to.getTime()) last.to = to;
    } else {
      periods.push({ from, to });
    }
  };
  // Start a day early so the night before the range is joined up correctly.
  let day = addDaysToOperationalIso(dayKeyInTimeZone(rangeFrom, timeZone), -1);
  const lastDay = dayKeyInTimeZone(rangeTo, timeZone);
  while (day <= lastDay) {
    const dayStart = startOfOperationalDayUtc(day, timeZone);
    const nextStart = startOfOperationalDayUtc(addDaysToOperationalIso(day, 1), timeZone);
    if (isWeekend(day) && !hours.weekendOpen) {
      push(dayStart, nextStart);
    } else {
      const opens = combineOperationalDateAndHm(day, hm(hours.opens), timeZone);
      const closes =
        hours.closes >= 24 ? nextStart : combineOperationalDateAndHm(day, hm(hours.closes), timeZone);
      if (closes.getTime() <= opens.getTime()) {
        push(dayStart, nextStart); // Office hours set the wrong way round: treat the day as out of hours.
      } else {
        push(dayStart, opens);
        push(closes, nextStart);
      }
    }
    day = addDaysToOperationalIso(day, 1);
  }
  return periods
    .map((p) => ({
      from: new Date(Math.max(p.from.getTime(), rangeFrom.getTime())),
      to: new Date(Math.min(p.to.getTime(), rangeTo.getTime())),
    }))
    .filter((p) => p.to.getTime() > p.from.getTime());
}

/** Parts of `needed` not covered by any of `shifts`, at least `minGapMinutes` long. */
export function uncoveredPeriods(
  needed: CoverPeriod[],
  shifts: Array<{ startsAt: Date; endsAt: Date }>,
  minGapMinutes = 15,
): CoverPeriod[] {
  const sorted = [...shifts].sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime());
  const gaps: CoverPeriod[] = [];
  for (const period of needed) {
    let cursor = period.from.getTime();
    const end = period.to.getTime();
    for (const s of sorted) {
      if (s.endsAt.getTime() <= cursor || s.startsAt.getTime() >= end) continue;
      if (s.startsAt.getTime() > cursor) gaps.push({ from: new Date(cursor), to: new Date(s.startsAt.getTime()) });
      cursor = Math.max(cursor, s.endsAt.getTime());
      if (cursor >= end) break;
    }
    if (cursor < end) gaps.push({ from: new Date(cursor), to: new Date(end) });
  }
  return gaps.filter((g) => g.to.getTime() - g.from.getTime() >= minGapMinutes * 60_000);
}
