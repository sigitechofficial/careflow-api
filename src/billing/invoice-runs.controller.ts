import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Post,
  Query,
  Req,
  Res,
  UseGuards,
  BadRequestException,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiProduces,
  ApiTags,
} from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { getRequestAuditMeta } from '../common/utils/request-audit-meta.util';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { PermissionsGuard } from '../common/guards/permissions.guard';
import { RecordScopeGuard } from '../common/scope/record-scope.guard';
import { OrganisationScope, RecordScope, ServiceUserScope } from '../common/scope/record-scope.decorator';
import {
  BILLING_ORGANISATION_RECORD_MESSAGE,
  BILLING_ORGANISATION_SCOPE_PERMISSION,
} from '../common/scope/organisation-scope-permissions';

/** RP-40: a cross-person billing view: a branch user names one of their branches (or holds organisation billing scope). */
const BillingBranchList = () =>
  RecordScope({ kind: 'branchList', organisationPermission: BILLING_ORGANISATION_SCOPE_PERMISSION });
import {
  AnyPermission,
  Permissions,
} from '../common/decorators/permissions.decorator';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import type { RequestUser } from '../common/decorators/current-user.decorator';
import { InvoiceRunsService } from './invoice-runs.service';
import {
  ApproveInvoiceRunDto,
  CreateBillingRunDto,
  BillingRunsQueryDto,
} from './dto/billing-runs.dto';
import {
  EmailInvoiceRunDto,
  EmailInvoiceToServiceUserDto,
} from './dto/email-invoice-service-user.dto';

@ApiTags('Billing — Invoice runs')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard, RecordScopeGuard)
// RP-40: an invoice run covers every branch (it has no branch of its own and bills people of all of
// them), so the run itself, its export, calculation, approval, lock, sending and emails are
// organisation-wide: company-wide users or holders of billing.scope.organisation. Branch users get the
// branch-filtered list and their own people's invoices (method rules below).
@OrganisationScope(BILLING_ORGANISATION_SCOPE_PERMISSION, BILLING_ORGANISATION_RECORD_MESSAGE)
@Controller('billing/invoice-runs')
export class InvoiceRunsController {
  constructor(private readonly service: InvoiceRunsService) {}

  @Get('summary')
  @Permissions('billing.invoice_runs.read')
  @BillingBranchList()
  @ApiOperation({ summary: 'Invoice run draft summary for dashboard' })
  summary(@CurrentUser() user: RequestUser, @Query('locationId') locationId?: string) {
    return this.service.getSummary(locationId, user);
  }

  @Get('service-user/:serviceUserId')
  @AnyPermission(
    'billing.invoice_runs.read',
    'service_users.read',
    'service_users.update',
  )
  @ServiceUserScope('serviceUserId')
  @ApiOperation({
    summary: 'Invoice runs and funder totals for one service user',
  })
  forServiceUser(@Param('serviceUserId') serviceUserId: string, @CurrentUser() user: RequestUser) {
    return this.service.getForServiceUser(serviceUserId, user);
  }

  @Get('service-users')
  @Permissions('billing.invoice_runs.read')
  @BillingBranchList()
  @ApiOperation({
    summary:
      'Per-service-user invoice status across periods (sent vs outstanding)',
  })
  serviceUsersOverview(
    @CurrentUser() user: RequestUser,
    @Query('month') month?: string,
    @Query('locationId') locationId?: string,
  ) {
    return this.service.getServiceUserInvoicesOverview({ month, locationId }, user);
  }

  @Get()
  @Permissions('billing.invoice_runs.read')
  @BillingBranchList()
  @ApiOperation({
    summary:
      "List invoice runs. Filtered to a branch (required for a branch-limited user without organisation billing scope), each row shows that branch's share",
  })
  list(@Query() query: BillingRunsQueryDto, @CurrentUser() user: RequestUser) {
    return this.service.list(query, user);
  }

  @Get(':id')
  @Permissions('billing.invoice_runs.read')
  @ApiOperation({ summary: 'Get invoice run with lines' })
  getById(
    @Param('id') id: string,
    @Query('locationId') locationId?: string,
  ) {
    return this.service.getById(id, locationId);
  }

  @Get(':id/export')
  @Permissions('billing.invoice_runs.read')
  @ApiProduces(
    'text/csv',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  )
  @ApiOperation({
    summary:
      'Download invoice run lines as CSV or Excel (?format=csv|xlsx&serviceUserId=&funderId=optional)',
  })
  async export(
    @CurrentUser() user: RequestUser,
    @Param('id') id: string,
    @Query('format') format: string | undefined,
    @Query('serviceUserId') serviceUserId: string | undefined,
    @Query('funderId') funderId: string | undefined,
    @Res() res: Response,
  ) {
    const fmt = format === 'xlsx' ? 'xlsx' : 'csv';
    const { filename, mime, body } = await this.service.exportRun(
      id,
      fmt,
      {
        serviceUserId: serviceUserId?.trim() || undefined,
        ...(funderId?.trim()
          ? {
              funderId:
                funderId.trim() === 'direct' ? null : funderId.trim(),
            }
          : {}),
      },
      user.id,
    );
    res
      .type(mime)
      .setHeader('Content-Disposition', `attachment; filename="${filename}"`)
      .send(body);
  }

