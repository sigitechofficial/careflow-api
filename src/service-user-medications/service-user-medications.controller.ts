import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
} from '@nestjs/swagger';
import type { Request } from 'express';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { PermissionsGuard } from '../common/guards/permissions.guard';
import { AnyPermission } from '../common/decorators/permissions.decorator';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import type { RequestUser } from '../common/decorators/current-user.decorator';
import { getRequestAuditMeta } from '../common/utils/request-audit-meta.util';
import { ApiMedicationStandardResponses } from '../common/decorators/api-standard-responses.decorator';
import { ServiceUserMedicationsService } from './service-user-medications.service';
import { ServiceUserMedicationQueryDto } from './dto/service-user-medication-query.dto';
import { CreateServiceUserMedicationDto } from './dto/create-service-user-medication.dto';
import { UpdateServiceUserMedicationDto } from './dto/update-service-user-medication.dto';
import { UpdateMedicationStatusDto } from './dto/update-medication-status.dto';
import { PaginationQueryDto } from '../common/dto/pagination-query.dto';
import {
  ServiceUserMedicationDeleteResponseDto,
  ServiceUserMedicationDto,
  ServiceUserMedicationListResponseDto,
  ServiceUserMedicationStatusPatchResponseDto,
} from './dto/service-user-medication-response.dto';
import { RecordScopeGuard } from '../common/scope/record-scope.guard';
import { ServiceUserScope } from '../common/scope/record-scope.decorator';
import { MedicationAmendGuard } from '../common/guards/medication-amend.guard';

@ApiTags('Service User Medications')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard, RecordScopeGuard, MedicationAmendGuard)
@ServiceUserScope('id')
@Controller('service-users/:id/medications')
export class ServiceUserMedicationsController {
  constructor(private readonly service: ServiceUserMedicationsService) {}

  @Get()
  @AnyPermission('service_users.medications.read', 'service_users.read')
  @ApiOperation({ summary: 'List medications for a service user' })
  @ApiParam({ name: 'id', description: 'Service user UUID' })
  @ApiOkResponse({ type: ServiceUserMedicationListResponseDto })
  @ApiMedicationStandardResponses()
  list(
    @CurrentUser() user: RequestUser,
    @Param('id') serviceUserId: string,
    @Query() query: ServiceUserMedicationQueryDto,
    @Req() req: Request,
  ) {
    return this.service.list(user.id, serviceUserId, query, getRequestAuditMeta(req));
  }

  @Get('activity-log')
  @AnyPermission('service_users.medications.read', 'service_users.read', 'audit_logs.read')
  @ApiOperation({ summary: 'Medication module audit trail for this service user' })
  @ApiParam({ name: 'id', description: 'Service user UUID' })
  @ApiMedicationStandardResponses()
  activityLog(
    @CurrentUser() user: RequestUser,
    @Param('id') serviceUserId: string,
    @Query() query: PaginationQueryDto,
    @Req() req: Request,
  ) {
    return this.service.medicationActivityLog(user.id, serviceUserId, query, getRequestAuditMeta(req));
  }

  @Get(':medicationId/status-changes')
  @AnyPermission('service_users.medications.read', 'service_users.read')
  @ApiOperation({ summary: 'Every pause, stop, cancel and restart of a medicine, with reason and authoriser (JRY-145)' })
  @ApiParam({ name: 'id', description: 'Service user UUID' })
  @ApiParam({ name: 'medicationId', description: 'Medication UUID' })
  @ApiMedicationStandardResponses()
  async listStatusChanges(@Param('id') serviceUserId: string, @Param('medicationId') medicationId: string) {
    return { data: await this.service.listStatusChanges(serviceUserId, medicationId) };
  }

  @Get(':medicationId/status-impact')
  @AnyPermission('service_users.medications.read', 'service_users.read')
  @ApiOperation({
    summary: 'What stopping or pausing a medicine affects: next 7 days of visit doses, its pack, doses recorded today (JRY-145)',
  })
  @ApiParam({ name: 'id', description: 'Service user UUID' })
  @ApiParam({ name: 'medicationId', description: 'Medication UUID' })
  @ApiMedicationStandardResponses()
  async statusChangeImpact(@Param('id') serviceUserId: string, @Param('medicationId') medicationId: string) {
    return { data: await this.service.statusChangeImpact(serviceUserId, medicationId) };
  }

