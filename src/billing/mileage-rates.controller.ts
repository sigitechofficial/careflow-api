import { Body, Controller, Get, Param, Patch, Post, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { PermissionsGuard } from '../common/guards/permissions.guard';
import { RecordScopeGuard } from '../common/scope/record-scope.guard';
import { OrganisationReference, OrganisationScope } from '../common/scope/record-scope.decorator';
import {
  ORGANISATION_CONFIGURATION_MESSAGE,
  PAYROLL_ORGANISATION_SCOPE_PERMISSION,
} from '../common/scope/organisation-scope-permissions';
import { Permissions } from '../common/decorators/permissions.decorator';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import type { RequestUser } from '../common/decorators/current-user.decorator';
import { getRequestAuditMeta } from '../common/utils/request-audit-meta.util';
import { MileageRatesService } from './mileage-rates.service';
import { CreateMileageRateDto, VerifyApprovedMileageAmountsDto } from './dto/mileage-rates.dto';

@ApiTags('Billing — Mileage rates')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard, RecordScopeGuard)
// RP-40: the organisation's mileage rates pay carers of every branch: read by every branch, changed
// only by company-wide users or holders of payroll.scope.organisation.
@OrganisationScope(PAYROLL_ORGANISATION_SCOPE_PERMISSION, ORGANISATION_CONFIGURATION_MESSAGE)
@Controller('billing/mileage-rates')
export class MileageRatesController {
  constructor(private readonly service: MileageRatesService) {}

  @Get()
  @Permissions('billing.pay_cards.read')
  @OrganisationReference('Mileage rates are one organisation table that pays carers of every branch')
  @ApiOperation({ summary: 'Mileage rates per period and vehicle type, with HMRC approved amounts where verified' })
  list() {
    return this.service.list();
  }

  @Post()
  @Permissions('billing.pay_cards.manage')
  @ApiOperation({ summary: "Record the organisation's mileage rates from a date" })
  create(@CurrentUser() user: RequestUser, @Body() dto: CreateMileageRateDto, @Req() req: Request) {
    return this.service.create(user.id, dto, getRequestAuditMeta(req));
  }

  @Patch(':id/approved-amounts')
  @Permissions('billing.pay_cards.manage')
  @ApiOperation({ summary: 'Record HMRC approved amounts for a period, with where they were checked' })
  verifyApprovedAmounts(
    @CurrentUser() user: RequestUser,
    @Param('id') id: string,
    @Body() dto: VerifyApprovedMileageAmountsDto,
    @Req() req: Request,
  ) {
    return this.service.verifyApprovedAmounts(user.id, id, dto, getRequestAuditMeta(req));
  }
}
