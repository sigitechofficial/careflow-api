import { ApiProperty, ApiPropertyOptional, PartialType } from '@nestjs/swagger';
import { IsIn, IsNumber, IsOptional, IsString, Matches, Max, MaxLength, Min } from 'class-validator';
import { MINIMUM_WAGE_CATEGORIES } from '../minimum-wage-rates.util';

export class MinimumWageRateDto {
  @ApiProperty({ enum: MINIMUM_WAGE_CATEGORIES })
  @IsIn([...MINIMUM_WAGE_CATEGORIES])
  category!: string;

  @ApiProperty({ example: '2027-04-01' })
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  effectiveFrom!: string;

  @ApiProperty({ example: 12.71 })
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  @Max(1000)
  hourlyRate!: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(200)
  note?: string | null;
}

export class UpdateMinimumWageRateDto extends PartialType(MinimumWageRateDto) {}
