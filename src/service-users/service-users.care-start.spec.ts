/**
 * RP-12 on the service user routes: every status change goes through the care-start rules
 * (create, PATCH, PATCH /status), re-admission is its own flow, and a new person that looks like an
 * existing one (same name + date of birth or postcode) needs explicit confirmation.
 */
import { BadRequestException, ConflictException } from '@nestjs/common';
import { OrgScopeService } from '../common/org-scope/org-scope.service';
import { ServiceUsersService } from './service-users.service';

const admin: any = { id: 'admin', roles: ['Admin'], roleKeys: ['ADMIN'], permissions: [], accountKind: 'user', assignedLocationIds: null };
const branchA: any = { id: 'u-a', roles: ['Manager'], roleKeys: ['MANAGER'], permissions: [], accountKind: 'user', assignedLocationIds: ['loc-a'] };

function setup() {
  const prisma: any = {
    serviceUser: {
      findFirst: jest.fn(async () => ({ id: 'su1', statusId: 'st-pre', locationId: 'loc-a', assignments: [], dateOfDeath: null, references: [] })),
      findMany: jest.fn(async () => []),
      findUnique: jest.fn(async () => null),
      create: jest.fn(async ({ data }: any) => ({ id: 'su-new', ...data })),
      update: jest.fn(async () => ({ id: 'su1' })),
    },
    serviceUserStatus: { findFirst: jest.fn(async () => ({ id: 'st-pre' })) },
    serviceUserAssignment: { create: jest.fn(), findFirst: jest.fn(), updateMany: jest.fn() },
    location: { findFirst: jest.fn(async () => ({ id: 'loc-a' })) },
    $transaction: jest.fn(),
  };
  prisma.$transaction.mockImplementation((cb: (t: unknown) => unknown) => cb(prisma));
  const audit = { logAudit: jest.fn() };
  const careStart = {
    lockServiceUser: jest.fn(async () => ({ id: 'su1', statusCode: 'PRE_ADMISSION' })),
    guardStatusChange: jest.fn(async () => null),
  };
  const service = new ServiceUsersService(prisma, audit as never, new OrgScopeService(prisma), careStart as never);
  return { prisma, audit, careStart, service };
}

