import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsIn, IsNumber, IsOptional, IsString, MaxLength, Min, MinLength, ValidateIf } from 'class-validator';

/** Manual stock movements; deliveries and doses write the ledger themselves (JRY-81). */
export const MANUAL_STOCK_MOVEMENTS = ['RETURNED', 'DESTROYED', 'COUNT_CORRECTION'] as const;
export type ManualStockMovement = (typeof MANUAL_STOCK_MOVEMENTS)[number];

export class RecordStockMovementDto {
  @ApiProperty({
    enum: MANUAL_STOCK_MOVEMENTS,
    description:
      'RETURNED to the pharmacy or DESTROYED (stock leaves), or COUNT_CORRECTION after a physical count (give countedQuantity).',
  })
  @IsIn([...MANUAL_STOCK_MOVEMENTS])
  movement!: ManualStockMovement;

  @ApiPropertyOptional({ description: 'Units leaving stock. Required for RETURNED / DESTROYED.' })
  @ValidateIf((o: RecordStockMovementDto) => o.movement !== 'COUNT_CORRECTION')
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  quantity?: number;

  @ApiPropertyOptional({
    description:
      'COUNT_CORRECTION: the units physically counted. The API records the difference from the ledger balance (zero difference is kept as a confirmed count).',
  })
  @ValidateIf((o: RecordStockMovementDto) => o.movement === 'COUNT_CORRECTION')
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  countedQuantity?: number;

  @ApiProperty({ description: 'Why the stock moved (min 10 characters).' })
  @IsString()
  @MinLength(10)
  @MaxLength(500)
  reason!: string;

  @ApiPropertyOptional({ description: 'Second person present. Required for a controlled drug.' })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  witnessName?: string;
}
