import { Prisma } from '@prisma/client';

/**
 * SET-2: which General settings the system acts on today.
 *
 * A setting is LIVE when something outside the settings screens reads it: the API, the office screens or the
 * carer app. A setting is COMING_SOON when it is saved but nothing uses it yet. The office screens show
 * "Coming soon" beside it and disable its control, so nobody switches it on and believes it protects people.
 * The saved value is kept.
 *
 * `general-settings-status.spec.ts` keeps this list true:
 * - every column must be read somewhere, or be listed here as COMING_SOON;
 * - a COMING_SOON column must not be read anywhere, so building one forces it out of this list in the same change.
 *
 * Plan and decisions: SET-2 plan (waves 1 to 6).
 */
export type GeneralSettingStatus = 'LIVE' | 'COMING_SOON';

/** Saved but not used yet. Remove a column from here in the change that makes it work. */
export const COMING_SOON_GENERAL_SETTINGS = [
  // Wave 1: security and access.
  'optionalAllowInspectorLogin',
  'restrictLoginToShiftTimes',
  'shiftAccessMinutesBefore',
  'shiftAccessMinutesAfter',
  'preventCarerWebLogin',
  'restrictCarerToAllocatedServiceUsers',
  'criticalLockdownWebAccess',
  'criticalLockdownCareAppAccess',
  'privacySensitiveViewerRoles',
  'appSettingPinCodeRequired',
  'appSettingFingerprintLoginCareApp',
  'criticalMemorableAnswerRequired',
  // Wave 1: family portal.
  'optionalFamilyPortalEnabled',
  'optionalFamilyShareCarePlans',
  'optionalFamilyShareVisitInfo',
  'optionalFamilyShareAllActions',
  'optionalFamilySharingAuthRequired',
  // Wave 2: alerts and incidents.
  'alertActionsOverdueEnabled',
  'alertActionsOverdueMinutes',
  'alertScheduleJobsBeforeHours',
  'alertBeepOnNewAlert',
  'alertFluidAlertsEnabled',
  'incidentDetailsEditableMinutes',
  'incidentDisplayHours',
  'incidentDefaultStatus',
  'incidentTypeSettings',
  'incidentWhoInformedSettings',
  // Wave 3: rota and dom care.
  'domFutureVisitsDays',
  'travelAverageSpeedMph',
  'travelRoadFactor',
  'allocateEmployeeBy',
  'domLateVisitZoneAlerts',
  'domEmailTomorrowsSchedule',
  'domAppShowHoursBefore',
  'domShowServiceUserName',
  'domShowWeeklyHours',
  'domDownloadAllServiceUsers',
  'domShowAllEmployeesAcrossZones',
  'domWorkPatternCycles',
  'domCareShiftDefinitions',
  'domTextAlertsSentThisMonth',
  'domTextAlertsSentLastMonth',
  // Wave 4: workforce.
  'mandateComplianceForNewEmployees',
  'complianceApprovalForNewEmployee',
  'complianceRequiredBy',
  'defaultCarerStatus',
  'sendEmailWhenEmployeeActive',
  'allowMultipleRoles',
  'calculateSicknessBradfordScale',
  'recruitmentFunctionalityRequired',
  // Wave 5: care records.
  'recordServiceUserWellbeing',
  'recordEmployeeWellbeing',
  'wellbeingRegularity',
  'wellbeingLabel1',
  'wellbeingLabel2',
  'wellbeingLabel3',
  'wellbeingLabel4',
  'wellbeingLabel5',
  'enhancedRegularActionChecks',
  'showRegularActionsInDailyList',
  'allowFastAction',
  'actionsDefaultView',
  'appDefaultToObservationsTab',
  'optionalMedicationListRequired',
  'optionalMedicationAmendRoles',
  'optionalMhaDetentionRequired',
  'optionalRestraintRecordingRequired',
  'optionalCarePlanReadRequired',
  'optionalCarePlanReadCycleMonths',
  'optionalRemoveCreateNewCarePlan',
  'optionalAboutMeFields',
  'preAssessmentCareRequired',
  'preAssessmentComponents',
  'preAssessmentForms',
  'criticalGenerateActions',
  'optionalEmarIntegration',
  'optionalFormBuilderRequired',
  'optionalServiceManagementRequired',
  'optionalLearningDevSessionsRequired',
  'appSettingViewPoliciesCareApp',
  'appSettingViewPoliciesRosterApp',
  // Wave 6: privacy and data.
  'archiveServiceUserAfterMonths',
  'privacyNonActiveServiceUserDays',
  'privacyNotifyInternalMessage',
  'privacyNotifyEmail',
] as const satisfies readonly Prisma.OrganisationGeneralSettingsScalarFieldEnum[];

/**
 * LIVE columns that the API reads through a helper in the settings folder, not by name. The guard checks that
 * the helper itself is called from outside the settings folder.
 */
export const GENERAL_SETTINGS_READ_THROUGH: Partial<
  Record<Prisma.OrganisationGeneralSettingsScalarFieldEnum, string>
> = {
  domRotaResetEnabled: 'getRotaResetPolicy',
  domRotaResetNoticeHours: 'getRotaResetPolicy',
  domVisitResetEnabled: 'getVisitResetPolicy',
  domVisitResetWindowHours: 'getVisitResetPolicy',
  domMaxBackfillDays: 'getMaxBackfillDays',
  serviceUserWeeklyHoursSettings: 'getServiceUserWeeklyHoursSettings',
  alertRequiredCheckNotTicked: 'loadOrganisationAlertsSettings',
  marRequireCheckIn: 'parseMarSettings',
};

/**
 * LIVE columns that only the office screens act on (the API serves them; the screen applies them). The API repo
 * can't see the office app, so each one says where it is used.
 */
export const GENERAL_SETTINGS_USED_BY_OFFICE_SCREENS: Partial<
  Record<Prisma.OrganisationGeneralSettingsScalarFieldEnum, string>
> = {
  domDefaultVisitMinutes: 'Visit plan tab: the length a new visit starts with',
  domShowBlockedCarersInSchedule: 'Schedule: whether carers blocked for a visit are listed',
};

/** Bookkeeping columns, not settings. */
export const GENERAL_SETTINGS_META_COLUMNS = ['id', 'createdAt', 'updatedAt', 'updatedById'] as const;

const COMING_SOON = new Set<string>(COMING_SOON_GENERAL_SETTINGS);

/** Every setting column with its status, served with GET /settings/general as `fieldStatus`. */
export function generalSettingsFieldStatus(): Record<string, GeneralSettingStatus> {
  const meta = new Set<string>(GENERAL_SETTINGS_META_COLUMNS);
  const out: Record<string, GeneralSettingStatus> = {};
  for (const column of Object.keys(Prisma.OrganisationGeneralSettingsScalarFieldEnum)) {
    if (meta.has(column)) continue;
    out[column] = COMING_SOON.has(column) ? 'COMING_SOON' : 'LIVE';
  }
  return out;
}

export function isGeneralSettingComingSoon(column: string): boolean {
  return COMING_SOON.has(column);
}
