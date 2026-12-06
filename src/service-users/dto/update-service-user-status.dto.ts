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
