import { ConversionSideEffectsService, enqueueConversionSideEffect, SIDE_EFFECT_MAX_ATTEMPTS } from './conversion-side-effects.service';

const actor: any = { id: 'u1', permissions: [], assignedLocationIds: null };

function setup(row: Record<string, unknown> = {}) {
  const state: any = {
    id: 'se1',
    enquiryId: 'e1',
    serviceUserId: 'su1',
    kind: 'CARE_PACKAGE_DRAFT',
    quotationVersionId: 'v2',
    status: 'PENDING',
    attempts: 0,
    lastError: null,
    resultId: null,
    nextAttemptAt: new Date(0),
    createdById: 'u1',
    ...row,
  };
  const prisma: any = {
    conversionSideEffect: {
      findMany: jest.fn(async () => [state]),
      findFirst: jest.fn(async () => state),
      findUniqueOrThrow: jest.fn(async () => state),
      updateMany: jest.fn(async ({ where, data }: any) => {
        const ok = (!where.status || (typeof where.status === 'string' ? where.status === state.status : where.status.in.includes(state.status)));
        if (!ok) return { count: 0 };
        Object.assign(state, data);
        return { count: 1 };
      }),
      update: jest.fn(async ({ data }: any) => Object.assign(state, data)),
      upsert: jest.fn(async () => ({ id: 'se1' })),
    },
    initialAssessmentSubmission: { findFirst: jest.fn(async () => null) },
    enquiryEvent: { create: jest.fn() },
    $transaction: jest.fn(async (cb: any) => cb(prisma)),
  };
  const audit = { logAudit: jest.fn() };
  const quotations = { carePackageForConversion: jest.fn(async () => ({ visitPlanId: 'p1', created: true, error: null })) };
  const ia = { createSubmission: jest.fn(async () => ({ data: { id: 'ia1' } })) };
  const service = new ConversionSideEffectsService(prisma, audit as never, quotations as never, ia as never);
  return { service, prisma, state, quotations, ia, audit };
}

describe('RP-13 conversion side effects (outbox)', () => {
  it('is recorded in the conversion transaction, once per conversion and kind', async () => {
    const tx: any = { conversionSideEffect: { upsert: jest.fn(async () => ({ id: 'se1' })) } };
    await enqueueConversionSideEffect(tx, { enquiryId: 'e1', serviceUserId: 'su1', kind: 'CARE_PACKAGE_DRAFT', quotationVersionId: 'v2', createdById: 'u1' });
    expect(tx.conversionSideEffect.upsert).toHaveBeenCalledWith(expect.objectContaining({
      where: { enquiryId_serviceUserId_kind: { enquiryId: 'e1', serviceUserId: 'su1', kind: 'CARE_PACKAGE_DRAFT' } },
    }));
  });

  it('runs straight after the commit and records what it made', async () => {
    const { service, state, quotations } = setup();
    const views = await service.runForConversion('e1', 'su1', actor);
    expect(quotations.carePackageForConversion).toHaveBeenCalledWith(actor, 'e1', 'v2', undefined);
    expect(state).toEqual(expect.objectContaining({ status: 'DONE', resultId: 'p1', attempts: 1, lastError: null }));
    expect(views[0]).toEqual(expect.objectContaining({ kind: 'CARE_PACKAGE_DRAFT', status: 'DONE', resultId: 'p1' }));
  });

  it('a failure is kept with its error and retried later with back-off — never swallowed', async () => {
    const { service, state, quotations } = setup();
    quotations.carePackageForConversion.mockRejectedValueOnce(new Error('Weekly contracted hours must be set'));
    await service.runForConversion('e1', 'su1', actor);
    expect(state.status).toBe('PENDING');
    expect(state.attempts).toBe(1);
    expect(state.lastError).toBe('Weekly contracted hours must be set');
    expect(state.nextAttemptAt.getTime()).toBeGreaterThan(Date.now());
  });

  it(`after ${SIDE_EFFECT_MAX_ATTEMPTS} attempts it is FAILED: on the timeline and in the audit log; a retry on demand runs it again`, async () => {
    const { service, state, quotations, prisma, audit } = setup({ attempts: SIDE_EFFECT_MAX_ATTEMPTS - 1 });
    quotations.carePackageForConversion.mockRejectedValueOnce(new Error('boom'));
    await service.runForConversion('e1', 'su1', actor);
    expect(state.status).toBe('FAILED');
    expect(prisma.enquiryEvent.create).toHaveBeenCalledWith({ data: expect.objectContaining({ action: 'Draft care package from the accepted quote not made' }) });
    expect(audit.logAudit).toHaveBeenCalledWith(expect.objectContaining({ action: 'conversion_side_effect_failed' }));
    const r = await service.retry(actor, 'e1', 'se1');
    expect(state.status).toBe('DONE');
    expect(r.data).toEqual(expect.objectContaining({ status: 'DONE' }));
  });

  it('the draft initial assessment is made once: an assessment already started counts', async () => {
    const { service, state, ia, prisma } = setup({ kind: 'INITIAL_ASSESSMENT_DRAFT', quotationVersionId: null });
    prisma.initialAssessmentSubmission.findFirst.mockResolvedValueOnce({ id: 'ia-existing' });
    await service.runForConversion('e1', 'su1', actor);
    expect(ia.createSubmission).not.toHaveBeenCalled();
    expect(state).toEqual(expect.objectContaining({ status: 'DONE', resultId: 'ia-existing' }));
  });

  it('the job runs what is due, on behalf of the person who converted', async () => {
    const { service, quotations } = setup();
    const out = await service.runDue();
    expect(out).toEqual({ status: 'success', summary: { due: 1, done: 1 } });
    expect(quotations.carePackageForConversion.mock.calls[0][0]).toEqual(expect.objectContaining({ id: 'u1' }));
  });
});
