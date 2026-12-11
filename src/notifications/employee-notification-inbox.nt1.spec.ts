import { ConfigService } from '@nestjs/config';
import { EmployeeNotificationInboxService } from './employee-notification-inbox.service';
import { employeeNotificationOpen } from './employee-notification-open.util';
import { FcmPushService } from './fcm-push.service';
import type { PrismaService } from '../prisma/prisma.service';
import type { CarePolicyService } from '../care-policies/care-policy.service';
import {
  carePolicyRule,
  CARER_NOTIFICATION_RETENTION_DAYS_KEY,
} from '../care-policies/care-policy.catalog';

/** NT1: the carer notification inbox behind the Home bell. */
function prismaWith(rows: Array<Record<string, unknown>> = []) {
  const employeeNotification = {
    createMany: jest.fn().mockResolvedValue({ count: 1 }),
    deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
    findMany: jest.fn().mockResolvedValue(rows),
    findFirst: jest.fn(),
    count: jest.fn().mockResolvedValue(2),
    update: jest.fn().mockResolvedValue({}),
    updateMany: jest.fn().mockResolvedValue({ count: 2 }),
  };
  return {
    prisma: { employeeNotification } as unknown as PrismaService,
    employeeNotification,
  };
}

const policies = (days: number | null) =>
  ({
    value: jest.fn().mockResolvedValue(days),
  }) as unknown as CarePolicyService;

