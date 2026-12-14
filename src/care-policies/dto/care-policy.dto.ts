import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsDefined, IsIn, IsOptional, IsUUID } from 'class-validator';
import type { CarePolicyLevelCode } from '../care-policy.catalog';

const LEVELS: CarePolicyLevelCode[] = [
  'ORGANISATION',
  'BRANCH',
  'SERVICE_USER',
];

export class CarePolicyScopeQueryDto {
  @ApiProperty({ enum: LEVELS })
  @IsIn(LEVELS)
  level!: CarePolicyLevelCode;

  @ApiPropertyOptional({
    description:
      'Branch (Location) id or service user id; not for ORGANISATION',
  })
  @IsOptional()
  @IsUUID()
  scopeId?: string;
}

export class SetCarePolicyDto extends CarePolicyScopeQueryDto {
  @ApiProperty({
    description:
      "The rule's value (shape depends on the rule; null = off where allowed)",
  })
  @IsDefined({
    message:
      'A value is required (null switches a rule off where that is allowed).',
  })
  value!: unknown;
}
