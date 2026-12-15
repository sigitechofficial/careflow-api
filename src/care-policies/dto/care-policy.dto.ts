import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsDefined, IsIn, IsOptional, IsUUID, ValidateIf } from 'class-validator';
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
  // null is a value: it switches a rule off where the rule allows that (the rule's parser decides).
  // @IsDefined alone refused null, so no rule could be switched off (found with OC-1).
  @ValidateIf((o: { value?: unknown }) => o.value !== null)
  @IsDefined({
    message:
      'A value is required (null switches a rule off where that is allowed).',
  })
  value!: unknown;
}
