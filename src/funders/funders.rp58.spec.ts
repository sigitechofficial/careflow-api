import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { ExecutionContext } from '@nestjs/common';
import { OrgScopeService } from '../common/org-scope/org-scope.service';
import { RecordScopeGuard, recordScopeRulesFor } from '../common/scope/record-scope.guard';
import { RECORD_SCOPE_KEY, type RecordScopeRule } from '../common/scope/record-scope.decorator';
import { FundersController } from './funders.controller';
import { FundersService } from './funders.service';

/**
 * RP-58: private payer accounts (`Funder.privateClientServiceUserId`) hold a family payer's name, email and
 * address. By id they are now that person's data: 404 outside the person's branches, on GET, PATCH and
 * DELETE, in the route guard and again in the service. Organisation funders stay readable by every branch
 * and are changed only organisation-wide (company-wide users or `billing.scope.organisation`).
 */
const companyUser: any = { id: 'admin', roles: ['Admin'], roleKeys: ['ADMIN'], permissions: [], accountKind: 'user', assignedLocationIds: null };
const greenwich: any = { id: 'om-g', roles: ['Manager'], roleKeys: ['MANAGER'], permissions: [], accountKind: 'user', assignedLocationIds: ['loc-g'] };
const greenwichWithOrgBilling: any = { ...greenwich, permissions: ['billing.scope.organisation'] };

const PAYER_G = 'funder-payer-g'; // paying for su-g (Greenwich)
const PAYER_X = 'funder-payer-x'; // paying for su-x (another branch)
const COUNCIL = 'funder-council';

function prismaMock() {
  const funders: Record<string, any> = {
    [PAYER_G]: { id: PAYER_G, name: 'Grace (paying for G)', privateClientServiceUserId: 'su-g', deletedAt: null },
    [PAYER_X]: { id: PAYER_X, name: 'Xavier (paying for X)', privateClientServiceUserId: 'su-x', deletedAt: null },
    [COUNCIL]: { id: COUNCIL, name: 'Royal Borough', privateClientServiceUserId: null, deletedAt: null },
  };
  const people: Record<string, any> = {
    'su-g': { locationId: 'loc-g', assignments: [] },
    'su-x': { locationId: 'loc-x', assignments: [] },
  };
  const prisma: any = {
    funder: {
      findFirst: jest.fn(({ where }: any) => Promise.resolve(funders[where.id] ?? null)),
      update: jest.fn(({ where, data }: any) => Promise.resolve({ ...funders[where.id], ...data })),
      create: jest.fn(({ data }: any) => Promise.resolve({ id: 'new', ...data })),
    },
    serviceUser: { findFirst: jest.fn(({ where }: any) => Promise.resolve(people[where.id] ?? null)) },
    serviceUserFunding: { count: jest.fn(() => Promise.resolve(0)) },
    fundingType: { findFirst: jest.fn(() => Promise.resolve({ id: 'ft' })) },
    userLocation: { findMany: jest.fn(() => Promise.resolve([])) },
  };
  prisma.$transaction = jest.fn((fn: any) => fn(prisma));
  return prisma;
}

function ctx(rules: RecordScopeRule[], req: Record<string, unknown>): ExecutionContext {
  const handler = () => undefined;
  Reflect.defineMetadata(RECORD_SCOPE_KEY, rules, handler);
  class C {}
  return {
    getHandler: () => handler,
    getClass: () => C,
    switchToHttp: () => ({ getRequest: () => req }),
  } as unknown as ExecutionContext;
}

