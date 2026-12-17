import { EcmExceptionKind, EcmExceptionLifecycle, ScheduledJobStatus } from '@prisma/client';
import { EcmExceptionsService, queueKindRank } from './ecm-exceptions.service';
import { EcmVisitsService, isInListBucket } from './ecm-visits.service';
import { isClockOutMissing } from './open-visit.util';

/** ECM: visits with no clock-out stay in sight, and a tile lists every visit it counts. */
const NOW = new Date('2026-12-17T10:30:00Z');
beforeEach(() => jest.useFakeTimers({ now: NOW, doNotFake: ['nextTick', 'setImmediate'] }));
afterEach(() => jest.useRealTimers());

type Ev = Record<string, unknown> & { scheduledJobId: string; plannedStartDateTime: Date };

function evaluation(id: string, start: string, over: Record<string, unknown> = {}): Ev {
  const planned = new Date(start);
  return {
    scheduledJobId: id,
    scheduledVisitId: null,
    plannedStartDateTime: planned,
    plannedEndDateTime: new Date(planned.getTime() + 3_600_000),
    actualCheckInAt: new Date(planned.getTime() + 60_000),
    actualCheckOutAt: new Date(planned.getTime() + 3_500_000),
    lifecycleStatus: 'COMPLETED',
    arrivalClassification: 'ON_TIME',
    missedClassification: 'NONE',
    operationalExceptionCodes: [],
    localVisitDate: new Date(`${start.slice(0, 10)}T00:00:00Z`),
    scheduledJob: {
      id,
      jobName: 'Morning',
      serviceUserId: 'su',
      status: 'COMPLETED',
      serviceUser: { id: 'su', firstName: 'Samuel', lastName: 'Abeeha', preferredName: null },
      visits: [],
      allocations: [],
      attendanceEvents: [],
    },
    ...over,
  };
}

const openVisit = (id: string, start: string) => {
  const base = evaluation(id, start);
  return {
    ...base,
    actualCheckOutAt: null,
    lifecycleStatus: 'IN_PROGRESS',
    scheduledJob: { ...(base.scheduledJob as object), status: 'IN_PROGRESS' },
  };
};

function dashboard(period: Ev[], openEarlier: Ev[] = []) {
  const findMany = jest.fn((args: { where: Record<string, unknown>; take: number; select?: unknown }) => {
    if ('plannedEndDateTime' in args.where) return Promise.resolve(openEarlier);
    if (args.select) return Promise.resolve(period);
    const and = (args.where.AND ?? []) as Array<{ scheduledJobId?: { in: string[] } }>;
    const ids = and.find((c) => c.scheduledJobId)?.scheduledJobId?.in;
    return Promise.resolve(period.filter((e) => !ids || ids.includes(e.scheduledJobId)).slice(0, args.take));
  });
  const count = jest.fn((args: { where: Record<string, unknown> }) =>
    Promise.resolve('plannedEndDateTime' in args.where ? openEarlier.length : period.length),
  );
  const svc = Object.create(EcmVisitsService.prototype) as EcmVisitsService & Record<string, unknown>;
  const none = () => Promise.resolve(new Set<string>());
  Object.assign(svc, {
    prisma: {
      ecmVisitEvaluation: { findMany, count },
      scheduledVisit: { findMany: jest.fn().mockResolvedValue([]) },
      visitAttendanceEvent: { findMany: jest.fn().mockResolvedValue([]) },
    },
    orgSettings: { getOperationalTimezone: jest.fn().mockResolvedValue('Europe/London') },
    thresholdLookups: {
      getDashboardWindows: jest.fn().mockResolvedValue({ startingSoonMinutes: 60, dueNowWindowMinutes: 15 }),
    },
    ensureEvaluationsForDateRange: jest.fn(),
    isStaleEvaluation: () => false,
    lockedVisitJobIds: none,
    mockedVisitJobIds: none,
    pendingCheckInGrantJobIds: none,
    withCheckInMethod: (row: unknown) => row,
  });
  return { svc, findMany };
}

