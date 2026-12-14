import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsString, MaxLength, MinLength } from 'class-validator';

/**
 * RP-20: a funding line's status changes only through commands (approve, reject, suspend, resume,
 * end), each with its own rules; there is no "set any status" route.
 */
export class FundingStatusReasonDto {
  @ApiProperty({ description: 'Why (at least 5 characters; recorded on the line and in the audit log)' })
  @IsString()
  @MinLength(5)
  @MaxLength(2000)
  reason!: string;
}

export class ResumeServiceUserFundingDto {
  @ApiPropertyOptional({ description: 'Note recorded with the request to resume' })
  @IsOptional()
  @IsString()
  @MaxLength(5000)
  notes?: string;
}
