/**
 * RP-14: the weekly hours an accepted quote agreed, as the care package's weekly contracted hours.
 * One figure for conversion (the draft package and DOM Care hours) and for activation (the check that
 * the package does not go above what was agreed): the quote's weekly coverage, or, on a "total
 * amount" quote that prices no minutes, the visits' own minutes. Fortnightly and four-weekly visits
 * count by their weekly average; one-off visits are not weekly hours.
 */
export type QuotedPattern = {
  durationMinutes: number;
  frequency: 'WEEKLY' | 'FORTNIGHTLY' | 'FOUR_WEEKLY' | 'ONE_OFF' | string;
  daysOfWeek: number[];
};

const PER_WEEK: Record<string, number> = { WEEKLY: 1, FORTNIGHTLY: 0.5, FOUR_WEEKLY: 0.25, ONE_OFF: 0 };

export function quotedWeeklyMinutes(v: { weeklyCoverageMinutes: number | null; patterns: QuotedPattern[] }): number {
  if (v.weeklyCoverageMinutes) return v.weeklyCoverageMinutes;
  return v.patterns.reduce((sum, p) => sum + p.durationMinutes * p.daysOfWeek.length * (PER_WEEK[p.frequency] ?? 1), 0);
}

export const round2 = (n: number) => Math.round(n * 100) / 100;

export function quotedWeeklyHours(v: { weeklyCoverageMinutes: number | null; patterns: QuotedPattern[] }): number {
  return round2(quotedWeeklyMinutes(v) / 60);
}

/** Hours above the quote, given the plan's weekly contracted hours (null when within it). */
export function hoursAboveQuote(planHours: number, quotedHours: number): number | null {
  const over = round2(planHours - quotedHours);
  return over > 0.009 ? over : null;
}
