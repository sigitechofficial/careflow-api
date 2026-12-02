import {
  Body,
  Controller,
  ForbiddenException,
  Get,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import type { Request } from 'express';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CqcMockActionStatus, CqcMockInspectionStatus } from '@prisma/client';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import type { RequestUser } from '../common/decorators/current-user.decorator';
import { PrismaService } from '../prisma/prisma.service';
import { getRequestAuditMeta } from '../common/utils/request-audit-meta.util';
import { CqcMockInspectionService } from './cqc-mock-inspection.service';
import { CompleteMyCqcActionDto } from './dto/cqc-mock-inspection.dto';
import { employeeForWebUser } from '../surveys/survey-staff-answer-places';

/**
 * CareFlow web app → My CQC actions: mock CQC inspection actions given to the signed-in member of staff
 * ("Assign to" on an action). The login is matched to the staff record by email, as My surveys does.
 * They can mark their own open action done, saying what they did; the office can reopen it on the mock
 * inspection. Cancelled inspections are left out.
 */
@ApiTags('My CQC actions (web)')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('my-cqc-actions')
export class CqcMockActionsMyController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly inspections: CqcMockInspectionService,
  ) {}

  private async employeeId(user: RequestUser): Promise<string | null> {
    if (user.accountKind !== 'user')
      throw new ForbiddenException(
        'My CQC actions is for staff signed in to CareFlow.',
      );
    return employeeForWebUser(this.prisma, user.email);
  }

  @Get()
  @ApiOperation({
    summary:
      'Mock CQC inspection actions given to me (the signed-in member of staff)',
  })
  async list(@CurrentUser() user: RequestUser) {
    const employeeId = await this.employeeId(user);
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
        assignedEmployeeIds: true,
        completions: {
          select: {
            employeeId: true,
            note: true,
            completedAt: true,
            recordedByUserId: true,
          },
        },
        ownerId: true,
        createdById: true,
        statement: {
          select: {
            code: true,
            title: true,
            keyQuestion: { select: { title: true } },
          },
        },
        inspection: { select: { id: true, title: true } },
      },
      // Open first, soonest due first (no due date last), then newest.
      orderBy: [
        { status: 'asc' },
        { dueAt: { sort: 'asc', nulls: 'last' } },
        { createdAt: 'desc' },
      ],
    });

    // Who to tell when it is done: the action owner, else whoever added it.
    const givenByIds = [
      ...new Set(
        rows
          .flatMap((r) => [
            r.ownerId ?? r.createdById,
            ...r.completions.map((c) => c.recordedByUserId),
          ])
          .filter((v): v is string => Boolean(v)),
      ),
    ];
    const users = givenByIds.length
      ? await this.prisma.user.findMany({
          where: { id: { in: givenByIds } },
          select: { id: true, firstName: true, lastName: true },
        })
      : [];
    const names = new Map(
      users.map((u) => [
        u.id,
        [u.firstName, u.lastName].filter(Boolean).join(' ').trim() || null,
      ]),
    );

    const items = rows.map((r) => {
      const mine = r.completions.find((c) => c.employeeId === employeeId);
      const assigned = new Set(r.assignedEmployeeIds);
      return {
        id: r.id,
        title: r.title,
        detail: r.detail,
        checkText: r.checkText,
        dueAt: r.dueAt,
        /** The action as a whole: DONE once everyone assigned has finished (or the office marked it). */
        status: r.status,
        completedAt: r.completedAt,
        /** My own "done", with what I wrote; null until I mark it done. */
        myCompletion: mine
          ? {
              note: mine.note,
              completedAt: mine.completedAt,
              /** The office user who marked it done for me; null when I did. */
              recordedBy: mine.recordedByUserId
                ? (names.get(mine.recordedByUserId) ?? 'Office user')
                : null,
            }
          : null,
        /** How many of the staff assigned to it have marked it done. */
        doneCount: r.completions.filter((c) => assigned.has(c.employeeId))
          .length,
        assignedCount: assigned.size,
        statement: r.statement
          ? {
              code: r.statement.code,
              title: r.statement.title,
              keyQuestion: r.statement.keyQuestion.title,
            }
          : null,
        inspection: { id: r.inspection.id, title: r.inspection.title },
        givenBy: names.get(r.ownerId ?? r.createdById ?? '') ?? null,
      };
    });
    return {
      message: 'My CQC actions',
      data: {
        linked: true,
        // Still to do for me: open, and I have not marked my part done.
        openCount: items.filter(
          (i) => i.status === CqcMockActionStatus.OPEN && !i.myCompletion,
        ).length,
        items,
      },
    };
  }

  @Post(':actionId/done')
  @ApiOperation({ summary: 'Mark one of my actions done, saying what I did' })
  async done(
    @CurrentUser() user: RequestUser,
    @Param('actionId', ParseUUIDPipe) actionId: string,
    @Body() dto: CompleteMyCqcActionDto,
    @Req() req: Request,
  ) {
    const employeeId = await this.employeeId(user);
    if (!employeeId) throw new NotFoundException('Action not found');
    return this.inspections.completeMyAction(
      user,
      employeeId,
      actionId,
      dto.note,
      getRequestAuditMeta(req),
    );
  }
}
