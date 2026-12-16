import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, Patch, Post, Put, Query, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { PermissionsGuard } from '../common/guards/permissions.guard';
import { AnyPermission, Permissions } from '../common/decorators/permissions.decorator';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import type { RequestUser } from '../common/decorators/current-user.decorator';
import { getRequestAuditMeta } from '../common/utils/request-audit-meta.util';
import { ServiceUsersService } from './service-users.service';
import { DeleteReasonDto, LegacyDeleteReasonQueryDto, deleteReason } from '../common/dto/delete-reason.dto';
import { ServiceUserQueryDto } from './dto/service-user-query.dto';
import { CreateServiceUserDto } from './dto/create-service-user.dto';
import { UpdateServiceUserDto } from './dto/update-service-user.dto';
import { ActivateServiceUserDto, ReadmitServiceUserDto, UpdateServiceUserStatusDto } from './dto/update-service-user-status.dto';
import { PatchServiceUserFundingRefsDto } from './dto/patch-service-user-funding-refs.dto';
import { ServiceUserLeftCareDto } from './dto/service-user-left-care.dto';
import { ServiceUserArchiveService } from './service-user-archive.service';
import { ServiceUserLeftCareService } from './service-user-left-care.service';
import { ServiceUserPortalAccountsService } from '../service-user-portal/service-user-portal-accounts.service';
import {
  SetServiceUserPortalPasswordDto,
  UpsertServiceUserPortalAccountDto,
} from '../service-user-portal/dto/service-user-portal.dto';
import { ServiceUserPortalAccountQueryDto } from '../service-user-portal/dto/service-user-portal-account-query.dto';
import { RecordScopeGuard } from '../common/scope/record-scope.guard';
import { RecordScope, ScopedInService, ServiceUserScope } from '../common/scope/record-scope.decorator';

/** Where a person is placed or moved to: both must be branches the user holds (RP-39). */
const TARGET_BRANCH_RULES = [
  { kind: 'location', source: 'body', key: 'locationId', optional: true },
  { kind: 'serviceUserArea', source: 'body', key: 'serviceUserAreaId', optional: true },
] as const;

@ApiTags('Service Users')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard, RecordScopeGuard)
@Controller('service-users')
export class ServiceUsersController {
  constructor(
    private readonly serviceUsersService: ServiceUsersService,
    private readonly archive: ServiceUserArchiveService,
    private readonly portalAccountsService: ServiceUserPortalAccountsService,
    private readonly leftCare: ServiceUserLeftCareService,
  ) {}

  @Get()
  @Permissions('service_users.read')
  @ScopedInService("ServiceUsersService.list intersects the requested branches with the user's scope")
  @ApiOperation({ summary: 'List service users' })
  list(@CurrentUser() user: RequestUser, @Query() query: ServiceUserQueryDto) {
    return this.serviceUsersService.list(query, user);
  }

  @Get('portal-accounts')
  @Permissions('service_users.portal.read')
  @ScopedInService("ServiceUserPortalAccountsService.listAdmin filters people by the user's branches")
  @ApiOperation({ summary: 'List service user portal accounts for admin management' })
  listPortalAccounts(@CurrentUser() user: RequestUser, @Query() query: ServiceUserPortalAccountQueryDto) {
    return this.portalAccountsService.listAdmin(query, user);
  }

  @Patch(':id/funding')
  @ServiceUserScope('id')
  @AnyPermission('service_users.funding.update', 'service_users.update')
  @ApiOperation({ summary: 'Update Social Services ref and/or NHS number (funding tab)' })
  patchFunding(
    @CurrentUser() user: RequestUser,
    @Param('id') id: string,
    @Body() dto: PatchServiceUserFundingRefsDto,
    @Req() req: Request,
  ) {
    return this.serviceUsersService.patchFundingRefs(user, id, dto, getRequestAuditMeta(req));
  }

  @Get(':id/portal-account')
  @ServiceUserScope('id')
  @Permissions('service_users.portal.read')
  @ApiOperation({ summary: 'Portal account status for a service user' })
  getPortalAccount(@Param('id') id: string) {
    return this.portalAccountsService.getAdminStatus(id);
  }

  @Put(':id/portal-account')
  @ServiceUserScope('id')
  @Permissions('service_users.portal.manage')
  @ApiOperation({ summary: 'Enable/disable portal access and set portal email' })
  upsertPortalAccount(
    @CurrentUser() user: RequestUser,
    @Param('id') id: string,
    @Body() dto: UpsertServiceUserPortalAccountDto,
  ) {
    return this.portalAccountsService.upsertAdmin(user.id, id, dto);
  }

  @Post(':id/portal-account/set-password')
  @ServiceUserScope('id')
  @HttpCode(HttpStatus.OK)
  @Permissions('service_users.portal.manage')
  @ApiOperation({ summary: 'Set or reset portal password (admin)' })
  setPortalPassword(
    @CurrentUser() user: RequestUser,
    @Param('id') id: string,
    @Body() dto: SetServiceUserPortalPasswordDto,
  ) {
    return this.portalAccountsService.setPassword(user.id, id, dto.password);
  }

