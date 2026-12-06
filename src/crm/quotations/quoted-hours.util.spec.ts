import { hoursAboveQuote, quotedWeeklyHours } from './quoted-hours.util';

describe('RP-14 quoted weekly hours (one figure for conversion and activation)', () => {
  it('uses the quote\'s weekly coverage when it has one', () => {
    expect(quotedWeeklyHours({ weeklyCoverageMinutes: 630, patterns: [] })).toBe(10.5);
  });
  it('a total-amount quote counts its visits: fortnightly and four-weekly by their weekly average, one-offs not at all', () => {
    expect(
      quotedWeeklyHours({
        weeklyCoverageMinutes: 0,
        patterns: [
          { durationMinutes: 60, frequency: 'WEEKLY', daysOfWeek: [1, 3, 5] },
          { durationMinutes: 120, frequency: 'FORTNIGHTLY', daysOfWeek: [2] },
          { durationMinutes: 240, frequency: 'FOUR_WEEKLY', daysOfWeek: [6] },
          { durationMinutes: 300, frequency: 'ONE_OFF', daysOfWeek: [4] },
        ],
      }),
    ).toBe(5);
  });
  it('hours above the quote, or null within it (rounding allowed)', () => {
    expect(hoursAboveQuote(12, 10)).toBe(2);
    expect(hoursAboveQuote(10.004, 10)).toBeNull();
    expect(hoursAboveQuote(9, 10)).toBeNull();
  });
});
