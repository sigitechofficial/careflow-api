import { Body, Controller, Get, Param, Post, Put, Query, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { PermissionsGuard } from '../common/guards/permissions.guard';
import { AnyPermission, Permissions } from '../common/decorators/permissions.decorator';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import type { RequestUser } from '../common/decorators/current-user.decorator';
import { getRequestAuditMeta } from '../common/utils/request-audit-meta.util';
import { RecordScopeGuard } from '../common/scope/record-scope.guard';
import {
  OrganisationReference,
  OrganisationScope,
  RecordScope,
  ServiceUserScope,
} from '../common/scope/record-scope.decorator';
import { OnboardingService } from './onboarding.service';
import { CareStartReadinessService } from './care-start-readiness.service';
import type { CareStartReadinessPolicy } from './care-start-readiness.policy';
import {
  RecordCareAgreementDto,
  RecordCareStartAnswerDto,
  RevokeCareStartOverrideDto,
  UpdateCareStartReadinessPolicyDto,
} from './dto/care-start-readiness.dto';

@ApiTags('Service users / Care start readiness')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard, RecordScopeGuard)
@Controller('service-users')
export class CareStartReadinessController {
  constructor(
    private readonly service: CareStartReadinessService,
    private readonly onboarding: OnboardingService,
  ) {}

  @Get(':id/onboarding')
  @ServiceUserScope('id')
  @Permissions('service_users.read')
  @ApiOperation({ summary: 'Onboarding stage for the person (RP-16): steps from enquiry to active, blocker, days in step, owner' })
  getOnboarding(@CurrentUser() user: RequestUser, @Param('id') id: string) {
    return this.onboarding.getForServiceUser(user, id);
  }

  @Get(':id/care-start-readiness')
  @ServiceUserScope('id')
  @Permissions('service_users.read')
  @ApiOperation({ summary: 'Care-start readiness gates for the person (RP-12): met, blocking, warnings, overrides' })
  get(@CurrentUser() user: RequestUser, @Param('id') id: string) {
    return this.service.getForServiceUser(user, id);
  }

  @Put(':id/care-agreement')
  @ServiceUserScope('id')
  @Permissions('service_users.update')
  @ApiOperation({ summary: 'Record (or clear) the signed care agreement for a private client' })
  recordAgreement(
    @CurrentUser() user: RequestUser,
    @Param('id') id: string,
    @Body() dto: RecordCareAgreementDto,
    @Req() req: Request,
  ) {
    return this.service.recordAgreement(user, id, dto, getRequestAuditMeta(req));
  }

  @Post(':id/care-start-answers')
  @ServiceUserScope('id')
  @Permissions('service_users.update')
  @ApiOperation({ summary: 'Record "takes no medicines", Mental Health Act status, or restraint (care-start checks)' })
  recordAnswer(
    @CurrentUser() user: RequestUser,
    @Param('id') id: string,
    @Body() dto: RecordCareStartAnswerDto,
    @Req() req: Request,
  ) {
    return this.service.recordAnswer(user, id, dto, getRequestAuditMeta(req));
  }

  @Post(':id/care-start-overrides/:overrideId/revoke')
  @ServiceUserScope('id')
  @Permissions('service_users.care_start.override')
  @ApiOperation({ summary: 'Revoke a care-start override early (the gate applies again)' })
  revoke(
    @CurrentUser() user: RequestUser,
    @Param('id') id: string,
    @Param('overrideId') overrideId: string,
    @Body() dto: RevokeCareStartOverrideDto,
    @Req() req: Request,
  ) {
    return this.service.revokeOverride(user, id, overrideId, dto.reason, getRequestAuditMeta(req));
  }
}

@ApiTags('Settings / Care start readiness')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard, RecordScopeGuard)
@Controller('settings/care-start-readiness')
export class CareStartReadinessSettingsController {
  constructor(private readonly service: CareStartReadinessService) {}

  @Get()
  @OrganisationReference('The organisation care-start policy applies to every branch and holds no personal data')
  @AnyPermission('settings.general.read', 'settings.general.update', 'service_users.read')
  @ApiOperation({ summary: 'Care-start readiness policy (which gates are hard, soft or off)' })
  get() {
    return this.service.getPolicy();
  }

  @Put()
  @OrganisationScope(undefined, 'Only a company-wide administrator can change the care-start policy')
  // Same permissions as the other General settings (PATCH /settings/general).
  @AnyPermission('settings.general.update', 'lookups.manage')
  @ApiOperation({ summary: 'Change the care-start readiness policy (audited)' })
  update(@CurrentUser() user: RequestUser, @Body() dto: UpdateCareStartReadinessPolicyDto, @Req() req: Request) {
    return this.service.updatePolicy(user, dto as Partial<CareStartReadinessPolicy>, getRequestAuditMeta(req));
  }
}

/** RP-16: the Onboarding queue — who is between conversion and an established care start, and why. */
@ApiTags('Service users / Onboarding')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard, RecordScopeGuard)
@Controller('onboarding')
export class OnboardingController {
  constructor(private readonly onboarding: OnboardingService) {}

  @Get('queue')
  @Permissions('service_users.read')
  @RecordScope({ kind: 'filteredInService', reason: "OnboardingService.queue limits people to the user's branches (and the branch asked for)" })
  @ApiOperation({ summary: 'People still onboarding, with stage, blocker, days in step and owner; filter by branch, stage, owner' })
  queue(
    @CurrentUser() user: RequestUser,
    @Query('locationId') locationId?: string,
    @Query('stage') stage?: string,
    @Query('ownerId') ownerId?: string,
  ) {
    return this.onboarding.queue(user, { locationId, stage, ownerId });
  }
}
