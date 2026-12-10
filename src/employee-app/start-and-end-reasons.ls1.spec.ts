import { timingReasonSides } from '../scheduling/visit-delivery-assessment.util';
import { plannedLengthLabel } from './employee-app-home.service';
import { EmployeeAppVisitsService } from './employee-app-visits.service';

/** LS1 (run 31) and UI2-S. */
describe('timingReasonSides (LS1)', () => {
  it('a late start and a short visit need both reasons, end first', () => {
    expect(
      timingReasonSides({
        durationExceptions: ['ACTUAL_SHORT_VISIT'],
        timingStatus: 'LATE_START',
      }),
    ).toEqual([
      { part: 'END', side: 'early' },
      { part: 'START', side: 'late' },
    ]);
    expect(
      timingReasonSides({ durationExceptions: [], timingStatus: 'ON_TIME' }),
    ).toEqual([]);
  });
});

type ArrivalFn = (
  metadata: unknown,
  employeeId: string,
  dto: Record<string, unknown>,
  timing: {
    durationExceptions: string[];
    timingStatus: string;
    requiresReason: boolean;
  } | null,
) => Promise<{
  code: string | null;
  notes: string | null;
  side: string;
} | null>;

function build(
  checkIns: Record<string, unknown>,
  catalogue: Array<{ label: string; requiresNotes: boolean }>,
) {
  const svc = Object.create(
    EmployeeAppVisitsService.prototype,
  ) as EmployeeAppVisitsService;
  Object.assign(svc, {
    prisma: {
      visitClockInArrivalReasonCatalog: {
        findMany: jest.fn().mockResolvedValue(catalogue),
      },
    },
  });
  const fn = (
    svc as unknown as { arrivalReasonAtClockOut: ArrivalFn }
  ).arrivalReasonAtClockOut.bind(svc);
  const metadata = { employeeApp: { checkIns } };
  return (dto: Record<string, unknown>) =>
    fn(metadata, 'e1', dto, {
      durationExceptions: ['ACTUAL_SHORT_VISIT'],
      timingStatus: 'LATE_START',
      requiresReason: true,
    });
}

describe('arrival reason at clock-out (LS1)', () => {
  const catalogue = [{ label: 'Traffic', requiresNotes: false }];

  it('no arrival reason on file and none sent: TIMING_REASON_REQUIRED for the START', async () => {
    await expect(build({}, catalogue)({})).rejects.toMatchObject({
      response: { code: 'TIMING_REASON_REQUIRED', part: 'START', side: 'late' },
    });
  });

  it('a catalogue reason sent at clock-out is accepted and returned to store', async () => {
    await expect(
      build({}, catalogue)({ arrivalReasonCode: 'Traffic' }),
    ).resolves.toEqual({
      code: 'Traffic',
      notes: null,
      side: 'late',
    });
  });

  it('a reason not in the catalogue is refused', async () => {
    await expect(
      build({}, catalogue)({ arrivalReasonCode: 'Overslept' }),
    ).rejects.toMatchObject({
      response: { code: 'INVALID_TIMING_REASON' },
    });
  });

  it('nothing is needed when the reason was given at clock-in', async () => {
    await expect(
      build({ e1: { timingExceptionReasonCode: 'Traffic' } }, catalogue)({}),
    ).resolves.toBeNull();
  });
});

describe('plannedLengthLabel (UI2-S)', () => {
  it('reads as a length, never raw elapsed minutes', () => {
    const at = (hm: string) => `2026-12-10T${hm}:00.000Z`;
    expect(plannedLengthLabel(at('10:00'), at('10:45'))).toBe('45 min');
    expect(plannedLengthLabel(at('10:00'), at('11:00'))).toBe('1 hour');
    expect(plannedLengthLabel(at('10:00'), at('11:30'))).toBe('1 h 30 min');
    expect(plannedLengthLabel(null, at('11:30'))).toBeNull();
  });
});