describe('live monitoring tiles', () => {
  // 180 finished visits, then the one that was never clocked out: past the first page of 150.
  const month = [
    ...Array.from({ length: 180 }, (_, i) =>
      evaluation(`done-${String(i).padStart(3, '0')}`, `2026-12-${String(1 + (i % 12)).padStart(2, '0')}T08:00:00Z`),
    ),
    openVisit('open', '2026-12-14T07:00:00Z'),
  ].sort(
    (a, b) =>
      a.plannedStartDateTime.getTime() - b.plannedStartDateTime.getTime() ||
      a.scheduledJobId.localeCompare(b.scheduledJobId),
  );
  const query = { dateFrom: '2026-12-01', dateTo: '2026-12-31' };

  it('lists every visit a tile counts, however many visits the period has', async () => {
    const { svc } = dashboard(month);
    const all = await svc.getLiveDashboard(query);
    expect(all.data.counts.missingCheckout).toBe(1);
    expect(all.data.visits.some((v) => v.scheduledJobId === 'open')).toBe(false);

    const tile = await svc.getLiveDashboard({ ...query, bucket: 'missingCheckout' });
    expect(tile.data.visits.map((v) => v.scheduledJobId)).toEqual(['open']);
    expect(tile.data).toMatchObject({ bucket: 'missingCheckout', bucketTotal: 1, nextCursor: null });
    // The tiles and the summary still cover the whole period.
    expect(tile.data.counts).toEqual(all.data.counts);
    expect(tile.data.summary).toEqual(all.data.summary);
  });

  it('pages through a large tile without losing or repeating a visit', async () => {
    const { svc } = dashboard(month);
    const seen: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await svc.getLiveDashboard({ ...query, bucket: 'completed', limit: 50, cursor });
      seen.push(...page.data.visits.map((v) => v.scheduledJobId));
      cursor = page.data.nextCursor ?? undefined;
    } while (cursor);
    expect(seen).toHaveLength(180);
    expect(new Set(seen).size).toBe(180);
  });

  it('outstanding means not completed, not missed and not closed as not delivered', () => {
    expect(isInListBucket(['inProgress'], 'outstanding')).toBe(true);
    expect(isInListBucket([], 'outstanding')).toBe(true);
    expect(isInListBucket(['completed'], 'outstanding')).toBe(false);
    expect(isInListBucket(['confirmedMissed'], 'outstanding')).toBe(false);
    expect(isInListBucket(['notDelivered'], 'outstanding')).toBe(false);
  });
});

describe('visits still open from earlier days', () => {
  it('come back whatever period is chosen', async () => {
    const { svc, findMany } = dashboard([], [openVisit('open', '2026-12-14T07:00:00Z')]);
    const { data } = await svc.getLiveDashboard({ dateFrom: '2026-12-17', dateTo: '2026-12-17' });
    expect(data.total).toBe(0);
    expect(data.openFromEarlierDays).toMatchObject({
      total: 1,
      visits: [{ scheduledJobId: 'open', serviceUserName: 'Samuel Abeeha', actualCheckOutAt: null }],
    });
    const where = findMany.mock.calls.map(([a]) => a.where).find((w) => 'plannedEndDateTime' in w);
    expect(where).toMatchObject({
      localVisitDate: { lt: new Date('2026-12-17T00:00:00Z') },
      actualCheckOutAt: null,
    });
  });
});

