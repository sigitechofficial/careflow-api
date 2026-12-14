import { Body, Controller, Get, HttpCode, HttpStatus, Param, Patch, Post, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { PermissionsGuard } from '../common/guards/permissions.guard';
import { Permissions } from '../common/decorators/permissions.decorator';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import type { RequestUser } from '../common/decorators/current-user.decorator';
import { getRequestAuditMeta } from '../common/utils/request-audit-meta.util';
import { ServiceUserAddressesService } from './service-user-addresses.service';
import { UpdateServiceUserAddressDto } from './dto/update-service-user-address.dto';
import { KEY_SAFE_REVEAL_PERMISSION } from './key-safe.util';
import { RecordScopeGuard } from '../common/scope/record-scope.guard';
import { ServiceUserScope } from '../common/scope/record-scope.decorator';

@ApiTags('Service User Address')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard, RecordScopeGuard)
@ServiceUserScope('id')
@Controller('service-users/:id/address')
export class ServiceUserAddressesController {
  constructor(private readonly service: ServiceUserAddressesService) {}

  @Get()
  @Permissions('service_users.address.read')
  @ApiOperation({ summary: 'Get address for service user' })
  @ApiResponse({ status: 200 })
  get(@CurrentUser() user: RequestUser, @Param('id') serviceUserId: string) {
    return this.service.get(user, serviceUserId);
  }

  @Post('key-safe/reveal')
  @HttpCode(HttpStatus.OK)
  @Permissions(KEY_SAFE_REVEAL_PERMISSION)
  @ApiOperation({ summary: 'Show the key-safe code in plain text (dedicated permission; every reveal is logged)' })
  revealKeySafe(@CurrentUser() user: RequestUser, @Param('id') serviceUserId: string, @Req() req: Request) {
    return this.service.revealKeySafe(user, serviceUserId, getRequestAuditMeta(req));
  }

  @Patch()
  @Permissions('service_users.address.update')
  @ApiOperation({ summary: 'Create or update address' })
  patch(
    @CurrentUser() user: RequestUser,
    @Param('id') serviceUserId: string,
    @Body() dto: UpdateServiceUserAddressDto,
    @Req() req: Request,
  ) {
    return this.service.upsert(user, serviceUserId, dto, getRequestAuditMeta(req));
  }
}
