import { EmployeeAppVisitsService } from './employee-app-visits.service';

/** LS1: clock-out-check lists each section the carer must answer, with its reasons and field. */
type Section = {
  part: string;
  side: string;
  sendAs: { code: string };
  reasons: Array<{ code: string; label: string }>;
};
type Check = (
  e: string,
  j: string,
  end?: string,
) => Promise<{ data: { reasonsNeeded: Section[] } }>;

function build(checkInReason: string | null) {
  const checkIn = new Date('2026-12-10T10:35:00.000Z');
  const svc = Object.create(
    EmployeeAppVisitsService.prototype,
  ) as EmployeeAppVisitsService;
  const metadata = checkInReason
    ? {
        employeeApp: {
          checkIns: { e1: { timingExceptionReasonCode: checkInReason } },
        },
      }
    : {};
  Object.assign(svc, {
    loadJobForEmployee: jest.fn().mockResolvedValue({
      job: {
        allocations: [{ employeeId: 'e1', actualStartDateTime: checkIn }],
        metadata,
      },
      primaryVisit: { actualStartDateTime: checkIn },
      timeZone: 'Europe/London',
    }),
    housekeeping: {
      previewClockOutTiming: jest.fn().mockResolvedValue({
        requiresReason: true,
        timingStatus: 'LATE_START',
        durationExceptions: ['ACTUAL_SHORT_VISIT'],
      }),
    },
    prisma: {
      visitClockOutEndReasonCatalog: {
        findMany: jest
          .fn()
          .mockResolvedValue([{ label: 'Client asked', requiresNotes: false }]),
      },
    },
    getClockInArrivalReasons: jest.fn().mockResolvedValue({
      earlyArrivalReasons: [],
      lateArrivalReasons: [
        { label: 'Traffic', requiresNotes: false, enabled: true, sortOrder: 1 },
      ],
    }),
  });
  return (
    svc as unknown as { clockOutTimingCheck: Check }
  ).clockOutTimingCheck.bind(svc);
}

describe('clock-out-check reasonsNeeded (LS1)', () => {
  it('a late start with a short visit needs the end and the arrival section', async () => {
    const { data } = await build(null)('e1', 'j1', '2026-12-10T11:00:00.000Z');
    expect(
      data.reasonsNeeded.map((s) => [
        s.part,
        s.side,
        s.sendAs.code,
        s.reasons.map((r) => r.code),
      ]),
    ).toEqual([
      ['END', 'early', 'timingExceptionReasonCode', ['Client asked']],
      ['START', 'late', 'arrivalReasonCode', ['Traffic']],
    ]);
  });

  it('an arrival reason given at clock-in leaves only the end section', async () => {
    const { data } = await build('Traffic')(
      'e1',
      'j1',
      '2026-12-10T11:00:00.000Z',
    );
    expect(data.reasonsNeeded.map((s) => s.part)).toEqual(['END']);
  });
});
