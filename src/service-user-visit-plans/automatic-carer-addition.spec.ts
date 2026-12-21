import { VisitPlanStatus } from '@prisma/client';
import { netCarerChanges } from '../job-allocations/automatic-carer-addition.util';
import { CarerVisitPushHook } from '../notifications/carer-visit-push.hook';
import { ServiceUserVisitPlansService } from './service-user-visit-plans.service';
import { VisitPlanDateChangesService } from './visit-plan-date-changes.service';
import * as carerSync from './visit-plan-slot-carer-sync.util';

/** A carer the visit plan puts on a visit hears about it once, whether the visit is new or was already on the rota. */
const NOW = new Date('2026-12-17T10:30:00Z');
const FUTURE = new Date('2026-12-17T12:00:00Z');
const LATER = new Date('2026-12-18T12:00:00Z');

beforeEach(() =>
  jest.useFakeTimers({ now: NOW, doNotFake: ['nextTick', 'setImmediate'] }),
);
afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

const row = (employeeId: string, scheduledJobId: string) => ({
  employeeId,
  scheduledJobId,
});

describe('the plan sync', () => {
  /** One visit of the plan; every table not named here is empty. */
  const sync = async (
    active: string[],
    planCarers: string[],
    requiredCarers = 1,
  ) => {
    const create = jest.fn().mockResolvedValue({});
    const empty = new Proxy(
      {},
      {
        get: (_t, method: string) =>
          jest
            .fn()
            .mockResolvedValue(
              method === 'findMany' ? [] : method === 'count' ? 0 : null,
            ),
      },
    );
    const models: Record<string, unknown> = {
      employee: {
        findMany: jest.fn((args: { select?: unknown }) =>
          Promise.resolve(
            args.select
              ? planCarers.map((id) => ({
                  id,
                  isActive: true,
                  deletedAt: null,
                  personalDetail: null,
                }))
              : [],
          ),
        ),
      },
      scheduledVisit: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: 'visit',
            scheduledJobId: 'job',
            requiredCarers,
            scheduledStartDateTime: FUTURE,
            scheduledEndDateTime: new Date('2026-12-17T13:00:00Z'),
            medicationRequired: false,
            scheduledJob: { metadata: null, serviceUserId: 'samuel' },
          },
        ]),
        update: jest.fn(),
        updateMany: jest.fn(),
      },
      jobAllocation: {
        findMany: jest.fn(
          (args: {
            where: Record<string, unknown>;
            select: Record<string, unknown>;
          }) =>
            Promise.resolve(
              args.select.fromVisitPlan && !args.where.unallocatedByHand
                ? active.map((employeeId) => ({
                    id: `alloc-${employeeId}`,
                    employeeId,
                    fromVisitPlan: true,
                    actualStartDateTime: null,
                  }))
                : [],
            ),
        ),
        create,
        update: jest.fn(),
        updateMany: jest.fn(),
        count: jest.fn().mockResolvedValue(0),
      },
    };
    const result = await carerSync.syncVisitPlanSlotCarersToScheduledJobs(
      new Proxy(models, {
        get: (t, model: string) => t[model] ?? empty,
      }) as never,
      {
        visitPlanSlotId: 'slot',
        assignedEmployeeIds: planCarers,
        requiredCarers,
        userId: 'office',
        audit: { logAudit: jest.fn() },
        timeZone: 'Europe/London',
        respectWorkingPattern: false,
      },
    );
    return { result, create };
  };

  it('returns only the carer it adds, not the one already on the visit', async () => {
    const { result, create } = await sync(['abiha'], ['abiha', 'daniel'], 2);
    expect(result.added).toEqual([row('daniel', 'job')]);
    expect(result.removed).toEqual([]);
    expect(create).toHaveBeenCalledTimes(1);
  });

  it('a swap returns one added and one removed', async () => {
    const { result } = await sync(['abiha'], ['daniel']);
    expect(result.added).toEqual([row('daniel', 'job')]);
    expect(result.removed).toEqual([
      expect.objectContaining(row('abiha', 'job')),
    ]);
  });

  it('nothing to add: an empty list', async () => {
    expect((await sync(['abiha'], ['abiha'])).result).toEqual({
      jobsUpdated: 0,
      added: [],
      removed: [],
    });
  });
});

