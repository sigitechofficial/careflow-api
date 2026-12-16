import { TWO_STEP_MODES, type TwoStepMode } from '../../auth/two-step/two-step.util';
import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  ValidateNested,
  IsUUID,
} from 'class-validator';
import {
  DomCareAllocationRuleDto,
  DomCareShiftDefinitionDto,
  DomJobCancellationRuleDto,
  DomLateVisitZoneAlertDto,
  ServiceUserWeeklyHoursSettingsDto,
  SupervisionSettingsDto,
} from './dom-care-settings.dto';
import { IncidentTypeSettingDto } from './incident-management.dto';
import { INCIDENT_DEFAULT_STATUSES } from '../incident-management.util';
import { MAR_DOSE_WINDOW_MODES, type MarDoseWindowMode } from '../mar-settings.util';
import {
  OptionalAboutMeFieldDto,
  OptionalFamilyShareVisitInfoDto,
} from './optional-settings.dto';
import { PreAssessmentChecklistItemDto } from './pre-assessment-settings.dto';
import { EmployeeVisaTypeDto } from './employee-visa-types.dto';
import { ReviewSettingsDto } from './review-settings.dto';
import { ORGANISATION_TIMEZONES } from '../organisation-timezone';
import { BANK_HOLIDAY_REGIONS } from '../../billing/bank-holiday-regions.util';
import { ALL_SYSTEM_ROLE_KEYS } from '../../common/auth/system-roles';
import { CARER_PICKER_ORDERS, type CarerPickerOrder } from '../carer-picker-order';

const TIME_DISPLAY_FORMATS = ['HH_XX', 'HH_MM'] as const;
const DATE_DISPLAY_FORMATS = ['DD_MM_YYYY', 'MM_DD_YYYY', 'YYYY_MM_DD'] as const;
const DEFAULT_CARER_STATUSES = ['ACTIVE', 'INACTIVE'] as const;
const HOLIDAY_UNITS = ['HOURS', 'DAYS'] as const;
const SALARY_CALCULATION_BASES = ['MONTHLY', 'WEEKLY'] as const;
const MULTI_CARER_FUNDER_CHARGE_MODES = ['COMBINED', 'FIXED'] as const;
const COMPLIANCE_REQUIRED_BY = ['ROLE_WORK_AREA', 'CITIZENSHIP'] as const;
const COMPLIANCE_APPROVAL_TYPES = ['MANAGER_APPROVAL', 'HR_APPROVAL'] as const;
const COMPLIANCE_ALLOCATION_MODES = ['WARN', 'BLOCK'] as const;
const COMPLIANCE_BLOCK_STATUSES = [
  'MISSING',
  'EXPIRED',
  'REJECTED',
  'EXPIRING_SOON',
  'PENDING_REVIEW',
  'REQUIRED',
] as const;
const WELLBEING_REGULARITIES = ['DAILY', 'WEEKLY', 'MONTHLY'] as const;
const ACTIONS_DEFAULT_VIEWS = ['TASK_LIST', 'ACTIONS_LIST'] as const;
const ALLOCATE_EMPLOYEE_BY = ['FLOOR', 'WARD', 'ZONE', 'UNIT'] as const;

