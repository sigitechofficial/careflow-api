/**
 * RP-12 on the care package and rota paths: activating a care package starts care (status rule,
 * care-start gates, manager override, guarded claim on the plan's state); bulk rota candidates carry
 * the care-start reasons; the shared scheduling check never rosters a Pre-admission person.
 */
import { ConflictException, NotFoundException } from '@nestjs/common';
import { ServiceUserVisitPlansService } from './service-user-visit-plans.service';
import { withCareStart } from './visit-plan-bulk-schedule.service';
import { ensureActiveServiceUser } from '../scheduling/scheduling-validation.util';

const manager: any = { id: 'm1', permissions: ['service_users.care_start.override'] };

function setup(planStatus: 'DRAFT' | 'SUSPENDED' | 'ACTIVE' = 'DRAFT') {
  const tx: any = {
    serviceUserVisitPlan: {
      findMany: jest.fn(async () => []),
      updateMany: jest.fn(async () => ({ count: 1 })),
      update: jest.fn(async () => ({ id: 'p1', status: 'ACTIVE' })),
    },
    visitPlanStatusEvent: { create: jest.fn() },
    enquiry: { findFirst: jest.fn(async () => null) },
    enquiryQuotationVersion: { findFirst: jest.fn(async () => null) },
    medicationAdministrationRound: { findMany: jest.fn(async () => []) },
    $transaction: jest.fn(),
  };
  tx.$transaction.mockImplementation((cb: (t: unknown) => unknown) => cb(tx));
  const careStart = {
    lockServiceUser: jest.fn(async () => ({ id: 'su1', statusCode: 'ACTIVE' })),
    assertCanStartCare: jest.fn(async () => ({ ready: true })),
    policy: jest.fn(async () => ({ overrideReasonMinLength: 20 })),
  };
  const service = Object.create(ServiceUserVisitPlansService.prototype) as ServiceUserVisitPlansService;
  Object.assign(service, {
    prisma: tx,
    careStart,
    audit: { logAudit: jest.fn() },
    hoursApprovals: { reconcileForPlan: jest.fn() },
  });
  jest.spyOn(service as any, 'getPlanOrThrow').mockResolvedValue({
    id: 'p1',
    status: planStatus,
    effectiveFrom: new Date('2026-12-14T00:00:00Z'),
    serviceUser: { serviceStartDate: null },
    slots: [{ isEnabled: true }],
  });
  jest.spyOn(service as any, 'mapPlan').mockReturnValue({ id: 'p1' });
  jest.spyOn(service as any, 'opsTodayUtc').mockResolvedValue(new Date('2026-12-14T00:00:00Z'));
  return { service, tx, careStart };
}

describe('RP-12 visit plan activation', () => {
  it('runs the care-start check (with the override reason) inside the activation transaction before activating', async () => {
    const { service, tx, careStart } = setup();
    await service.activate('m1', 'su1', 'p1', undefined, { overrideReason: 'Agreed with the council duty manager today' } as never, manager);
    expect(careStart.lockServiceUser).toHaveBeenCalledWith(tx, 'su1');
    expect(careStart.assertCanStartCare).toHaveBeenCalledWith(tx, manager, 'su1', expect.objectContaining({
      context: 'VISIT_PLAN_ACTIVATION',
      override: { reason: 'Agreed with the council duty manager today' },
    }));
    expect(tx.serviceUserVisitPlan.update).toHaveBeenCalled();
  });

  it('a Pre-admission person cannot have a care package activated', async () => {
    const { service, tx, careStart } = setup();
    careStart.lockServiceUser.mockResolvedValueOnce({ id: 'su1', statusCode: 'PRE_ADMISSION' });
    const err = await service.activate('m1', 'su1', 'p1', undefined, {} as never, manager).catch((e) => e);
    expect(err).toBeInstanceOf(ConflictException);
    expect(err.getResponse().code).toBe('CARE_START_STATUS');
    expect(tx.serviceUserVisitPlan.update).not.toHaveBeenCalled();
  });

  it('unmet care-start gates stop the activation', async () => {
    const { service, tx, careStart } = setup();
    careStart.assertCanStartCare.mockRejectedValueOnce(new ConflictException({ code: 'CARE_START_NOT_READY' }));
    await expect(service.activate('m1', 'su1', 'p1', undefined, {} as never, manager)).rejects.toBeInstanceOf(ConflictException);
    expect(tx.serviceUserVisitPlan.update).not.toHaveBeenCalled();
    expect(tx.serviceUserVisitPlan.updateMany).not.toHaveBeenCalled();
  });

  it('claims the plan in the state it was read in: a concurrent change gives 409 and nothing else is ended', async () => {
    const { service, tx } = setup();
    tx.serviceUserVisitPlan.updateMany.mockResolvedValueOnce({ count: 0 });
    await expect(service.activate('m1', 'su1', 'p1', undefined, {} as never, manager)).rejects.toBeInstanceOf(ConflictException);
    expect(tx.serviceUserVisitPlan.updateMany).toHaveBeenCalledTimes(1);
    expect(tx.serviceUserVisitPlan.updateMany.mock.calls[0][0].where).toEqual({ id: 'p1', status: 'DRAFT', deletedAt: null });
    expect(tx.serviceUserVisitPlan.update).not.toHaveBeenCalled();
  });
});

