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
    scheduleArea: null,
    serviceUser: { firstName: 'Ann', lastName: 'Lee', preferredName: null, locationId: 'loc-a' },
    ...overrides,
  };
}

describe('SafeguardingMissedVisitAlertsService', () => {
  const prisma: any = {
    scheduledJob: { findMany: jest.fn(), findUnique: jest.fn(), update: jest.fn() },
    user: { findMany: jest.fn() },
  };
  const notifications = { notifyUsers: jest.fn() };
  const users = { getAuthContext: jest.fn() };
  let service: SafeguardingMissedVisitAlertsService;

  beforeEach(() => {
    jest.clearAllMocks();
    service = new SafeguardingMissedVisitAlertsService(prisma, notifications as any, users as any);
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
        metadata: expect.objectContaining({ kind: 'SAFEGUARDING_MISSED_VISIT', href: '/safeguarding' }),
      }),
    );
    expect(call.message).toContain("Ann Lee's visit (Morning call)");
    expect(prisma.scheduledJob.update.mock.calls[0][0].data.metadata).toEqual({
      missedReasonLabel: 'Carer did not attend',
      safeguardingAlertedAt: NOW.toISOString(),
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
    expect(call.message).toContain('has passed with no check-in');
  });

  it('still marks the visit when the notification cannot be sent, so it is not retried every run', async () => {
    prisma.scheduledJob.findMany.mockResolvedValue([job()]);
    notifications.notifyUsers.mockRejectedValueOnce(new Error('No recipients with in-app notifications enabled'));
    await expect(service.alertNewMissedVisits(NOW)).resolves.toEqual({ alerted: 0, candidates: 1 });
    expect(prisma.scheduledJob.update).toHaveBeenCalledTimes(1);
  });
});
