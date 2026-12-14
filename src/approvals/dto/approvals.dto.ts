import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsIn, IsInt, IsObject, IsOptional, IsString, Max, MaxLength, Min, MinLength } from 'class-validator';

export class ApprovalsQueryDto {
  @ApiPropertyOptional({ description: 'PENDING (default), APPROVED, REJECTED, CANCELLED, SUPERSEDED or ALL' })
  @IsOptional()
  @IsString()
  status?: string;

  @ApiPropertyOptional({ description: 'INVOICE_RUN, FUNDING, BILLABLE_OVERRIDE, QUOTE, RATE_CHANGE, CREDIT_NOTE' })
  @IsOptional()
  @IsString()
  kind?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  locationId?: string;

  @ApiPropertyOptional({ description: 'Only requests about this record (invoice run, funding line, visit, quote version …)' })
  @IsOptional()
  @IsString()
  subjectId?: string;

  @ApiPropertyOptional({ description: 'true = only requests I asked for' })
  @IsOptional()
  @IsIn(['true', 'false'])
  mine?: string;

  @ApiPropertyOptional({ minimum: 1, maximum: 500 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(500)
  limit?: number;
}

export class ApproveRequestDto {
  @ApiPropertyOptional({ description: 'Optional note recorded with the approval' })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  reason?: string;
}

export class RejectRequestDto {
  @ApiProperty({ description: 'Why the request is rejected (at least 5 characters)' })
  @IsString()
  @MinLength(5)
  @MaxLength(2000)
  reason!: string;
}

export class CancelRequestDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  reason?: string;
}

/** PUT /settings/financial-approvals: { INVOICE_RUN: { requireSecondPerson, threshold }, ... } (checked in the service). */
export class UpdateFinancialApprovalPolicyDto {
  @ApiProperty({
    description: 'Approval kind -> { requireSecondPerson: boolean, threshold: "250.00" | null (any amount) }',
    example: { INVOICE_RUN: { requireSecondPerson: true, threshold: null } },
  })
  @IsObject()
  policy!: Record<string, unknown>;
}