describe('RP-12 bulk rota readiness', () => {
  it('a plan with ready slots is not ready when the person has a care-start blocker; the reason comes first', () => {
    const slots = { ready: true, issues: [], enabledSlotCount: 2 };
    expect(withCareStart(slots, [])).toEqual({ ready: true, issues: [], enabledSlotCount: 2 });
    expect(withCareStart(slots, ['Funding line in force and ready to bill: No funding line in force on 10 Dec 2026'])).toEqual({
      ready: false,
      issues: ['Funding line in force and ready to bill: No funding line in force on 10 Dec 2026'],
      enabledSlotCount: 2,
    });
    expect(withCareStart({ ready: false, issues: ['AM: set times'], enabledSlotCount: 1 }, ['Pre-admission people are not put on the rota']).issues).toEqual([
      'Pre-admission people are not put on the rota',
      'AM: set times',
    ]);
  });
});

describe('RP-12 scheduling: Pre-admission is never rostered', () => {
  const db = (row: unknown) => ({ serviceUser: { findFirst: jest.fn(async () => row) } }) as never;
  it('refuses a Pre-admission person, a missing or inactive one, and allows an Active one', async () => {
    await expect(ensureActiveServiceUser(db({ id: 'a', status: { code: 'PRE_ADMISSION' } }), 'a')).rejects.toBeInstanceOf(ConflictException);
    await expect(ensureActiveServiceUser(db(null), 'a')).rejects.toBeInstanceOf(NotFoundException);
    await expect(ensureActiveServiceUser(db({ id: 'a', status: { code: 'ACTIVE' } }), 'a')).resolves.toBeUndefined();
  });
});

describe('RP-14 activation above the quoted hours', () => {
  const QUOTE = { id: 'v2', versionNumber: 2, weeklyCoverageMinutes: 600, patterns: [], quotation: { quotationNumber: 'EQ-1' } };
  function withQuote(planHours: string, slots: unknown[] = [{ isEnabled: true, daysOfWeek: [1], durationMinutes: 60, plannedStartTime: '09:00', plannedEndTime: '10:00' }]) {
    const ctx = setup();
    (ctx.service as any).getPlanOrThrow.mockResolvedValue({
      id: 'p1',
      status: 'DRAFT',
      effectiveFrom: new Date('2026-12-14T00:00:00Z'),
      serviceUser: { serviceStartDate: null },
      weeklyContractedHours: planHours,
      sourceEnquiryQuotationVersionId: 'v2',
      slots,
    });
    ctx.tx.enquiryQuotationVersion.findFirst.mockResolvedValue(QUOTE);
    return ctx;
  }

  it('within the quote (10h) activates; above it is 409 with both figures, nothing activated', async () => {
    const ok = withQuote('10');
    await ok.service.activate('m1', 'su1', 'p1', undefined, {} as never, manager);
    expect(ok.tx.serviceUserVisitPlan.update).toHaveBeenCalled();
    const over = withQuote('12');
    const err = await over.service.activate('m1', 'su1', 'p1', undefined, {} as never, manager).catch((e) => e);
    expect(err.getResponse()).toEqual(expect.objectContaining({ code: 'QUOTED_HOURS_EXCEEDED', quotedHours: 10, planHours: 12, canOverride: true }));
    expect(over.tx.serviceUserVisitPlan.update).not.toHaveBeenCalled();
  });

  it('counts the visits when they add up to more than the declared hours', async () => {
    const slots = [{ isEnabled: true, daysOfWeek: [1, 2, 3, 4, 5, 6, 0], durationMinutes: 120, plannedStartTime: '09:00', plannedEndTime: '11:00' }];
    const { service } = withQuote('10', slots);
    const err = await service.activate('m1', 'su1', 'p1', undefined, {} as never, manager).catch((e) => e);
    expect(err.getResponse()).toEqual(expect.objectContaining({ code: 'QUOTED_HOURS_EXCEEDED', planHours: 14 }));
  });

  it('a manager override needs the permission and a long enough reason, and is audited', async () => {
    const noPerm = withQuote('12');
    await expect(noPerm.service.activate('c1', 'su1', 'p1', undefined, { quotedHoursOverrideReason: 'Assessment found more need than quoted' } as never, { id: 'c1', permissions: [] } as never)).rejects.toThrow(/override permission/);
    const short = withQuote('12');
    await expect(short.service.activate('m1', 'su1', 'p1', undefined, { quotedHoursOverrideReason: 'more' } as never, manager)).rejects.toThrow(/at least 20/);
    const ok = withQuote('12');
    await ok.service.activate('m1', 'su1', 'p1', undefined, { quotedHoursOverrideReason: 'Assessment found more need than quoted; council agreed' } as never, manager);
    expect((ok.service as any).audit.logAudit).toHaveBeenCalledWith(expect.objectContaining({ action: 'visit_plan_quoted_hours_overridden', metadata: expect.objectContaining({ quotedHours: 10, planHours: 12 }) }));
    expect(ok.tx.serviceUserVisitPlan.update).toHaveBeenCalled();
  });
});

