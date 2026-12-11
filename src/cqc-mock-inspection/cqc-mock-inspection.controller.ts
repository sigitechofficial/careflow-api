import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Delete,
  Patch,
  Post,
  Put,
  Query,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiQuery,
  ApiTags,
} from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import type { RequestUser } from '../common/decorators/current-user.decorator';
import {
  AnyPermission,
  Permissions,
} from '../common/decorators/permissions.decorator';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { PermissionsGuard } from '../common/guards/permissions.guard';
import { getRequestAuditMeta } from '../common/utils/request-audit-meta.util';
import { CqcMockInspectionService } from './cqc-mock-inspection.service';
import { CqcMockInspectionSurveysService } from './cqc-mock-inspection-surveys.service';
import { CqcMockInspectionPoliciesService } from './cqc-mock-inspection-policies.service';
import {
  AdoptForTopicDto,
  CompleteCqcMockActionForStaffDto,
  CreateCqcMockActionDto,
  CreateCqcMockInspectionDto,
  ListCqcMockInspectionsQueryDto,
  ScoreStatementDto,
  UndoAdoptForTopicDto,
  UpdateCqcMockActionDto,
  UpdateCqcMockInspectionDto,
  UpdateCqcMockInspectionSettingsDto,
} from './dto/cqc-mock-inspection.dto';

/** A ready-made inspection code from the query (MI-006), or nothing for anything else. */
const templateCodeOf = (v?: string) =>
  v && /^MI-\d{3}$/.test(v) ? v : undefined;

/**
 * Governance → Mock CQC inspection. Read: cqc_mock_inspection.read; start, score, complete,
 * cancel and actions: cqc_mock_inspection.manage.
 */
@ApiTags('Mock CQC inspection')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('cqc-mock-inspections')
export class CqcMockInspectionController {
  constructor(
    private readonly inspections: CqcMockInspectionService,
    private readonly surveys: CqcMockInspectionSurveysService,
    private readonly policies: CqcMockInspectionPoliciesService,
  ) {}

  @Get()
  @Permissions('cqc_mock_inspection.read')
  @ApiOperation({ summary: 'Mock inspections (filters: status, branch)' })
  list(
    @CurrentUser() user: RequestUser,
    @Query() query: ListCqcMockInspectionsQueryDto,
  ) {
    return this.inspections.list(user, query);
  }

  @Post()
  @Permissions('cqc_mock_inspection.manage')
  @ApiOperation({
    summary:
      'Start a mock inspection of a branch or the whole organisation (takes the current evidence)',
  })
  create(
    @CurrentUser() user: RequestUser,
    @Body() dto: CreateCqcMockInspectionDto,
    @Req() req: Request,
  ) {
    return this.inspections.create(user, dto, getRequestAuditMeta(req));
  }

  @Get('statement-policies')
  @Permissions('policies.read')
  @ApiOperation({
    summary:
      'Ready-made policies behind each quality statement (statement code → policies)',
  })
  @ApiQuery({
    name: 'template',
    required: false,
    description:
      "A ready-made inspection's code (MI-006): the policies it chose",
  })
  statementPolicies(@Query('template') template?: string) {
    return this.policies.forTopic(templateCodeOf(template));
  }

  @Post('statement-policies/adopt')
  @Permissions('policies.create')
  @ApiOperation({
    summary:
      'Adopt ready-made policies for an inspection topic (an existing copy is reused); they show as adopted only in that topic',
  })
  adoptStatementPolicies(
    @CurrentUser() user: RequestUser,
    @Body() dto: AdoptForTopicDto,
    @Req() req: Request,
  ) {
    return this.policies.adoptForTopic(
      user,
      templateCodeOf(dto.template),
      dto.ids,
      getRequestAuditMeta(req),
    );
  }

  @Post('statement-policies/undo-adopt')
  @AnyPermission('policies.create', 'policies.archive')
  @ApiOperation({
    summary:
      'Undo adopting a ready-made policy for an inspection topic; says whether another topic still has it',
  })
  undoAdoptStatementPolicy(@Body() dto: UndoAdoptForTopicDto) {
    return this.policies.undoForTopic(templateCodeOf(dto.template), dto.id);
  }

  @Get('statement-surveys')
  @AnyPermission('surveys.read', 'surveys.manage')
  @ApiOperation({
    summary:
      'Ready-made surveys for each quality statement (statement code → surveys)',
  })
  @ApiQuery({
    name: 'template',
    required: false,
    description:
      "A ready-made inspection's code (MI-006): the surveys it chose",
  })
  statementSurveys(@Query('template') template?: string) {
    return this.surveys.forTopic(templateCodeOf(template));
  }

