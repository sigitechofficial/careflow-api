import { NotificationModule, NotificationType } from '@prisma/client';
import { NotificationsService } from './notifications.service';
import { VisitAlertsService, visitAlertEmailHtml } from './visit-alerts.service';
import { carerPushText } from './carer-push-text';

/**
 * NTF-023 (choices by alert, not by shared type), NTF-024 (email and text), NTF-025 (one carer
 * message per change, one channel).
 */
function svc(over: Record<string, any> = {}) {
  const prisma: any = {
    user: { findMany: jest.fn().mockResolvedValue([{ id: 'u1' }]) },
    notification: { create: jest.fn(), findFirst: jest.fn().mockResolvedValue(null) },
    notificationRecipient: { update: jest.fn(), count: jest.fn().mockResolvedValue(0) },
    notificationPreference: { findUnique: jest.fn().mockResolvedValue(null) },
    notificationKindPreference: { findUnique: jest.fn().mockResolvedValue(null), findMany: jest.fn().mockResolvedValue([]), upsert: jest.fn() },
    notificationKindSetting: { findUnique: jest.fn().mockResolvedValue(null), findMany: jest.fn().mockResolvedValue([]) },
    ...over,
  };
  const gateway: any = { emitNotificationNew: jest.fn(), emitUnreadCount: jest.fn() };
  const audit: any = { logAudit: jest.fn() };
  return { prisma, svc: new NotificationsService(prisma, audit, gateway) };
}

const base = {
  recipientUserIds: ['u1'],
  type: NotificationType.SCHEDULE_UNALLOCATED_VISIT,
  title: 't',
  message: 'm',
  module: NotificationModule.SCHEDULING,
};

describe('choices by alert kind (NTF-023)', () => {
  it('muting the shared "unallocated visit" type no longer silences a safety alert', async () => {
    const t = svc();
    t.prisma.notificationPreference.findUnique.mockResolvedValue({ inAppEnabled: false, soundEnabled: false });
    t.prisma.notification.create.mockResolvedValue({ id: 'n1', recipients: [{ id: 'r', userId: 'u1', readAt: null, dismissedAt: null }], createdAt: new Date() });
    const r = await t.svc.notifyUsers({ ...base, kind: 'ecm.potential_missed' });
    expect(r.id).toBe('n1');
  });

  it('a user can mute a non-safety kind without muting the others of the same type', async () => {
    const t = svc();
    t.prisma.notificationKindPreference.findUnique.mockResolvedValue({ inAppEnabled: false, soundEnabled: false });
    await expect(t.svc.notifyUsers({ ...base, kind: 'schedule.rota_impact' })).resolves.toMatchObject({ skipped: 'NO_RECIPIENTS' });
  });

  it('refuses to take a safety alert off a user\'s bell, and says where it is managed', async () => {
    const t = svc();
    await expect(t.svc.updateMyKindPreferences('u1', [{ kind: 'ecm.carer_sos', inAppEnabled: false }])).rejects.toThrow(
      /safety alert and always shows in the bell/,
    );
  });

  it('lists every kind with the user\'s choices; safety alerts always on the bell', async () => {
    const t = svc();
    t.prisma.notificationKindPreference.findMany.mockResolvedValue([{ kind: 'visit.late_start', inAppEnabled: true, soundEnabled: false, emailEnabled: false, smsEnabled: true }]);
    const rows = await t.svc.getMyKindPreferences('u1');
    expect(rows.find((r) => r.kind === 'visit.late_start')).toMatchObject({ inAppEnabled: true, soundEnabled: false, emailEnabled: false, smsEnabled: true, channels: ['EMAIL', 'TEXT'] });
    expect(rows.find((r) => r.kind === 'calloff.request')).toMatchObject({ channels: [], emailEnabled: false, smsEnabled: false });
  });

  it('email follows the organisation unless the user opted out; texts are opt-in', async () => {
    const t = svc();
    t.prisma.notificationKindPreference.findMany.mockResolvedValue([
      { userId: 'a', emailEnabled: false, smsEnabled: true },
      { userId: 'b', emailEnabled: null, smsEnabled: null },
    ]);
    await expect(t.svc.channelRecipients(['a', 'b', 'c'], 'ecm.potential_missed', 'EMAIL')).resolves.toEqual(['b', 'c']);
    await expect(t.svc.channelRecipients(['a', 'b', 'c'], 'ecm.potential_missed', 'TEXT')).resolves.toEqual(['a']);
    await expect(t.svc.channelRecipients(['a'], 'calloff.request', 'EMAIL')).resolves.toEqual([]);
  });
});

