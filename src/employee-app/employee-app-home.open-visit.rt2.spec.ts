import { ScheduledJobStatus, ScheduledVisitStatus } from '@prisma/client';
import { EmployeeAppHomeService } from './employee-app-home.service';

/** RT2 (run 23): a visit still clocked in from an earlier day comes back on today's Home. */
type Row = Record<string, unknown>;

function allocationRow(opts: {
  jobId: string;
  start: string;
  jobStatus: ScheduledJobStatus;
  visitStatus: ScheduledVisitStatus;
  clockIn?: string;
}): Row {
  const start = new Date(opts.start);
  return {
    id: `alloc-${opts.jobId}`,
    employeeId: 'e1',
    status: 'ALLOCATED',
    actualStartDateTime: opts.clockIn ? new Date(opts.clockIn) : null,
    actualEndDateTime: null,
    scheduledStartDateTime: null,
    scheduledEndDateTime: null,
    scheduledJob: {
      id: opts.jobId,
      jobName: 'Evening',
      status: opts.jobStatus,
      serviceUserId: 'su1',
      requiredCarers: 1,
      estimatedDurationMinutes: 30,
      metadata: null,
      scheduledStartDateTime: start,
      scheduledEndDateTime: new Date(start.getTime() + 30 * 60_000),
      serviceUser: {
        id: 'su1',
        firstName: 'Harry',
        lastName: 'Abeeha',
        preferredName: null,
        careType: null,
        address: null,
      },
      visits: [
        {
          id: `v-${opts.jobId}`,
          visitName: 'Evening',
          status: opts.visitStatus,
          scheduledStartDateTime: start,
          scheduledEndDateTime: new Date(start.getTime() + 30 * 60_000),
          actualStartDateTime: opts.clockIn ? new Date(opts.clockIn) : null,
          actualEndDateTime: null,
          medicationRequired: false,
          requiredCarers: 1,
          visitPlanSlot: null,
        },
      ],
      allocations: [
        {
          id: `alloc-${opts.jobId}`,
          employeeId: 'e1',
          status: 'ALLOCATED',
          isLeadCarer: true,
          allocatedAt: start,
        },
      ],
    },
  };
}

function build(rows: Row[], policy?: 'ALLOW' | 'BLOCK') {
  const findMany = jest.fn<Promise<Row[]>, [Row]>().mockResolvedValue(rows);
  const generic = new Proxy(
    {},
    {
      get: (_t, method: string) =>
        jest
          .fn()
          .mockResolvedValue(
            method === 'findMany' || method === 'groupBy' ? [] : null,
          ),
    },
  );
  const prisma = new Proxy(
    { jobAllocation: { findMany } },
    {
      get: (t: Record<string, unknown>, model: string): unknown => t[model] ?? generic,
    },
  );
  const svc = new EmployeeAppHomeService(
    prisma as never,
    {
      getOperationalTimezone: jest.fn().mockResolvedValue('Europe/London'),
    } as never,
    {
      issueVisitRefsByScheduledVisitIds: jest.fn().mockResolvedValue(new Map()),
    } as never,
    policy
      ? ({
          carerUnsyncedReminderMinutes: jest.fn().mockResolvedValue(30),
          clockInWithEarlierOpenVisit: jest.fn().mockResolvedValue(policy),
        } as never)
      : undefined,
  );
  return { svc, findMany };
}

