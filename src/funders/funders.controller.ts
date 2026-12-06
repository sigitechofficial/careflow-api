import { Body, Controller, Delete, Get, Param, Patch, Post, Query, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { PermissionsGuard } from '../common/guards/permissions.guard';
import { RecordScopeGuard } from '../common/scope/record-scope.guard';
import { FunderScope, OrganisationScope, RecordScope } from '../common/scope/record-scope.decorator';
import {
  BILLING_ORGANISATION_RECORD_MESSAGE,
  BILLING_ORGANISATION_SCOPE_PERMISSION,
} from '../common/scope/organisation-scope-permissions';
import { Permissions } from '../common/decorators/permissions.decorator';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import type { RequestUser } from '../common/decorators/current-user.decorator';
import { getRequestAuditMeta } from '../common/utils/request-audit-meta.util';
import { FundersService } from './funders.service';
import { FunderQueryDto } from './dto/funder-query.dto';
import { CreateFunderDto } from './dto/create-funder.dto';
import { UpdateFunderDto } from './dto/update-funder.dto';

@ApiTags('Funders')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard, RecordScopeGuard)
@Controller('funders')
export class FundersController {
  constructor(private readonly service: FundersService) {}

  @Get()
  @Permissions('funders.read')
  // Organisation funders for everyone; with ?serviceUserId, also that person's own payer account.
  @RecordScope({ kind: 'serviceUser', source: 'query', key: 'serviceUserId', optional: true })
  @ApiOperation({ summary: 'List funders' })
  @ApiResponse({ status: 200 })
  list(@Query() query: FunderQueryDto, @CurrentUser() user: RequestUser) {
    return this.service.list(query, user);
  }

  @Get(':id')
  @Permissions('funders.read')
  @FunderScope('read')
  @ApiOperation({ summary: 'Get funder by id' })
  getById(@Param('id') id: string, @CurrentUser() user: RequestUser) {
    return this.service.getById(id, user);
  }

  @Post()
  @Permissions('funders.create')
  @OrganisationScope(BILLING_ORGANISATION_SCOPE_PERMISSION, BILLING_ORGANISATION_RECORD_MESSAGE)
  @ApiOperation({ summary: 'Create an organisation funder (used by every branch)' })
  create(@CurrentUser() user: RequestUser, @Body() dto: CreateFunderDto, @Req() req: Request) {
    return this.service.create(user, dto, getRequestAuditMeta(req));
  }

  @Patch(':id')
  @Permissions('funders.update')
  @FunderScope('write')
  @ApiOperation({ summary: 'Update funder' })
  update(
    @CurrentUser() user: RequestUser,
    @Param('id') id: string,
    @Body() dto: UpdateFunderDto,
    @Req() req: Request,
  ) {
    return this.service.update(user, id, dto, getRequestAuditMeta(req));
  }

  @Delete(':id')
  @Permissions('funders.delete')
  @FunderScope('write')
  @ApiOperation({ summary: 'Soft-delete funder' })
  remove(@CurrentUser() user: RequestUser, @Param('id') id: string, @Req() req: Request) {
    return this.service.remove(user, id, getRequestAuditMeta(req));
  }
}
