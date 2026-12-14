/**
 * Service-level branch scope for per-person modules with special-category data that are also reached
 * outside the service-users/:id routes (cross-person queues, analytics, governance alerts, other services):
 * body map, care plan review queue, assessment review queue. A signed-in branch user is limited to people
 * in their branches; `null` (an organisation-level system caller) is not filtered.
 */
import { NotFoundException } from '@nestjs/common';
import { OrgScopeService } from '../common/org-scope/org-scope.service';
import { BodyMapService } from './body-map.service';
import { BodyMapAlertsService } from './body-map-alerts.service';
import { ServiceUserCarePlansService } from '../service-user-care-plans/service-user-care-plans.service';
import { ServiceUserAssessmentsService } from '../service-user-assessments/service-user-assessments.service';
import { RecordScopeGuard } from '../common/scope/record-scope.guard';
import { Reflector } from '@nestjs/core';
import { RECORD_SCOPE_KEY } from '../common/scope/record-scope.decorator';

const branchA: any = { id: 'u-a', roles: ['Manager'], roleKeys: ['MANAGER'], permissions: [], accountKind: 'user', assignedLocationIds: ['loc-a'] };
const admin: any = { id: 'admin', roles: ['Admin'], roleKeys: ['ADMIN'], permissions: [], accountKind: 'user', assignedLocationIds: null };
const AUDIENCE_A = {
  OR: [{ locationId: { in: ['loc-a'] } }, { assignments: { some: { deletedAt: null, locationId: { in: ['loc-a'] } } } }],
};

function prismaMock() {
  return {
    bodyMapRecord: {
      findMany: jest.fn(() => Promise.resolve([])),
      count: jest.fn(() => Promise.resolve(0)),
      groupBy: jest.fn(() => Promise.resolve([])),
      findFirst: jest.fn(),
    },
    bodyMapAlert: { findMany: jest.fn(() => Promise.resolve([])), findFirst: jest.fn(() => Promise.resolve(null)), update: jest.fn() },
    bodyMapMarker: { findFirst: jest.fn() },
    serviceUser: { findFirst: jest.fn() },
    serviceUserCarePlanInstance: { findMany: jest.fn(() => Promise.resolve([])) },
    serviceUserAssessment: { findMany: jest.fn(() => Promise.resolve([])) },
  } as any;
}

function bodyMap(prisma: any) {
  const alerts = new BodyMapAlertsService(prisma);
  return { service: new BodyMapService(prisma, { get: () => 'uploads' } as never, {} as never, alerts, new OrgScopeService(prisma)), alerts };
}

describe('Body map (special-category, reached outside service-users/:id)', () => {
  it('review queue: branch user limited to their branches; system caller unfiltered', async () => {
    const prisma = prismaMock();
    const { service } = bodyMap(prisma);
    await service.reviewQueue(branchA, {});
    expect(prisma.bodyMapRecord.findMany.mock.calls[0][0].where.AND).toEqual([{ serviceUser: AUDIENCE_A }]);
    prisma.bodyMapRecord.findMany.mockClear();
    await service.reviewQueue(null, {});
    expect(prisma.bodyMapRecord.findMany.mock.calls[0][0].where.AND).toBeUndefined();
  });

  it('analytics: every count limited to the user’s branches', async () => {
    const prisma = prismaMock();
    const { service } = bodyMap(prisma);
    await service.analytics(branchA);
    for (const [args] of prisma.bodyMapRecord.count.mock.calls) {
      expect(args.where.AND).toEqual([{ serviceUser: AUDIENCE_A }]);
    }
    expect(prisma.bodyMapRecord.count).toHaveBeenCalled();
  });

  it('governance alerts: limited to the user’s branches; company-wide users see all', async () => {
    const prisma = prismaMock();
    const { service } = bodyMap(prisma);
    await service.branchGovernanceAlerts(branchA);
    expect(prisma.bodyMapAlert.findMany.mock.calls[0][0].where.AND).toEqual([{ serviceUser: AUDIENCE_A }]);
    prisma.bodyMapAlert.findMany.mockClear();
    await service.branchGovernanceAlerts(admin);
    expect(prisma.bodyMapAlert.findMany.mock.calls[0][0].where.AND).toBeUndefined();
  });

  it('dismissing an alert through one person’s route cannot touch another person’s alert', async () => {
    const prisma = prismaMock();
    const { service } = bodyMap(prisma);
    await expect(service.dismissAlert('u-a', 'su-a', 'alert-of-su-b')).rejects.toBeInstanceOf(NotFoundException);
    expect(prisma.bodyMapAlert.findFirst.mock.calls[0][0].where).toEqual({ id: 'alert-of-su-b', serviceUserId: 'su-a' });
    expect(prisma.bodyMapAlert.update).not.toHaveBeenCalled();
  });

  it('record and marker routes are scoped through the record’s service user (404 across branches)', async () => {
    const prisma = prismaMock();
    prisma.bodyMapRecord.findFirst.mockResolvedValue({ serviceUserId: 'su-b' });
    prisma.bodyMapMarker.findFirst.mockResolvedValue({ bodyMapRecord: { serviceUserId: 'su-b' } });
    prisma.serviceUser.findFirst.mockResolvedValue({ locationId: 'loc-b', assignments: [] });
    const guard = new RecordScopeGuard(new Reflector(), new OrgScopeService(prisma));
    for (const rule of [{ kind: 'bodyMapRecord', key: 'id' }, { kind: 'bodyMapMarker', key: 'id' }]) {
      const handler = () => undefined;
      Reflect.defineMetadata(RECORD_SCOPE_KEY, [rule], handler);
      const ctx: any = {
        getHandler: () => handler,
        getClass: () => class {},
        switchToHttp: () => ({ getRequest: () => ({ user: branchA, params: { id: 'x' } }) }),
      };
      await expect(guard.canActivate(ctx)).rejects.toBeInstanceOf(NotFoundException);
    }
  });
});

describe('Care plan and assessment review queues', () => {
  it('care plans: branch user limited; system caller (reminders, set-up checklist) unfiltered', async () => {
    const prisma = prismaMock();
    const svc = new ServiceUserCarePlansService(prisma, {} as never, {} as never, new OrgScopeService(prisma));
    await svc.reviewQueue(branchA, { status: 'all' }, { carePlanDueSoonDays: 14 } as never);
    expect(prisma.serviceUserCarePlanInstance.findMany.mock.calls[0][0].where.serviceUser.AND).toEqual([AUDIENCE_A]);
    prisma.serviceUserCarePlanInstance.findMany.mockClear();
    await svc.reviewQueue(null, { status: 'all' }, { carePlanDueSoonDays: 14 } as never);
    expect(prisma.serviceUserCarePlanInstance.findMany.mock.calls[0][0].where.serviceUser.AND).toBeUndefined();
  });

  it('assessments: branch user limited; system caller unfiltered', async () => {
    const prisma = prismaMock();
    const svc = new ServiceUserAssessmentsService(prisma, {} as never, new OrgScopeService(prisma));
    await svc.reviewQueue(branchA, {});
    expect(prisma.serviceUserAssessment.findMany.mock.calls[0][0].where.serviceUser.AND).toEqual([AUDIENCE_A]);
    prisma.serviceUserAssessment.findMany.mockClear();
    await svc.reviewQueue(null, {});
    expect(prisma.serviceUserAssessment.findMany.mock.calls[0][0].where.serviceUser.AND).toBeUndefined();
  });
});
