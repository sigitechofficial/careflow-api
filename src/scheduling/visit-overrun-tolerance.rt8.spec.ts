import { assessVisitDelivery } from './visit-delivery-assessment.util';

/** RT8 (run 28): overrun and short visit follow the ECM thresholds, so a reason is asked for when the office sees one. */
const at = (hm: string) => `2026-12-09T${hm}:00.000Z`;
const base = {
  jobStatus: 'COMPLETED',
  visitStatus: 'COMPLETED',
  allocatedCarers: 1,
  requiredCarers: 1,
  plannedStartIso: at('21:00'),
  plannedEndIso: at('22:00'),
  actualStartIso: at('21:02'),
  now: new Date(at('23:00')),
};

describe('overrun and short visit use the ECM thresholds (RT8)', () => {
  it('the run 28 visit (21:02–22:10, 8 min over) needs no reason: within the 15-minute long-visit tolerance', () => {
    const a = assessVisitDelivery({ ...base, actualEndIso: at('22:10') });
    expect(a.durationExceptions).not.toContain('OVERRUN');
    expect(a.requiresExceptionReason).toBe(false);
  });

  it('more than 15 minutes over is an overrun and needs a reason', () => {
    const a = assessVisitDelivery({ ...base, actualEndIso: at('22:20') });
    expect(a.durationExceptions).toContain('OVERRUN');
    expect(a.requiresExceptionReason).toBe(true);
  });

  it('the organisation’s long-visit tolerance is used when given', () => {
    const tight = {
      shortVisitToleranceMinutes: 5,
      shortVisitTolerancePercent: 10,
      longVisitToleranceMinutes: 5,
      excessiveOverrunMinutes: 45,
    };
    expect(
      assessVisitDelivery({
        ...base,
        actualEndIso: at('22:10'),
        durationTolerances: tight,
      }).durationExceptions,
    ).toContain('OVERRUN');
  });

  it('a short visit follows ECM: under by more than max(5 min, 10%)', () => {
    expect(
      assessVisitDelivery({ ...base, actualEndIso: at('21:58') })
        .durationExceptions,
    ).not.toContain('ACTUAL_SHORT_VISIT');
    expect(
      assessVisitDelivery({
        ...base,
        actualStartIso: at('21:00'),
        actualEndIso: at('21:45'),
      }).durationExceptions,
    ).toContain('ACTUAL_SHORT_VISIT');
  });
});
