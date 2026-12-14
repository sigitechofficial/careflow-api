import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { ExecutionContext } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { OrgScopeService } from '../common/org-scope/org-scope.service';
import { RecordScopeGuard } from '../common/scope/record-scope.guard';
import { RECORD_SCOPE_KEY, type RecordScopeRule } from '../common/scope/record-scope.decorator';
import { InvoiceRunsService } from './invoice-runs.service';
import { ChargeCardsService, PayCardsService } from './billing-cards.service';
import { FundingContractsService } from './funding-contracts.service';

/**
 * RP-40: billing is branch-scoped through the shared record-scope mechanism.
 * - Invoice runs and payments are organisation-wide (403 for a branch user without billing.scope.organisation).
 * - A branch user lists runs only for one of their branches and sees that branch's share of each run.
 * - Per-person invoices and charge-card resolution follow the person (404 outside scope).
 * - Charge / pay cards belong to what they are attached to; organisation configuration is read by every
 *   branch and changed organisation-wide.
 */
const companyUser: any = { id: 'admin', roles: ['Admin'], roleKeys: ['ADMIN'], permissions: [], accountKind: 'user', assignedLocationIds: null };
const greenwich: any = { id: 'om-g', roles: ['Manager'], roleKeys: ['MANAGER'], permissions: [], accountKind: 'user', assignedLocationIds: ['loc-g'] };
const greenwichFinance: any = { ...greenwich, permissions: ['billing.scope.organisation'] };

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

const PEOPLE: Record<string, { locationId: string; assignments: Array<{ locationId: string }> }> = {
  'su-g1': { locationId: 'loc-g', assignments: [] },
  'su-g2': { locationId: 'loc-x', assignments: [{ locationId: 'loc-g' }] }, // assigned to Greenwich
  'su-x': { locationId: 'loc-x', assignments: [] },
};

function prismaMock(extra: Record<string, any> = {}) {
  const prisma: any = {
    serviceUser: {
      findFirst: jest.fn(({ where }: any) => Promise.resolve(PEOPLE[where.id] ?? null)),
      findMany: jest.fn(({ where }: any) => {
        const ids: string[] = where.OR[0].locationId.in;
        return Promise.resolve(
          Object.entries(PEOPLE)
            .filter(([, p]) => ids.includes(p.locationId) || p.assignments.some((a) => ids.includes(a.locationId)))
            .map(([id]) => ({ id })),
        );
      }),
      count: jest.fn(() => Promise.resolve(0)),
    },
    userLocation: { findMany: jest.fn(() => Promise.resolve([])) },
    ...extra,
  };
  prisma.$transaction = jest.fn((fn: any) => (typeof fn === 'function' ? fn(prisma) : Promise.all(fn)));
  return prisma;
}

