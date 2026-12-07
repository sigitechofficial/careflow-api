import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsDateString,
  IsEnum,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  Min,
  ValidateNested,
  MinLength,
} from 'class-validator';
import { PaymentRecordStatus, PaymentType } from '@prisma/client';

export class PaymentsQueryDto {
  @ApiPropertyOptional({
    description:
      'Scope to payments allocated to invoice runs that include service users at this location; unmatched payments remain visible',
  })
  @IsOptional()
  @IsUUID()
  locationId?: string;
}

export class PaymentAllocationInputDto {
  /** RP-34: the one payer's invoice (InvoiceDocument) this money pays. */
  @IsUUID()
  invoiceDocumentId!: string;

  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  amount!: number;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  notes?: string;
}

export class CreatePaymentDto {
  @IsString()
  @MaxLength(120)
  reference!: string;

  @IsEnum(PaymentType)
  paymentType!: PaymentType;

  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  amount!: number;

  @IsOptional()
  @IsDateString()
  receivedDate?: string;

  @IsOptional()
  @IsEnum(PaymentRecordStatus)
  recordStatus?: PaymentRecordStatus;

  @IsOptional()
  @IsUUID()
  funderId?: string;

  @ApiPropertyOptional({
    description:
      'When recording against a service-user invoice, tag the payment so paid is attributed to that person',
  })
  @IsOptional()
  @IsUUID()
  serviceUserId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  notes?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50)
  @ValidateNested({ each: true })
  @Type(() => PaymentAllocationInputDto)
  allocations?: PaymentAllocationInputDto[];
}

export class AddPaymentAllocationDto {
  /** RP-34: the one payer's invoice (InvoiceDocument) this money pays. */
  @IsUUID()
  invoiceDocumentId!: string;

  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  amount!: number;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  notes?: string;
}

/** RP-35: why an allocation is reversed (kept on the allocation and in the audit trail). */
export class ReversePaymentAllocationDto {
  @IsString()
  @MinLength(5)
  @MaxLength(2000)
  reason!: string;
}
