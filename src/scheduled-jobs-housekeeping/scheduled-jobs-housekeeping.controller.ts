import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { PermissionsGuard } from '../common/guards/permissions.guard';
import { Permissions } from '../common/decorators/permissions.decorator';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import type { RequestUser } from '../common/decorators/current-user.decorator';
import { getRequestAuditMeta } from '../common/utils/request-audit-meta.util';
import { ScheduledJobsHousekeepingService } from './scheduled-jobs-housekeeping.service';
import { HousekeepingQueryDto } from './dto/housekeeping-query.dto';
import { CompleteJobDto } from './dto/complete-job.dto';
import {
  CancelJobDto,
  CancellationPolicyQueryDto,
  ChangeCancellationBillingDto,
} from './dto/cancel-job.dto';
import { ReinstateJobDto } from './dto/reinstate-job.dto';
import { ResetJobDeliveryDto } from './dto/reset-job-delivery.dto';
import { VISIT_CONSENT_VOID_PERMISSION, VISIT_RESET_PERMISSION } from '../organisation-general-settings/visit-reset-settings.util';
import { ResetJobTaskDto, VoidCareConsentDto } from './dto/reset-job-task.dto';
import { SaveVisitJobTasksDto } from './dto/save-visit-job-tasks.dto';
import {
  VISIT_CANCELLATION_REASONS,
  VISIT_CHARGE_DECISION_OPTIONS,
} from './visit-cancellation-reason.util';

@ApiTags('Scheduled Jobs Housekeeping')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('scheduled-jobs-housekeeping')
export class ScheduledJobsHousekeepingController {
  constructor(private readonly service: ScheduledJobsHousekeepingService) {}

  @Get('jobs-not-started')
  @Permissions('scheduled_jobs_housekeeping.read')
  @ApiOperation({ summary: 'Jobs past start time that have not started' })
  jobsNotStarted(
    @CurrentUser() user: RequestUser,
    @Query() query: HousekeepingQueryDto,
    @Req() req: Request,
  ) {
    return this.service.jobsNotStarted(user, query, getRequestAuditMeta(req));
  }

  @Get('jobs-needing-attention')
  @Permissions('scheduled_jobs_housekeeping.read')
  @ApiOperation({ summary: 'Jobs needing allocation or status attention' })
  jobsNeedingAttention(
    @CurrentUser() user: RequestUser,
    @Query() query: HousekeepingQueryDto,
    @Req() req: Request,
  ) {
    return this.service.jobsNeedingAttention(user, query, getRequestAuditMeta(req));
  }

  @Get('day-jobs')
  @Permissions('scheduled_jobs_housekeeping.read')
  @ApiOperation({ summary: 'All jobs for a selected day' })
  dayJobs(
    @CurrentUser() user: RequestUser,
    @Query() query: HousekeepingQueryDto,
    @Req() req: Request,
  ) {
    return this.service.dayJobs(user, query, getRequestAuditMeta(req));
  }

  @Get('jobs/:id/care-plan-delivery-tasks')
  @Permissions('scheduled_jobs_housekeeping.read')
  @ApiOperation({ summary: 'Care plan delivery tasks for completing a scheduled job visit' })
  carePlanDeliveryTasks(
    @CurrentUser() user: RequestUser,
    @Param('id') id: string,
    @Req() req: Request,
    @Query('formIds') formIds?: string,
  ) {
    const parsedFormIds = formIds
      ? formIds
          .split(',')
          .map((entry) => entry.trim())
          .filter(Boolean)
      : undefined;
    return this.service.getCarePlanDeliveryTasks(
      user,
      id,
      parsedFormIds?.length ? { formIds: parsedFormIds } : undefined,
      getRequestAuditMeta(req),
    );
  }

  @Get('jobs/:id/visit-tasks')
  @Permissions('scheduled_jobs_housekeeping.read')
  @ApiOperation({ summary: 'Visit tasks assigned to this job for the linked medication round' })
  visitJobTasks(
    @CurrentUser() user: RequestUser,
    @Param('id') id: string,
    @Req() req: Request,
  ) {
    return this.service.getVisitJobTasks(user, id, getRequestAuditMeta(req));
  }

  @Get('jobs/:id/visit-observations')
  @Permissions('scheduled_jobs_housekeeping.read')
  @ApiOperation({
    summary:
      'Visit observations catalog for admin workspace (same catalog as carer details /observations)',
  })
  visitJobObservations(
    @CurrentUser() user: RequestUser,
    @Param('id') id: string,
  ) {
    return this.service.getVisitObservations(user, id);
  }

  @Get('jobs/:id/visit-purpose')
  @Permissions('scheduled_jobs_housekeeping.read')
  @ApiOperation({ summary: 'What this visit is for, from the visit plan (regular visit note or extra visit reason)' })
  visitPurpose(@CurrentUser() user: RequestUser, @Param('id') id: string) {
    return this.service.getVisitPurpose(user, id);
  }

