import { UsersService } from './users.service';

function setup(allowMultipleRoles: boolean, held: string[]) {
  const createMany = jest.fn();
  const role = (name: string) => ({ id: name, name, systemKey: null, rolePermissions: [] });
  const tx = { userRole: { deleteMany: jest.fn(), createMany } };
  const prisma = {
    user: { findFirst: async () => ({ id: 'u', userRoles: held.map((n) => ({ role: role(n) })), userLocations: [] }) },
    role: { findMany: async (a: { where: { name: { in: string[] } } }) => a.where.name.in.map(role) },
    organisationGeneralSettings: { findUnique: async () => ({ allowMultipleRoles }) },
    $transaction: (fn: (t: unknown) => unknown) => fn(tx),
  };
  const svc = new UsersService(prisma as never, { logAudit: jest.fn() } as never);
  const actor = { id: 'admin', roleKeys: ['SUPER_ADMIN'], permissions: [] };
  return { createMany, save: (names: string[]) => svc.setUserRoles(actor as never, 'u', names) };
}

describe('SET-2: allow more than one role', () => {
  it('on: a second role can be added', async () => {
    const { save, createMany } = setup(true, ['Trainer']);
    await save(['Trainer', 'Assessor']);
    expect(createMany).toHaveBeenCalled();
  });
  it('off: a second role is refused, one role is fine', async () => {
    const { save, createMany } = setup(false, ['Trainer']);
    await expect(save(['Trainer', 'Assessor'])).rejects.toThrow(/Choose one role/);
    expect(createMany).not.toHaveBeenCalled();
    await save(['Assessor']);
    expect(createMany).toHaveBeenCalled();
  });
  it('off: someone who already has several keeps them until they are changed', async () => {
    const { save, createMany } = setup(false, ['Trainer', 'Assessor', 'Planner']);
    await save(['Trainer', 'Assessor']);
    expect(createMany).toHaveBeenCalled();
  });
});
