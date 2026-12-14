import { NotificationModule, NotificationType } from '@prisma/client';
import { NotificationsService, kindFromEventType } from './notifications.service';
import { SurveyNoticesReconciler } from '../surveys/survey-notices.reconciler';
import { ServiceUserCalendarNotificationHook } from '../service-user-calendar/service-user-calendar-notification.hook';

/** NTF-026 (surveys), NTF-031 (calendar), and the engine behaviour they rely on. */
describe('engine: every notice has a kind and a subject; running counts update in place', () => {
  function make() {
    const prisma: any = {
      user: { findMany: jest.fn().mockResolvedValue([{ id: 'u1' }]) },
      notification: {
        create: jest.fn().mockResolvedValue({ id: 'n1', recipients: [{ id: 'r', userId: 'u1', readAt: null, dismissedAt: null }], createdAt: new Date() }),
        findFirst: jest.fn().mockResolvedValue(null),
        update: jest.fn().mockResolvedValue({ id: 'n1', type: 'SYSTEM_MESSAGE', kind: 'survey.response_submitted', createdAt: new Date(), recipients: [{ userId: 'u1', readAt: null, dismissedAt: null }] }),
      },
      notificationRecipient: { update: jest.fn(), updateMany: jest.fn(), count: jest.fn().mockResolvedValue(1) },
      notificationPreference: { findUnique: jest.fn().mockResolvedValue(null) },
      notificationKindPreference: { findUnique: jest.fn().mockResolvedValue(null) },
      notificationKindSetting: { findUnique: jest.fn().mockResolvedValue(null) },
    };
    const gateway: any = { emitNotificationNew: jest.fn(), emitUnreadCount: jest.fn() };
    return { prisma, gateway, svc: new NotificationsService(prisma, { logAudit: jest.fn() } as never, gateway) };
  }
  const base = { recipientUserIds: ['u1'], type: NotificationType.SYSTEM_MESSAGE, title: 't', message: 'm', module: NotificationModule.SYSTEM };

  it('derives the kind from the event type and the subject from the record', async () => {
    const t = make();
    await t.svc.notifyUsers({ ...base, recordType: 'Survey', recordId: 's1', metadata: { eventType: 'SURVEY_CALL_LIST' } });
    expect(t.prisma.notification.create.mock.calls[0][0].data).toMatchObject({ kind: 'survey.call_list', subjectType: 'Survey', subjectId: 's1' });
    expect(kindFromEventType('CARER_SIGNUP_REQUESTED')).toBe('carer.signup_requested');
  });

  it('refreshOpen updates the open notice and shows it as new again, instead of sending another', async () => {
    const t = make();
    t.prisma.notification.findFirst.mockResolvedValue({ id: 'n1', _count: { recipients: 3 } });
    const r = await t.svc.notifyUsers({ ...base, title: 'Survey answers — Staff', message: '13 of 40 have answered.', dedupeKey: 'survey-answers:s1:2026-12-09', refreshOpen: true });
    expect(r).toMatchObject({ id: 'n1', deduped: true });
    expect(t.prisma.notification.create).not.toHaveBeenCalled();
    expect(t.prisma.notification.update.mock.calls[0][0].data).toMatchObject({ message: '13 of 40 have answered.' });
    expect(t.prisma.notificationRecipient.updateMany).toHaveBeenCalledWith({ where: { notificationId: 'n1', dismissedAt: null }, data: { readAt: null } });
    // Quiet: the running count never rings.
    expect(t.gateway.emitNotificationNew.mock.calls[0][1]).toMatchObject({ playSound: false });
  });
});

