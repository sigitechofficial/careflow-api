import { MESSAGE_KINDS } from '../message-delivery/message-kinds';
import { CALENDAR_APP_NOTICE_TYPE, CALENDAR_PUSH_KIND, CalendarAppNoticesService } from './calendar-app-notices.service';
import { ServiceUserCalendarNotificationHook } from './service-user-calendar-notification.hook';

const NOW = new Date('2026-12-16T09:00:00Z');
const START = new Date('2026-12-18T10:00:00Z');

/** In-memory inbox: a push is kept there first, as FcmPushService does. */
function make(opts: { setting?: string; withApp?: string[]; userOf?: Record<string, string> } = {}) {
  const inbox: Array<{ employeeId: string; data: Record<string, string>; title: string; body: string }> = [];
  const withApp = opts.withApp ?? ['emp-k', 'emp-n'];
  const userOf = opts.userOf ?? { 'emp-k': 'user-k' };
  const prisma: any = {
    employeePortalAccount: {
      findMany: jest.fn(async ({ where }: any) =>
        where.employeeId.in.filter((id: string) => withApp.includes(id)).map((employeeId: string) => ({ employeeId })),
      ),
    },
    employeeNotification: {
      findMany: jest.fn(async ({ where }: any) =>
        inbox.filter((r) => r.data.calendarEventId === where.data.equals).reverse(),
      ),
    },
    employeePersonalDetail: {
      findFirst: jest.fn(async ({ where }: any) => ({ email: `${where.employeeId}@x.test`, firstName: 'Abeeha', lastName: where.employeeId })),
    },
    user: {
      findFirst: jest.fn(async ({ where }: any) => {
        const id = userOf[String(where.email.equals).split('@')[0]];
        return id ? { id } : null;
      }),
      findMany: jest.fn(async () => [{ id: 'mgr', firstName: 'Reg', lastName: 'Manager', email: 'm@x.test' }]),
    },
    role: { findMany: jest.fn(async () => [{ id: 'role-rm', systemKey: 'REGISTERED_MANAGER' }]) },
    userRole: { findMany: jest.fn(async () => [{ userId: 'mgr', roleId: 'role-rm' }]) },
    userLocation: { findMany: jest.fn(async () => []) },
    organisationGeneralSettings: { findFirst: jest.fn().mockResolvedValue({ timezone: 'Europe/London', dateDisplayFormat: null }) },
    serviceUserCalendarEvent: { findMany: jest.fn().mockResolvedValue([]), findUnique: jest.fn() },
    notification: { findMany: jest.fn().mockResolvedValue([]) },
  };
  const push: any = {
    sendToEmployees: jest.fn(async (ids: string[], p: any) => {
      for (const employeeId of ids) inbox.push({ employeeId, ...p });
    }),
  };
  const policies: any = { value: jest.fn().mockResolvedValue(opts.setting ?? 'ON') };
  const notifications: any = { notifyUsers: jest.fn().mockResolvedValue({ id: 'n' }), resolve: jest.fn().mockResolvedValue(0) };
  const hook = new ServiceUserCalendarNotificationHook(prisma, notifications, new CalendarAppNoticesService(prisma, push, policies));
  return { prisma, push, inbox, hook, notifications };
}

const su = { firstName: 'Harry', lastName: 'Max', preferredName: null, keyWorkerId: 'emp-k', namedNurseId: 'emp-n', locationId: 'loc' };
const event = (over: Record<string, unknown> = {}) =>
  ({
    id: 'ev1', serviceUserId: 'su1', title: 'Blood test', startDateTime: START, allDay: false, location: 'Croydon',
    status: 'SCHEDULED', reminderBeforeMinutes: 60, notifyKeyWorker: true, notifyNamedNurse: false, notifyManager: false,
    eventType: { code: 'GP_APPOINTMENT', name: 'GP appointment' }, serviceUser: su, ...over,
  }) as never;

beforeEach(() => jest.useFakeTimers({ now: NOW }));
afterEach(() => jest.useRealTimers());

