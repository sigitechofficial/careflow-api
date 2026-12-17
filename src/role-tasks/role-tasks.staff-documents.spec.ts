import { BadRequestException } from '@nestjs/common';
import { RoleTasksService } from './role-tasks.service';

describe('RoleTasksService: staff documents to approve', () => {
  const user = { id: 'u', accountKind: 'user', roles: ['Registered Manager'], permissions: [], assignedLocationIds: ['leeds'] } as any;
  const row = (id: string, patch: object = {}) => ({
    id,
    sourceType: 'STAFF_DOCUMENT_REVIEW',
    sourceId: 'c1',
    roleId: 'rm',
    locationId: 'leeds',
    completedAt: null,
    status: 'OPEN',
    note: null,
    dueDate: new Date('2026-12-20'),
    ...patch,
  });

  function setup(rows: any[], canOpen = true) {
    const prisma: any = {
      role: { findMany: jest.fn(async () => [{ id: 'rm' }, { id: 'sa' }]) },
      roleTask: { findMany: jest.fn(async () => rows), findUnique: jest.fn(async () => rows[0]), update: jest.fn() },
      employeeCompliance: {
        findMany: jest.fn(async () => [{ id: 'c1', employeeId: 'e1', complianceType: { name: 'DBS' } }]),
      },
      employeePersonalDetail: { findMany: jest.fn(async () => [{ employeeId: 'e1', firstName: 'Abeeha', lastName: 'Carer' }]) },
    };
    const orgScope: any = {
      fromRequestUser: (u: unknown) => u,
      assertEmployeeInScope: jest.fn(async () => {
        if (!canOpen) throw new Error('not found');
      }),
    };
    const service = new RoleTasksService(prisma, {} as any, {} as any, {} as any, orgScope);
    jest.spyOn(service as any, 'ensureOccurrences').mockResolvedValue('2026-12-17');
    jest.spyOn(service as any, 'branchFilterOptions').mockResolvedValue([]);
    const list = async () => {
      const spy = jest.spyOn(service as any, 'serializeTasks').mockImplementation(async (r) => r);
      const ids = ((await service.listMine(user, 'all')).data.tasks as any[]).map((t) => t.id);
      spy.mockRestore();
      return ids;
    };
    return { service, prisma, list };
  }

  it('someone with two approving roles sees a document once, and again when it was sent again', async () => {
    const done = new Date('2026-12-10T10:00:00Z');
    const { list } = setup([
      row('a'),
      row('b', { roleId: 'sa' }),
      row('c', { status: 'DONE', completedAt: done }),
      row('d', { status: 'DONE', completedAt: done, roleId: 'sa' }),
    ]);
    expect(await list()).toEqual(['a', 'c']);
  });

  it('a carer with no branch shows only to people who can open their record', async () => {
    expect(await setup([row('a', { locationId: null })], false).list()).toEqual([]);
    expect(await setup([row('a', { locationId: null })], true).list()).toEqual(['a']);
  });

  it('names the carer, the document and the decision', async () => {
    const rows = [row('a'), row('b', { status: 'DONE', note: 'Rejected: Blurred' })];
    const { service } = setup(rows);
    const subjects = await (service as any).taskSubjects(rows);
    expect(subjects.get('a')).toEqual({ about: { kind: 'CARER', name: 'Abeeha Carer' }, course: null, document: 'DBS', decision: null });
    expect(subjects.get('b').decision).toBe('REJECTED');
  });

  it('is closed by approving or rejecting, never from the task list', async () => {
    const open = setup([row('a')]);
    await expect(open.service.updateStatus(user, 'a', { status: 'DONE' } as any)).rejects.toThrow(BadRequestException);
    const done = setup([row('a', { status: 'DONE', note: 'Approved' })]);
    await expect(done.service.updateStatus(user, 'a', { status: 'OPEN' } as any)).rejects.toThrow(/already decided/);
    expect(done.prisma.roleTask.update).not.toHaveBeenCalled();
  });
});
