import { EcmFollowUpService } from './ecm-follow-up.service';
import {
  Body,
  Controller,
  Get,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { PermissionsGuard } from '../common/guards/permissions.guard';
import {
  Permissions,
  AnyPermission,
} from '../common/decorators/permissions.decorator';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import type { RequestUser } from '../common/decorators/current-user.decorator';
import { EcmVisitsService } from './ecm-visits.service';
import { EcmEvaluationService } from './ecm-evaluation.service';
import { EcmExceptionsService } from './ecm-exceptions.service';
import { EcmLiveDashboardQueryDto } from './dto/ecm-live-dashboard.dto';
import {
  EcmServiceUserVisitCountsQueryDto,
  EcmServiceUserVisitPageQueryDto,
  EcmTimesheetQueryDto,
  EcmVisitsTableQueryDto,
} from './dto/ecm-visits-table.dto';
import {
  AcknowledgeEcmExceptionDto,
  AllowVisitContinueDto,
  AuthoriseCheckInMethodGrantDto,
  CloseEcmExceptionDto,
  CloseSosEcmExceptionDto,
  DecideCheckInMethodGrantDto,
  ResolveEcmExceptionDto,
  AddEcmFollowUpDto,
} from './dto/ecm-exception.dto';
import { VisitAreaLockService } from './visit-area-lock.service';
import { VisitCheckInMethodGrantService } from './visit-check-in-method-grant.service';
import {
  CreateNotificationEvidenceDto,
  ManualAttendanceDto,
  MissedTriageDto,
} from './dto/ecm-manual-ops.dto';
import { ECM_REASON_CODES } from './ecm-reason-codes';
import { EcmScheduleVersionService } from './ecm-schedule-version.service';
import { EcmManualAttendanceService } from './ecm-manual-attendance.service';
import { EcmNotificationEvidenceService } from './ecm-notification-evidence.service';
import { EcmReportsService } from './ecm-reports.service';
import { EcmGraphAnalyticsService } from './ecm-graph-analytics.service';
import { EcmHealthService } from './ecm-health.service';
import { EcmAuditService } from './ecm-audit.service';
import { EcmMissedTriageService } from './ecm-missed-triage.service';
import { EcmThresholdLookupsService } from './ecm-threshold-lookups.service';
import { UpdateEcmThresholdLookupDto } from './dto/update-ecm-threshold-lookup.dto';

/** A planned-day query value (YYYY-MM-DD). */
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

@ApiTags('ECM')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('ecm')
export class EcmVisitsController {
  constructor(
    private readonly visits: EcmVisitsService,
    private readonly evaluation: EcmEvaluationService,
    private readonly exceptions: EcmExceptionsService,
    private readonly scheduleVersions: EcmScheduleVersionService,
    private readonly manualAttendance: EcmManualAttendanceService,
    private readonly notifications: EcmNotificationEvidenceService,
    private readonly reports: EcmReportsService,
    private readonly graphAnalytics: EcmGraphAnalyticsService,
    private readonly health: EcmHealthService,
    private readonly audit: EcmAuditService,
    private readonly missedTriage: EcmMissedTriageService,
    private readonly thresholdLookups: EcmThresholdLookupsService,
    private readonly areaLocks: VisitAreaLockService,
    private readonly checkInMethodGrants: VisitCheckInMethodGrantService,
    private readonly followUps: EcmFollowUpService,
  ) {}

  @Get('health')
  @AnyPermission('ecm.read', 'ecm.monitor')
  @ApiOperation({ summary: 'ECM monitoring health (GAP6) — quiet ≠ healthy' })
  getHealth() {
    return this.health.getHealth();
  }

  @Get('threshold-lookups')
  @AnyPermission(
    'ecm.read',
    'ecm.monitor',
    'ecm.settings.manage',
    'lookups.read',
    'lookups.manage',
  )
  @ApiOperation({
    summary:
      'ECM categorization threshold lookups (Due now, Late, Missed, geofence, …)',
  })
  async listThresholdLookups() {
    return { data: await this.thresholdLookups.list() };
  }

  @Patch('threshold-lookups/:id')
  @AnyPermission('ecm.settings.manage', 'lookups.manage')
  @ApiOperation({ summary: 'Update an ECM threshold lookup value' })
  async updateThresholdLookup(
    @Param('id') id: string,
    @Body() dto: UpdateEcmThresholdLookupDto,
  ) {
    return { data: await this.thresholdLookups.update(id, dto.valueInt) };
  }

  @Get('reports/graph-dashboard')
  @AnyPermission('ecm.read', 'ecm.monitor', 'ecm.reports.export')
  @ApiOperation({
    summary:
      'Graph-first ECM analytics aggregates (first-8 charts + drill-down visits)',
  })
  graphDashboard(
    @CurrentUser() user: RequestUser,
    @Query('dateFrom') dateFrom?: string,
    @Query('dateTo') dateTo?: string,
    @Query('scheduleAreaId') scheduleAreaId?: string,
    @Query('locationId') locationId?: string,
  ) {
    return this.graphAnalytics.graphDashboard(
      {
        dateFrom,
        dateTo,
        scheduleAreaId,
        locationId,
      },
      user,
    );
  }

  @Get('reports/daily-operations')
  @AnyPermission('ecm.read', 'ecm.monitor', 'ecm.reports.export')
  @ApiOperation({
    summary: 'Daily ECM operations report with KPI numerator/denominator',
  })
  dailyOps(
    @CurrentUser() user: RequestUser,
    @Query('date') date?: string,
    @Query('dateFrom') dateFrom?: string,
    @Query('dateTo') dateTo?: string,
    @Query('scheduleAreaId') scheduleAreaId?: string,
    @Query('locationId') locationId?: string,
    @Query('serviceUserId') serviceUserId?: string,
    @Query('criticality') criticality?: string,
  ) {
    const from = dateFrom ?? date;
    return this.reports.dailyOperations(
      {
        dateFrom: from,
        dateTo: dateTo ?? from,
        scheduleAreaId,
        locationId,
        serviceUserId,
        criticality,
      },
      user,
    );
  }

  @Get('reports/compliance')
  @AnyPermission('ecm.read', 'ecm.reports.export')
  @ApiOperation({
    summary: 'ECM compliance report with confidence integrity metrics',
  })
  compliance(
    @CurrentUser() user: RequestUser,
    @Query('date') date?: string,
    @Query('dateFrom') dateFrom?: string,
    @Query('dateTo') dateTo?: string,
    @Query('scheduleAreaId') scheduleAreaId?: string,
    @Query('locationId') locationId?: string,
    @Query('serviceUserId') serviceUserId?: string,
  ) {
    const from = dateFrom ?? date;
    return this.reports.compliance(
      {
        dateFrom: from,
        dateTo: dateTo ?? from,
        scheduleAreaId,
        locationId,
        serviceUserId,
      },
      user,
    );
  }

  @Get('visits/live-dashboard')
  @AnyPermission('ecm.read', 'ecm.monitor')
  @ApiOperation({ summary: 'Live ECM monitoring dashboard' })
  liveDashboard(
    @CurrentUser() user: RequestUser,
    @Query() query: EcmLiveDashboardQueryDto,
  ) {
    return this.visits.getLiveDashboard(query, user);
  }

  @Get('visits/table')
  @AnyPermission('ecm.read', 'ecm.monitor')
  @ApiOperation({
    summary: 'ECM visit rows for one service user or employee (read-only)',
  })
  visitsTable(
    @CurrentUser() user: RequestUser,
    @Query() query: EcmVisitsTableQueryDto,
  ) {
    return this.visits.getVisitsTable(query, user);
  }

  @Get('visits/timesheet')
  @AnyPermission('ecm.read', 'ecm.monitor')
  @ApiOperation({
    summary:
      'Timesheets: every employee visit at the chosen branches for a period, one page, with card and per-employee counts',
  })
  timesheet(@CurrentUser() user: RequestUser, @Query() query: EcmTimesheetQueryDto) {
    return this.visits.getTimesheet(query, user);
  }

  @Get('visits/service-user/counts')
  @AnyPermission('ecm.read', 'ecm.monitor')
  @ApiOperation({
    summary:
      'SU Visits tab: All / Completed / Upcoming / In progress / Past counts (read-only)',
  })
  serviceUserVisitCounts(
    @CurrentUser() user: RequestUser,
    @Query() query: EcmServiceUserVisitCountsQueryDto,
  ) {
    return this.visits.getServiceUserVisitCounts(query, user);
  }

  @Get('visits/service-user')
  @AnyPermission('ecm.read', 'ecm.monitor')
  @ApiOperation({
    summary:
      'SU Visits tab: one page of ECM visit rows, newest first (read-only)',
  })
  serviceUserVisitPage(
    @CurrentUser() user: RequestUser,
    @Query() query: EcmServiceUserVisitPageQueryDto,
  ) {
    return this.visits.getServiceUserVisitPage(query, user);
  }

  @Get('visits/:jobId/schedule-history')
  @AnyPermission('ecm.read', 'ecm.monitor')
  @ApiOperation({
    summary: 'Original vs revised schedule version history (GAP1)',
  })
  async scheduleHistory(
    @CurrentUser() user: RequestUser,
    @Param('jobId') jobId: string,
  ) {
    await this.visits.assertJobAccessible(user, jobId);
    return this.scheduleVersions.listForJob(jobId);
  }

  @Get('visits/:jobId/audit')
  @AnyPermission('ecm.read', 'ecm.monitor')
  @ApiOperation({ summary: 'Immutable ECM audit trail for a visit' })
  async auditTrail(
    @CurrentUser() user: RequestUser,
    @Param('jobId') jobId: string,
  ) {
    await this.visits.assertJobAccessible(user, jobId);
    return this.audit.listForJob(jobId);
  }

  @Get('visits/:jobId/sos')
  @AnyPermission('ecm.read', 'ecm.monitor', 'ecm.exceptions.manage')
  @ApiOperation({
    summary: 'Carer SOS alerts for a visit, including closed outcomes',
  })
  async listVisitSos(
    @CurrentUser() user: RequestUser,
    @Param('jobId') jobId: string,
  ) {
    await this.visits.assertJobAccessible(user, jobId);
    return this.exceptions.listSosForVisit(jobId);
  }

  @Get('visits/:jobId/notifications')
  @AnyPermission('ecm.read', 'ecm.monitor', 'ecm.exceptions.manage')
  @ApiOperation({ summary: 'SU/family notification evidence for a visit' })
  async listNotifications(
    @CurrentUser() user: RequestUser,
    @Param('jobId') jobId: string,
  ) {
    await this.visits.assertJobAccessible(user, jobId);
    return this.notifications.listForJob(jobId);
  }

  @Post('visits/:jobId/notifications')
  @Permissions('ecm.exceptions.manage')
  @ApiOperation({
    summary: 'Record SU/family contact evidence (never a boolean flag)',
  })
  createNotification(
    @Param('jobId') jobId: string,
    @CurrentUser() user: RequestUser,
    @Body() dto: CreateNotificationEvidenceDto,
  ) {
    return this.visits.assertJobAccessible(user, jobId).then(() =>
      this.notifications.create({
        scheduledJobId: jobId,
        contactedByUserId: user.id,
        ...dto,
      }),
    );
  }

  @Post('visits/:jobId/manual-attendance')
  @Permissions('ecm.attendance.amend')
  @ApiOperation({ summary: 'Office manual check-in/out (append-only)' })
  recordManualAttendance(
    @Param('jobId') jobId: string,
    @CurrentUser() user: RequestUser,
    @Body() dto: ManualAttendanceDto,
  ) {
    return this.visits.assertJobAccessible(user, jobId).then(() =>
      this.manualAttendance.recordManual({
        scheduledJobId: jobId,
        employeeId: dto.employeeId,
        eventType: dto.eventType,
        occurredAt: dto.occurredAt,
        reasonCode: dto.reasonCode,
        note: dto.note,
        overrideGeofence: dto.overrideGeofence,
        approvedByUserId: user.id,
      }),
    );
  }

  @Post('visits/:jobId/amend-attendance')
  @Permissions('ecm.attendance.amend')
  @ApiOperation({
    summary: 'Amend attendance with reason; original events preserved',
  })
  amendAttendance(
    @Param('jobId') jobId: string,
    @CurrentUser() user: RequestUser,
    @Body() dto: ManualAttendanceDto,
  ) {
    return this.visits.assertJobAccessible(user, jobId).then(() =>
      this.manualAttendance.amendAttendance({
        scheduledJobId: jobId,
        employeeId: dto.employeeId,
        eventType: dto.eventType,
        occurredAt: dto.occurredAt,
        reasonCode: dto.reasonCode,
        note: dto.note,
        overrideGeofence: dto.overrideGeofence,
        originalEventId: dto.originalEventId,
        approvedByUserId: user.id,
      }),
    );
  }

  @Post('visits/:jobId/allow-continue')
  @Permissions('ecm.exceptions.manage')
  @ApiOperation({
    summary: 'Allow carer to continue after a mid-visit left-area lock',
    description:
      'Required reason from Settings → Left-area allow reasons. Unlocks employee-app writes; GET visit details returns operationsLocked false.',
  })
  allowContinue(
    @Param('jobId') jobId: string,
    @CurrentUser() user: RequestUser,
    @Body() dto: AllowVisitContinueDto,
  ) {
    return this.areaLocks.allowContinue(jobId, user.id, {
      reasonId: dto.reasonId,
      note: dto.note,
    });
  }

  @Post('visits/:jobId/check-in-method-grants/:grantId/authorise')
  @Permissions('ecm.exceptions.manage')
  @ApiOperation({
    summary: 'Authorise Manual check-in for the requesting carer on this visit',
    description:
      'Does not change organisation check-in settings. Grant is for this employee, this job, this operational day only.',
  })
  authoriseCheckInMethodGrant(
    @Param('jobId') jobId: string,
    @Param('grantId') grantId: string,
    @CurrentUser() user: RequestUser,
    @Body() dto: AuthoriseCheckInMethodGrantDto,
  ) {
    return this.visits.assertJobAccessible(user, jobId).then(() =>
      this.checkInMethodGrants.authorise(jobId, grantId, user.id, {
        reasonId: dto.reasonId,
        note: dto.note,
      }),
    );
  }

  @Post('visits/:jobId/check-in-method-grants/:grantId/reject')
  @Permissions('ecm.exceptions.manage')
  @ApiOperation({
    summary: 'Reject a carer outside-area Manual check-in request',
    description: 'Carer stays GPS-only and may request again.',
  })
  rejectCheckInMethodGrant(
    @Param('jobId') jobId: string,
    @Param('grantId') grantId: string,
    @CurrentUser() user: RequestUser,
    @Body() dto: DecideCheckInMethodGrantDto,
  ) {
    return this.visits.assertJobAccessible(user, jobId).then(() =>
      this.checkInMethodGrants.reject(jobId, grantId, user.id, {
        reasonCode: dto.reasonCode,
        note: dto.note,
      }),
    );
  }

  @Patch('visits/:jobId/missed-triage')
  @Permissions('ecm.exceptions.manage')
  @ApiOperation({
    summary:
      'Missed-visit triage: potential → confirmed / false alert / disputed',
  })
  missedTriageAction(
    @Param('jobId') jobId: string,
    @CurrentUser() user: RequestUser,
    @Body() dto: MissedTriageDto,
  ) {
    return this.visits
      .assertJobAccessible(user, jobId)
      .then(() =>
        this.missedTriage.applyTriage(jobId, user.id, dto.outcome, dto.note),
      );
  }

  @Get('visits/:jobId')
  @AnyPermission('ecm.read', 'ecm.monitor')
  @ApiOperation({ summary: 'ECM visit detail' })
  visitDetail(@CurrentUser() user: RequestUser, @Param('jobId') jobId: string) {
    return this.visits.getVisitDetail(jobId, undefined, user);
  }

  @Post('visits/:jobId/evaluate')
  @Permissions('ecm.monitor')
  @ApiOperation({ summary: 'Force re-evaluate ECM timing for a scheduled job' })
  async reevaluate(
    @CurrentUser() user: RequestUser,
    @Param('jobId') jobId: string,
  ) {
    await this.visits.assertJobAccessible(user, jobId);
    const result = await this.evaluation.evaluateJob(jobId);
    return {
      data: {
        evaluationId: result.evaluation.id,
        lifecycleStatus: result.evaluation.lifecycleStatus,
        arrivalClassification: result.evaluation.arrivalClassification,
        timingSummary: result.timing.timingSummary,
        appliedSettingsLevel: result.resolved.appliedSettingsLevel,
      },
    };
  }

  @Get('exceptions')
  @AnyPermission('ecm.read', 'ecm.monitor', 'ecm.exceptions.manage')
  @ApiOperation({ summary: 'Open ECM exception queue' })
  listExceptions(
    @Query('limit') limit?: string,
    @Query('serviceUserId') serviceUserId?: string,
    @Query('locationId') locationId?: string,
  ) {
    return this.exceptions.listOpen(
      limit ? Number(limit) : 50,
      serviceUserId?.trim() || undefined,
      locationId?.trim() || undefined,
    );
  }

  @Get('exception-queue')
  @AnyPermission('ecm.read', 'ecm.monitor', 'ecm.exceptions.manage')
  @ApiOperation({
    summary: 'Open ECM alerts grouped by visit, paged per visit (A3)',
    description:
      'One item per visit with every open alert on it (tags, counts, most urgent first). Visits are ordered by their most urgent alert, then response overdue, then newest.',
  })
  listExceptionQueue(
    @Query('page') page?: string,
    @Query('limit') limit?: string,
    @Query('serviceUserId') serviceUserId?: string,
    @Query('locationId') locationId?: string,
    @Query('dateFrom') dateFrom?: string,
    @Query('dateTo') dateTo?: string,
    @Query('tag') tag?: string,
    @Query('focusJobId') focusJobId?: string,
  ) {
    return this.exceptions.listQueueByVisit({
      tag: tag?.trim() || undefined,
      focusJobId: focusJobId?.trim() || undefined,
      dateFrom: ISO_DAY.test(dateFrom ?? '') ? dateFrom : undefined,
      dateTo: ISO_DAY.test(dateTo ?? '') ? dateTo : undefined,
      page: page ? Number(page) : undefined,
      limit: limit ? Number(limit) : undefined,
      serviceUserId: serviceUserId?.trim() || undefined,
      locationId: locationId?.trim() || undefined,
    });
  }

  @Patch('exceptions/:id/acknowledge')
  @Permissions('ecm.exceptions.manage')
  @ApiOperation({ summary: 'Acknowledge an ECM exception' })
  acknowledge(
    @Param('id') id: string,
    @CurrentUser() user: RequestUser,
    @Body() dto: AcknowledgeEcmExceptionDto,
  ) {
    return this.exceptions.acknowledge(id, user.id, dto.note);
  }

  @Patch('exceptions/:id/resolve')
  @Permissions('ecm.exceptions.manage')
  @ApiOperation({ summary: 'Resolve an ECM exception with reason code' })
  resolve(
    @Param('id') id: string,
    @CurrentUser() user: RequestUser,
    @Body() dto: ResolveEcmExceptionDto,
  ) {
    return this.exceptions.resolve(id, user.id, dto.reasonCode, dto.note);
  }

  @Get('exceptions/:id/follow-ups')
  @AnyPermission('ecm.read', 'ecm.monitor', 'ecm.exceptions.manage')
  @ApiOperation({ summary: 'Follow-up steps logged on an alert, and the steps that can be logged (RC1)' })
  listFollowUps(@Param('id') id: string) {
    return this.followUps.list(id);
  }

  @Post('exceptions/:id/follow-ups')
  @Permissions('ecm.exceptions.manage')
  @ApiOperation({ summary: 'Log a follow-up step on an "Unable to start" alert (RC1)' })
  addFollowUp(
    @Param('id') id: string,
    @CurrentUser() user: RequestUser,
    @Body() dto: AddEcmFollowUpDto,
  ) {
    return this.followUps.add(id, user.id, dto);
  }

  @Patch('exceptions/:id/close')
  @Permissions('ecm.exceptions.manage')
  @ApiOperation({ summary: 'Close a resolved ECM exception' })
  close(
    @Param('id') id: string,
    @CurrentUser() user: RequestUser,
    @Body() dto: CloseEcmExceptionDto,
  ) {
    return this.exceptions.close(id, user.id, dto.note);
  }

  @Patch('exceptions/:id/close-sos')
  @Permissions('ecm.exceptions.manage')
  @ApiOperation({ summary: 'Close an acknowledged carer SOS with an outcome' })
  closeSos(
    @Param('id') id: string,
    @CurrentUser() user: RequestUser,
    @Body() dto: CloseSosEcmExceptionDto,
  ) {
    return this.exceptions.closeSos(
      id,
      user.id,
      dto.actionCode,
      dto.outcomeCode,
      dto.note,
      dto.actionNote,
    );
  }

  @Get('reason-codes')
  @AnyPermission('ecm.read', 'ecm.monitor', 'ecm.exceptions.manage')
  @ApiOperation({ summary: 'Structured ECM reason-code catalog' })
  reasonCodes() {
    return { data: ECM_REASON_CODES };
  }
}