describe('CAL-2: event notices in the Care app', () => {
  it('tells only the people ticked, with who, what, when and where', async () => {
    const t = make();
    await t.hook.onEventSaved(event(), su, 'office');
    expect(t.inbox).toHaveLength(1);
    expect(t.inbox[0]).toMatchObject({
      employeeId: 'emp-k',
      title: 'GP appointment — Harry Max',
      body: 'Added to the calendar for 18/12/2026 at 10:00, Croydon.',
      data: { type: CALENDAR_APP_NOTICE_TYPE, calendarEventId: 'ev1' },
    });
    expect(t.push.sendToEmployees.mock.calls[0][2]).toBe(CALENDAR_PUSH_KIND);
  });

  it('reaches an employee who has no website account', async () => {
    const t = make();
    await t.hook.onEventSaved(event({ notifyKeyWorker: false, notifyNamedNurse: true }), su, 'office');
    expect(t.inbox.map((r) => r.employeeId)).toEqual(['emp-n']);
    expect(t.notifications.notifyUsers).not.toHaveBeenCalled();
  });

  it('saving again or editing the notes sends nothing; moving it does', async () => {
    const t = make();
    await t.hook.onEventSaved(event(), su, 'office');
    await t.hook.onEventSaved(event({ description: 'Fasting' }), su, 'office');
    expect(t.inbox).toHaveLength(1);
    await t.hook.onEventSaved(event({ startDateTime: new Date('2026-12-19T11:30:00Z') }), su, 'office');
    expect(t.inbox[1]).toMatchObject({ title: 'Changed: GP appointment — Harry Max', body: 'Now 19/12/2026 at 11:30, Croydon.' });
  });

  it('someone ticked later is told it was added', async () => {
    const t = make();
    await t.hook.onEventSaved(event(), su, 'office');
    await t.hook.onEventSaved(event({ notifyNamedNurse: true }), su, 'office');
    expect(t.inbox.map((r) => [r.employeeId, r.data.stage])).toEqual([['emp-k', 'added'], ['emp-n', 'added']]);
  });

  it('cancelling tells everyone who was told, once; putting it back on tells them again', async () => {
    const t = make();
    await t.hook.onEventSaved(event(), su, 'office');
    await t.hook.onEventSaved(event({ status: 'CANCELLED' }), su, 'office');
    await t.hook.onEventSaved(event({ status: 'CANCELLED' }), su, 'office');
    expect(t.inbox.map((r) => r.data.stage)).toEqual(['added', 'cancelled']);
    expect(t.inbox[1].title).toBe('Cancelled: GP appointment — Harry Max');
    await t.hook.onEventSaved(event(), su, 'office');
    expect(t.inbox[2].data.stage).toBe('added');
  });

  it('deleting a coming event tells them; completing it, or deleting one that has passed, does not', async () => {
    const t = make();
    await t.hook.onEventSaved(event(), su, 'office');
    await t.hook.onEventSaved(event({ status: 'COMPLETED' }), su, 'office');
    expect(t.inbox).toHaveLength(1);
    await t.hook.appCalledOff(event({ startDateTime: new Date('2026-12-15T10:00:00Z') }), su, 'REMOVED');
    expect(t.inbox).toHaveLength(1);
    await t.hook.appCalledOff(event(), su, 'REMOVED');
    expect(t.inbox[1].data.stage).toBe('cancelled');
  });

  it('completing an event on the website clears its notice and does not send a new one', async () => {
    const t = make();
    await t.hook.onEventSaved(event({ status: 'COMPLETED' }), su, 'office');
    expect(t.notifications.resolve).toHaveBeenCalledWith(expect.objectContaining({ subjectId: 'ev1', reason: 'Now completed' }));
    expect(t.notifications.notifyUsers).not.toHaveBeenCalled();
  });

  it('reminds once at the reminder time, and again only if the event moves', async () => {
    const t = make();
    const soon = event({ startDateTime: new Date('2026-12-16T09:30:00Z') });
    t.prisma.serviceUserCalendarEvent.findMany.mockResolvedValue([soon]);
    await t.hook.runReminders(NOW);
    await t.hook.runReminders(NOW);
    expect(t.inbox).toHaveLength(1);
    expect(t.inbox[0]).toMatchObject({ title: 'Reminder: GP appointment — Harry Max', body: '16/12/2026 at 09:30, Croydon.' });
    t.prisma.serviceUserCalendarEvent.findMany.mockResolvedValue([event({ startDateTime: new Date('2026-12-16T09:45:00Z') })]);
    await t.hook.runReminders(NOW);
    expect(t.inbox).toHaveLength(2);
  });

  it('says nothing about an event already under way, to the person who added it, or with the setting off', async () => {
    const past = make();
    await past.hook.onEventSaved(event({ startDateTime: new Date('2026-12-16T08:00:00Z') }), su, 'office');
    expect(past.inbox).toHaveLength(0);
    const own = make();
    await own.hook.onEventSaved(event(), su, 'user-k');
    expect(own.inbox).toHaveLength(0);
    const off = make({ setting: 'OFF' });
    await off.hook.onEventSaved(event(), su, 'office');
    expect(off.inbox).toHaveLength(0);
    expect(off.notifications.notifyUsers).toHaveBeenCalled();
  });

  it('skips someone whose Care app is off or who has left', async () => {
    const t = make({ withApp: [] });
    await t.hook.onEventSaved(event(), su, 'office');
    expect(t.push.sendToEmployees).not.toHaveBeenCalled();
    expect(t.prisma.employeePortalAccount.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ isEnabled: true, deletedAt: null, approvalStatus: 'APPROVED', employee: { deletedAt: null, isActive: true } }) }),
    );
  });

  it('"Manager" includes the Registered Manager', async () => {
    const t = make();
    await t.hook.onEventSaved(event({ notifyKeyWorker: false, notifyManager: true }), su, 'office');
    expect(t.prisma.role.findMany.mock.calls[0][0].where.systemKey.in).toEqual(
      expect.arrayContaining(['ADMIN', 'MANAGER', 'BRANCH_ADMIN', 'REGISTERED_MANAGER']),
    );
    expect(t.notifications.notifyUsers).toHaveBeenCalledWith(expect.objectContaining({ recipientUserIds: ['mgr'] }));
  });

  it('says who each box reaches, and where', async () => {
    const t = make();
    await expect(t.hook.notifyOptions({ ...su, namedNurseId: null }, 'user-k')).resolves.toEqual({
      careAppNotices: true,
      keyWorker: { name: 'Abeeha emp-k', website: true, careApp: true, isYou: true },
      namedNurse: null,
      managers: [{ name: 'Reg Manager', isYou: false }],
    });
    const off = make({ setting: 'OFF', userOf: {} });
    const r = await off.hook.notifyOptions(su, 'office');
    expect(r.keyWorker).toMatchObject({ website: false, careApp: false });
  });

  it('has its Message delivery switch', () => {
    expect(MESSAGE_KINDS.some((k) => k.channel === 'PUSH' && k.key === CALENDAR_PUSH_KIND)).toBe(true);
  });
});
