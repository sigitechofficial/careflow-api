import { NotFoundException } from '@nestjs/common';
import { EcmVisitsService } from './ecm-visits.service';
import { matchesTimesheetCard, timesheetBucket } from './timesheet-buckets.util';

/**
 * T-1: the Timesheets page gets every employee's visits in one request (it used to send one
 * request per employee), with card counts and per-employee counts for the whole period.
 */
describe('timesheet buckets', () => {
  const now = new Date('2027-03-10T12:00:00Z');
  const base = {
    plannedStartDateTime: new Date('2027-03-10T08:00:00Z'),
    plannedEndDateTime: new Date('2027-03-10T09:00:00Z'),
    missedClassification: 'NONE',
  };

  it('puts each visit in one bucket', () => {
    expect(timesheetBucket({ ...base, lifecycleStatus: 'CHECKED_OUT' }, now)).toBe('completed');
    expect(timesheetBucket({ ...base, lifecycleStatus: 'CHECKED_IN' }, now)).toBe('in_progress');
    expect(
      timesheetBucket({ ...base, lifecycleStatus: 'SCHEDULED', missedClassification: 'POTENTIAL_MISSED' }, now),
    ).toBe('missed');
    expect(timesheetBucket({ ...base, lifecycleStatus: 'SCHEDULED' }, now)).toBe('not_completed');
    expect(
      timesheetBucket(
        { ...base, lifecycleStatus: 'SCHEDULED', plannedEndDateTime: new Date('2027-03-10T18:00:00Z') },
        now,
      ),
    ).toBe('upcoming');
  });

  it('matches the cards', () => {
    expect(matchesTimesheetCard({ bucket: 'missed', isToday: false }, 'all')).toBe(true);
    expect(matchesTimesheetCard({ bucket: 'missed', isToday: true }, 'today')).toBe(true);
    expect(matchesTimesheetCard({ bucket: 'missed', isToday: false }, 'today')).toBe(false);
    expect(matchesTimesheetCard({ bucket: 'missed', isToday: false }, 'completed')).toBe(false);
  });
});