export class UpdateOrganisationGeneralSettingsDto {
  @ApiPropertyOptional({ minimum: 1, maximum: 168 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(168)
  handoverReportLastHours?: number;

  @ApiPropertyOptional({
    minimum: 1,
    maximum: 90,
    nullable: true,
    description: 'Flag Duty of Candour overdue after this many days (null = off)',
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(90)
  incidentCandourOverdueDays?: number | null;

  @ApiPropertyOptional({ minimum: 1, maximum: 120 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(120)
  archiveServiceUserAfterMonths?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  archiveServiceUsersEnabled?: boolean;

  @ApiPropertyOptional({ enum: TIME_DISPLAY_FORMATS })
  @IsOptional()
  @IsIn(TIME_DISPLAY_FORMATS)
  timeDisplayFormat?: (typeof TIME_DISPLAY_FORMATS)[number];

  @ApiPropertyOptional({ enum: DATE_DISPLAY_FORMATS })
  @IsOptional()
  @IsIn(DATE_DISPLAY_FORMATS)
  dateDisplayFormat?: (typeof DATE_DISPLAY_FORMATS)[number];

  @ApiPropertyOptional({
    description: 'IANA timezone used for operational calendar days (schedules, ECM, today)',
    example: 'Europe/London',
  })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  @IsIn(ORGANISATION_TIMEZONES)
  timezone?: (typeof ORGANISATION_TIMEZONES)[number];

  @ApiPropertyOptional({
    description: 'Bank holidays for working-day timescales (e.g. survey alerts): UK (England and Wales), SCOTLAND or NORTHERN_IRELAND',
    enum: BANK_HOLIDAY_REGIONS,
  })
  @IsOptional()
  @IsIn(BANK_HOLIDAY_REGIONS)
  bankHolidayRegion?: (typeof BANK_HOLIDAY_REGIONS)[number];

  @ApiPropertyOptional({ enum: DEFAULT_CARER_STATUSES })
  @IsOptional()
  @IsIn(DEFAULT_CARER_STATUSES)
  defaultCarerStatus?: (typeof DEFAULT_CARER_STATUSES)[number];

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  sendEmailWhenEmployeeActive?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  allowMultipleRoles?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  allowWeekendDaysInHoliday?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  mandateComplianceForNewEmployees?: boolean;

  @ApiPropertyOptional({ enum: HOLIDAY_UNITS })
  @IsOptional()
  @IsIn(HOLIDAY_UNITS)
  defaultHolidaysUnit?: (typeof HOLIDAY_UNITS)[number];

  @ApiPropertyOptional({ enum: SALARY_CALCULATION_BASES })
  @IsOptional()
  @IsIn(SALARY_CALCULATION_BASES)
  salaryCalculationBasis?: (typeof SALARY_CALCULATION_BASES)[number];

  @ApiPropertyOptional({
    enum: MULTI_CARER_FUNDER_CHARGE_MODES,
    description:
      'COMBINED (default): funder charged for each carer hour sum. FIXED: funder charged once for visit window length.',
  })
  @IsOptional()
  @IsIn(MULTI_CARER_FUNDER_CHARGE_MODES)
  multiCarerFunderChargeMode?: (typeof MULTI_CARER_FUNDER_CHARGE_MODES)[number];

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  recruitmentFunctionalityRequired?: boolean;

  @ApiPropertyOptional({ enum: COMPLIANCE_REQUIRED_BY })
  @IsOptional()
  @IsIn(COMPLIANCE_REQUIRED_BY)
  complianceRequiredBy?: (typeof COMPLIANCE_REQUIRED_BY)[number];

  @ApiPropertyOptional({ enum: COMPLIANCE_APPROVAL_TYPES })
  @IsOptional()
  @IsIn(COMPLIANCE_APPROVAL_TYPES)
  complianceApprovalForNewEmployee?: (typeof COMPLIANCE_APPROVAL_TYPES)[number];

  @ApiPropertyOptional({
    enum: COMPLIANCE_ALLOCATION_MODES,
    description:
      'WARN (default for existing orgs): compliance issues are warnings. BLOCK: missing/expired/rejected mandatory checks cannot be allocated.',
  })
  @IsOptional()
  @IsIn(COMPLIANCE_ALLOCATION_MODES)
  complianceAllocationMode?: (typeof COMPLIANCE_ALLOCATION_MODES)[number];

  @ApiPropertyOptional({
    type: [String],
    enum: COMPLIANCE_BLOCK_STATUSES,
    description: 'Computed statuses that block allocation when mode is BLOCK. Default MISSING, EXPIRED, REJECTED.',
  })
  @IsOptional()
  @IsArray()
  @IsIn(COMPLIANCE_BLOCK_STATUSES, { each: true })
  complianceBlockStatuses?: (typeof COMPLIANCE_BLOCK_STATUSES)[number][];

  @ApiPropertyOptional({
    description: 'When true, overdue/expired learning snapshots are included in roster allocation checks.',
  })
  @IsOptional()
  @IsBoolean()
  includeLearningInAllocationBlock?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  calculateSicknessBradfordScale?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  recordServiceUserWellbeing?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  recordEmployeeWellbeing?: boolean;

  @ApiPropertyOptional({ enum: WELLBEING_REGULARITIES })
  @IsOptional()
  @IsIn(WELLBEING_REGULARITIES)
  wellbeingRegularity?: (typeof WELLBEING_REGULARITIES)[number];

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(80)
  wellbeingLabel1?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(80)
  wellbeingLabel2?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(80)
  wellbeingLabel3?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(80)
  wellbeingLabel4?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(80)
  wellbeingLabel5?: string;

  @ApiPropertyOptional({ type: [EmployeeVisaTypeDto] })
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => EmployeeVisaTypeDto)
  employeeVisaTypes?: EmployeeVisaTypeDto[];

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  enhancedRegularActionChecks?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  showRegularActionsInDailyList?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  allowFastAction?: boolean;

  @ApiPropertyOptional({ enum: ACTIONS_DEFAULT_VIEWS })
  @IsOptional()
  @IsIn(ACTIONS_DEFAULT_VIEWS)
  actionsDefaultView?: (typeof ACTIONS_DEFAULT_VIEWS)[number];

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  appDefaultToObservationsTab?: boolean;

  @ApiPropertyOptional({ enum: ALLOCATE_EMPLOYEE_BY })
  @IsOptional()
  @IsIn(ALLOCATE_EMPLOYEE_BY)
  allocateEmployeeBy?: (typeof ALLOCATE_EMPLOYEE_BY)[number];

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  restrictCarerToAllocatedServiceUsers?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  restrictLoginToShiftTimes?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  preventCarerWebLogin?: boolean;

  @ApiPropertyOptional({ minimum: 0, maximum: 120 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(120)
  shiftAccessMinutesBefore?: number;

  @ApiPropertyOptional({ minimum: 0, maximum: 120 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(120)
  shiftAccessMinutesAfter?: number;

  /** SET-2: Also show people the carer visits in the next N days (0 to 28). */
  @ApiPropertyOptional({ minimum: 0, maximum: 28 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(28)
  carerPeopleLookaheadDays?: number;

  @ApiPropertyOptional({
    minimum: 0,
    maximum: 100,
    description:
      'B4: "Minimum fields to publish a care plan" (0 = off, the default).',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(100)
  carePlanMinFieldsToPublish?: number;

  @ApiPropertyOptional({
    enum: ['WARN', 'BLOCK'],
    description:
      'B2: "Allow booking an assessment in the past": WARN (default) or BLOCK.',
  })
  @IsOptional()
  @IsIn(['WARN', 'BLOCK'])
  assessmentBookingInPast?: 'WARN' | 'BLOCK';

  @ApiPropertyOptional({
    minimum: 5,
    maximum: 720,
    description:
      'C6: "Default visit length (minutes)" for a new visit plan visit.',
  })
  @IsOptional()
  @IsInt()
  @Min(5)
  @Max(720)
  domDefaultVisitMinutes?: number;

  @ApiPropertyOptional({ type: [DomJobCancellationRuleDto] })
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => DomJobCancellationRuleDto)
  domJobCancellationRules?: DomJobCancellationRuleDto[];

  @ApiPropertyOptional({ minimum: 0, maximum: 1440 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(1440)
  domGlobalToleranceMinutes?: number;

  @ApiPropertyOptional({ minimum: 0, maximum: 50000 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(50000)
  domGeofenceDistanceMeters?: number;

  @ApiPropertyOptional({ minimum: 1, maximum: 52 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(52)
  domWorkPatternCycles?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  domShowAllEmployeesAcrossZones?: boolean;

  @ApiPropertyOptional({ enum: CARER_PICKER_ORDERS, description: 'How carers who fit a visit equally well are ordered' })
  @IsOptional()
  @IsIn(CARER_PICKER_ORDERS)
  carerPickerOrder?: CarerPickerOrder;

  @ApiPropertyOptional({ description: 'Also alert the people chosen for each branch about late visits' })
  @IsOptional()
  @IsBoolean()
  domLateVisitZoneAlertsEnabled?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  domEmailTomorrowsSchedule?: boolean;

  @ApiPropertyOptional({ minimum: 0, maximum: 168 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(168)
  domAppShowHoursBefore?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  domRestrictJobOutsideGeofence?: boolean;

  @ApiPropertyOptional({ description: 'Allow GPS check-in on the carer app' })
  @IsOptional()
  @IsBoolean()
  domCheckInGpsEnabled?: boolean;

  @ApiPropertyOptional({ description: 'Allow manual check-in on the carer app' })
  @IsOptional()
  @IsBoolean()
  domCheckInManualEnabled?: boolean;

  @ApiPropertyOptional({ description: 'Show NFC check-in on the carer app (scanner not shipped yet)' })
  @IsOptional()
  @IsBoolean()
  domCheckInNfcEnabled?: boolean;

  @ApiPropertyOptional({ description: 'Show QR check-in on the carer app (scanner not shipped yet)' })
  @IsOptional()
  @IsBoolean()
  domCheckInQrEnabled?: boolean;

  @ApiPropertyOptional({ minimum: 0, maximum: 50000 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(50000)
  domGeofenceToleranceMeters?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  domDownloadAllServiceUsers?: boolean;

  @ApiPropertyOptional({ minimum: 0, maximum: 365 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(365)
  domFutureVisitsDays?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  domAutoExtendRotaEnabled?: boolean;

  @ApiPropertyOptional({ description: 'Never charge the service user when the reason is a hospital admission' })
  @IsOptional()
  @IsBoolean()
  domCancellationHospitalExemption?: boolean;

  @ApiPropertyOptional({ minimum: 1, maximum: 90 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(90)
  domRotaHorizonDays?: number;

  @ApiPropertyOptional({ enum: ['FIXED_DAYS', 'CALENDAR_MONTH'] })
  @IsOptional()
  @IsIn(['FIXED_DAYS', 'CALENDAR_MONTH'])
  domRotaHorizonMode?: 'FIXED_DAYS' | 'CALENDAR_MONTH';

  @ApiPropertyOptional({ minimum: 0, maximum: 23 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(23)
  domAutoExtendRotaRunHour?: number;

  @ApiPropertyOptional({
    minimum: 0,
    maximum: 31,
    description: 'Most days back Backfill past visits may create (0 = backfill off)',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(31)
  domMaxBackfillDays?: number;

  @ApiPropertyOptional({
    description:
      "RP-90: allow \"Reset this person's rota\". Off by default; while off a manager with scheduling.rota.reset.override " +
      'can still reset with an override reason. Changing it needs settings.general.update and is audited.',
  })
  @IsOptional()
  @IsBoolean()
  domRotaResetEnabled?: boolean;

  @ApiPropertyOptional({
    minimum: 0,
    maximum: 168,
    description:
      'RP-90: how close to now a rota reset may reach — visits starting within this many hours are always kept. ' +
      'Past, started, worked, priced and invoiced visits are always kept whatever this is. Audited.',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(168)
  domRotaResetNoticeHours?: number;

  @ApiPropertyOptional({
    description:
      'JRY-79: a carer must be clocked in to the visit before recording a dose (default on). Office staff can still record on a carer’s behalf from the MAR with a reason.',
  })
  @IsOptional()
  @IsBoolean()
  marRequireCheckIn?: boolean;

  @ApiPropertyOptional({
    enum: MAR_DOSE_WINDOW_MODES,
    description:
      'JRY-79: a scheduled dose given outside its window. OFF nothing; REASON (default) the carer gives a reason and the office is alerted; BLOCK refused.',
  })
  @IsOptional()
  @IsIn([...MAR_DOSE_WINDOW_MODES])
  marDoseWindowMode?: MarDoseWindowMode;

  @ApiPropertyOptional({ minimum: 5, maximum: 720, description: 'JRY-79: minutes either side of the due time for a dose that is not time-critical (default 60).' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(5)
  @Max(720)
  marDoseWindowMinutes?: number;

  @ApiPropertyOptional({ description: 'JRY-81: a PRN medicine needs its indication, minimum gap and maximums before it can be saved (default on).' })
  @IsOptional()
  @IsBoolean()
  marPrnLimitsRequired?: boolean;

  @ApiPropertyOptional({
    enum: ['BLOCK', 'WARN'],
    description:
      'JRY-134: a medicine in the class of a recorded allergy. BLOCK (default): refused unless a user with service_users.medications.allergy_override gives a reason; WARN: saved with a warning.',
  })
  @IsOptional()
  @IsIn(['BLOCK', 'WARN'])
  marAllergyConflictMode?: 'BLOCK' | 'WARN';

  @ApiPropertyOptional({
    enum: ['BLOCK', 'WARN'],
    description:
      'JRY-144: a regular medicine whose dose times no visit covers. BLOCK (default): saved only with a resolution (family or self, or a visit to be added) and a note. WARN: saved, and shown as not on a visit on the MAR.',
  })
  @IsOptional()
  @IsIn(['BLOCK', 'WARN'])
  marUncoveredDoseMode?: 'BLOCK' | 'WARN';

  @ApiPropertyOptional({
    description:
      'JRY-145: pausing, stopping, cancelling or restarting a medicine needs a reason and who authorised it (default true).',
  })
  @IsOptional()
  @IsBoolean()
  marStatusChangeDetailsRequired?: boolean;

  @ApiPropertyOptional({
    description:
      'JRY-183: allow "Reset to planned" on one visit (the earlier delivery is kept and marked superseded). On by ' +
      'default; while off a manager with scheduling.visit.reset.override can still reset with an override reason. ' +
      'Changing it needs settings.general.update and is audited.',
  })
  @IsOptional()
  @IsBoolean()
  domVisitResetEnabled?: boolean;

  @ApiPropertyOptional({
    minimum: 1,
    maximum: 720,
    description:
      'JRY-183: a visit whose planned start is more than this many hours ago needs the manager override to be reset ' +
      '(default 72). Invoiced, charge-locked and paid visits can never be reset. Audited.',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(720)
  domVisitResetWindowHours?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  domShowWeeklyHours?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  domShowServiceUserName?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  domShowBlockedCarersInSchedule?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  domLateVisitAlertRequired?: boolean;

  @ApiPropertyOptional({ minimum: 1, maximum: 240 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(240)
  domLateVisitAlertMinutes?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  domLateVisitAlertEmail?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  domLateVisitAlertText?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  domLateVisitAlertNotification?: boolean;

  @ApiPropertyOptional({ type: [DomLateVisitZoneAlertDto] })
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => DomLateVisitZoneAlertDto)
  domLateVisitZoneAlerts?: DomLateVisitZoneAlertDto[];

  @ApiPropertyOptional({ type: [DomCareShiftDefinitionDto] })
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => DomCareShiftDefinitionDto)
  domCareShiftDefinitions?: DomCareShiftDefinitionDto[];

  @ApiPropertyOptional({ type: [DomCareAllocationRuleDto] })
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => DomCareAllocationRuleDto)
  domCareAllocationRules?: DomCareAllocationRuleDto[];

  @ApiPropertyOptional({ type: ServiceUserWeeklyHoursSettingsDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => ServiceUserWeeklyHoursSettingsDto)
  serviceUserWeeklyHoursSettings?: ServiceUserWeeklyHoursSettingsDto;

  @ApiPropertyOptional({ type: SupervisionSettingsDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => SupervisionSettingsDto)
  supervisionSettings?: SupervisionSettingsDto;

  @ApiPropertyOptional({ type: ReviewSettingsDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => ReviewSettingsDto)
  reviewSettings?: ReviewSettingsDto;

  @ApiPropertyOptional({ minimum: 1, maximum: 10080 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(10080)
  incidentDetailsEditableMinutes?: number;

  @ApiPropertyOptional({ minimum: 1, maximum: 8760 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(8760)
  incidentDisplayHours?: number;

  @ApiPropertyOptional({ description: 'Carers can change their incident report only for incidentDetailsEditableMinutes' })
  @IsOptional()
  @IsBoolean()
  incidentEditLimitEnabled?: boolean;

  @ApiPropertyOptional({ description: 'Closed incidents leave the carer’s list incidentDisplayHours after they close' })
  @IsOptional()
  @IsBoolean()
  incidentDisplayLimitEnabled?: boolean;

  @ApiPropertyOptional({ enum: INCIDENT_DEFAULT_STATUSES })
  @IsOptional()
  @IsIn([...INCIDENT_DEFAULT_STATUSES])
  incidentDefaultStatus?: (typeof INCIDENT_DEFAULT_STATUSES)[number];

  @ApiPropertyOptional({ type: [IncidentTypeSettingDto] })
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => IncidentTypeSettingDto)
  incidentTypeSettings?: IncidentTypeSettingDto[];

  @ApiPropertyOptional({ type: [IncidentTypeSettingDto] })
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => IncidentTypeSettingDto)
  incidentSeveritySettings?: IncidentTypeSettingDto[];

  @ApiPropertyOptional({ type: [IncidentTypeSettingDto] })
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => IncidentTypeSettingDto)
  incidentWhoInformedSettings?: IncidentTypeSettingDto[];

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  optionalEmarIntegration?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  optionalMedicationListRequired?: boolean;

  @ApiPropertyOptional({ type: [String] })
  @IsOptional()
  @IsArray()
  @IsUUID('all', { each: true })
  optionalMedicationAmendRoles?: string[];

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  optionalMhaDetentionRequired?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  optionalRestraintRecordingRequired?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  optionalCarePlanReadRequired?: boolean;

  @ApiPropertyOptional({ minimum: 1, maximum: 60 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(60)
  optionalCarePlanReadCycleMonths?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  optionalFormBuilderRequired?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  optionalRemoveCreateNewCarePlan?: boolean;

  @ApiPropertyOptional({ type: [OptionalAboutMeFieldDto] })
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => OptionalAboutMeFieldDto)
  optionalAboutMeFields?: OptionalAboutMeFieldDto[];

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  optionalServiceManagementRequired?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  optionalLearningDevSessionsRequired?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  optionalFamilyPortalEnabled?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  optionalFamilySharingAuthRequired?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  optionalFamilyShareAllActions?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  optionalFamilyShareCarePlans?: boolean;

  @ApiPropertyOptional({ type: OptionalFamilyShareVisitInfoDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => OptionalFamilyShareVisitInfoDto)
  optionalFamilyShareVisitInfo?: OptionalFamilyShareVisitInfoDto;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  optionalAllowInspectorLogin?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  preAssessmentCareRequired?: boolean;

  @ApiPropertyOptional({
    description: 'Initial assessment: "Assessment reviewer must be a different person from the assessor" (default on).',
  })
  @IsOptional()
  @IsBoolean()
  preAssessmentReviewerMustDiffer?: boolean;

  @ApiPropertyOptional({
    description:
      'Initial assessment: "Allow submitting an assessment without consent and assessor sign-off" (default off).',
  })
  @IsOptional()
  @IsBoolean()
  preAssessmentAllowNoConsentSignOff?: boolean;

  @ApiPropertyOptional({ type: [PreAssessmentChecklistItemDto] })
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => PreAssessmentChecklistItemDto)
  preAssessmentComponents?: PreAssessmentChecklistItemDto[];

  @ApiPropertyOptional({ type: [PreAssessmentChecklistItemDto] })
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => PreAssessmentChecklistItemDto)
  preAssessmentForms?: PreAssessmentChecklistItemDto[];

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  alertActionsOverdueEnabled?: boolean;

  @ApiPropertyOptional({ minimum: 1, maximum: 1440 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(1440)
  alertActionsOverdueMinutes?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  alertRequiredCheckNotTicked?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  alertRequiredMedicationNotGiven?: boolean;

  @ApiPropertyOptional({ minimum: 1, maximum: 168 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(168)
  alertScheduleJobsBeforeHours?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  alertBeepOnNewAlert?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  alertFluidAlertsEnabled?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  criticalGenerateActions?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  criticalMemorableAnswerRequired?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  criticalLockdownWebAccess?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  criticalLockdownCareAppAccess?: boolean;

  /** SET-2: Roles that can sign in during a lockdown (built-in role keys). */
  @ApiPropertyOptional({ type: [String], example: ['SUPER_ADMIN', 'ADMIN'] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50)
  @IsIn(ALL_SYSTEM_ROLE_KEYS, {
    each: true,
    message: 'Choose built-in roles only',
  })
  criticalLockdownWebRoles?: string[];

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  appSettingPinCodeRequired?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  appSettingViewPoliciesCareApp?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  appSettingViewPoliciesRosterApp?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  appSettingBookHolidaysCareApp?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  appSettingFingerprintLoginCareApp?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  appSettingSingleDeviceLoginCareApp?: boolean;

  /** Care app: the most phones at once when more than one is allowed (0 = no limit). */
  @ApiPropertyOptional({ minimum: 0, maximum: 20 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(20)
  appSettingMaxDevicesCareApp?: number;

  /** Office website: allow one person to be signed in on more than one browser or device. */
  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  officeMultipleDeviceLogin?: boolean;

  /** Office website: the most browsers or devices at once when more than one is allowed (0 = no limit). */
  @ApiPropertyOptional({ minimum: 0, maximum: 20 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(20)
  officeMaxDevices?: number;

  /** SEC-1: lock an office account or inspector login after too many failed sign-ins in a row. */
  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  signInLockEnabled?: boolean;

  @ApiPropertyOptional({ minimum: 3, maximum: 20 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(3)
  @Max(20)
  signInLockAfterAttempts?: number;

  @ApiPropertyOptional({ minimum: 5, maximum: 1440 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(5)
  @Max(1440)
  signInLockMinutes?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  signInLockEmailPerson?: boolean;

  /** SEC-1: who needs a code as well as their password to sign in to the office website. */
  @ApiPropertyOptional({ enum: TWO_STEP_MODES })
  @IsOptional()
  @IsIn(TWO_STEP_MODES)
  twoStepMode?: TwoStepMode;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  twoStepEmailCodes?: boolean;

  @ApiPropertyOptional({ minimum: 0, maximum: 30 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(30)
  twoStepTrustedDeviceDays?: number;

  @ApiPropertyOptional({ minimum: 1, maximum: 3650 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(3650)
  privacyNonActiveServiceUserDays?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  privacyNonActiveReviewEnabled?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  privacyNotifyInternalMessage?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  privacyNotifyEmail?: boolean;

  @ApiPropertyOptional({ type: [String] })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  privacySensitiveViewerRoles?: string[];
}
