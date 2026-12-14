import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsDateString, IsEnum, IsIn, IsOptional, IsString, MaxLength } from 'class-validator';
import { MedicationRecordStatus } from '@prisma/client';
import {
  MEDICATION_CHANGE_AUTHORISERS,
  MEDICATION_STATUS_CHANGE_REASONS,
  type MedicationChangeAuthoriser,
  type MedicationStatusChangeReason,
} from '../medication-status-change.util';

/**
 * Pause, stop, cancel or restart a medicine (JRY-145). With the setting
 * marStatusChangeDetailsRequired (default on), a reason and who authorised it are required.
 */
export class UpdateMedicationStatusDto {
  @ApiProperty({ enum: MedicationRecordStatus })
  @IsEnum(MedicationRecordStatus)
  status!: MedicationRecordStatus;

  @ApiPropertyOptional({ enum: MEDICATION_STATUS_CHANGE_REASONS })
  @IsOptional()
  @IsIn([...MEDICATION_STATUS_CHANGE_REASONS])
  reasonCode?: MedicationStatusChangeReason;

  @ApiPropertyOptional({ maxLength: 1000, description: 'Required (min 10 characters) when reasonCode is OTHER.' })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  reasonNotes?: string;

  @ApiPropertyOptional({
    enum: MEDICATION_CHANGE_AUTHORISERS,
    description: 'Who authorised the change. Not needed for ENTERED_IN_ERROR or PERSON_DECLINED.',
  })
  @IsOptional()
  @IsIn([...MEDICATION_CHANGE_AUTHORISERS])
  authorisedByRole?: MedicationChangeAuthoriser;

  @ApiPropertyOptional({ maxLength: 200, example: 'Dr A Patel' })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  authorisedByName?: string;

  @ApiPropertyOptional({ maxLength: 300, example: 'GP letter 8 Dec 2026' })
  @IsOptional()
  @IsString()
  @MaxLength(300)
  sourceReference?: string;

  @ApiPropertyOptional({ description: 'When the change took effect: now (default) or up to 7 days ago.' })
  @IsOptional()
  @IsDateString()
  effectiveAt?: string;
}
