import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsString, MaxLength, MinLength } from 'class-validator';
import { VISIT_RESET_REASON_MIN_LENGTH } from '../../organisation-general-settings/visit-reset-settings.util';

/** JRY-183: POST /scheduled-jobs-housekeeping/jobs/:id/reset-delivery */
export class ResetJobDeliveryDto {
  @ApiProperty({
    minLength: VISIT_RESET_REASON_MIN_LENGTH,
    maxLength: 2000,
    description: 'Why this visit is being reset to planned (kept on the reset record, the visit history and the audit log).',
  })
  @IsString()
  @MinLength(VISIT_RESET_REASON_MIN_LENGTH)
  @MaxLength(2000)
  reason!: string;

  @ApiPropertyOptional({
    minLength: VISIT_RESET_REASON_MIN_LENGTH,
    maxLength: 2000,
    description:
      'Required when visit reset is turned off in Settings > Dom Care, the visit is outside its window, or an SOS / ' +
      'welfare alert on it is open: the manager override reason (needs scheduling.visit.reset.override; audited as ' +
      '"reset by override").',
  })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  overrideReason?: string;
}