describe('RP-40 billing branch scope', () => {
  describe('guard rules', () => {
    let guard: RecordScopeGuard;
    let prisma: any;
    beforeEach(() => {
      prisma = prismaMock({
        chargeCard: { findFirst: jest.fn() },
        payCard: { findFirst: jest.fn() },
        funder: { findFirst: jest.fn() },
        serviceUserFunding: { findFirst: jest.fn() },
        employeeFunderPayAssignment: { findFirst: jest.fn() },
        employee: { findFirst: jest.fn() },
      });
      guard = new RecordScopeGuard(new Reflector(), new OrgScopeService(prisma));
    });

    const orgRun: RecordScopeRule[] = [{ kind: 'organisation', permission: 'billing.scope.organisation' }];

    it('invoice run detail / export / approve / lock / send: 403 for a branch user without organisation billing scope', async () => {
      await expect(guard.canActivate(ctx(orgRun, { user: greenwich }))).rejects.toBeInstanceOf(ForbiddenException);
      await expect(guard.canActivate(ctx(orgRun, { user: greenwichFinance }))).resolves.toBe(true);
      await expect(guard.canActivate(ctx(orgRun, { user: companyUser }))).resolves.toBe(true);
    });

    it('organisation rule with several permissions accepts any of them (bank holidays: billing or payroll)', async () => {
      const rules: RecordScopeRule[] = [
        { kind: 'organisation', permission: ['billing.scope.organisation', 'payroll.scope.organisation'] },
      ];
      await expect(guard.canActivate(ctx(rules, { user: greenwich }))).rejects.toBeInstanceOf(ForbiddenException);
      await expect(
        guard.canActivate(ctx(rules, { user: { ...greenwich, permissions: ['payroll.scope.organisation'] } })),
      ).resolves.toBe(true);
    });

    it('run list: a branch user must name one of their branches; organisation billing scope lists every branch', async () => {
      const rules: RecordScopeRule[] = [{ kind: 'branchList', organisationPermission: 'billing.scope.organisation' }];
      await expect(guard.canActivate(ctx(rules, { user: greenwich, query: {} }))).rejects.toBeInstanceOf(ForbiddenException);
      await expect(guard.canActivate(ctx(rules, { user: greenwich, query: { locationId: 'loc-x' } }))).rejects.toBeInstanceOf(
        NotFoundException,
      );
      await expect(guard.canActivate(ctx(rules, { user: greenwich, query: { locationId: 'loc-g' } }))).resolves.toBe(true);
      await expect(guard.canActivate(ctx(rules, { user: greenwichFinance, query: {} }))).resolves.toBe(true);
    });

    it("per-person invoices: 404 for another branch's person", async () => {
      const rules: RecordScopeRule[] = [{ kind: 'serviceUser', key: 'serviceUserId' }];
      await expect(guard.canActivate(ctx(rules, { user: greenwich, params: { serviceUserId: 'su-x' } }))).rejects.toBeInstanceOf(
        NotFoundException,
      );
      await expect(guard.canActivate(ctx(rules, { user: greenwich, params: { serviceUserId: 'su-g2' } }))).resolves.toBe(true);
    });

    it('charge card by owner: person → 404 outside; branch → that branch; organisation → read yes, write 403', async () => {
      const cards: Record<string, any> = {
        'cc-person-x': { assignmentLevel: 'SERVICE_USER', assignmentTargetId: 'su-x' },
        'cc-person-g': { assignmentLevel: 'SERVICE_USER', assignmentTargetId: 'su-g1' },
        'cc-line-x': { assignmentLevel: 'FUNDING_CONTRACT', assignmentTargetId: 'line-x' },
        'cc-branch-x': { assignmentLevel: 'BRANCH_REGION', assignmentTargetId: 'loc-x' },
        'cc-branch-g': { assignmentLevel: 'BRANCH_REGION', assignmentTargetId: 'loc-g' },
        'cc-org': { assignmentLevel: 'ORGANISATION_DEFAULT', assignmentTargetId: null },
        'cc-payer-x': { assignmentLevel: 'FUNDER', assignmentTargetId: 'payer-x' },
        'cc-council': { assignmentLevel: 'FUNDER', assignmentTargetId: 'council' },
      };
      prisma.chargeCard.findFirst.mockImplementation(({ where }: any) => Promise.resolve(cards[where.id] ?? null));
      prisma.serviceUserFunding.findFirst.mockResolvedValue({ serviceUserId: 'su-x' });
      prisma.funder.findFirst.mockImplementation(({ where }: any) =>
        Promise.resolve(
          where.id === 'payer-x' ? { privateClientServiceUserId: 'su-x' } : { privateClientServiceUserId: null },
        ),
      );
      const check = (id: string, access: 'read' | 'write', user = greenwich) =>
        guard.canActivate(ctx([{ kind: 'chargeCard', key: 'id', access }], { user, params: { id } }));

      for (const id of ['cc-person-x', 'cc-line-x', 'cc-branch-x', 'cc-payer-x']) {
        await expect(check(id, 'read')).rejects.toBeInstanceOf(NotFoundException);
        await expect(check(id, 'write', greenwichFinance)).rejects.toBeInstanceOf(NotFoundException);
      }
      await expect(check('cc-person-g', 'write')).resolves.toBe(true);
      await expect(check('cc-branch-g', 'write')).resolves.toBe(true);
      await expect(check('cc-org', 'read')).resolves.toBe(true);
      await expect(check('cc-council', 'read')).resolves.toBe(true);
      await expect(check('cc-org', 'write')).rejects.toBeInstanceOf(ForbiddenException);
      await expect(check('cc-council', 'write')).rejects.toBeInstanceOf(ForbiddenException);
      await expect(check('cc-org', 'write', greenwichFinance)).resolves.toBe(true);
      await expect(check('missing', 'read')).rejects.toBeInstanceOf(NotFoundException);
    });

    it('pay card by owner: individual worker → their branches; organisation pay config needs payroll.scope.organisation to change', async () => {
      const cards: Record<string, any> = {
        'pc-ind': { assignmentLevel: 'INDIVIDUAL', assignmentTargetId: 'emp-x' },
        'pc-branch-g': { assignmentLevel: 'BRANCH', assignmentTargetId: 'loc-g' },
        'pc-role': { assignmentLevel: 'ROLE', assignmentTargetId: 'role-1' },
      };
      prisma.payCard.findFirst.mockImplementation(({ where }: any) => Promise.resolve(cards[where.id] ?? null));
      prisma.employee.findFirst.mockResolvedValue({
        createdById: null,
        employment: { locationId: 'loc-x', baseLocationId: null, accessAllZones: false, floorLocations: [] },
      });
      const check = (id: string, access: 'read' | 'write', user = greenwich) =>
        guard.canActivate(ctx([{ kind: 'payCard', key: 'id', access }], { user, params: { id } }));
      await expect(check('pc-ind', 'read')).rejects.toBeInstanceOf(NotFoundException);
      await expect(check('pc-branch-g', 'write')).resolves.toBe(true);
      await expect(check('pc-role', 'read')).resolves.toBe(true);
      await expect(check('pc-role', 'write')).rejects.toBeInstanceOf(ForbiddenException);
      await expect(check('pc-role', 'write', { ...greenwich, permissions: ['payroll.scope.organisation'] })).resolves.toBe(true);
      // billing scope does not open pay configuration
      await expect(check('pc-role', 'write', greenwichFinance)).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('funder pay assignment by id is scoped through the carer; organisation reference data is readable by all', async () => {
      prisma.employeeFunderPayAssignment.findFirst.mockResolvedValue({ employeeId: 'emp-x' });
      prisma.employee.findFirst.mockResolvedValue({
        createdById: null,
        employment: { locationId: 'loc-x', baseLocationId: null, accessAllZones: false, floorLocations: [] },
      });
      await expect(
        guard.canActivate(ctx([{ kind: 'employeeFunderPayAssignment', key: 'id' }], { user: greenwich, params: { id: 'a1' } })),
      ).rejects.toBeInstanceOf(NotFoundException);
      await expect(
        guard.canActivate(ctx([{ kind: 'organisationReference', reason: 'calendar' }], { user: greenwich })),
      ).resolves.toBe(true);
    });
  });

  describe('invoice run list: the branch is required for branch users and the figures are that branch’s share', () => {
    const run = {
      id: 'run-1',
      periodLabel: 'Week 1',
      periodStart: new Date('2026-11-30'),
      periodEnd: new Date('2026-12-06'),
      status: 'READY_FOR_REVIEW',
      serviceUserCount: 3,
      funderCount: 2,
      netTotal: new Prisma.Decimal('300.30'),
      exceptionCount: 1,
      exportStatus: 'NOT_STARTED',
      invoiceNumber: 'INV-1',
      createdAt: new Date(),
      lines: [
        { serviceUserId: 'su-g1', funderId: 'council', amount: new Prisma.Decimal('100.10'), exceptionMessage: null },
        { serviceUserId: 'su-g2', funderId: null, amount: new Prisma.Decimal('50.05'), exceptionMessage: null },
        { serviceUserId: 'su-x', funderId: 'council', amount: new Prisma.Decimal('150.15'), exceptionMessage: null },
        { serviceUserId: 'su-x', funderId: null, amount: new Prisma.Decimal('0'), exceptionMessage: 'No funding in force on 2026-12-01' },
      ],
      paymentAllocations: [],
      documents: [
        { invoiceNumber: 'INV-11', serviceUserId: 'su-g1' },
        { invoiceNumber: 'INV-12', serviceUserId: 'su-g2' },
        { invoiceNumber: 'INV-13', serviceUserId: 'su-x' },
      ],
    };

    function service() {
      const prisma = prismaMock({
        invoiceRun: { findMany: jest.fn(() => Promise.resolve([revive(run)])) },
        user: { findMany: jest.fn(() => Promise.resolve([])) },
      });
      const s = new InvoiceRunsService(prisma, {} as never, {} as never, {} as never, {} as never, new OrgScopeService(prisma), {} as never);
      return { s, prisma };
    }
    const revive = (r: any) => ({
      ...r,
      netTotal: new Prisma.Decimal(String(r.netTotal)),
      lines: r.lines.map((l: any) => ({ ...l, amount: new Prisma.Decimal(String(l.amount)) })),
      documents: r.documents.map((d: any) => ({ ...d })),
    });

    it('a branch user without organisation billing scope must name a branch (403) and only one of their own (404)', async () => {
      const { s } = service();
      await expect(s.list({}, greenwich)).rejects.toBeInstanceOf(ForbiddenException);
      await expect(s.list({ locationId: 'loc-x' } as never, greenwich)).rejects.toBeInstanceOf(NotFoundException);
    });

    it('filtered to Greenwich: people, payers, total, exceptions and invoice numbers of Greenwich lines only', async () => {
      const { s, prisma } = service();
      const res = await s.list({ locationId: 'loc-g' } as never, greenwich);
      const where = prisma.invoiceRun.findMany.mock.calls[0][0].where;
      expect(where.OR[1].lines.some.serviceUserId.in.sort()).toEqual(['su-g1', 'su-g2']);
      expect(res.data[0]).toMatchObject({
        serviceUsers: 2,
        funders: 2,
        netTotal: '£150.15',
        exceptions: 0,
        invoiceNumbers: ['INV-11', 'INV-12'],
        branchLocationId: 'loc-g',
      });
    });

    it('organisation-wide users see the whole run without a branch', async () => {
      for (const actor of [companyUser, greenwichFinance]) {
        const { s } = service();
        const res = await s.list({}, actor);
        expect(res.data[0]).toMatchObject({ serviceUsers: 3, netTotal: '£300.30', exceptions: 1 });
        expect(res.data[0].branchLocationId).toBeUndefined();
      }
    });

    it("per-person invoices are checked in the service too (404 for another branch's person)", async () => {
      const { s } = service();
      await expect(s.getForServiceUser('su-x', greenwich)).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe('funding contracts are limited to the people of the user’s branches', () => {
    function service() {
      const prisma = prismaMock({ serviceUserFunding: { findMany: jest.fn(() => Promise.resolve([])) } });
      return { s: new FundingContractsService(prisma, new OrgScopeService(prisma)), prisma };
    }

    it('no branch given: a branch user sees their branches’ people (home or assigned) only', async () => {
      const { s, prisma } = service();
      await s.list({} as never, greenwich);
      expect(prisma.serviceUserFunding.findMany.mock.calls[0][0].where.serviceUserId.in.sort()).toEqual(['su-g1', 'su-g2']);
    });

    it('another branch named: 404', async () => {
      const { s } = service();
      await expect(s.list({ locationId: 'loc-x' } as never, greenwich)).rejects.toBeInstanceOf(NotFoundException);
      await expect(s.getSummary('loc-x', greenwich)).rejects.toBeInstanceOf(NotFoundException);
    });

    it('company-wide users are not restricted', async () => {
      const { s, prisma } = service();
      await s.list({} as never, companyUser);
      expect(prisma.serviceUserFunding.findMany.mock.calls[0][0].where.serviceUserId).toBeUndefined();
    });
  });

  describe('charge and pay cards: the service checks the owner a card is created for or moved to', () => {
    it('charge card: a branch user cannot create an organisation card (403) or a card for another branch’s person (404)', async () => {
      const prisma = prismaMock({ chargeCard: { findFirst: jest.fn(), create: jest.fn() } });
      const s = new ChargeCardsService(prisma, new OrgScopeService(prisma));
      await expect(
        s.create('om-g', { name: 'Org', code: 'ORG', effectiveFrom: '2026-12-01', rules: [] } as never, undefined, greenwich),
      ).rejects.toBeInstanceOf(ForbiddenException);
      await expect(
        s.create(
          'om-g',
          { name: 'X', code: 'X', assignmentLevel: 'SERVICE_USER', assignmentTargetId: 'su-x', effectiveFrom: '2026-12-01', rules: [] } as never,
          undefined,
          greenwich,
        ),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('charge card: moving a Greenwich person’s card onto another branch’s person is refused', async () => {
      const prisma = prismaMock({
        chargeCard: {
          findFirst: jest.fn(() =>
            Promise.resolve({ id: 'cc', assignmentLevel: 'SERVICE_USER', assignmentTargetId: 'su-g1' }),
          ),
        },
      });
      const s = new ChargeCardsService(prisma, new OrgScopeService(prisma));
      await expect(s.update('om-g', 'cc', { assignmentTargetId: 'su-x' } as never, undefined, greenwich)).rejects.toBeInstanceOf(
        NotFoundException,
      );
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('charge card list: a branch user sees organisation cards, their branch’s and their people’s only', async () => {
      const prisma = prismaMock({
        chargeCard: { findMany: jest.fn(() => Promise.resolve([])) },
        serviceUserFunding: { findMany: jest.fn(() => Promise.resolve([{ id: 'line-g1' }])) },
        funder: { findMany: jest.fn(() => Promise.resolve([{ id: 'council' }, { id: 'payer-g1' }])) },
      });
      const s = new ChargeCardsService(prisma, new OrgScopeService(prisma));
      await s.list({} as never, greenwich);
      const or = prisma.chargeCard.findMany.mock.calls[0][0].where.AND[0].OR;
      expect(or).toEqual(
        expect.arrayContaining([
          { assignmentLevel: 'BRANCH_REGION', assignmentTargetId: { in: ['loc-g'] } },
          { assignmentLevel: 'SERVICE_USER', assignmentTargetId: { in: ['su-g1', 'su-g2'] } },
          { assignmentLevel: 'FUNDING_CONTRACT', assignmentTargetId: { in: ['line-g1'] } },
          { assignmentLevel: 'FUNDER', assignmentTargetId: { in: ['council', 'payer-g1'] } },
        ]),
      );
      prisma.chargeCard.findMany.mockClear();
      await s.list({} as never, companyUser);
      expect(prisma.chargeCard.findMany.mock.calls[0][0].where.AND).toBeUndefined();
    });

    it('pay card: a branch user cannot create an organisation-default pay card without payroll.scope.organisation', async () => {
      const prisma = prismaMock({ payCard: { findFirst: jest.fn() } });
      const s = new PayCardsService(prisma, {} as never, {} as never, new OrgScopeService(prisma));
      await expect(
        s.create('om-g', { name: 'Org', code: 'ORG', effectiveFrom: '2026-12-01', rules: [] } as never, undefined, greenwich),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(prisma.payCard.findFirst).not.toHaveBeenCalled();
    });
  });
});
