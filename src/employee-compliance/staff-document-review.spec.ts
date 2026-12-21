import { StaffDocumentReviewService } from './staff-document-review.service';
import {
  awaitsApproval,
  closeTasksWith,
  complianceStatusOf,
  decisionFromTaskNote,
  STAFF_DOCUMENT_REVIEW_TASK_SOURCE,
} from './staff-document-review.util';

const day = (n: number) => new Date(Date.now() + n * 86_400_000);
const type = { name: 'DBS', hasExpiry: true, requiresDocument: true, requiresVerification: true };
const base = {
  id: 'c1',
  employeeId: 'e1',
  deletedAt: null,
  submittedAt: day(-1),
  verifiedAt: null as Date | null,
  verifiedById: null as string | null,
  rejectedAt: null as Date | null,
  rejectedById: null as string | null,
  rejectionReason: null as string | null,
  issueDate: null,
  expiryDate: null as Date | null,
  isNoLongerRequired: false,
  documentUrl: null,
  complianceType: type,
  requirement: null,
  documents: [{ uploadedById: null as string | null, uploadedAt: day(-1) }],
  employee: {
    createdAt: day(-400),
    deletedAt: null,
    isActive: true,
    personalDetail: { firstName: 'Abeeha', lastName: 'Carer' },
    employment: { locationId: 'leeds', baseLocationId: null, accessAllZones: false, floorLocations: [] },
  },
};
type Row = typeof base;

describe('awaitsApproval', () => {
  it('a first document waits, unless its type needs no check or the item is waived', () => {
    expect(awaitsApproval(base)).toBe(true);
    expect(awaitsApproval({ ...base, complianceType: { ...type, requiresVerification: false } })).toBe(false);
    expect(awaitsApproval({ ...base, isNoLongerRequired: true })).toBe(false);
    expect(awaitsApproval({ ...base, submittedAt: null, documents: [] })).toBe(false);
  });

  it('a new file from the carer on an approved item waits, and the approval still counts meanwhile', () => {
    const renewed = { ...base, verifiedAt: day(-30), expiryDate: day(200) };
    expect(awaitsApproval(renewed)).toBe(true);
    expect(complianceStatusOf(renewed)).toBe('VALID');
    expect(awaitsApproval({ ...renewed, verifiedAt: new Date() })).toBe(false);
  });

  it('so does one for an expired item; an office file on an approved item does not', () => {
    expect(awaitsApproval({ ...base, verifiedAt: day(-400), expiryDate: day(-10) })).toBe(true);
    expect(
      awaitsApproval({ ...base, verifiedAt: day(-30), documents: [{ uploadedById: 'office', uploadedAt: day(-1) }] }),
    ).toBe(false);
  });
});

describe('closing a task', () => {
  it('says approved or rejected, by whom and why, only for a decision made since the task was raised', () => {
    const approved = { ...base, verifiedAt: day(0), verifiedById: 'u1' };
    expect(closeTasksWith(approved, day(-1))).toMatchObject({ status: 'DONE', completedById: 'u1', note: 'Approved' });
    const rejected = { ...base, rejectedAt: day(0), rejectedById: 'u2', rejectionReason: 'Photo is blurred' };
    expect(closeTasksWith(rejected, day(-1))).toMatchObject({
      status: 'DONE',
      completedById: 'u2',
      note: 'Rejected: Photo is blurred',
    });
    expect(closeTasksWith(approved, day(1)).status).toBe('CANCELLED');
    expect(closeTasksWith(null, day(-1)).status).toBe('CANCELLED');
  });

  it('reads the decision back from the note', () => {
    expect(decisionFromTaskNote('Approved')).toBe('APPROVED');
    expect(decisionFromTaskNote('Rejected: Photo is blurred')).toBe('REJECTED');
    expect(decisionFromTaskNote('Rejected')).toBe('REJECTED');
    expect(decisionFromTaskNote('No longer needs approval')).toBeNull();
    expect(decisionFromTaskNote(null)).toBeNull();
  });
});

