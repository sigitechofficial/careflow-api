import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsString, MaxLength, MinLength } from 'class-validator';
import { ROTA_RESET_REASON_MIN_LENGTH } from '../../organisation-general-settings/rota-reset-settings.util';

/** RP-90: POST /service-users/:id/visit-plans/rota-reset */
export class RotaResetDto {
  @ApiProperty({
    minLength: ROTA_RESET_REASON_MIN_LENGTH,
    maxLength: 2000,
    description: "Why this person's future rota is being reset (recorded on the removed visits and in the audit log).",
  })
  @IsString()
  @MinLength(ROTA_RESET_REASON_MIN_LENGTH)
  @MaxLength(2000)
  reason!: string;

  @ApiPropertyOptional({
    minLength: ROTA_RESET_REASON_MIN_LENGTH,
    maxLength: 2000,
    description:
      'Required while rota reset is turned off in Settings > Dom Care: the manager override reason ' +
      '(needs scheduling.rota.reset.override; audited as "rota reset by override").',
  })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  overrideReason?: string;
}
