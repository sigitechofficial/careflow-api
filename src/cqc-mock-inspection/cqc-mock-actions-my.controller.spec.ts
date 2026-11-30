import { ForbiddenException } from '@nestjs/common';
import { CqcMockInspectionStatus } from '@prisma/client';
import { CqcMockActionsMyController } from './cqc-mock-actions-my.controller';
import type { RequestUser } from '../common/decorators/current-user.decorator';

function setup(opts: { staff: { employeeId: string }[]; actions?: unknown[] }) {
  const prisma = {
    employeePersonalDetail: {
      findMany: jest.fn().mockResolvedValue(opts.staff),
    },
    cqcMockInspectionAction: {
      findMany: jest.fn().mockResolvedValue(opts.actions ?? []),
    },
  };
  return {
    prisma,
    controller: new CqcMockActionsMyController(prisma as never),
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
          status: 'OPEN',
          completedAt: null,
          createdAt: new Date(),
          statement: { code: 'S8', title: 'Medicines optimisation' },
          inspection: { id: 'm-1', title: 'November mock' },
        },
      ],
    });
    const res = await controller.list(user());
    const [args] = prisma.cqcMockInspectionAction.findMany.mock.calls[0] as [
      { where: unknown },
    ];
    const where = args.where;
    expect(where).toEqual({
      assignedEmployeeIds: { has: 'e-1' },
      inspection: { status: { not: CqcMockInspectionStatus.CANCELLED } },
    });
    expect(res.data).toEqual({
      linked: true,
      openCount: 1,
      items: [
        {
          id: 'a-1',
          title: 'Refresh training',
          detail: null,
          checkText: 'Staff are trained',
          dueAt: null,
          status: 'OPEN',
          completedAt: null,
          statement: { code: 'S8', title: 'Medicines optimisation' },
          inspection: { id: 'm-1', title: 'November mock' },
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
  });
});
