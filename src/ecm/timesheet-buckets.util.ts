/**
 * Timesheets page cards (T-1): every visit falls in exactly one bucket, so the cards add up to
 * the total. "Today" is counted separately (a visit today is also in one of the buckets).
 */
export const TIMESHEET_BUCKETS = ['completed', 'in_progress', 'missed', 'not_completed', 'upcoming'] as const;
export type TimesheetBucket = (typeof TIMESHEET_BUCKETS)[number];
export const TIMESHEET_CARDS = ['all', 'today', ...TIMESHEET_BUCKETS] as const;
export type TimesheetCard = (typeof TIMESHEET_CARDS)[number];
export type TimesheetCounts = Record<TimesheetCard, number>;

const COMPLETED = new Set(['COMPLETED', 'COMPLETED_WITH_EXCEPTION', 'CHECKED_OUT', 'CLOSED']);
const IN_PROGRESS = new Set(['CHECKED_IN', 'IN_PROGRESS', 'EN_ROUTE']);
const MISSED = new Set(['POTENTIAL_MISSED', 'CONFIRMED_MISSED']);

export function timesheetBucket(
  ev: {
    lifecycleStatus: string | null;
    missedClassification: string | null;
    plannedStartDateTime: Date;
    plannedEndDateTime: Date | null;
  },
  now: Date,
): TimesheetBucket {
  const status = String(ev.lifecycleStatus ?? '').toUpperCase();
  if (COMPLETED.has(status)) return 'completed';
  if (IN_PROGRESS.has(status)) return 'in_progress';
  if (MISSED.has(String(ev.missedClassification ?? '').toUpperCase())) return 'missed';
  const end = (ev.plannedEndDateTime ?? ev.plannedStartDateTime).getTime();
  return end < now.getTime() ? 'not_completed' : 'upcoming';
}

export function emptyTimesheetCounts(): TimesheetCounts {
  return { all: 0, today: 0, completed: 0, in_progress: 0, missed: 0, not_completed: 0, upcoming: 0 };
}

export function matchesTimesheetCard(
  item: { bucket: TimesheetBucket; isToday: boolean },
  card: TimesheetCard,
): boolean {
  if (card === 'all') return true;
  if (card === 'today') return item.isToday;
  return item.bucket === card;
}
