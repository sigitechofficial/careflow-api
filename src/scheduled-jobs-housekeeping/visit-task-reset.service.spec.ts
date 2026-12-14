import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { VisitTaskResetService } from './visit-task-reset.service';
import { AuditAction } from '../audit-logs/enums/audit-action.enum';

/**
 * RP-93: resetting one visit task keeps its earlier record (marked superseded by a TASK-scope reset), never
 * deletes or changes MAR, observations or body maps (it is held while one is recorded), and lets only a
 * manager pass the Settings > Dom Care switch and window, with an override reason.
 */
const JOB = 'job-1';
const ASSIGNMENT = 'asg-1';
const REASON = 'Carer ticked this task on the wrong visit';
const OVERRIDE = 'Manager checked with the carer on the phone';
const HOUR = 3_600_000;

type Opts = {
  startedHoursAgo?: number;
  policy?: { enabled: boolean; windowHours: number };
  completion?: Record<string, unknown> | null;
  taskName?: string;
  flagsJson?: Record<string, unknown> | null;
  mar?: number;
  observations?: number;
  bodyMaps?: number;
  lockedRecon?: number;
  status?: string;
  previousTaskResets?: number;
};

function setup(o: Opts = {}) {
  const start = new Date(Date.now() - (o.startedHoursAgo ?? 2) * HOUR);
  const updates: Record<string, Array<{ where: unknown; data: unknown }>> = {};
  const deletes: string[] = [];
  const del = (name: string) => jest.fn(async () => {
    deletes.push(name);
    return { count: 1 };
  });
  const completion =
    o.completion === null
      ? null
      : { id: 'tc-1', scheduledJobId: JOB, assignmentId: ASSIGNMENT, taskCatalogueTaskId: 'cat-1', isCompleted: true, recordedValue: null, notes: 'done', completedAt: start, ...(o.completion ?? {}) };
  const tx: Record<string, any> = {
    $queryRaw: jest.fn(async () => []),
    scheduledJob: {
      findFirst: jest.fn(async () => ({
        id: JOB,
        jobName: 'Morning call',
        status: o.status ?? 'COMPLETED',
        serviceUserId: 'su-1',
        scheduledStartDateTime: start,
        metadata: { taskResets: {} },
        serviceUser: { firstName: 'Ann', lastName: 'Lee', preferredName: null, locationId: 'loc-g' },
        visits: [{ id: 'visit-1' }],
        deliveryResets: Array.from({ length: o.previousTaskResets ?? 0 }, (_, i) => ({ id: `r${i}`, attemptNumber: i + 1, resetAt: start, reason: 'x', overrideUsed: false })),
      })),
      update: jest.fn(async () => ({})),
    },
    scheduledVisitTaskCompletion: {
      findFirst: jest.fn(async () => completion),
      updateMany: jest.fn(async (args: { where: unknown; data: unknown }) => {
        (updates.tasks ??= []).push(args);
        return { count: 1 };
      }),
      delete: del('taskCompletion'),
      deleteMany: del('taskCompletion'),
    },
    serviceUserVisitTaskAssignment: {
      findFirst: jest.fn(async () => ({
        id: ASSIGNMENT,
        task: { id: 'cat-1', name: o.taskName ?? 'Help with breakfast', flagsJson: o.flagsJson ?? null, category: { group: { code: 'NUTRITION' } } },
      })),
    },
    taskCatalogueTask: { findFirst: jest.fn(async () => null) },
    visitTimelineEvent: {
      findMany: jest.fn(async () => [{ id: 'tl-1' }, { id: 'tl-2' }]),
      updateMany: jest.fn(async (args: { where: unknown; data: unknown }) => {
        (updates.timeline ??= []).push(args);
        return { count: 2 };
      }),
      deleteMany: del('timeline'),
    },
    medicationAdministrationEvent: {
      findMany: jest.fn(async () => Array.from({ length: o.mar ?? 0 }, (_, i) => ({ id: `mar-${i}` }))),
      updateMany: del('mar'),
    },
    serviceUserObservation: {
      findMany: jest.fn(async () => Array.from({ length: o.observations ?? 0 }, (_, i) => ({ id: `obs-${i}` }))),
      updateMany: del('obs'),
    },
    bodyMapRecord: {
      findMany: jest.fn(async () => Array.from({ length: o.bodyMaps ?? 0 }, (_, i) => ({ id: `bm-${i}` }))),
      update: del('bodyMap'),
    },
    visitReconciliation: { count: jest.fn(async () => o.lockedRecon ?? 0) },
    visitDeliveryReset: { create: jest.fn(async () => ({})) },
  };
  const prisma = { ...tx, $transaction: jest.fn(async (fn: (t: unknown) => unknown) => fn(tx)) };
  const audit = { logAudit: jest.fn(async () => undefined) };
  const settings = { getVisitResetPolicy: jest.fn(async () => o.policy ?? { enabled: true, windowHours: 72 }) };
  const timeline = { upsertEvent: jest.fn(async () => null) };
  const notifications = { notifyUsers: jest.fn(async () => undefined) };
  const service = new VisitTaskResetService(prisma as never, audit as never, settings as never, timeline as never, notifications as never);
  return { service, tx, updates, deletes, audit, timeline };
}