  @Get('jobs/:id/previous-visit-notes')
  @Permissions('scheduled_jobs_housekeeping.read')
  @ApiOperation({ summary: "Notes, handover and concerns from this person's last visit before this one" })
  previousVisitNotes(@CurrentUser() user: RequestUser, @Param('id') id: string) {
    return this.service.getPreviousVisitNotes(user, id);
  }

  @Get('jobs/:id/timeline')
  @Permissions('scheduled_jobs_housekeeping.read')
  @ApiOperation({
    summary: 'Visit activity timeline (Log tab) — same events the carer app shows',
  })
  visitJobTimeline(@CurrentUser() user: RequestUser, @Param('id') id: string) {
    return this.service.getVisitTimeline(user, id);
  }

  @Get('jobs/:id/voice-notes')
  @Permissions('scheduled_jobs_housekeeping.read')
  @ApiOperation({
    summary: 'Carer voice notes on this visit, grouped by the record they belong to',
  })
  visitJobVoiceNotes(@CurrentUser() user: RequestUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.service.getVisitVoiceNotes(user, id);
  }

  @Get('jobs/:id/voice-notes/:voiceNoteId/file')
  @Permissions('scheduled_jobs_housekeeping.read')
  @ApiOperation({
    summary: 'Stream a carer voice note (authenticated; supports Range for seeking)',
  })
  async visitJobVoiceNoteFile(
    @CurrentUser() user: RequestUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('voiceNoteId', ParseUUIDPipe) voiceNoteId: string,
    @Res() res: Response,
  ) {
    const file = await this.service.getVoiceNoteFile(user, id, voiceNoteId);
    res.setHeader('Content-Type', file.mimeType);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('Content-Disposition', `inline; filename="${file.fileName}"`);
    return res.sendFile(file.absolutePath);
  }

  @Patch('jobs/:id/visit-tasks')
  @Permissions('scheduled_jobs_housekeeping.complete')
  @ApiOperation({ summary: 'Save visit task completion checkboxes for a scheduled job' })
  saveVisitJobTasks(
    @CurrentUser() user: RequestUser,
    @Param('id') id: string,
    @Body() dto: SaveVisitJobTasksDto,
    @Req() req: Request,
  ) {
    return this.service.saveVisitJobTasks(user, id, dto, getRequestAuditMeta(req));
  }

  @Patch('jobs/:id/complete')
  @Permissions('scheduled_jobs_housekeeping.complete')
  @ApiOperation({ summary: 'Mark scheduled job and visits as completed' })
  complete(
    @CurrentUser() user: RequestUser,
    @Param('id') id: string,
    @Body() dto: CompleteJobDto,
    @Req() req: Request,
  ) {
    return this.service.completeJob(user, id, dto, getRequestAuditMeta(req));
  }

  @Get('cancellation-options')
  @Permissions('scheduled_jobs_housekeeping.read')
  @ApiOperation({ summary: 'Reason codes and charge options for visit cancellation' })
  cancellationOptions() {
    return {
      data: {
        reasons: VISIT_CANCELLATION_REASONS,
        chargeDecisions: VISIT_CHARGE_DECISION_OPTIONS,
      },
    };
  }

  @Get('jobs/:id/cancellation-policy')
  @Permissions('scheduled_jobs_housekeeping.cancel')
  @ApiOperation({ summary: 'What the Job Cancellation rules suggest for cancelling this visit (read only)' })
  cancellationPolicy(
    @CurrentUser() user: RequestUser,
    @Param('id') id: string,
    @Query() query: CancellationPolicyQueryDto,
  ) {
    return this.service.cancellationPolicyPreview(user, id, query.reasonCode);
  }

  @Patch('jobs/:id/cancel')
  @Permissions('scheduled_jobs_housekeeping.cancel')
  @ApiOperation({ summary: 'Cancel or call off a scheduled job with CQC-compliant record' })
  cancel(
    @CurrentUser() user: RequestUser,
    @Param('id') id: string,
    @Body() dto: CancelJobDto,
    @Req() req: Request,
  ) {
    return this.service.cancelJob(user, id, dto, getRequestAuditMeta(req));
  }

  @Patch('jobs/:id/cancellation/billing')
  @Permissions('billing.invoice_runs.manage')
  @ApiOperation({ summary: 'Change the billing decision of a cancelled visit (finance)' })
  changeCancellationBilling(
    @CurrentUser() user: RequestUser,
    @Param('id') id: string,
    @Body() dto: ChangeCancellationBillingDto,
    @Req() req: Request,
  ) {
    return this.service.changeCancellationBilling(user, id, dto, getRequestAuditMeta(req));
  }