describe('RP-58 funder record scope', () => {
  let prisma: any;
  let orgScope: OrgScopeService;
  let guard: RecordScopeGuard;
  let service: FundersService;
  const audit: any = { logAudit: jest.fn(), getChangedFields: jest.fn(() => []) };

  beforeEach(() => {
    prisma = prismaMock();
    orgScope = new OrgScopeService(prisma);
    guard = new RecordScopeGuard(new Reflector(), orgScope);
    service = new FundersService(prisma, audit, orgScope);
  });

  describe('routes declare the rule', () => {
    const reflector = new Reflector();
    const rule = (name: keyof FundersController) =>
      recordScopeRulesFor(reflector, FundersController.prototype[name] as object, FundersController);

    it('GET/PATCH/DELETE /funders/:id use the funder rule (read / write / write)', () => {
      expect(rule('getById')).toEqual([{ kind: 'funder', key: 'id', access: 'read' }]);
      expect(rule('update')).toEqual([{ kind: 'funder', key: 'id', access: 'write' }]);
      expect(rule('remove')).toEqual([{ kind: 'funder', key: 'id', access: 'write' }]);
    });

    it('GET /funders?serviceUserId= declares the service-user rule on the query parameter', () => {
      expect(rule('list')).toEqual([{ kind: 'serviceUser', source: 'query', key: 'serviceUserId', optional: true }]);
    });

    it('POST /funders (an organisation funder) is organisation-wide', () => {
      expect(rule('create')).toEqual([
        expect.objectContaining({ kind: 'organisation', permission: 'billing.scope.organisation' }),
      ]);
    });
  });

  describe('guard', () => {
    const read: RecordScopeRule[] = [{ kind: 'funder', key: 'id', access: 'read' }];
    const write: RecordScopeRule[] = [{ kind: 'funder', key: 'id', access: 'write' }];

    it("404 for another branch's person's payer account, on read and on write", async () => {
      for (const rules of [read, write]) {
        await expect(guard.canActivate(ctx(rules, { user: greenwich, params: { id: PAYER_X } }))).rejects.toBeInstanceOf(
          NotFoundException,
        );
      }
    });

    it("a branch user reaches their own branch's person's payer account (read and write)", async () => {
      await expect(guard.canActivate(ctx(read, { user: greenwich, params: { id: PAYER_G } }))).resolves.toBe(true);
      await expect(guard.canActivate(ctx(write, { user: greenwich, params: { id: PAYER_G } }))).resolves.toBe(true);
    });

    it('billing.scope.organisation does not open another branch’s person’s payer account (it is personal data)', async () => {
      await expect(
        guard.canActivate(ctx(read, { user: greenwichWithOrgBilling, params: { id: PAYER_X } })),
      ).rejects.toBeInstanceOf(NotFoundException);
    });

    it('an organisation funder is readable by a branch user, but changed only organisation-wide (403)', async () => {
      await expect(guard.canActivate(ctx(read, { user: greenwich, params: { id: COUNCIL } }))).resolves.toBe(true);
      await expect(guard.canActivate(ctx(write, { user: greenwich, params: { id: COUNCIL } }))).rejects.toBeInstanceOf(
        ForbiddenException,
      );
      await expect(
        guard.canActivate(ctx(write, { user: greenwichWithOrgBilling, params: { id: COUNCIL } })),
      ).resolves.toBe(true);
    });

    it('company-wide users pass without a lookup; an unknown funder is 404 for a branch user', async () => {
      await expect(guard.canActivate(ctx(write, { user: companyUser, params: { id: PAYER_X } }))).resolves.toBe(true);
      expect(prisma.funder.findFirst).not.toHaveBeenCalled();
      await expect(guard.canActivate(ctx(read, { user: greenwich, params: { id: 'nope' } }))).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });
  });

  describe('service re-checks with the actor (defence in depth)', () => {
    it("getById: 404 for another branch's payer account; returns their own", async () => {
      await expect(service.getById(PAYER_X, greenwich)).rejects.toBeInstanceOf(NotFoundException);
      await expect(service.getById(PAYER_G, greenwich)).resolves.toMatchObject({ data: { id: PAYER_G } });
    });

    it("update: 404 and nothing written for another branch's payer account", async () => {
      await expect(service.update(greenwich, PAYER_X, { email: 'x@example.test' })).rejects.toBeInstanceOf(
        NotFoundException,
      );
      expect(prisma.funder.update).not.toHaveBeenCalled();
      await service.update(greenwich, PAYER_G, { email: 'grace@example.test' });
      expect(prisma.funder.update).toHaveBeenCalledWith(expect.objectContaining({ where: { id: PAYER_G } }));
    });

    it('update of an organisation funder by a branch user is refused (403) and writes nothing', async () => {
      await expect(service.update(greenwich, COUNCIL, { email: 'billing@council.test' })).rejects.toBeInstanceOf(
        ForbiddenException,
      );
      expect(prisma.funder.update).not.toHaveBeenCalled();
      await service.update(companyUser, COUNCIL, { email: 'billing@council.test' });
      expect(prisma.funder.update).toHaveBeenCalled();
    });

    it("remove: 404 for another branch's payer account, nothing deleted", async () => {
      await expect(service.remove(greenwich, PAYER_X)).rejects.toBeInstanceOf(NotFoundException);
      expect(prisma.funder.update).not.toHaveBeenCalled();
    });

    it('create (organisation funder): refused for a branch user without organisation billing scope', async () => {
      await expect(service.create(greenwich, { name: 'New council' } as never)).rejects.toBeInstanceOf(ForbiddenException);
      expect(prisma.funder.create).not.toHaveBeenCalled();
      await service.create(greenwichWithOrgBilling, { name: 'New council' } as never);
      expect(prisma.funder.create).toHaveBeenCalled();
    });
  });
});
