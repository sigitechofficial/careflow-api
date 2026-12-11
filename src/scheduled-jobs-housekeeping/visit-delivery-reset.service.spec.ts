import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { VisitDeliveryResetService } from './visit-delivery-reset.service';
import { AuditAction } from '../audit-logs/enums/audit-action.enum';

/**
 * JRY-183: "Reset to planned" keeps the earlier delivery (marks it superseded), never deletes it, never
 * touches SOS / welfare alerts or clinical records, refuses invoiced / paid visits, and lets only a manager
 * override the Settings > Dom Care switch, the window and an open SOS / welfare alert, with a reason.
 */
const JOB = 'job-1';
const REASON = 'Carer clocked into the wrong visit by mistake';
const OVERRIDE = 'Branch manager confirmed the SOS was a test press';
const HOUR = 3_600_000;

type Opts = {
  startedHoursAgo?: number;
  policy?: { enabled: boolean; windowHours: number };
  exceptions?: Array<{ id: string; kind: string; lifecycle: string }>;
  recon?: Partial<{ includedInPayrollRunId: string | null; paidByUkPayrollRunId: string | null; includedInInvoiceRunId: string | null; chargeLockedByInvoiceRunId: string | null; status: string }>;
  status?: string;
};

function setup(o: Opts = {}) {
  const start = new Date(Date.now() - (o.startedHoursAgo ?? 2) * HOUR);
  const updates: Record<string, Array<{ where: unknown; data: unknown }>> = {};
  const deletes: string[] = [];
  const rec = (name: string) => ({
    findMany: jest.fn(async () => [{ id: `${name}-1` }, { id: `${name}-2` }]),
    updateMany: jest.fn(async (args: { where: unknown; data: unknown }) => {
      (updates[name] ??= []).push(args);
      return { count: 2 };
    }),
    deleteMany: jest.fn(async () => {
      deletes.push(name);
      return { count: 0 };
    }),
  });
  const exceptions = o.exceptions ?? [
    { id: 'exc-late', kind: 'LATE_ARRIVAL', lifecycle: 'DETECTED' },
    { id: 'exc-sos', kind: 'CARER_SOS', lifecycle: 'CLOSED' },
  ];
  const tx: Record<string, any> = {
    $queryRaw: jest.fn(async () => []),
    scheduledJob: {
      findFirst: jest.fn(async () => ({
        id: JOB,
        jobName: 'Morning call',
        status: o.status ?? 'COMPLETED',
        serviceUserId: 'su-1',
        requiredCarers: 1,
        scheduledStartDateTime: start,
        scheduledEndDateTime: new Date(start.getTime() + HOUR),
        metadata: { employeeApp: { checkIn: { at: start.toISOString() } }, extraCareNotes: 'kept in snapshot' },
        serviceUser: { firstName: 'Ann', lastName: 'Lee', preferredName: null, locationId: 'loc-g' },
        visits: [{ id: 'visit-1', status: 'COMPLETED', actualStartDateTime: start, actualEndDateTime: start }],
        allocations: [{ id: 'alloc-1', employeeId: 'emp-1', status: 'ALLOCATED', actualStartDateTime: start, actualEndDateTime: start }],
        deliveryResets: [],
      })),
      update: jest.fn(async () => ({})),
    },
    visitAttendanceEvent: rec('attendance'),
    scheduledVisitTaskCompletion: rec('tasks'),
    visitCareConsent: rec('consent'),
    visitTimelineEvent: rec('timeline'),
    visitAreaLock: rec('areaLocks'),
    visitCheckInMethodGrant: rec('grants'),
    ecmException: {
      findMany: jest.fn(async () => exceptions.map((e) => ({ ...e, title: e.kind, createdAt: new Date() }))),
      // A1: closing goes through the lifecycle service (one alert at a time).
      findUnique: jest.fn(() => Promise.resolve({
        acknowledgedAt: null,
        acknowledgedById: null,
        firstActionAt: null,
        resolvedAt: null,
        resolvedById: null,
        closedAt: null,
        closedById: null,
      })),
      update: jest.fn((args: { where: unknown; data: unknown }) => {
        (updates.ecmException ??= []).push(args);
        return Promise.resolve({ id: 'exc' });
      }),
      updateMany: jest.fn(async (args: { where: unknown; data: unknown }) => {
        (updates.ecmException ??= []).push(args);
        return { count: 1 };
      }),
      deleteMany: jest.fn(async () => deletes.push('ecmException')),
    },
    ecmNotificationEvidence: {
      findMany: jest.fn(async () => [{ id: 'ev-late', ecmExceptionId: 'exc-late' }, { id: 'ev-sos', ecmExceptionId: 'exc-sos' }]),
      updateMany: jest.fn(async (args: { where: unknown; data: unknown }) => {
        (updates.evidence ??= []).push(args);
        return { count: 1 };
      }),
    },
    lateVisitAlertLog: rec('lateAlerts'),
    carerVisitPushReceipt: rec('push'),
    visitAttendanceVerification: rec('verifications'),
    visitReconciliation: {
      findMany: jest.fn(async () => [
        {
          id: 'recon-1',
          status: o.recon?.status ?? 'PENDING_REVIEW',
          scheduledVisitId: 'visit-1',
          includedInPayrollRunId: o.recon?.includedInPayrollRunId ?? null,
          paidByUkPayrollRunId: o.recon?.paidByUkPayrollRunId ?? null,
          includedInInvoiceRunId: o.recon?.includedInInvoiceRunId ?? null,
          chargeLockedByInvoiceRunId: o.recon?.chargeLockedByInvoiceRunId ?? null,
          _count: { payrollRunLines: 0, invoiceRunLines: 0 },
          invoiceRunClaim: null,
        },
      ]),
      updateMany: jest.fn(async (args: { where: unknown; data: unknown }) => {
        (updates.recon ??= []).push(args);
        return { count: 1 };
      }),
      deleteMany: jest.fn(async () => deletes.push('recon')),
    },
    medicationAdministrationEvent: { findMany: jest.fn(async () => [{ id: 'mar-1' }]), deleteMany: jest.fn(async () => deletes.push('mar')) },
    serviceUserObservation: { findMany: jest.fn(async () => [{ id: 'obs-1' }]), deleteMany: jest.fn(async () => deletes.push('obs')) },
    bodyMapRecord: { findMany: jest.fn(async () => []), deleteMany: jest.fn(async () => deletes.push('bodyMap')) },
    serviceUserTimebankCharge: { count: jest.fn(async () => 0) },
    ecmVisitEvaluation: {
      findUnique: jest.fn(async () => ({ id: 'eval-1', missedVisitThresholdMinutes: 60, actualCheckInAt: start, actualCheckOutAt: start, actualDurationMinutes: 30, startVarianceMinutes: 1, endVarianceMinutes: 1, durationVarianceMinutes: 0 })),
      update: jest.fn(async () => ({})),
    },
    visitAction: { findMany: jest.fn(async () => []), updateMany: jest.fn() },
    visitDeliveryReset: { create: jest.fn(async () => ({})) },
    financeException: { updateMany: jest.fn(async () => ({ count: 0 })) },
    payEvaluationFailure: { findMany: jest.fn(async () => []), update: jest.fn() },
    scheduledVisit: { updateMany: jest.fn(async () => ({ count: 1 })) },
    jobAllocation: { updateMany: jest.fn(async () => ({ count: 1 })) },
  };
  const prisma = { ...tx, $transaction: jest.fn(async (fn: (t: unknown) => unknown) => fn(tx)) };
  const audit = { logAudit: jest.fn(async () => undefined) };
  const settings = { getVisitResetPolicy: jest.fn(async () => o.policy ?? { enabled: true, windowHours: 72 }) };
  const push = { notify: jest.fn() };
  const service = new VisitDeliveryResetService(prisma as never, audit as never, settings as never, push as never);
  return { service, tx, updates, deletes, audit, push };
}

