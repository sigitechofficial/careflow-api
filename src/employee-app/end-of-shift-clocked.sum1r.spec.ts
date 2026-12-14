import {
  buildEndOfShiftSubtitle,
  carerClockedMinutes,
} from './employee-app-home.service';

/** SUM1-R: Home shows time actually clocked, and planned time only as planned. */
describe('SUM1-R end of shift clocked time', () => {
  const at = (hm: string) => new Date(`2026-12-10T${hm}:00Z`);

  it('counts a finished visit from clock-in to clock-out', () => {
    expect(
      carerClockedMinutes({
        start: at('09:00'),
        end: at('09:39'),
        stillClockedIn: false,
        now: at('12:00'),
      }),
    ).toBe(39);
  });

  it('counts the open visit up to now, and nothing before clock-in', () => {
    expect(
      carerClockedMinutes({
        start: at('11:30'),
        end: null,
        stillClockedIn: true,
        now: at('12:00'),
      }),
    ).toBe(30);
    expect(
      carerClockedMinutes({
        start: null,
        end: null,
        stillClockedIn: false,
        now: at('12:00'),
      }),
    ).toBeNull();
  });

  it('subtitle leads with clocked time and names planned time and the pay basis', () => {
    expect(buildEndOfShiftSubtitle(156, 470, 98.5, 3)).toBe(
      '2h 36m clocked · 7h 50m planned · £98.50 est. pay (planned time) · 3 outstanding',
    );
    expect(buildEndOfShiftSubtitle(null, 470, null, 5)).toBe(
      '7h 50m planned · 5 outstanding',
    );
  });
});
