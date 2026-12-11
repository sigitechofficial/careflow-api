import {
  EcmExceptionsService,
  groupQueueByVisit,
  queueKindRank,
  queueTagsByVisit,
} from './ecm-exceptions.service';

const t = (min: number) => new Date(Date.UTC(2026, 11, 10, 9, min));

describe('office alert queue grouped by visit (A3 / A13)', () => {
  it('one group per visit with all its alerts; safety first, then overdue, then newest', () => {
    const groups = groupQueueByVisit([
      {
        id: 'a1',
        scheduledJobId: 'job-a',
        kind: 'LATE_ARRIVAL',
        overdue: true,
        createdAt: t(1),
      },
      {
        id: 'a2',
        scheduledJobId: 'job-a',
        kind: 'SHORT_VISIT',
        overdue: false,
        createdAt: t(9),
      },
      {
        id: 'b1',
        scheduledJobId: 'job-b',
        kind: 'LATE_ARRIVAL',
        overdue: false,
        createdAt: t(8),
      },
      {
        id: 'c1',
        scheduledJobId: 'job-c',
        kind: 'CARER_SOS',
        overdue: false,
        createdAt: t(0),
      },
      {
        id: 'd1',
        scheduledJobId: 'job-d',
        kind: 'EARLY_ARRIVAL',
        overdue: false,
        createdAt: t(5),
      },
    ]);
    expect(groups.map((g) => g.scheduledJobId)).toEqual([
      'job-c',
      'job-a',
      'job-b',
      'job-d',
    ]);
    expect(groups[1]).toMatchObject({
      exceptionIds: ['a1', 'a2'],
      overdue: true,
      latestAt: t(9),
    });
    // A deep-linked visit goes first.
    expect(
      groupQueueByVisit(
        [
          {
            id: 'x',
            scheduledJobId: 'job-x',
            kind: 'CARER_SOS',
            overdue: false,
            createdAt: t(0),
          },
          {
            id: 'y',
            scheduledJobId: 'job-y',
            kind: 'SHORT_VISIT',
            overdue: false,
            createdAt: t(0),
          },
        ],
        'job-y',
      )[0].scheduledJobId,
    ).toBe('job-y');
    const tags = queueTagsByVisit(
      [
        {
          id: 'a1',
          scheduledJobId: 'job-a',
          kind: 'LATE_ARRIVAL',
          overdue: true,
          createdAt: t(1),
        },
        {
          id: 'a2',
          scheduledJobId: 'job-a',
          kind: 'SHORT_VISIT',
          overdue: false,
          createdAt: t(2),
        },
      ],
      new Set(['job-a']),
    );
    expect([...tags.get('job-a')!]).toEqual([
      'LATE_ARRIVAL',
      'OVERDUE',
      'MOCK_LOCATION',
      'SHORT_VISIT',
    ]);
    expect(queueKindRank('CARER_SOS')).toBeLessThan(
      queueKindRank('LATE_ARRIVAL'),
    );
  });

  it('pages by visit, so a visit with many alerts keeps all of them on one card', async () => {
    const light = [
      ...Array.from({ length: 6 }, (_, i) => ({
        id: `v2-${i}`,
        scheduledJobId: 'visit-2',
        kind: 'LATE_ARRIVAL',
        overdue: i === 0,
        createdAt: t(i),
      })),
      {
        id: 'v1-0',
        scheduledJobId: 'visit-1',
        kind: 'SHORT_VISIT',
        overdue: false,
        createdAt: t(30),
      },
    ];
    const svc = Object.create(
      EcmExceptionsService.prototype,
    ) as EcmExceptionsService & Record<string, unknown>;
    svc.alerts = { refreshOverdueFlags: jest.fn() };
    const findMany = jest
      .fn()
      .mockResolvedValueOnce(light)
      .mockImplementationOnce(
        ({ where }: { where: { id: { in: string[] } } }) =>
          where.id.in.map((id) => ({ id })),
      );
    svc.prisma = { ecmException: { findMany } };
    svc.mockedVisitJobIds = jest.fn(() => Promise.resolve(new Set<string>()));
    svc.mapQueueRows = jest.fn((rows: Array<{ id: string }>) =>
      rows.map((r) => {
        const src = light.find((l) => l.id === r.id)!;
        return {
          id: r.id,
          scheduledJobId: src.scheduledJobId,
          kind: src.kind,
          overdue: src.overdue,
          createdAt: src.createdAt.toISOString(),
          jobName: src.scheduledJobId,
          hasMockLocation: false,
        };
      }),
    );
    const res = await svc.listQueueByVisit({ page: 1, limit: 1 });
    expect(res.meta).toMatchObject({
      total: 2,
      totalPages: 2,
      openAlerts: 7,
      totalVisits: 2,
      tagCounts: { LATE_ARRIVAL: 1, OVERDUE: 1, SHORT_VISIT: 1 },
    });
    expect(res.data).toHaveLength(1);
    expect(res.data[0]).toMatchObject({
      scheduledJobId: 'visit-2',
      openCount: 6,
      overdueCount: 1,
      tags: ['LATE_ARRIVAL'],
    });
    const calls = findMany.mock.calls as unknown[][];
    const second = calls[1][0] as {
      where: { id: { in: string[] } };
    };
    expect(second.where.id.in).toHaveLength(6);
  });
});
