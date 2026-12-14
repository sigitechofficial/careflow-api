import { IsUkPhone } from '../../common/validators/uk-phone.validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsArray,
  IsDateString,
  IsEmail,
  IsIn,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  ValidateIf,
  ValidateNested,
  IsBoolean,
} from 'class-validator';
import { IsOnOrAfterDate } from '../../common/validators/date-order.validator';
import { ServiceUserReferenceItemDto } from './service-user-reference-item.dto';

/** Empty / whitespace optional dates → undefined so @IsOptional skips @IsDateString. */
function emptyDateToUndefined({ value }: { value: unknown }): unknown {
  if (value === null || value === undefined) return undefined;
  if (typeof value === 'string' && value.trim() === '') return undefined;
  return typeof value === 'string' ? value.trim() : value;
}

/** Like emptyDateToUndefined, but keeps an explicit null so an update can clear the date (e.g. service ongoing). */
function emptyDateToUndefinedKeepNull({ value }: { value: unknown }): unknown {
  if (value === null) return null;
  return emptyDateToUndefined({ value });
}

export class CreateServiceUserDto {
  @ApiProperty({ maxLength: 100 })
  @IsString()
  @MaxLength(100)
  firstName!: string;

  @ApiProperty({ maxLength: 100 })
  @IsString()
  @MaxLength(100)
  lastName!: string;

  @ApiPropertyOptional({ maxLength: 100 })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  middleName?: string;

  @ApiPropertyOptional({ maxLength: 100 })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  preferredName?: string;

  @ApiProperty()
  @Transform(emptyDateToUndefined)
  @IsNotEmpty({ message: 'Date of birth is required' })
  @IsDateString()
  dateOfBirth!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsEmail()
  @MaxLength(320)
  email?: string;

  @ApiPropertyOptional({ maxLength: 30 })
  @IsOptional()
  @IsString()
  @MaxLength(30)
  @IsUkPhone()
  phone?: string;

  @ApiPropertyOptional({ maxLength: 30 })
  @IsOptional()
  @IsString()
  @MaxLength(30)
  mobile?: string;

  @ApiPropertyOptional({ maxLength: 50 })
  @IsOptional()
  @IsString()
  @MaxLength(50)
  nhsNumber?: string;

  @ApiPropertyOptional({ maxLength: 120 })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  socialServicesRef?: string;

  @ApiPropertyOptional({ maxLength: 50 })
  @IsOptional()
  @IsString()
  @MaxLength(50)
  nationalInsuranceNumber?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @Transform(emptyDateToUndefined)
  @IsDateString()
  serviceStartDate?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @Transform(emptyDateToUndefinedKeepNull)
  @IsDateString()
  @IsOnOrAfterDate('serviceStartDate')
  serviceEndDate?: string | null;

  @ApiProperty()
  @IsNotEmpty({ message: 'Title is required' })
  @IsUUID()
  titleId!: string;

  @ApiProperty()
  @IsNotEmpty({ message: 'Gender is required' })
  @IsUUID()
  genderId!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  maritalStatusId?: string;

  @ApiProperty()
  @IsNotEmpty({ message: 'Status is required' })
  @IsUUID()
  statusId!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  careTypeId?: string;

  @ApiPropertyOptional({ enum: ['STANDARD', 'COMPLEX'], description: 'Standard vs Complex care level' })
  @IsOptional()
  @IsIn(['STANDARD', 'COMPLEX'])
  careLevel?: 'STANDARD' | 'COMPLEX';

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  fundingTypeId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  riskLevelId?: string;

  @ApiPropertyOptional({ description: 'Required unless serviceUserAreaId is sent (the area sets it).' })
  @ValidateIf((o: CreateServiceUserDto) => !o.serviceUserAreaId)
  @IsNotEmpty({ message: 'Location is required' })
  @IsUUID()
  locationId?: string;

  @ApiPropertyOptional({
    nullable: true,
    description: 'Service user area under a branch (also sets locationId)',
  })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsUUID()
  serviceUserAreaId?: string | null;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  keyWorkerId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  namedNurseId?: string;

  @ApiPropertyOptional({ maxLength: 5000 })
  @IsOptional()
  @IsString()
  @MaxLength(5000)
  notes?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  defaultChargeCardId?: string | null;

  @ApiPropertyOptional({
    enum: ['WEEKLY', 'MONTHLY'],
    description: 'How often this client is invoiced (weekly vs monthly invoice runs)',
  })
  @IsOptional()
  @IsIn(['WEEKLY', 'MONTHLY'])
  invoiceBillingFrequency?: 'WEEKLY' | 'MONTHLY';

  @ApiPropertyOptional({ type: [ServiceUserReferenceItemDto] })
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => ServiceUserReferenceItemDto)
  references?: ServiceUserReferenceItemDto[];

  @ApiPropertyOptional({ maxLength: 80 })
  @IsOptional()
  @IsString()
  @MaxLength(80)
  serviceUserNumber?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(120)
  residentId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(64)
  residentGuid?: string;
  /**
   * RP-12 duplicate check: the person's postcode, matched with their name against existing people
   * (the address itself is saved on the Address tab).
   */
  @ApiPropertyOptional({ maxLength: 16 })
  @IsOptional()
  @IsString()
  @MaxLength(16)
  postcode?: string;

  /** RP-12: create even though a person with the same name and date of birth / postcode exists. */
  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  confirmDuplicate?: boolean;

  /**
   * RP-12: a manager making the person Active (or changing them to Active) before the care-start
   * readiness checks are met gives the reason here (needs service_users.care_start.override).
   */
  @ApiPropertyOptional({ maxLength: 2000 })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  overrideReason?: string;
}