  @Post()
  @Permissions('billing.invoice_runs.manage')
  @ApiOperation({ summary: 'Create invoice run draft' })
  create(@CurrentUser() user: RequestUser, @Body() dto: CreateBillingRunDto) {
    return this.service.create(user.id, dto);
  }

  @Delete()
  @Permissions('billing.financial_reset')
  @ApiOperation({ summary: 'Test reset (disabled in production): delete ALL invoice runs' })
  deleteAll() {
    return this.service.deleteAll();
  }

  @Post(':id/calculate')
  @Permissions('billing.invoice_runs.manage')
  @ApiOperation({ summary: 'Calculate invoice lines from approved visits' })
  calculate(@CurrentUser() user: RequestUser, @Param('id') id: string) {
    return this.service.calculate(user.id, id);
  }

  @Post(':id/approve')
  // RP-37: preparers (manage) send the run for approval; approvers (approve) approve it. The
  // maker / checker rule is enforced in ApprovalsService.
  @AnyPermission('billing.invoice_runs.manage', 'billing.invoice_runs.approve')
  @ApiOperation({
    summary:
      'Approve invoice run for locking. Exception lines are taken off the run (their visits go to the next run); a reason is required when there are any.',
  })
  approve(
    @CurrentUser() user: RequestUser,
    @Param('id') id: string,
    @Body() dto: ApproveInvoiceRunDto,
    @Req() req: Request,
  ) {
    return this.service.approve(user, id, dto, getRequestAuditMeta(req));
  }

  @Get(':id/approval')
  @Permissions('billing.invoice_runs.read')
  @ApiOperation({
    summary:
      'RP-37: approval requests for the run (pending first), whether you prepared it, and whether you may approve it',
  })
  approvalState(@CurrentUser() user: RequestUser, @Param('id') id: string) {
    return this.service.approvalState(user, id);
  }

  @Post(':id/lock')
  @Permissions('billing.invoice_runs.manage')
  @ApiOperation({ summary: 'Lock invoice run and mark visits as invoiced' })
  lock(@CurrentUser() user: RequestUser, @Param('id') id: string) {
    return this.service.lock(user.id, id);
  }

  @Post(':id/send')
  @Permissions('billing.invoice_runs.manage')
  @ApiOperation({
    summary:
      'Record a Locked invoice run as sent (status only; emails nothing — use email-invoices to send)',
  })
  send(@CurrentUser() user: RequestUser, @Param('id') id: string) {
    return this.service.markSent(user.id, id);
  }

  @Get(':id/service-user-email-preview')
  @Permissions('billing.invoice_runs.manage')
  @ApiOperation({
    summary: 'Preview recipient emails for sending a service user invoice',
  })
  serviceUserEmailPreview(
    @Param('id') id: string,
    @Query('serviceUserId') serviceUserId: string | undefined,
  ) {
    if (!serviceUserId?.trim()) {
      throw new BadRequestException('serviceUserId is required');
    }
    return this.service.getServiceUserEmailPreview(id, serviceUserId.trim());
  }

  @Get(':id/email-recipients')
  @Permissions('billing.invoice_runs.manage')
  @ApiOperation({
    summary:
      "Who the run's invoices go to: one row per service user and payer, with the email and when it was last sent",
  })
  emailRecipients(@Param('id') id: string) {
    return this.service.getEmailRecipients(id);
  }

  @Post(':id/email-invoices')
  @Permissions('billing.invoice_runs.manage')
  @ApiOperation({
    summary:
      'Email (or resend) the invoices of a Locked or Sent run to all, or the selected, bill-to recipients; each email is audited',
  })
  emailInvoices(
    @CurrentUser() user: RequestUser,
    @Param('id') id: string,
    @Body() dto: EmailInvoiceRunDto,
  ) {
    return this.service.emailInvoices(user.id, id, dto);
  }

  @Post(':id/email-service-user')
  @Permissions('billing.invoice_runs.manage')
  @ApiOperation({
    summary: 'Email a service user invoice (CSV attachment) to a billing contact',
  })
  emailServiceUser(
    @CurrentUser() user: RequestUser,
    @Param('id') id: string,
    @Body() dto: EmailInvoiceToServiceUserDto,
  ) {
    return this.service.emailToServiceUser(user.id, id, dto);
  }
}