describe('EcmVisitsService.getTimesheet', () => {
  const NOW = new Date('2027-03-10T12:00:00Z');
  beforeAll(() => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'setTimeout', 'setInterval'] });
    jest.setSystemTime(NOW);
  });
  afterAll(() => jest.useRealTimers());

  type Job = { id: string; status: string; allocations: Array<{ employeeId: string }> };

  function ev(day: string, hour: number, lifecycleStatus: string) {
    const start = new Date(`${day}T${String(hour).padStart(2, '0')}:00:00Z`);
    return {
      scheduledJobId: '',
      localVisitDate: new Date(`${day}T00:00:00Z`),
      plannedStartDateTime: start,
      plannedEndDateTime: new Date(start.getTime() + 3600_000),
      lifecycleStatus,
      missedClassification: 'NONE',
    };
  }

  function build(opts: {
    jobs: Job[];
    evals: Record<string, ReturnType<typeof ev>>;
    scopeLocationIds?: string[] | null;
    employeeInScope?: boolean;
  }) {
    const findMany = jest.fn(async (args: { where: { id?: { in: string[] } } }) =>
      args.where.id ? args.where.id.in.map((id) => ({ id })) : opts.jobs,
    );
    const prisma = {
      scheduledJob: { findMany },
      userLocation: { findMany: jest.fn(async () => []) },
    };
    const orgScope = {
      fromRequestUser: () => ({ userId: 'u1', locationIds: opts.scopeLocationIds ?? null }),
      resolveListLocationIds: (scope: { locationIds: string[] | null }, _one: unknown, ids?: string[]) => {
        if (scope.locationIds === null) return ids;
        if (!ids?.length) return scope.locationIds;
        return ids.filter((id) => scope.locationIds!.includes(id));
      },
      unassignedStaffCreatorIds: jest.fn(async () => ['u1']),
      assertEmployeeInScope: jest.fn(async () => {
        if (opts.employeeInScope === false) throw new NotFoundException('Employee not found');
      }),
      scheduledJobScopeWhere: () => undefined,
    };
    const svc = new EcmVisitsService(
      prisma as never,
      {} as never,
      {} as never,
      { getDashboardWindows: async () => ({ startingSoonMinutes: 30, dueNowWindowMinutes: 15 }) } as never,
      { getOperationalTimezone: async () => 'Europe/London' } as never,
      orgScope as never,
      {} as never,
    );
    const internals = svc as unknown as {
      evaluationsForJobs: (jobs: Job[]) => Promise<Map<string, unknown>>;
      rowsForEntries: (entries: Array<{ job: { id: string } }>) => Promise<unknown[]>;
    };
    jest
      .spyOn(internals, 'evaluationsForJobs')
      .mockImplementation(async (jobs) => new Map(jobs.map((j) => [j.id, opts.evals[j.id]])));
    const rowsForEntries = jest
      .spyOn(internals, 'rowsForEntries')
      .mockImplementation(async (entries) => entries.map((e) => ({ scheduledJobId: e.job.id })));
    return { svc, findMany, rowsForEntries, orgScope };
  }

  const jobs: Job[] = [
    { id: 'j1', status: 'COMPLETED', allocations: [{ employeeId: 'amy' }] },
    { id: 'j2', status: 'SCHEDULED', allocations: [{ employeeId: 'amy' }, { employeeId: 'ben' }] },
    { id: 'j3', status: 'SCHEDULED', allocations: [{ employeeId: 'ben' }] },
    { id: 'j4', status: 'SCHEDULED', allocations: [{ employeeId: 'ben' }] },
    { id: 'j5', status: 'SCHEDULED', allocations: [{ employeeId: 'ben' }] },
  ];
  const evals = {
    j1: ev('2027-03-09', 8, 'CHECKED_OUT'),
    j2: ev('2027-03-10', 8, 'SCHEDULED'), // today, ended unrecorded
    j3: ev('2027-03-10', 16, 'SCHEDULED'), // today, upcoming
    j4: ev('2027-03-11', 9, 'SCHEDULED'), // upcoming
    j5: ev('2027-04-02', 9, 'SCHEDULED'), // outside the period (padded query)
  };
  const actor = { id: 'u1' } as never;
  const base = { dateFrom: '2027-03-01', dateTo: '2027-03-31' };

  it('loads every employee in one query, with card and per-employee counts', async () => {
    const { svc, findMany } = build({ jobs, evals });
    const res = await svc.getTimesheet({ ...base, dateTo: '2027-03-15' }, actor);
    expect(res.data.counts).toEqual({
      all: 4,
      today: 2,
      completed: 1,
      in_progress: 0,
      missed: 0,
      not_completed: 1,
      upcoming: 2,
    });
    // A visit with two carers counts for each of them, once in the list.
    expect(res.data.visitCountsByEmployee).toEqual({ amy: 2, ben: 3 });
    expect(res.data.total).toBe(4);
    // Latest first.
    expect(res.data.rows.map((r) => (r as { scheduledJobId: string }).scheduledJobId)).toEqual([
      'j4',
      'j3',
      'j2',
      'j1',
    ]);
    // One query for the period's visits, one for the page's rows.
    expect(findMany).toHaveBeenCalledTimes(2);
  });

  it('pages, and filters by card and employee without changing per-employee counts', async () => {
    const { svc } = build({ jobs, evals });
    const page2 = await svc.getTimesheet({ ...base, dateTo: '2027-03-15', page: 2, limit: 3 }, actor);
    expect(page2.data.rows.map((r) => (r as { scheduledJobId: string }).scheduledJobId)).toEqual(['j1']);
    expect(page2.data.total).toBe(4);

    const amyToday = await svc.getTimesheet(
      { ...base, dateTo: '2027-03-15', employeeId: 'amy', card: 'today' },
      actor,
    );
    expect(amyToday.data.rows.map((r) => (r as { scheduledJobId: string }).scheduledJobId)).toEqual(['j2']);
    expect(amyToday.data.counts.all).toBe(2);
    expect(amyToday.data.visitCountsByEmployee).toEqual({ amy: 2, ben: 3 });
  });

  it('limits staff to the chosen branches, as on the Employees list', async () => {
    const { svc, findMany, orgScope } = build({ jobs, evals });
    await svc.getTimesheet({ ...base, locationIds: ['b1'] }, actor);
    const where = (findMany.mock.calls[0][0] as { where: { allocations: { some: { employee: unknown } } } })
      .where;
    expect(JSON.stringify(where.allocations.some.employee)).toContain('b1');
    // New starters not on a branch yet show when that office added them.
    expect(orgScope.unassignedStaffCreatorIds).toHaveBeenCalledWith(['b1'], 'u1');
  });

  it('returns nothing for branches outside the viewer’s access, and refuses an employee outside it', async () => {
    const { svc, findMany } = build({ jobs, evals, scopeLocationIds: ['b1'] });
    const res = await svc.getTimesheet({ ...base, locationIds: ['b2'] }, actor);
    expect(res.data.total).toBe(0);
    expect(findMany).not.toHaveBeenCalled();

    const other = build({ jobs, evals, employeeInScope: false });
    await expect(other.svc.getTimesheet({ ...base, employeeId: 'zed' }, actor)).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });
});
