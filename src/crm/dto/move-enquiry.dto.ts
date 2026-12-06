import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsEnum, IsIn, IsOptional, IsString, MaxLength, MinLength } from 'class-validator';
import { EnquiryLostReason, EnquiryStage } from '@prisma/client';

export class MoveEnquiryDto {
  @ApiProperty({ enum: EnquiryStage })
  @IsEnum(EnquiryStage)
  stage!: EnquiryStage;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  note?: string;

  @ApiPropertyOptional({ enum: EnquiryLostReason, description: 'Required when moving to LOST.' })
  @IsOptional()
  @IsEnum(EnquiryLostReason)
  lostReasonCode?: EnquiryLostReason;

  @ApiPropertyOptional({ description: 'Extra detail for the lost reason (required when the reason is OTHER).' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  lostReason?: string;
}

/** RP-05: reopen a lost enquiry (crm.enquiries.reopen), with a reason. */
export class ReopenEnquiryDto {
  @ApiPropertyOptional({ enum: [EnquiryStage.NEW, EnquiryStage.CONTACTED, EnquiryStage.ASSESSMENT, EnquiryStage.OFFER], description: 'Open stage to reopen at (default Contacted)' })
  @IsOptional()
  @IsIn([EnquiryStage.NEW, EnquiryStage.CONTACTED, EnquiryStage.ASSESSMENT, EnquiryStage.OFFER])
  stage?: EnquiryStage;

  @ApiProperty({ minLength: 10 })
  @IsString()
  @MinLength(10)
  @MaxLength(2000)
  reason!: string;
}

/** RP-05: ask a colleague who can create people to convert this enquiry. */
export class RequestEnquiryConversionDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  note?: string;
}

/** RP-09: what happened at the booked assessment visit. */
export class RecordAssessmentOutcomeDto {
  @ApiProperty({ enum: ['ATTENDED', 'NO_SHOW'] })
  @IsIn(['ATTENDED', 'NO_SHOW'])
  outcome!: 'ATTENDED' | 'NO_SHOW';

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  note?: string;
}
