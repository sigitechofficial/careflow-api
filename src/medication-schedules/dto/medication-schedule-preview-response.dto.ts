import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class SchedulePreviewPerScheduleDto {
  @ApiProperty({ example: '08:00' })
  dueTime!: string;

  @ApiProperty({ example: 'Morning' })
  timeSlotLabel!: string;

  @ApiProperty({ example: 30 })
  dueSlotCount!: number;
}

export class SchedulePreviewResultDto {
  @ApiProperty({ example: '2026-05-01' })
  from!: string;

  @ApiProperty({ example: '2026-05-30' })
  to!: string;

  @ApiProperty({ example: 30 })
  dayCount!: number;

  @ApiProperty({ example: 90 })
  totalDueSlots!: number;

  @ApiProperty({ example: 3 })
  schedulesCount!: number;

  @ApiProperty({ type: [SchedulePreviewPerScheduleDto] })
  perSchedule!: SchedulePreviewPerScheduleDto[];

  @ApiProperty({
    enum: ['daily', 'weekly', 'specific', 'prn', 'interval', 'monthly'],
  })
  scheduleType!: string;

  @ApiProperty({ example: 'Daily · 3 time slots · 90 administrations over 30 days' })
  summaryLabel!: string;

  @ApiPropertyOptional()
  prnNote?: string;

  @ApiPropertyOptional({
    description:
      'JRY-144: per dose time, the visit-plan slots that cover it and the days no visit does (null for PRN). planStatus NO_ACTIVE_PLAN when the person has no active visit plan.',
    example: {
      planStatus: 'ACTIVE',
      uncoveredCount: 1,
      uncoveredSummary: '08:00 (every day)',
      doses: [{ dueTime: '08:00', coveredBy: [], uncoveredDays: ['SUNDAY', 'MONDAY'] }],
    },
  })
  visitCoverage?: Record<string, unknown> | null;
}

export class MedicationSchedulePreviewResponseDto {
  @ApiProperty({ type: SchedulePreviewResultDto })
  data!: SchedulePreviewResultDto;
}
