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

const branchA: any = { id: 'u-a', roles: ['Manager'], permissions: [], accountKind: 'user', assignedLocationIds: ['loc-a'] };
const branchAC: any = { ...branchA, id: 'u-ac', assignedLocationIds: ['loc-a', 'loc-c'] };
const admin: any = { id: 'admin', roles: ['Admin'], permissions: [], accountKind: 'user', assignedLocationIds: null };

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
    service = new ServiceUsersService(prisma, { logAudit: jest.fn() } as never, new OrgScopeService(prisma));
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
    funding = new ServiceUserFundingService(prisma, {} as never, {} as never, new OrgScopeService(prisma));
  });

  it.each([
    ['list', () => funding.findAllForServiceUser(branchA, 'su-b', {} as never)],
    ['detail', () => funding.findOneForServiceUser(branchA, 'su-b', 'f-1')],
    ['create', () => funding.createForServiceUser(branchA, 'su-b', {} as never)],
    ['update', () => funding.updateForServiceUser(branchA, 'su-b', 'f-1', {} as never)],
    ['delete', () => funding.softDeleteForServiceUser(branchA, 'su-b', 'f-1')],
    ['status', () => funding.updateStatus(branchA, 'su-b', 'f-1', {} as never)],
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
