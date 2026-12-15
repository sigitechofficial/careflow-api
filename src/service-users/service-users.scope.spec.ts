/**
 * RP-39: service user writes and funding are branch-scoped in the services (behind the route's
 * RecordScopeGuard). A branch-limited user cannot change, delete, re-status or fund another branch's
 * person (404), cannot move a person into or out of a branch they do not hold, and cannot create a
 * person outside their branches. Company-wide users are unaffected.
 */
import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { OrgScopeService } from '../common/org-scope/org-scope.service';
import { ServiceUsersService } from './service-users.service';
import { ServiceUserFundingService } from '../service-user-funding/service-user-funding.service';
import { ServiceUserPortalAccountsService } from '../service-user-portal/service-user-portal-accounts.service';

const branchA: any = { id: 'u-a', roles: ['Manager'], roleKeys: ['MANAGER'], permissions: [], accountKind: 'user', assignedLocationIds: ['loc-a'] };
const branchAC: any = { ...branchA, id: 'u-ac', assignedLocationIds: ['loc-a', 'loc-c'] };
const admin: any = { id: 'admin', roles: ['Admin'], roleKeys: ['ADMIN'], permissions: [], accountKind: 'user', assignedLocationIds: null };

function prismaMock() {
  return {
    serviceUser: {
      findFirst: jest.fn(({ where }: { where: { id: string } }) =>
        Promise.resolve(
          where.id === 'su-a'
            ? { id: 'su-a', locationId: 'loc-a', assignments: [] }
            : where.id === 'su-b'
              ? { id: 'su-b', locationId: 'loc-b', assignments: [] }
              : null,
        ),
      ),
      update: jest.fn(),
    },
    location: { findFirst: jest.fn(() => Promise.resolve({ id: 'loc' })) },
    serviceUserArea: {
      findFirst: jest.fn(({ where }: { where: { id: string } }) =>
        Promise.resolve({
          id: where.id,
          scheduleArea: { locationId: where.id === 'area-b' ? 'loc-b' : 'loc-a', deletedAt: null, isActive: true },
        }),
      ),
    },
    serviceUserFunding: { findMany: jest.fn(() => Promise.resolve([])), count: jest.fn(() => Promise.resolve(0)) },
    $transaction: jest.fn(() => Promise.resolve('written')),
  } as any;
}

