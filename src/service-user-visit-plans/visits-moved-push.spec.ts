import { EmployeeHoursApprovalsService } from '../employee-hours-approvals/employee-hours-approvals.service';
import { CarerVisitPushHook } from '../notifications/carer-visit-push.hook';
import { VisitPlanAmendmentImpactService } from './visit-plan-amendment-impact.service';

/** Carers on a visit the visit plan moves to a new time are told once, with the new time. */
const NOW = new Date('2026-12-17T10:30:00Z');
const FUTURE = new Date('2026-12-17T12:00:00Z');
const LATER = new Date('2026-12-18T12:00:00Z');

beforeEach(() => jest.useFakeTimers({ now: NOW, doNotFake: ['nextTick', 'setImmediate'] }));
afterEach(() => jest.useRealTimers());

const row = (employeeId: string, scheduledJobId: string) => ({ employeeId, scheduledJobId });

describe('telling the carers', () => {
  /** `on`: the carers on the moved visits when the message is sent, with the visits' new times. */
  function hook(on: Array<ReturnType<typeof row> & { start?: Date }>) {
    const sendToEmployees = jest.fn().mockResolvedValue({ ok: true });
    const times = (r: { start?: Date }) => {
      const start = r.start ?? FUTURE;
      return { scheduledStartDateTime: start, scheduledEndDateTime: new Date(start.getTime() + 3_600_000) };
    };
    const findMany = jest.fn().mockResolvedValue(
      on.map((r) => ({
        employeeId: r.employeeId,
        scheduledJobId: r.scheduledJobId,
        scheduledJob: { serviceUserId: 'samuel', ...times(r) },
      })),
    );
    const prisma = {
      jobAllocation: { findMany },
      scheduledJob: {
        findUnique: jest.fn(({ where }: { where: { id: string } }) =>
          Promise.resolve({
            ...times(on.find((r) => r.scheduledJobId === where.id) ?? {}),
            serviceUser: { firstName: 'Samuel', lastName: 'Abeeha', preferredName: null },
          }),
        ),
      },
      organisationGeneralSettings: {
        findUnique: jest.fn().mockResolvedValue(null),
        findFirst: jest.fn().mockResolvedValue(null),
      },
    };
    return {
      push: new CarerVisitPushHook(prisma as never, { sendToEmployees, isReady: () => true } as never),
      findMany,
      sendToEmployees,
      sent: () =>
        sendToEmployees.mock.calls as Array<[string[], { title: string; body: string; data: Record<string, string> }, string]>,
    };
  }

  it('one visit: the usual "Visit time changed" message with the new time, under "Visit updates"', async () => {
    const { push, sent, findMany } = hook([row('abiha', 'j1')]);
    await push.notifyVisitsMoved(['j1']);
    expect((findMany.mock.calls[0] as [{ where: Record<string, unknown> }])[0].where).toMatchObject({
      scheduledJobId: { in: ['j1'] },
      isActive: true,
    });
    expect(sent()).toHaveLength(1);
    const [ids, message, kind] = sent()[0];
    expect(ids).toEqual(['abiha']);
    expect(message).toMatchObject({ title: 'Visit time changed', data: { type: 'VISIT_CHANGE', scheduledJobId: 'j1' } });
    expect(message.body).toContain('Samuel Abeeha is now');
    expect(kind).toBe('visits');
  });

  it('many visits: one message per carer, starting with the first visit', async () => {
    const { push, sent } = hook([{ ...row('abiha', 'j2'), start: LATER }, row('abiha', 'j1'), row('daniel', 'j2')]);
    await push.notifyVisitsMoved(['j1', 'j2', 'j2']);
    expect(sent().map(([ids]) => ids)).toEqual([['abiha'], ['daniel']]);
    expect(sent()[0][1].title).toBe('Visit times changed');
    expect(sent()[0][1].body).toContain('2 visits, starting with Samuel Abeeha');
    expect(sent()[0][1].data.scheduledJobId).toBe('j1');
    expect(sent()[1][1].title).toBe('Visit time changed');
  });

  it('no message for a carer the same update put on the visit, a visit now over, or no visit moved', async () => {
    const { push, sendToEmployees } = hook([
      row('daniel', 'j1'),
      { ...row('abiha', 'over'), start: new Date('2026-12-17T08:00:00Z') },
    ]);
    await push.notifyVisitsMoved(['j1', 'over'], { except: [row('daniel', 'j1')] });
    await push.notifyVisitsMoved([]);
    expect(sendToEmployees).not.toHaveBeenCalled();
  });
});

