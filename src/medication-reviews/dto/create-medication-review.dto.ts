import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { ArrayMaxSize, IsArray, IsDateString, IsIn, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';
import { MEDICATION_REVIEWER_ROLES, type MedicationReviewerRole } from '../medication-review.util';

/**
 * A structured medication review (JRY-146, NICE SC1): the clinician who reviewed, why, what was
 * found, what changed (and for which medicines), and when the next review is due.
 */
export class CreateMedicationReviewDto {
  @ApiPropertyOptional({ description: 'Staff member who took part or recorded it (optional).' })
  @IsOptional()
  @IsUUID()
  reviewedById?: string;

  @ApiProperty({ enum: MEDICATION_REVIEWER_ROLES, description: 'The clinician who carried out the review.' })
  @IsIn([...MEDICATION_REVIEWER_ROLES])
  reviewerRole!: MedicationReviewerRole;

  @ApiProperty({ maxLength: 200, example: 'J Okoye, practice pharmacist' })
  @IsString()
  @MaxLength(200)
  reviewerName!: string;

  @ApiProperty({ description: 'When the review took place (not in the future).' })
  @IsDateString()
  reviewDate!: string;

  @ApiPropertyOptional({ maxLength: 500, example: 'Annual structured medication review' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  purpose?: string;

  @ApiPropertyOptional({ maxLength: 2000, description: 'Findings.' })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  outcome?: string;

  @ApiPropertyOptional({ maxLength: 4000, description: 'What changed as a result (stopped, started, dose changed).' })
  @IsOptional()
  @IsString()
  @MaxLength(4000)
  changesMade?: string;

  @ApiPropertyOptional({ type: [String], description: "The person's medicines the review concerned." })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(100)
  @IsUUID('4', { each: true })
  medicationIds?: string[];

  @ApiPropertyOptional({ maxLength: 4000 })
  @IsOptional()
  @IsString()
  @MaxLength(4000)
  notes?: string;

  @ApiPropertyOptional({
    description:
      'Next review, after the review date and in the future. Defaults to the review date plus Settings › Reviews › medication review interval.',
  })
  @IsOptional()
  @IsDateString()
  nextReviewDate?: string;
}
