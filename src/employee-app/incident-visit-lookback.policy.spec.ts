import {
  canLinkIncidentToVisit,
  DEFAULT_INCIDENT_VISIT_LOOKBACK,
  earliestLinkableDay,
  incidentLookbackRefusal,
  type IncidentVisitLookback,
} from './incident-visit-lookback.policy';

const today = '2026-12-09';
const link = (
  jobStatus: string,
  visitDayYmd: string,
  policy: IncidentVisitLookback,
) =>
  canLinkIncidentToVisit({ jobStatus, visitDayYmd, todayYmd: today, policy });

describe('INCIDENT_VISIT_LOOKBACK (IN1)', () => {
  it('defaults to today (open visits plus any of today)', () => {
    expect(DEFAULT_INCIDENT_VISIT_LOOKBACK.mode).toBe('TODAY');
    const p = DEFAULT_INCIDENT_VISIT_LOOKBACK;
    expect(link('COMPLETED', today, p)).toBe(true);
    expect(link('NOT_DELIVERED', today, p)).toBe(true);
    expect(link('COMPLETED', '2026-12-08', p)).toBe(false);
  });

  it('always allows a visit that is still open, whatever the day', () => {
    const p: IncidentVisitLookback = { mode: 'IN_PROGRESS', days: 7 };
    expect(link('IN_PROGRESS', '2026-12-08', p)).toBe(true);
    expect(link('SCHEDULED', today, p)).toBe(true);
    expect(link('COMPLETED', today, p)).toBe(false);
    expect(earliestLinkableDay(p, today)).toBeNull();
  });

  it('LAST_DAYS counts today as the first day', () => {
    const p: IncidentVisitLookback = { mode: 'LAST_DAYS', days: 7 };
    expect(earliestLinkableDay(p, today)).toBe('2026-12-03');
    expect(link('COMPLETED', '2026-12-03', p)).toBe(true);
    expect(link('COMPLETED', '2026-12-02', p)).toBe(false);
    expect(
      earliestLinkableDay({ mode: 'LAST_DAYS', days: 1 }, '2026-03-01'),
    ).toBe('2026-03-01');
    expect(
      earliestLinkableDay({ mode: 'LAST_DAYS', days: 2 }, '2026-03-01'),
    ).toBe('2026-02-28');
  });

  it('tells the carer how to report it instead', () => {
    expect(incidentLookbackRefusal(DEFAULT_INCIDENT_VISIT_LOOKBACK)).toContain(
      "today's visits",
    );
    expect(incidentLookbackRefusal({ mode: 'LAST_DAYS', days: 3 })).toContain(
      'last 3 days',
    );
    expect(incidentLookbackRefusal({ mode: 'IN_PROGRESS', days: 1 })).toContain(
      'Not during a visit',
    );
  });
});
