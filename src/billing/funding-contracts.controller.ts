import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { PermissionsGuard } from '../common/guards/permissions.guard';
import { RecordScopeGuard } from '../common/scope/record-scope.guard';
import { ScopedInService } from '../common/scope/record-scope.decorator';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import type { RequestUser } from '../common/decorators/current-user.decorator';
import { Permissions } from '../common/decorators/permissions.decorator';
import { FundingContractsService } from './funding-contracts.service';
import { FundingContractsQueryDto } from './dto/funding-contracts.dto';

@ApiTags('Billing — Funding contracts')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard, RecordScopeGuard)
// RP-40: funding contracts are per-person funding lines; the service limits them to the people of the
// user's branches (home or assignment) and checks a requested branch.
@ScopedInService('FundingContractsService.list/getSummary filter by OrgScopeService.serviceUserScopeWhere and assert locationId')
@Controller('billing/funding-contracts')
export class FundingContractsController {
  constructor(private readonly service: FundingContractsService) {}

  @Get()
  @Permissions('billing.funding_contracts.read')
  @ApiOperation({ summary: 'List service user funding contracts with billing readiness' })
  list(@Query() query: FundingContractsQueryDto, @CurrentUser() user: RequestUser) {
    return this.service.list(query, user);
  }

  @Get('summary')
  @Permissions('billing.funding_contracts.read')
  @ApiOperation({ summary: 'Funding contract readiness summary for billing dashboard' })
  summary(@CurrentUser() user: RequestUser, @Query('locationId') locationId?: string) {
    return this.service.getSummary(locationId, user);
  }
}
