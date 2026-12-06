import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { IsOptional, IsUUID } from 'class-validator';
import type { Request } from 'express';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { PermissionsGuard } from '../common/guards/permissions.guard';
import { RecordScopeGuard } from '../common/scope/record-scope.guard';
import { ServiceUserScope } from '../common/scope/record-scope.decorator';
import { AnyPermission, Permissions } from '../common/decorators/permissions.decorator';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import type { RequestUser } from '../common/decorators/current-user.decorator';
import { getRequestAuditMeta } from '../common/utils/request-audit-meta.util';
import { QuoteBillingCarryOverService } from './quote-billing-carry-over.service';

export class ApplyAcceptedQuoteDto {
  @ApiPropertyOptional({
    format: 'uuid',
    description: "Accepted quotation version to carry; default: the converting enquiry's accepted version.",
  })
  @IsOptional()
  @IsUUID()
  quotationVersionId?: string;
}

@ApiTags('Service User Funding')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard, RecordScopeGuard)
@ServiceUserScope('id')
@Controller('service-users')
export class QuoteBillingCarryOverController {
  constructor(private readonly carryOver: QuoteBillingCarryOverService) {}

  @Get(':id/quote-billing-check')
  @AnyPermission('service_users.funding.read', 'service_users.read')
  @ApiOperation({
    summary: 'Billing matches quote: the accepted quote’s visit prices and payers against the charge card(s) and funding lines billing would use',
  })
  check(@CurrentUser() user: RequestUser, @Param('id', ParseUUIDPipe) serviceUserId: string) {
    return this.carryOver.check(user, serviceUserId);
  }

  @Post(':id/quote-billing/apply')
  @Permissions('service_users.funding.create')
  @ApiOperation({
    summary: 'Carry the accepted quote into billing (funding lines, quoted-rates charge card, agreed extras); creates only what is missing',
  })
  apply(
    @CurrentUser() user: RequestUser,
    @Param('id', ParseUUIDPipe) serviceUserId: string,
    @Body() dto: ApplyAcceptedQuoteDto,
    @Req() req: Request,
  ) {
    return this.carryOver.apply(user, serviceUserId, dto, getRequestAuditMeta(req));
  }
}
