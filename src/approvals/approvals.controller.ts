import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Put, Query, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { PermissionsGuard } from '../common/guards/permissions.guard';
import { AnyPermission } from '../common/decorators/permissions.decorator';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import type { RequestUser } from '../common/decorators/current-user.decorator';
import { getRequestAuditMeta } from '../common/utils/request-audit-meta.util';
import { RecordScopeGuard } from '../common/scope/record-scope.guard';
import {
  ApprovalRequestScope,
  OrganisationReference,
  OrganisationScope,
  ScopedInService,
} from '../common/scope/record-scope.decorator';
import { APPROVE_PERMISSIONS } from './approval-policy';
import { ApprovalsService } from './approvals.service';
import {
  ApprovalsQueryDto,
  ApproveRequestDto,
  CancelRequestDto,
  RejectRequestDto,
  UpdateFinancialApprovalPolicyDto,
} from './dto/approvals.dto';

/**
 * Who reaches the queue: approvers of any kind, and the people who prepare the records (they see and
 * withdraw their own requests). Deciding needs the kind's approve permission (checked in the service).
 */
const QUEUE_PERMISSIONS = [
  ...APPROVE_PERMISSIONS,
  'billing.invoice_runs.manage',
  'billing.visit_reconciliations.manage',
  'service_users.funding.update',
  'crm.manage',
  'billing.charge_cards.manage',
];

@ApiTags('Approvals (maker / checker)')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard, RecordScopeGuard)
@Controller('approvals')
export class ApprovalsController {
  constructor(private readonly approvals: ApprovalsService) {}

  @Get()
  @AnyPermission(...QUEUE_PERMISSIONS)
  @ScopedInService('ApprovalsService.list limits requests to the user\'s branches (and organisation-wide kinds to holders of the kind\'s organisation permission)')
  @ApiOperation({ summary: 'Approval requests (default: pending), branch-scoped; each says whether you can decide it' })
  list(@CurrentUser() user: RequestUser, @Query() query: ApprovalsQueryDto) {
    return this.approvals.list(user, query);
  }

  @Get('summary')
  @AnyPermission(...QUEUE_PERMISSIONS)
  @ScopedInService('ApprovalsService.summary counts only requests in the user\'s scope')
  @ApiOperation({ summary: 'Pending approval counts (all in scope, and waiting for me)' })
  summary(@CurrentUser() user: RequestUser) {
    return this.approvals.summary(user);
  }

  @Get(':id')
  @AnyPermission(...QUEUE_PERMISSIONS)
  @ApprovalRequestScope('id')
  @ApiOperation({ summary: 'One approval request with its snapshot and decision' })
  get(@CurrentUser() user: RequestUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.approvals.getById(user, id);
  }

  @Post(':id/approve')
  @AnyPermission(...APPROVE_PERMISSIONS)
  @ApprovalRequestScope('id')
  @ApiOperation({ summary: 'Approve (not your own request; the record must be unchanged since it was asked)' })
  approve(
    @CurrentUser() user: RequestUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ApproveRequestDto,
    @Req() req: Request,
  ) {
    return this.approvals.approve(user, id, dto.reason, getRequestAuditMeta(req));
  }

  @Post(':id/reject')
  @AnyPermission(...APPROVE_PERMISSIONS)
  @ApprovalRequestScope('id')
  @ApiOperation({ summary: 'Reject with a reason (not your own request)' })
  reject(
    @CurrentUser() user: RequestUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: RejectRequestDto,
    @Req() req: Request,
  ) {
    return this.approvals.reject(user, id, dto.reason, getRequestAuditMeta(req));
  }

  @Post(':id/cancel')
  @AnyPermission(...QUEUE_PERMISSIONS)
  @ApprovalRequestScope('id')
  @ApiOperation({ summary: 'Withdraw a pending request (the person who asked, or an approver)' })
  cancel(
    @CurrentUser() user: RequestUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CancelRequestDto,
    @Req() req: Request,
  ) {
    return this.approvals.cancel(user, id, dto.reason, getRequestAuditMeta(req));
  }
}

@ApiTags('Settings / Financial approvals')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard, RecordScopeGuard)
@Controller('settings/financial-approvals')
export class FinancialApprovalSettingsController {
  constructor(private readonly approvals: ApprovalsService) {}

  @Get()
  @OrganisationReference('The organisation approval policy applies to every branch and holds no personal data')
  @AnyPermission('settings.general.read', 'settings.general.update', ...QUEUE_PERMISSIONS)
  @ApiOperation({ summary: 'Which approval kinds need a second person, and from what threshold' })
  get() {
    return this.approvals.getPolicy();
  }

  @Put()
  @OrganisationScope(undefined, 'Only a company-wide administrator can change the financial approval policy')
  @AnyPermission('settings.general.update', 'lookups.manage')
  @ApiOperation({ summary: 'Change the financial approval policy (audited)' })
  update(@CurrentUser() user: RequestUser, @Body() dto: UpdateFinancialApprovalPolicyDto, @Req() req: Request) {
    return this.approvals.updatePolicy(user, dto.policy, getRequestAuditMeta(req));
  }
}