  @Get(':id')
  @ServiceUserScope('id')
  @Permissions('service_users.read')
  @ApiOperation({ summary: 'Service user detail (sensitive — audit logged)' })
  @ApiResponse({ status: 200 })
  get(@CurrentUser() user: RequestUser, @Param('id') id: string, @Req() req: Request) {
    const m = getRequestAuditMeta(req);
    // A temporary inspector only reads: no branch-link tidy-up written under their id.
    const actorUserId = user.accountKind === 'user' ? user.id : undefined;
    return this.serviceUsersService.getById(id, { actorUserId, ...m }, user);
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @Permissions('service_users.create')
  @RecordScope(...TARGET_BRANCH_RULES)
  @ApiOperation({ summary: 'Create service user' })
  create(@CurrentUser() user: RequestUser, @Body() dto: CreateServiceUserDto, @Req() req: Request) {
    return this.serviceUsersService.create(user, dto, getRequestAuditMeta(req));
  }

  @Patch(':id')
  @RecordScope({ kind: 'serviceUser', key: 'id' }, ...TARGET_BRANCH_RULES)
  @Permissions('service_users.update')
  @ApiOperation({ summary: 'Update service user' })
  update(
    @CurrentUser() user: RequestUser,
    @Param('id') id: string,
    @Body() dto: UpdateServiceUserDto,
    @Req() req: Request,
  ) {
    return this.serviceUsersService.update(user, id, dto, getRequestAuditMeta(req));
  }

  @Delete(':id')
  @ServiceUserScope('id')
  @Permissions('service_users.delete')
  @ApiOperation({ summary: 'Soft-delete service user' })
  remove(
    @CurrentUser() user: RequestUser,
    @Param('id') id: string,
    @Req() req: Request,
    @Body() dto?: DeleteReasonDto,
    @Query() legacy?: LegacyDeleteReasonQueryDto,
  ) {
    return this.serviceUsersService.softDelete(user, id, getRequestAuditMeta(req), deleteReason(dto, legacy));
  }

  @Get(':id/left-care-visits')
  @ServiceUserScope('id')
  @Permissions('service_users.read')
  @ApiOperation({
    summary:
      'SU-1: future visits and open visit plans of a person who has stopped receiving care',
  })
  leftCareImpact(
    @Param('id') id: string,
    @Query() query: ServiceUserLeftCareDto,
  ) {
    return this.leftCare.impact(id, query.fromDate);
  }

  @Post(':id/left-care-visits')
  @ServiceUserScope('id')
  @Permissions('service_users.status.update')
  @ApiOperation({
    summary:
      'SU-1: cancel future visits (carers told) and end visit plans of a person who has stopped receiving care',
  })
  async applyLeftCare(
    @CurrentUser() user: RequestUser,
    @Param('id') id: string,
    @Body() dto: ServiceUserLeftCareDto,
    @Req() req: Request,
  ) {
    const data = await this.leftCare.apply(
      user,
      id,
      dto.fromDate,
      getRequestAuditMeta(req),
    );
    return {
      message: `${data.visitsCancelled} future visit(s) cancelled, ${data.plansEnded} visit plan(s) ended`,
      data,
    };
  }

  @Patch(':id/status')
  @ServiceUserScope('id')
  @Permissions('service_users.status.update')
  @ApiOperation({ summary: 'Update service user status' })
  updateStatus(
    @CurrentUser() user: RequestUser,
    @Param('id') id: string,
    @Body() dto: UpdateServiceUserStatusDto,
    @Req() req: Request,
  ) {
    return this.serviceUsersService.updateStatus(user, id, dto, getRequestAuditMeta(req));
  }

  /**
   * RP-63: starting care and re-admission are care-start decisions for managers
   * (`service_users.care_start.activate`); changing to any other status stays with
   * `service_users.status.update`.
   */
  @Post(':id/activate')
  @ServiceUserScope('id')
  @Permissions('service_users.care_start.activate')
  @ApiOperation({ summary: 'Make a person active (care-start readiness checks; manager override with a reason)' })
  activate(
    @CurrentUser() user: RequestUser,
    @Param('id') id: string,
    @Body() dto: ActivateServiceUserDto,
    @Req() req: Request,
  ) {
    return this.serviceUsersService.activate(user, id, dto, getRequestAuditMeta(req));
  }

  @Post(':id/keep-record')
  @HttpCode(HttpStatus.OK)
  @ServiceUserScope('id')
  @Permissions('service_users.status.update')
  @ApiOperation({ summary: 'Restore an archived record, or keep one that is due a review; the months and days count again from today' })
  keepRecord(@CurrentUser() user: RequestUser, @Param('id') id: string, @Req() req: Request) {
    return this.archive.keepRecord(user, id, getRequestAuditMeta(req));
  }

  @Post(':id/readmit')
  @ServiceUserScope('id')
  @Permissions('service_users.care_start.activate')
  @ApiOperation({ summary: 'Re-admit a discharged person as Pre-admission (reason required, audited)' })
  readmit(
    @CurrentUser() user: RequestUser,
    @Param('id') id: string,
    @Body() dto: ReadmitServiceUserDto,
    @Req() req: Request,
  ) {
    return this.serviceUsersService.readmit(user, id, dto, getRequestAuditMeta(req));
  }
}
