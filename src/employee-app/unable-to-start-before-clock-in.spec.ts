import {
  EcmExceptionLifecycle,
  VisitAttendanceEventType,
} from '@prisma/client';
import { EmployeeAppVisitsService } from './employee-app-visits.service';
import { EcmExceptionLifecycleService } from '../ecm/ecm-exception-lifecycle.service';
import { EcmFollowUpService } from '../ecm/ecm-follow-up.service';
import { followUpRequiredBeforeResolve } from '../ecm/ecm-follow-up.util';

type Captured = {
  completeJob: Array<Record<string, unknown>>;
  attendance: Array<Record<string, unknown>>;
  raised: Array<Record<string, unknown>>;
};

function serviceFor(opts: {
  checkedIn: boolean;
  policy?: string;
  withinArea?: boolean;
  raiseFails?: boolean;
}) {
  const got: Captured = { completeJob: [], attendance: [], raised: [] };
  const ctx = {
    job: {
      requiredCarers: 1,
      allocations: [
        {
          id: 'alloc-1',
          employeeId: 'e1',
          status: 'ACCEPTED',
          actualStartDateTime: null,
        },
      ],
      serviceUserId: 'su1',
      status: 'ALLOCATED',
      metadata: {},
    },
    primaryVisit: {
      id: 'v1',
      status: opts.checkedIn ? 'STARTED' : 'PLANNED',
      actualStartDateTime: opts.checkedIn
        ? new Date('2026-12-10T09:00:00Z')
        : null,
      notDeliveredReasonCode: null,
      notDeliveredNotes: null,
    },
    checkIn: null,
    employeeAppMeta: {},
  };
  const svc = Object.create(
    EmployeeAppVisitsService.prototype,
  ) as EmployeeAppVisitsService & Record<string, unknown>;
  Object.assign(svc, {
    logger: { error: jest.fn(), warn: jest.fn() },
    carePolicies: {
      value: jest.fn().mockResolvedValue(opts.policy ?? 'ALLOW'),
    },
    loadJobForEmployee: jest.fn().mockResolvedValue(ctx),
    evaluateGeofence: jest
      .fn()
      .mockResolvedValue({
        withinArea: opts.withinArea ?? true,
        distanceMeters: 40,
      }),
    findIdempotentReplay: jest.fn().mockResolvedValue(null),
    housekeeping: {
      completeJob: jest.fn(
        (_a: string, _id: string, dto: Record<string, unknown>) => {
          got.completeJob.push(dto);
          return Promise.resolve({});
        },
      ),
    },
    attendance: {
      recordEvent: jest.fn((e: Record<string, unknown>) => {
        got.attendance.push(e);
        return Promise.resolve({});
      }),
    },
    ecmExceptions: {
      raiseUnableToStart: jest.fn((p: Record<string, unknown>) => {
        got.raised.push(p);
        return opts.raiseFails
          ? Promise.reject(new Error('down'))
          : Promise.resolve({ id: 'x1' });
      }),
    },
    mergeEmployeeAppMeta: jest.fn().mockResolvedValue(undefined),
    visitTimeline: { upsertEvent: jest.fn().mockResolvedValue(null) },
    ecmEvaluation: { evaluateJobSafe: jest.fn() },
  });
  return { svc, got };
}

const dto = {
  reasonCode: 'NO_ANSWER',
  notes: 'Knocked and phoned, no answer',
  attemptedAt: '2026-12-10T09:05:00Z',
  latitude: 51.5,
  longitude: -0.1,
  idempotencyKey: 'k1',
};

describe('Unable to start before clock-in (RC1 / D2, X11)', () => {
  it('is saved as an arrival attempt, never a clock-in, with no care time', async () => {
    const { svc, got } = serviceFor({ checkedIn: false });
    const res = await svc.unableToStart('e1', 'job1', dto);
    expect(got.attendance).toHaveLength(1);
    expect(got.attendance[0]).toMatchObject({
      eventType: VisitAttendanceEventType.ARRIVAL_ATTEMPT,
      latitude: 51.5,
      notes: 'UNABLE_TO_START:NO_ANSWER',
    });
    expect(got.completeJob[0]).toMatchObject({
      status: 'NOT_DELIVERED',
      actualStartDateTime: '2026-12-10T09:05:00.000Z',
      actualEndDateTime: '2026-12-10T09:05:00.000Z',
    });
    expect(got.raised[0]).toMatchObject({
      reasonCode: 'NO_ANSWER',
      beforeClockIn: true,
    });
    expect(res.data).toMatchObject({ checkedIn: false, officeNotified: true });
  });

  it('after clock-in it keeps the existing check-in and writes no arrival attempt', async () => {
    const { svc, got } = serviceFor({ checkedIn: true });
    await svc.unableToStart('e1', 'job1', dto);
    expect(got.attendance).toHaveLength(0);
    expect(got.completeJob[0]).toMatchObject({
      actualStartDateTime: '2026-12-10T09:00:00.000Z',
    });
  });

  it('"Carer must clock in first" refuses it before clock-in', async () => {
    const { svc, got } = serviceFor({
      checkedIn: false,
      policy: 'CLOCK_IN_FIRST',
    });
    await expect(
      svc.unableToStart('e1', 'job1', dto),
    ).rejects.toMatchObject({
      response: { code: 'NOT_CHECKED_IN' },
    });
    expect(got.completeJob).toHaveLength(0);
  });

  it('"Only at the address" needs the phone inside the visit area', async () => {
    const away = serviceFor({
      checkedIn: false,
      policy: 'AT_ADDRESS',
      withinArea: false,
    });
    await expect(
      away.svc.unableToStart('e1', 'job1', dto),
    ).rejects.toMatchObject({
      response: { code: 'NOT_AT_ADDRESS' },
    });
    const there = serviceFor({
      checkedIn: false,
      policy: 'AT_ADDRESS',
      withinArea: true,
    });
    await there.svc.unableToStart('e1', 'job1', dto);
    expect(there.got.completeJob).toHaveLength(1);
  });

  it('tells the carer the office was alerted only when it was', async () => {
    const { svc } = serviceFor({ checkedIn: false, raiseFails: true });
    const res = await svc.unableToStart('e1', 'job1', dto);
    expect(res.data.officeNotified).toBe(false);
  });
});

