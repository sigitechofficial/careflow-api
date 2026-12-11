import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Put,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { PermissionsGuard } from '../common/guards/permissions.guard';
import { AnyPermission } from '../common/decorators/permissions.decorator';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import type { RequestUser } from '../common/decorators/current-user.decorator';
import { RecordScopeGuard } from '../common/scope/record-scope.guard';
import { ServiceUserScope } from '../common/scope/record-scope.decorator';
import { AuditLogsService } from '../audit-logs/audit-logs.service';
import { AuditModule } from '../audit-logs/enums/audit-module.enum';
import { AuditAction } from '../audit-logs/enums/audit-action.enum';
import { ObservationThresholdsService } from './observation-thresholds.service';
import { SaveObservationRangeDto, SetMultipleReadingsDto } from './dto/observation-range.dto';

/** OB-V1 / OB-V2 (D40): Settings › Observation ranges (normal, critical, accepted) for the organisation. */
@ApiTags('Observation ranges')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('settings/observation-ranges')
export class ObservationRangesController {
  constructor(
    private readonly thresholds: ObservationThresholdsService,
    private readonly audit: AuditLogsService,
  ) {}

  @Get()
  @AnyPermission('settings.general.read', 'lookups.read')
  @ApiOperation({ summary: 'Observation ranges for the organisation' })
  list() {
    return this.thresholds.listOrganisation();
  }

  @Put(':observationTypeId')
  @AnyPermission('settings.general.update', 'lookups.manage')
  @ApiOperation({ summary: 'Save one organisation observation range' })
  async save(
    @CurrentUser() user: RequestUser,
    @Param('observationTypeId', ParseUUIDPipe) observationTypeId: string,
    @Body() dto: SaveObservationRangeDto,
  ) {
    const saved = await this.thresholds.save(
      user.id,
      observationTypeId,
      null,
      dto,
    );
    await this.audit.logAudit({
      userId: user.id,
      module: AuditModule.SETTINGS,
      action: AuditAction.OBSERVATION_RANGE_UPDATED,
      recordType: 'ObservationThreshold',
      recordId: saved.id,
      description: `Observation range (${dto.field}) updated for the organisation`,
      newValues: { ...dto },
    });
    return saved;
  }

  @Put(':observationTypeId/multiple-readings')
  @AnyPermission('settings.general.update', 'lookups.manage')
  @ApiOperation({ summary: 'Allow or stop more than one reading of this type per visit (FL2)' })
  async setMultipleReadings(
    @CurrentUser() user: RequestUser,
    @Param('observationTypeId', ParseUUIDPipe) observationTypeId: string,
    @Body() dto: SetMultipleReadingsDto,
  ) {
    const r = await this.thresholds.setMultipleReadings(observationTypeId, dto.allowsMultipleReadings);
    await this.audit.logAudit({
      userId: user.id,
      module: AuditModule.SETTINGS,
      action: AuditAction.OBSERVATION_RANGE_UPDATED,
      recordType: 'ObservationType',
      recordId: observationTypeId,
      description: `${r.name}: ${dto.allowsMultipleReadings ? 'can' : 'cannot'} be recorded more than once per visit`,
      oldValues: { allowsMultipleReadings: r.previous },
      newValues: { allowsMultipleReadings: dto.allowsMultipleReadings },
    });
    return { observationTypeId, allowsMultipleReadings: r.allowsMultipleReadings };
  }
}

/** A client's own observation ranges, over the organisation's. */
@ApiTags('Observation ranges')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard, RecordScopeGuard)
@ServiceUserScope('id')
@Controller('service-users/:id/observation-ranges')
export class ServiceUserObservationRangesController {
  constructor(
    private readonly thresholds: ObservationThresholdsService,
    private readonly audit: AuditLogsService,
  ) {}

  @Get()
  @AnyPermission('service_users.observations.read', 'service_users.read')
  list(@Param('id', ParseUUIDPipe) serviceUserId: string) {
    return this.thresholds.listForClient(serviceUserId);
  }

  @Put(':observationTypeId')
  @AnyPermission('service_users.update')
  async save(
    @CurrentUser() user: RequestUser,
    @Param('id', ParseUUIDPipe) serviceUserId: string,
    @Param('observationTypeId', ParseUUIDPipe) observationTypeId: string,
    @Body() dto: SaveObservationRangeDto,
  ) {
    const saved = await this.thresholds.save(
      user.id,
      observationTypeId,
      serviceUserId,
      dto,
    );
    await this.audit.logAudit({
      userId: user.id,
      module: AuditModule.SETTINGS,
      action: AuditAction.OBSERVATION_RANGE_UPDATED,
      recordType: 'ObservationThreshold',
      recordId: saved.id,
      description: `Observation range (${dto.field}) set for a client`,
      newValues: { ...dto, serviceUserId },
    });
    return saved;
  }

  @Delete(':observationTypeId/:field')
  @AnyPermission('service_users.update')
  async remove(
    @CurrentUser() user: RequestUser,
    @Param('id', ParseUUIDPipe) serviceUserId: string,
    @Param('observationTypeId', ParseUUIDPipe) observationTypeId: string,
    @Param('field') field: string,
  ) {
    const res = await this.thresholds.removeForClient(
      serviceUserId,
      observationTypeId,
      field,
    );
    await this.audit.logAudit({
      userId: user.id,
      module: AuditModule.SETTINGS,
      action: AuditAction.OBSERVATION_RANGE_REMOVED,
      recordType: 'ObservationThreshold',
      recordId: observationTypeId,
      description: `Client observation range (${field}) removed; the organisation's applies`,
      oldValues: { serviceUserId, field },
    });
    return res;
  }
}
