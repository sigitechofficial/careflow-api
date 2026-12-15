import { ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsBoolean,
  IsEmail,
  IsISO8601,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';

export class UpsertEmployeePortalAccountDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsEmail()
  email?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  isEnabled?: boolean;
}

/**
 * SET-2: let this carer sign in to the Care app outside their shift times until `until` (General settings ›
 * Restrict login to shift times). `until: null` ends it now.
 */
export class SetShiftLoginOverrideDto {
  @ApiPropertyOptional({
    nullable: true,
    description: 'ISO time; at most 7 days ahead. null ends the override.',
  })
  @IsOptional()
  @IsISO8601()
  until?: string | null;

  @ApiPropertyOptional({
    description:
      'Why the office let the carer in (kept with the override and in the audit log).',
  })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}
