import { NotificationModule, NotificationSeverity, NotificationType, Prisma } from '@prisma/client';
import { NotificationsService } from './notifications.service';
import { NotificationKindSettingsService } from './notification-kind-settings.service';

/**
 * Notification lifecycle (NTF review): one bad recipient never loses the alert for everyone, an open
 * alert is never sent twice, organisation-disabled kinds are not sent, and resolved alerts stop
 * counting as unread.
 */
function make() {
  const prisma: any = {
    user: { findMany: jest.fn() },
    notification: {
      create: jest.fn(),
      findFirst: jest.fn().mockResolvedValue(null),
      findMany: jest.fn().mockResolvedValue([]),
      updateMany: jest.fn().mockResolvedValue({ count: 0 }),
    },
    notificationRecipient: { update: jest.fn(), count: jest.fn().mockResolvedValue(0) },
    notificationPreference: { findUnique: jest.fn().mockResolvedValue(null) },
    notificationKindSetting: { findUnique: jest.fn().mockResolvedValue(null), upsert: jest.fn() },
    notificationKindPreference: { findUnique: jest.fn().mockResolvedValue(null) },
  };
  const gateway: any = {
    emitNotificationNew: jest.fn(),
    emitUnreadCount: jest.fn(),
    emitNotificationResolved: jest.fn(),
  };
  const audit: any = { logAudit: jest.fn().mockResolvedValue(undefined) };
  return { prisma, gateway, audit, svc: new NotificationsService(prisma, audit, gateway) };
}

const base = {
  type: NotificationType.SCHEDULE_UNALLOCATED_VISIT,
  title: 'Potential missed visit — Margaret Okafor-Test',
  message: 'No check-in yet.',
  module: NotificationModule.SCHEDULING,
  severity: NotificationSeverity.CRITICAL,
};

function created(recipients: string[]) {
  return {
    id: 'n1',
    ...base,
    recordType: null,
    recordId: null,
    metadata: null,
    createdAt: new Date(),
    kind: 'ecm.potential_missed',
    subjectType: 'ScheduledJob',
    subjectId: 'job-1',
    resolvedAt: null,
    resolvedReason: null,
    recipients: recipients.map((userId, i) => ({ id: `r${i}`, userId, readAt: null, dismissedAt: null })),
  };
}

describe('notification lifecycle', () => {
  it('leaves out a deactivated manager instead of losing the alert for everyone', async () => {
    const t = make();
    t.prisma.user.findMany.mockResolvedValue([{ id: 'active-1' }, { id: 'active-2' }]);
    t.prisma.notification.create.mockResolvedValue(created(['active-1', 'active-2']));
    const r = await t.svc.notifyUsers({ ...base, recipientUserIds: ['active-1', 'gone', 'active-2'] });
    expect(r.recipientCount).toBe(2);
    expect(t.prisma.notification.create.mock.calls[0][0].data.recipients.create).toEqual([
      { userId: 'active-1' },
      { userId: 'active-2' },
    ]);
  });

  it('a manual send stays strict about recipients', async () => {
    const t = make();
    t.prisma.user.findMany.mockResolvedValue([{ id: 'active-1' }]);
    await expect(
      t.svc.notifyUsers({ ...base, recipientUserIds: ['active-1', 'gone'], strictRecipients: true }),
    ).rejects.toThrow(/invalid/);
  });

  it('does not send when everyone opted out, and does not throw', async () => {
    const t = make();
    t.prisma.user.findMany.mockResolvedValue([{ id: 'u1' }]);
    t.prisma.notificationPreference.findUnique.mockResolvedValue({ inAppEnabled: false, soundEnabled: false });
    await expect(t.svc.notifyUsers({ ...base, recipientUserIds: ['u1'] })).resolves.toEqual({
      id: null,
      recipientCount: 0,
      skipped: 'NO_RECIPIENTS',
    });
  });

  it('never sends a second alert while one with the same key is open (re-run, retry, second scan)', async () => {
    const t = make();
    t.prisma.notification.findFirst.mockResolvedValue({ id: 'open-1', _count: { recipients: 11 } });
    const r = await t.svc.notifyUsers({ ...base, recipientUserIds: ['u1'], dedupeKey: 'ecm-exception:ex-1' });
    expect(r).toEqual({ id: 'open-1', recipientCount: 11, deduped: true });
    expect(t.prisma.notification.create).not.toHaveBeenCalled();
  });

  it('treats a race on the open-key index as a duplicate, not an error', async () => {
    const t = make();
    t.prisma.user.findMany.mockResolvedValue([{ id: 'u1' }]);
    t.prisma.notification.findFirst.mockResolvedValueOnce(null).mockResolvedValueOnce({ id: 'winner' });
    t.prisma.notification.create.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError('unique', { code: 'P2002', clientVersion: 'x' }),
    );
    await expect(
      t.svc.notifyUsers({ ...base, recipientUserIds: ['u1'], dedupeKey: 'k' }),
    ).resolves.toEqual({ id: 'winner', recipientCount: 0, deduped: true });
  });

  it('does not send a kind the organisation switched off', async () => {
    const t = make();
    t.prisma.notificationKindSetting.findUnique.mockResolvedValue({ kind: 'visit.late_start', enabled: false });
    const r = await t.svc.notifyUsers({ ...base, recipientUserIds: ['u1'], kind: 'visit.late_start' });
    expect(r.skipped).toBe('KIND_DISABLED');
    expect(t.prisma.user.findMany).not.toHaveBeenCalled();
  });

  it('stores kind, subject and key so the bell can group and the reconciler can resolve', async () => {
    const t = make();
    t.prisma.user.findMany.mockResolvedValue([{ id: 'u1' }]);
    t.prisma.notification.create.mockResolvedValue(created(['u1']));
    await t.svc.notifyUsers({
      ...base,
      recipientUserIds: ['u1'],
      kind: 'ecm.potential_missed',
      subject: { type: 'ScheduledJob', id: 'job-1' },
      dedupeKey: 'ecm-exception:ex-1',
    });
    expect(t.prisma.notification.create.mock.calls[0][0].data).toMatchObject({
      kind: 'ecm.potential_missed',
      subjectType: 'ScheduledJob',
      subjectId: 'job-1',
      dedupeKey: 'ecm-exception:ex-1',
    });
    expect(t.gateway.emitNotificationNew.mock.calls[0][1]).toMatchObject({ subjectId: 'job-1', resolvedAt: null });
  });

  it('resolves for every recipient with the reason, and refreshes their unread counts', async () => {
    const t = make();
    t.prisma.notification.findMany.mockResolvedValue([
      { id: 'n1', recipients: [{ userId: 'u1' }, { userId: 'u2' }] },
    ]);
    t.prisma.notificationRecipient.count.mockResolvedValue(4);
    const n = await t.svc.resolve({ subjectType: 'ScheduledJob', subjectId: 'job-1', kinds: ['visit.late_start'], reason: 'Checked in at 13:42' });
    expect(n).toBe(1);
    expect(t.prisma.notification.findMany.mock.calls[0][0].where).toMatchObject({
      resolvedAt: null,
      subjectType: 'ScheduledJob',
      subjectId: 'job-1',
      kind: { in: ['visit.late_start'] },
    });
    expect(t.prisma.notification.updateMany.mock.calls[0][0].data).toMatchObject({ resolvedReason: 'Checked in at 13:42' });
    expect(t.gateway.emitNotificationResolved).toHaveBeenCalledTimes(2);
    expect(t.gateway.emitUnreadCount).toHaveBeenCalledWith('u1', 4);
  });

  it('resolve without a target does nothing', async () => {
    const t = make();
    await expect(t.svc.resolve({ reason: 'x' })).resolves.toBe(0);
    expect(t.prisma.notification.findMany).not.toHaveBeenCalled();
  });

  it('unread count leaves out resolved and expired alerts', async () => {
    const t = make();
    await t.svc.getUnreadCount('u1');
    const where = t.prisma.notificationRecipient.count.mock.calls[0][0].where;
    expect(where.notification.resolvedAt).toBeNull();
    expect(where.notification.OR).toEqual([{ expiresAt: null }, { expiresAt: { gt: expect.any(Date) } }]);
  });
});

