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
    medicationAdministrationRound: { findMany: jest.fn(async () => []) },
    $transaction: jest.fn(),
  };
  tx.$transaction.mockImplementation((cb: (t: unknown) => unknown) => cb(tx));
  const careStart = {
    lockServiceUser: jest.fn(async () => ({ id: 'su1', statusCode: 'ACTIVE' })),
    assertCanStartCare: jest.fn(async () => ({ ready: true })),
  };
  const service = Object.create(ServiceUserVisitPlansService.prototype) as ServiceUserVisitPlansService;
  Object.assign(service, {
    prisma: tx,
    careStart,
    audit: { logAudit: jest.fn() },
    hoursApprovals: { reconcileForPlan: jest.fn() },
  });
  jest.spyOn(service as any, 'getPlanOrThrow').mockResolvedValue({ id: 'p1', status: planStatus, slots: [{ isEnabled: true }] });
  jest.spyOn(service as any, 'mapPlan').mockReturnValue({ id: 'p1' });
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