  @Patch('jobs/:id/reinstate')
  @Permissions('scheduled_jobs_housekeeping.cancel')
  @ApiOperation({ summary: 'Reinstate a cancelled or called-off job on the rota' })
  reinstate(
    @CurrentUser() user: RequestUser,
    @Param('id') id: string,
    @Body() dto: ReinstateJobDto,
    @Req() req: Request,
  ) {
    return this.service.reinstateJob(user, id, dto, getRequestAuditMeta(req));
  }

  @Get('jobs/:id/reset-delivery/preview')
  @Permissions(VISIT_RESET_PERMISSION)
  @ApiOperation({
    summary: 'JRY-183: what "Reset to planned" would supersede and keep, and what blocks it',
    description:
      'Lists the earlier delivery rows that would be kept and marked superseded, what a reset never changes (SOS / welfare ' +
      'alerts, MAR, observations, body maps), the hard holds (pay or charge in a run, paid, charge-locked, invoiced) and the ' +
      'blocks a manager may override (Settings > Dom Care switch and window, an open SOS / welfare alert).',
  })
  resetDeliveryPreview(@CurrentUser() user: RequestUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.service.resetJobDeliveryPreview(user, id);
  }

  @Post('jobs/:id/reset-delivery')
  @Permissions(VISIT_RESET_PERMISSION)
  @ApiOperation({
    summary: 'JRY-183: reset a visit to planned, keeping the earlier delivery as superseded evidence',
    description:
      'Manager action (scheduling.visit.reset). Nothing is deleted: the earlier delivery is kept, marked superseded and ' +
      'shown in the visit history; the visit can be delivered again. Needs a reason (20+ characters). While Settings > ' +
      'Dom Care has visit reset off, the visit is outside the window, or an SOS / welfare alert is open, only ' +
      'scheduling.visit.reset.override with an override reason can go ahead. Visits whose pay or charge is in a run, ' +
      'paid, charge-locked or invoiced can never be reset.',
  })
  resetDelivery(
    @CurrentUser() user: RequestUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ResetJobDeliveryDto,
    @Req() req: Request,
  ) {
    return this.service.resetJobDelivery(user, id, dto, getRequestAuditMeta(req));
  }

  @Get('jobs/:id/tasks/:assignmentId/reset/preview')
  @Permissions(VISIT_RESET_PERMISSION)
  @ApiOperation({
    summary: 'RP-93: what resetting one visit task would supersede, and what holds or blocks it',
  })
  resetTaskPreview(
    @CurrentUser() user: RequestUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('assignmentId') assignmentId: string,
  ) {
    return this.service.resetJobTaskPreview(user, id, assignmentId);
  }

  @Post('jobs/:id/tasks/:assignmentId/reset')
  @Permissions(VISIT_RESET_PERMISSION)
  @ApiOperation({
    summary: 'RP-93: reset one visit task so the carer records it again, keeping the earlier record as superseded evidence',
    description:
      'Manager action (scheduling.visit.reset). Nothing is deleted: the task completion and its visit log entries are kept ' +
      'and marked superseded. Never changes MAR, observations or body maps: while one recorded on this visit hangs on the ' +
      'task, the reset is held until it is corrected through its own flow. Needs a reason (20+ characters); while Settings > ' +
      'Dom Care has visit reset off or the visit is outside the window, only scheduling.visit.reset.override with an ' +
      'override reason can go ahead.',
  })
  resetTask(
    @CurrentUser() user: RequestUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('assignmentId') assignmentId: string,
    @Body() dto: ResetJobTaskDto,
    @Req() req: Request,
  ) {
    return this.service.resetJobTask(user, id, assignmentId, dto, getRequestAuditMeta(req));
  }

  @Get('jobs/:id/care-consents/void/preview')
  @Permissions(VISIT_CONSENT_VOID_PERMISSION)
  @ApiOperation({ summary: 'RP-94: the consent-to-care record a void would set aside, and what holds or blocks it' })
  voidCareConsentPreview(@CurrentUser() user: RequestUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.service.voidCareConsentPreview(user, id);
  }

  @Post('jobs/:id/care-consents/void')
  @Permissions(VISIT_CONSENT_VOID_PERMISSION)
  @ApiOperation({
    summary: 'RP-94: void a visit’s consent-to-care record so the lead carer records consent again',
    description:
      'Manager action (scheduling.visit.consent.void). The record is kept with who voided it, when and why, and never ' +
      'changes again. Not the person withdrawing consent (the carer records that as declined). Needs a reason (20+ ' +
      'characters); while Settings > Dom Care has visit reset off or the visit is outside the window, only ' +
      'scheduling.visit.reset.override with an override reason can go ahead.',
  })
  voidCareConsent(
    @CurrentUser() user: RequestUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: VoidCareConsentDto,
    @Req() req: Request,
  ) {
    return this.service.voidCareConsent(user, id, dto, getRequestAuditMeta(req));
  }
}
