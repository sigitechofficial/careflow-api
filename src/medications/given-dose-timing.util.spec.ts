import {
  classifyGivenDose,
  type GivenDoseForTiming,
} from './given-dose-timing.util';
import { DEFAULT_MAR_SETTINGS } from '../organisation-general-settings/mar-settings.util';

const settings = { ...DEFAULT_MAR_SETTINGS, windowMinutes: 60 };
const tz = 'Europe/London';

function dose(
  over: Partial<GivenDoseForTiming> & {
    medication?: Partial<GivenDoseForTiming['medication']>;
  } = {},
): GivenDoseForTiming {
  const { medication, ...rest } = over;
  return {
    isPrn: false,
    scheduledDateTime: new Date('2026-12-14T08:00:00Z'),
    actualDateTime: new Date('2026-12-14T08:00:00Z'),
    minutesFromDue: null,
    schedule: { dueTime: '08:00' },
    ...rest,
    medication: {
      timeCritical: false,
      timeToleranceMinutes: 30,
      medicationPack: null,
      ...medication,
    },
  };
}

describe('classifyGivenDose (M-1)', () => {
  it('uses the organisation window, not the 30 minutes on every medicine', () => {
    const late45 = dose({ minutesFromDue: 45 });
    expect(classifyGivenDose(late45, settings, tz).timing).toBe('ON_TIME');
    expect(
      classifyGivenDose(late45, { ...settings, windowMinutes: 30 }, tz).timing,
    ).toBe('LATE');
    expect(
      classifyGivenDose(dose({ minutesFromDue: -61 }), settings, tz).timing,
    ).toBe('EARLY');
  });

  it('holds a time-critical medicine to its own tolerance', () => {
    const d = dose({
      minutesFromDue: 20,
      medication: { timeCritical: true, timeToleranceMinutes: 15 },
    });
    expect(classifyGivenDose(d, settings, tz)).toEqual({
      timing: 'LATE',
      minutesFromDue: 20,
      toleranceMinutes: 15,
    });
  });

  it('works out an office dose from the schedule slot in the organisation timezone (summer)', () => {
    // The office saves the slot as "08:00Z"; in July 08:00 in London is 07:00Z.
    const d = dose({
      scheduledDateTime: new Date('2026-07-14T08:00:00Z'),
      actualDateTime: new Date('2026-07-14T07:05:00Z'),
    });
    expect(classifyGivenDose(d, settings, tz)).toMatchObject({
      timing: 'ON_TIME',
      minutesFromDue: 5,
    });
  });

  it('never compares a dose without a slot with the visit start', () => {
    const d = dose({
      schedule: null,
      actualDateTime: new Date('2026-12-14T12:00:00Z'),
    });
    expect(classifyGivenDose(d, settings, tz).timing).toBe('NO_DUE_TIME');
  });

  it('keeps PRN doses apart', () => {
    expect(classifyGivenDose(dose({ isPrn: true }), settings, tz).timing).toBe(
      'PRN',
    );
  });

  it('puts every given dose in exactly one group', () => {
    const all = [
      dose({ isPrn: true }),
      dose({ schedule: null }),
      dose({ minutesFromDue: 0 }),
      dose({ minutesFromDue: 500 }),
      dose({ minutesFromDue: -500 }),
      dose({ actualDateTime: null }),
    ].map((d) => classifyGivenDose(d, settings, tz).timing);
    expect(all).toEqual([
      'PRN',
      'NO_DUE_TIME',
      'ON_TIME',
      'LATE',
      'EARLY',
      'NO_DUE_TIME',
    ]);
  });
});
