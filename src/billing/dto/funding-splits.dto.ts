import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsInt,
  IsNumber,
  IsOptional,
  IsUUID,
  Max,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';

export class FundingSplitLineDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  fundingId!: string;

  @ApiProperty({
    nullable: true,
    description: 'Share of each visit charge this line pays (0–100, two decimals); null = no split.',
  })
  @ValidateIf((_o, v) => v !== null)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(100)
  splitPercent!: number | null;

  @ApiPropertyOptional({ description: 'Invoice split order (1 = first).' })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(99)
  splitPriority?: number;
}

/** Change several lines' splits in one step, so a 60/40 can become 70/30 without passing through 110%. */
export class UpdateFundingSplitsDto {
  @ApiProperty({ type: [FundingSplitLineDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(50)
  @ValidateNested({ each: true })
  @Type(() => FundingSplitLineDto)
  lines!: FundingSplitLineDto[];
}
