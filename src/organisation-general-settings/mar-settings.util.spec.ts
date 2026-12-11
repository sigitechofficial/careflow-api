import {
  DEFAULT_MAR_SETTINGS,
  marDoseOutsideWindow,
  marDoseWindowForMedicine,
  parseMarSettings,
} from './mar-settings.util';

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

describe('marDoseOutsideWindow: pack admin rules (time-critical follow-up)', () => {
  const settings = parseMarSettings({ marDoseWindowMode: 'REASON', marDoseWindowMinutes: 60, marRequireCheckIn: false });
  it('a medicine made time-critical by its pack uses the pack tolerance, as the MAR row does', () => {
    expect(
      marDoseOutsideWindow({
        minutesFromDue: 20,
        timeCritical: false,
        medicineToleranceMinutes: null,
        adminRules: { timeCritical: true, timeToleranceMinutes: 15 },
        settings,
      }),
    ).toEqual({ outside: true, toleranceMinutes: 15 });
  });
  it('a pack marked time-critical with no tolerance uses 30 minutes, not the organisation window', () => {
    expect(
      marDoseOutsideWindow({
        minutesFromDue: 40,
        timeCritical: false,
        medicineToleranceMinutes: null,
        adminRules: { timeCritical: true },
        settings,
      }),
    ).toEqual({ outside: true, toleranceMinutes: 30 });
  });
});

describe('marDoseWindowForMedicine (run 25, MD11)', () => {
  const settings = parseMarSettings({ marDoseWindowMode: 'REASON', marDoseWindowMinutes: 60, marRequireCheckIn: false });
  it('a time-critical medicine with a 15-minute tolerance gets ±15 (read and save share this), not 30', () => {
    const levodopa = { timeCritical: true, timeToleranceMinutes: 15, medicationPack: null };
    expect(marDoseWindowForMedicine(levodopa, 0, settings).toleranceMinutes).toBe(15);
    expect(marDoseWindowForMedicine(levodopa, 20, settings).outside).toBe(true);
  });
  it('the medicine tolerance wins over the pack tolerance; a medicine with none uses the pack', () => {
    const pack = { adminRules: { timeCritical: true, timeToleranceMinutes: 45 } };
    expect(marDoseWindowForMedicine({ timeCritical: true, timeToleranceMinutes: 15, medicationPack: pack }, 0, settings).toleranceMinutes).toBe(15);
    expect(marDoseWindowForMedicine({ timeCritical: false, timeToleranceMinutes: null, medicationPack: pack }, 0, settings).toleranceMinutes).toBe(45);
  });
});
