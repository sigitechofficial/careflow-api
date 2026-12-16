/** SET-2: when the record of a person who has left care may be archived, or is due a privacy review. */

const DAY_MS = 86_400_000;

export type LeftCareRecord = {
  serviceEndDate: Date | null;
  dateOfDeath: Date | null;
  /** When the office recorded that they left care. */
  leftCareAt: Date | null;
  /** When someone last chose to keep (or restored) the record. */
  recordKeptAt: Date | null;
};

/**
 * The day to count from: the latest of the day care ended, the day the office recorded it, and the day someone
 * chose to keep the record. Null when nothing says when they left: such a record is never archived.
 */
export function countLeftCareFrom(r: LeftCareRecord): Date | null {
  const left = [r.serviceEndDate, r.dateOfDeath, r.leftCareAt].filter((d): d is Date => Boolean(d));
  if (!left.length) return null;
  const dates = r.recordKeptAt ? [...left, r.recordKeptAt] : left;
  return new Date(Math.max(...dates.map((d) => d.getTime())));
}

/** N calendar months before `now`; 31 May less 3 months is the last day of February. */
export function monthsBefore(now: Date, months: number): Date {
  const d = new Date(now);
  const day = d.getUTCDate();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() - months);
  const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  d.setUTCDate(Math.min(day, last));
  return d;
}

export function dueForArchive(r: LeftCareRecord, months: number, now: Date): boolean {
  const from = countLeftCareFrom(r);
  return from !== null && from <= monthsBefore(now, months);
}

/** When nothing says when they left, a review is due straight away so that the office adds the date. */
export function dueForReview(r: LeftCareRecord, days: number, now: Date): boolean {
  const from = countLeftCareFrom(r) ?? r.recordKeptAt;
  return !from || from.getTime() <= now.getTime() - days * DAY_MS;
}

/** "Ann Lee, Bob Roe and 3 more". */
export function namesInShort(names: string[], show = 5): string {
  if (names.length > show) return `${names.slice(0, show).join(', ')} and ${names.length - show} more`;
  return names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}` : (names[0] ?? '');
}
