import { Body, Controller, Delete, Get, Param, Patch, Post, Query, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { PermissionsGuard } from '../common/guards/permissions.guard';
import { RecordScopeGuard } from '../common/scope/record-scope.guard';
import { ChargeCardScope, ScopedInService, ServiceUserScope } from '../common/scope/record-scope.decorator';
import { Permissions } from '../common/decorators/permissions.decorator';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import type { RequestUser } from '../common/decorators/current-user.decorator';
import { getRequestAuditMeta } from '../common/utils/request-audit-meta.util';
import { ChargeCardsService } from './billing-cards.service';
import {
  AssignChargeCardMatchingDto,
  BillingCardQueryDto,
  CreateChargeCardDto,
  UpdateChargeCardDto,
} from './dto/billing-cards.dto';

@ApiTags('Billing — Charge cards')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard, RecordScopeGuard)
// RP-40: a charge card belongs to what it is attached to: a person (their card, funding line or payer
// account) → their branches (404 outside); a branch → that branch; otherwise it is organisation
// configuration, readable by every branch and changed only by company-wide users or holders of
// billing.scope.organisation (403).
@Controller('billing/charge-cards')
export class ChargeCardsController {
  constructor(private readonly service: ChargeCardsService) {}

  @Get()
  @Permissions('billing.charge_cards.read')
  @ScopedInService('ChargeCardsService.list leaves out cards of people and branches outside the user\'s branches')
  @ApiOperation({ summary: 'List service user charge cards' })
  list(@Query() query: BillingCardQueryDto, @CurrentUser() user: RequestUser) {
    return this.service.list(query, user);
  }

  @Get('resolve/:serviceUserId')
  @Permissions('billing.charge_cards.read')
  @ServiceUserScope('serviceUserId')
  @ApiOperation({ summary: 'Resolve charge card for a service user' })
  resolveForServiceUser(@Param('serviceUserId') serviceUserId: string) {
    return this.service.resolveForServiceUser(serviceUserId);
  }

  @Get(':id/assignment-preview')
  @Permissions('billing.charge_cards.read')
  @ChargeCardScope('read')
  @ApiOperation({ summary: 'Preview matching attach-to records for a charge card' })
  assignmentPreview(@Param('id') id: string) {
    return this.service.getAssignmentPreview(id);
  }

  @Post(':id/assign-matching')
  @Permissions('billing.charge_cards.manage')
  @ChargeCardScope('write')
  @ApiOperation({ summary: 'Bulk-assign charge card to matching funders or service users' })
  assignMatching(
    @CurrentUser() user: RequestUser,
    @Param('id') id: string,
    @Body() dto: AssignChargeCardMatchingDto,
    @Req() req: Request,
  ) {
    return this.service.assignToMatching(user.id, id, dto, getRequestAuditMeta(req));
  }

  @Get(':id/versions')
  @Permissions('billing.charge_cards.read')
  @ChargeCardScope('read')
  @ApiOperation({ summary: 'RP-07: rate versions of the card (effective dates, rates, who made and approved each) and any change waiting for approval' })
  versions(@CurrentUser() user: RequestUser, @Param('id') id: string) {
    return this.service.versions(user, id);
  }

  @Get(':id')
  @Permissions('billing.charge_cards.read')
  @ChargeCardScope('read')
  @ApiOperation({ summary: 'Get charge card by id' })
  getById(@Param('id') id: string) {
    return this.service.getById(id);
  }

  @Post()
  @Permissions('billing.charge_cards.manage')
  @ScopedInService('ChargeCardsService.create checks the owner the card would be attached to (assertChargeCardAssignmentInScope)')
  @ApiOperation({ summary: 'Create charge card' })
  create(@CurrentUser() user: RequestUser, @Body() dto: CreateChargeCardDto, @Req() req: Request) {
    return this.service.create(user.id, dto, getRequestAuditMeta(req), user);
  }

  @Patch(':id')
  @Permissions('billing.charge_cards.manage')
  @ChargeCardScope('write')
  @ApiOperation({ summary: 'Update charge card' })
  update(
    @CurrentUser() user: RequestUser,
    @Param('id') id: string,
    @Body() dto: UpdateChargeCardDto,
    @Req() req: Request,
  ) {
    return this.service.update(user.id, id, dto, getRequestAuditMeta(req), user);
  }

  @Delete(':id')
  @Permissions('billing.charge_cards.manage')
  @ChargeCardScope('write')
  @ApiOperation({ summary: 'Soft-delete charge card' })
  remove(@CurrentUser() user: RequestUser, @Param('id') id: string, @Req() req: Request) {
    return this.service.remove(user.id, id, getRequestAuditMeta(req));
  }
}
