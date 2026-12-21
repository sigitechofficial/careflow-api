import { SafeguardingMissedVisitAlertsService } from './safeguarding-missed-visit-alerts.service';

const NOW = new Date('2026-12-01T12:00:00Z');

function job(overrides: Record<string, unknown> = {}) {
  return {
    id: 'job-1',
    status: 'MISSED',
    jobName: 'Morning call',
    scheduledStartDateTime: new Date('2026-12-01T08:00:00Z'),
    metadata: { missedReasonLabel: 'Carer did not attend' },
    ecmEvaluation: null,
    _count: { allocations: 1 },
    scheduleArea: null,
    serviceUser: { firstName: 'Ann', lastName: 'Lee', preferredName: null, locationId: 'loc-a' },
    ...overrides,
  };
}

describe('SafeguardingMissedVisitAlertsService', () => {
  const prisma: any = {
    // RC17: services read the organisation time zone (none saved → platform default).
    organisationGeneralSettings: { findFirst: jest.fn().mockResolvedValue(null) },
    scheduledJob: { findMany: jest.fn(), findUnique: jest.fn(), update: jest.fn() },
    user: { findMany: jest.fn() },
  };
  const notifications = { notifyUsers: jest.fn(), resolve: jest.fn() };
  const users = { getAuthContext: jest.fn() };
  const visitAlerts = {
    display: jest.fn().mockResolvedValue({ timeZone: 'Europe/London', dateFormat: 'DD_MM_YYYY' }),
    loadVisit: jest.fn().mockResolvedValue({
      scheduledJobId: 'job-1',
      clientName: 'Ann Lee',
      plannedStart: new Date('2026-12-01T08:00:00Z'),
      plannedEnd: new Date('2026-12-01T09:00:00Z'),
      carerNames: ['Amina Yusuf'],
      visitRef: 'VIS-L01-20261201-0001',
      locationId: 'loc-a',
    }),
  };
  let service: SafeguardingMissedVisitAlertsService;

  beforeEach(() => {
    jest.clearAllMocks();
    service = new SafeguardingMissedVisitAlertsService(prisma, notifications as any, users as any, visitAlerts as any);
    notifications.notifyUsers.mockResolvedValue({ id: 'n-1', recipientCount: 2 });
    prisma.scheduledJob.findUnique.mockResolvedValue({ metadata: { missedReasonLabel: 'Carer did not attend' } });
    prisma.user.findMany.mockResolvedValue([{ id: 'mgr-all' }, { id: 'mgr-a' }, { id: 'mgr-b' }, { id: 'no-perm' }]);
    users.getAuthContext.mockImplementation(async (id: string) => {
      const ctx: Record<string, any> = {
        'mgr-all': { id: 'mgr-all', roles: ['Super Admin'], roleKeys: ['SUPER_ADMIN'], permissions: [], assignedLocationIds: null },
        'mgr-a': { id: 'mgr-a', roles: ['Manager'], roleKeys: ['MANAGER'], permissions: ['safeguarding.manage'], assignedLocationIds: ['loc-a'] },
        'mgr-b': { id: 'mgr-b', roles: ['Manager'], roleKeys: ['MANAGER'], permissions: ['safeguarding.manage'], assignedLocationIds: ['loc-b'] },
        'no-perm': { id: 'no-perm', roles: ['Carer'], permissions: [], assignedLocationIds: null },
      };
      return ctx[id];
    });
  });

  it('alerts safeguarding managers of the visit branch once and marks the visit', async () => {
    prisma.scheduledJob.findMany.mockResolvedValue([job()]);

    const res = await service.alertNewMissedVisits(NOW);

    expect(res).toEqual({ alerted: 1, candidates: 1 });
    const call = notifications.notifyUsers.mock.calls[0][0];
    expect(call.recipientUserIds.sort()).toEqual(['mgr-a', 'mgr-all']);
    expect(call).toEqual(
      expect.objectContaining({
        severity: 'CRITICAL',
        recordType: 'ScheduledJob',
        recordId: 'job-1',
        kind: 'safeguarding.missed_visit',
        subject: { type: 'ScheduledJob', id: 'job-1' },
        dedupeKey: 'safeguarding-missed:job-1:MARKED_MISSED',
        metadata: expect.objectContaining({ kind: 'SAFEGUARDING_MISSED_VISIT', href: '/safeguarding' }),
      }),
    );
    // Client once (title), no internal slot name, the planned window and the carer in the body.
    expect(call.title).toBe('Missed visit: safeguarding decision needed — Ann Lee');
    expect(call.message).toBe(
      'The visit was marked missed. Planned 01/12/2026, 08:00–09:00. Carer: Amina Yusuf. Decide whether to raise a safeguarding concern. Visit VIS-L01-20261201-0001.',
    );
    expect(call.message).not.toContain('Morning call');
    expect(prisma.scheduledJob.update.mock.calls[0][0].data.metadata).toEqual({
      missedReasonLabel: 'Carer did not attend',
      safeguardingAlertedAt: NOW.toISOString(),
      safeguardingAlertedSource: 'MARKED_MISSED',
    });
  });

  it('only looks at visits from the last day', async () => {
    prisma.scheduledJob.findMany.mockResolvedValue([]);
    await service.alertNewMissedVisits(NOW);
    const where = prisma.scheduledJob.findMany.mock.calls[0][0].where;
    expect(where.AND).toEqual([{ scheduledStartDateTime: { gte: new Date('2026-11-30T12:00:00Z') } }]);
  });

  it('skips visits already alerted or already decided', async () => {
    prisma.scheduledJob.findMany.mockResolvedValue([
      job({ id: 'j-alerted', metadata: { safeguardingAlertedAt: '2026-12-01T09:00:00Z' } }),
      job({ id: 'j-decided', metadata: { safeguardingDecision: 'NOT_REQUIRED' } }),
    ]);
    await expect(service.alertNewMissedVisits(NOW)).resolves.toEqual({ alerted: 0, candidates: 0 });
    expect(notifications.notifyUsers).not.toHaveBeenCalled();
    expect(prisma.scheduledJob.update).not.toHaveBeenCalled();
  });

  it('a visit whose time passed with no check-in is a warning, not critical', async () => {
    prisma.scheduledJob.findMany.mockResolvedValue([job({ status: 'ALLOCATED', metadata: {} })]);
    await service.alertNewMissedVisits(NOW);
    const call = notifications.notifyUsers.mock.calls[0][0];
    expect(call.severity).toBe('WARNING');
    expect(call.title).toBe('Visit not checked in: safeguarding decision needed — Ann Lee');
    expect(call.message).toContain('The planned time has passed with no check-in.');
  });

  it('a visit with no carer is reported as not covered, and replaced once it is marked missed (SG-4)', async () => {
    prisma.scheduledJob.findMany.mockResolvedValue([job({ status: 'UNALLOCATED', metadata: {}, _count: { allocations: 0 } })]);
    await service.alertNewMissedVisits(NOW);
    const call = notifications.notifyUsers.mock.calls[0][0];
    expect(call.severity).toBe('WARNING');
    expect(call.title).toBe('Visit not covered: safeguarding decision needed — Ann Lee');
    expect(prisma.scheduledJob.update.mock.calls[0][0].data.metadata.safeguardingAlertedSource).toBe('NOT_ALLOCATED');

    const metadata = { safeguardingAlertedAt: '2026-12-01T09:00:00Z', safeguardingAlertedSource: 'NOT_ALLOCATED' };
    // A carer put on it afterwards does not alert again; marking it missed does.
    prisma.scheduledJob.findMany.mockResolvedValue([job({ status: 'ALLOCATED', metadata })]);
    await expect(service.alertNewMissedVisits(NOW)).resolves.toEqual({ alerted: 0, candidates: 0 });
    prisma.scheduledJob.findMany.mockResolvedValue([job({ status: 'MISSED', metadata, _count: { allocations: 0 } })]);
    await expect(service.alertNewMissedVisits(NOW)).resolves.toEqual({ alerted: 1, candidates: 1 });
  });

  it('replaces a "no check-in" alert when the visit is later confirmed missed', async () => {
    prisma.scheduledJob.findMany.mockResolvedValue([
      job({
        status: 'ALLOCATED',
        ecmEvaluation: { missedClassification: 'CONFIRMED_MISSED' },
        metadata: { safeguardingAlertedAt: '2026-12-01T09:00:00Z', safeguardingAlertedSource: 'NOT_CHECKED_IN' },
      }),
    ]);
    await expect(service.alertNewMissedVisits(NOW)).resolves.toEqual({ alerted: 1, candidates: 1 });
    expect(notifications.notifyUsers.mock.calls[0][0].severity).toBe('CRITICAL');
    expect(notifications.resolve).toHaveBeenCalledWith(
      expect.objectContaining({
        subjectType: 'ScheduledJob',
        subjectId: 'job-1',
        kinds: ['safeguarding.missed_visit'],
        reason: 'Updated: the visit was confirmed missed',
      }),
    );
  });

  it('still marks the visit when the notification cannot be sent, so it is not retried every run', async () => {
    prisma.scheduledJob.findMany.mockResolvedValue([job()]);
    notifications.notifyUsers.mockRejectedValueOnce(new Error('No recipients with in-app notifications enabled'));
    await expect(service.alertNewMissedVisits(NOW)).resolves.toEqual({ alerted: 0, candidates: 1 });
    expect(prisma.scheduledJob.update).toHaveBeenCalledTimes(1);
  });
});
