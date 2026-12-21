import { AuditAction } from '../audit-logs/enums/audit-action.enum';
import { syncEmployeeJobAllocationsAfterPatternChange } from '../employee-working-patterns/employee-working-pattern-assignment-sync.util';
import { automaticRemovalAllowed } from '../job-allocations/automatic-carer-removal.util';
import { CarerVisitPushHook } from '../notifications/carer-visit-push.hook';
import { syncVisitPlanSlotCarersToScheduledJobs } from './visit-plan-slot-carer-sync.util';

/** Every automatic removal is only from a visit still to come, is in the audit log, and is told to the carer. */
const NOW = new Date('2026-12-17T10:30:00Z');
const FUTURE = new Date('2026-12-17T12:00:00Z');
const STARTED = new Date('2026-12-17T09:00:00Z');

beforeEach(() => jest.useFakeTimers({ now: NOW, doNotFake: ['nextTick', 'setImmediate'] }));
afterEach(() => jest.useRealTimers());

type Alloc = { id: string; employeeId: string; fromVisitPlan: boolean; actualStartDateTime: Date | null };

/** A transaction with one visit of the plan and the carers on it; every other table is empty. */
function tx(opts: {
  visitStart: Date;
  active: Alloc[];
  /** The carer's other visits, as the clash check reads them. */
  otherVisits?: unknown[];
  withheld?: string[];
}) {
  const update = jest.fn().mockResolvedValue({});
  const create = jest.fn().mockResolvedValue({});
  const visit = {
    id: 'visit',
    scheduledJobId: 'job',
    requiredCarers: 1,
    scheduledStartDateTime: opts.visitStart,
    scheduledEndDateTime: new Date(opts.visitStart.getTime() + 3_600_000),
    medicationRequired: false,
    scheduledJob: { metadata: null, serviceUserId: 'samuel' },
  };
  const empty = new Proxy(
    {},
    {
      get: (_t, method: string) =>
        jest.fn().mockResolvedValue(method === 'findMany' ? [] : method === 'count' ? 0 : null),
    },
  );
  const models: Record<string, unknown> = {
    employee: {
      // No working pattern rows are needed: the plan does not limit by pattern here.
      findMany: jest.fn((args: { select?: unknown }) =>
        Promise.resolve(
          args.select
            ? ['abiha', 'daniel'].map((id) => ({ id, isActive: true, deletedAt: null, personalDetail: null }))
            : [],
        ),
      ),
    },
    scheduledVisit: {
      findMany: jest.fn().mockResolvedValue([visit]),
      update: jest.fn(),
      updateMany: jest.fn(),
    },
    visitPlanSlot: {
      findUnique: jest.fn().mockResolvedValue({ visitPlanId: 'plan' }),
      findFirst: jest.fn().mockResolvedValue({ linkedCarePlanFormIds: [] }),
    },
    employeeHoursApproval: {
      findMany: jest.fn().mockResolvedValue(
        opts.withheld?.length
          ? [{ employeeId: 'abiha', status: 'PENDING', decidedAt: null, requestPayload: { withheld: opts.withheld } }]
          : [],
      ),
    },
    jobAllocation: {
      findMany: jest.fn((args: { where: Record<string, unknown>; select: Record<string, unknown> }) => {
        if (args.where.unallocatedByHand) return Promise.resolve([]);
        if (args.select.fromVisitPlan) return Promise.resolve(opts.active);
        if (args.select.scheduledJob) return Promise.resolve(opts.otherVisits ?? []);
        return Promise.resolve([]);
      }),
      update,
      create,
      count: jest.fn().mockResolvedValue(0),
      updateMany: jest.fn(),
    },
  };
  return {
    update,
    create,
    client: new Proxy(models, { get: (t, model: string) => t[model] ?? empty }) as never,
  };
}

const sync = async (t: ReturnType<typeof tx>, planCarers: string[]) => {
  const logAudit = jest.fn().mockResolvedValue(null);
  const result = await syncVisitPlanSlotCarersToScheduledJobs(t.client, {
    visitPlanSlotId: 'slot',
    assignedEmployeeIds: planCarers,
    requiredCarers: 1,
    userId: 'office',
    audit: { logAudit },
    timeZone: 'Europe/London',
    respectWorkingPattern: false,
  });
  return { result, logAudit };
};

const planCarer = (employeeId: string, over: Partial<Alloc> = {}): Alloc => ({
  id: `alloc-${employeeId}`,
  employeeId,
  fromVisitPlan: true,
  actualStartDateTime: null,
  ...over,
});