describe('a plan edit', () => {
  it('lists each moved visit as soon as its move is saved, even when a later step fails', async () => {
    const reschedule = jest
      .fn()
      .mockResolvedValueOnce({ jobsCancelled: 0, jobsUnallocated: 0, jobsRescheduled: 2, jobIds: ['j1', 'j2'] })
      .mockRejectedValueOnce(new Error('second slot failed'));
    const service = new VisitPlanAmendmentImpactService(
      { rescheduleSlotJobs: reschedule, previewRescheduleSlotJobs: jest.fn().mockResolvedValue({ jobsRescheduled: 1, jobIds: [] }) } as never,
      { getOperationalTimezone: jest.fn().mockResolvedValue('Europe/London') } as never,
    );
    const slot = (id: string, start: string) => ({
      id,
      slotCode: id,
      isEnabled: true,
      plannedStartTime: start,
      plannedEndTime: '13:00',
      daysOfWeek: [1, 2, 3, 4, 5],
    });
    const moved: string[] = [];
    await expect(
      service.applyAmendmentImpact('office', {
        serviceUserId: 'samuel',
        amendmentReason: 'Abeeha test',
        before: { slots: [slot('a', '09:00'), slot('b', '10:00')] } as never,
        after: { slots: [slot('a', '09:30'), slot('b', '10:30')] } as never,
        moved,
      }),
    ).rejects.toThrow('second slot failed');
    expect(reschedule).toHaveBeenCalledTimes(2);
    expect(moved).toEqual(['j1', 'j2']);
  });
});

describe('time changes that waited for a manager', () => {
  const service = (over: Record<string, unknown>) =>
    Object.assign(Object.create(EmployeeHoursApprovalsService.prototype) as EmployeeHoursApprovalsService, over);

  it('applyPlanTimeChanges returns the visits it moved', async () => {
    const tx = {
      visitPlanSlot: {
        findFirst: jest.fn().mockResolvedValue({ id: 's1', slotCode: 'LUNCH', plannedStartTime: '12:00', plannedEndTime: '13:00' }),
        update: jest.fn(),
      },
      visitPlanAmendment: { create: jest.fn() },
    };
    const moved = await service({
      orgSettings: { getOperationalTimezone: () => Promise.resolve('Europe/London') },
      scheduleImpact: { rescheduleSlotJobs: jest.fn().mockResolvedValue({ jobIds: ['j1', 'j2'] }) },
    }).applyPlanTimeChanges(tx as never, 'office', 'samuel', 'plan', [
      { slotId: 's1', slotLabel: 'Lunch', fromStart: '12:00', fromEnd: '13:00', toStart: '12:00', toEnd: '14:00' } as never,
    ], 'approved by a manager');
    expect(moved).toEqual(['j1', 'j2']);
  });

  it('approving a longer visit tells the carers of every slot moved, even when a later slot fails', async () => {
    const notifyVisitsMoved = jest.fn();
    const svc = service({
      carerPush: { notifyVisitsMoved },
      orgSettings: { getOperationalTimezone: () => Promise.resolve('Europe/London') },
      prisma: {
        visitPlanSlot: { findFirst: jest.fn().mockResolvedValue({ plannedStartTime: '12:00', plannedEndTime: '14:00' }) },
      },
      scheduleImpact: {
        rescheduleSlotJobs: jest
          .fn()
          .mockResolvedValueOnce({ jobsRescheduled: 1, jobIds: ['j1'] })
          .mockRejectedValueOnce(new Error('second slot failed')),
      },
    });
    const change = { slotLabel: 'Lunch', fromStart: '12:00', fromEnd: '13:00', toStart: '12:00', toEnd: '14:00' };
    const approve = (svc as unknown as { approveHeldPlanTime: (...a: unknown[]) => Promise<unknown> }).approveHeldPlanTime.bind(svc);
    await expect(
      approve('office', { id: 'r1', serviceUserId: 'samuel', status: 'PENDING' }, {
        planTimeChange: {
          planId: 'plan',
          changes: [{ slotId: 's1', ...change }, { slotId: 's2', ...change }],
          held: [],
        },
      }),
    ).rejects.toThrow('second slot failed');
    expect(notifyVisitsMoved).toHaveBeenCalledWith(['j1']);
  });
});
