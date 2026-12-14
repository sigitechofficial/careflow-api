import { ApiPropertyOptional, ApiProperty, PickType } from '@nestjs/swagger';
import { IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';
import { CreateEnquiryDto } from './create-enquiry.dto';

/**
 * A4b: "Add to this referral": another referral for a person whose enquiry is already open. The
 * same details as a new enquiry's referral part; the person's details stay on the open enquiry.
 */
export class FurtherReferralDto extends PickType(CreateEnquiryDto, [
  'kind',
  'source',
  'referringOrganisation',
  'referrerRole',
  'referralReference',
  'referralDate',
  'contactName',
  'contactRelationship',
  'contactPhone',
  'contactEmail',
  'receivedAt',
  'needs',
  'hoursPerWeek',
  'visitsPerDay',
  'requestedStartDate',
] as const) {
  @ApiPropertyOptional({ description: 'Anything else about this referral.' })
  @IsOptional()
  @IsString()
  @MaxLength(4000)
  notes?: string;
}

export class MergeEnquiryDto {
  @ApiProperty({
    format: 'uuid',
    description:
      'The duplicate enquiry to merge into this one (it is closed as Merged, not deleted).',
  })
  @IsUUID()
  mergeId!: string;
}

export class AddReferralEmailToEnquiryDto {
  @ApiProperty({
    format: 'uuid',
    description: 'The open enquiry this email is a further referral for.',
  })
  @IsUUID()
  enquiryId!: string;
}
