import { ForbiddenException, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { ExecutionContext } from '@nestjs/common';
import { OrgScopeService } from '../org-scope/org-scope.service';
import { RecordScopeGuard } from './record-scope.guard';
import { RECORD_SCOPE_KEY, type RecordScopeRule } from './record-scope.decorator';

const companyUser: any = { id: 'admin', roles: ['Admin'], roleKeys: ['ADMIN'], permissions: [], accountKind: 'user', assignedLocationIds: null };
const branchUser: any = { id: 'u-a', roles: ['Manager'], roleKeys: ['MANAGER'], permissions: [], accountKind: 'user', assignedLocationIds: ['loc-a'] };
const noBranchUser: any = { id: 'u-0', roles: ['Manager'], roleKeys: ['MANAGER'], permissions: [], accountKind: 'user', assignedLocationIds: [] };

function prismaMock() {
  return {
    serviceUser: { findFirst: jest.fn() },
    enquiry: { findFirst: jest.fn() },
    referralEmail: { findFirst: jest.fn() },
    serviceUserArea: { findFirst: jest.fn() },
    employee: { findFirst: jest.fn() },
    employeeDocument: { findFirst: jest.fn() },
    userLocation: { findMany: jest.fn(() => Promise.resolve([])) },
  } as any;
}

function ctx(rules: RecordScopeRule[] | undefined, req: Record<string, unknown>): ExecutionContext {
  const handler = () => undefined;
  if (rules) Reflect.defineMetadata(RECORD_SCOPE_KEY, rules, handler);
  class C {}
  return {
    getHandler: () => handler,
    getClass: () => C,
    switchToHttp: () => ({ getRequest: () => req }),
  } as unknown as ExecutionContext;
}

describe('RecordScopeGuard', () => {
  let prisma: ReturnType<typeof prismaMock>;
  let guard: RecordScopeGuard;

  beforeEach(() => {
    prisma = prismaMock();
    guard = new RecordScopeGuard(new Reflector(), new OrgScopeService(prisma));
  });

  it('passes routes with no rule', async () => {
    await expect(guard.canActivate(ctx(undefined, { user: branchUser }))).resolves.toBe(true);
  });

  it('refuses a scoped route with no authenticated user', async () => {
    await expect(
      guard.canActivate(ctx([{ kind: 'serviceUser', key: 'id' }], { params: { id: 'su-1' } })),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('refuses carer app and portal sessions on staff record routes', async () => {
    for (const accountKind of ['employee', 'service_user']) {
      await expect(
        guard.canActivate(ctx([{ kind: 'serviceUser', key: 'id' }], { user: { ...branchUser, accountKind }, params: { id: 'su-1' } })),
      ).rejects.toBeInstanceOf(ForbiddenException);
    }
  });

  describe('serviceUser rule', () => {
    const rules: RecordScopeRule[] = [{ kind: 'serviceUser', key: 'id' }];

    it('lets company-wide users through without a lookup', async () => {
      await expect(guard.canActivate(ctx(rules, { user: companyUser, params: { id: 'su-b' } }))).resolves.toBe(true);
      expect(prisma.serviceUser.findFirst).not.toHaveBeenCalled();
    });

    it('allows a branch user for a person of their branch (home branch)', async () => {
      prisma.serviceUser.findFirst.mockResolvedValue({ locationId: 'loc-a', assignments: [] });
      await expect(guard.canActivate(ctx(rules, { user: branchUser, params: { id: 'su-a' } }))).resolves.toBe(true);
    });

    it('allows a branch user for a person assigned to their branch', async () => {
      prisma.serviceUser.findFirst.mockResolvedValue({ locationId: 'loc-b', assignments: [{ locationId: 'loc-a' }] });
      await expect(guard.canActivate(ctx(rules, { user: branchUser, params: { id: 'su-ab' } }))).resolves.toBe(true);
    });

    it('returns 404 for another branch’s person (existence not revealed)', async () => {
      prisma.serviceUser.findFirst.mockResolvedValue({ locationId: 'loc-b', assignments: [] });
      await expect(guard.canActivate(ctx(rules, { user: branchUser, params: { id: 'su-b' } }))).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });

    it('returns 404 for a branch role with no branches (fail closed)', async () => {
      prisma.serviceUser.findFirst.mockResolvedValue({ locationId: 'loc-a', assignments: [] });
      await expect(guard.canActivate(ctx(rules, { user: noBranchUser, params: { id: 'su-a' } }))).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });

    it('returns 404 when the id is missing', async () => {
      await expect(guard.canActivate(ctx(rules, { user: branchUser, params: {} }))).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe('target branch rules', () => {
    it('location in body: 404 outside scope, skipped when optional and absent', async () => {
      const rules: RecordScopeRule[] = [{ kind: 'location', source: 'body', key: 'locationId', optional: true }];
      await expect(guard.canActivate(ctx(rules, { user: branchUser, body: { locationId: 'loc-b' } }))).rejects.toBeInstanceOf(
        NotFoundException,
      );
      await expect(guard.canActivate(ctx(rules, { user: branchUser, body: { locationId: 'loc-a' } }))).resolves.toBe(true);
      await expect(guard.canActivate(ctx(rules, { user: branchUser, body: {} }))).resolves.toBe(true);
    });

    it('serviceUserArea in body is scoped through its schedule area branch', async () => {
      const rules: RecordScopeRule[] = [{ kind: 'serviceUserArea', source: 'body', key: 'serviceUserAreaId', optional: true }];
      prisma.serviceUserArea.findFirst.mockResolvedValue({ scheduleArea: { locationId: 'loc-b' } });
      await expect(
        guard.canActivate(ctx(rules, { user: branchUser, body: { serviceUserAreaId: 'area-b' } })),
      ).rejects.toBeInstanceOf(NotFoundException);
      prisma.serviceUserArea.findFirst.mockResolvedValue({ scheduleArea: { locationId: 'loc-a' } });
      await expect(guard.canActivate(ctx(rules, { user: branchUser, body: { serviceUserAreaId: 'area-a' } }))).resolves.toBe(
        true,
      );
    });

    it('all rules of one declaration are enforced', async () => {
      const rules: RecordScopeRule[] = [
        { kind: 'serviceUser', key: 'id' },
        { kind: 'location', source: 'body', key: 'locationId', optional: true },
      ];
      prisma.serviceUser.findFirst.mockResolvedValue({ locationId: 'loc-a', assignments: [] });
      await expect(
        guard.canActivate(ctx(rules, { user: branchUser, params: { id: 'su-a' }, body: { locationId: 'loc-b' } })),
      ).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe('enquiry and referral email rules', () => {
    it('enquiry: 404 when not in the user’s branches nor recorded by them', async () => {
      prisma.enquiry.findFirst.mockResolvedValue(null);
      await expect(
        guard.canActivate(ctx([{ kind: 'enquiry', key: 'id' }], { user: branchUser, params: { id: 'e-b' } })),
      ).rejects.toBeInstanceOf(NotFoundException);
      const where = prisma.enquiry.findFirst.mock.calls[0][0].where;
      expect(where.AND[0]).toEqual({ OR: [{ locationId: { in: ['loc-a'] } }, { recordedById: 'u-a' }] });
    });

    it('referral email: scoped by branch or, until placed, the mailbox default branch', async () => {
      prisma.referralEmail.findFirst.mockResolvedValue({ id: 'r-a' });
      await expect(
        guard.canActivate(ctx([{ kind: 'referralEmail', key: 'id' }], { user: branchUser, params: { id: 'r-a' } })),
      ).resolves.toBe(true);
      const where = prisma.referralEmail.findFirst.mock.calls[0][0].where;
      expect(where.AND[0]).toEqual({
        OR: [{ locationId: { in: ['loc-a'] } }, { locationId: null, mailbox: { defaultLocationId: { in: ['loc-a'] } } }],
      });
    });
  });

  describe('staff rules (RP-42: staff files)', () => {
    const employment = (locationId: string) => ({
      createdById: null,
      employment: { locationId, baseLocationId: null, accessAllZones: false, floorLocations: [] },
    });

    it('employee: 404 for staff of another branch, allowed for their own branch', async () => {
      prisma.employee.findFirst.mockResolvedValue(employment('loc-b'));
      await expect(
        guard.canActivate(ctx([{ kind: 'employee', key: 'id' }], { user: branchUser, params: { id: 'emp-b' } })),
      ).rejects.toBeInstanceOf(NotFoundException);
      prisma.employee.findFirst.mockResolvedValue(employment('loc-a'));
      await expect(
        guard.canActivate(ctx([{ kind: 'employee', key: 'id' }], { user: branchUser, params: { id: 'emp-a' } })),
      ).resolves.toBe(true);
    });

    it('employeeDocument (HR document by id): scoped through its employee', async () => {
      prisma.employeeDocument.findFirst.mockResolvedValue({ employeeId: 'emp-b' });
      prisma.employee.findFirst.mockResolvedValue(employment('loc-b'));
      await expect(
        guard.canActivate(ctx([{ kind: 'employeeDocument', key: 'id' }], { user: branchUser, params: { id: 'doc-1' } })),
      ).rejects.toBeInstanceOf(NotFoundException);
      prisma.employeeDocument.findFirst.mockResolvedValue(null);
      await expect(
        guard.canActivate(ctx([{ kind: 'employeeDocument', key: 'id' }], { user: branchUser, params: { id: 'missing' } })),
      ).rejects.toBeInstanceOf(NotFoundException);
    });

    it('company-wide users pass without lookups', async () => {
      await expect(
        guard.canActivate(ctx([{ kind: 'employeeDocument', key: 'id' }], { user: companyUser, params: { id: 'doc-1' } })),
      ).resolves.toBe(true);
      expect(prisma.employeeDocument.findFirst).not.toHaveBeenCalled();
    });
  });

  describe('organisation and branchList rules', () => {
    it('organisation: 403 for branch users without the permission; allowed with it or company-wide', async () => {
      const rules: RecordScopeRule[] = [{ kind: 'organisation', permission: 'crm.mailboxes.manage' }];
      await expect(guard.canActivate(ctx(rules, { user: branchUser }))).rejects.toBeInstanceOf(ForbiddenException);
      await expect(
        guard.canActivate(ctx(rules, { user: { ...branchUser, permissions: ['crm.mailboxes.manage'] } })),
      ).resolves.toBe(true);
      await expect(guard.canActivate(ctx(rules, { user: companyUser }))).resolves.toBe(true);
    });

    it('branchList: a branch user must name one of their branches', async () => {
      const rules: RecordScopeRule[] = [{ kind: 'branchList' }];
      await expect(guard.canActivate(ctx(rules, { user: branchUser, query: {} }))).rejects.toBeInstanceOf(ForbiddenException);
      await expect(guard.canActivate(ctx(rules, { user: branchUser, query: { locationId: 'loc-b' } }))).rejects.toBeInstanceOf(
        NotFoundException,
      );
      await expect(guard.canActivate(ctx(rules, { user: branchUser, query: { locationId: 'loc-a' } }))).resolves.toBe(true);
      await expect(guard.canActivate(ctx(rules, { user: companyUser, query: {} }))).resolves.toBe(true);
    });
  });
});
