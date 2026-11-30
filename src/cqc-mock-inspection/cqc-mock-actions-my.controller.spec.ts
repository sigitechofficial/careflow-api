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
          status: 'DONE',
          completedAt: null,
          completedByEmployeeId: 'e-1',
          completionNote: 'Booked and finished the course',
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
          status: 'DONE',
          completedAt: null,
          completionNote: 'Booked and finished the course',
          completedByMe: true,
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

  function service(existing: unknown) {
    const prisma = {
      cqcMockInspectionAction: {
        findFirst: jest.fn().mockResolvedValue(existing),
        update: jest.fn(({ data }: { data: object }) =>
          Promise.resolve({ ...(existing as object), ...data }),
        ),
      },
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

  const open = {
    id: 'a-1',
    inspectionId: 'm-1',
    status: CqcMockActionStatus.OPEN,
    assignedEmployeeIds: ['e-1'],
  };

  it('only finds an action assigned to me on an inspection that is not cancelled', async () => {
    const { svc, prisma } = service(open);
    await svc.completeMyAction(user(), 'e-1', 'a-1', 'Done it', undefined, now);
    expect(prisma.cqcMockInspectionAction.findFirst).toHaveBeenCalledWith({
      where: {
        id: 'a-1',
        assignedEmployeeIds: { has: 'e-1' },
        inspection: { status: { not: CqcMockInspectionStatus.CANCELLED } },
      },
    });
  });

  it('marks it done with who did it and the trimmed note, and audits it', async () => {
    const { svc, prisma, audit } = service(open);
    await svc.completeMyAction(
      user(),
      'e-1',
      'a-1',
      '  Booked the course  ',
      undefined,
      now,
    );
    expect(prisma.cqcMockInspectionAction.update).toHaveBeenCalledWith({
      where: { id: 'a-1' },
      data: {
        status: CqcMockActionStatus.DONE,
        completedAt: now,
        completedByEmployeeId: 'e-1',
        completionNote: 'Booked the course',
      },
    });
    expect(audit.logAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'u-1',
        recordId: 'm-1',
        newValues: expect.objectContaining({
          status: 'DONE',
          completionNote: 'Booked the course',
        }) as unknown,
      }),
    );
  });

  it('refuses an action that is not mine, one already done, and an empty note', async () => {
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
    await expect(
      service({
        ...open,
        status: CqcMockActionStatus.DONE,
      }).svc.completeMyAction(user(), 'e-1', 'a-1', 'Done', undefined, now),
    ).rejects.toBeInstanceOf(BadRequestException);
    const blank = service(open);
    await expect(
      blank.svc.completeMyAction(user(), 'e-1', 'a-1', '   ', undefined, now),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(blank.prisma.cqcMockInspectionAction.update).not.toHaveBeenCalled();
  });
});
