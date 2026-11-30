import { Controller, ForbiddenException, Get, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CqcMockActionStatus, CqcMockInspectionStatus } from '@prisma/client';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import type { RequestUser } from '../common/decorators/current-user.decorator';
import { PrismaService } from '../prisma/prisma.service';
import { employeeForWebUser } from '../surveys/survey-staff-answer-places';

/**
 * CareFlow web app → My CQC actions: mock CQC inspection actions given to the signed-in member of staff
 * ("Assign to" on an action). The login is matched to the staff record by email, as My surveys does.
 * Read-only: the office marks an action done on the mock inspection. Cancelled inspections are left out.
 */
@ApiTags('My CQC actions (web)')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('my-cqc-actions')
export class CqcMockActionsMyController {
  constructor(private readonly prisma: PrismaService) {}

  @Get()
  @ApiOperation({
    summary:
      'Mock CQC inspection actions given to me (the signed-in member of staff)',
  })
  async list(@CurrentUser() user: RequestUser) {
    if (user.accountKind !== 'user')
      throw new ForbiddenException(
        'My CQC actions is for staff signed in to CareFlow.',
      );
    const employeeId = await employeeForWebUser(this.prisma, user.email);
    if (!employeeId)
      return { message: 'My CQC actions', data: { linked: false, items: [] } };

    const rows = await this.prisma.cqcMockInspectionAction.findMany({
      where: {
        assignedEmployeeIds: { has: employeeId },
        inspection: { status: { not: CqcMockInspectionStatus.CANCELLED } },
      },
      select: {
        id: true,
        title: true,
        detail: true,
        checkText: true,
        dueAt: true,
        status: true,
        completedAt: true,
        createdAt: true,
        statement: { select: { code: true, title: true } },
        inspection: { select: { id: true, title: true } },
      },
      // Open first, soonest due first (no due date last), then newest.
      orderBy: [
        { status: 'asc' },
        { dueAt: { sort: 'asc', nulls: 'last' } },
        { createdAt: 'desc' },
      ],
    });

    const items = rows.map((r) => ({
      id: r.id,
      title: r.title,
      detail: r.detail,
      checkText: r.checkText,
      dueAt: r.dueAt,
      status: r.status,
      completedAt: r.completedAt,
      statement: r.statement
        ? { code: r.statement.code, title: r.statement.title }
        : null,
      inspection: { id: r.inspection.id, title: r.inspection.title },
    }));
    return {
      message: 'My CQC actions',
      data: {
        linked: true,
        openCount: items.filter((i) => i.status === CqcMockActionStatus.OPEN)
          .length,
        items,
      },
    };
  }
}
