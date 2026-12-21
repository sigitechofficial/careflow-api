import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Query, Req, Res, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiProperty, ApiTags } from '@nestjs/swagger';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsUUID } from 'class-validator';
import type { Request, Response } from 'express';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import type { RequestUser } from '../common/decorators/current-user.decorator';
import { Permissions } from '../common/decorators/permissions.decorator';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { PermissionsGuard } from '../common/guards/permissions.guard';
import { getRequestAuditMeta } from '../common/utils/request-audit-meta.util';
import { PolicyLibraryService } from './policy-library.service';
import { PolicyExportService } from './policy-export.service';
import { exportFormat, sendExport } from './policies.controller';

export class AdoptLibraryPoliciesDto {
  @ApiProperty({ type: [String], description: 'Ready-made policy ids to adopt as draft policies' })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(50)
  @IsUUID('4', { each: true })
  policyIds!: string[];
}

@ApiTags('Policies')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('policy-library')
export class PolicyLibraryController {
  constructor(
    private readonly service: PolicyLibraryService,
    private readonly exports: PolicyExportService,
  ) {}

  @Get(':id/export')
  @Permissions('policies.read')
  @ApiOperation({ summary: 'Download a ready-made policy as PDF or Word' })
  async exportPolicy(
    @CurrentUser() user: RequestUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Query('format') format: string | undefined,
    @Res() res: Response,
  ) {
    sendExport(res, await this.exports.exportLibraryPolicy(user, id, exportFormat(format)));
  }

  @Get()
  @Permissions('policies.read')
  @ApiOperation({ summary: 'Ready-made policies (researched for CQC home care) and whether each is adopted' })
  list() {
    return this.service.list();
  }

  @Get(':id')
  @Permissions('policies.read')
  @ApiOperation({ summary: "A ready-made policy's full text, with the organisation's name filled in" })
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.service.get(id);
  }

  @Get('for-policy/:policyId')
  @Permissions('policies.read')
  @ApiOperation({ summary: 'The ready-made policy a policy was adopted from, and whether a newer revision exists' })
  forPolicy(@Param('policyId', ParseUUIDPipe) policyId: string) {
    return this.service.forPolicy(policyId);
  }

  @Get('for-incident-type/:key')
  @Permissions('policies.read')
  @ApiOperation({ summary: 'Ready-made policies for a type of incident that are not shown on those incidents yet' })
  forIncidentType(@Param('key') key: string) {
    return this.service.forIncidentCategory(key);
  }

  @Post('apply-update/:policyId')
  @Permissions('policies.update')
  @ApiOperation({ summary: "Put the latest ready-made revision into the policy's draft (a new major version if none)" })
  applyUpdate(@CurrentUser() user: RequestUser, @Param('policyId', ParseUUIDPipe) policyId: string, @Req() req: Request) {
    return this.service.applyUpdate(user, policyId, getRequestAuditMeta(req));
  }

  @Post('adopt')
  @Permissions('policies.create')
  @ApiOperation({ summary: "Adopt ready-made policies as the organisation's own draft policies" })
  adopt(@CurrentUser() user: RequestUser, @Body() dto: AdoptLibraryPoliciesDto, @Req() req: Request) {
    return this.service.adopt(user, dto.policyIds, getRequestAuditMeta(req));
  }
}