describe('visit alerts by email and text (NTF-024)', () => {
  function make() {
    const prisma: any = {
      user: { findMany: jest.fn().mockResolvedValue([{ email: 'mgr@x.test' }]) },
      employeePersonalDetail: { findMany: jest.fn().mockResolvedValue([{ mobileTelephone: '07700900123' }]) },
    };
    const notifications: any = { channelRecipients: jest.fn().mockResolvedValue(['u1']) };
    const mail: any = { send: jest.fn().mockResolvedValue({ messageId: 'm' }) };
    const texts: any = { send: jest.fn().mockResolvedValue({ sent: true }) };
    return { prisma, mail, texts, svc: new VisitAlertsService(prisma, notifications, mail, texts) };
  }

  it('sends the same title and words as the bell, as the visit-alerts message kind', async () => {
    const t = make();
    const r = await t.svc.sendChannels({
      kind: 'ecm.potential_missed',
      title: 'Potential missed visit — Margaret Okafor-Test',
      message: 'No check-in yet. Planned 07/12/2026, 17:00–18:00.',
      href: '/ecm/live?tab=exceptions',
      recipientUserIds: ['u1'],
      email: true,
      text: true,
    });
    expect(r).toEqual({ emailed: 1, texted: 1 });
    expect(t.mail.send).toHaveBeenCalledWith(expect.objectContaining({ to: 'mgr@x.test', subject: 'Potential missed visit — Margaret Okafor-Test', kind: 'visit-alerts' }));
    expect(t.texts.send).toHaveBeenCalledWith({ to: '07700900123', body: 'Potential missed visit — Margaret Okafor-Test. No check-in yet. Planned 07/12/2026, 17:00–18:00.', kind: 'visit-alerts' });
  });

  it('sends nothing when the organisation has the channel off', async () => {
    const t = make();
    await t.svc.sendChannels({ kind: 'ecm.potential_missed', title: 't', message: 'm', href: null, recipientUserIds: ['u1'], email: false, text: false });
    expect(t.mail.send).not.toHaveBeenCalled();
    expect(t.texts.send).not.toHaveBeenCalled();
  });

  it('escapes the email body', () => {
    expect(visitAlertEmailHtml('<b>', 'a & b', null)).toContain('&lt;b&gt;');
    expect(visitAlertEmailHtml('t', 'a & b', null)).toContain('a &amp; b');
  });
});

describe('carer push wording (NTF-025)', () => {
  const display = { timeZone: 'Europe/London', dateFormat: 'DD_MM_YYYY' } as const;
  const visit = { clientName: 'Margaret Okafor-Test', plannedStart: new Date('2026-12-07T17:00:00Z'), plannedEnd: new Date('2026-12-07T18:00:00Z') };

  it('names the client, day and time instead of the slot name, the same whoever made the change', () => {
    expect(carerPushText('REMOVED', visit, display)).toEqual({
      title: 'Visit removed from your rota',
      body: 'Margaret Okafor-Test, 07/12/2026, 17:00–18:00. You no longer need to go.',
    });
    expect(carerPushText('CALLED_OFF', visit, display).title).toBe('Visit called off');
    expect(carerPushText('TIME_CHANGED', visit, display).body).toBe('Margaret Okafor-Test is now 07/12/2026, 17:00–18:00.');
    expect(carerPushText('ASSIGNED', visit, display, { role: 'lead' }).body).toBe('Margaret Okafor-Test, 07/12/2026, 17:00–18:00. You are the lead carer.');
    expect(carerPushText('LEAD_CHANGED', visit, display, { leadName: 'Liam Walsh' }).body).toBe(
      'Liam Walsh is now the lead carer for Margaret Okafor-Test, 07/12/2026, 17:00–18:00.',
    );
  });
});
