import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { RotaResetService } from './rota-reset.service';
import { AuditAction } from '../audit-logs/enums/audit-action.enum';
import type { RequestUser } from '../common/decorators/current-user.decorator';

const SU = '11111111-1111-4111-8111-111111111111';
const REASON = 'Rota generated from the wrong plan version';
const OVERRIDE = 'Branch manager approved the reset on the phone';
const hours = (h: number) => new Date(Date.now() + h * 3_600_000);

const user = (permissions: string[], roles = ['Manager']): RequestUser =>
  ({ id: 'u-1', email: 'm@x', roles, permissions, accountKind: 'staff' }) as unknown as RequestUser;
const MANAGER = user(['scheduling.rota.reset', 'scheduling.rota.reset.override']);
const RESET_ONLY = user(['scheduling.rota.reset'], ['Custom scheduler']);

const counts = (over: Record<string, number> = {}) => ({
  attendanceEvents: 0,
  visitTaskCompletions: 0,
  actions: 0,
  voiceNotes: 0,
  careConsents: 0,
  timebankEntries: 0,
  ...over,
});
const jobRow = (id: string, start: Date, over: Record<string, unknown> = {}) => ({
  id,
  jobName: `Visit ${id}`,
  status: 'ALLOCATED',
  scheduledStartDateTime: start,
  metadata: { source: 'plan' },
  visits: [{ id: `v-${id}`, status: 'PLANNED', actualStartDateTime: null, actualEndDateTime: null, visitPlanSlot: { visitPlanId: 'plan-active' } }],
  allocations: [{ id: `a-${id}`, employeeId: 'emp-1' }],
  cancellation: null,
  _count: counts(),
  ...over,
});

function makePrisma() {
  const jobs = [
    jobRow('future', hours(72)),
    jobRow('soon', hours(2)),
    jobRow('done', hours(-30), { status: 'COMPLETED', visits: [{ id: 'v-done', status: 'COMPLETED', actualStartDateTime: hours(-30), actualEndDateTime: hours(-29), visitPlanSlot: { visitPlanId: 'plan-active' } }] }),
    jobRow('invoiced', hours(96)),
    jobRow('checkedin', hours(100), { _count: counts({ attendanceEvents: 1 }) }),
  ];
  const db = {
    serviceUser: { findFirst: jest.fn(async () => ({ firstName: 'Ada', lastName: 'Lovelace', preferredName: null })) },
    scheduledJob: { findMany: jest.fn(async () => jobs), update: jest.fn(async () => ({})) },
    serviceUserVisitPlan: {
      findMany: jest.fn(async () => [
        { id: 'plan-active', status: 'ACTIVE', effectiveFrom: hours(-1000) },
        { id: 'plan-draft', status: 'DRAFT', effectiveFrom: hours(200) },
      ]),
      updateMany: jest.fn(async () => ({ count: 1 })),
    },
    visitReconciliation: {
      findMany: jest.fn(async () => [
        { scheduledJobId: 'invoiced', chargeLockedByInvoiceRunId: 'run-1', includedInInvoiceRunId: 'run-1', includedInPayrollRunId: null, paidByUkPayrollRunId: null },
      ]),
    },
    employeeHoursApproval: { findMany: jest.fn(async () => [{ id: 'hap-1' }]), updateMany: jest.fn(async () => ({ count: 1 })) },
    jobAllocation: { updateMany: jest.fn(async () => ({ count: 1 })) },
    scheduledVisit: { updateMany: jest.fn(async () => ({ count: 1 })) },
    visitPlanAmendment: { create: jest.fn(async () => ({})) },
    $queryRaw: jest.fn(async () => []),
    $transaction: jest.fn(),
  };
  db.$transaction.mockImplementation(async (fn: (tx: typeof db) => unknown) => fn(db));
  return db;
}

function setup(enabled: boolean) {
  const prisma = makePrisma();
  const audit = { logAudit: jest.fn(async () => ({})) };
  const orgSettings = { getRotaResetPolicy: jest.fn(async () => ({ enabled, noticeHours: 24 })) };
  const push = { notify: jest.fn() };
  const service = new RotaResetService(prisma as never, audit as never, orgSettings as never, push as never);
  return { prisma, audit, orgSettings, push, service };
}

