import { EcmExceptionLifecycle } from '@prisma/client';
import {
  EcmExceptionLifecycleService,
  lifecycleStamps,
} from './ecm-exception-lifecycle.service';
import { NotificationsService } from '../notifications/notifications.service';

const blank = {
  acknowledgedAt: null,
  acknowledgedById: null,
  firstActionAt: null,
  resolvedAt: null,
  resolvedById: null,
  closedAt: null,
  closedById: null,
};
const at = new Date('2026-12-10T09:00:00Z');

describe('ECM alert lifecycle (A1)', () => {
  it('stamps each transition once and keeps the first acknowledgement', () => {
    expect(
      lifecycleStamps(EcmExceptionLifecycle.ACKNOWLEDGED, blank, 'u1', at),
    ).toEqual({
      firstActionAt: at,
      acknowledgedAt: at,
      acknowledgedById: 'u1',
    });
    const earlier = new Date('2026-12-10T08:00:00Z');
    expect(
      lifecycleStamps(
        EcmExceptionLifecycle.ACKNOWLEDGED,
        {
          ...blank,
          acknowledgedAt: earlier,
          firstActionAt: earlier,
          acknowledgedById: 'u0',
        },
        'u1',
        at,
      ),
    ).toEqual({});
    expect(
      lifecycleStamps(EcmExceptionLifecycle.RESOLVED, blank, 'u1', at),
    ).toMatchObject({
      resolvedAt: at,
      resolvedById: 'u1',
    });
    // Closing is not resolving.
    expect(
      lifecycleStamps(EcmExceptionLifecycle.CLOSED, blank, 'u1', at),
    ).toEqual({
      firstActionAt: at,
      closedAt: at,
      closedById: 'u1',
    });
    expect(
      lifecycleStamps(EcmExceptionLifecycle.ALERT_GENERATED, blank, null, at),
    ).toEqual({});
  });

  function build() {
    const prisma = {
      ecmException: {
        findUnique: jest.fn().mockResolvedValue(blank),
        update: jest.fn(({ data }: { data: Record<string, unknown> }) => ({
          id: 'exc-1',
          ...data,
        })),
      },
      user: {
        findUnique: jest.fn().mockResolvedValue({
          firstName: 'Abeeha',
          lastName: 'Manager',
          email: 'x@y',
        }),
      },
    };
    const notifications = {
      markHandledForRecords: jest.fn().mockResolvedValue(1),
    };
    const svc = new EcmExceptionLifecycleService(
      prisma as never,
      notifications as never,
    );
    return { svc, prisma, notifications };
  }

  it('the bell shows who handled it, for every recipient (D5)', async () => {
    const { svc, prisma, notifications } = build();
    await svc.transition(
      'exc-1',
      EcmExceptionLifecycle.ACKNOWLEDGED,
      { userId: 'u1' },
      { at, data: { resolutionNote: 'On it' } },
    );
    const [[call]] = prisma.ecmException.update.mock.calls as [
      [{ data: Record<string, unknown> }],
    ];
    expect(call.data).toMatchObject({
      lifecycle: 'ACKNOWLEDGED',
      acknowledgedById: 'u1',
      resolutionNote: 'On it',
    });
    expect(notifications.markHandledForRecords).toHaveBeenCalledWith(
      'EcmException',
      ['exc-1'],
      {
        action: 'ACKNOWLEDGED',
        byName: 'Abeeha Manager',
        at,
      },
      { removeForOthers: false, actorUserId: 'u1' },
    );
  });

  it('a system change names its reason; a non-handling change leaves the bell alone', async () => {
    const { svc, notifications } = build();
    await svc.transition(
      'exc-1',
      EcmExceptionLifecycle.RESOLVED,
      { systemLabel: "the carer's check-in" },
      { at },
    );
    expect(notifications.markHandledForRecords).toHaveBeenLastCalledWith(
      'EcmException',
      ['exc-1'],
      expect.objectContaining({
        byName: "the carer's check-in",
        action: 'RESOLVED',
      }),
      { removeForOthers: false, actorUserId: null },
    );
    notifications.markHandledForRecords.mockClear();
    await svc.transition('exc-1', EcmExceptionLifecycle.ALERT_GENERATED, {});
    expect(notifications.markHandledForRecords).not.toHaveBeenCalled();
  });

  it('inside a transaction the bell waits for publishHandled after commit', async () => {
    const { svc, notifications } = build();
    const tx = {
      ecmException: {
        findUnique: jest.fn().mockResolvedValue(blank),
        update: jest.fn().mockResolvedValue({ id: 'exc-1' }),
      },
    };
    await svc.transitionMany(
      ['exc-1', 'exc-2'],
      EcmExceptionLifecycle.CLOSED,
      { userId: 'u1' },
      { tx: tx as never },
    );
    expect(tx.ecmException.update).toHaveBeenCalledTimes(2);
    expect(notifications.markHandledForRecords).not.toHaveBeenCalled();
    await svc.publishHandled(
      ['exc-1', 'exc-2'],
      EcmExceptionLifecycle.CLOSED,
      { userId: 'u1' },
      at,
    );
    expect(notifications.markHandledForRecords).toHaveBeenCalledWith(
      'EcmException',
      ['exc-1', 'exc-2'],
      expect.objectContaining({ action: 'CLOSED' }),
      { removeForOthers: false, actorUserId: 'u1' },
    );
  });

  it('a bell failure never undoes the alert change', async () => {
    const { svc, notifications } = build();
    notifications.markHandledForRecords.mockRejectedValue(
      new Error('socket down'),
    );
    await expect(
      svc.transition('exc-1', EcmExceptionLifecycle.CLOSED, { userId: 'u1' }),
    ).resolves.toMatchObject({
      lifecycle: 'CLOSED',
    });
  });
});

