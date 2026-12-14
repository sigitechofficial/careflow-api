import { buildVisitPlanOccurrence } from './visit-plan-generate-occurrence.util';
import {
  clampToCareStart,
  isBeforeCareStart,
  visitPlanCareStartsOn,
} from './visit-plan-care-start.util';

const d = (iso: string) => new Date(`${iso}T00:00:00Z`);

describe('A1 visit plan care start', () => {
  it('care starts on the later of the plan start and the Service Start Date', () => {
    expect(
      visitPlanCareStartsOn(d('2026-12-14'), d('2027-01-05'))
        .toISOString()
        .slice(0, 10),
    ).toBe('2027-01-05');
    expect(
      visitPlanCareStartsOn(d('2027-01-10'), d('2027-01-05'))
        .toISOString()
        .slice(0, 10),
    ).toBe('2027-01-10');
    expect(
      visitPlanCareStartsOn(new Date('2026-12-14T09:31:00Z'), null)
        .toISOString()
        .slice(0, 10),
    ).toBe('2026-12-14');
    expect(isBeforeCareStart(d('2027-01-04'), d('2027-01-05'))).toBe(true);
    expect(isBeforeCareStart(d('2027-01-05'), d('2027-01-05'))).toBe(false);
    expect(
      clampToCareStart(d('2026-12-14'), d('2027-01-05'))
        .toISOString()
        .slice(0, 10),
    ).toBe('2027-01-05');
  });

  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- partial Prisma slot fixture
  const slot: any = {
    id: 's1',
    slotCode: 'MORNING',
    isEnabled: true,
    slotKind: 'RECURRING',
    daysOfWeek: [0, 1, 2, 3, 4, 5, 6],
    scheduleFrequency: 'WEEKLY',
    repeatEvery: 1,
    plannedStartTime: '08:00',
    plannedEndTime: '08:30',
    durationMinutes: 30,
    requiredCarers: 1,
    slotEffectiveFrom: null,
    slotEffectiveTo: null,
    oneOffDate: null,
    carerAssignments: [],
    exceptions: [],
  };

  it('no visit before the plan start, even with backfill', () => {
    expect(
      buildVisitPlanOccurrence(slot, d('2027-01-04'), d('2027-01-05'), null, {
        extendBeforeEffectiveFromDays: 14,
      }),
    ).toBeNull();
    expect(
      buildVisitPlanOccurrence(slot, d('2027-01-05'), d('2027-01-05'), null),
    ).not.toBeNull();
  });

  it('no visit before the Service Start Date when the plan started earlier', () => {
    expect(
      buildVisitPlanOccurrence(slot, d('2026-12-20'), d('2026-12-14'), null, {
        serviceStartDate: d('2027-01-05'),
      }),
    ).toBeNull();
    expect(
      buildVisitPlanOccurrence(slot, d('2027-01-05'), d('2026-12-14'), null, {
        serviceStartDate: d('2027-01-05'),
      }),
    ).not.toBeNull();
  });

  it('an extra visit before care starts is not made either', () => {
    const withExtra = {
      ...slot,
      exceptions: [{ exceptionDate: d('2026-12-20'), exceptionType: 'EXTRA' }],
    };
    expect(
      buildVisitPlanOccurrence(
        withExtra,
        d('2026-12-20'),
        d('2027-01-05'),
        null,
      ),
    ).toBeNull();
  });
});
