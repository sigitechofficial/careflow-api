import { IncidentActionOverdueService, overdueByMinutes } from './incident-action-overdue.service';

/** SET-2: "Alert when incident actions are overdue". */
describe('overdueByMinutes', () => {
  const tz = 'Europe/London';
  it('an action due on a day is overdue when that day ends for the organisation', () => {
    const due = new Date('2027-07-05T00:00:00Z');
    expect(overdueByMinutes(due, new Date('2027-07-05T15:00:00Z'), 30, tz)).toBe(false);
    // Summer time: the day ends at 23:00 UTC.
    expect(overdueByMinutes(due, new Date('2027-07-05T23:20:00Z'), 30, tz)).toBe(false);
    expect(overdueByMinutes(due, new Date('2027-07-05T23:31:00Z'), 30, tz)).toBe(true);
  });
  it('an action with a time is overdue from that time', () => {
    const due = new Date('2027-07-05T10:00:00.500Z');
    expect(overdueByMinutes(due, new Date('2027-07-05T10:29:00Z'), 30, tz)).toBe(false);
    expect(overdueByMinutes(due, new Date('2027-07-05T10:31:00Z'), 30, tz)).toBe(true);
  });
});

describe('overdue incident action alerts', () => {
  const now = new Date('2027-07-10T09:00:00Z');
  const action = {
    id: 'a1',
    title: 'Review moving and handling plan',
    dueDate: new Date('2027-07-05T00:00:00Z'),
    assignedEmployeeId: 'e1',
    incident: { id: 'i1', referenceNumber: 'INC-2027-0001', privacyLevel: 'NORMAL' },
  };
  const key = 'incident-action-overdue:a1:2027-07-05T00:00:00.000Z';

  function make(o: { on?: boolean; late?: object[]; open?: object[]; sent?: string[]; now?: object[] } = {}) {
    const prisma = {
      organisationGeneralSettings: {
        findFirst: jest.fn(async () => ({
          alertActionsOverdueEnabled: o.on ?? true,
          alertActionsOverdueMinutes: 30,
          timezone: 'Europe/London',
          dateDisplayFormat: 'DD_MM_YYYY',
        })),
      },
      incidentAction: {
        findMany: jest.fn(async ({ where }: { where: { id?: unknown } }) => (where.id ? (o.now ?? []) : (o.late ?? [action]))),
      },
      notification: {
        findMany: jest.fn(async ({ where }: { where: { dedupeKey?: unknown } }) =>
          where.dedupeKey ? (o.sent ?? []).map((dedupeKey) => ({ dedupeKey })) : (o.open ?? []),
        ),
      },
      employeePersonalDetail: { findFirst: jest.fn(async () => ({ firstName: 'Abeeha', lastName: 'Test' })) },
    };
    const notifications = {
      isKindEnabled: jest.fn(async () => true),
      notifyUsers: jest.fn(async (_: Record<string, unknown>) => ({ id: 'n1', recipientCount: 1 })),
      resolve: jest.fn(async () => 1),
    };
    const incidents = { notifiableManagerIds: jest.fn(async () => ['m1']) };
    return { svc: new IncidentActionOverdueService(prisma as never, notifications as never, incidents as never), notifications, incidents };
  }

  it('off: nothing is sent', async () => {
    const t = make({ on: false });
    expect(await t.svc.run(now)).toEqual({ alerted: 0, resolved: 0 });
    expect(t.notifications.notifyUsers).not.toHaveBeenCalled();
  });

  it('tells the managers who may open the incident, once for each due date', async () => {
    const t = make();
    expect(await t.svc.run(now)).toEqual({ alerted: 1, resolved: 0 });
    expect(t.notifications.notifyUsers.mock.calls[0][0]).toMatchObject({
      recipientUserIds: ['m1'],
      title: 'Incident action overdue — INC-2027-0001',
      message: 'Review moving and handling plan. Due 05/07/2027. Responsible: Abeeha Test.',
      dedupeKey: key,
    });
    const again = make({ sent: [key] });
    expect((await again.svc.run(now)).alerted).toBe(0);
  });

  it('a confidential incident: no details in the alert', async () => {
    const t = make({ late: [{ ...action, incident: { ...action.incident, privacyLevel: 'RESTRICTED' } }] });
    await t.svc.run(now);
    const message = String(t.notifications.notifyUsers.mock.calls[0][0].message);
    expect(message).not.toContain('moving and handling');
    expect(message).not.toContain('Abeeha');
  });

  it('resolves an alert when the action is done or moved, even with the setting off', async () => {
    const open = [{ id: 'n1', subjectId: 'a1', dedupeKey: key }];
    const done = make({ on: false, open, now: [{ id: 'a1', status: 'COMPLETED', dueDate: action.dueDate, deletedAt: null }] });
    expect((await done.svc.run(now)).resolved).toBe(1);
    expect(done.notifications.resolve).toHaveBeenCalledWith({ ids: ['n1'], reason: 'Action completed' });
    const moved = make({ on: false, open, now: [{ id: 'a1', status: 'NOT_STARTED', dueDate: new Date('2027-07-20T00:00:00Z'), deletedAt: null }] });
    await moved.svc.run(now);
    expect(moved.notifications.resolve).toHaveBeenCalledWith({ ids: ['n1'], reason: 'Due date changed' });
    const still = make({ on: false, open, now: [{ id: 'a1', status: 'IN_PROGRESS', dueDate: action.dueDate, deletedAt: null }] });
    await still.svc.run(now);
    expect(still.notifications.resolve).not.toHaveBeenCalled();
  });
});