describe('netCarerChanges', () => {
  it('leaves out a carer taken off and put back, and one put on and taken off again', () => {
    expect(netCarerChanges([row('abiha', 'j1')], [row('abiha', 'j1')])).toEqual(
      { added: [], removed: [] },
    );
  });

  it('counts each visit of a carer apart, and lists each once', () => {
    expect(
      netCarerChanges(
        [row('abiha', 'j1'), row('abiha', 'j2'), row('abiha', 'j2')],
        [row('abiha', 'j1'), row('abiha', 'j2'), row('daniel', 'j2')],
      ),
    ).toEqual({ added: [row('abiha', 'j2')], removed: [row('daniel', 'j2')] });
  });
});

describe('telling the carers', () => {
  /** `on`: the carers on visits when the message is sent. */
  function hook(
    on: Array<ReturnType<typeof row> & { start?: Date; end?: Date | null }>,
  ) {
    const sendToEmployees = jest.fn().mockResolvedValue({ ok: true });
    const times = (r: { start?: Date; end?: Date | null }) => {
      const start = r.start ?? FUTURE;
      return {
        scheduledStartDateTime: start,
        scheduledEndDateTime:
          r.end === undefined ? new Date(start.getTime() + 3_600_000) : r.end,
      };
    };
    const prisma = {
      jobAllocation: {
        findMany: jest.fn().mockResolvedValue(
          on.map((r) => ({
            employeeId: r.employeeId,
            scheduledJobId: r.scheduledJobId,
            scheduledJob: { serviceUserId: 'samuel', ...times(r) },
          })),
        ),
      },
      scheduledJob: {
        findUnique: jest.fn(({ where }: { where: { id: string } }) =>
          Promise.resolve({
            ...times(on.find((r) => r.scheduledJobId === where.id) ?? {}),
            serviceUser: {
              firstName: 'Samuel',
              lastName: 'Abeeha',
              preferredName: null,
            },
          }),
        ),
      },
      organisationGeneralSettings: {
        findUnique: jest.fn().mockResolvedValue(null),
        findFirst: jest.fn().mockResolvedValue(null),
      },
    };
    return {
      push: new CarerVisitPushHook(
        prisma as never,
        { sendToEmployees, isReady: () => true } as never,
      ),
      sendToEmployees,
      sent: () =>
        sendToEmployees.mock.calls as Array<
          [
            string[],
            { title: string; body: string; data: Record<string, string> },
            string,
          ]
        >,
    };
  }

  it('one visit: the usual "New visit" message, under the "Visit updates" switch', async () => {
    const { push, sent } = hook([row('abiha', 'j1')]);
    await push.notifyPutOnVisits([row('abiha', 'j1')]);
    expect(sent()).toHaveLength(1);
    const [ids, message, kind] = sent()[0];
    expect(ids).toEqual(['abiha']);
    expect(message).toMatchObject({
      title: 'New visit',
      data: {
        type: 'VISIT_ASSIGN',
        scheduledJobId: 'j1',
        serviceUserId: 'samuel',
      },
    });
    expect(message.body).toContain('Samuel Abeeha');
    expect(kind).toBe('visits');
  });

  it('many visits: one message per carer, starting with the first visit', async () => {
    const { push, sent } = hook([
      { ...row('abiha', 'j2'), start: LATER },
      row('abiha', 'j1'),
      row('daniel', 'j3'),
    ]);
    await push.notifyPutOnVisits([
      row('abiha', 'j2'),
      row('abiha', 'j1'),
      row('daniel', 'j3'),
    ]);
    expect(sent().map(([ids]) => ids)).toEqual([['abiha'], ['daniel']]);
    expect(sent()[0][1].title).toBe('New visits on your rota');
    expect(sent()[0][1].body).toContain(
      '2 visits, starting with Samuel Abeeha',
    );
    expect(sent()[0][1].body).not.toContain('no longer');
    expect(sent()[0][1].data.scheduledJobId).toBe('j1');
    expect(sent()[1][1].title).toBe('New visit');
  });

  it('says nothing about a visit that has ended; one still going on counts', async () => {
    const { push, sent } = hook([
      { ...row('abiha', 'ended'), start: new Date('2026-12-17T08:00:00Z') },
      {
        ...row('abiha', 'ended-no-end'),
        start: new Date('2026-12-17T09:00:00Z'),
        end: null,
      },
      { ...row('abiha', 'now'), start: new Date('2026-12-17T10:00:00Z') },
    ]);
    await push.notifyPutOnVisits(
      ['ended', 'ended-no-end', 'now'].map((id) => row('abiha', id)),
    );
    expect(sent()).toHaveLength(1);
    expect(sent()[0][1]).toMatchObject({
      title: 'New visit',
      data: { scheduledJobId: 'now' },
    });
  });

  it('says nothing to a carer no longer on the visit, or when nobody was added', async () => {
    // Daniel was on both visits before; only Abiha's were added, and she is off them again.
    const { push, sendToEmployees } = hook([row('daniel', 'j1')]);
    await push.notifyPutOnVisits([row('abiha', 'j1')]);
    await push.notifyPutOnVisits([]);
    expect(sendToEmployees).not.toHaveBeenCalled();
  });

  it('a failure never reaches the update that was saved', async () => {
    const { push, sendToEmployees } = hook([row('abiha', 'j1')]);
    sendToEmployees.mockRejectedValue(new Error('no network'));
    await expect(
      push.notifyPutOnVisits([row('abiha', 'j1')]),
    ).resolves.toBeUndefined();
  });
});

