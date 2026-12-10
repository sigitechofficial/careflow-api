import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsNumber, IsOptional } from 'class-validator';

/** OB-V1 / OB-V2 (D40): one observation range row as the office edits it. Null clears a limit. */
export class SaveObservationRangeDto {
  @ApiProperty({ enum: ['value', 'systolic', 'diastolic'] })
  @IsIn(['value', 'systolic', 'diastolic'])
  field!: 'value' | 'systolic' | 'diastolic';

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsNumber()
  normalLow?: number | null;
  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsNumber()
  normalHigh?: number | null;
  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsNumber()
  criticalLow?: number | null;
  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsNumber()
  criticalHigh?: number | null;
  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsNumber()
  acceptedLow?: number | null;
  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsNumber()
  acceptedHigh?: number | null;
}
