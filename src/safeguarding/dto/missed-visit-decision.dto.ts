import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsEnum, IsIn, IsOptional, IsString, MaxLength } from 'class-validator';
import { SafeguardingCategory, SafeguardingRisk } from '@prisma/client';

export const MISSED_VISIT_DECISIONS = ['RAISE', 'NOT_REQUIRED'] as const;
export type MissedVisitDecision = (typeof MISSED_VISIT_DECISIONS)[number];

export class MissedVisitDecisionDto {
  @ApiProperty({ enum: MISSED_VISIT_DECISIONS })
  @IsIn(MISSED_VISIT_DECISIONS)
  decision!: MissedVisitDecision;

  @ApiPropertyOptional({
    enum: SafeguardingCategory,
    description:
      'SG-2 (RAISE): the category chosen in the confirm form (pre-filled Neglect).',
  })
  @IsOptional()
  @IsEnum(SafeguardingCategory)
  category?: SafeguardingCategory;

  @ApiPropertyOptional({
    enum: SafeguardingRisk,
    description:
      'SG-2 (RAISE): the risk level chosen in the confirm form (pre-filled Medium).',
  })
  @IsOptional()
  @IsEnum(SafeguardingRisk)
  riskLevel?: SafeguardingRisk;

  @ApiPropertyOptional({
    description:
      'NOT_REQUIRED: why no safeguarding concern is needed. RAISE: a note added to the concern.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  note?: string;
}
