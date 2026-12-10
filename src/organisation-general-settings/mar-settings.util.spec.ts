import { DEFAULT_MAR_SETTINGS, marDoseOutsideWindow, parseMarSettings } from './mar-settings.util';

describe('parseMarSettings', () => {
  it('defaults to the safe rules: clock-in required, reason outside a 60-minute window', () => {
    expect(parseMarSettings(null)).toEqual({ requireCheckIn: true, windowMode: 'REASON', windowMinutes: 60 });
    expect(parseMarSettings({})).toEqual(DEFAULT_MAR_SETTINGS);
  });

  it('reads stored values and ignores invalid ones', () => {
    expect(parseMarSettings({ marRequireCheckIn: false, marDoseWindowMode: 'BLOCK', marDoseWindowMinutes: 30 })).toEqual({
      requireCheckIn: false,
      windowMode: 'BLOCK',
      windowMinutes: 30,
    });
    expect(parseMarSettings({ marDoseWindowMode: 'NONSENSE', marDoseWindowMinutes: 2 })).toMatchObject({
      windowMode: 'REASON',
      windowMinutes: 60,
    });
  });
});

describe('marDoseOutsideWindow', () => {
  const settings = { ...DEFAULT_MAR_SETTINGS, windowMinutes: 60 };

  it('uses the organisation window for a medicine that is not time-critical', () => {
    expect(marDoseOutsideWindow({ minutesFromDue: 45, timeCritical: false, medicineToleranceMinutes: 10, settings })).toEqual({
      outside: false,
      toleranceMinutes: 60,
    });
    expect(marDoseOutsideWindow({ minutesFromDue: -61, timeCritical: false, medicineToleranceMinutes: null, settings }).outside).toBe(true);
  });

  it("uses the medicine's own tolerance when it is time-critical", () => {
    expect(marDoseOutsideWindow({ minutesFromDue: 31, timeCritical: true, medicineToleranceMinutes: 30, settings })).toEqual({
      outside: true,
      toleranceMinutes: 30,
    });
    expect(marDoseOutsideWindow({ minutesFromDue: 20, timeCritical: true, medicineToleranceMinutes: null, settings }).outside).toBe(false);
  });
});
