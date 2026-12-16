import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, ArrayUnique, IsArray, IsOptional, IsString, IsUUID, Matches, MaxLength, MinLength } from 'class-validator';

const trim = Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value));
const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** M-2: an order for a person's medicines, placed with the pharmacy. */
export class CreateMedicationOrderDto {
  @ApiProperty({ type: [String], description: 'The medicines ordered.' })
  @IsArray()
  @ArrayMinSize(1, { message: 'Choose at least one medicine' })
  @ArrayMaxSize(100)
  @ArrayUnique()
  @IsUUID(undefined, { each: true })
  medicationIds!: string[];

  @ApiProperty({ maxLength: 200 })
  @trim
  @IsString()
  @MinLength(2, { message: 'Give the pharmacy' })
  @MaxLength(200)
  pharmacyName!: string;

  @ApiProperty({ example: '2026-12-16', description: 'When it was ordered (not in the future).' })
  @Matches(DAY, { message: 'Enter the date ordered' })
  orderedOn!: string;

  @ApiProperty({ example: '2026-12-21', description: 'When it should arrive.' })
  @Matches(DAY, { message: 'Enter the date it is due' })
  dueOn!: string;

  @ApiPropertyOptional({ maxLength: 1000 })
  @IsOptional()
  @trim
  @IsString()
  @MaxLength(1000)
  notes?: string;
}

export class ReceiveMedicationOrderDto {
  @ApiProperty({ example: '2026-12-21', description: 'When it arrived (on or after the order date, not in the future).' })
  @Matches(DAY, { message: 'Enter the date received' })
  receivedOn!: string;

  @ApiPropertyOptional({ maxLength: 1000, description: 'Anything missing or wrong.' })
  @IsOptional()
  @trim
  @IsString()
  @MaxLength(1000)
  notes?: string;
}

export class CancelMedicationOrderDto {
  @ApiProperty({ maxLength: 500 })
  @trim
  @IsString()
  @MinLength(5, { message: 'Say why the order was cancelled' })
  @MaxLength(500)
  reason!: string;
}
