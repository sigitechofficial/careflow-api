import { Body, Controller, Get, HttpCode, HttpStatus, Param, Post, Req, UseGuards } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiExtraModels,
  ApiOperation,
  ApiParam,
  ApiTags,
} from '@nestjs/swagger';
import { ApiEnvelopeOkResponse } from '../common/decorators/api-envelope-ok-response.decorator';
import { MEDICATION_SUPPLY_BUNDLE_ENVELOPE_EXAMPLE } from '../common/swagger/medication-api.examples';
import type { Request } from 'express';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { PermissionsGuard } from '../common/guards/permissions.guard';
import { AnyPermission } from '../common/decorators/permissions.decorator';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import type { RequestUser } from '../common/decorators/current-user.decorator';
import { getRequestAuditMeta } from '../common/utils/request-audit-meta.util';
import { ApiMedicationStandardResponses } from '../common/decorators/api-standard-responses.decorator';
import { MedicationSupplyService } from './medication-supply.service';
import { CreateMedicationSupplyDeliveryDto } from './dto/create-medication-supply-delivery.dto';
import { RecordStockMovementDto } from './dto/record-stock-movement.dto';
import {
  MedicationSupplyBundleResponseDto,
  MedicationSupplyDeliveryDto,
} from './dto/medication-supply-response.dto';
import { RecordScopeGuard } from '../common/scope/record-scope.guard';
import { ServiceUserScope } from '../common/scope/record-scope.decorator';

@ApiTags('Medication Supply')
@ApiBearerAuth()
@ApiExtraModels(MedicationSupplyBundleResponseDto)
@UseGuards(JwtAuthGuard, PermissionsGuard, RecordScopeGuard)
@ServiceUserScope('id')
@Controller('service-users/:id/medication-supply')
export class MedicationSupplyController {
  constructor(private readonly service: MedicationSupplyService) {}

  @Get()
  @AnyPermission(
    'service_users.medications.read',
    'service_users.medications.chart.read',
    'service_users.read',
  )
  @ApiOperation({
    summary: 'Supply cards and recent deliveries per medication',
    description: 'Regular active medications with supply summary stats and delivery history.',
  })
  @ApiParam({ name: 'id', description: 'Service user UUID' })
  @ApiEnvelopeOkResponse({
    description: 'Supply cards per regular medication with summaries and recent deliveries',
    example: MEDICATION_SUPPLY_BUNDLE_ENVELOPE_EXAMPLE,
    innerType: MedicationSupplyBundleResponseDto,
  })
  @ApiMedicationStandardResponses()
  getBundle(@Param('id') serviceUserId: string) {
    return this.service.getBundle(serviceUserId);
  }

  @Post('deliveries')
  @HttpCode(HttpStatus.CREATED)
  @AnyPermission(
    'service_users.medications.update',
    'service_users.update',
    'service_users.medications.create',
  )
  @ApiOperation({
    summary: 'Log medication supply delivery (not administration)',
    description: 'Books in blister cycle, bottle, or prescription quantity — parallel to MAR events.',
  })
  @ApiParam({ name: 'id', description: 'Service user UUID' })
  @ApiCreatedResponse({ type: MedicationSupplyDeliveryDto })
  @ApiMedicationStandardResponses()
  createDelivery(
    @CurrentUser() user: RequestUser,
    @Param('id') serviceUserId: string,
    @Body() dto: CreateMedicationSupplyDeliveryDto,
    @Req() req: Request,
  ) {
    return this.service.createDelivery(user.id, serviceUserId, dto, getRequestAuditMeta(req));
  }

  @Get(':medicationId/stock')
  @AnyPermission(
    'service_users.medications.read',
    'service_users.medications.chart.read',
    'service_users.read',
  )
  @ApiOperation({
    summary: 'Stock ledger and balance for one medicine (controlled-drug register)',
    description:
      'Every movement: deliveries received, doses given, corrections reversed, returns, destruction and count corrections. The balance is derived from the ledger (null until a receipt opens it).',
  })
  @ApiParam({ name: 'id', description: 'Service user UUID' })
  @ApiParam({ name: 'medicationId', description: 'Service user medication UUID' })
  @ApiMedicationStandardResponses()
  getStockLedger(@Param('id') serviceUserId: string, @Param('medicationId') medicationId: string) {
    return this.service.getStockLedger(serviceUserId, medicationId);
  }

  @Post(':medicationId/stock-movements')
  @HttpCode(HttpStatus.CREATED)
  @AnyPermission('service_users.medications.update', 'service_users.medications.create')
  @ApiOperation({
    summary: 'Record a return, destruction or count correction',
    description: 'Needs a reason; a controlled drug also needs a witness. Audited.',
  })
  @ApiParam({ name: 'id', description: 'Service user UUID' })
  @ApiParam({ name: 'medicationId', description: 'Service user medication UUID' })
  @ApiMedicationStandardResponses()
  recordStockMovement(
    @CurrentUser() user: RequestUser,
    @Param('id') serviceUserId: string,
    @Param('medicationId') medicationId: string,
    @Body() dto: RecordStockMovementDto,
    @Req() req: Request,
  ) {
    return this.service.recordStockMovement(user.id, serviceUserId, medicationId, dto, getRequestAuditMeta(req));
  }
}
