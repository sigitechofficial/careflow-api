import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsBoolean, IsOptional, IsString, MaxLength } from 'class-validator';

export class PatchServiceUserFundingRefsDto {
  @ApiPropertyOptional({ maxLength: 120 })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  socialServicesRef?: string | null;

  @ApiPropertyOptional({ maxLength: 50 })
  @IsOptional()
  @IsString()
  @MaxLength(50)
  nhsNumber?: string | null;

  /** SU-2: save an NHS number that is already on another person's record (setting "warn"). */
  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  confirmDuplicateNhs?: boolean;
}