  @Get(':medicationId')
  @AnyPermission('service_users.medications.read', 'service_users.read')
  @ApiOperation({ summary: 'Get a single medication' })
  @ApiParam({ name: 'id', description: 'Service user UUID' })
  @ApiParam({ name: 'medicationId', description: 'Medication UUID' })
  @ApiOkResponse({ type: ServiceUserMedicationDto })
  @ApiMedicationStandardResponses()
  getOne(
    @CurrentUser() user: RequestUser,
    @Param('id') serviceUserId: string,
    @Param('medicationId') medicationId: string,
    @Req() req: Request,
  ) {
    return this.service.getOne(user.id, serviceUserId, medicationId, getRequestAuditMeta(req));
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @AnyPermission('service_users.medications.create', 'service_users.update')
  @ApiOperation({ summary: 'Create medication' })
  @ApiParam({ name: 'id', description: 'Service user UUID' })
  @ApiCreatedResponse({ type: ServiceUserMedicationDto })
  @ApiMedicationStandardResponses()
  create(
    @CurrentUser() user: RequestUser,
    @Param('id') serviceUserId: string,
    @Body() dto: CreateServiceUserMedicationDto,
    @Req() req: Request,
  ) {
    return this.service.create(user.id, serviceUserId, dto, getRequestAuditMeta(req), user.permissions);
  }

  @Patch(':medicationId')
  @AnyPermission('service_users.medications.update', 'service_users.update')
  @ApiOperation({ summary: 'Update medication' })
  @ApiParam({ name: 'id', description: 'Service user UUID' })
  @ApiParam({ name: 'medicationId', description: 'Medication UUID' })
  @ApiOkResponse({ type: ServiceUserMedicationDto })
  @ApiMedicationStandardResponses()
  update(
    @CurrentUser() user: RequestUser,
    @Param('id') serviceUserId: string,
    @Param('medicationId') medicationId: string,
    @Body() dto: UpdateServiceUserMedicationDto,
    @Req() req: Request,
  ) {
    return this.service.update(user.id, serviceUserId, medicationId, dto, getRequestAuditMeta(req), user.permissions);
  }

  @Delete(':medicationId')
  @AnyPermission('service_users.medications.delete', 'service_users.delete')
  @ApiOperation({ summary: 'Soft-delete medication' })
  @ApiParam({ name: 'id', description: 'Service user UUID' })
  @ApiParam({ name: 'medicationId', description: 'Medication UUID' })
  @ApiOkResponse({ type: ServiceUserMedicationDeleteResponseDto })
  @ApiMedicationStandardResponses()
  remove(
    @CurrentUser() user: RequestUser,
    @Param('id') serviceUserId: string,
    @Param('medicationId') medicationId: string,
    @Req() req: Request,
  ) {
    return this.service.remove(user.id, serviceUserId, medicationId, getRequestAuditMeta(req));
  }

  @Post(':medicationId/restore')
  @HttpCode(HttpStatus.OK)
  @AnyPermission(
    'service_users.medications.delete',
    'service_users.medications.update',
    'service_users.update',
  )
  @ApiOperation({ summary: 'Restore an archived (soft-deleted) medication' })
  @ApiParam({ name: 'id', description: 'Service user UUID' })
  @ApiParam({ name: 'medicationId', description: 'Medication UUID' })
  @ApiOkResponse({ type: ServiceUserMedicationDto })
  @ApiMedicationStandardResponses()
  restore(
    @CurrentUser() user: RequestUser,
    @Param('id') serviceUserId: string,
    @Param('medicationId') medicationId: string,
    @Req() req: Request,
  ) {
    return this.service.restore(user.id, serviceUserId, medicationId, getRequestAuditMeta(req));
  }

  @Patch(':medicationId/status')
  @AnyPermission(
    'service_users.medications.status.update',
    'service_users.medications.update',
    'service_users.update',
  )
  @ApiOperation({ summary: 'Update medication workflow status' })
  @ApiParam({ name: 'id', description: 'Service user UUID' })
  @ApiParam({ name: 'medicationId', description: 'Medication UUID' })
  @ApiOkResponse({ type: ServiceUserMedicationStatusPatchResponseDto })
  @ApiMedicationStandardResponses()
  patchStatus(
    @CurrentUser() user: RequestUser,
    @Param('id') serviceUserId: string,
    @Param('medicationId') medicationId: string,
    @Body() dto: UpdateMedicationStatusDto,
    @Req() req: Request,
  ) {
    return this.service.patchStatus(user.id, serviceUserId, medicationId, dto, getRequestAuditMeta(req));
  }
}