describe('HANDLED_ALERT_IN_BELL (A1 / D5 / D19)', () => {
  it('"Remove for others" dismisses it for everyone but the person who handled it', async () => {
    const prisma = {
      ecmException: {
        findUnique: jest.fn().mockResolvedValue(blank),
        update: jest.fn().mockResolvedValue({ id: 'exc-1' }),
      },
      user: {
        findUnique: jest
          .fn()
          .mockResolvedValue({
            firstName: 'Abeeha',
            lastName: 'M',
            email: 'x',
          }),
      },
    };
    const notifications = {
      markHandledForRecords: jest.fn().mockResolvedValue(1),
    };
    const carePolicy = {
      value: jest.fn().mockResolvedValue('REMOVE_FOR_OTHERS'),
    };
    const svc = new EcmExceptionLifecycleService(
      prisma as never,
      notifications as never,
      carePolicy as never,
    );
    await svc.transition('exc-1', EcmExceptionLifecycle.RESOLVED, {
      userId: 'u1',
    });
    expect(carePolicy.value).toHaveBeenCalledWith('HANDLED_ALERT_IN_BELL');
    expect(notifications.markHandledForRecords).toHaveBeenCalledWith(
      'EcmException',
      ['exc-1'],
      expect.objectContaining({ action: 'RESOLVED' }),
      { removeForOthers: true, actorUserId: 'u1' },
    );
  });

  it('the notifications service dismisses the other recipients only', async () => {
    const prisma = {
      notification: {
        findMany: jest
          .fn()
          .mockResolvedValue([
            { id: 'n1', recipients: [{ userId: 'u1' }, { userId: 'u2' }] },
          ]),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      notificationRecipient: {
        findMany: jest
          .fn()
          .mockResolvedValue([
            { id: 'r2', userId: 'u2', notificationId: 'n1' },
          ]),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        count: jest.fn().mockResolvedValue(0),
      },
    };
    const gateway = {
      emitNotificationHandled: jest.fn(),
      emitNotificationDismissed: jest.fn(),
      emitUnreadCount: jest.fn(),
    };
    const svc = Object.create(
      NotificationsService.prototype,
    ) as NotificationsService & Record<string, unknown>;
    svc.prisma = prisma;
    svc.gateway = gateway;
    await svc.markHandledForRecords(
      'EcmException',
      ['exc-1'],
      { action: 'CLOSED', byName: 'Abeeha', at },
      { removeForOthers: true, actorUserId: 'u1' },
    );
    const [[findArgs]] = prisma.notificationRecipient.findMany.mock.calls as [
      [{ where: Record<string, unknown> }],
    ];
    expect(findArgs.where).toMatchObject({
      userId: { not: 'u1' },
      dismissedAt: null,
    });
    expect(gateway.emitNotificationDismissed).toHaveBeenCalledTimes(1);
    expect(gateway.emitNotificationDismissed).toHaveBeenCalledWith(
      'u2',
      expect.objectContaining({ id: 'n1' }),
    );
  });
});

describe('notifications marked handled (A1 / D5)', () => {
  it('updates every notification about the alert, tells each recipient, and refreshes unread counts', async () => {
    const prisma = {
      notification: {
        findMany: jest.fn().mockResolvedValue([
          { id: 'n1', recipients: [{ userId: 'a' }, { userId: 'b' }] },
          { id: 'n2', recipients: [{ userId: 'a' }] },
        ]),
        updateMany: jest.fn().mockResolvedValue({ count: 2 }),
      },
      notificationRecipient: { count: jest.fn().mockResolvedValue(0) },
    };
    const gateway = {
      emitNotificationHandled: jest.fn(),
      emitUnreadCount: jest.fn(),
    };
    const svc = Object.create(
      NotificationsService.prototype,
    ) as NotificationsService & Record<string, unknown>;
    svc.prisma = prisma;
    svc.gateway = gateway;
    const n = await svc.markHandledForRecords('EcmException', ['exc-1'], {
      action: 'RESOLVED',
      byName: 'Abeeha',
      at,
    });
    expect(n).toBe(2);
    const [[upd]] = prisma.notification.updateMany.mock.calls as [
      [{ data: Record<string, unknown> }],
    ];
    expect(upd.data).toEqual({
      handledAt: at,
      handledByName: 'Abeeha',
      handledAction: 'RESOLVED',
    });
    expect(gateway.emitNotificationHandled).toHaveBeenCalledTimes(3);
    expect(gateway.emitUnreadCount).toHaveBeenCalledTimes(2);
    // Unread excludes handled notifications.
    const [[countArgs]] = prisma.notificationRecipient.count.mock.calls as [
      [{ where: Record<string, unknown> }],
    ];
    expect(countArgs.where).toMatchObject({
      notification: { handledAt: null },
    });
  });
});