const otherVisit = (over: Record<string, unknown>, job: Record<string, unknown> = {}) => ({
  employeeId: 'abiha',
  scheduledJobId: 'other',
  scheduledStartDateTime: null,
  scheduledEndDateTime: null,
  durationMinutes: null,
  actualStartDateTime: null,
  actualEndDateTime: null,
  scheduledVisit: null,
  scheduledJob: {
    jobName: 'Morning — Samuel',
    serviceUserId: 'samuel',
    visits: [],
    status: 'IN_PROGRESS',
    scheduledStartDateTime: new Date('2026-12-14T07:00:00Z'),
    scheduledEndDateTime: new Date('2026-12-14T08:00:00Z'),
    estimatedDurationMinutes: null,
    ...job,
  },
  ...over,
});

describe('visit plan copied to the rota', () => {
  it.each([
    ['a visit still to come', FUTURE],
    ['a visit that has started', STARTED],
  ])('a missing clock-out from 14 December does not take the carer off %s', async (_n, visitStart) => {
    const t = tx({
      visitStart,
      active: [planCarer('abiha')],
      otherVisits: [otherVisit({ actualStartDateTime: new Date('2026-12-14T07:41:00Z') })],
    });
    const { result, logAudit } = await sync(t, ['abiha']);
    expect(result).toEqual({ jobsUpdated: 0, added: [], removed: [] });
    expect(t.update).not.toHaveBeenCalled();
    expect(logAudit).not.toHaveBeenCalled();
  });

  it('a real clash takes the carer off a visit to come, with the reason on the visit and in the audit log', async () => {
    const t = tx({
      visitStart: FUTURE,
      active: [planCarer('abiha')],
      otherVisits: [
        otherVisit(
          {},
          { jobName: 'Lunch — Henry', status: 'ALLOCATED', scheduledStartDateTime: FUTURE, scheduledEndDateTime: new Date('2026-12-17T12:30:00Z') },
        ),
      ],
    });
    const { result, logAudit } = await sync(t, ['abiha']);
    const reason = 'The carer has another visit at that time (Lunch — Henry)';
    expect(result.removed).toEqual([
      expect.objectContaining({ employeeId: 'abiha', scheduledJobId: 'job', serviceUserId: 'samuel', reason }),
    ]);
    const updates = t.update.mock.calls as Array<[{ data: Record<string, unknown> }]>;
    expect(updates[0][0].data).toMatchObject({ status: 'UNALLOCATED', isActive: false, unallocationReason: reason });
    expect(logAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: AuditAction.JOB_UNALLOCATED,
        recordId: 'alloc-abiha',
        description: `Carer taken off the visit automatically: ${reason}`,
        metadata: expect.objectContaining({ automatic: true, source: 'VISIT_PLAN', scheduledJobId: 'job', reason }) as unknown,
      }),
    );
  });

  it('says when the plan has changed, and when the hours are not approved', async () => {
    const changed = await sync(tx({ visitStart: FUTURE, active: [planCarer('abiha')] }), ['daniel']);
    expect(changed.result.removed[0].reason).toBe('The visit plan no longer has this carer on this visit');
    const held = await sync(
      tx({ visitStart: FUTURE, active: [planCarer('abiha')], withheld: ['slot|2026-12-17'] }),
      ['abiha'],
    );
    expect(held.result.removed[0].reason).toBe('Over the carer’s weekly hours: not approved in Hours approvals');
  });

  it('never takes anyone off a visit that has started, whatever the reason', async () => {
    for (const planCarers of [['daniel'], []]) {
      const t = tx({ visitStart: STARTED, active: [planCarer('abiha')], withheld: ['slot|2026-12-17'] });
      const { result, logAudit } = await sync(t, planCarers);
      expect(result.removed).toEqual([]);
      expect(t.update).not.toHaveBeenCalled();
      expect(t.create).not.toHaveBeenCalled();
      expect(logAudit).not.toHaveBeenCalled();
    }
  });
});

