import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsBoolean, IsDateString, IsIn, IsInt, IsObject, IsOptional, IsString, MaxLength, MinLength } from 'class-validator';
import { CARE_START_ANSWER_TOPICS, type CareStartAnswerTopic } from '../care-start-record-checks';

/** PUT /settings/care-start-readiness (gates are checked against the gate list in the service). */
export class UpdateCareStartReadinessPolicyDto {
  @ApiPropertyOptional({ description: 'Gate → BLOCK | WARN | OFF', example: { ASSESSMENT: 'BLOCK', CARE_PLAN: 'WARN' } })
  @IsOptional()
  @IsObject()
  gates?: Record<string, string>;

  @ApiPropertyOptional({ minimum: 10, maximum: 500 })
  @IsOptional()
  @IsInt()
  overrideReasonMinLength?: number;

  @ApiPropertyOptional({ minimum: 1, maximum: 90 })
  @IsOptional()
  @IsInt()
  overrideValidDays?: number;

  @ApiPropertyOptional({ description: 'Day the policy took effect (YYYY-MM-DD); null = no grace for care already running', nullable: true })
  @IsOptional()
  @IsString()
  enforceFrom?: string | null;
}

/** A manager starting care before the hard gates are met: the reason is recorded with an audit entry. */
export class CareStartOverrideDto {
  @ApiPropertyOptional({ description: 'Why care starts before the unmet readiness checks (min length in the policy)' })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  overrideReason?: string;
}

export class RecordCareAgreementDto {
  @ApiPropertyOptional({ description: 'Date the agreement was signed (default today)' })
  @IsOptional()
  @IsDateString()
  signedOn?: string;

  @ApiPropertyOptional({ description: 'Document reference or where it is kept' })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  reference?: string;

  @ApiPropertyOptional({ description: 'Clear the recorded agreement (recorded in error)' })
  @IsOptional()
  @IsBoolean()
  clear?: boolean;
}

export class RecordCareStartAnswerDto {
  @ApiProperty({ enum: CARE_START_ANSWER_TOPICS })
  @IsIn(CARE_START_ANSWER_TOPICS)
  topic!: CareStartAnswerTopic;

  @ApiProperty()
  @IsBoolean()
  answer!: boolean;

  @ApiPropertyOptional({ description: 'What applies and who agreed it (needed when the answer is yes)' })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  details?: string;
}

export class RevokeCareStartOverrideDto {
  @IsString()
  @MinLength(10)
  @MaxLength(2000)
  reason!: string;
}
