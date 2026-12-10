import { carePolicyRule } from '../care-policies/care-policy.catalog';
import { resolveTrustedCompletionTimes } from '../visit-attendance/visit-time-trust.util';

/** D50 follow-up: the VW-02 review gap is the admin setting VISIT_FINISH_REVIEW_GAP_MINUTES. */
describe('VISIT_FINISH_REVIEW_GAP_MINUTES', () => {
  const now = new Date('2026-12-10T15:12:00.000Z');
  const checkIn = new Date('2026-12-10T13:00:00.000Z');
  const reportedEnd = '2026-12-10T14:12:00.000Z'; // 60 minutes before receipt

  it('is an organisation number setting, default 15 minutes, can be switched off', () => {
    const rule = carePolicyRule('VISIT_FINISH_REVIEW_GAP_MINUTES');
    expect(rule).toMatchObject({
      kind: 'number',
      group: 'PAY',
      default: 15,
      allowOff: true,
      levels: ['ORGANISATION'],
    });
    expect(rule?.parse(90)).toBe(90);
    expect(rule?.parse(null)).toBeNull();
    expect(() => rule?.parse(0)).toThrow();
  });

  it('holds for review only past the configured gap; off never holds for it', () => {
    const at = (toleranceMinutes: number) =>
      resolveTrustedCompletionTimes({
        serverNow: now,
        serverCheckInAt: checkIn,
        reportedEnd,
        toleranceMinutes,
      }).needsReview;
    expect(at(15)).toBe(true);
    expect(at(90)).toBe(false);
    expect(at(Number.POSITIVE_INFINITY)).toBe(false);
  });
});
