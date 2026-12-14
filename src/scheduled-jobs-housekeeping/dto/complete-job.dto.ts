import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsArray,
  IsBoolean,
  IsEnum,
  IsISO8601,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  ValidateNested,
} from 'class-validator';
import { VisitDeliveryOutcome } from '@prisma/client';
import { ScheduledVisitStatus } from '../../scheduled-visits/enums/scheduled-visit-status.enum';
import { DeliveredCarePlanDetailDto } from './delivered-care-plan-detail.dto';

export class CompleteJobCarerActualDto {
  @ApiPropertyOptional({ description: 'Job allocation id for this carer' })
  @IsUUID()
  allocationId!: string;

  @ApiPropertyOptional({ description: 'Carer actual start (ISO 8601)' })
  @IsISO8601()
  actualStartDateTime!: string;

  @ApiPropertyOptional({
    description:
      'Carer actual end (ISO 8601). Required when completing; omit when status is STARTED.',
  })
  @IsOptional()
  @IsISO8601()
  actualEndDateTime?: string;
}

export class CompleteJobDto {
  @ApiPropertyOptional({
    enum: ScheduledVisitStatus,
    description: 'Visit outcome status (defaults to COMPLETED)',
  })
  @IsOptional()
  @IsEnum(ScheduledVisitStatus)
  status?: ScheduledVisitStatus;

  @ApiPropertyOptional({ description: 'Completion notes' })
  @IsOptional()
  @IsString()
  @MaxLength(4000)
  notes?: string;

  @ApiPropertyOptional({ description: 'Care pathway form IDs delivered during this visit' })
  @IsOptional()
  @IsArray()
  @IsUUID('4', { each: true })
  deliveredCarePlanFormIds?: string[];

  @ApiPropertyOptional({
    type: [DeliveredCarePlanDetailDto],
    description: 'Per-care-plan task delivery outcomes',
  })
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => DeliveredCarePlanDetailDto)
  deliveredCarePlanDetails?: DeliveredCarePlanDetailDto[];

  @ApiPropertyOptional({ description: 'Visit-level extra care not covered by any care plan' })
  @IsOptional()
  @IsString()
  @MaxLength(4000)
  extraCareNotes?: string;

  @ApiPropertyOptional({ description: 'Actual visit start time (ISO 8601)' })
  @IsOptional()
  @IsISO8601()
  actualStartDateTime?: string;

  @ApiPropertyOptional({
    description:
      'Actual visit end time (ISO 8601); defaults to now when completing without an end time',
  })
  @IsOptional()
  @IsISO8601()
  actualEndDateTime?: string;

  @ApiPropertyOptional({
    type: [CompleteJobCarerActualDto],
    description:
      'Optional per-carer actual times for multi-carer visits. Visit-level actuals become the envelope (earliest start / latest end).',
  })
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => CompleteJobCarerActualDto)
  carerActuals?: CompleteJobCarerActualDto[];

  @ApiPropertyOptional({
    description:
      'Why the visit ran longer. Required only when the overrun is past the ECM long-visit tolerance (RT8/RT9); a structured timingExceptionReasonCode also satisfies it.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  overrunReason?: string;

  @ApiPropertyOptional({
    description:
      'Structured reason code or admin catalog label (1–160 chars) for timing exceptions',
  })
  @IsOptional()
  @IsString()
  @MaxLength(160)
  timingExceptionReasonCode?: string;

  @ApiPropertyOptional({
    description: 'Notes for the timing/delivery exception (required when reason is OTHER)',
  })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  timingExceptionNotes?: string;

  @ApiPropertyOptional({
    description:
      'Structured reason code required when status is MISSED (see VISIT_MISSED_REASON_CODES)',
  })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  missedReasonCode?: string;

  @ApiPropertyOptional({
    description: 'Notes for the missed visit (required when missedReasonCode is OTHER)',
  })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  missedReasonNotes?: string;

  @ApiPropertyOptional({
    description:
      'When true with COMPLETED/PARTIALLY_COMPLETED: carer attended but care was not delivered (SU unavailable). Requires careNotDeliveredReasonCode.',
  })
  @IsOptional()
  @IsBoolean()
  careNotDelivered?: boolean;

  @ApiPropertyOptional({
    description:
      'Structured reason when care was not delivered after attendance (see VISIT_CARE_NOT_DELIVERED_REASON_CODES)',
  })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  careNotDeliveredReasonCode?: string;

  @ApiPropertyOptional({
    description:
      'Notes for care-not-delivered (optional unless reason is OTHER)',
  })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  careNotDeliveredNotes?: string;

  @ApiPropertyOptional({
    enum: VisitDeliveryOutcome,
    description: "The carer's clock-out declaration (RC11): how the visit went.",
  })
  @IsOptional()
  @IsEnum(VisitDeliveryOutcome)
  deliveryOutcome?: VisitDeliveryOutcome;

  @ApiPropertyOptional({ description: 'What was not delivered, for PARTIALLY_MET / NOT_MET.' })
  @IsOptional()
  @IsString()
  @MaxLength(4000)
  deliveryOutcomeNotes?: string;

  @ApiPropertyOptional({
    description: '"Before you leave" confirmations exactly as answered ({ key: boolean }).',
    type: Object,
  })
  @IsOptional()
  @IsObject()
  leavingSafeChecks?: Record<string, boolean>;

  /** Set by the carer-app flow: the note for each leaving check answered "No" (X18). */
  leavingSafeCheckNotes?: Record<string, string>;

  /** Set by the carer-app flow: who recorded care as not delivered (not a client field). */
  notDeliveredByEmployeeId?: string;
}