describe('RP-90 RotaResetService', () => {
  it('refuses a reason shorter than 20 characters before touching anything', async () => {
    const { service, prisma } = setup(true);
    await expect(service.reset(MANAGER, SU, { reason: 'too short' })).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('setting OFF: refused without an override reason (and tells a manager they can override)', async () => {
    const { service, prisma } = setup(false);
    const err = await service.reset(MANAGER, SU, { reason: REASON }).catch((e: ForbiddenException) => e);
    expect(err).toBeInstanceOf(ForbiddenException);
    expect((err as ForbiddenException).getResponse()).toEqual(expect.objectContaining({ code: 'ROTA_RESET_DISABLED', canOverride: true }));
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('setting OFF: someone with scheduling.rota.reset but not the override permission cannot override', async () => {
    const { service, prisma } = setup(false);
    const err = await service.reset(RESET_ONLY, SU, { reason: REASON, overrideReason: OVERRIDE }).catch((e) => e);
    expect(err).toBeInstanceOf(ForbiddenException);
    expect((err as ForbiddenException).getResponse()).toEqual(expect.objectContaining({ code: 'ROTA_RESET_OVERRIDE_NOT_ALLOWED' }));
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('setting OFF: a short override reason is refused', async () => {
    const { service } = setup(false);
    await expect(service.reset(MANAGER, SU, { reason: REASON, overrideReason: 'ok boss' })).rejects.toBeInstanceOf(BadRequestException);
  });

  it('setting OFF: a manager override goes through and writes the distinct "rota reset by override" audit row', async () => {
    const { service, audit } = setup(false);
    const res = await service.reset(MANAGER, SU, { reason: REASON, overrideReason: OVERRIDE });
    expect(res.data.override).toBe(true);
    expect(audit.logAudit).toHaveBeenCalledTimes(1);
    const row = (audit.logAudit.mock.calls[0] as unknown[])[0] as Record<string, any>;
    expect(row.action).toBe(AuditAction.SERVICE_USER_ROTA_RESET_BY_OVERRIDE);
    expect(row.userId).toBe('u-1');
    expect(row.recordId).toBe(SU);
    expect(row.metadata).toEqual(expect.objectContaining({ reason: REASON, override: true, overrideReason: OVERRIDE }));
    expect(row.newValues.removed).toEqual(expect.objectContaining({ visits: 1, jobs: 1, allocations: 1, plans: 1, pendingHoursApprovals: 1 }));
    expect(row.newValues.kept.visits).toBe(4);
    expect(row.tx).toBeDefined();
  });

  it('setting ON: removes only the future, unworked visit; past, completed, in-window, invoiced and checked-in visits are kept', async () => {
    const { service, prisma, audit, push } = setup(true);
    const res = await service.reset(MANAGER, SU, { reason: REASON, overrideReason: OVERRIDE });

    expect(res.data.override).toBe(false);
    expect((audit.logAudit.mock.calls[0] as unknown[])[0]).toEqual(expect.objectContaining({ action: AuditAction.SERVICE_USER_ROTA_RESET }));
    expect(((audit.logAudit.mock.calls[0] as unknown[])[0] as Record<string, any>).metadata.overrideReason).toBeNull();

    // Soft delete only, and only the removable job.
    expect(prisma.scheduledJob.update).toHaveBeenCalledTimes(1);
    expect(prisma.scheduledJob.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'future' },
        data: expect.objectContaining({ deletedAt: expect.any(Date), isActive: false, deletedById: 'u-1', metadata: expect.objectContaining({ source: 'plan', rotaReset: expect.objectContaining({ reason: REASON }) }) }),
      }),
    );
    expect(prisma.scheduledVisit.updateMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ scheduledJobId: { in: ['future'] } }) }));
    expect(prisma.jobAllocation.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ scheduledJobId: { in: ['future'] } }), data: expect.objectContaining({ unallocationReason: `Rota reset: ${REASON}` }) }),
    );
    // The plan in force has kept visits; only the unstarted draft goes.
    expect(prisma.serviceUserVisitPlan.updateMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ id: { in: ['plan-draft'] } }) }));

    const kept = Object.fromEntries(res.data.kept.items.map((i) => [i.scheduledJobId, i.reasons]));
    expect(kept.soon).toEqual(['WITHIN_NOTICE_WINDOW']);
    expect(kept.done).toEqual(expect.arrayContaining(['IN_THE_PAST', 'COMPLETED']));
    expect(kept.invoiced).toEqual(expect.arrayContaining(['PRICED', 'CHARGE_LOCKED', 'ON_INVOICE']));
    expect(kept.checkedin).toEqual(['CHECKED_IN']);
    expect(res.data.kept.plans).toEqual([expect.objectContaining({ planId: 'plan-active', reason: 'HAS_KEPT_VISITS' })]);

    // Rows are locked before deciding, and carers on the removed visit are told.
    expect(prisma.$queryRaw).toHaveBeenCalledTimes(2);
    expect(push.notify).toHaveBeenCalledWith(expect.objectContaining({ scheduledJobId: 'future', employeeIds: ['emp-1'], kind: 'VISIT_REMOVED' }));
  });

  it('preview changes nothing and reports whether an override is needed', async () => {
    const { service, prisma } = setup(false);
    const res = await service.preview(RESET_ONLY, SU);
    expect(res.data).toEqual(expect.objectContaining({ requiresOverride: true, canOverride: false, canReset: false, reasonMinLength: 20 }));
    expect(res.data.remove.jobs).toBe(1);
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(prisma.scheduledJob.update).not.toHaveBeenCalled();
  });
});