describe('follow-up before resolving "Unable to start" (D2, X14, A9)', () => {
  it('policy', () => {
    expect(followUpRequiredBeforeResolve('ALL', 'CLIENT_IN_HOSPITAL')).toBe(
      true,
    );
    expect(followUpRequiredBeforeResolve('URGENT_REASONS', 'NO_ANSWER')).toBe(
      true,
    );
    expect(
      followUpRequiredBeforeResolve('URGENT_REASONS', 'CLIENT_IN_HOSPITAL'),
    ).toBe(false);
    expect(followUpRequiredBeforeResolve('NEVER', 'NO_ANSWER')).toBe(false);
  });

  function lifecycle(steps: number, policy = 'ALL', kind = 'UNABLE_TO_START') {
    const prisma = {
      ecmException: {
        findUnique: jest.fn((args: { select: Record<string, unknown> }) =>
          Promise.resolve(
            args.select.context
              ? {
                  kind,
                  lifecycle: EcmExceptionLifecycle.DETECTED,
                  context: { reasonCode: 'NO_ANSWER' },
                  scheduledJob: { serviceUserId: 'su1' },
                }
              : args.select.kind
                ? { kind }
                : { acknowledgedAt: null, firstActionAt: null },
          ),
        ),
        update: jest
          .fn()
          .mockResolvedValue({ id: 'x1', kind, scheduledJobId: 'j1' }),
      },
      ecmExceptionFollowUp: { count: jest.fn().mockResolvedValue(steps) },
      user: { findUnique: jest.fn().mockResolvedValue(null) },
    };
    const policies = { value: jest.fn().mockResolvedValue(policy) };
    return {
      svc: new EcmExceptionLifecycleService(
        prisma as never,
        undefined,
        policies as never,
      ),
      prisma,
    };
  }

  it('an office user cannot resolve it with no step logged', async () => {
    const { svc, prisma } = lifecycle(0);
    await expect(
      svc.transition('x1', EcmExceptionLifecycle.RESOLVED, { userId: 'u1' }),
    ).rejects.toThrow('Log at least one follow-up step');
    expect(prisma.ecmException.update).not.toHaveBeenCalled();
  });

  it('one logged step is enough', async () => {
    const { svc, prisma } = lifecycle(1);
    await svc.transition('x1', EcmExceptionLifecycle.RESOLVED, {
      userId: 'u1',
    });
    expect(prisma.ecmException.update).toHaveBeenCalled();
  });

  it('"Never" and system transitions pass; other alert kinds are not affected', async () => {
    await lifecycle(0, 'NEVER').svc.transition(
      'x1',
      EcmExceptionLifecycle.RESOLVED,
      { userId: 'u1' },
    );
    await lifecycle(0).svc.transition('x1', EcmExceptionLifecycle.CLOSED, {
      systemLabel: 'Visit reset',
    });
    await lifecycle(0, 'ALL', 'LATE_ARRIVAL').svc.transition(
      'x1',
      EcmExceptionLifecycle.RESOLVED,
      {
        userId: 'u1',
      },
    );
  });
});

describe('logging a follow-up step', () => {
  function build(kind = 'UNABLE_TO_START') {
    const prisma = {
      ecmException: {
        findUnique: jest
          .fn()
          .mockResolvedValue({
            id: 'x1',
            kind,
            scheduledJobId: 'j1',
            firstActionAt: null,
          }),
        update: jest.fn().mockResolvedValue({}),
      },
      ecmExceptionFollowUp: {
        create: jest.fn((a: { data: unknown }) => Promise.resolve(a.data)),
      },
    };
    const audit = { append: jest.fn().mockResolvedValue(undefined) };
    return {
      svc: new EcmFollowUpService(prisma as never, audit as never),
      prisma,
      audit,
    };
  }

  it('keeps the step label and marks the first office action', async () => {
    const { svc, prisma } = build();
    const row = await svc.add('x1', 'u1', {
      actionCode: 'next_of_kin',
      note: 'Daughter says he is at hers',
    });
    expect(row).toMatchObject({
      actionCode: 'NEXT_OF_KIN',
      actionLabel: 'Next of kin or emergency contact',
    });
    expect(prisma.ecmException.update).toHaveBeenCalledWith({
      where: { id: 'x1' },
      data: { firstActionAt: expect.any(Date) as Date },
    });
  });

  it('refuses a step not on the list, "Other" without a note, a future time and other alert kinds', async () => {
    const { svc } = build();
    await expect(
      svc.add('x1', 'u1', { actionCode: 'MADE_UP' }),
    ).rejects.toThrow('Choose a follow-up step');
    await expect(svc.add('x1', 'u1', { actionCode: 'OTHER' })).rejects.toThrow(
      'Add a note',
    );
    await expect(
      svc.add('x1', 'u1', {
        actionCode: 'HOSPITALS',
        occurredAt: '2099-01-01T00:00:00Z',
      }),
    ).rejects.toThrow('now or earlier');
    await expect(
      build('LATE_ARRIVAL').svc.add('x1', 'u1', { actionCode: 'HOSPITALS' }),
    ).rejects.toThrow('Unable to start');
  });
});