describe('A1 activation keeps the planned care start', () => {
  const plan = (effectiveFrom: string, serviceStartDate: string | null) => ({
    id: 'p1',
    status: 'DRAFT',
    effectiveFrom: new Date(`${effectiveFrom}T00:00:00Z`),
    serviceUser: { serviceStartDate: serviceStartDate ? new Date(`${serviceStartDate}T00:00:00Z`) : null },
    slots: [{ isEnabled: true }],
  });
  const startSaved = (tx: any) =>
    tx.serviceUserVisitPlan.update.mock.calls[0][0].data.effectiveFrom.toISOString().slice(0, 10);

  it('a draft that starts on 5 Jan (the quote) still starts on 5 Jan when activated on 14 Dec', async () => {
    const { service, tx } = setup();
    (service as any).getPlanOrThrow.mockResolvedValue(plan('2027-01-05', null));
    await service.activate('m1', 'su1', 'p1', undefined, {}, manager);
    expect(startSaved(tx)).toBe('2027-01-05');
  });

  it('a later Service Start Date on the profile wins', async () => {
    const { service, tx } = setup();
    (service as any).getPlanOrThrow.mockResolvedValue(plan('2026-12-20', '2027-01-05'));
    await service.activate('m1', 'su1', 'p1', undefined, {}, manager);
    expect(startSaved(tx)).toBe('2027-01-05');
  });

  it('a draft whose planned start has passed (and no service start) starts today', async () => {
    const { service, tx } = setup();
    (service as any).getPlanOrThrow.mockResolvedValue(plan('2026-11-01', null));
    await service.activate('m1', 'su1', 'p1', undefined, {}, manager);
    expect(startSaved(tx)).toBe('2026-12-14');
  });

  it('staff may choose the start on purpose, but not in the past or before the Service Start Date', async () => {
    const { service, tx } = setup();
    (service as any).getPlanOrThrow.mockResolvedValue(plan('2027-01-05', '2027-01-05'));
    await service.activate('m1', 'su1', 'p1', undefined, { careStartsOn: '2027-01-12' }, manager);
    expect(startSaved(tx)).toBe('2027-01-12');
    await expect(
      service.activate('m1', 'su1', 'p1', undefined, { careStartsOn: '2027-01-04' }, manager),
    ).rejects.toThrow(/Service Start Date is 5 Jan 2027/);
    await expect(
      service.activate('m1', 'su1', 'p1', undefined, { careStartsOn: '2026-12-13' }, manager),
    ).rejects.toThrow(/passed/);
  });

  it('re-activating a suspended package keeps its original start', async () => {
    const { service, tx } = setup('SUSPENDED');
    (service as any).getPlanOrThrow.mockResolvedValue({ ...plan('2026-10-01', null), status: 'SUSPENDED' });
    await service.activate('m1', 'su1', 'p1', undefined, { reactivationReason: 'Back home' }, manager);
    expect(tx.serviceUserVisitPlan.update.mock.calls[0][0].data.effectiveFrom).toBeUndefined();
  });
});