describe('notification kind settings', () => {
  function settings(roleKeys: string[]) {
    const prisma: any = {
      notificationKindSetting: {
        findMany: jest.fn().mockResolvedValue([]),
        findUnique: jest.fn().mockResolvedValue(null),
        upsert: jest.fn().mockImplementation(({ create }) => create),
      },
      user: { findMany: jest.fn().mockResolvedValue([]) },
    };
    const audit: any = { logAudit: jest.fn() };
    const user = { id: 'u1', roleKeys, permissions: [] } as any;
    return { prisma, audit, user, svc: new NotificationKindSettingsService(prisma, audit) };
  }

  it('lists every kind with its default', async () => {
    const t = settings(['ADMIN']);
    const rows = await t.svc.list();
    const missed = rows.find((r) => r.kind === 'ecm.potential_missed')!;
    expect(missed).toMatchObject({ label: 'Potential missed visit', enabled: true, isDefault: true, safetyCritical: true });
  });

  it('a safety alert can only be switched off by a Manager or above', async () => {
    const t = settings(['CARE_COORDINATOR']);
    await expect(t.svc.update(t.user, 'ecm.potential_missed', false, 'Covered by the on-call rota')).rejects.toThrow(/Manager or above/);
  });

  it('switching off a safety alert needs a reason, and is audited with it', async () => {
    const t = settings(['MANAGER']);
    await expect(t.svc.update(t.user, 'ecm.potential_missed', false, '')).rejects.toThrow(/reason/);
    await t.svc.update(t.user, 'ecm.potential_missed', false, 'Covered by the on-call rota this week');
    expect(t.audit.logAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'notification_kind_setting_updated',
        description: 'Turned off the "Potential missed visit" alert: Covered by the on-call rota this week',
        oldValues: expect.objectContaining({ kind: 'ecm.potential_missed', enabled: true }),
      }),
    );
  });

  it('a non-safety kind can be switched off without a reason', async () => {
    const t = settings(['CARE_COORDINATOR']);
    await expect(t.svc.update(t.user, 'visit.reset', false)).resolves.toEqual({ kind: 'visit.reset', enabled: false });
  });

  it('refuses an unknown kind', async () => {
    const t = settings(['ADMIN']);
    await expect(t.svc.update(t.user, 'nope', true)).rejects.toThrow(/Unknown/);
  });
});