describe('Service user writes branch scope (RP-39)', () => {
  let prisma: ReturnType<typeof prismaMock>;
  let service: ServiceUsersService;

  beforeEach(() => {
    prisma = prismaMock();
    service = new ServiceUsersService(prisma, { logAudit: jest.fn() } as never, new OrgScopeService(prisma), { lockServiceUser: jest.fn(async () => ({ id: "x", statusCode: "ACTIVE" })), guardStatusChange: jest.fn(async () => null) } as never);
  });

  describe('another branch’s person: 404 and nothing written', () => {
    it.each([
      ['update', () => service.update(branchA, 'su-b', { firstName: 'X' } as never)],
      ['move into my branch', () => service.update(branchA, 'su-b', { locationId: 'loc-a' } as never)],
      ['delete', () => service.softDelete(branchA, 'su-b')],
      ['status', () => service.updateStatus(branchA, 'su-b', { statusId: 's' } as never)],
      ['NHS number / social services ref', () => service.patchFundingRefs(branchA, 'su-b', { nhsNumber: '1' } as never)],
    ])('%s', async (_n, call) => {
      await expect(call()).rejects.toBeInstanceOf(NotFoundException);
      expect(prisma.$transaction).not.toHaveBeenCalled();
      expect(prisma.serviceUser.update).not.toHaveBeenCalled();
    });
  });

  describe('moving my person', () => {
    it('to a branch I do not hold: 404', async () => {
      await expect(service.update(branchA, 'su-a', { locationId: 'loc-b' } as never)).rejects.toBeInstanceOf(NotFoundException);
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('to an area of a branch I do not hold: 404', async () => {
      await expect(service.update(branchA, 'su-a', { serviceUserAreaId: 'area-b' } as never)).rejects.toBeInstanceOf(
        NotFoundException,
      );
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('to no branch at all: 403 (only company-wide staff could see them)', async () => {
      await expect(service.update(branchA, 'su-a', { locationId: null } as never)).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('within my branches: allowed', async () => {
      await expect(service.update(branchA, 'su-a', { locationId: 'loc-a' } as never)).resolves.toBe('written');
      await expect(service.update(branchA, 'su-a', { serviceUserAreaId: 'area-a' } as never)).resolves.toBe('written');
    });
  });

  describe('create', () => {
    it('in a branch I do not hold: 404', async () => {
      await expect(service.create(branchA, { locationId: 'loc-b' } as never)).rejects.toBeInstanceOf(NotFoundException);
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('with no branch, a one-branch user places the person in their branch', async () => {
      const spy = jest.spyOn(service, 'validateAssignments');
      await expect(service.create(branchA, {} as never)).resolves.toBe('written');
      expect(spy).toHaveBeenCalledWith(expect.objectContaining({ locationId: 'loc-a' }));
    });

    it('with no branch, a several-branch user must choose (403)', async () => {
      await expect(service.create(branchAC, {} as never)).rejects.toBeInstanceOf(ForbiddenException);
    });
  });

  it('company-wide users are unaffected (any branch, no branch, any person)', async () => {
    await expect(service.update(admin, 'su-b', { locationId: 'loc-a' } as never)).resolves.toBe('written');
    await expect(service.update(admin, 'su-b', { locationId: null } as never)).resolves.toBe('written');
    await expect(service.create(admin, {} as never)).resolves.toBe('written');
    await expect(service.softDelete(admin, 'su-b')).resolves.toBe('written');
  });
});

describe('Service user funding branch scope (RP-39)', () => {
  let prisma: ReturnType<typeof prismaMock>;
  let funding: ServiceUserFundingService;

  beforeEach(() => {
    prisma = prismaMock();
    funding = new ServiceUserFundingService(prisma, {} as never, {} as never, new OrgScopeService(prisma), {} as never);
  });

  it.each([
    ['list', () => funding.findAllForServiceUser(branchA, 'su-b', {} as never)],
    ['detail', () => funding.findOneForServiceUser(branchA, 'su-b', 'f-1')],
    ['create', () => funding.createForServiceUser(branchA, 'su-b', {} as never)],
    ['update', () => funding.updateForServiceUser(branchA, 'su-b', 'f-1', {} as never)],
    ['delete', () => funding.softDeleteForServiceUser(branchA, 'su-b', 'f-1')],
    ['reject', () => funding.rejectFunding(branchA, 'su-b', 'f-1', { reason: 'Funder declined' })],
    ['suspend', () => funding.suspendFunding(branchA, 'su-b', 'f-1', { reason: 'Hospital stay' })],
    ['resume', () => funding.resumeFunding(branchA, 'su-b', 'f-1', {})],
    ['set primary', () => funding.setPrimary(branchA, 'su-b', 'f-1')],
    ['approve', () => funding.approveFunding(branchA, 'su-b', 'f-1', {} as never)],
    ['end', () => funding.endFunding(branchA, 'su-b', 'f-1', {} as never)],
  ])('%s: 404 for another branch’s person, nothing read or written', async (_n, call) => {
    await expect(call()).rejects.toBeInstanceOf(NotFoundException);
    expect(prisma.serviceUserFunding.findMany).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('own branch person: list is served', async () => {
    await expect(funding.findAllForServiceUser(branchA, 'su-a', {} as never)).resolves.toBeDefined();
    expect(prisma.serviceUserFunding.findMany).toHaveBeenCalled();
  });
});

describe('Key worker and named nurse must cover the person’s branch (RP-39)', () => {
  function setup(eligible: boolean) {
    const prisma = prismaMock();
    prisma.employee = { findFirst: jest.fn(() => Promise.resolve(eligible ? { id: 'emp-1' } : null)) };
    const service = new ServiceUsersService(prisma, { logAudit: jest.fn() } as never, new OrgScopeService(prisma), { lockServiceUser: jest.fn(async () => ({ id: "x", statusCode: "ACTIVE" })), guardStatusChange: jest.fn(async () => null) } as never);
    jest.spyOn(service, 'validateAssignments').mockResolvedValue(undefined as never);
    return { prisma, service };
  }

  it('create: refused when the key worker does not work in the branch, by the carer-suggestion rule', async () => {
    const { prisma, service } = setup(false);
    await expect(service.create(admin, { locationId: 'loc-a', keyWorkerId: 'emp-1' } as never)).rejects.toThrow(
      "Key worker does not work in this person's branch",
    );
    expect(prisma.employee.findFirst.mock.calls[0][0].where).toEqual({
      id: 'emp-1',
      deletedAt: null,
      employment: {
        is: {
          deletedAt: null,
          OR: [
            { accessAllZones: true },
            { locationId: { in: ['loc-a'] } },
            { floorLocations: { some: { locationId: { in: ['loc-a'] } } } },
          ],
        },
      },
    });
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('update: the named nurse is checked against the person’s branches; allowed when they cover it', async () => {
    const refused = setup(false);
    await expect(refused.service.update(admin, 'su-a', { namedNurseId: 'emp-1' } as never)).rejects.toThrow(
      "Named nurse does not work in this person's branch",
    );
    const ok = setup(true);
    await expect(ok.service.update(admin, 'su-a', { namedNurseId: 'emp-1' } as never)).resolves.toBe('written');
  });

  it('update of unrelated fields does not re-check staff', async () => {
    const { prisma, service } = setup(false);
    await expect(service.update(admin, 'su-a', { preferredName: 'Jo' } as never)).resolves.toBe('written');
    expect(prisma.employee.findFirst).not.toHaveBeenCalled();
  });
});

describe('Portal accounts list is branch-filtered (RP-39)', () => {
  it('a branch user lists only people in their branches; company-wide users everyone', async () => {

    const prisma: any = {
      serviceUser: { count: jest.fn(() => 0), findMany: jest.fn(() => []) },
      serviceUserPortalAccount: { count: jest.fn(() => 0) },
      // SET-2: the list also reports General settings › Family Portal Enabled.
      organisationGeneralSettings: {
        findFirst: jest.fn(() => Promise.resolve(null)),
      },
      $transaction: jest.fn((ops: unknown[]) => Promise.all(ops)),
    };
    const svc = new ServiceUserPortalAccountsService(prisma, new OrgScopeService(prisma));
    await svc.listAdmin({} as never, branchA);
    expect(prisma.serviceUser.findMany.mock.calls[0][0].where.AND).toEqual([
      { OR: [{ locationId: { in: ['loc-a'] } }, { assignments: { some: { deletedAt: null, locationId: { in: ['loc-a'] } } } }] },
    ]);
    expect(prisma.serviceUserPortalAccount.count.mock.calls[0][0].where.serviceUser.AND).toBeDefined();
    prisma.serviceUser.findMany.mockClear();
    await svc.listAdmin({} as never, admin);
    expect(prisma.serviceUser.findMany.mock.calls[0][0].where.AND).toBeUndefined();
  });
});