describe('who tells them', () => {
  const removal = (employeeId: string, scheduledJobId: string) => ({
    ...row(employeeId, scheduledJobId),
    allocationId: 'a',
    serviceUserId: 'samuel',
    visitStart: FUTURE,
    reason: 'r',
  });
  const pushMock = (log: string[]) => ({
    notifyPutOnVisits: jest.fn(() => void log.push('put on')),
    notifyTakenOffVisits: jest.fn(() => void log.push('taken off')),
    notifyVisitsMoved: jest.fn(() => void log.push('moved')),
  });

  it('a manager’s approval: after the save, with what changed over all the plan’s visits', async () => {
    const log: string[] = [];
    const carerPush = pushMock(log);
    jest
      .spyOn(carerSync, 'syncVisitPlanSlotCarersToScheduledJobs')
      .mockResolvedValueOnce({
        jobsUpdated: 1,
        added: [row('abiha', 'j1')],
        removed: [removal('daniel', 'j1')],
      })
      .mockResolvedValueOnce({
        jobsUpdated: 1,
        added: [row('daniel', 'j1')],
        removed: [],
      });
    const slot = {
      assignedEmployeeIds: [],
      carerAssignments: [],
      requiredCarers: 1,
    };
    const service = Object.assign(
      Object.create(
        VisitPlanDateChangesService.prototype,
      ) as VisitPlanDateChangesService,
      {
        carerPush,
        orgSettings: {
          getOperationalTimezone: () => Promise.resolve('Europe/London'),
        },
        prisma: {
          serviceUserVisitPlan: {
            findUnique: jest.fn().mockResolvedValue({
              status: 'ACTIVE',
              respectWorkingPatternOnSync: true,
              slots: [
                { id: 's1', ...slot },
                { id: 's2', ...slot },
              ],
            }),
          },
          $transaction: async (run: (tx: unknown) => Promise<unknown>) => {
            await run({});
            log.push('saved');
          },
        },
      },
    );
    await expect(service.resyncPlanCarers('office', 'plan')).resolves.toEqual({
      jobsUpdated: 2,
    });
    expect(log).toEqual(['saved', 'taken off', 'put on']);
    expect(carerPush.notifyPutOnVisits).toHaveBeenCalledWith([
      row('abiha', 'j1'),
    ]);
    expect(carerPush.notifyTakenOffVisits).toHaveBeenCalledWith([]);
  });

  describe('a plan edit', () => {
    /** `applyAmendmentImpact` gets the list it fills with the visits it moved. */
    const edit = async (
      applyAmendmentImpact: (userId: string, params: { moved: string[] }) => Promise<unknown>,
      log: string[],
    ) => {
      const carerPush = pushMock(log);
      jest
        .spyOn(carerSync, 'syncVisitPlanSlotCarersToScheduledJobs')
        .mockResolvedValue({
          jobsUpdated: 1,
          added: [row('daniel', 'j1')],
          removed: [removal('abiha', 'j1')],
        });
      const plan = {
        id: 'plan',
        status: VisitPlanStatus.ACTIVE,
        slots: [],
        respectWorkingPatternOnSync: true,
      };
      const any = new Proxy({}, { get: () => jest.fn().mockResolvedValue([]) });
      const tx = new Proxy(
        {
          visitPlanSlot: {
            findFirst: jest.fn().mockResolvedValue({
              id: 's1',
              assignedEmployeeIds: ['daniel'],
              carerAssignments: [],
              requiredCarers: 1,
              nightDuty: null,
            }),
          },
          serviceUserVisitPlan: {
            update: jest.fn(),
            findUniqueOrThrow: jest.fn().mockResolvedValue(plan),
          },
        },
        { get: (t, model: string) => t[model] ?? any },
      );
      const service = Object.assign(
        Object.create(
          ServiceUserVisitPlansService.prototype,
        ) as ServiceUserVisitPlansService,
        {
          carerPush,
          getPlanOrThrow: () => Promise.resolve(plan),
          loadMedicationRoundCatalog: () => Promise.resolve([]),
          snapshot: () => ({}),
          mapPlan: () => ({}),
          normalizeSlots: () => [{ slotCode: 'LUNCH' }],
          upsertPlanSlot: () => Promise.resolve(),
          longerVisitTimes: () => Promise.resolve([]),
          holdLongerPlanVisits: () =>
            Promise.resolve({
              keepOldTime: new Set(),
              message: null,
              timebank: [],
            }),
          orgSettings: {
            getOperationalTimezone: () => Promise.resolve('Europe/London'),
          },
          hoursApprovals: {
            planVisitsByCarer: jest.fn(),
            // A time change that waited for a manager goes ahead in the save, moving j3.
            reconcileForPlan: jest.fn(
              (_u: string, _s: string, _p: string, _tx: unknown, options: { movedJobIds: string[] }) =>
                Promise.resolve(void options.movedJobIds.push('j3')),
            ),
          },
          weeklyHours: { reserveTimebank: jest.fn() },
          amendmentImpact: { applyAmendmentImpact },
          audit: { logAudit: jest.fn() },
          prisma: {
            $transaction: async (run: (t: unknown) => Promise<unknown>) => {
              const out = await run(tx);
              log.push('saved');
              return out;
            },
          },
        },
      );
      const done = service.update('office', 'samuel', 'plan', {
        slots: [{}],
        amendmentReason: 'Abeeha test',
        applyScheduleImpact: true,
      });
      return { done, carerPush };
    };

    it('tells the added carer and the carers of moved visits once the visits have their new times', async () => {
      const log: string[] = [];
      const { done, carerPush } = await edit((_u, params) => {
        params.moved.push('j1', 'j2');
        log.push('times moved');
        return Promise.resolve({});
      }, log);
      await done;
      expect(log).toEqual(['saved', 'taken off', 'times moved', 'put on', 'moved']);
      expect(carerPush.notifyPutOnVisits).toHaveBeenCalledWith([row('daniel', 'j1')]);
      // Daniel hears "New visit" for j1, not also that its time changed.
      expect(carerPush.notifyVisitsMoved).toHaveBeenCalledWith(['j3', 'j1', 'j2'], {
        except: [row('daniel', 'j1')],
      });
    });

    it('still tells them when moving the visits fails: what was saved before the failure', async () => {
      const log: string[] = [];
      const { done, carerPush } = await edit((_u, params) => {
        params.moved.push('j1');
        return Promise.reject(new Error('move failed'));
      }, log);
      await expect(done).rejects.toThrow('move failed');
      expect(log).toEqual(['saved', 'taken off', 'put on', 'moved']);
      expect(carerPush.notifyVisitsMoved).toHaveBeenCalledWith(['j3', 'j1'], expect.anything());
    });
  });
});
