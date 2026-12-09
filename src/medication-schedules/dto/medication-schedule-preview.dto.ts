import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { MedicationKind, MedicationSchedulePattern } from '@prisma/client';
import { Type } from 'class-transformer';
import { CreateMedicationScheduleItemDto } from '../../service-user-medications/dto/create-medication-schedule-item.dto';
import {
  ArrayMinSize,
  IsArray,
  IsDateString,
  IsEnum,
  IsInt,
  IsOptional,
  Max,
  Min,
  ValidateNested,
} from 'class-validator';

/**
 * A preview item is exactly a saved schedule item, so the dialog can send the same payload to both
 * (JRY-144: a separate copy without `dose` made every preview fail with 400).
 */
export class MedicationSchedulePreviewItemDto extends CreateMedicationScheduleItemDto {}

export class MedicationSchedulePreviewDto {
  @ApiProperty({ example: '2026-05-01' })
  @IsDateString()
  startDate!: string;

  @ApiPropertyOptional({ example: '2026-05-30' })
  @IsOptional()
  @IsDateString()
  endDate?: string;

  @ApiPropertyOptional({ default: 30, description: 'Used when endDate omitted' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(366)
  previewDays?: number;

  @ApiPropertyOptional({ enum: MedicationKind, default: MedicationKind.REGULAR })
  @IsOptional()
  @IsEnum(MedicationKind)
  medicationKind?: MedicationKind;

  @ApiPropertyOptional({ default: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(365)
  frequencyIntervalDays?: number;

  @ApiPropertyOptional({ enum: MedicationSchedulePattern })
  @IsOptional()
  @IsEnum(MedicationSchedulePattern)
  schedulePattern?: MedicationSchedulePattern;

  @ApiPropertyOptional({ minimum: 1, maximum: 31 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(31)
  monthlyDayOfMonth?: number;

  @ApiPropertyOptional({ default: true })
  @IsOptional()
  monthlyAnchorToStartDate?: boolean;

  @ApiProperty({ type: [MedicationSchedulePreviewItemDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => MedicationSchedulePreviewItemDto)
  schedules!: MedicationSchedulePreviewItemDto[];
}
