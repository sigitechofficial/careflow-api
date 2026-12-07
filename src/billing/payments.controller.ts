import { Body, Controller, Get, Param, Post, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { PermissionsGuard } from '../common/guards/permissions.guard';
import { RecordScopeGuard } from '../common/scope/record-scope.guard';
import { OrganisationScope, ServiceUserScope } from '../common/scope/record-scope.decorator';
import {
  BILLING_ORGANISATION_RECORD_MESSAGE,
  BILLING_ORGANISATION_SCOPE_PERMISSION,
} from '../common/scope/organisation-scope-permissions';
import { AnyPermission, Permissions } from '../common/decorators/permissions.decorator';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import type { RequestUser } from '../common/decorators/current-user.decorator';
import { PaymentsService } from './payments.service';
import { AddPaymentAllocationDto, CreatePaymentDto, PaymentsQueryDto, ReversePaymentAllocationDto } from './dto/payments.dto';

@ApiTags('Billing — Payments')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard, RecordScopeGuard)
// RP-40: payments are money received by the organisation (a council remittance covers people of every
// branch) and are allocated to invoice runs, which are organisation-wide; receivables and aged debt
// are organisation figures. Company-wide users or holders of billing.scope.organisation only.
@OrganisationScope(BILLING_ORGANISATION_SCOPE_PERMISSION, BILLING_ORGANISATION_RECORD_MESSAGE)
@Controller('billing/payments')
export class PaymentsController {
  constructor(private readonly service: PaymentsService) {}

  @Get('summary')
  @Permissions('billing.payments.read')
  @ApiOperation({ summary: 'Payments summary for dashboard and aged debt' })
  summary() {
    return this.service.getSummary();
  }

  @Get('aged-debt')
  @Permissions('billing.payments.read')
  @ApiOperation({ summary: 'Aged receivables buckets' })
  agedDebt() {
    return this.service.getAgedDebt();
  }

  @Get('aged-debt/by-payer')
  @Permissions('billing.payments.read')
  @ApiOperation({ summary: 'RP-34: aged debt per payer (funder or client), from each invoice balance' })
  agedDebtByPayer() {
    return this.service.getAgedDebtByPayer();
  }

  @Get('statement/:serviceUserId')
  @AnyPermission('billing.payments.read', 'billing.invoice_runs.read')
  // A person's statement follows the person (branch users reach their own people; 404 otherwise).
  @ServiceUserScope('serviceUserId')
  @ApiOperation({ summary: "RP-34: statement of account for a person: each payer's invoices, payments, credits and balance" })
  statement(@Param('serviceUserId') serviceUserId: string) {
    return this.service.statementForServiceUser(serviceUserId);
  }

  @Get('outstanding-invoices')
  @Permissions('billing.payments.read')
  @ApiOperation({ summary: 'Locked/sent invoice runs with outstanding balance' })
  outstandingInvoices(@Query('locationId') locationId?: string) {
    return this.service.listOutstandingInvoiceRuns(locationId);
  }

  @Get()
  @Permissions('billing.payments.read')
  @ApiOperation({ summary: 'List payments' })
  list(@Query() query: PaymentsQueryDto) {
    return this.service.list(query);
  }

  @Get(':id')
  @Permissions('billing.payments.read')
  @ApiOperation({ summary: 'Get payment with allocations' })
  getById(@Param('id') id: string) {
    return this.service.getById(id);
  }

  @Post()
  @Permissions('billing.payments.manage')
  @ApiOperation({ summary: 'Record a payment and optional invoice allocations' })
  create(@CurrentUser() user: RequestUser, @Body() dto: CreatePaymentDto) {
    return this.service.create(user.id, dto);
  }

  @Post(':id/allocations')
  @Permissions('billing.payments.manage')
  @ApiOperation({ summary: 'Allocate payment to an invoice run' })
  addAllocation(
    @CurrentUser() user: RequestUser,
    @Param('id') id: string,
    @Body() dto: AddPaymentAllocationDto,
  ) {
    return this.service.addAllocation(user.id, id, dto);
  }

  @Post(':id/allocations/:allocationId/reverse')
  @Permissions('billing.payments.manage')
  @ApiOperation({ summary: 'RP-35: reverse an allocation (never deleted; reason required; audited)' })
  reverseAllocation(
    @CurrentUser() user: RequestUser,
    @Param('id') id: string,
    @Param('allocationId') allocationId: string,
    @Body() dto: ReversePaymentAllocationDto,
  ) {
    return this.service.reverseAllocation(user.id, id, allocationId, dto.reason);
  }

}