describe('the missing check-out alert', () => {
  const open = {
    actualCheckInAt: new Date('2026-12-14T07:41:00Z'),
    actualCheckOutAt: null as Date | null,
    plannedEndDateTime: new Date('2026-12-14T08:00:00Z'),
  };

  it('is needed only while the visit is open and past its planned end', () => {
    expect(isClockOutMissing(open, ScheduledJobStatus.IN_PROGRESS, NOW)).toBe(true);
    expect(isClockOutMissing({ ...open, actualCheckOutAt: NOW }, ScheduledJobStatus.IN_PROGRESS, NOW)).toBe(false);
    expect(isClockOutMissing({ ...open, plannedEndDateTime: new Date('2026-12-17T11:00:00Z') }, ScheduledJobStatus.IN_PROGRESS, NOW)).toBe(false);
    for (const status of ['COMPLETED', 'PARTIALLY_COMPLETED', 'NOT_DELIVERED', 'CANCELLED'] as const) {
      expect(isClockOutMissing(open, status, NOW)).toBe(false);
    }
  });

  function service(kind: EcmExceptionKind, lifecycle: EcmExceptionLifecycle, evaluationRow: typeof open) {
    const transition = jest.fn((id: string) => Promise.resolve({ id, kind, scheduledJobId: 'job' }));
    const svc = Object.create(EcmExceptionsService.prototype) as EcmExceptionsService & Record<string, unknown>;
    Object.assign(svc, {
      prisma: {
        ecmException: { findUnique: jest.fn().mockResolvedValue({ id: 'x', kind, lifecycle, scheduledJobId: 'job' }) },
        ecmVisitEvaluation: {
          findUnique: jest.fn().mockResolvedValue({ ...evaluationRow, scheduledJob: { status: 'IN_PROGRESS' } }),
        },
      },
      lifecycle: { transition },
      audit: { append: jest.fn() },
    });
    return { svc, transition };
  }

  it('cannot be resolved or closed until the clock-out is recorded', async () => {
    const toResolve = service(EcmExceptionKind.MISSING_CHECKOUT, EcmExceptionLifecycle.ACKNOWLEDGED, open);
    await expect(toResolve.svc.resolve('x', 'office', 'OTHER')).rejects.toThrow('Record the clock-out on the visit');
    const toClose = service(EcmExceptionKind.MISSING_CHECKOUT, EcmExceptionLifecycle.RESOLVED, open);
    await expect(toClose.svc.close('x', 'office')).rejects.toThrow('Record the clock-out on the visit');
    expect(toResolve.transition).not.toHaveBeenCalled();
    expect(toClose.transition).not.toHaveBeenCalled();
  });

  it('can be closed once it is recorded; other alerts are not affected', async () => {
    const recorded = service(EcmExceptionKind.MISSING_CHECKOUT, EcmExceptionLifecycle.RESOLVED, { ...open, actualCheckOutAt: NOW });
    await recorded.svc.close('x', 'office');
    expect(recorded.transition).toHaveBeenCalledTimes(1);
    const late = service(EcmExceptionKind.LATE_ARRIVAL, EcmExceptionLifecycle.ACKNOWLEDGED, open);
    await late.svc.resolve('x', 'office', 'OTHER');
    expect(late.transition).toHaveBeenCalledTimes(1);
  });

  it('comes before late and short visits in the queue, after the safety alerts', () => {
    expect(queueKindRank('MISSING_CHECKOUT')).toBeLessThan(queueKindRank('LATE_ARRIVAL'));
    expect(queueKindRank('MISSING_CHECKOUT')).toBeGreaterThan(queueKindRank('CARER_SOS'));
  });

  it('stays in the queue whatever period and branch are chosen', async () => {
    const findMany = jest.fn().mockResolvedValue([]);
    const svc = Object.create(EcmExceptionsService.prototype) as EcmExceptionsService & Record<string, unknown>;
    Object.assign(svc, {
      alerts: { refreshOverdueFlags: jest.fn() },
      prisma: {
        ecmException: { findMany },
        organisationGeneralSettings: { findFirst: jest.fn().mockResolvedValue({ timezone: 'Europe/London' }) },
      },
      mockedVisitJobIds: () => Promise.resolve(new Set<string>()),
    });
    await svc.listQueueByVisit({ dateFrom: '2026-12-17', dateTo: '2026-12-17', locationId: 'branch' });
    const calls = findMany.mock.calls as Array<[{ where: { scheduledJob: { OR: unknown[]; AND: unknown[] } } }]>;
    const job = calls[0][0].where.scheduledJob;
    expect(job.OR).toHaveLength(2);
    expect(job.OR[1]).toMatchObject({ ecmExceptions: { some: { kind: 'MISSING_CHECKOUT' } } });
    expect(job.AND).toHaveLength(1);
  });
});
