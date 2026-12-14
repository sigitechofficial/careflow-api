import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { VisitConsentVoidService } from './visit-consent-void.service';
import { AuditAction } from '../audit-logs/enums/audit-action.enum';

/**
 * RP-94: a visit's consent-to-care record is never deleted. Voiding it keeps the record with who, when and
 * why, clears the carer app's cached copy so consent is recorded again, and is audited; the Settings > Dom
 * Care switch and window apply, with a manager override and reason.
 */
const JOB = 'job-1';
const REASON = 'Consent was recorded on the wrong person by mistake';
const OVERRIDE = 'Registered manager confirmed with the family today';
const HOUR = 3_600_000;

function setup(o: { startedHoursAgo?: number; policy?: { enabled: boolean; windowHours: number }; consents?: number; status?: string } = {}) {
  const start = new Date(Date.now() - (o.startedHoursAgo ?? 2) * HOUR);
  const deletes: string[] = [];
  const tx: Record<string, any> = {
    $queryRaw: jest.fn(async () => []),
    scheduledJob: {
      findFirst: jest.fn(async () => ({
        id: JOB,
        jobName: 'Morning call',
        status: o.status ?? 'IN_PROGRESS',
        serviceUserId: 'su-1',
        scheduledStartDateTime: start,
        metadata: { employeeApp: { careConsent: { status: 'GRANTED' }, checkIn: { at: 'x' } } },
        visits: [{ id: 'visit-1' }],
      })),
      update: jest.fn(async () => ({})),
    },
    visitCareConsent: {
      findMany: jest.fn(async () =>
        Array.from({ length: o.consents ?? 1 }, (_, i) => ({ id: `c-${i}`, status: 'GRANTED', reason: null, capturedByEmployeeId: 'emp-1', deviceRecordedAt: start, createdAt: start })),
      ),
      updateMany: jest.fn(async () => ({ count: 1 })),
      deleteMany: jest.fn(async () => {
        deletes.push('consent');
        return { count: 1 };
      }),
    },
  };
  const prisma = { ...tx, $transaction: jest.fn(async (fn: (t: unknown) => unknown) => fn(tx)) };
  const audit = { logAudit: jest.fn(async () => undefined) };
  const settings = { getVisitResetPolicy: jest.fn(async () => o.policy ?? { enabled: true, windowHours: 72 }) };
  const timeline = { upsertEvent: jest.fn(async () => null) };
  const service = new VisitConsentVoidService(prisma as never, audit as never, settings as never, timeline as never);
  return { service, tx, deletes, audit, timeline };
}

const MANAGER = { id: 'mgr', email: 'm@x', roles: ['Manager'], roleKeys: ['MANAGER'], permissions: ['scheduling.visit.consent.void', 'scheduling.visit.reset.override'], accountKind: 'user' } as const;
const VOIDER = { ...MANAGER, id: 'v', permissions: ['scheduling.visit.consent.void'] } as const;

describe('VisitConsentVoidService (RP-94)', () => {
  it('voids the current record with who, when and why; nothing is deleted; the carer app is asked again', async () => {
    const { service, tx, deletes, audit, timeline } = setup();
    const out = await service.void(VOIDER as never, JOB, { reason: REASON });

    expect(deletes).toEqual([]);
    expect(out).toEqual({ voidedConsentIds: ['c-0'], override: false });
    expect(tx.visitCareConsent.findMany.mock.calls[0][0].where).toEqual({ scheduledJobId: JOB, supersededByResetId: null, voidedAt: null });
    expect(tx.visitCareConsent.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ['c-0'] }, voidedAt: null },
      data: { voidedAt: expect.any(Date), voidedById: 'v', voidReason: REASON, voidOverrideReason: null },
    });
    const meta = tx.scheduledJob.update.mock.calls[0][0].data.metadata;
    expect(meta.employeeApp).not.toHaveProperty('careConsent');
    expect(meta.employeeApp).toHaveProperty('checkIn');
    expect(audit.logAudit.mock.calls[0][0]).toMatchObject({ action: AuditAction.VISIT_CARE_CONSENT_VOIDED, recordId: JOB });
    expect(audit.logAudit.mock.calls[0][0].oldValues).toEqual({ consents: [{ id: 'c-0', status: 'GRANTED', reason: null }] });
    expect(timeline.upsertEvent).toHaveBeenCalledWith(expect.objectContaining({ actorKind: 'office', eventType: 'task' }));
  });

  it('needs a reason of at least 20 characters', async () => {
    const { service, tx } = setup();
    await expect(service.void(VOIDER as never, JOB, { reason: 'mistake' })).rejects.toBeInstanceOf(BadRequestException);
    expect(tx.visitCareConsent.updateMany).not.toHaveBeenCalled();
  });

  it('holds when there is nothing to void or the visit is cancelled', async () => {
    const none = setup({ consents: 0 });
    await expect(none.service.void(MANAGER as never, JOB, { reason: REASON, overrideReason: OVERRIDE })).rejects.toBeInstanceOf(BadRequestException);
    const cancelled = setup({ status: 'CANCELLED' });
    await expect(cancelled.service.void(MANAGER as never, JOB, { reason: REASON, overrideReason: OVERRIDE })).rejects.toBeInstanceOf(BadRequestException);
    expect(none.tx.visitCareConsent.updateMany).not.toHaveBeenCalled();
    expect(cancelled.tx.visitCareConsent.updateMany).not.toHaveBeenCalled();
  });

  it('setting off or outside the window: only a manager with the override permission and an override reason', async () => {
    const off = setup({ policy: { enabled: false, windowHours: 72 } });
    await expect(off.service.void(VOIDER as never, JOB, { reason: REASON })).rejects.toBeInstanceOf(ForbiddenException);

    const late = setup({ startedHoursAgo: 100 });
    await expect(late.service.void(MANAGER as never, JOB, { reason: REASON })).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'CONSENT_VOID_OVERRIDE_REASON_REQUIRED' }),
    });

    const ok = setup({ startedHoursAgo: 100 });
    const out = await ok.service.void(MANAGER as never, JOB, { reason: REASON, overrideReason: OVERRIDE });
    expect(out.override).toBe(true);
    expect(ok.tx.visitCareConsent.updateMany.mock.calls[0][0].data.voidOverrideReason).toBe(OVERRIDE);
    expect(ok.audit.logAudit.mock.calls[0][0].action).toBe(AuditAction.VISIT_CARE_CONSENT_VOIDED_BY_OVERRIDE);
  });
});