describe('carer notification inbox (NT1)', () => {
  it('every sender maps to what a tap opens', () => {
    expect(
      employeeNotificationOpen({ type: 'VISIT_ASSIGN', scheduledJobId: 'j1' }),
    ).toEqual({ screen: 'VISIT', id: 'j1' });
    expect(
      employeeNotificationOpen({ type: 'OFFICE_MESSAGE', messageId: 'm1' }),
    ).toEqual({ screen: 'MESSAGE', id: null });
    expect(
      employeeNotificationOpen({
        type: 'CARE_PLAN_UPDATED',
        serviceUserId: 's1',
      }),
    ).toEqual({ screen: 'CARE_PLAN', id: 's1' });
    expect(
      employeeNotificationOpen({ type: 'LEARNING', assignmentId: 'a1' }),
    ).toEqual({ screen: 'LEARNING', id: 'a1' });
    expect(
      employeeNotificationOpen({
        type: 'POLICY_ACKNOWLEDGEMENT',
        documentId: 'd1',
      }),
    ).toEqual({ screen: 'POLICY', id: 'd1' });
    expect(
      employeeNotificationOpen({ type: 'SURVEY', surveyId: 'v1', token: 'tok1' }),
    ).toEqual({ screen: 'SURVEY', id: 'tok1' });
    // An anonymous survey's push has no token: the app opens My surveys.
    expect(
      employeeNotificationOpen({ type: 'SURVEY', surveyId: 'v1' }),
    ).toEqual({ screen: 'SURVEY', id: null });
    expect(
      employeeNotificationOpen({ type: 'SUPERVISION_DUE', reviewTypeId: 'r1' }),
    ).toEqual({ screen: 'SUPERVISION', id: 'r1' });
    expect(
      employeeNotificationOpen({
        type: 'COMPLIANCE_EXPIRING',
        employeeComplianceId: 'c1',
      }),
    ).toEqual({ screen: 'COMPLIANCE', id: 'c1' });
    expect(employeeNotificationOpen({ type: 'AREA_PAUSED' })).toEqual({
      screen: 'NONE',
      id: null,
    });
  });

  it('records one row per carer with a shared push id, and purges old rows', async () => {
    const { prisma, employeeNotification } = prismaWith();
    const inbox = new EmployeeNotificationInboxService(prisma, policies(90));
    const r = await inbox.record(
      ['e1', 'e2'],
      {
        title: 'Abeeha message',
        body: 'Full office message text',
        data: { type: 'OFFICE_MESSAGE', messageId: 'm1' },
      },
      'carer-messages',
    );
    expect(r?.open).toEqual({ screen: 'MESSAGE', id: null });
    const rows = (
      (employeeNotification.createMany.mock.calls as unknown[][])[0][0] as {
        data: Array<Record<string, unknown>>;
      }
    ).data;
    expect(rows.map((x) => x.employeeId)).toEqual(['e1', 'e2']);
    expect(new Set(rows.map((x) => x.pushId))).toEqual(new Set([r?.pushId]));
    expect(rows[0]).toMatchObject({
      kind: 'OFFICE_MESSAGE',
      body: 'Full office message text',
      openScreen: 'MESSAGE',
    });
    expect(employeeNotification.deleteMany).toHaveBeenCalledWith({
      where: {
        employeeId: { in: ['e1', 'e2'] },
        createdAt: { lt: expect.any(Date) as Date },
      },
    });
  });

  it('a signed-out notice is not an inbox item', async () => {
    const { prisma, employeeNotification } = prismaWith();
    const inbox = new EmployeeNotificationInboxService(prisma, policies(90));
    await expect(
      inbox.record(['e1'], {
        title: 'App access blocked',
        body: 'x',
        data: { type: 'SIGNED_OUT' },
      }),
    ).resolves.toBeNull();
    expect(employeeNotification.createMany).not.toHaveBeenCalled();
  });

  it('lists only the carer’s own rows, newest first, with a cursor', async () => {
    const at = new Date('2026-12-11T10:00:00Z');
    const row = (id: string) => ({
      id,
      pushId: 'p',
      kind: 'VISIT_ASSIGN',
      title: 't',
      body: 'b',
      openScreen: 'VISIT',
      openId: 'j1',
      readAt: null,
      createdAt: at,
    });
    const { prisma, employeeNotification } = prismaWith([
      row('n1'),
      row('n2'),
      row('n3'),
    ]);
    const inbox = new EmployeeNotificationInboxService(prisma, policies(null));
    const res = await inbox.list('e1', undefined, 2);
    const call = (
      employeeNotification.findMany.mock.calls as unknown[][]
    )[0][0] as {
      where: unknown;
      take: number;
    };
    expect(call.where).toEqual({ employeeId: 'e1' });
    expect(call.take).toBe(3);
    expect(res.data.items.map((d) => d.id)).toEqual(['n1', 'n2']);
    expect(res.data.items[0].open).toEqual({ screen: 'VISIT', id: 'j1' });
    expect(res.data).toMatchObject({
      nextCursor: 'n2',
      unreadCount: 2,
      retentionDays: 90,
    });
  });

  it('marks read by row id or the push notificationId, own rows only', async () => {
    const { prisma, employeeNotification } = prismaWith();
    const id = '11111111-1111-4111-8111-111111111111';
    employeeNotification.findFirst.mockResolvedValueOnce({
      id: 'row',
      readAt: null,
    });
    employeeNotification.update.mockResolvedValueOnce({
      id: 'row',
      pushId: id,
      kind: 'VISIT_ASSIGN',
      title: 't',
      body: 'b',
      openScreen: 'VISIT',
      openId: 'j1',
      readAt: new Date('2026-12-11T10:00:00Z'),
      createdAt: new Date('2026-12-11T09:00:00Z'),
    });
    const inbox = new EmployeeNotificationInboxService(prisma, policies(90));
    const read = await inbox.markRead('e1', id);
    expect(read.data).toMatchObject({
      id: 'row',
      readAt: '2026-12-11T10:00:00.000Z',
      open: { screen: 'VISIT', id: 'j1' },
    });
    expect(employeeNotification.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { employeeId: 'e1', OR: [{ id }, { pushId: id }] },
      }),
    );
    expect(employeeNotification.update).toHaveBeenCalledWith({
      where: { id: 'row' },
      data: { readAt: expect.any(Date) as Date },
      select: expect.any(Object) as object,
    });
    employeeNotification.findFirst.mockResolvedValueOnce(null);
    await expect(inbox.markRead('e2', id)).rejects.toMatchObject({
      response: { code: 'NOTIFICATION_NOT_FOUND' },
    });
  });

  it('retention is an organisation setting, 90 days by default', () => {
    const rule = carePolicyRule(CARER_NOTIFICATION_RETENTION_DAYS_KEY);
    expect(rule?.default).toBe(90);
    expect(rule?.levels).toEqual(['ORGANISATION']);
  });

  it('a push with no phone to go to is still in the inbox, and the push carries its id', async () => {
    const config = {
      get: jest.fn().mockReturnValue('/tmp/missing-service-account.json'),
    } as unknown as ConfigService;
    const prisma = {
      employeeDeviceToken: { findMany: jest.fn().mockResolvedValue([]) },
    } as unknown as PrismaService;
    const record = jest.fn().mockResolvedValue({
      pushId: 'push-1',
      open: { screen: 'VISIT', id: 'j1' },
    });
    const fcm = new FcmPushService(config, prisma, undefined, {
      record,
    } as unknown as EmployeeNotificationInboxService);
    const sendNow = jest.spyOn(
      fcm as unknown as { sendNow: (...a: unknown[]) => Promise<unknown> },
      'sendNow',
    );
    await fcm.sendToEmployees(
      ['e1'],
      {
        title: 'New visit',
        body: 'b',
        data: { type: 'VISIT_ASSIGN', scheduledJobId: 'j1' },
      },
      'visits',
    );
    expect(record).toHaveBeenCalledWith(
      ['e1'],
      expect.objectContaining({ title: 'New visit' }),
      'visits',
    );
    expect(sendNow.mock.calls[0][1]).toMatchObject({
      data: {
        type: 'VISIT_ASSIGN',
        scheduledJobId: 'j1',
        notificationId: 'push-1',
        openScreen: 'VISIT',
        openId: 'j1',
      },
    });
  });
});