describe('Home: open visit from an earlier day (RT2)', () => {
  beforeEach(() => {
    jest.useFakeTimers({
      now: new Date('2026-12-10T09:00:00Z'),
      doNotFake: ['nextTick', 'setImmediate'],
    });
  });
  afterEach(() => jest.useRealTimers());

  it('asks for earlier-day visits still clocked in only on today’s Home', async () => {
    const { svc, findMany } = build([]);
    await svc.getHome('e1');
    const where = findMany.mock.calls[0][0].where as { OR: unknown[] };
    expect(where.OR).toHaveLength(2);
    await svc.getHome('e1', '2026-12-12');
    expect(
      (findMany.mock.calls[1][0].where as { OR: unknown[] }).OR,
    ).toHaveLength(1);
  });

  it('returns it as the active visit, outside today’s list, with a banner message', async () => {
    const { svc } = build([
      allocationRow({
        jobId: 'old',
        start: '2026-12-09T18:00:00Z',
        jobStatus: ScheduledJobStatus.IN_PROGRESS,
        visitStatus: ScheduledVisitStatus.STARTED,
        clockIn: '2026-12-09T18:02:00Z',
      }),
    ]);
    const { data } = await svc.getHome('e1');
    expect(data.visits).toHaveLength(0);
    expect(data.activeVisit).toMatchObject({
      jobId: 'old',
      carriedOver: true,
      openSince: '2026-12-09T18:02:00.000Z',
      carriedOverLabel: 'Still clocked in since 9 Dec, 18:02',
    });
    expect(data.openVisitsFromEarlierDays).toEqual([
      expect.objectContaining({
        jobId: 'old',
        message:
          'You are still clocked in to Harry Abeeha since 9 Dec, 18:02. Clock out of that visit.',
      }),
    ]);
  });

  it('a visit in progress today stays the active visit; the old one is still listed', async () => {
    const { svc } = build([
      allocationRow({
        jobId: 'old',
        start: '2026-12-09T18:00:00Z',
        jobStatus: ScheduledJobStatus.IN_PROGRESS,
        visitStatus: ScheduledVisitStatus.STARTED,
        clockIn: '2026-12-09T18:02:00Z',
      }),
      allocationRow({
        jobId: 'today',
        start: '2026-12-10T08:30:00Z',
        jobStatus: ScheduledJobStatus.IN_PROGRESS,
        visitStatus: ScheduledVisitStatus.STARTED,
        clockIn: '2026-12-10T08:31:00Z',
      }),
    ]);
    const { data } = await svc.getHome('e1');
    expect(data.activeVisit).toMatchObject({
      jobId: 'today',
      carriedOver: false,
      carriedOverLabel: null,
    });
    expect(data.visits).toHaveLength(1);
    expect(data.openVisitsFromEarlierDays).toHaveLength(1);
  });

  describe('clocking in to another visit while it is open (CLOCK_IN_WITH_EARLIER_OPEN_VISIT)', () => {
    const old = (start: string, clockIn: string, jobId = 'old') =>
      allocationRow({
        jobId,
        start,
        jobStatus: ScheduledJobStatus.IN_PROGRESS,
        visitStatus: ScheduledVisitStatus.STARTED,
        clockIn,
      });

    it.each([
      ['ALLOW', false],
      ['BLOCK', true],
    ] as const)('%s: the earlier visit is still shown; blocks = %s', async (policy, blocks) => {
      const { svc } = build([old('2026-12-09T18:00:00Z', '2026-12-09T18:02:00Z')], policy);
      const { data } = await svc.getHome('e1');
      expect(data.activeVisit).toMatchObject({ jobId: 'old', alreadyClockedIn: true, blocksClockIn: blocks });
      expect(data.openVisitsFromEarlierDays).toEqual([
        expect.objectContaining({ jobId: 'old', blocksClockIn: blocks }),
      ]);
      expect(data.policies).toMatchObject({ clockInWithEarlierOpenVisit: policy });
    });

    it('a visit of the same day always blocks', async () => {
      const { svc } = build([old('2026-12-10T08:00:00Z', '2026-12-10T08:01:00Z', 'today')], 'ALLOW');
      const { data } = await svc.getHome('e1');
      expect(data.activeVisit).toMatchObject({ jobId: 'today', blocksClockIn: true });
    });

    it('an overnight visit still in its planned time blocks, and comes before a forgotten one', async () => {
      // 23:50 to 00:20, seen at 00:05 the next day.
      jest.setSystemTime(new Date('2026-12-10T00:05:00Z'));
      const { svc } = build(
        [
          old('2026-12-07T18:00:00Z', '2026-12-07T18:02:00Z', 'forgotten'),
          old('2026-12-09T23:50:00Z', '2026-12-09T23:51:00Z', 'overnight'),
        ],
        'ALLOW',
      );
      const { data } = await svc.getHome('e1');
      expect(data.activeVisit).toMatchObject({ jobId: 'overnight', blocksClockIn: true });
      expect(data.openVisitsFromEarlierDays).toEqual([
        expect.objectContaining({ jobId: 'forgotten', blocksClockIn: false }),
        expect.objectContaining({ jobId: 'overnight', blocksClockIn: true }),
      ]);
    });
  });
});
