import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsBoolean, IsEnum, IsOptional, IsString, MaxLength, MinLength } from 'class-validator';
import { InitialAssessmentStatus } from '../enums/initial-assessment-status.enum';

export class ReviewInitialAssessmentDto {
  @ApiPropertyOptional({ maxLength: 5000 })
  @IsOptional()
  @IsString()
  @MaxLength(5000)
  reviewNotes?: string;

  @ApiPropertyOptional({ description: 'Manager approves care package activation' })
  @IsOptional()
  @IsBoolean()
  approvedForCareStart?: boolean;

  @ApiPropertyOptional({ maxLength: 2000, description: 'Conditions attached to care start approval' })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  careStartConditions?: string;

  @ApiProperty({ enum: [InitialAssessmentStatus.REVIEWED, InitialAssessmentStatus.ARCHIVED] })
  @IsEnum([InitialAssessmentStatus.REVIEWED, InitialAssessmentStatus.ARCHIVED])
  status!: InitialAssessmentStatus.REVIEWED | InitialAssessmentStatus.ARCHIVED;
}

/** A3: send a submitted assessment back to the assessor. */
export class ReturnInitialAssessmentDto {
  @ApiProperty({ minLength: 10, maxLength: 2000, description: 'Why it goes back: what the assessor must fix' })
  @IsString()
  @MinLength(10, { message: 'Say what the assessor needs to fix (at least 10 characters)' })
  @MaxLength(2000)
  reason!: string;
}