describe('survey notices follow what they ask for', () => {
  function make(prismaOver: Record<string, unknown>) {
    const prisma: any = { notification: { findMany: jest.fn() }, ...prismaOver };
    const notifications: any = { resolve: jest.fn().mockResolvedValue(1) };
    return { prisma, notifications, rec: new SurveyNoticesReconciler(prisma, notifications) };
  }

  it('a follow-up with an outcome, a closed action, a finished call list and a later send are all resolved', async () => {
    const t = make({
      surveyAlert: { findUnique: jest.fn().mockResolvedValue({ outcomeKind: 'CONTACTED' }) },
      surveyAction: { findUnique: jest.fn().mockResolvedValue({ status: 'OPEN', ownerUserId: 'new-owner' }) },
      survey: { findUnique: jest.fn().mockResolvedValue({ status: 'ACTIVE', distributedAt: new Date('2026-12-09T10:00:00Z'), deletedAt: null }) },
      roleTask: { findFirst: jest.fn().mockResolvedValue(null) },
    });
    t.prisma.notification.findMany.mockResolvedValue([
      { id: 'a', kind: 'survey.alert_raised', recordType: 'SurveyAlert', recordId: 'al', metadata: {}, createdAt: new Date(), recipients: [] },
      { id: 'b', kind: 'survey.action_assigned', recordType: 'SurveyAction', recordId: 'ac', metadata: {}, createdAt: new Date(), recipients: [{ userId: 'old-owner' }] },
      { id: 'c', kind: 'survey.call_list', recordType: 'Survey', recordId: 's1', metadata: { surveyId: 's1' }, createdAt: new Date(), recipients: [] },
      { id: 'd', kind: 'survey.distribution_failed', recordType: 'Survey', recordId: 's1', metadata: { surveyId: 's1' }, createdAt: new Date('2026-12-09T09:00:00Z'), recipients: [] },
    ]);
    await expect(t.rec.run()).resolves.toBe(4);
    expect(t.notifications.resolve).toHaveBeenCalledWith({ ids: ['a'], reason: 'Follow-up dealt with' });
    expect(t.notifications.resolve).toHaveBeenCalledWith({ ids: ['b'], reason: 'Given to someone else' });
    expect(t.notifications.resolve).toHaveBeenCalledWith({ ids: ['c'], reason: 'Done' });
    expect(t.notifications.resolve).toHaveBeenCalledWith({ ids: ['d'], reason: 'Sent since' });
  });
});

describe('calendar: a reminder at the reminder time, not on every edit', () => {
  const su = { firstName: 'Harry', lastName: 'Max', preferredName: null, keyWorkerId: 'emp-k', namedNurseId: null, locationId: 'loc' };
  function make(events: unknown[]) {
    const prisma: any = {
      serviceUserCalendarEvent: { findMany: jest.fn().mockResolvedValue(events), findUnique: jest.fn() },
      employeePersonalDetail: { findFirst: jest.fn().mockResolvedValue({ email: 'k@x.test' }) },
      user: { findFirst: jest.fn().mockResolvedValue({ id: 'kw-user' }) },
      organisationGeneralSettings: { findFirst: jest.fn().mockResolvedValue({ timezone: 'Europe/London', dateDisplayFormat: null }) },
      notification: { findMany: jest.fn().mockResolvedValue([]) },
    };
    const notifications: any = { notifyUsers: jest.fn().mockResolvedValue({ id: 'n', recipientCount: 1 }), resolve: jest.fn() };
    return { prisma, notifications, hook: new ServiceUserCalendarNotificationHook(prisma, notifications) };
  }
  const now = new Date('2026-12-09T09:00:00Z');
  const event = (over: Record<string, unknown>) => ({
    id: 'ev1', serviceUserId: 'su1', title: 'GP appointment', startDateTime: new Date('2026-12-09T10:00:00Z'), allDay: false, location: 'Croydon Health Centre',
    status: 'SCHEDULED', reminderBeforeMinutes: 60, notifyKeyWorker: true, notifyNamedNurse: false, notifyManager: false,
    eventType: { code: 'GP_APPOINTMENT', name: 'GP appointment' }, serviceUser: su, ...over,
  });

  it('sends the reminder once it is due, keyed to the event and its time', async () => {
    const t = make([event({})]);
    await t.hook.runReminders(now);
    expect(t.notifications.notifyUsers).toHaveBeenCalledWith(
      expect.objectContaining({
        recipientUserIds: ['kw-user'],
        kind: 'calendar.reminder',
        title: 'Reminder: GP appointment — Harry Max',
        message: '09/12/2026 at 10:00, Croydon Health Centre.',
        dedupeKey: 'calendar-reminder:ev1:2026-12-09T10:00:00.000Z',
      }),
    );
  });

  it('does not send before the reminder time', async () => {
    const t = make([event({ reminderBeforeMinutes: 30 })]);
    await t.hook.runReminders(now);
    expect(t.notifications.notifyUsers).not.toHaveBeenCalled();
  });

  it('an edit updates the one "added" notice in place; cancelling resolves it', async () => {
    const t = make([]);
    await t.hook.onEventSaved(event({}) as never, su, 'actor');
    expect(t.notifications.notifyUsers).toHaveBeenCalledWith(expect.objectContaining({ kind: 'calendar.added', dedupeKey: 'calendar-added:ev1', refreshOpen: true }));
    await t.hook.onEventSaved(event({ status: 'CANCELLED' }) as never, su, 'actor');
    expect(t.notifications.resolve).toHaveBeenCalledWith(expect.objectContaining({ subjectType: 'ServiceUserCalendarEvent', subjectId: 'ev1', reason: 'Cancelled' }));
  });
});
