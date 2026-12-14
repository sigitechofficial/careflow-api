import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { CqcMockActionStatus, CqcMockInspectionStatus } from '@prisma/client';
import { CqcMockActionsMyController } from './cqc-mock-actions-my.controller';
import { CqcMockInspectionService } from './cqc-mock-inspection.service';
import type { RequestUser } from '../common/decorators/current-user.decorator';

function setup(opts: { staff: { employeeId: string }[]; actions?: unknown[] }) {
  const prisma = {
    employeePersonalDetail: {
      findMany: jest.fn().mockResolvedValue(opts.staff),
    },
    cqcMockInspectionAction: {
      findMany: jest.fn().mockResolvedValue(opts.actions ?? []),
    },
    user: {
      findMany: jest
        .fn()
        .mockResolvedValue([
          { id: 'u-owner', firstName: 'Sam', lastName: 'Manager' },
        ]),
    },
  };
  const inspections = {
    completeMyAction: jest
      .fn()
      .mockResolvedValue({ message: 'Action marked done' }),
  };
  return {
    prisma,
    inspections,
    controller: new CqcMockActionsMyController(
      prisma as never,
      inspections as never,
    ),
  };
}

const user = (over: Partial<RequestUser> = {}): RequestUser => ({
  id: 'u-1',
  email: 'jane@example.com',
  accountKind: 'user',
  roles: [],
  permissions: [],
  ...over,
});

const req = { headers: {}, ip: '127.0.0.1' } as never;

