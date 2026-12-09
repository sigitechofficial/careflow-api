import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsDateString,
  IsEnum,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  ValidateNested,
  IsIn,
  Matches,
} from 'class-validator';
import {
  DOSE_COVERAGE_RESOLUTIONS,
  type DoseCoverageResolution,
} from '../../medication-schedules/medication-visit-coverage.util';
import {
  MedicationKind,
  MedicationRecordStatus,
  MedicationSchedulePattern,
} from '@prisma/client';
import { CreateMedicationScheduleItemDto } from './create-medication-schedule-item.dto';

export class CreateServiceUserMedicationDto {
  @ApiProperty({ maxLength: 200 })
  @IsString()
  @MaxLength(200)
  medicationName!: string;

  @ApiPropertyOptional({ maxLength: 100 })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  dose?: string;

  @ApiPropertyOptional({ maxLength: 100 })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  strength?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsDateString()
  startDate?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsDateString()
  endDate?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  medicationTypeId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  routeId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  categoryId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  frequencyId?: string;

  @ApiPropertyOptional({ maxLength: 200 })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  frequencyText?: string;

  @ApiPropertyOptional({ maxLength: 2000, description: 'Why this medicine is prescribed' })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  reasonForMedication?: string;

  @ApiPropertyOptional({ maxLength: 2000, description: 'How to give this medicine (carer-facing)' })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  instructions?: string;

  @ApiPropertyOptional({ maxLength: 2000, description: 'Office-only medication notes' })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  notes?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsDateString()
  expiryDate?: string;

  @ApiPropertyOptional({ maxLength: 200, description: 'How assisted (free text or lookup label)' })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  howAssisted?: string;

  @ApiPropertyOptional({ description: 'Repeat every N days (daily = 1)', minimum: 1 })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(365)
  frequencyIntervalDays?: number;

  @ApiPropertyOptional({ enum: MedicationSchedulePattern })
  @IsOptional()
  @IsEnum(MedicationSchedulePattern)
  schedulePattern?: MedicationSchedulePattern;

  @ApiPropertyOptional({
    description: 'Day of month (1–31) when schedulePattern is MONTHLY and monthlyAnchorToStartDate is false',
    minimum: 1,
    maximum: 31,
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(31)
  monthlyDayOfMonth?: number;

  @ApiPropertyOptional({
    description: 'When true, monthly doses fall on the same calendar day as startDate',
    default: true,
  })
  @IsOptional()
  @IsBoolean()
  monthlyAnchorToStartDate?: boolean;

  @ApiPropertyOptional({
    type: [CreateMedicationScheduleItemDto],
    description:
      'One row per administration time (e.g. 3 times daily → 3 schedule rows for carer MAR check-off)',
  })
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => CreateMedicationScheduleItemDto)
  schedules?: CreateMedicationScheduleItemDto[];

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  isControlledMedication?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  isDecongestantMedication?: boolean;

  @ApiPropertyOptional({
    description: 'Time-sensitive medicine — must be given within the tolerance of the due time',
  })
  @IsOptional()
  @IsBoolean()
  timeCritical?: boolean;

  @ApiPropertyOptional({ minimum: 0, maximum: 240, default: 30 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(240)
  timeToleranceMinutes?: number;

  @ApiPropertyOptional({
    description: 'PRN only: minimum hours between two doses. Null clears it.',
    minimum: 0.25,
    maximum: 168,
    nullable: true,
  })
  @IsOptional()
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.25)
  @Max(168)
  prnMinGapHours?: number | null;

  @ApiPropertyOptional({
    description: 'PRN only: most doses allowed in any 24 hours. Null clears it.',
    minimum: 1,
    maximum: 48,
    nullable: true,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(48)
  prnMaxDosesIn24Hours?: number | null;

  @ApiPropertyOptional({
    description: 'PRN only: most to give at one time (free text, e.g. "2 tablets"). Null clears it.',
    maxLength: 100,
    nullable: true,
  })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  prnMaxDosePerTime?: string | null;

  @ApiProperty({ enum: MedicationKind })
  @IsEnum(MedicationKind)
  medicationKind!: MedicationKind;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  medicationPackId?: string;

  @ApiPropertyOptional({ enum: MedicationRecordStatus })
  @IsOptional()
  @IsEnum(MedicationRecordStatus)
  status?: MedicationRecordStatus;

  @ApiPropertyOptional({
    description:
      'JRY-134: why this medicine is prescribed despite a recorded allergy in its class. Needs service_users.medications.allergy_override (Manager and above); min 10 characters. Audited.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  allergyOverrideReason?: string;

  @ApiPropertyOptional({
    enum: DOSE_COVERAGE_RESOLUTIONS,
    description:
      'JRY-144: how dose times that no visit covers will be given: FAMILY_OR_SELF (family or the person themselves) or VISIT_TO_BE_ADDED (the office will add a visit). Needs doseCoverageNote.',
  })
  @IsOptional()
  @IsIn([...DOSE_COVERAGE_RESOLUTIONS])
  doseCoverageResolution?: DoseCoverageResolution;

  @ApiPropertyOptional({ description: 'JRY-144: why, and who gives these doses (min 10 characters).', maxLength: 500 })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  doseCoverageNote?: string;

  @ApiPropertyOptional({
    example: '22:00',
    description:
      'JRY-145: on the start date, doses due before this time (HH:mm) are not due. Defaults to the time the medicine is added when it starts today.',
  })
  @IsOptional()
  @IsString()
  @Matches(/^([01]\d|2[0-3]):[0-5]\d$/, { message: 'firstDoseTime must be HH:mm' })
  firstDoseTime?: string;
}
