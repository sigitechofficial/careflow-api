import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsArray, IsDateString, IsIn, IsInt, IsOptional, IsUUID, Max, Min } from 'class-validator';
import { TransformUuidArrayQuery } from '../../common/transformers/uuid-array-query.transform';
import { TIMESHEET_CARDS, type TimesheetCard } from '../timesheet-buckets.util';
import { SU_VISIT_BUCKET_KEYS, type SuVisitBucketKey } from '../su-visit-buckets.util';

export class EcmVisitsTableQueryDto {
  @ApiProperty({
    description: 'Inclusive operational-day range start (YYYY-MM-DD)',
  })
  @IsDateString()
  dateFrom!: string;

  @ApiProperty({
    description: 'Inclusive operational-day range end (YYYY-MM-DD)',
  })
  @IsDateString()
  dateTo!: string;

  @ApiPropertyOptional({ description: 'Visits for this service user' })
  @IsOptional()
  @IsUUID()
  serviceUserId?: string;

  @ApiPropertyOptional({ description: 'Visits this employee is allocated to' })
  @IsOptional()
  @IsUUID()
  employeeId?: string;
}

/** SU Visits tab: one service user's visits, all time unless a period is given. */
export class EcmServiceUserVisitCountsQueryDto {
  @ApiProperty({ description: 'Service user' })
  @IsUUID()
  serviceUserId!: string;

  @ApiPropertyOptional({ description: 'Period start (YYYY-MM-DD); omit for all time' })
  @IsOptional()
  @IsDateString()
  dateFrom?: string;

  @ApiPropertyOptional({ description: 'Period end (YYYY-MM-DD); omit for all time' })
  @IsOptional()
  @IsDateString()
  dateTo?: string;
}

export class EcmServiceUserVisitPageQueryDto extends EcmServiceUserVisitCountsQueryDto {
  @ApiPropertyOptional({ enum: SU_VISIT_BUCKET_KEYS, description: 'Only this group (default all)' })
  @IsOptional()
  @IsIn(SU_VISIT_BUCKET_KEYS as unknown as string[])
  bucket?: SuVisitBucketKey;

  @ApiPropertyOptional({ default: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @ApiPropertyOptional({ default: 50, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;
}

/** Timesheets page (T-1): every employee's visits for a period, one page at a time. */
export class EcmTimesheetQueryDto {
  @ApiProperty({ description: 'Inclusive operational-day range start (YYYY-MM-DD)' })
  @IsDateString()
  dateFrom!: string;

  @ApiProperty({ description: 'Inclusive operational-day range end (YYYY-MM-DD)' })
  @IsDateString()
  dateTo!: string;

  @ApiPropertyOptional({
    type: [String],
    description: 'Branches: staff at these branches (as on the Employees list). Omit for every branch you can see.',
  })
  @IsOptional()
  @TransformUuidArrayQuery()
  @IsArray()
  @IsUUID('4', { each: true })
  locationIds?: string[];

  @ApiPropertyOptional({ description: 'Only this employee’s visits (counts per employee still cover everyone)' })
  @IsOptional()
  @IsUUID()
  employeeId?: string;

  @ApiPropertyOptional({ enum: TIMESHEET_CARDS, default: 'all', description: 'Only visits in this card' })
  @IsOptional()
  @IsIn(TIMESHEET_CARDS as unknown as string[])
  card?: TimesheetCard;

  @ApiPropertyOptional({ default: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @ApiPropertyOptional({ default: 50, maximum: 500 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(500)
  limit?: number;
}
