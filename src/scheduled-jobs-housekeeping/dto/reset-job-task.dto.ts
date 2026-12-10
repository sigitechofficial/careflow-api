import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsString, MaxLength, MinLength } from 'class-validator';
import { VISIT_RESET_REASON_MIN_LENGTH } from '../../organisation-general-settings/visit-reset-settings.util';

/** RP-93: POST /scheduled-jobs-housekeeping/jobs/:id/tasks/:assignmentId/reset */
export class ResetJobTaskDto {
  @ApiProperty({
    minLength: VISIT_RESET_REASON_MIN_LENGTH,
    maxLength: 2000,
    description: 'Why this task is being reset (kept on the reset record, the visit history and the audit log).',
  })
  @IsString()
  @MinLength(VISIT_RESET_REASON_MIN_LENGTH)
  @MaxLength(2000)
  reason!: string;

  @ApiPropertyOptional({
    minLength: VISIT_RESET_REASON_MIN_LENGTH,
    maxLength: 2000,
    description:
      'Required when visit reset is turned off in Settings > Dom Care or the visit is outside its window: the manager ' +
      'override reason (needs scheduling.visit.reset.override; audited as "task reset by override").',
  })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  overrideReason?: string;
}

/** RP-94: POST /scheduled-jobs-housekeeping/jobs/:id/care-consents/void */
export class VoidCareConsentDto extends ResetJobTaskDto {}
