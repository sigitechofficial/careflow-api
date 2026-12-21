import { UsersService } from './users.service';
import { officeUserAccessGap } from './office-user-access.util';

/** U-2: nobody is saved with an account that opens an empty system unless the office says so. */
describe('office users with no access', () => {
  const admin = {
    id: 'admin',
    roles: ['Super Admin'],
    roleKeys: ['SUPER_ADMIN'],
    permissions: ['roles.manage', 'users.create'],
    assignedLocationIds: null,
  };

  function setup(
    mode: 'WARN' | 'REFUSE',
    opts: {
      systemKey?: string | null;
      staffBranch?: boolean;
      held?: boolean;
    } = {},
  ) {
    const role = {
      id: 'r1',
      name: 'Care Coordinator',
      systemKey: opts.systemKey ?? null,
      rolePermissions: [],
    };
    const prisma: any = {
      user: {
        findFirst: jest.fn(async ({ where }: any) =>
          where.id
            ? {
                id: where.id,
                email: 'new@example.org',
                userRoles: opts.held ? [{ role }] : [],
                userLocations: [],
              }
            : null,
        ),
        create: jest.fn(async () => ({ id: 'new-user' })),
        delete: jest.fn(),
      },
      role: {
        findMany: jest.fn(async ({ where }: any) =>
          where.name.in.length ? [role] : [],
        ),
      },
      location: { findMany: jest.fn(async () => []) },
      userRole: { deleteMany: jest.fn(), createMany: jest.fn() },
      userLocation: { deleteMany: jest.fn(), createMany: jest.fn() },
      employeePersonalDetail: {
        findFirst: jest.fn(async () =>
          opts.staffBranch
            ? {
                employee: {
                  employment: {
                    locationId: 'loc',
                    baseLocationId: null,
                    floorLocations: [],
                  },
                },
              }
            : null,
        ),
      },
      $transaction: jest.fn(async (arg: any) =>
        typeof arg === 'function' ? arg(prisma) : Promise.all(arg),
      ),
    };
    const svc = new UsersService(
      prisma,
      { logAudit: jest.fn() } as any,
      { value: jest.fn(async () => mode) } as any,
    );
    return { svc, prisma };
  }
  const base = { email: 'new@example.org' };

  it('works out who would see nothing the same way sign-in does', () => {
    const gap = (roleKeys: string[], branchCount = 0, staff = 0) =>
      officeUserAccessGap({
        roleCount: roleKeys.length || 1,
        roleKeys,
        branchCount,
        staffRecordBranchCount: staff,
      });
    expect(
      officeUserAccessGap({ roleCount: 0, roleKeys: [], branchCount: 3 }),
    ).toBe('NO_ROLE');
    expect(gap(['ADMIN'])).toBeNull();
    expect(gap(['MANAGER'])).toBe('NO_BRANCH');
    expect(gap([])).toBe('NO_BRANCH'); // a custom role works by branch
    expect(gap(['MANAGER'], 1)).toBeNull();
    expect(gap(['MANAGER'], 0, 1)).toBeNull();
    expect(gap(['INDEPENDENT_REVIEWER'])).toBeNull();
  });

  it('asks before adding someone with no role, and adds them once confirmed', async () => {
    const { svc, prisma } = setup('WARN');
    await expect(
      svc.createOfficeUser(admin, { ...base, roleNames: [] }),
    ).rejects.toMatchObject({
      status: 409,
      response: {
        code: 'OFFICE_USER_NO_ACCESS',
        gap: 'NO_ROLE',
        canConfirm: true,
      },
    });
    expect(prisma.user.create).not.toHaveBeenCalled();
    await svc.createOfficeUser(admin, {
      ...base,
      roleNames: [],
      confirmNoAccess: true,
    });
    expect(prisma.user.create).toHaveBeenCalledTimes(1);
  });

  it('"Refuse" cannot be confirmed away', async () => {
    const { svc, prisma } = setup('REFUSE');
    await expect(
      svc.createOfficeUser(admin, {
        ...base,
        roleNames: [],
        confirmNoAccess: true,
      }),
    ).rejects.toMatchObject({ status: 400 });
    await expect(svc.createOfficeUser(admin, base)).rejects.toMatchObject({
      status: 400,
    });
    expect(prisma.user.create).not.toHaveBeenCalled();
  });

  it('asks about a branch role with no branch, unless the staff record gives one', async () => {
    const roleNames = ['Care Coordinator'];
    await expect(
      setup('WARN').svc.createOfficeUser(admin, { ...base, roleNames }),
    ).rejects.toMatchObject({ response: { gap: 'NO_BRANCH' } });
    const { svc, prisma } = setup('WARN', { staffBranch: true });
    await svc.createOfficeUser(admin, { ...base, roleNames });
    expect(prisma.userRole.createMany).toHaveBeenCalled();
  });

  it('takes the person out again when their branches cannot be given', async () => {
    const { svc, prisma } = setup('WARN');
    await expect(
      svc.createOfficeUser(admin, {
        ...base,
        roleNames: ['Care Coordinator'],
        locationIds: ['gone'],
      }),
    ).rejects.toThrow(/invalid/);
    expect(prisma.user.delete).toHaveBeenCalledWith({
      where: { id: 'new-user' },
    });
  });

  it('only someone who manages roles gives them', async () => {
    const { svc } = setup('WARN');
    await expect(
      svc.createOfficeUser(
        { ...admin, permissions: ['users.create'] },
        { ...base, roleNames: ['Care Coordinator'] },
      ),
    ).rejects.toMatchObject({ status: 403 });
  });

  it('asks before the last role or last branch is taken away', async () => {
    const { svc, prisma } = setup('WARN', { held: true });
    await expect(svc.setUserRoles(admin, 'u1', [])).rejects.toMatchObject({
      status: 409,
    });
    await expect(svc.setUserLocations(admin, 'u1', [])).rejects.toMatchObject({
      response: { gap: 'NO_BRANCH' },
    });
    expect(prisma.userRole.deleteMany).not.toHaveBeenCalled();
    await svc.setUserRoles(admin, 'u1', [], true);
    expect(prisma.userRole.deleteMany).toHaveBeenCalled();
  });
});
