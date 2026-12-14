import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Query, Req, Res, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiProduces, ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { IsBoolean, IsIn, IsNumber, IsOptional, IsString, IsUUID, MaxLength, Min, MinLength } from 'class-validator';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { PermissionsGuard } from '../common/guards/permissions.guard';
import { AnyPermission, Permissions } from '../common/decorators/permissions.decorator';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import type { RequestUser } from '../common/decorators/current-user.decorator';
import { getRequestAuditMeta } from '../common/utils/request-audit-meta.util';
import { RecordScopeGuard } from '../common/scope/record-scope.guard';
import { OrganisationScope } from '../common/scope/record-scope.decorator';
import {
  BILLING_ORGANISATION_RECORD_MESSAGE,
  BILLING_ORGANISATION_SCOPE_PERMISSION,
} from '../common/scope/organisation-scope-permissions';
import { InvoiceCorrectionsService } from './invoice-corrections.service';

class ReasonDto {
  @IsString() @MinLength(5) @MaxLength(2000) reason!: string;
}
class CreditNoteDto {
  @IsIn(['FULL', 'PARTIAL']) kind!: 'FULL' | 'PARTIAL';
  @IsOptional() @IsNumber({ maxDecimalPlaces: 2 }) @Min(0.01) amount?: number;
  @IsString() @MinLength(5) @MaxLength(2000) reason!: string;
  @IsOptional() @IsBoolean() rebillVisits?: boolean;
}
class SupplementaryChargeDto {
  @IsNumber({ maxDecimalPlaces: 2 }) @Min(0.01) amount!: number;
  @IsString() @MinLength(5) @MaxLength(500) description!: string;
  @IsOptional() @IsString() chargeDate?: string;
}
class DisputeDto {
  @IsString() @MinLength(5) @MaxLength(2000) reason!: string;
  @IsOptional() @IsUUID() ownerId?: string;
}
class ResolveDisputeDto {
  @IsString() @MinLength(5) @MaxLength(2000) resolution!: string;
}

/**
 * RP-27: correcting one payer's invoice (RP-34). Invoices belong to invoice runs, which are
 * organisation-wide (RP-40), so these are organisation finance actions.
 */
@ApiTags('Billing — Invoice corrections')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard, RecordScopeGuard)
@OrganisationScope(BILLING_ORGANISATION_SCOPE_PERMISSION, BILLING_ORGANISATION_RECORD_MESSAGE)
@Controller('billing/invoices')
export class InvoiceCorrectionsController {
  constructor(private readonly service: InvoiceCorrectionsService) {}

  @Get('credit-notes/export')
  @Permissions('billing.invoice_runs.read')
  @ApiProduces('text/csv')
  @ApiOperation({ summary: 'Issued credit notes as CSV (?from=&to= YYYY-MM-DD)' })
  async exportCreditNotes(@Res() res: Response, @Query('from') from?: string, @Query('to') to?: string) {
    const csv = await this.service.exportCreditNotesCsv(from, to);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="credit-notes.csv"');
    res.send(csv);
  }

  @Get('run/:id')
  @Permissions('billing.invoice_runs.read')
  @ApiOperation({ summary: 'Each payer invoice on a run, with credit notes, supplementary charges, void and dispute' })
  forRun(@Param('id', ParseUUIDPipe) id: string) {
    return this.service.forRun(id);
  }

  @Get(':id')
  @Permissions('billing.invoice_runs.read')
  @ApiOperation({ summary: 'One payer invoice with its corrections' })
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.service.getInvoice(id);
  }

  @Post(':id/void')
  @Permissions('billing.invoices.correct')
  @ApiOperation({ summary: 'Void an invoice before it is sent or paid (reason; its visits go to the next run)' })
  void(@CurrentUser() user: RequestUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ReasonDto, @Req() req: Request) {
    return this.service.voidInvoice(user, id, dto.reason, getRequestAuditMeta(req));
  }

  @Post(':id/credit-notes')
  @AnyPermission('billing.invoices.correct', 'billing.invoices.credit_approve')
  @ApiOperation({ summary: 'Ask for a credit note (full or partial); someone else approves it (RP-37)' })
  credit(@CurrentUser() user: RequestUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: CreditNoteDto, @Req() req: Request) {
    return this.service.requestCreditNote(user, id, dto, getRequestAuditMeta(req));
  }

  @Post(':id/supplementary-charges')
  @Permissions('billing.invoices.correct')
  @ApiOperation({ summary: 'Add a supplementary charge for what was under-billed (billed on the next run)' })
  supplementary(
    @CurrentUser() user: RequestUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: SupplementaryChargeDto,
    @Req() req: Request,
  ) {
    return this.service.addSupplementaryCharge(user, id, dto, getRequestAuditMeta(req));
  }

  @Post(':id/dispute')
  @Permissions('billing.invoices.correct')
  @ApiOperation({ summary: 'Record that the payer disputes the invoice (reason, owner)' })
  dispute(@CurrentUser() user: RequestUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: DisputeDto, @Req() req: Request) {
    return this.service.dispute(user, id, dto, getRequestAuditMeta(req));
  }

  @Post(':id/resolve-dispute')
  @Permissions('billing.invoices.correct')
  @ApiOperation({ summary: 'Resolve a dispute (by a credit note or a confirmation), with how it was resolved' })
  resolve(@CurrentUser() user: RequestUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ResolveDisputeDto, @Req() req: Request) {
    return this.service.resolveDispute(user, id, dto, getRequestAuditMeta(req));
  }
}
