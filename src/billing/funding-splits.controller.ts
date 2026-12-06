import { Body, Controller, Get, Param, ParseUUIDPipe, Put, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { PermissionsGuard } from '../common/guards/permissions.guard';
import { RecordScopeGuard } from '../common/scope/record-scope.guard';
import { ServiceUserScope } from '../common/scope/record-scope.decorator';
import { AnyPermission, Permissions } from '../common/decorators/permissions.decorator';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import type { RequestUser } from '../common/decorators/current-user.decorator';
import { getRequestAuditMeta } from '../common/utils/request-audit-meta.util';
import { FundingSplitsService } from './funding-splits.service';
import { UpdateFundingSplitsDto } from './dto/funding-splits.dto';

@ApiTags('Service User Funding')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard, RecordScopeGuard)
@ServiceUserScope('id')
@Controller('service-users')
export class FundingSplitsController {
  constructor(private readonly splits: FundingSplitsService) {}

  @Get(':id/funding-splits/coverage')
  @AnyPermission('service_users.funding.read', 'service_users.read')
  @ApiOperation({ summary: 'Date ranges where overlapping funding lines do not split exactly 100%' })
  coverage(@CurrentUser() user: RequestUser, @Param('id', ParseUUIDPipe) serviceUserId: string) {
    return this.splits.coverage(user, serviceUserId);
  }

  @Put(':id/funding-splits')
  @Permissions('service_users.funding.update')
  @ApiOperation({ summary: 'Change several funding lines’ split percentages in one transaction' })
  update(
    @CurrentUser() user: RequestUser,
    @Param('id', ParseUUIDPipe) serviceUserId: string,
    @Body() dto: UpdateFundingSplitsDto,
    @Req() req: Request,
  ) {
    return this.splits.updateSplits(user, serviceUserId, dto, getRequestAuditMeta(req));
  }
}
