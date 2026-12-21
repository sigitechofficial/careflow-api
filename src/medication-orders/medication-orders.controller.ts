import { Body, Controller, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { PermissionsGuard } from '../common/guards/permissions.guard';
import { AnyPermission } from '../common/decorators/permissions.decorator';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import type { RequestUser } from '../common/decorators/current-user.decorator';
import { getRequestAuditMeta } from '../common/utils/request-audit-meta.util';
import { ApiMedicationStandardResponses } from '../common/decorators/api-standard-responses.decorator';
import { RecordScopeGuard } from '../common/scope/record-scope.guard';
import { ServiceUserScope } from '../common/scope/record-scope.decorator';
import { CancelMedicationOrderDto, CreateMedicationOrderDto, ReceiveMedicationOrderDto } from './dto/medication-order.dto';
import { MedicationOrdersService } from './medication-orders.service';

@ApiTags('Pharmacy orders')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard, RecordScopeGuard)
@ServiceUserScope('id')
@Controller('service-users/:id/medication-orders')
export class MedicationOrdersController {
  constructor(private readonly service: MedicationOrdersService) {}

  @Get()
  @AnyPermission('service_users.medications.read', 'service_users.read')
  @ApiOperation({ summary: 'Pharmacy orders for this person, newest first' })
  @ApiMedicationStandardResponses()
  list(@Param('id', ParseUUIDPipe) serviceUserId: string) {
    return this.service.list(serviceUserId);
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @AnyPermission('service_users.medications.update', 'service_users.update')
  @ApiOperation({ summary: 'Record an order placed with the pharmacy' })
  @ApiMedicationStandardResponses()
  create(
    @CurrentUser() user: RequestUser,
    @Param('id', ParseUUIDPipe) serviceUserId: string,
    @Body() dto: CreateMedicationOrderDto,
    @Req() req: Request,
  ) {
    return this.service.create(user.id, serviceUserId, dto, getRequestAuditMeta(req));
  }

  @Post(':orderId/receive')
  @HttpCode(HttpStatus.OK)
  @AnyPermission('service_users.medications.update', 'service_users.update')
  @ApiOperation({ summary: 'Mark an order as received', description: 'Does not add stock: record each medicine’s quantity as a delivery.' })
  @ApiMedicationStandardResponses()
  receive(
    @CurrentUser() user: RequestUser,
    @Param('id', ParseUUIDPipe) serviceUserId: string,
    @Param('orderId', ParseUUIDPipe) orderId: string,
    @Body() dto: ReceiveMedicationOrderDto,
    @Req() req: Request,
  ) {
    return this.service.receive(user.id, serviceUserId, orderId, dto, getRequestAuditMeta(req));
  }

  @Post(':orderId/cancel')
  @HttpCode(HttpStatus.OK)
  @AnyPermission('service_users.medications.update', 'service_users.update')
  @ApiOperation({ summary: 'Cancel an outstanding order' })
  @ApiMedicationStandardResponses()
  cancel(
    @CurrentUser() user: RequestUser,
    @Param('id', ParseUUIDPipe) serviceUserId: string,
    @Param('orderId', ParseUUIDPipe) orderId: string,
    @Body() dto: CancelMedicationOrderDto,
    @Req() req: Request,
  ) {
    return this.service.cancel(user.id, serviceUserId, orderId, dto, getRequestAuditMeta(req));
  }
}
