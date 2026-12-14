import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsDateString,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  MinLength,
  ValidateNested,
} from 'class-validator';

/** A council / NHS commissioned package with no private quote: their confirmation. */
export class CommissioningConfirmationDto {
  @ApiProperty({ description: "The commissioner's reference (e.g. the council's package or care order reference)" })
  @IsString()
  @MinLength(3)
  @MaxLength(120)
  reference!: string;

  @ApiPropertyOptional({ description: 'Who commissioned it (defaults to the referring organisation)' })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  commissionedBy?: string;

  @ApiPropertyOptional({ description: 'Date the commissioning was confirmed (default today)' })
  @IsOptional()
  @IsDateString()
  confirmedOn?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  note?: string;
}

/** POST /crm/enquiries/:id/convert — the one conversion flow (RP-10). Send an Idempotency-Key header. */
export class ConvertEnquiryDto {
  @ApiPropertyOptional({ description: 'Accepted quotation version to convert from (default: the latest accepted)' })
  @IsOptional()
  @IsUUID()
  quotationVersionId?: string;

  @ApiPropertyOptional({ type: CommissioningConfirmationDto, description: 'Required when the enquiry has no accepted quote' })
  @IsOptional()
  @ValidateNested()
  @Type(() => CommissioningConfirmationDto)
  commissioning?: CommissioningConfirmationDto;

  @ApiPropertyOptional({ description: 'Service start date (default: the quote proposed start, else the requested start)' })
  @IsOptional()
  @IsDateString()
  serviceStartDate?: string;

  @ApiPropertyOptional({ description: 'Also create the draft care package from the accepted quote (default true)' })
  @IsOptional()
  @IsBoolean()
  createCarePackage?: boolean;

  @ApiPropertyOptional({
    description: 'Make the person Active now (care-start readiness applies). Default false: they stay Pre-admission and onboarding continues.',
  })
  @IsOptional()
  @IsBoolean()
  activate?: boolean;

  @ApiPropertyOptional({ description: 'Manager override reason for unmet hard care-start gates (with activate)' })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  overrideReason?: string;

  @ApiPropertyOptional({ description: 'A4: create a new person even though a likely duplicate exists' })
  @IsOptional()
  @IsBoolean()
  confirmDuplicate?: boolean;
}
