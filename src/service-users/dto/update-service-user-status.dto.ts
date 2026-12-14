import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsDateString, IsOptional, IsString, IsUUID, MaxLength, MinLength } from 'class-validator';

export class UpdateServiceUserStatusDto {
  @ApiProperty()
  @IsUUID()
  statusId!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  reason?: string;

  /** RP-12: reason for making the person Active before the care-start readiness checks are met (manager override). */
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  overrideReason?: string;
}

/**
 * RP-63: make a person Active (POST /service-users/:id/activate, `service_users.care_start.activate`).
 * The care-start readiness checks apply; a manager with the override permission may give a reason.
 */
export class ActivateServiceUserDto {
  @ApiPropertyOptional({ description: 'Note kept with the status change in the audit log' })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  reason?: string;

  @ApiPropertyOptional({ description: 'Reason for starting care before the readiness checks are met (needs service_users.care_start.override)' })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  overrideReason?: string;
}

/** RP-12: re-admit a discharged person as Pre-admission. */
export class ReadmitServiceUserDto {
  @ApiProperty({ minLength: 10 })
  @IsString()
  @MinLength(10)
  @MaxLength(2000)
  reason!: string;

  @ApiPropertyOptional({ description: 'New service start date (YYYY-MM-DD)' })
  @IsOptional()
  @IsDateString()
  serviceStartDate?: string;
}
