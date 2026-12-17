import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsString, IsUUID, Matches, MaxLength, MinLength } from 'class-validator';
import { Transform } from 'class-transformer';

const trim = Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value));
const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** M-2: the best-interests decision to give one medicine covertly (Mental Capacity Act, NICE SC1 1.15). */
export class CreateCovertAgreementDto {
  @ApiProperty({ description: 'The medicine it covers.' })
  @IsUUID()
  medicationId!: string;

  @ApiProperty({ example: '2026-12-10', description: 'When the best-interests decision was made (not in the future).' })
  @Matches(DAY, { message: 'Enter the date of the decision' })
  decisionDate!: string;

  @ApiProperty({ example: '2027-03-10', description: 'When it is next reviewed (after the decision, and not in the past).' })
  @Matches(DAY, { message: 'Enter the review date' })
  reviewDate!: string;

  @ApiProperty({ maxLength: 2000, description: 'Why it is in the person’s best interests, including what capacity was found.' })
  @trim
  @IsString()
  @MinLength(10, { message: 'Say why this is in the person’s best interests (at least 10 characters)' })
  @MaxLength(2000)
  bestInterestsReason!: string;

  @ApiProperty({ maxLength: 1000, example: 'GP, daughter (attorney for health), care manager' })
  @trim
  @IsString()
  @MinLength(2, { message: 'Say who agreed the decision' })
  @MaxLength(1000)
  peopleInvolved!: string;

  @ApiProperty({ maxLength: 200 })
  @trim
  @IsString()
  @MinLength(2, { message: 'Give the prescriber’s name' })
  @MaxLength(200)
  prescriberName!: string;

  @ApiPropertyOptional({ maxLength: 200, description: 'The pharmacist who advised on giving it this way.' })
  @IsOptional()
  @trim
  @IsString()
  @MaxLength(200)
  pharmacistName?: string;

  @ApiProperty({ maxLength: 1000, example: 'Crushed and mixed with a spoonful of yoghurt, as advised by the pharmacist' })
  @trim
  @IsString()
  @MinLength(5, { message: 'Say how the medicine is given' })
  @MaxLength(1000)
  howGiven!: string;
}

export class EndCovertAgreementDto {
  @ApiProperty({ maxLength: 500 })
  @trim
  @IsString()
  @MinLength(5, { message: 'Say why the agreement has ended' })
  @MaxLength(500)
  reason!: string;
}