  @Post('statement-surveys/adopt')
  @Permissions('surveys.manage')
  @ApiOperation({
    summary:
      'Adopt ready-made surveys for an inspection topic (an existing template is reused); they show as adopted only in that topic',
  })
  adoptStatementSurveys(
    @CurrentUser() user: RequestUser,
    @Body() dto: AdoptForTopicDto,
    @Req() req: Request,
  ) {
    return this.surveys.adoptForTopic(
      user,
      templateCodeOf(dto.template),
      dto.ids,
      getRequestAuditMeta(req),
    );
  }

  @Post('statement-surveys/undo-adopt')
  @Permissions('surveys.manage')
  @ApiOperation({
    summary:
      'Undo adopting a ready-made survey for an inspection topic; says whether another topic still has it',
  })
  undoAdoptStatementSurvey(@Body() dto: UndoAdoptForTopicDto) {
    return this.surveys.undoForTopic(templateCodeOf(dto.template), dto.id);
  }

  @Get('settings')
  @Permissions('cqc_mock_inspection.read')
  @ApiOperation({
    summary:
      'Settings: points for each check answer and the % a statement needs for each score',
  })
  settings() {
    return this.inspections.settings();
  }

  @Put('settings')
  @Permissions('cqc_mock_inspection.manage')
  @ApiOperation({
    summary: 'Save the settings (used by mock inspections started after this)',
  })
  updateSettings(
    @CurrentUser() user: RequestUser,
    @Body() dto: UpdateCqcMockInspectionSettingsDto,
    @Req() req: Request,
  ) {
    return this.inspections.updateSettings(user, dto, getRequestAuditMeta(req));
  }

  @Get('templates')
  @Permissions('cqc_mock_inspection.read')
  @ApiOperation({
    summary:
      'Ready-made mock inspections: their statements and what to check for each',
  })
  templates() {
    return this.inspections.templates();
  }

  @Get('actions-summary')
  @Permissions('cqc_mock_inspection.read')
  @ApiOperation({
    summary:
      'Open improvement actions (not on cancelled inspections): how many are overdue, due in the next 14 days or undated (branch-scoped, for Home)',
  })
  @ApiQuery({ name: 'locationId', required: false })
  actionsSummary(
    @CurrentUser() user: RequestUser,
    @Query('locationId', new ParseUUIDPipe({ optional: true }))
    locationId?: string,
  ) {
    return this.inspections.actionsSummary(user, locationId);
  }

  @Get(':id')
  @Permissions('cqc_mock_inspection.read')
  @ApiOperation({
    summary:
      'One mock inspection: statements by key question, evidence, scores, ratings and actions',
  })
  get(
    @CurrentUser() user: RequestUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.inspections.get(user, id);
  }

  @Get(':id/comparison')
  @Permissions('cqc_mock_inspection.read')
  @ApiOperation({
    summary:
      'Compared with the previous completed inspection of the same service',
  })
  comparison(
    @CurrentUser() user: RequestUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.inspections.comparison(user, id);
  }