describe('RP-12 service user status changes and duplicates', () => {
  it('PATCH /status locks the person and runs the care-start rule before writing, passing the override reason', async () => {
    const { service, careStart, prisma } = setup();
    const order: string[] = [];
    careStart.lockServiceUser.mockImplementationOnce(async () => { order.push('lock'); return { id: 'su1', statusCode: 'PRE_ADMISSION' }; });
    careStart.guardStatusChange.mockImplementationOnce(async () => { order.push('guard'); return null; });
    prisma.serviceUser.update.mockImplementationOnce(async () => { order.push('write'); return {}; });
    await service.updateStatus(admin, 'su1', { statusId: 'st-active', overrideReason: 'Hospital discharge today, funding agreed by phone' } as never);
    expect(order).toEqual(['lock', 'guard', 'write']);
    expect(careStart.guardStatusChange).toHaveBeenCalledWith(prisma, admin, 'su1', expect.objectContaining({
      fromCode: 'PRE_ADMISSION',
      toStatusId: 'st-active',
      override: { reason: 'Hospital discharge today, funding agreed by phone' },
    }));
  });

  it('a refused change writes nothing', async () => {
    const { service, careStart, prisma, audit } = setup();
    careStart.guardStatusChange.mockRejectedValueOnce(new ConflictException({ code: 'CARE_START_NOT_READY' }));
    await expect(service.updateStatus(admin, 'su1', { statusId: 'st-active' } as never)).rejects.toBeInstanceOf(ConflictException);
    expect(prisma.serviceUser.update).not.toHaveBeenCalled();
    expect(audit.logAudit).not.toHaveBeenCalled();
  });

  it('RP-60: the general PATCH never changes the status: a different status is refused with nothing written, the same one is ignored', async () => {
    const { service, careStart, prisma } = setup();
    await service.update(admin, 'su1', { firstName: 'Jo', statusId: 'st-pre' } as never).catch(() => undefined);
    expect(careStart.guardStatusChange).not.toHaveBeenCalled();
    const writesBefore = prisma.serviceUser.update.mock.calls.length;
    const err = await service.update(admin, 'su1', { firstName: 'Jo', statusId: 'st-active' } as never).catch((e) => e);
    expect(err).toBeInstanceOf(BadRequestException);
    expect(err.getResponse()).toEqual(expect.objectContaining({ code: 'STATUS_CHANGE_SEPARATE' }));
    expect(careStart.guardStatusChange).not.toHaveBeenCalled();
    expect(prisma.serviceUser.update.mock.calls.length).toBe(writesBefore);
  });

  it('RP-63: activate changes the status to Active through the same locked, checked, audited path', async () => {
    const { service, careStart, prisma, audit } = setup();
    prisma.serviceUserStatus.findFirst.mockImplementationOnce(async () => ({ id: 'st-active' }));
    await service.activate(branchA, 'su1', { overrideReason: 'Hospital discharge today, funding agreed by phone', reason: 'Started by OM' });
    expect(careStart.lockServiceUser).toHaveBeenCalled();
    expect(careStart.guardStatusChange).toHaveBeenCalledWith(prisma, branchA, 'su1', expect.objectContaining({
      toStatusId: 'st-active',
      override: { reason: 'Hospital discharge today, funding agreed by phone' },
    }));
    expect(prisma.serviceUser.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ statusId: 'st-active' }) }));
    expect(audit.logAudit).toHaveBeenCalledWith(expect.objectContaining({ metadata: { reason: 'Started by OM' } }));
  });

  it('create runs the rule for the chosen status (a new Active person is checked like any other)', async () => {
    const { service, careStart } = setup();
    await service.create(admin, { firstName: 'Ann', lastName: 'Lee', statusId: 'st-active', locationId: 'loc-a' } as never);
    expect(careStart.guardStatusChange).toHaveBeenCalledWith(expect.anything(), admin, 'su-new', expect.objectContaining({ fromCode: null, toStatusId: 'st-active', isNew: true }));
  });

  describe('duplicates', () => {
    it('same name + date of birth: 409 with the match, unless confirmed', async () => {
      const { service, prisma } = setup();
      prisma.serviceUser.findMany.mockImplementation(async ({ where }: any) =>
        where.firstName
          ? [{ id: 'su-old', firstName: 'Ann', lastName: 'Lee', dateOfBirth: new Date('1940-02-01T00:00:00Z'), status: { name: 'Active' }, address: { postcode: 'SE10 9AA' } }]
          : [{ id: 'su-old' }],
      );
      const err = await service
        .create(admin, { firstName: 'ann', lastName: 'LEE', dateOfBirth: '1940-02-01', statusId: 'st-pre', locationId: 'loc-a' } as never)
        .catch((e) => e);
      expect(err).toBeInstanceOf(ConflictException);
      expect(err.getResponse()).toEqual(expect.objectContaining({ code: 'DUPLICATE_SERVICE_USER', otherBranchMatches: 0 }));
      expect(err.getResponse().matches[0]).toEqual(expect.objectContaining({ id: 'su-old', dateOfBirth: '1940-02-01' }));
      expect(prisma.serviceUser.create).not.toHaveBeenCalled();
      await service.create(admin, { firstName: 'Ann', lastName: 'Lee', dateOfBirth: '1940-02-01', statusId: 'st-pre', locationId: 'loc-a', confirmDuplicate: true } as never);
      expect(prisma.serviceUser.create).toHaveBeenCalled();
    });

    it('same name + postcode matches; a different date of birth and postcode does not', async () => {
      const { service, prisma } = setup();
      const old = { id: 'su-old', firstName: 'Ann', lastName: 'Lee', dateOfBirth: new Date('1950-01-01T00:00:00Z'), status: null, address: { postcode: 'SE10 9AA' } };
      prisma.serviceUser.findMany.mockImplementation(async ({ where }: any) => (where.firstName ? [old] : [{ id: 'su-old' }]));
      await expect(service.create(admin, { firstName: 'Ann', lastName: 'Lee', postcode: 'se109aa', statusId: 'st-pre', locationId: 'loc-a' } as never)).rejects.toBeInstanceOf(ConflictException);
      await service.create(admin, { firstName: 'Ann', lastName: 'Lee', dateOfBirth: '1960-01-01', postcode: 'N1 1AA', statusId: 'st-pre', locationId: 'loc-a' } as never);
      expect(prisma.serviceUser.create).toHaveBeenCalled();
    });

    it("another branch's match is counted, never shown", async () => {
      const { service, prisma } = setup();
      prisma.serviceUser.findMany.mockImplementation(async ({ where }: any) =>
        where.firstName
          ? [{ id: 'su-b', firstName: 'Ann', lastName: 'Lee', dateOfBirth: new Date('1940-02-01T00:00:00Z'), status: null, address: null }]
          : [],
      );
      const err = await service
        .create(branchA, { firstName: 'Ann', lastName: 'Lee', dateOfBirth: '1940-02-01', statusId: 'st-pre', locationId: 'loc-a' } as never)
        .catch((e) => e);
      expect(err.getResponse()).toEqual(expect.objectContaining({ matches: [], otherBranchMatches: 1 }));
    });
  });

  describe('re-admission', () => {
    it('moves a discharged person to Pre-admission with a reason, audited', async () => {
      const { service, careStart, prisma, audit } = setup();
      careStart.lockServiceUser.mockResolvedValueOnce({ id: 'su1', statusCode: 'DISCHARGED' });
      await service.readmit(admin, 'su1', { reason: 'Returned home after hospital stay' });
      expect(prisma.serviceUser.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ statusId: 'st-pre', serviceEndDate: null }) }));
      expect(audit.logAudit).toHaveBeenCalledWith(expect.objectContaining({ action: 'service_user_readmitted', metadata: { reason: 'Returned home after hospital stay' } }));
    });

    it('refuses a short reason, a deceased person and anyone not discharged', async () => {
      const { service, careStart } = setup();
      await expect(service.readmit(admin, 'su1', { reason: 'short' })).rejects.toBeInstanceOf(BadRequestException);
      careStart.lockServiceUser.mockResolvedValueOnce({ id: 'su1', statusCode: 'DECEASED' });
      await expect(service.readmit(admin, 'su1', { reason: 'Recorded in error by the office' })).rejects.toBeInstanceOf(ConflictException);
      careStart.lockServiceUser.mockResolvedValueOnce({ id: 'su1', statusCode: 'ACTIVE' });
      await expect(service.readmit(admin, 'su1', { reason: 'Returned home after hospital stay' })).rejects.toBeInstanceOf(ConflictException);
    });
  });
});

describe('RP-63 who may start care', () => {
  const { PERMISSIONS_KEY } = jest.requireActual('../common/decorators/permissions.decorator');
  const { ServiceUsersController } = jest.requireActual('./service-users.controller');
  const perms = (method: string) => Reflect.getMetadata(PERMISSIONS_KEY, ServiceUsersController.prototype[method]);

  it('make active and re-admit need service_users.care_start.activate; any other status stays with service_users.status.update', () => {
    expect(perms('activate')).toEqual(['service_users.care_start.activate']);
    expect(perms('readmit')).toEqual(['service_users.care_start.activate']);
    expect(perms('updateStatus')).toEqual(['service_users.status.update']);
    expect(perms('update')).toEqual(['service_users.update']);
  });
});