const MANAGER = { id: 'mgr', email: 'm@x', roles: ['Manager'], roleKeys: ['MANAGER'], permissions: ['scheduling.visit.reset', 'scheduling.visit.reset.override'], accountKind: 'user' } as const;
const RESETTER = { ...MANAGER, id: 'res', permissions: ['scheduling.visit.reset'] } as const;

describe('VisitDeliveryResetService (JRY-183)', () => {
  it('keeps the earlier delivery: everything is marked superseded, nothing is deleted', async () => {
    const { service, tx, updates, deletes, audit, push } = setup();
    const out = await service.reset(RESETTER as never, JOB, { reason: REASON });

    expect(deletes).toEqual([]);
    const created = tx.visitDeliveryReset.create.mock.calls[0][0].data;
    expect(created).toMatchObject({ scheduledJobId: JOB, attemptNumber: 1, reason: REASON, overrideUsed: false, priorJobStatus: 'COMPLETED' });
    expect(created.priorSnapshot.job.delivery).toMatchObject({ extraCareNotes: 'kept in snapshot' });
    for (const t of ['attendance', 'tasks', 'consent', 'timeline', 'areaLocks', 'grants', 'lateAlerts', 'push', 'verifications']) {
      expect(updates[t][0].data).toEqual({ supersededByResetId: out.resetId, supersededAt: expect.any(Date) });
    }
    // pay and charge record: superseded status, never paid or invoiced
    expect(updates.recon[0].data).toMatchObject({ supersededByResetId: out.resetId, status: 'SUPERSEDED' });
    expect(audit.logAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: AuditAction.SCHEDULED_JOB_DELIVERY_RESET,
        metadata: expect.objectContaining({ resetId: out.resetId, supersededIds: expect.objectContaining({ attendanceEvents: ['attendance-1', 'attendance-2'] }) }),
      }),
    );
    expect(push.notify).toHaveBeenCalledWith(expect.objectContaining({ employeeIds: ['emp-1'], scheduledJobId: JOB }));
  });

  it('never supersedes or closes an SOS / welfare alert, nor its notices; other exceptions are closed as superseded', async () => {
    const { service, updates } = setup();
    await service.reset(RESETTER as never, JOB, { reason: REASON });
    const closeCall = updates.ecmException.find((u) => (u.data as { lifecycle?: string }).lifecycle === 'CLOSED');
    expect(updates.ecmException.filter((u) => (u.data as { lifecycle?: string }).lifecycle === 'CLOSED')).toHaveLength(1);
    expect(closeCall?.where).toEqual({ id: 'exc-late' });
    const stamp = updates.ecmException.find((u) => (u.data as { supersededByResetId?: string }).supersededByResetId);
    expect(stamp?.where).toEqual({ id: { in: ['exc-late'] }, supersededByResetId: null });
    expect(updates.evidence[0].where).toEqual({ id: { in: ['ev-late'] }, supersededByResetId: null });
  });

  it('keeps medication, observations and body maps exactly as recorded', async () => {
    const { service, tx } = setup();
    const out = await service.reset(RESETTER as never, JOB, { reason: REASON });
    expect(tx.medicationAdministrationEvent.deleteMany).not.toHaveBeenCalled();
    expect(tx.serviceUserObservation.deleteMany).not.toHaveBeenCalled();
    expect(out.kept).toMatchObject({ medicationEvents: 1, observations: 1 });
  });

  it('an open SOS blocks the reset unless a manager overrides with a reason (audited as override)', async () => {
    const exceptions = [{ id: 'exc-sos', kind: 'CARER_SOS', lifecycle: 'ACKNOWLEDGED' }];
    await expect(setup({ exceptions }).service.reset(RESETTER as never, JOB, { reason: REASON })).rejects.toBeInstanceOf(ForbiddenException);
    await expect(setup({ exceptions }).service.reset(MANAGER as never, JOB, { reason: REASON })).rejects.toThrow(/override reason/);
    const s = setup({ exceptions });
    const out = await s.service.reset(MANAGER as never, JOB, { reason: REASON, overrideReason: OVERRIDE });
    expect(out.override).toBe(true);
    expect(s.audit.logAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: AuditAction.SCHEDULED_JOB_DELIVERY_RESET_BY_OVERRIDE,
        metadata: expect.objectContaining({ overrideReason: OVERRIDE, overriddenBlocks: ['OPEN_SAFEGUARDING_ALERT'] }),
      }),
    );
    // the SOS itself is still untouched
    expect((s.updates.ecmException ?? []).every((u) => !JSON.stringify(u.where).includes('exc-sos'))).toBe(true);
  });

  it('the setting and the window are gates a manager can override, never anyone else', async () => {
    await expect(setup({ policy: { enabled: false, windowHours: 72 } }).service.reset(RESETTER as never, JOB, { reason: REASON })).rejects.toThrow(/turned off/);
    await expect(setup({ startedHoursAgo: 100 }).service.reset(RESETTER as never, JOB, { reason: REASON })).rejects.toThrow(/more than the 72 hours/);
    const ok = await setup({ startedHoursAgo: 100 }).service.reset(MANAGER as never, JOB, { reason: REASON, overrideReason: OVERRIDE });
    expect(ok.override).toBe(true);
  });

  it('never resets a visit whose pay or charge is in a run, paid, charge-locked or locked (no override)', async () => {
    for (const recon of [
      { includedInPayrollRunId: 'run-1' },
      { paidByUkPayrollRunId: 'uk-1' },
      { includedInInvoiceRunId: 'inv-1' },
      { chargeLockedByInvoiceRunId: 'inv-2' },
      { status: 'LOCKED' },
    ]) {
      const s = setup({ recon });
      await expect(s.service.reset(MANAGER as never, JOB, { reason: REASON, overrideReason: OVERRIDE })).rejects.toBeInstanceOf(BadRequestException);
      expect(s.tx.visitDeliveryReset.create).not.toHaveBeenCalled();
    }
  });

  it('needs a reason of 20 characters and refuses a cancelled visit', async () => {
    await expect(setup().service.reset(MANAGER as never, JOB, { reason: 'too short' })).rejects.toThrow(/at least 20/);
    await expect(setup({ status: 'CANCELLED' }).service.reset(MANAGER as never, JOB, { reason: REASON })).rejects.toThrow(/Reinstate/);
  });

  it('preview lists what is superseded, what is kept, the holds and the blocks', async () => {
    const { service } = setup({ exceptions: [{ id: 'exc-sos', kind: 'CARER_SOS', lifecycle: 'DETECTED' }] });
    const { data } = await service.preview(RESETTER as never, JOB);
    expect(data.requiresOverride).toBe(true);
    expect(data.canOverride).toBe(false);
    expect(data.canReset).toBe(false);
    expect(data.blocks.map((b) => b.code)).toEqual(['OPEN_SAFEGUARDING_ALERT']);
    expect(data.supersede.find((r) => r.key === 'attendanceEvents')?.count).toBe(2);
    expect(data.kept.safeguardingAlerts).toHaveLength(1);
    expect(data.reasonMinLength).toBe(20);
  });

  it('RP-95: supersedes the carers’ attendance time checks so the next delivery gets its own', async () => {
    const { service, updates } = setup();
    const out = await service.reset(RESETTER as never, JOB, { reason: REASON });
    expect(updates.verifications[0].where).toEqual({ id: { in: ['verifications-1', 'verifications-2'] }, supersededByResetId: null });
    expect(updates.verifications[0].data).toEqual({ supersededByResetId: out.resetId, supersededAt: expect.any(Date) });
  });

  it('RP-92 follow-up: the preview warns that a "potential missed visit" alert follows once the visit is past its missed time', async () => {
    const past = setup({ startedHoursAgo: 2 });
    const p1 = await past.service.preview(RESETTER as never, JOB);
    expect(p1.data.consequences).toEqual([expect.objectContaining({ code: 'POTENTIAL_MISSED_ALERT' })]);
    expect(p1.data.consequences[0].label).toMatch(/potential missed visit/);

    const future = setup({ startedHoursAgo: -3 });
    const p2 = await future.service.preview(RESETTER as never, JOB);
    expect(p2.data.consequences).toEqual([]);
  });

  it('numbers visit attempts from visit resets only (task resets are numbered per task)', async () => {
    const { service, tx } = setup();
    await service.preview(RESETTER as never, JOB);
    expect(tx.scheduledJob.findFirst.mock.calls[0][0].select.deliveryResets.where).toEqual({ scope: 'VISIT' });
  });
});
