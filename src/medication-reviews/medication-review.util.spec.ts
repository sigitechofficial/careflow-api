import { medicationReviewStatus, resolveReviewDates } from './medication-review.util';

const now = new Date('2026-12-09T12:00:00Z');

describe('medication review dates (JRY-146)', () => {
  it('refuses a past next review, and one before the review', () => {
    expect(() => resolveReviewDates('2026-11-20', '2026-12-01', 180, now)).toThrow('must be in the future');
    expect(() => resolveReviewDates('2026-12-09', '2026-12-09', 180, now)).toThrow('after the review date');
    expect(() => resolveReviewDates('2026-12-10', undefined, 180, now)).toThrow('cannot be dated in the future');
  });

  it('defaults the next review to the review date plus the interval', () => {
    expect(resolveReviewDates('2026-12-09', undefined, 180, now).nextReviewDate.toISOString().slice(0, 10)).toBe('2027-06-07');
    expect(resolveReviewDates('2026-12-01', '2027-03-01', 180, now).nextReviewDate.toISOString().slice(0, 10)).toBe('2027-03-01');
  });

  it('reports due soon and overdue', () => {
    expect(medicationReviewStatus(new Date('2026-12-20'), 30, now)).toBe('due_soon');
    expect(medicationReviewStatus(new Date('2027-03-01'), 30, now)).toBe('ok');
    expect(medicationReviewStatus(new Date('2026-12-01'), 30, now)).toBe('overdue');
    expect(medicationReviewStatus(null, 30, now)).toBe('none');
  });
});