describe('working pattern change', () => {
  const run = async (rows: Array<{ id: string; start: Date; clockedIn?: Date }>) => {
    const update = jest.fn().mockResolvedValue({});
    const logAudit = jest.fn().mockResolvedValue(null);
    const client = {
      employee: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'abiha',
          personalDetail: { firstName: 'Abiha', lastName: 'Test' },
          employment: { workingPatternCycleWeeks: 1, workingPatternCycleAnchorDate: null },
          // Thursday (17 December) is now a day off.
          workingPatterns: [{ weekInCycle: 1, dayOfWeek: 4, startTime: null, endTime: null, isAvailable: false, notes: null }],
        }),
      },
      jobAllocation: {
        findMany: jest.fn().mockResolvedValue(
          rows.map((r) => ({
            id: r.id,
            actualStartDateTime: r.clockedIn ?? null,
            scheduledVisit: {
              id: `v-${r.id}`,
              scheduledJobId: `job-${r.id}`,
              scheduledStartDateTime: r.start,
              scheduledEndDateTime: new Date(r.start.getTime() + 1_800_000),
              scheduledJob: { serviceUserId: 'samuel' },
            },
          })),
        ),
        update,
        count: jest.fn().mockResolvedValue(0),
      },
      scheduledJob: { findUnique: jest.fn().mockResolvedValue(null) },
    };
    const result = await syncEmployeeJobAllocationsAfterPatternChange(client as never, {
      employeeId: 'abiha',
      userId: 'office',
      respectWorkingPattern: true,
      timeZone: 'Europe/London',
      audit: { logAudit },
    });
    return { result, update, logAudit };
  };

  it('keeps started visits, and logs and returns the ones it takes the carer off', async () => {
    const { result, update, logAudit } = await run([
      { id: 'started', start: STARTED },
      { id: 'early', start: FUTURE, clockedIn: NOW },
      { id: 'later', start: FUTURE },
    ]);
    expect(result).toMatchObject({ visitsUpdated: 1, allocationsRemoved: 1 });
    expect(result.removed.map((r) => r.allocationId)).toEqual(['later']);
    expect(update).toHaveBeenCalledTimes(1);
    expect(logAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        recordId: 'later',
        metadata: expect.objectContaining({
          source: 'WORKING_PATTERN',
          reason: 'The visit is outside the carer’s new working pattern',
        }) as unknown,
      }),
    );
  });
});

describe('automaticRemovalAllowed', () => {
  it('only before the planned start and before the clock-in', () => {
    expect(automaticRemovalAllowed({ visitStart: FUTURE }, NOW)).toBe(true);
    expect(automaticRemovalAllowed({ visitStart: NOW }, NOW)).toBe(false);
    expect(automaticRemovalAllowed({ visitStart: STARTED }, NOW)).toBe(false);
    expect(automaticRemovalAllowed({ visitStart: FUTURE, carerClockedInAt: NOW }, NOW)).toBe(false);
  });
});

describe('telling the carers', () => {
  function hook(backOn: Array<{ employeeId: string; scheduledJobId: string }> = []) {
    const sendToEmployees = jest.fn().mockResolvedValue({ ok: true });
    const prisma = {
      jobAllocation: { findMany: jest.fn().mockResolvedValue(backOn) },
      scheduledJob: {
        findUnique: jest.fn().mockResolvedValue({
          scheduledStartDateTime: FUTURE,
          scheduledEndDateTime: new Date('2026-12-17T13:00:00Z'),
          serviceUser: { firstName: 'Samuel', lastName: 'Abeeha', preferredName: null },
        }),
      },
      organisationGeneralSettings: { findUnique: jest.fn().mockResolvedValue(null), findFirst: jest.fn().mockResolvedValue(null) },
    };
    return {
      push: new CarerVisitPushHook(prisma as never, { sendToEmployees, isReady: () => true } as never),
      sendToEmployees,
      sent: () => sendToEmployees.mock.calls as Array<[string[], { title: string; body: string; data: Record<string, string> }]>,
    };
  }
  const removal = (employeeId: string, jobId: string, visitStart = FUTURE) => ({
    employeeId,
    scheduledJobId: jobId,
    serviceUserId: 'samuel',
    visitStart,
  });

  it('one visit: the usual message', async () => {
    const { push, sent } = hook();
    await push.notifyTakenOffVisits([removal('abiha', 'j1')]);
    expect(sent()).toHaveLength(1);
    expect(sent()[0][1]).toMatchObject({ title: 'Visit removed from your rota', data: { type: 'VISIT_REMOVED', scheduledJobId: 'j1' } });
  });

  it('many visits: one message per carer, starting with the first visit', async () => {
    const { push, sent } = hook();
    await push.notifyTakenOffVisits([
      removal('abiha', 'j2', new Date('2026-12-18T12:00:00Z')),
      removal('abiha', 'j1'),
      removal('daniel', 'j3'),
    ]);
    expect(sent().map(([ids]) => ids)).toEqual([['abiha'], ['daniel']]);
    expect(sent()[0][1].title).toBe('Visits removed from your rota');
    expect(sent()[0][1].body).toContain('2 visits, starting with');
    expect(sent()[0][1].data.scheduledJobId).toBe('j1');
  });

  it('says nothing when the same update put the carer back, or removed nobody', async () => {
    const { push, sendToEmployees } = hook([{ employeeId: 'abiha', scheduledJobId: 'j1' }]);
    await push.notifyTakenOffVisits([removal('abiha', 'j1')]);
    await push.notifyTakenOffVisits([]);
    expect(sendToEmployees).not.toHaveBeenCalled();
  });
});
