import { Body, Controller, Delete, Get, Param, Patch, Post, Req, UseGuards } from '@nestjs/common';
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
import { MinimumWageRatesService } from './minimum-wage-rates.service';
import { MinimumWageRateDto, UpdateMinimumWageRateDto } from './dto/minimum-wage-rates.dto';

const REFERENCE = 'Minimum wage rates are statutory and the same for every branch';

@ApiTags('Billing — Minimum wage rates')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard, RecordScopeGuard)
// PAY1 (D42): organisation pay configuration, like wage types: read by every branch, changed only by
// company-wide users or holders of payroll.scope.organisation.
@OrganisationScope(PAYROLL_ORGANISATION_SCOPE_PERMISSION, ORGANISATION_CONFIGURATION_MESSAGE)
@Controller('billing/minimum-wage-rates')
export class MinimumWageRatesController {
  constructor(private readonly service: MinimumWageRatesService) {}

  @Get()
  @Permissions('billing.pay_cards.read')
  @OrganisationReference(REFERENCE)
  @ApiOperation({ summary: 'Statutory minimum wage rates by band and start date, and the check setting' })
  list() {
    return this.service.list();
  }

  @Get('pay-cards-below')
  @Permissions('billing.pay_cards.read')
  @OrganisationReference(REFERENCE)
  @ApiOperation({ summary: 'Active pay cards with an hourly rate below the minimum wage (today or a published later rate)' })
  payCardsBelow() {
    return this.service.payCardsBelowMinimumWage();
  }

  @Post()
  @Permissions('billing.pay_cards.manage')
  @ApiOperation({ summary: 'Add a minimum wage rate (band and start date)' })
  create(@CurrentUser() user: RequestUser, @Body() dto: MinimumWageRateDto, @Req() req: Request) {
    return this.service.create(user.id, dto, getRequestAuditMeta(req));
  }

  @Patch(':id')
  @Permissions('billing.pay_cards.manage')
  @ApiOperation({ summary: 'Correct a minimum wage rate' })
  update(@CurrentUser() user: RequestUser, @Param('id') id: string, @Body() dto: UpdateMinimumWageRateDto, @Req() req: Request) {
    return this.service.update(user.id, id, dto, getRequestAuditMeta(req));
  }

  @Delete(':id')
  @Permissions('billing.pay_cards.manage')
  @ApiOperation({ summary: 'Remove a minimum wage rate entered by mistake' })
  remove(@CurrentUser() user: RequestUser, @Param('id') id: string, @Req() req: Request) {
    return this.service.remove(user.id, id, getRequestAuditMeta(req));
  }
}
