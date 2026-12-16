import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IncidentPersonKind,
  IncidentPrivacyLevel,
  IncidentSeverity,
} from '@prisma/client';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsObject,
  IsEnum,
  IsIn,
  IsISO8601,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
} from 'class-validator';
import {
  IMMEDIATE_ACTION_CODES,
  INCIDENT_LOCATION_KEYS,
  OFFICE_WHO_INFORMED_KEYS,
} from '../incident-workflow.util';
import {
  INCIDENT_REPORT_CHANNELS,
  INCIDENT_REPORTER_TYPES,
  type IncidentReportChannel,
  type IncidentReporterType,
} from '../incident-reporter.util';

export class CreateIncidentDto {
  @ApiProperty({ description: 'Incident category id (IncidentCategory)' })
  @IsUUID()
  categoryId!: string;

  @ApiPropertyOptional({
    description: 'Incident subtype id (must belong to the category)',
  })
  @IsOptional()
  @IsUUID()
  subtypeId?: string;

  @ApiProperty({
    description: 'When the incident occurred (ISO 8601 date-time)',
  })
  @IsISO8601()
  occurredAt!: string;

  @ApiPropertyOptional({ description: 'Location id (lookups.Location)' })
  @IsOptional()
  @IsUUID()
  locationId?: string;

  @ApiPropertyOptional({ enum: INCIDENT_LOCATION_KEYS, description: 'Where it happened (optional)' })
  @IsOptional()
  @IsIn(INCIDENT_LOCATION_KEYS)
  locationKey?: string;

  @ApiPropertyOptional({ description: 'Where it happened, when locationKey is OTHER' })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  locationDetail?: string;

