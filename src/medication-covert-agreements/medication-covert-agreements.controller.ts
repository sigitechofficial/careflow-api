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
import { CreateCovertAgreementDto, EndCovertAgreementDto } from './dto/covert-agreement.dto';
import { MedicationCovertAgreementsService } from './medication-covert-agreements.service';

@ApiTags('Covert medication agreements')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard, RecordScopeGuard)
@ServiceUserScope('id')
@Controller('service-users/:id/medication-covert-agreements')
export class MedicationCovertAgreementsController {
  constructor(private readonly service: MedicationCovertAgreementsService) {}

  @Get()
  @AnyPermission('service_users.medications.read', 'service_users.read')
  @ApiOperation({ summary: 'Covert medication agreements for this person, newest first (ended ones included)' })
  @ApiMedicationStandardResponses()
  list(@Param('id', ParseUUIDPipe) serviceUserId: string) {
    return this.service.list(serviceUserId);
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @AnyPermission('service_users.medications.update', 'service_users.update')
  @ApiOperation({ summary: 'Record a best-interests decision to give a medicine covertly', description: 'Ends the agreement in force for that medicine, so a review is recorded as a new decision.' })
  @ApiMedicationStandardResponses()
  create(
    @CurrentUser() user: RequestUser,
    @Param('id', ParseUUIDPipe) serviceUserId: string,
    @Body() dto: CreateCovertAgreementDto,
    @Req() req: Request,
  ) {
    return this.service.create(user.id, serviceUserId, dto, getRequestAuditMeta(req));
  }

  @Post(':agreementId/end')
  @HttpCode(HttpStatus.OK)
  @AnyPermission('service_users.medications.update', 'service_users.update')
  @ApiOperation({ summary: 'End a covert medication agreement (the medicine is no longer given covertly)' })
  @ApiMedicationStandardResponses()
  end(
    @CurrentUser() user: RequestUser,
    @Param('id', ParseUUIDPipe) serviceUserId: string,
    @Param('agreementId', ParseUUIDPipe) agreementId: string,
    @Body() dto: EndCovertAgreementDto,
    @Req() req: Request,
  ) {
    return this.service.end(user.id, serviceUserId, agreementId, dto, getRequestAuditMeta(req));
  }
}