const MANAGER = { id: 'mgr', email: 'm@x', roles: ['Manager'], roleKeys: ['MANAGER'], permissions: ['scheduling.visit.reset', 'scheduling.visit.reset.override'], accountKind: 'user' } as const;
const RESETTER = { ...MANAGER, id: 'res', permissions: ['scheduling.visit.reset'] } as const;

describe('VisitTaskResetService (RP-93)', () => {
  it('keeps the task record: completion and its log entries are superseded by a TASK reset, nothing is deleted', async () => {
    const { service, tx, updates, deletes, audit, timeline } = setup();
    const out = await service.reset(RESETTER as never, JOB, ASSIGNMENT, { reason: REASON });

    expect(deletes).toEqual([]);
    const created = tx.visitDeliveryReset.create.mock.calls[0][0].data;
    expect(created).toMatchObject({ id: out.resetId, scheduledJobId: JOB, scope: 'TASK', taskKey: ASSIGNMENT, taskName: 'Help with breakfast', attemptNumber: 1, reason: REASON, overrideUsed: false });
    expect(created.priorSnapshot.completion).toMatchObject({ id: 'tc-1', notes: 'done' });
    expect(updates.tasks[0]).toEqual({ where: { id: 'tc-1', supersededByResetId: null }, data: { supersededByResetId: out.resetId, supersededAt: expect.any(Date) } });
    expect(updates.timeline[0].where).toEqual({ id: { in: ['tl-1', 'tl-2'] }, supersededByResetId: null });
    expect(audit.logAudit.mock.calls[0][0]).toMatchObject({ action: AuditAction.SCHEDULED_JOB_TASK_RESET, recordId: 'tc-1' });
    expect(audit.logAudit.mock.calls[0][0].metadata).toMatchObject({ resetId: out.resetId, reason: REASON, override: false, supersededIds: { taskCompletions: ['tc-1'], timelineEvents: ['tl-1', 'tl-2'] } });
    expect(timeline.upsertEvent).toHaveBeenCalledWith(expect.objectContaining({ actorKind: 'office', title: 'Help with breakfast — reset' }));
    // The carer app sees the task at its start state again.
    expect(tx.scheduledJob.update.mock.calls[0][0].data.metadata.taskResets).toHaveProperty(ASSIGNMENT);
  });

  it('numbers attempts per task', async () => {
    const { service, tx } = setup({ previousTaskResets: 2 });
    await service.reset(RESETTER as never, JOB, ASSIGNMENT, { reason: REASON });
    expect(tx.visitDeliveryReset.create.mock.calls[0][0].data.attemptNumber).toBe(3);
    expect(tx.scheduledJob.findFirst.mock.calls[0][0].select.deliveryResets.where).toEqual({ scope: 'TASK', taskKey: ASSIGNMENT });
  });

  it('needs a reason of at least 20 characters', async () => {
    const { service, tx } = setup();
    await expect(service.reset(RESETTER as never, JOB, ASSIGNMENT, { reason: 'wrong visit' })).rejects.toBeInstanceOf(BadRequestException);
    expect(tx.visitDeliveryReset.create).not.toHaveBeenCalled();
  });

  it.each([
    ['MEDICATION_RECORDED', { taskName: 'Medication prompt', flagsJson: { emarPrompt: true }, mar: 1 }],
    ['OBSERVATION_RECORDED', { taskName: 'Record mood', flagsJson: { feedsObservation: ['wellbeing'] }, observations: 1 }],
    ['NOTHING_TO_RESET', { completion: { isCompleted: false, notes: null, completedAt: null, recordedValue: null } }],
    ['CANCELLED', { status: 'CANCELLED' }],
    ['RECONCILIATION_LOCKED', { lockedRecon: 1 }],
  ] as Array<[string, Opts]>)('holds the reset (%s), even for a manager with an override reason, and changes nothing', async (code, opts) => {
    const { service, tx, deletes } = setup(opts);
    const preview = await service.preview(MANAGER as never, JOB, ASSIGNMENT);
    expect(preview.data.holds.map((h) => h.code)).toContain(code);
    expect(preview.data.canReset).toBe(false);
    await expect(service.reset(MANAGER as never, JOB, ASSIGNMENT, { reason: REASON, overrideReason: OVERRIDE })).rejects.toBeInstanceOf(BadRequestException);
    expect(tx.visitDeliveryReset.create).not.toHaveBeenCalled();
    expect(deletes).toEqual([]);
  });

  it('never removes MAR, observations or body maps (no update or delete is made on them)', async () => {
    const { service, tx } = setup();
    await service.reset(RESETTER as never, JOB, ASSIGNMENT, { reason: REASON });
    expect(tx.medicationAdministrationEvent.updateMany).not.toHaveBeenCalled();
    expect(tx.serviceUserObservation.updateMany).not.toHaveBeenCalled();
    expect(tx.bodyMapRecord.update).not.toHaveBeenCalled();
  });

  it('outside the window: refused without the override permission, then needs an override reason, then audited as an override', async () => {
    const plain = setup({ startedHoursAgo: 100 });
    await expect(plain.service.reset(RESETTER as never, JOB, ASSIGNMENT, { reason: REASON })).rejects.toBeInstanceOf(ForbiddenException);

    const noReason = setup({ startedHoursAgo: 100 });
    await expect(noReason.service.reset(MANAGER as never, JOB, ASSIGNMENT, { reason: REASON })).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'TASK_RESET_OVERRIDE_REASON_REQUIRED', canOverride: true }),
    });

    const ok = setup({ startedHoursAgo: 100 });
    const out = await ok.service.reset(MANAGER as never, JOB, ASSIGNMENT, { reason: REASON, overrideReason: OVERRIDE });
    expect(out.override).toBe(true);
    expect(ok.tx.visitDeliveryReset.create.mock.calls[0][0].data).toMatchObject({ overrideUsed: true, overrideReason: OVERRIDE, overriddenBlocks: ['OUTSIDE_WINDOW'] });
    expect(ok.audit.logAudit.mock.calls[0][0].action).toBe(AuditAction.SCHEDULED_JOB_TASK_RESET_BY_OVERRIDE);
  });

  it('setting off: the preview asks for an override and says where the setting is', async () => {
    const { service } = setup({ policy: { enabled: false, windowHours: 72 } });
    const p = await service.preview(RESETTER as never, JOB, ASSIGNMENT);
    expect(p.data.requiresOverride).toBe(true);
    expect(p.data.canOverride).toBe(false);
    expect(p.data.canReset).toBe(false);
    expect(p.data.blocks[0]).toMatchObject({ code: 'SETTING_OFF' });
    expect(p.data.blocks[0].label).toMatch(/Settings › General › Dom Care/);
  });
});
