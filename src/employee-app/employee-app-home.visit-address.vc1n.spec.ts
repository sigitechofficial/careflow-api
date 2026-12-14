import { ScheduledJobStatus, ScheduledVisitStatus } from '@prisma/client';
import { EmployeeAppHomeService } from './employee-app-home.service';

/** VC1-N: each Home visits row carries the client's address (the "Visit completed" next-visit card). */
type Row = Record<string, unknown>;

function allocationRow(jobId: string, start: Date, address: Row | null): Row {
  const end = new Date(start.getTime() + 30 * 60_000);
  return {
    id: `alloc-${jobId}`,
    employeeId: 'e1',
    status: 'ALLOCATED',
    actualStartDateTime: null,
    actualEndDateTime: null,
    scheduledStartDateTime: null,
    scheduledEndDateTime: null,
    scheduledJob: {
      id: jobId,
      jobName: 'Midday',
      status: ScheduledJobStatus.ALLOCATED,
      serviceUserId: `su-${jobId}`,
      requiredCarers: 1,
      estimatedDurationMinutes: 30,
      metadata: null,
      address: null,
      postcode: null,
      latitude: null,
      longitude: null,
      scheduledStartDateTime: start,
      scheduledEndDateTime: end,
      serviceUser: {
        id: `su-${jobId}`,
        firstName: 'Joan',
        lastName: 'Abeeha',
        preferredName: null,
        careType: null,
        address,
      },
      visits: [
        {
          id: `v-${jobId}`,
          visitName: 'Midday',
          status: ScheduledVisitStatus.PLANNED,
          scheduledStartDateTime: start,
          scheduledEndDateTime: end,
          actualStartDateTime: null,
          actualEndDateTime: null,
          medicationRequired: false,
          requiredCarers: 1,
          visitPlanSlot: null,
        },
      ],
      allocations: [
        {
          id: `alloc-${jobId}`,
          employeeId: 'e1',
          status: 'ALLOCATED',
          isLeadCarer: true,
          allocatedAt: start,
        },
      ],
    },
  };
}

function build(rows: Row[]) {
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
    { jobAllocation: { findMany: jest.fn().mockResolvedValue(rows) } },
    {
      get: (t: Record<string, unknown>, model: string): unknown =>
        t[model] ?? generic,
    },
  );
  return new EmployeeAppHomeService(
    prisma as never,
    {
      getOperationalTimezone: jest.fn().mockResolvedValue('Europe/London'),
    } as never,
    {
      issueVisitRefsByScheduledVisitIds: jest.fn().mockResolvedValue(new Map()),
    } as never,
  );
}

describe('Home visits row address (VC1-N)', () => {
  beforeEach(() => {
    jest.useFakeTimers({
      now: new Date('2026-12-11T09:00:00Z'),
      doNotFake: ['nextTick', 'setImmediate'],
    });
  });
  afterEach(() => jest.useRealTimers());

  it('each visit row has the formatted address, or null when the client has none', async () => {
    const svc = build([
      allocationRow('a', new Date('2026-12-11T11:45:00Z'), {
        addressLine1: '12 Abeeha Road',
        addressLine2: null,
        town: 'Leeds',
        county: null,
        postcode: 'LS1 1AA',
        latitude: null,
        longitude: null,
        deletedAt: null,
      }),
      allocationRow('b', new Date('2026-12-11T13:00:00Z'), null),
    ]);
    const { data } = await svc.getHome('e1');
    const byJob = new Map(data.visits.map((v) => [v.jobId, v.address]));
    expect(byJob.get('a')).toBe('12 Abeeha Road, Leeds, LS1 1AA');
    expect(byJob.get('b')).toBeNull();
  });
});
