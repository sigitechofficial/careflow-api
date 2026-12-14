import {
  formatUkDateInZone,
  formatUkDateTimeInZone,
  formatUkDayMonthInZone,
  yearInTimeZone,
} from './uk-date-label.util';
import { exportChartTodayDay, formatUkDate } from '../../medication-charts/medication-mar-export-shared.util';
import { buildPatchRotationWarning } from '../../body-map/body-map-patch-safety.util';
import { awarenessProblem } from '../../cqc-notifications/cqc-notification-types.util';
import { answersFromNote } from '../../cqc-evidence/cqc-survey-metrics.util';
import { mapCapacityDecision } from '../../employee-app/employee-app-client-detail.service';

/**
 * RC17 / PY1: a printed date or time is the organisation's, never the server's. Every check
 * here uses instants only, so the result is the same whatever TZ the test process runs in
 * (run with TZ=Asia/Karachi to reproduce the reported case).
 */
describe('organisation time zone labels (RC17)', () => {
  const london = 'Europe/London';
  // 20:00 London on 9 Dec (GMT) is 01:00 on 10 Dec in Karachi.
  const eveningGmt = new Date('2026-12-09T20:00:00.000Z');
  // 23:30 UTC on 4 Aug is 00:30 on 5 Aug in London (BST).
  const lateBst = new Date('2026-08-04T23:30:00.000Z');

  it('dates an evening visit by the organisation day (PY1)', () => {
    expect(formatUkDateInZone(eveningGmt, london)).toBe('9 Dec 2026');
    expect(formatUkDateTimeInZone(eveningGmt, london)).toBe('9 Dec 2026, 20:00');
    expect(formatUkDateInZone(eveningGmt, 'Asia/Karachi')).toBe('10 Dec 2026');
  });

  it('follows summer time', () => {
    expect(formatUkDateTimeInZone(lateBst, london)).toBe('5 Aug 2026, 00:30');
    expect(formatUkDayMonthInZone(lateBst, london)).toBe('5 Aug');
  });

  it('runs yearly reference numbers on the organisation year', () => {
    const newYearLondon = new Date('2026-12-31T23:30:00.000Z');
    expect(yearInTimeZone(newYearLondon, london)).toBe(2026);
    expect(yearInTimeZone(newYearLondon, 'Asia/Karachi')).toBe(2027);
  });

  it('MAR: today column and date of birth', () => {
    expect(exportChartTodayDay('2026-12', london, eveningGmt)).toBe(9);
    expect(exportChartTodayDay('2026-11', london, eveningGmt)).toBeNull();
    // A date of birth stored as UTC midnight stays on its day.
    expect(formatUkDate('1940-03-01T00:00:00.000Z')).toBe('01/03/1940');
  });

  it('body map patch rotation names the day the patch went on', () => {
    const warning = buildPatchRotationWarning(
      {
        recordId: 'r1',
        medicineName: 'Buprenorphine patch',
        bodyPart: 'Left upper arm',
        bodyView: 'FRONT',
        x: 0,
        y: 0,
        appliedAt: eveningGmt.toISOString(),
      },
      10,
      london,
    );
    expect(warning).toContain('9 Dec 2026');
  });

  it('CQC texts use the zone they are given', () => {
    const now = new Date('2026-12-12T12:00:00.000Z');
    expect(awarenessProblem(new Date('2026-12-11T09:00:00Z'), eveningGmt, now, london)).toContain(
      '9 Dec 2026, 20:00',
    );
    expect(answersFromNote(eveningGmt, 'Asia/Karachi')).toContain('10 December 2026');
  });

  it('carer client detail: assessed date is the organisation day', () => {
    const decision = mapCapacityDecision(
      { title: 'Consent to care (Abeeha)', hasCapacity: true },
      0,
      { completedAt: eveningGmt, completedBy: null },
      london,
    );
    expect(decision?.assessedLabel).toBe('Assessed 9 Dec 2026');
  });
});