describe('My CQC actions (web)', () => {
  it('lists only actions given to my staff record, leaving out cancelled inspections', async () => {
    const { prisma, controller } = setup({
      staff: [{ employeeId: 'e-1' }],
      actions: [
        {
          id: 'a-1',
          title: 'Refresh training',
          detail: null,
          checkText: 'Staff are trained',
          dueAt: null,
          // Two staff on it; I have done my part, the other has not, so it is still open.
          status: 'OPEN',
          completedAt: null,
          assignedEmployeeIds: ['e-1', 'e-2'],
          completions: [
            {
              employeeId: 'e-1',
              note: 'Booked and finished the course',
              completedAt: new Date('2026-11-30T10:00:00Z'),
            },
          ],
          createdAt: new Date(),
          ownerId: 'u-owner',
          createdById: 'u-other',
          statement: {
            code: 'S8',
            title: 'Medicines optimisation',
            keyQuestion: { title: 'Safe' },
          },
          inspection: { id: 'm-1', title: 'November mock' },
        },
      ],
    });
    const res = await controller.list(user());
    const [args] = prisma.cqcMockInspectionAction.findMany.mock.calls[0] as [
      { where: unknown },
    ];
    expect(args.where).toEqual({
      assignedEmployeeIds: { has: 'e-1' },
      inspection: { status: { not: CqcMockInspectionStatus.CANCELLED } },
    });
    expect(res.data).toEqual({
      linked: true,
      openCount: 0,
      items: [
        {
          id: 'a-1',
          title: 'Refresh training',
          detail: null,
          checkText: 'Staff are trained',
          dueAt: null,
          status: 'OPEN',
          completedAt: null,
          myCompletion: {
            note: 'Booked and finished the course',
            completedAt: new Date('2026-11-30T10:00:00Z'),
            recordedBy: null,
          },
          doneCount: 1,
          assignedCount: 2,
          statement: {
            code: 'S8',
            title: 'Medicines optimisation',
            keyQuestion: 'Safe',
          },
          inspection: { id: 'm-1', title: 'November mock' },
          givenBy: 'Sam Manager',
        },
      ],
    });
  });

  it('returns not linked when the login matches no single staff record', async () => {
    const { prisma, controller } = setup({ staff: [] });
    const res = await controller.list(user());
    expect(res.data).toEqual({ linked: false, items: [] });
    expect(prisma.cqcMockInspectionAction.findMany).not.toHaveBeenCalled();
  });

  it('is only for staff signed in to CareFlow', async () => {
    const { controller } = setup({ staff: [{ employeeId: 'e-1' }] });
    await expect(
      controller.list(user({ accountKind: 'service_user' as never })),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      controller.done(
        user({ accountKind: 'service_user' as never }),
        'a-1',
        { note: 'Done' },
        req,
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('marks one of my actions done as my staff record, with my note', async () => {
    const { controller, inspections } = setup({
      staff: [{ employeeId: 'e-1' }],
    });
    await controller.done(user(), 'a-1', { note: 'Booked the course' }, req);
    expect(inspections.completeMyAction).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'u-1' }),
      'e-1',
      'a-1',
      'Booked the course',
      expect.anything(),
    );
  });

  it('cannot mark anything done when the login is not linked to a staff record', async () => {
    const { controller, inspections } = setup({ staff: [] });
    await expect(
      controller.done(user(), 'a-1', { note: 'Done' }, req),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(inspections.completeMyAction).not.toHaveBeenCalled();
  });
});

describe('completeMyAction', () => {
  const now = new Date('2026-12-01T10:00:00.000Z');

  type Existing = {
    id: string;
    inspectionId: string;
    status: CqcMockActionStatus;
    assignedEmployeeIds: string[];
    completions: { employeeId: string; note: string; completedAt: Date }[];
  } | null;

  function service(existing: Existing) {
    const tables = {
      cqcMockInspectionAction: {
        findFirst: jest.fn().mockResolvedValue(existing),
        update: jest.fn(({ data }: { data: object }) =>
          Promise.resolve({ ...existing, ...data }),
        ),
        findUniqueOrThrow: jest.fn().mockResolvedValue(existing),
      },
      cqcMockInspectionActionCompletion: {
        create: jest.fn(({ data }: { data: object }) =>
          Promise.resolve({ id: 'c-1', ...data }),
        ),
      },
    };
    const prisma = {
      ...tables,
      $transaction: jest.fn((fn: (tx: typeof tables) => unknown) => fn(tables)),
    };
    const audit = { logAudit: jest.fn().mockResolvedValue(undefined) };
    const svc = new CqcMockInspectionService(
      prisma as never,
      {} as never,
      audit as never,
      {} as never,
      {} as never,
    );
    return { svc, prisma, audit };
  }

  const open = (assigned: string[], doneBy: string[] = []): Existing => ({
    id: 'a-1',
    inspectionId: 'm-1',
    status: CqcMockActionStatus.OPEN,
    assignedEmployeeIds: assigned,
    completions: doneBy.map((employeeId) => ({
      employeeId,
      note: 'Earlier',
      completedAt: now,
    })),
  });

  it('only finds an action assigned to me on an inspection that is not cancelled', async () => {
    const { svc, prisma } = service(open(['e-1']));
    await svc.completeMyAction(user(), 'e-1', 'a-1', 'Done it', undefined, now);
    expect(prisma.cqcMockInspectionAction.findFirst).toHaveBeenCalledWith({
      where: {
        id: 'a-1',
        assignedEmployeeIds: { has: 'e-1' },
        inspection: { status: { not: CqcMockInspectionStatus.CANCELLED } },
      },
      include: { completions: true },
    });
  });

  it('records my part with my trimmed note; the action stays open while others have not finished', async () => {
    const { svc, prisma, audit } = service(open(['e-1', 'e-2']));
    const res = await svc.completeMyAction(
      user(),
      'e-1',
      'a-1',
      '  Booked the course  ',
      undefined,
      now,
    );
    expect(
      prisma.cqcMockInspectionActionCompletion.create,
    ).toHaveBeenCalledWith({
      data: {
        actionId: 'a-1',
        employeeId: 'e-1',
        note: 'Booked the course',
        completedAt: now,
      },
    });
    expect(prisma.cqcMockInspectionAction.update).not.toHaveBeenCalled();
    expect(res.data).toEqual({
      actionDone: false,
      doneCount: 1,
      assignedCount: 2,
    });
    expect(audit.logAudit).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 'u-1', recordId: 'm-1' }),
    );
  });

  it('marks the action done when the last assigned staff member finishes', async () => {
    const { svc, prisma } = service(open(['e-1', 'e-2'], ['e-2']));
    const res = await svc.completeMyAction(
      user(),
      'e-1',
      'a-1',
      'Done my part',
      undefined,
      now,
    );
    expect(prisma.cqcMockInspectionAction.update).toHaveBeenCalledWith({
      where: { id: 'a-1' },
      data: { status: CqcMockActionStatus.DONE, completedAt: now },
      include: { completions: true },
    });
    expect(res.data).toEqual({
      actionDone: true,
      doneCount: 2,
      assignedCount: 2,
    });
  });

  it('refuses an action that is not mine, one already done, my part twice, and an empty note', async () => {
    await expect(
      service(null).svc.completeMyAction(
        user(),
        'e-1',
        'a-1',
        'Done',
        undefined,
        now,
      ),
    ).rejects.toBeInstanceOf(NotFoundException);
    const alreadyDone = open(['e-1']);
    await expect(
      service({
        ...alreadyDone!,
        status: CqcMockActionStatus.DONE,
      }).svc.completeMyAction(user(), 'e-1', 'a-1', 'Done', undefined, now),
    ).rejects.toThrow('already done');
    await expect(
      service(open(['e-1', 'e-2'], ['e-1'])).svc.completeMyAction(
        user(),
        'e-1',
        'a-1',
        'Again',
        undefined,
        now,
      ),
    ).rejects.toThrow('already marked this done');
    const blank = service(open(['e-1']));
    await expect(
      blank.svc.completeMyAction(user(), 'e-1', 'a-1', '   ', undefined, now),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(
      blank.prisma.cqcMockInspectionActionCompletion.create,
    ).not.toHaveBeenCalled();
  });
});
