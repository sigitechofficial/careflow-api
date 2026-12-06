import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsEmail,
  IsOptional,
  IsString,
  IsUUID,
  ValidateNested,
} from 'class-validator';

export class EmailInvoiceToServiceUserDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  serviceUserId!: string;

  @ApiPropertyOptional({
    description:
      'When set, email only this funder’s share. Pass a funder UUID, or "direct" for Direct/family lines.',
  })
  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  funderId?: string;

  @ApiPropertyOptional({
    description: 'Override recipient. Defaults to funding billing contact, then service user email.',
  })
  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsEmail()
  toEmail?: string;

  @ApiPropertyOptional({
    description: 'Also mark the invoice run as sent after a successful email.',
    default: true,
  })
  @IsOptional()
  @IsBoolean()
  markSent?: boolean;
}

/** One invoice recipient on a run: a service user's invoice, or one funder's share of it. */
export class InvoiceRunRecipientDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  serviceUserId!: string;

  @ApiPropertyOptional({
    description: 'Funder UUID, or "direct" for Direct/family lines. Omit when the invoice has one payer.',
  })
  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  funderId?: string;
}

/**
 * RP-26: email the run's invoices to their bill-to recipients (all, or the ones listed). Each email
 * is sent and audited (EMAIL_SENT) like a single invoice email; recipients without an email address
 * are reported as skipped.
 */
export class EmailInvoiceRunDto {
  @ApiPropertyOptional({
    type: [InvoiceRunRecipientDto],
    description: 'Recipients to email. Omit to email every recipient that has an email address.',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(2000)
  @ValidateNested({ each: true })
  @Type(() => InvoiceRunRecipientDto)
  recipients?: InvoiceRunRecipientDto[];

  @ApiPropertyOptional({
    description: 'When the run is Locked, also record it as sent once at least one email went out.',
    default: true,
  })
  @IsOptional()
  @IsBoolean()
  markSent?: boolean;
}
