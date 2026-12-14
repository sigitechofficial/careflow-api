import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsEnum, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';
import { MedicationAdministrationStatus } from '@prisma/client';

export class UpdateMedicationAdministrationEventDto {
  @ApiPropertyOptional({ description: 'MAR short code — maps to status enum' })
  @IsOptional()
  @IsString()
  @MaxLength(20)
  statusCode?: string;

  @ApiPropertyOptional({ enum: MedicationAdministrationStatus })
  @IsOptional()
  @IsEnum(MedicationAdministrationStatus)
  status?: MedicationAdministrationStatus;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  reason?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  notes?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(500)
  correctionReason?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  correctionNotes?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(100)
  doseGiven?: string;

  @ApiPropertyOptional({
    maxLength: 1000,
    description:
      'M-6: why a PRN dose is given inside its minimum gap or over its 24-hour maximum (at least 10 characters). Only accepted when PRN_LIMIT_RULE is "Allow with a reason"; the dose is then marked for review. With "Block" the dose gets 409 PRN_TOO_SOON / PRN_MAX_REACHED.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  prnOverrideReason?: string;
}
