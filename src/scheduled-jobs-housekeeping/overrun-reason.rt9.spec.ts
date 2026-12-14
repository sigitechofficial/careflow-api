import {
  assessVisitDelivery,
  timingReasonMessage,
} from '../scheduling/visit-delivery-assessment.util';

/** RT9 (run 29): the overrun check follows the RT8 rule, and refusals read for carers. */
const at = (hm: string) => `2026-12-09T${hm}:00.000Z`;
const base = {
  jobStatus: 'COMPLETED',
  visitStatus: 'COMPLETED',
  allocatedCarers: 1,
  requiredCarers: 1,
  plannedStartIso: at('22:30'),
  plannedEndIso: at('23:30'),
  actualStartIso: at('22:32'),
  now: new Date(at('23:59')),
};

describe('overrun reason (RT9)', () => {
  it('the run 29 visit (22:32–23:40, 68 of 60 min) is not an overrun that needs a reason', () => {
    const a = assessVisitDelivery({ ...base, actualEndIso: at('23:40') });
    expect(a.durationExceptions).not.toContain('OVERRUN');
    expect(a.requiresExceptionReason).toBe(false);
  });

  it('past the tolerance the refusal reads for carers', () => {
    const a = assessVisitDelivery({ ...base, actualEndIso: at('23:50') });
    expect(a.durationExceptions).toContain('OVERRUN');
    expect(timingReasonMessage(a)).toBe(
      'This visit ran 18 minutes over the planned 60. Choose a reason for the late clock-out.',
    );
  });

  it('a late start and a short visit read for carers', () => {
    const late = assessVisitDelivery({
      ...base,
      actualStartIso: at('23:00'),
      actualEndIso: at('23:58'),
    });
    expect(timingReasonMessage(late)).toMatch(
      /^The visit started 30 minutes late\. Choose a reason for the late arrival\.$/,
    );
    const short = assessVisitDelivery({
      ...base,
      actualStartIso: at('22:30'),
      actualEndIso: at('23:00'),
    });
    expect(timingReasonMessage(short)).toBe(
      'This visit lasted 30 minutes of the planned 60. Choose a reason for the early clock-out.',
    );
  });
});
