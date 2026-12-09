import {
  VISIT_RESET_WINDOW_HOURS_DEFAULT,
  clampVisitResetWindowHours,
  visitResetPolicyFromRow,
} from './visit-reset-settings.util';

describe('JRY-183 visit reset settings', () => {
  it('defaults to on with a 72-hour window when never saved', () => {
    expect(visitResetPolicyFromRow(null)).toEqual({ enabled: true, windowHours: VISIT_RESET_WINDOW_HOURS_DEFAULT });
    expect(VISIT_RESET_WINDOW_HOURS_DEFAULT).toBe(72);
  });

  it('reads the saved switch and keeps the window between 1 hour and 30 days', () => {
    expect(visitResetPolicyFromRow({ domVisitResetEnabled: false, domVisitResetWindowHours: 24 })).toEqual({ enabled: false, windowHours: 24 });
    expect(clampVisitResetWindowHours(0)).toBe(1);
    expect(clampVisitResetWindowHours(10_000)).toBe(720);
    expect(clampVisitResetWindowHours(Number.NaN)).toBe(72);
  });
});
