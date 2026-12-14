import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsBoolean,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
} from 'class-validator';

/**
 * A4: a path that makes a person from the enquiry (initial assessment, pre-admission, Mark as won)
 * refuses with DUPLICATE_SERVICE_USER when a likely match exists, as Add service user does.
 * The client links the enquiry to the existing person instead, or resends with confirmDuplicate.
 */
export class EnquiryPersonChoiceDto {
  @ApiPropertyOptional({
    description: 'Create a new person even though a likely duplicate exists',
  })
  @IsOptional()
  @IsBoolean()
  confirmDuplicate?: boolean;
}

/** POST /crm/enquiries/:id/activate-service-user */
export class ActivateEnquiryServiceUserDto extends EnquiryPersonChoiceDto {
  @ApiPropertyOptional({
    description:
      'Why care starts before the unmet readiness checks (min length in the policy)',
  })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  overrideReason?: string;
}

/** POST /crm/enquiries/:id/link-service-user — "Link to existing person". */
export class LinkEnquiryServiceUserDto {
  @ApiProperty({
    description: 'The existing service user this enquiry is about',
  })
  @IsUUID()
  serviceUserId!: string;
}