  @Get(':id/export')
  @Permissions('cqc_mock_inspection.read')
  @ApiOperation({
    summary:
      'The inspection report as a PDF (ratings, scores, evidence and actions)',
  })
  async export(
    @CurrentUser() user: RequestUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    // The ready-made policies and surveys behind each statement for the inspection's topic, and which were
    // adopted for that topic (adopting them for another topic does not count here).
    const file = await this.inspections.export(
      user,
      id,
      getRequestAuditMeta(req),
      undefined,
      async (templateCode) => {
        const [policies, surveys] = await Promise.all([
          this.policies.forTopic(templateCode),
          this.surveys.forTopic(templateCode),
        ]);
        return { policies: policies.data, surveys: surveys.data };
      },
    );
    res.setHeader('Content-Type', file.contentType);
    res.setHeader('Content-Disposition', file.disposition);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'no-store');
    res.send(file.buffer);
  }

  @Patch(':id')
  @Permissions('cqc_mock_inspection.manage')
  @ApiOperation({
    summary: 'Change the title, notes or lead reviewer (in progress only)',
  })
  update(
    @CurrentUser() user: RequestUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateCqcMockInspectionDto,
    @Req() req: Request,
  ) {
    return this.inspections.update(user, id, dto, getRequestAuditMeta(req));
  }

  @Patch(':id/statements/:statementId')
  @Permissions('cqc_mock_inspection.manage')
  @ApiOperation({
    summary:
      'Score a quality statement and record strengths, concerns and notes',
  })
  scoreStatement(
    @CurrentUser() user: RequestUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('statementId', ParseUUIDPipe) statementId: string,
    @Body() dto: ScoreStatementDto,
    @Req() req: Request,
  ) {
    return this.inspections.scoreStatement(
      user,
      id,
      statementId,
      dto,
      getRequestAuditMeta(req),
    );
  }

  @Post(':id/refresh-evidence')
  @Permissions('cqc_mock_inspection.manage')
  @ApiOperation({
    summary: 'Take the current evidence again (scores and notes are kept)',
  })
  refreshEvidence(
    @CurrentUser() user: RequestUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Req() req: Request,
  ) {
    return this.inspections.refreshEvidence(user, id, getRequestAuditMeta(req));
  }

  @Post(':id/complete')
  @Permissions('cqc_mock_inspection.manage')
  @ApiOperation({
    summary:
      'Complete the inspection and freeze its ratings (every statement must be scored)',
  })
  complete(
    @CurrentUser() user: RequestUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Req() req: Request,
  ) {
    return this.inspections.complete(user, id, getRequestAuditMeta(req));
  }

  @Post(':id/cancel')
  @Permissions('cqc_mock_inspection.manage')
  @ApiOperation({ summary: 'Cancel an inspection in progress' })
  cancel(
    @CurrentUser() user: RequestUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Req() req: Request,
  ) {
    return this.inspections.cancel(user, id, getRequestAuditMeta(req));
  }

  @Post(':id/actions')
  @Permissions('cqc_mock_inspection.manage')
  @ApiOperation({ summary: 'Add an improvement action' })
  createAction(
    @CurrentUser() user: RequestUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CreateCqcMockActionDto,
    @Req() req: Request,
  ) {
    return this.inspections.createAction(
      user,
      id,
      dto,
      getRequestAuditMeta(req),
    );
  }

  @Patch(':id/actions/:actionId')
  @Permissions('cqc_mock_inspection.manage')
  @ApiOperation({ summary: 'Change an improvement action or mark it done' })
  updateAction(
    @CurrentUser() user: RequestUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('actionId', ParseUUIDPipe) actionId: string,
    @Body() dto: UpdateCqcMockActionDto,
    @Req() req: Request,
  ) {
    return this.inspections.updateAction(
      user,
      id,
      actionId,
      dto,
      getRequestAuditMeta(req),
    );
  }

  @Post(':id/actions/:actionId/completions')
  @Permissions('cqc_mock_inspection.manage')
  @ApiOperation({
    summary:
      'Mark an action done for assigned staff members, with what was done and how you know',
  })
  completeActionForStaff(
    @CurrentUser() user: RequestUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('actionId', ParseUUIDPipe) actionId: string,
    @Body() dto: CompleteCqcMockActionForStaffDto,
    @Req() req: Request,
  ) {
    return this.inspections.completeActionForStaff(
      user,
      id,
      actionId,
      dto.employeeIds,
      dto.note,
      getRequestAuditMeta(req),
    );
  }

  @Delete(':id/actions/:actionId/completions/:employeeId')
  @Permissions('cqc_mock_inspection.manage')
  @ApiOperation({
    summary:
      'Undo a "done" the office recorded for a staff member (never their own)',
  })
  undoStaffCompletion(
    @CurrentUser() user: RequestUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('actionId', ParseUUIDPipe) actionId: string,
    @Param('employeeId', ParseUUIDPipe) employeeId: string,
    @Req() req: Request,
  ) {
    return this.inspections.undoStaffCompletion(
      user,
      id,
      actionId,
      employeeId,
      getRequestAuditMeta(req),
    );
  }

  @Delete(':id/actions/:actionId')
  @Permissions('cqc_mock_inspection.manage')
  @ApiOperation({
    summary: 'Delete an improvement action (kept in the audit log)',
  })
  deleteAction(
    @CurrentUser() user: RequestUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('actionId', ParseUUIDPipe) actionId: string,
    @Req() req: Request,
  ) {
    return this.inspections.deleteAction(
      user,
      id,
      actionId,
      getRequestAuditMeta(req),
    );
  }
}