  @ApiPropertyOptional({ description: 'Specific area / location description' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  specificArea?: string;

  @ApiPropertyOptional({
    description: 'Primary person affected — service user id',
  })
  @IsOptional()
  @IsUUID()
  primaryServiceUserId?: string;

  @ApiPropertyOptional({ description: 'Primary person affected — employee id' })
  @IsOptional()
  @IsUUID()
  primaryEmployeeId?: string;

  @ApiPropertyOptional({
    type: [String],
    description: 'All service users involved; the first becomes the primary person when none is set',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50)
  @IsUUID('all', { each: true })
  serviceUserIds?: string[];

  @ApiPropertyOptional({
    type: [String],
    description: 'All staff members involved; the first becomes the primary employee when none is set',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50)
  @IsUUID('all', { each: true })
  employeeIds?: string[];

  @ApiPropertyOptional({
    enum: IncidentPersonKind,
    description: 'Kind of primary person affected',
  })
  @IsOptional()
  @IsEnum(IncidentPersonKind)
  primaryPersonKind?: IncidentPersonKind;

  @ApiPropertyOptional({
    enum: IncidentPersonKind,
    isArray: true,
    description: 'All kinds of person affected (multi-select)',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(7)
  @IsEnum(IncidentPersonKind, { each: true })
  affectedPersonKinds?: IncidentPersonKind[];

  @ApiPropertyOptional({
    description:
      'Name of the primary person affected when not a platform record (Family/Visitor/Other)',
  })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  primaryPersonName?: string;

  @ApiPropertyOptional({
    enum: INCIDENT_REPORTER_TYPES,
    default: 'STAFF',
    description:
      'Who reported it. STAFF needs reporterEmployeeId; SERVICE_USER needs reporterServiceUserId; FAMILY and PROFESSIONAL need reporterName; PUBLIC and ANONYMOUS need nothing.',
  })
  @IsOptional()
  @IsIn(INCIDENT_REPORTER_TYPES)
  reporterType?: IncidentReporterType;

  @ApiPropertyOptional({ description: 'Staff member who reported it (any employee, not only carers). Required when reporterType is STAFF.' })
  @IsOptional()
  @IsUUID()
  reporterEmployeeId?: string;

  @ApiPropertyOptional({ description: 'Service user who reported it. Required when reporterType is SERVICE_USER.' })
  @IsOptional()
  @IsUUID()
  reporterServiceUserId?: string;

  @ApiPropertyOptional({ description: 'Name of someone outside the organisation who reported it' })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  reporterName?: string;

  @ApiPropertyOptional({ description: 'Their relationship (e.g. Daughter) or job (e.g. GP, district nurse)' })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  reporterRelationship?: string;

  @ApiPropertyOptional({ description: 'A professional’s organisation, e.g. Greenwich Surgery' })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  reporterOrganisation?: string;

  @ApiPropertyOptional({ description: 'Their phone number or email' })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  reporterContact?: string;

  @ApiPropertyOptional({ enum: INCIDENT_REPORT_CHANNELS.filter((c) => c !== 'CARER_APP'), description: 'How it reached us' })
  @IsOptional()
  @IsIn(INCIDENT_REPORT_CHANNELS.filter((c) => c !== 'CARER_APP'))
  reportChannel?: IncidentReportChannel;

  @ApiPropertyOptional({ description: 'The person who reported it asked to hear what happens next' })
  @IsOptional()
  @IsBoolean()
  reporterWantsUpdate?: boolean;

  @ApiPropertyOptional({
    description:
      'Category-specific answers, validated per category key (see incident-category-details.util.ts)',
  })
  @IsOptional()
  @IsObject()
  categoryDetails?: Record<string, unknown>;

  @ApiPropertyOptional({
    nullable: true,
    description: 'Ambulance attended? null = not known',
  })
  @IsOptional()
  @IsBoolean()
  ambulanceAttended?: boolean | null;

  @ApiPropertyOptional({
    nullable: true,
    description: 'Taken to A&E? null = not known',
  })
  @IsOptional()
  @IsBoolean()
  takenToAe?: boolean | null;

  @ApiPropertyOptional({
    nullable: true,
    description: 'Admitted to hospital? null = not known',
  })
  @IsOptional()
  @IsBoolean()
  admittedToHospital?: boolean | null;

  @ApiPropertyOptional({
    description:
      'Visit (scheduled job) during which it happened or was discovered — must belong to the service user',
  })
  @IsOptional()
  @IsUUID()
  scheduledJobId?: string;

  @ApiProperty({ description: 'What happened' })
  @IsString()
  @MaxLength(8000)
  description!: string;

  @ApiPropertyOptional({ description: 'What happened immediately before' })
  @IsOptional()
  @IsString()
  @MaxLength(8000)
  contextBefore?: string;

  @ApiPropertyOptional({ description: 'What happened immediately afterwards' })
  @IsOptional()
  @IsString()
  @MaxLength(8000)
  contextAfter?: string;

  @ApiPropertyOptional({
    description:
      'Description of the actions taken (required when OTHER is ticked)',
  })
  @IsOptional()
  @IsString()
  @MaxLength(8000)
  immediateActions?: string;

  @ApiPropertyOptional({ enum: IMMEDIATE_ACTION_CODES, isArray: true })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @IsIn(IMMEDIATE_ACTION_CODES, { each: true })
  immediateActionCodes?: string[];

  @ApiPropertyOptional({ enum: OFFICE_WHO_INFORMED_KEYS, isArray: true })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @IsIn(OFFICE_WHO_INFORMED_KEYS, { each: true })
  whoInformedKeys?: string[];

  @ApiPropertyOptional({ description: 'Whether anyone was injured' })
  @IsOptional()
  @IsBoolean()
  injuryOccurred?: boolean;

  @ApiPropertyOptional({
    enum: IncidentSeverity,
    default: IncidentSeverity.LOW,
  })
  @IsOptional()
  @IsEnum(IncidentSeverity)
  severity?: IncidentSeverity;

  @ApiPropertyOptional({
    enum: IncidentPrivacyLevel,
    default: IncidentPrivacyLevel.NORMAL,
    description:
      'Needs incidents.set_privacy; never above what the user can view. Care policies may raise it.',
  })
  @IsOptional()
  @IsEnum(IncidentPrivacyLevel)
  privacyLevel?: IncidentPrivacyLevel;

  @ApiPropertyOptional({
    description: 'Share a safe summary with the shift handover',
  })
  @IsOptional()
  @IsBoolean()
  shareWithHandover?: boolean;
}
