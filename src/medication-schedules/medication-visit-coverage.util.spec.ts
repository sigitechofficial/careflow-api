import { VisitPlanScheduleFrequency as F } from '@prisma/client';
import { assessDoseCoverage, describeUncovered, doseOnAVisit, uncoveredDoses } from './medication-visit-coverage.util';

const everyDay = [0, 1, 2, 3, 4, 5, 6];
const slot = (code: string, start: string, end: string, days = everyDay, extra: Partial<{ isEnabled: boolean; scheduleFrequency: F }> = {}) => ({
  slotCode: code,
  daysOfWeek: days,
  plannedStartTime: start,
  plannedEndTime: end,
  scheduleFrequency: F.DAILY,
  isEnabled: true,
  ...extra,
});

describe('assessDoseCoverage (JRY-144)', () => {
  const plan = [slot('MORNING', '10:00', '10:45'), slot('TEA', '19:30', '20:00')];

  it('reports the 08:00 / 18:00 default times as covered by no visit when visits are at 10:00 and 19:30', () => {
    const cov = assessDoseCoverage([{ dueTime: '08:00' }, { dueTime: '18:00' }], plan);
    expect(uncoveredDoses(cov)).toHaveLength(2);
    expect(describeUncovered(cov)).toBe('08:00 (every day); 18:00 (every day)');
  });

  it('attaches doses inside a visit window, edges included', () => {
    const cov = assessDoseCoverage([{ dueTime: '10:00' }, { dueTime: '20:00' }], plan);
    expect(uncoveredDoses(cov)).toEqual([]);
    expect(cov[0].coveredBy[0]).toMatchObject({ slotCode: 'MORNING', startHm: '10:00', endHm: '10:45' });
  });

  it('finds the days a visit does not run', () => {
    const weekdaysOnly = [slot('MORNING', '10:00', '10:45', [1, 2, 3, 4, 5])];
    const cov = assessDoseCoverage([{ dueTime: '10:15' }], weekdaysOnly);
    expect(cov[0].uncoveredDays).toEqual(['SUNDAY', 'SATURDAY']);
    expect(describeUncovered(cov)).toBe('10:15 (Sunday, Saturday)');
  });

  it("checks a weekly dose only on its own days", () => {
    const weekdaysOnly = [slot('MORNING', '10:00', '10:45', [1, 2, 3, 4, 5])];
    expect(uncoveredDoses(assessDoseCoverage([{ dueTime: '10:15', daysOfWeek: ['MONDAY', 'THURSDAY'] }], weekdaysOnly))).toEqual([]);
  });

  it('ignores disabled and monthly slots, and covers overnight windows', () => {
    const slots = [
      slot('OFF', '08:00', '08:30', everyDay, { isEnabled: false }),
      slot('MONTHLY', '08:00', '08:30', everyDay, { scheduleFrequency: F.MONTHLY }),
      slot('NIGHT', '22:00', '07:00'),
    ];
    const cov = assessDoseCoverage([{ dueTime: '08:15' }, { dueTime: '06:00' }], slots);
    expect(cov[0].uncoveredDays).toHaveLength(7);
    expect(cov[1].uncoveredDays).toEqual([]);
  });
});

describe('doseOnAVisit', () => {
  it('matches a day’s real visit windows', () => {
    expect(doseOnAVisit('10:15', [{ startHm: '10:00', endHm: '10:45' }])).toBe(true);
    expect(doseOnAVisit('08:00', [{ startHm: '10:00', endHm: '10:45' }])).toBe(false);
    expect(doseOnAVisit('08:00', [])).toBe(false);
    expect(doseOnAVisit(null, [{ startHm: '00:00', endHm: '23:59' }])).toBe(false);
  });
});
