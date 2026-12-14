/** How many days ahead an open action counts as "due soon" on Home. */
export const MOCK_ACTION_DUE_SOON_DAYS = 14;

const ukDayFormat = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Europe/London',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

/** The UK calendar day of an instant, as YYYY-MM-DD. */
export function ukDayKey(d: Date): string {
  return ukDayFormat.format(d);
}

/** YYYY-MM-DD plus whole days (calendar arithmetic, no time zone involved). */
function addDays(key: string, days: number): string {
  const [y, m, d] = key.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + days));
  return t.toISOString().slice(0, 10);
}

export type MockActionSummary = {
  /** Open actions on inspections that are not cancelled. */
  open: number;
  /** Open actions whose due day (UK) is before today. */
  overdue: number;
  /** Open actions due today or in the next MOCK_ACTION_DUE_SOON_DAYS days. */
  dueSoon: number;
  /** Open actions with no due date. */
  noDueDate: number;
};

/**
 * Counts open mock inspection actions for Home: overdue by UK day, so an action due today is not
 * overdue until tomorrow. `actions` must already be the open ones the user may see.
 */
export function summariseMockActions(
  actions: { dueAt: Date | null }[],
  now: Date = new Date(),
  dueSoonDays = MOCK_ACTION_DUE_SOON_DAYS,
): MockActionSummary {
  const today = ukDayKey(now);
  const soonEnd = addDays(today, dueSoonDays);
  const out: MockActionSummary = { open: actions.length, overdue: 0, dueSoon: 0, noDueDate: 0 };
  for (const a of actions) {
    if (!a.dueAt) {
      out.noDueDate += 1;
      continue;
    }
    const due = ukDayKey(a.dueAt);
    if (due < today) out.overdue += 1;
    else if (due <= soonEnd) out.dueSoon += 1;
  }
  return out;
}
