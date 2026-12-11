import { isTerminalJobStatus } from '../scheduling/visit-status-groups.util';

/**
 * INCIDENT_VISIT_LOOKBACK (IN1, D21): which visits a carer may link an incident to.
 *
 * Incidents are often noticed or remembered after the carer has left (a bruise seen on the
 * next visit, a fall the person mentions later), so a finished visit can still be chosen.
 * The office decides how far back:
 *
 * - IN_PROGRESS: only visits that are still open (the behaviour before IN1).
 * - TODAY: open visits plus any of today's visits, finished or not (default).
 * - LAST_DAYS: open visits plus visits from the last `days` days (today included).
 *
 * An open visit can always be chosen. A carer can always report "not during a visit",
 * whatever the setting, so no incident is ever blocked: only its link to a visit is.
 *
 * The office sets it in Settings › Care policies (RC14, `INCIDENT_VISIT_LOOKBACK`);
 * with nothing set, the default below applies.
 */
export type IncidentVisitLookbackMode = 'IN_PROGRESS' | 'TODAY' | 'LAST_DAYS';

export type IncidentVisitLookback = {
  mode: IncidentVisitLookbackMode;
  /** Days back, today included; used by LAST_DAYS only. */
  days: number;
};

export const DEFAULT_INCIDENT_VISIT_LOOKBACK: IncidentVisitLookback = {
  mode: 'TODAY',
  days: 7,
};

/** The D21 default, used only when the care policy service (RC14) is not available. */
export function resolveIncidentVisitLookback(): IncidentVisitLookback {
  return DEFAULT_INCIDENT_VISIT_LOOKBACK;
}

function shiftYmd(ymd: string, days: number): string {
  const [y, m, d] = ymd.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + days));
  return t.toISOString().slice(0, 10);
}

/**
 * The earliest organisation day (YYYY-MM-DD) whose finished visits may be linked, or null
 * when finished visits may not be linked at all.
 */
export function earliestLinkableDay(
  policy: IncidentVisitLookback,
  todayYmd: string,
): string | null {
  switch (policy.mode) {
    case 'IN_PROGRESS':
      return null;
    case 'TODAY':
      return todayYmd;
    case 'LAST_DAYS':
      return shiftYmd(todayYmd, -(Math.max(1, Math.floor(policy.days)) - 1));
  }
}

/** True when an incident may be linked to this visit under the policy. */
export function canLinkIncidentToVisit(input: {
  jobStatus: string | null | undefined;
  /** Organisation day of the visit's planned start. */
  visitDayYmd: string;
  todayYmd: string;
  policy: IncidentVisitLookback;
}): boolean {
  if (!isTerminalJobStatus(input.jobStatus)) return true;
  const earliest = earliestLinkableDay(input.policy, input.todayYmd);
  return (
    earliest != null &&
    input.visitDayYmd >= earliest &&
    input.visitDayYmd <= input.todayYmd
  );
}

/** Words for the carer when a visit is outside the window. */
export function incidentLookbackRefusal(policy: IncidentVisitLookback): string {
  const window =
    policy.mode === 'IN_PROGRESS'
      ? 'visits that are still in progress'
      : policy.mode === 'TODAY'
        ? "today's visits"
        : `visits from the last ${policy.days} days`;
  return (
    `Incidents can be linked to ${window}. ` +
    'Report it as "Not during a visit" and say which visit it was.'
  );
}