describe('StaffDocumentReviewService', () => {
  const people: Record<string, { roleIds: string[]; roleKeys: string[]; permissions: string[]; branches: string[] | null }> = {
    'rm-leeds': { roleIds: ['rm'], roleKeys: ['REGISTERED_MANAGER'], permissions: ['employees.compliance.verify'], branches: ['leeds'] },
    'rm-york': { roleIds: ['rm'], roleKeys: ['REGISTERED_MANAGER'], permissions: ['employees.compliance.verify'], branches: ['york'] },
    super: { roleIds: ['sa'], roleKeys: ['SUPER_ADMIN'], permissions: [], branches: null },
    'hr-leeds': { roleIds: ['hr'], roleKeys: ['HR'], permissions: [], branches: ['leeds'] },
  };

  function setup(initial: Partial<Row> = {}, opts: { values?: Record<string, unknown>; settings?: object; hrApproves?: boolean } = {}) {
    let row: Row | null = { ...base, ...initial };
    const roles = [
      { id: 'sa', systemKey: 'SUPER_ADMIN' },
      { id: 'rm', systemKey: 'REGISTERED_MANAGER' },
      ...(opts.hrApproves ? [{ id: 'hr', systemKey: 'HR' }] : []),
    ];
    const perms = (id: string) =>
      id === 'hr-leeds' && opts.hrApproves ? ['employees.compliance.verify'] : people[id]!.permissions;
    const tasks: Record<string, any>[] = [];
    const openNotices: Array<{ subjectId: string }> = [];
    const isOpen = (t: Record<string, any>) => ['OPEN', 'IN_PROGRESS'].includes(t.status);
    const prisma: any = {
      $executeRaw: jest.fn(),
      role: { findMany: jest.fn(async () => roles) },
      organisationGeneralSettings: { findUnique: jest.fn(async () => opts.settings ?? null) },
      employeeCompliance: {
        findUnique: jest.fn(async () => row),
        findMany: jest.fn(async () => (row ? [row] : [])),
      },
      roleTask: {
        findMany: jest.fn(async () => tasks.filter(isOpen)),
        create: jest.fn(async ({ data }: any) => {
          const t = { id: `t${tasks.length + 1}`, status: 'OPEN', createdAt: new Date(Date.now() - 1000), ...data };
          tasks.push(t);
          return t;
        }),
        update: jest.fn(async ({ where, data }: any) => Object.assign(tasks.find((t) => t.id === where.id)!, data)),
        updateMany: jest.fn(async ({ where, data }: any) => {
          for (const t of tasks) if (where.id.in.includes(t.id)) Object.assign(t, data);
        }),
      },
      notification: { findMany: jest.fn(async () => openNotices) },
      userRole: {
        findMany: jest.fn(async ({ where }: any) =>
          Object.keys(people)
            .filter((id) => people[id]!.roleIds.some((r) => where.roleId.in.includes(r)))
            .map((userId) => ({ userId })),
        ),
      },
    };
    prisma.$transaction = jest.fn(async (fn: any) => fn(prisma));
    const notifications = { notifyUsers: jest.fn(async (_: any) => ({})), resolve: jest.fn(async (_: any) => 1) };
    const push = { sendToEmployees: jest.fn(async () => ({})) };
    const service = new StaffDocumentReviewService(
      prisma,
      { getOperationalTimezone: async () => 'Europe/London' } as never,
      {
        getAuthContext: async (id: string) => ({
          id,
          roleKeys: people[id]!.roleKeys,
          permissions: perms(id),
          assignedLocationIds: people[id]!.branches,
        }),
      } as never,
      { fromRequestUser: (u: unknown) => u, assertEmployeeInScope: async () => undefined } as never,
      { value: async (key: string) => opts.values?.[key] ?? null } as never,
      notifications as never,
      push as never,
    );
    return {
      service,
      tasks,
      openNotices,
      prisma,
      notifications,
      push,
      open: () => tasks.filter(isOpen),
      set: (patch: Partial<Row> | null) => (row = patch && { ...row!, ...patch }),
    };
  }

  it('one task for each role that can approve, for the branch, due in 3 days; approvers of that branch are told', async () => {
    const t = setup();
    await t.service.sync('c1', { notify: true });
    expect(t.open().map((x) => x.roleId)).toEqual(['sa', 'rm']);
    expect(t.open()[0]).toMatchObject({
      sourceType: STAFF_DOCUMENT_REVIEW_TASK_SOURCE,
      sourceId: 'c1',
      locationId: 'leeds',
      title: 'Approve DBS for Abeeha Carer',
      link: '/employee/e1/edit?tab=employment-compliance',
    });
    const today = new Date(new Date().toISOString().slice(0, 10)).getTime();
    const days = (t.open()[0]!.dueDate.getTime() - today) / 86_400_000;
    expect([3, 4]).toContain(days); // 4 for the hour when London is a day ahead of UTC
    const sent = t.notifications.notifyUsers.mock.calls[0]![0];
    expect(sent.recipientUserIds.sort()).toEqual(['rm-leeds', 'super']);
    expect(sent.title).toBe('Abeeha Carer uploaded DBS: needs your approval');
  });

  it('does not tell the person who uploaded it, and words an office upload differently', async () => {
    const t = setup({ documents: [{ uploadedById: 'rm-leeds', uploadedAt: day(-1) }] });
    await t.service.sync('c1', { notify: true, actorId: 'rm-leeds' });
    const sent = t.notifications.notifyUsers.mock.calls[0]![0];
    expect(sent.recipientUserIds).toEqual(['super']);
    expect(sent.title).toBe('DBS for Abeeha Carer needs your approval');
  });

  it('a second file before it is decided adds no task', async () => {
    const t = setup();
    await t.service.sync('c1', { notify: true });
    await t.service.sync('c1', { notify: true });
    expect(t.tasks).toHaveLength(2);
  });

  it('one person approving closes it for everyone', async () => {
    const t = setup();
    await t.service.sync('c1');
    t.set({ verifiedAt: new Date(), verifiedById: 'super' });
    await t.service.sync('c1');
    expect(t.tasks.map((x) => [x.status, x.note, x.completedById])).toEqual([
      ['DONE', 'Approved', 'super'],
      ['DONE', 'Approved', 'super'],
    ]);
    expect(t.notifications.resolve).toHaveBeenLastCalledWith(
      expect.objectContaining({ subjectId: 'c1', reason: 'Approved', resolvedById: 'super' }),
    );
  });

  it('rejected, then sent again: new tasks', async () => {
    const t = setup();
    await t.service.sync('c1');
    t.set({ rejectedAt: new Date(), rejectedById: 'super', rejectionReason: 'Blurred' });
    await t.service.sync('c1');
    expect(t.open()).toHaveLength(0);
    t.set({ rejectedAt: null, rejectedById: null, rejectionReason: null });
    await t.service.sync('c1');
    expect(t.open()).toHaveLength(2);
  });

  it('deleted, waived or on the record of someone who left: tasks are cancelled', async () => {
    for (const patch of [null, { isNoLongerRequired: true }, { employee: { ...base.employee, isActive: false } }]) {
      const t = setup();
      await t.service.sync('c1');
      t.set(patch);
      await t.service.sync('c1');
      expect(t.tasks.every((x) => x.status === 'CANCELLED')).toBe(true);
    }
  });

  it('new employees under the rule: only the roles allowed to approve them', async () => {
    const settings = (approval: string) => ({
      mandateComplianceForNewEmployees: true,
      mandateComplianceForNewEmployeesFrom: day(-500),
      complianceRequiredBy: 'ROLE_WORK_AREA',
      complianceApprovalForNewEmployee: approval,
    });
    const hr = setup({}, { settings: settings('HR_APPROVAL'), hrApproves: true });
    await hr.service.sync('c1', { notify: true });
    expect(hr.open().map((x) => x.roleId)).toEqual(['sa', 'hr']);
    expect(hr.notifications.notifyUsers.mock.calls[0]![0].recipientUserIds.sort()).toEqual(['hr-leeds', 'super']);
    const manager = setup({}, { settings: settings('MANAGER_APPROVAL'), hrApproves: true });
    await manager.service.sync('c1');
    expect(manager.open().map((x) => x.roleId)).toEqual(['sa', 'rm']);
  });

  it('tasks off: no tasks, the notice still goes, and the catch-up removes open ones', async () => {
    const values: Record<string, unknown> = {};
    const t = setup({}, { values });
    await t.service.sync('c1');
    values.STAFF_DOCUMENT_REVIEW_TASKS = 'OFF';
    await t.service.catchUp();
    expect(t.open()).toHaveLength(0);
    await t.service.sync('c1', { notify: true });
    expect(t.open()).toHaveLength(0);
    expect(t.notifications.notifyUsers).toHaveBeenCalledTimes(1);
  });

  it('catch-up gives documents already waiting a task without a notice, and then has nothing to do', async () => {
    const t = setup();
    expect(await t.service.catchUp()).toEqual({ waiting: 1, updated: 1 });
    expect(t.open()).toHaveLength(2);
    expect(t.notifications.notifyUsers).not.toHaveBeenCalled();
    expect(await t.service.catchUp()).toEqual({ waiting: 1, updated: 0 });
  });

  it('catch-up clears a notice whose item no longer waits, also with no task', async () => {
    const t = setup({ employee: { ...base.employee, isActive: false } });
    t.openNotices.push({ subjectId: 'c1' });
    await t.service.catchUp();
    expect(t.notifications.resolve).toHaveBeenCalledWith(expect.objectContaining({ subjectId: 'c1' }));
  });

  it('catch-up follows a carer who moved branch', async () => {
    const t = setup();
    await t.service.sync('c1');
    t.set({ employee: { ...base.employee, employment: { ...base.employee.employment, locationId: 'york' } } });
    await t.service.catchUp();
    expect(t.open().map((x) => x.locationId)).toEqual(['york', 'york']);
  });

  it('never fails the upload', async () => {
    const t = setup();
    t.prisma.role.findMany.mockRejectedValue(new Error('down'));
    await expect(t.service.sync('c1', { notify: true })).resolves.toBeUndefined();
  });

  it('tells the carer, with the reason when it was not accepted', async () => {
    const t = setup();
    await t.service.tellCarer(base, { approved: false, reason: 'Photo is blurred.' });
    expect(t.push.sendToEmployees).toHaveBeenCalledWith(
      ['e1'],
      expect.objectContaining({
        title: 'DBS not accepted',
        body: 'The office could not accept the DBS you sent: Photo is blurred. Please send a new one from Documents.',
        data: { type: 'COMPLIANCE_REJECTED', employeeComplianceId: 'c1' },
      }),
      'document-decisions',
    );
  });
});
