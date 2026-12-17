import { NotFoundException } from '@nestjs/common';
import { RoleTasksService } from './role-tasks.service';

/** Manager view (Progress): filter by branch and by one person (what their My tasks shows). */
describe('RoleTasksService: Progress filters', () => {
  const manager = { id: 'm', accountKind: 'user', roles: ['Admin'], permissions: ['role_tasks.manage'], assignedLocationIds: null } as any;
  const branchManager = { ...manager, assignedLocationIds: ['loc-a'] };

  function setup(person: any = null) {
    const prisma: any = {
      roleTask: { findMany: jest.fn().mockResolvedValue([]) },
      role: {
        findMany: jest.fn(async (args: any) => {
          const all = [{ id: 'role-rm', name: 'Registered Manager' }, { id: 'role-cc', name: 'Care Coordinator' }];
          return all.filter((r) => args.where.name.in.includes(r.name));
        }),
      },
    };
    const users: any = { getAuthContext: jest.fn().mockResolvedValue(person) };
    const service = new RoleTasksService(prisma, {} as any, {} as any, users, {} as any);
    jest.spyOn(service as any, 'ensureOccurrences').mockResolvedValue('2026-12-09');
    jest.spyOn(service as any, 'withoutHiddenSurveyTasks').mockImplementation(async (_u, rows) => rows);
    jest.spyOn(service as any, 'serializeTasks').mockImplementation(async (rows) => rows);
    const where = () => prisma.roleTask.findMany.mock.calls[0][0].where;
    return { service, prisma, users, where };
  }

  it('without filters lists every role in the manager’s scope', async () => {
    const { service, where } = setup();
    await service.listAll(manager, 'open');
    expect(where().AND).toEqual([{}, { status: { in: ['OPEN', 'IN_PROGRESS'] } }]);
  });

  it('a branch shows that branch’s tasks and tasks for every branch', async () => {
    const { service, where } = setup();
    await service.listAll(manager, 'open', undefined, { locationId: 'loc-b' });
    expect(where().AND).toContainEqual({ OR: [{ locationId: 'loc-b' }, { locationId: null }] });
  });

  it('refuses a branch outside the manager’s own branches', async () => {
    const { service } = setup();
    await expect(service.listAll(branchManager, 'open', undefined, { locationId: 'loc-b' })).rejects.toThrow(NotFoundException);
  });

  it('a person shows their roles within their branches, still inside the manager’s scope', async () => {
    const { service, where } = setup({ id: 'p', roles: ['Registered Manager'], assignedLocationIds: ['loc-a'] });
    await service.listAll(branchManager, 'open', undefined, { userId: 'p' });
    const and = where().AND;
    expect(and).toContainEqual({ roleId: { in: ['role-rm'] } });
    // The manager's scope and the person's scope both apply.
    expect(and.filter((w: any) => JSON.stringify(w) === JSON.stringify({ OR: [{ locationId: null }, { locationId: { in: ['loc-a'] } }] }))).toHaveLength(2);
  });

  it('a person with no roles has no tasks; an unknown person is not found', async () => {
    const none = setup({ id: 'p', roles: [], assignedLocationIds: null });
    const res = await none.service.listAll(manager, 'open', undefined, { userId: 'p' });
    expect(res.data.tasks).toEqual([]);
    expect(none.prisma.roleTask.findMany).not.toHaveBeenCalled();
    const missing = setup(null);
    await expect(missing.service.listAll(manager, 'open', undefined, { userId: 'x' })).rejects.toThrow(NotFoundException);
  });
});
