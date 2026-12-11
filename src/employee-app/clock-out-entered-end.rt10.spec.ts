import { resolveTrustedCompletionTimes } from '../visit-attendance/visit-time-trust.util';
import { EmployeeAppVisitsService } from './employee-app-visits.service';

/** RT10 (run 30): a finish the carer enters for a visit left open from an earlier day is kept. */
describe('carer-entered finish on a carried-over visit (RT10)', () => {
  const checkIn = new Date('2026-12-09T08:02:00.000Z');
  const picked = '2026-12-09T09:08:00.000Z';
  const received = new Date('2026-12-10T15:12:00.000Z');

  it('a finish 30 hours old is kept as the carer entered it and held for office review', () => {
    const t = resolveTrustedCompletionTimes({
      serverNow: received,
      serverCheckInAt: checkIn,
      reportedEnd: picked,
    });
    expect(t.end.toISOString()).toBe(picked);
    expect(t.endSource).toBe('CARER_REPORTED');
    expect(t.needsReview).toBe(true);
    expect(t.reviewReasons[0]).toMatch(
      /entered by the carer 30.1 hours before/,
    );
  });

  it('a finish not after clock-in is refused with END_BEFORE_CLOCK_IN', () => {
    const svc = Object.create(
      EmployeeAppVisitsService.prototype,
    ) as EmployeeAppVisitsService;
    const guard = (
      svc as unknown as { assertEndAfterClockIn: (...a: unknown[]) => void }
    ).assertEndAfterClockIn.bind(svc);
    const ctx = {
      job: {
        allocations: [{ employeeId: 'e1', actualStartDateTime: checkIn }],
      },
      primaryVisit: { actualStartDateTime: checkIn },
      timeZone: 'Europe/London',
    };
    let code: unknown;
    try {
      guard(ctx, 'e1', '2026-12-09T08:00:00.000Z');
    } catch (e) {
      code = (e as { response?: { code?: string } }).response?.code;
    }
    expect(code).toBe('END_BEFORE_CLOCK_IN');
    expect(() => guard(ctx, 'e1', picked)).not.toThrow();
  });
});
