import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsOptional, IsString, MaxLength } from 'class-validator';

export const MISSED_VISIT_DECISIONS = ['RAISE', 'NOT_REQUIRED'] as const;
export type MissedVisitDecision = (typeof MISSED_VISIT_DECISIONS)[number];

export class MissedVisitDecisionDto {
  @ApiProperty({ enum: MISSED_VISIT_DECISIONS })
  @IsIn(MISSED_VISIT_DECISIONS)
  decision!: MissedVisitDecision;

  @ApiPropertyOptional({ description: 'Why no safeguarding concern is needed' })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  note?: string;
}
