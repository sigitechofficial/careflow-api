import { EmployeeBecameActive } from './employee-became-active';

function setup(on: boolean, status = 'Active') {
  const send = jest.fn().mockResolvedValue({});
  const prisma = {
    employeeStatus: { findMany: async () => [{ id: 'a', name: 'Active' }, { id: 'i', name: 'Inactive' }] },
    organisationGeneralSettings: { findUnique: async () => ({ sendEmailWhenEmployeeActive: on }) },
    employee: { findFirst: async () => ({ personalDetail: { firstName: 'Abeeha', email: 'abeeha@example.test', status: { name: status } } }) },
  };
  return { send, svc: new EmployeeBecameActive(prisma as never, { send } as never) };
}

describe('SET-2: email an employee when they become active', () => {
  it('sends nothing while the setting is off', async () => {
    const { svc, send } = setup(false);
    await svc.afterStatusChange('e', 'i', 'a');
    expect(send).not.toHaveBeenCalled();
  });
  it('sends only when Inactive becomes Active', async () => {
    const { svc, send } = setup(true);
    await svc.afterStatusChange('e', 'a', 'i');
    await svc.afterStatusChange('e', 'a', 'a');
    await svc.afterStatusChange('e', null, 'a');
    expect(send).not.toHaveBeenCalled();
    await svc.afterStatusChange('e', 'i', 'a');
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ kind: 'employee-active', to: 'abeeha@example.test' }));
  });
  it('a failed email never fails the save', async () => {
    const { svc, send } = setup(true);
    send.mockRejectedValue(new Error('down'));
    await expect(svc.afterStatusChange('e', 'i', 'a')).resolves.toBeUndefined();
  });
});
