import { MEDICATION_PROMPT_TASK_KEY, OBS_CORRECTION_REASON_KEY } from '../care-policies/care-policy.catalog';
import { isMarAutoCompletion, medicationPromptOutcomeFromMar } from './medication/medication-prompt-task.util';
import { humaniseCode } from '../notifications/notification-kinds';
import { medicineIsTimeSensitive } from '../scheduling/time-sensitive-visit.util';
import { carerMayUpdateBodyMapRecord } from '../body-map/body-map-carer-updates.util';
import { VISIT_CARE_NOT_DELIVERED_REASON_CODES } from '../scheduling/visit-care-not-delivered-reason.util';
import { consentTimelineEvent } from './visit-timeline-events.util';
import {
  resolveManualCheckInReason,
  type ResolvedManualCheckInReason,
} from './manual-check-in-reason.util';
import { checkInLogDetail } from './check-in-display.util';
import {
  DEFAULT_MED_MAX_MINUTES_BEFORE_CLOCK_IN,
  DEFAULT_PRN_REASON_MIN_LENGTH,
  OBS_ENTRY_MAX_FIELDS,
  VISIT_FINISH_REVIEW_GAP_KEY,
} from '../care-policies/care-policy.catalog';
import { checkDoseGivenTime, doseDueAt } from '../medications/medication-dose-timing.util';
import {
  evaluateObservationEntryMax,
  evaluateTaskConsent,
  evaluateTaskOutcomeReason,
  normalizeTaskConsent,
  observationEntryMaxMessage,
} from './care-record-rules.policy';
import { ObservationEscalationService } from '../service-user-observations/observation-escalation.service';
import {
  canLinkIncidentToVisit,
  incidentLookbackRefusal,
  resolveIncidentVisitLookback,
  type IncidentVisitLookback,
} from './incident-visit-lookback.policy';
import { CarePolicyService } from '../care-policies/care-policy.service';
import { carerPhotoConsent } from '../service-user-privacy/service-user-privacy.util';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { randomUUID } from 'crypto';
import { promises as fs } from 'fs';
import * as path from 'path';
import {
  AllocationStatus,
  CarerVisitPushKind,
  BodyMapPhotoConsentStatus,
  BodyMapRecordStatus,
  InitialAssessmentRiskLevel,
  InitialAssessmentRiskStatus,
  InitialAssessmentRiskType,
  MedicationAdministrationStatus,
  MedicationKind,
  MedicationPackStatus,
  IncidentPersonKind,
  IncidentSeverity,
  MedicationRecordStatus,
  Prisma,
  ScheduledJobStatus,
  ScheduledVisitStatus,
  VisitCareConsentStatus,
  VisitClockInArrivalKind,
  VisitOutcomeArea,
  VisitAttendanceEventType,
  VisitAttendanceVerificationMethod,
} from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { extractLoneWorkerBriefing } from '../initial-assessments/initial-assessment-lone-worker-risk.util';
import {
  mapMedicationOutcomesFromStatusCodes,
  syncMedicationVisitOutcomesFromStatusCodes,
} from '../lookups/visit-outcome-medication.util';
import { ScheduledJobsHousekeepingService } from '../scheduled-jobs-housekeeping/scheduled-jobs-housekeeping.service';
import { timingReasonSide, timingReasonSides } from '../scheduling/visit-delivery-assessment.util';
import { SaveVisitJobTasksDto } from '../scheduled-jobs-housekeeping/dto/save-visit-job-tasks.dto';
import { BodyMapService } from '../body-map/body-map.service';
import { bodyMapDiagramCatalogForMobile } from '../body-map/body-map-diagram-catalog.util';
import {
  BODY_MAP_VIDEO_MAX_BYTES,
  BODY_MAP_VIDEO_MAX_DURATION_MS,
  BODY_MAP_VIDEO_STORAGE_DIR,
  BODY_MAP_VIDEO_THUMBNAIL_MAX_BYTES,
  BODY_MAP_VIDEOS_PER_RECORD,
  detectThumbnailFormat,
  detectVideoFormat,
  mapBodyMapVideo,
  sanitizeVideoOriginalName,
} from '../body-map/body-map-video.util';
import type {
  CreateBodyMapRecordDto,
  CreateBodyMapReviewDto,
} from '../body-map/dto/create-body-map-record.dto';
import { VisitAttendanceService } from '../visit-attendance/visit-attendance.service';
import { EcmEvaluationService } from '../ecm/ecm-evaluation.service';
import { EcmExceptionsService } from '../ecm/ecm-exceptions.service';
import { VisitAreaLockService } from '../ecm/visit-area-lock.service';
import { VisitCheckInMethodGrantService } from '../ecm/visit-check-in-method-grant.service';
import { isAuthorisedManualGrantActive } from '../ecm/visit-check-in-method-grant.util';
import { EmployeeAppSosService } from './employee-app-sos.service';
import { MedicationNotificationHook } from '../medications/medication-notification.hook';
import { checkPrnDoseLimits } from '../medications/medication-dose-rules.util';
import {
  PRN_OVERRIDE_REASON_MIN_LENGTH,
  evaluatePrnLimits,
  prnLimitLabels,
  prnLimitsFromMedication,
  prnSummaryLine,
  prnWarningLine,
} from '../medications/medication-prn-limits.util';
import { AuditLogsService } from '../audit-logs/audit-logs.service';
import { AuditModule } from '../audit-logs/enums/audit-module.enum';
import { AuditAction } from '../audit-logs/enums/audit-action.enum';
import { auditSnapshot } from '../common/utils/audit-snapshot.util';
import { CarerVisitPushHook } from '../notifications/carer-visit-push.hook';
import type { EmployeeAppSosDto } from './dto/employee-app-sos.dto';
import { resolveJobMedicationRoundCode } from '../scheduled-jobs-housekeeping/visit-job-tasks.util';
import { parseTaskResets } from '../scheduled-jobs-housekeeping/visit-task-reset.util';
import {
  readSupportAutoClosed,
  SUPPORT_AUTO_CLOSED_META_KEY,
} from '../scheduled-jobs-housekeeping/support-auto-close.util';
import { activeServiceUserFlashMessageWhere } from '../service-user-flash-messages/active-flash-message.util';
import { CreateServiceUserObservationDto } from '../service-user-observations/dto/create-service-user-observation.dto';
import { validateObservationCreate } from '../service-user-observations/observation-payload.validation';
import {
  calculateNews2Score,
  extractWellbeingScoresFromPayload,
  shouldValidateEmployeeObservationPayload,
} from '../service-user-observations/observation-clinical.catalog';
import {
  VisitObservationsCatalogService,
  formatVisitObservationValue,
  inferVisitObservationStatus,
} from '../service-user-observations/visit-observations-catalog.service';
import { OrganisationGeneralSettingsService } from '../organisation-general-settings/organisation-general-settings.service';
import {
  DEFAULT_INCIDENT_SEVERITY_SETTINGS,
  incidentCatalogForApp,
  parseIncidentSeveritySettings,
} from '../organisation-general-settings/incident-management.util';
import {
  jobMetadataIsOvernight,
  nightDutyAppLabel,
  resolveStoredNightDuty,
} from '../service-user-visit-plans/visit-plan-night-duty.util';
import {
  combineOperationalDateAndHm,
  dayKeyInTimeZone,
  formatHmInTimeZone,
  operationalDayBounds,
  operationalTodayIso,
} from '../common/utils/operational-day.util';
import {
  VISIT_DUE_MEDICATION_SELECT,
  filterSchedulesDueOnVisit,
} from '../medications/medication-visit-due.util';
import { loadVisitTaskPlacement } from '../visit-tasks/visit-task-window.util';
import { formatUkDateLabel, parseCarerDateTimeInZone } from '../common/utils/uk-date-label.util';
import { deriveJobStatusFromVisits } from '../scheduling/scheduling-job-status.util';
import { loadVisitRefsByScheduledVisitIds } from '../scheduling/visit-ref-lookup.util';
import { resolveCareNotDelivered } from '../scheduling/visit-care-not-delivered-reason.util';
import { isClosedAfterAttendanceStatus } from '../scheduling/visit-status-groups.util';
import { VisitReconciliationsService } from '../billing/visit-reconciliations.service';
import {
  DEFAULT_TIME_TRUST_TOLERANCE_MINUTES,
  FutureVisitTimeError,
  resolveTrustedCompletionTimes,
  type StoredAttendanceTimeTrust,
  type TrustedCompletionTimes,
} from '../visit-attendance/visit-time-trust.util';
import { recordAttendanceCompletion } from '../visit-attendance/visit-attendance-verification.store';
import { resolveAllocationWindow } from '../job-allocations/allocation-window.util';
import { ScheduledVisitStatus as LocalVisitStatus } from '../scheduled-visits/enums/scheduled-visit-status.enum';
import type { EmployeeAppVisitCheckInDto } from './dto/employee-app-visit-check-in.dto';
import type { EmployeeAppAreaPresenceDto } from './dto/employee-app-area-presence.dto';
import {
  isCheckInMethodEnabled,
  mergeEnabledMethodsWithGrant,
  normalizeCheckInMethod,
  orgHasOptInCheckInMethod,
  resolveEnabledCheckInMethods,
} from './employee-app-check-in-methods.util';
import {
  nfcTagHash,
  toAttendanceVerificationMethod,
} from './employee-app-nfc-check-in.util';
import { formatNfcTagUid, normalizeNfcTagUid } from '../service-user-nfc-tags/nfc-tag-uid.util';
import type { EmployeeAppNfcTagMismatchDto } from './dto/employee-app-nfc-tag-mismatch.dto';
import type { EmployeeAppCheckInMethodRequestDto } from './dto/employee-app-check-in-method-request.dto';
import type { EmployeeAppVisitCompleteDto } from './dto/employee-app-visit-complete.dto';
import { CareAlertService } from '../care-alerts/care-alert.service';
import { loadOrganisationAlertsSettings } from '../organisation-general-settings/alerts-settings.util';
import {
  DEFAULT_LEAVING_CHECK_REQUIREMENT,
  DEFAULT_MISSING_LEAVING_CHECKS_POLICY,
  LEAVING_CHECK_ITEMS,
  evaluateLeavingChecks,
  type LeavingCheckConcern,
  type LeavingCheckKey,
  type LeavingCheckRequirements,
  type MissingLeavingChecksPolicy,
} from './leaving-checks.policy';
import type {
  EmployeeAppHandoverAcknowledgeDto,
  EmployeeAppIdentityDto,
  EmployeeAppIncidentDto,
  EmployeeAppLogConcernDto,
  EmployeeAppLogHandoverDto,
  EmployeeAppLogNoteDto,
  EmployeeAppMedicationAdminDto,
  EmployeeAppObservationWriteDto,
  EmployeeAppSaveTaskDto,
  EmployeeAppUnableToStartDto,
  EmployeeAppCareConsentDto,
  EmployeeAppVoiceNoteLinkDto,
} from './dto/employee-app-visit-writes.dto';
import type { EmployeeAppCreateBodyMapRecordDto } from './dto/employee-app-body-map-record.dto';
import type { EmployeeAppBodyMapWizardSubmitDto } from './dto/employee-app-body-map-wizard.dto';
import { employeeAppBodyMapWizardCatalog } from './body-map/employee-app-body-map-wizard.catalog';
import { mapWizardSubmitToCreateDto } from './body-map/employee-app-body-map-wizard.util';
import {
  enrichBodyMapRecordForMobile,
  flattenObservationBodyMapPins,
} from './body-map/employee-app-body-map-records.util';
import {
  buildVisitBlisterPacks,
  collectActivePackMedicationIds,
} from './medication/employee-app-visit-blister-packs.util';
import { indexMarBodyMapSites } from './medication/employee-app-mar-body-map-site.util';
import {
  DEFAULT_GEOFENCE_DISTANCE_METERS,
  resolveCarerGeofenceRadiusMeters,
} from './employee-app-geofence.util';
import { resolveDeviceEventTime } from './employee-app-device-time.util';
import {
  VISIT_DOSE_HAS_OUTCOME,
  VISIT_DOSE_RECORD_SELECT,
  dueTimesInVisitWindow,
  pickVisitDoseRecords,
  visitDoseRecordWhere,
} from './medication/employee-app-mar-visit-dose-record.util';
import {
  CURRENT_MAR_EVENT,
  MAR_CORRECTION_REASON_MIN_LENGTH,
  OBS_CORRECTION_REASON_MIN_LENGTH,
  observationCorrectionReason,
  requireMarCorrectionReason,
  sameRecordedDose,
  supersedeMarEvent,
} from '../medications/mar-record.util';
import {
  MAR_SETTINGS_SELECT,
  marDoseWindowForMedicine,
  parseMarSettings,
} from '../organisation-general-settings/mar-settings.util';
import { recordDoseUsed, reverseDoseUsed, stockBalance } from '../medications/medication-stock-ledger.util';
import { describeAllergyMatches, matchMedicationAllergies } from '../medications/medication-allergy-match.util';
import {
  buildMarAdminEchoFields,
  emptyMarAdminEchoFields,
} from './medication/employee-app-mar-echo.util';
import {
  MEDICATION_WITNESS_ABSENT_REASONS,
  MEDICATION_WITNESS_ABSENT_REASON_LABELS,
  buildMedicationWitnessEcho,
  medicationWitnessTimelineDetail,
  resolveMedicationWitnessColumns,
  type MedicationWitnessCoCarer,
} from '../medications/medication-witness.util';
import {
  plannedHowAssistedLabel,
  resolveVisitMedicationRoundFromDb,
} from './medication/employee-app-visit-medication-round.util';
import { medicationRequiresBodyMapSiteFromMed } from '../body-map/body-map-medication-eligibility.util';
import {
  EMPLOYEE_APP_COMPLETION_OUTCOMES,
  employeeAppTimingExceptionReasons,
  isEmployeeAppCompletionStatus,
} from './employee-app-visit-completion.util';
import { employeeAppKeySafePayload } from './employee-app-access.util';
import {
  VISIT_VOICE_NOTE_MAX_BYTES,
  VISIT_VOICE_NOTE_MAX_DURATION_MS,
  VISIT_VOICE_NOTE_STORAGE_DIR,
  detectVoiceNoteFormat,
  isAcceptedVoiceNoteDeclaredType,
  isVisitVoiceNoteEntryType,
  VISIT_VOICE_NOTE_AREA_LOCKED_TYPES,
  voiceNoteIdsOfEntry,
  voiceNoteLinkKey,
  voiceOnlyTimelineDetail,
} from './visit-voice-note.util';
import {
  mobileTypeCode,
  resolveObservationTypeCode,
} from './employee-app-observations.catalog';
import {
  contractError,
  deliveryOutcomeFromContract,
  leavingSafeChecksRecord,
  mapMarOutcomeCode,
  mapVisitOutcomeToStatus,
  newAuditRecordId,
  parseMedicationAdministrationKey,
  parsePrnDoseKey,
  statusToContractLabel,
  validationError,
  assertMarCarerAdministrationFields,
} from './employee-app-contract.util';
import { formatHm } from '../medication-charts/medication-chart-rounds.util';
import {
  computeVisitTaskProgress,
  inferVisitTaskOutcome,
  isVisitTaskAddressed,
  stripVisitTaskOutcomeNotes,
} from './visit-task-progress.util';
import {
  pickScheduleFromAssignment,
  visitTaskMatchesDay,
} from '../visit-tasks/visit-task-schedule.util';
import {
  parseObservationNumeric,
  resolveTaskObsLink,
} from './visit-task-obs-link.util';
import { syncObservationFromCompletedVisitTask } from './visit-task-obs-sync.util';
import { VisitTimelineService } from './visit-timeline.service';
import {
  IncidentsService,
  type CarerAppIncidentParams,
} from '../incidents/incidents.service';
import {
  buildIncidentFormCatalog,
  severityHintForAppKey,
} from '../incidents/incident-app-form.util';
import {
  CARER_INCIDENT_PHOTO_TYPES,
  incidentAttachmentBytesMatchType,
} from '../incidents/incident-attachment.config';
import {
  HANDOVER_TIMELINE_SOURCE_ID,
  VISIT_NOTE_TIMELINE_SOURCE_ID,
} from './visit-timeline.types';
import {
  concernTimelineTone,
  handoverTimelineTone,
  medicationOutcomeLabel,
  medicationTimelineTone,
  observationTimelineDetail,
  observationTimelineTone,
  parseOccurredAt,
  summarizeTimelineDetail,
  LOG_DETAIL_MAX,
  taskOutcomeTimelineDetail,
  taskOutcomeTimelineTone,
} from './visit-timeline.util';
import { arrivalEntry, isWorryingArrival, mockLocationEntry, outsideAreaEntry } from './visit-safety-timeline.util';
import { mapClockInArrivalReasonRow } from './employee-app-check-in-arrival-reasons';
import {
  buildUnableToStartBlock,
  employeeAppUnableToStartReasonLabel,
  isEmployeeAppUnableToStartReasonCode,
  type UnableToStartSummary,
} from './employee-app-unable-to-start.util';
import {
  activeAllocations,
  allocationIso,
  isLeadCarerOnVisit,
  SUPPORT_READ_ONLY_CODE,
  SUPPORT_READ_ONLY_MESSAGE,
  isMultiCarerVisit,
  buildSupportClockedOutBeforeLeadComplete,
  mapTwoPersonTaskFlags,
  readCoCarerPresenceMap,
  resolveCarerRole,
  resolveLeadEmployeeId,
  type CoCarerPresenceRecord,
} from './employee-app-multi-carer.util';
import type { EmployeeAppCoCarerPresenceDto } from './dto/employee-app-co-carer-presence.dto';
import {
  CARER_VISIBLE_RISK_WHERE,
  currentCarerRisks,
  findCarerVisibleIa,
  onePerRiskType,
} from './employee-app-ia-source.util';

import { visitPurposeForJob } from './visit-purpose.util';
import { isFluidType, normaliseFluidRecord } from '../service-user-observations/observation-fluid.util';
import { observationSnapshot } from '../service-user-observations/observation-correction.util';
import {
  CarerCalendarEventsService,
  type CarerVisitEvents,
} from './carer-calendar-events.service';
import { MAR_DUE_SELECT, marDueColumns } from '../medications/mar-due-time.util';
const ACTIVE_ALLOCATION: AllocationStatus[] = [
  AllocationStatus.PENDING_CONFIRMATION,
  AllocationStatus.ALLOCATED,
  AllocationStatus.CONFIRMED,
];

const EXCLUDED_JOB_STATUSES: ScheduledJobStatus[] = [
  ScheduledJobStatus.CANCELLED,
  ScheduledJobStatus.CALLED_OFF,
  ScheduledJobStatus.DRAFT,
];


/** Keys removed from `shell.location` (client computes geofence from lat/lng/radius only). */
export const EMPLOYEE_APP_SHELL_LOCATION_REMOVED_KEYS = [
  'label',
  'tone',
  'withinArea',
  'serviceUser',
  'source',
  'job',
  'distanceMeters',
] as const;

/** Trimmed visit destination for shell / details (API-02). Coords as 4dp strings. */
export function buildShellLocation(input: {
  latitude: number | null;
  longitude: number | null;
  allowedRadiusMeters: number;
}) {
  return {
    latitude: formatCoord4(input.latitude),
    longitude: formatCoord4(input.longitude),
    allowedRadiusMeters: input.allowedRadiusMeters,
  };
}

/** Round to 4 decimal places (numeric, for geofence math). */
export function roundCoord4(value: number | null | undefined): number | null {
  if (value == null || !Number.isFinite(value)) return null;
  return Math.round(value * 10_000) / 10_000;
}

/**
 * Serialize lat/lng for API responses with exactly 4 digits after the decimal
 * (e.g. "31.4390"). JSON numbers drop trailing zeros, so these are strings.
 */
export function formatCoord4(value: number | null | undefined): string | null {
  const rounded = roundCoord4(value);
  return rounded == null ? null : rounded.toFixed(4);
}

type Tone = 'danger' | 'warning' | 'primary' | 'success' | 'neutral';

type VisitJobRow = Prisma.ScheduledJobGetPayload<{
  include: {
    serviceUser: {
      select: {
        id: true;
        firstName: true;
        lastName: true;
        preferredName: true;
        dateOfBirth: true;
        nhsNumber: true;
        address: {
          select: {
            addressLine1: true;
            addressLine2: true;
            town: true;
            county: true;
            postcode: true;
            latitude: true;
            longitude: true;
            accessInstructions: true;
            keySafeNumber: true;
            accessMethod: true;
            keySafeLocation: true;
            deletedAt: true;
          };
        };
      };
    };
    visits: {
      where: { deletedAt: null; isActive: true };
      orderBy: { scheduledStartDateTime: 'asc' };
      select: {
        id: true;
        visitName: true;
        status: true;
        scheduledStartDateTime: true;
        scheduledEndDateTime: true;
        actualStartDateTime: true;
        actualEndDateTime: true;
        medicationRequired: true;
        notes: true;
        deliveryOutcome: true;
        notDeliveredReasonCode: true;
        notDeliveredNotes: true;
        visitPlanSlot: {
          select: {
            slotCode: true;
            medicationRoundCode: true;
            nightDuty: true;
            timeCritical: true;
            timeToleranceMinutes: true;
          };
        };
      };
    };
    allocations: {
      where: { deletedAt: null; isActive: true };
      select: {
        id: true;
        status: true;
        employeeId: true;
        isLeadCarer: true;
        allocatedAt: true;
        actualStartDateTime: true;
        actualEndDateTime: true;
        scheduledStartDateTime: true;
        scheduledEndDateTime: true;
        durationMinutes: true;
        employee: {
          select: {
            id: true;
            personalDetail: { select: { firstName: true; lastName: true } };
          };
        };
      };
    };
  };
}>;

/** The clock-in time kept in the visit metadata, when it is a time. */
function checkedInAtOf(checkIn: Record<string, unknown> | null | undefined): string | Date | null {
  const at = checkIn?.checkedInAt;
  return typeof at === 'string' || at instanceof Date ? at : null;
}

/** LS1-D: the clock-out end reason after checking it against the office catalogue. */
type ClockOutEndReasonChecked = {
  endReasonNeeded: boolean;
  code: string | null;
  notes: string | null;
  notesOnly: boolean;
};

@Injectable()
export class EmployeeAppVisitsService {
  private readonly logger = new Logger(EmployeeAppVisitsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly housekeeping: ScheduledJobsHousekeepingService,
    private readonly bodyMap: BodyMapService,
    private readonly attendance: VisitAttendanceService,
    private readonly ecmEvaluation: EcmEvaluationService,
    private readonly visitTimeline: VisitTimelineService,
    private readonly visitObservationsCatalog: VisitObservationsCatalogService,
    private readonly orgSettings: OrganisationGeneralSettingsService,
    private readonly areaLocks: VisitAreaLockService,
    private readonly checkInMethodGrants: VisitCheckInMethodGrantService,
    private readonly sos: EmployeeAppSosService,
    private readonly visitReconciliations: VisitReconciliationsService,
    private readonly carerPush: CarerVisitPushHook,
    private readonly ecmExceptions: EcmExceptionsService,
    private readonly incidents: IncidentsService,
    private readonly medNotifications: MedicationNotificationHook,
    private readonly auditLogs: AuditLogsService,
    private readonly obsEscalation: ObservationEscalationService,
    @Optional() private readonly carePolicies?: CarePolicyService,
    @Optional() private readonly careAlerts?: CareAlertService,
    @Optional() private readonly carerEvents?: CarerCalendarEventsService,
  ) {}

  /**
   * SU events (P-E3): the person's calendar events on the visit day and coming up, as carers may see
   * them. `duringVisit` uses this carer's planned time. Null when they can't be read (never blocks the visit).
   */
  private async loadServiceUserEvents(
    ctx: Awaited<ReturnType<typeof this.loadJobForEmployee>>,
    employeeId: string,
  ): Promise<CarerVisitEvents | null> {
    if (!this.carerEvents) return null;
    const myAllocation = ctx.job.allocations.find(
      (a) => a.employeeId === employeeId,
    );
    const window = resolveAllocationWindow(
      myAllocation
        ? {
            scheduledStartDateTime: myAllocation.scheduledStartDateTime ?? null,
            scheduledEndDateTime: myAllocation.scheduledEndDateTime ?? null,
            durationMinutes: myAllocation.durationMinutes ?? null,
          }
        : null,
      {
        scheduledStartDateTime: ctx.primaryVisit.scheduledStartDateTime,
        scheduledEndDateTime: ctx.primaryVisit.scheduledEndDateTime,
        estimatedDurationMinutes: ctx.job.estimatedDurationMinutes,
      },
    );
    try {
      return await this.carerEvents.forVisit({
        serviceUserId: ctx.job.serviceUserId,
        visitDay: dayKeyInTimeZone(
          ctx.job.scheduledStartDateTime,
          ctx.timeZone,
        ),
        visitStart: window.start,
        visitEnd: window.end,
        timeZone: ctx.timeZone,
      });
    } catch (err) {
      this.logger.warn(
        `Service-user events for visit ${ctx.job.id} could not be read: ${String(err)}`,
      );
      return null;
    }
  }

  /** INCIDENT_VISIT_LOOKBACK as the office set it (RC14); the D21 default without the service. */
  private incidentLookbackPolicy(): Promise<IncidentVisitLookback> {
    return this.carePolicies
      ? this.carePolicies.incidentVisitLookback()
      : Promise.resolve(resolveIncidentVisitLookback());
  }

  /**
   * Shared (multi-carer) visit: only the LEAD writes tasks, MAR, body map and identity.
   * Support may write log notes, their own handover, concerns, incidents and Obs-tab
   * observations (each reading belongs to its recorder). Single-carer: always allowed.
   */
  private assertLeadMayWriteCareRecord(
    employeeId: string,
    ctx: { job: { requiredCarers: number; allocations: VisitJobRow['allocations'] } },
  ): void {
    if (!isLeadCarerOnVisit(employeeId, ctx.job.requiredCarers, ctx.job.allocations)) {
      throw new ForbiddenException({
        code: SUPPORT_READ_ONLY_CODE,
        message: SUPPORT_READ_ONLY_MESSAGE,
      });
    }
  }

  /** "Completed by" on just these task rows (planned by assignment, extras by catalogue task). */
  private async stampTaskCompleter(
    jobId: string,
    employeeId: string,
    tasks: Array<{ assignmentId?: string | null; taskCatalogueTaskId?: string | null }>,
  ) {
    const rows = tasks
      .map((t) =>
        t.assignmentId
          ? { assignmentId: t.assignmentId }
          : t.taskCatalogueTaskId
            ? { assignmentId: null, taskCatalogueTaskId: t.taskCatalogueTaskId }
            : null,
      )
      .filter((w): w is NonNullable<typeof w> => w != null);
    if (rows.length === 0) return;
    await this.prisma.scheduledVisitTaskCompletion.updateMany({
      where: { supersededByResetId: null, scheduledJobId: jobId, isCompleted: true, OR: rows },
      data: { completedById: employeeId },
    });
  }

  /**
   * Log singletons (visit note, handover) are one timeline row per visit; a support
   * carer gets their own row so they never replace the lead's.
   */
  /**
   * After clock-in: how the person was found, and any location warning, as their own Log rows (see
   * visit-safety-timeline.util). Never fails the clock-in.
   */
  private async logArrivalAndLocation(
    jobId: string,
    visitId: string,
    employeeId: string,
    occurredAt: Date,
    a: {
      welfareOutcomeId: string | null;
      personSeen: boolean | null;
      accessViaKeySafe: boolean | null;
      requiresManagerReview: boolean;
      isMockLocation: boolean;
      outsideArea: boolean;
      distanceMeters: number | null;
      outsideAreaReason: string | null;
    },
  ): Promise<void> {
    try {
      const welfare = a.welfareOutcomeId
        ? await this.prisma.visitWelfareOutcomeCatalog.findFirst({
            where: /^[0-9a-f-]{36}$/i.test(a.welfareOutcomeId)
              ? { OR: [{ id: a.welfareOutcomeId }, { code: a.welfareOutcomeId }] }
              : { code: a.welfareOutcomeId },
            select: { label: true, tone: true },
          })
        : null;
      const entries = [
        arrivalEntry(employeeId, {
          welfareOutcomeLabel: welfare?.label ?? null,
          welfareOutcomeTone: welfare?.tone ?? null,
          personSeen: a.personSeen,
          accessViaKeySafe: a.accessViaKeySafe,
          requiresManagerReview: a.requiresManagerReview,
        }),
        a.isMockLocation ? mockLocationEntry(employeeId, 'in') : null,
        a.outsideArea
          ? outsideAreaEntry(employeeId, { distanceMeters: a.distanceMeters, reason: a.outsideAreaReason })
          : null,
      ].filter((e): e is NonNullable<typeof e> => Boolean(e));
      for (const entry of entries) {
        await this.visitTimeline.upsertEvent({
          scheduledJobId: jobId,
          scheduledVisitId: visitId,
          ...entry,
          occurredAt,
          createdByEmployeeId: employeeId,
        });
      }
      // Worrying answers alert the office straight away (ECM queue, in-app alert with sound).
      if (isWorryingArrival({ welfareTone: welfare?.tone ?? null, personSeen: a.personSeen, requiresManagerReview: a.requiresManagerReview })) {
        await this.ecmExceptions.raiseWelfareOnArrival({
          scheduledJobId: jobId,
          employeeId,
          welfareLabel: welfare?.label ?? null,
          welfareTone: welfare?.tone ?? null,
          personSeen: a.personSeen,
          requiresManagerReview: a.requiresManagerReview,
          accessViaKeySafe: a.accessViaKeySafe,
        });
      }
    } catch (err) {
      this.logger.warn(`Arrival Log rows failed for job=${jobId}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  /** Clock-out with a fake (mock) phone location gets its own Log row. */
  private async logMockLocationAtClockOut(
    jobId: string,
    visitId: string | null,
    employeeId: string,
    isMockLocation: boolean,
    occurredAt: Date,
  ): Promise<void> {
    if (!isMockLocation) return;
    await this.visitTimeline.upsertEvent({
      scheduledJobId: jobId,
      scheduledVisitId: visitId,
      ...mockLocationEntry(employeeId, 'out'),
      occurredAt,
      createdByEmployeeId: employeeId,
    });
  }

  private perCarerLogSourceId(
    baseSourceId: string,
    employeeId: string,
    ctx: { job: { requiredCarers: number; allocations: VisitJobRow['allocations'] } },
  ): string {
    const role = resolveCarerRole(employeeId, ctx.job.requiredCarers, ctx.job.allocations);
    return role === 'support' ? `${baseSourceId}:${employeeId}` : baseSourceId;
  }

  async sendSos(employeeId: string, jobId: string, dto: EmployeeAppSosDto) {
    const ctx = await this.loadJobForEmployee(employeeId, jobId);
    if (isVisitClosedForCarerSos(ctx.primaryVisit.status, ctx.job.status)) {
      contractError('VISIT_COMPLETED', 'Visit is already closed');
    }
    return this.sos.send(employeeId, jobId, dto);
  }

  async requestCheckInMethod(
    employeeId: string,
    jobId: string,
    dto: EmployeeAppCheckInMethodRequestDto,
  ) {
    const ctx = await this.loadJobForEmployee(employeeId, jobId);
    const visit = ctx.primaryVisit;
    const multi = isMultiCarerVisit(ctx.job.requiredCarers, ctx.job.allocations);
    const myAllocation = ctx.job.allocations.find((a) => a.employeeId === employeeId);
    const visitClosed =
      visit.status === ScheduledVisitStatus.COMPLETED ||
      visit.status === ScheduledVisitStatus.NOT_DELIVERED ||
      visit.status === ScheduledVisitStatus.PARTIALLY_COMPLETED ||
      visit.status === ScheduledVisitStatus.CANCELLED ||
      visit.status === ScheduledVisitStatus.CALLED_OFF;
    const alreadyCheckedIn = multi
      ? Boolean(myAllocation?.actualStartDateTime)
      : Boolean(visit.actualStartDateTime) ||
        visit.status === ScheduledVisitStatus.STARTED ||
        Boolean(ctx.checkIn);
    // Same-day only: past stuck check-ins are flagged in admin, not blocked here.
    await this.assertNoOtherSameDayActiveVisit(employeeId, jobId, ctx.timeZone);
    const geofence = await this.evaluateGeofence(ctx, dto.latitude, dto.longitude);
    const nfcTagAvailable = (await this.loadActiveNfcTags(ctx.job.serviceUserId)).length > 0;
    return this.checkInMethodGrants.createRequest({
      nfcTagAvailable,
      scheduledJobId: jobId,
      employeeId,
      note: dto.note,
      latitude: dto.latitude,
      longitude: dto.longitude,
      accuracyMeters: dto.accuracyMeters,
      isMockedLocation: dto.isMockedLocation,
      locationUnavailable: dto.locationUnavailable,
      withinArea: geofence.withinArea,
      distanceMeters: geofence.distanceMeters,
      alreadyCheckedIn,
      visitClosed,
    });
  }

  /**
   * Blocks office manual-grant requests when the carer is already clocked into
   * another visit on today's operational day. Mirrors the app active-visit gate
   * so request → authorise cannot succeed only to fail on final clock-in.
   */
  private async assertNoOtherSameDayActiveVisit(
    employeeId: string,
    currentJobId: string,
    timeZone: string,
  ): Promise<void> {
    const today = operationalTodayIso(new Date(), timeZone);
    const { start, end } = operationalDayBounds(today, timeZone);
    const other = await this.prisma.jobAllocation.findFirst({
      where: {
        employeeId,
        deletedAt: null,
        isActive: true,
        scheduledJobId: { not: currentJobId },
        actualStartDateTime: { not: null },
        actualEndDateTime: null,
        scheduledJob: {
          deletedAt: null,
          isActive: true,
          scheduledStartDateTime: { gte: start, lte: end },
          // A closed visit is never active — e.g. a support carer who has not
          // clocked out of a visit the lead already completed.
          status: {
            notIn: [
              ScheduledJobStatus.COMPLETED,
              ScheduledJobStatus.NOT_DELIVERED,
              ScheduledJobStatus.PARTIALLY_COMPLETED,
              ScheduledJobStatus.MISSED,
              ScheduledJobStatus.CANCELLED,
              ScheduledJobStatus.CALLED_OFF,
            ],
          },
        },
      },
      select: {
        scheduledJobId: true,
        scheduledJob: {
          select: {
            jobName: true,
            serviceUser: { select: { firstName: true, lastName: true } },
            visits: {
              where: { deletedAt: null, isActive: true },
              orderBy: { scheduledStartDateTime: 'asc' },
              take: 1,
              select: { visitName: true },
            },
          },
        },
      },
    });
    if (!other) return;

    const su = other.scheduledJob.serviceUser;
    const clientName = [su.firstName, su.lastName].filter(Boolean).join(' ').trim();
    const visitLabel =
      other.scheduledJob.visits[0]?.visitName?.trim() ||
      other.scheduledJob.jobName?.trim() ||
      clientName;
    const who = visitLabel ? ` (${visitLabel})` : '';
    contractError(
      'OTHER_VISIT_ACTIVE',
      `Another visit is already active. Resume that visit before clocking in${who}.`,
    );
  }

  async getWorkspace(employeeId: string, jobId: string) {
    const ctx = await this.loadJobForEmployee(employeeId, jobId);
    const [progress, overviewExtras, medProgress, geofenceSettings, checkInFlags, areaLock, methodGrant, officeContact, emergencyProtocols, incidentCatalog] =
      await Promise.all([
        this.resolveProgress(ctx),
        this.loadOverviewExtras(ctx),
        this.resolveMedicationProgress(ctx),
        this.loadGeofenceSettings(),
        this.loadCheckInMethodFlags(),
        this.areaLocks.getState(jobId),
        this.checkInMethodGrants.listForCarerVisit(jobId, employeeId),
        this.loadOfficeContact(),
        this.getEmergencyProtocols(),
        this.loadIncidentCatalog(),
    ]);
    const serviceUserEvents = await this.loadServiceUserEvents(ctx, employeeId);
    const nfcTags = await this.loadActiveNfcTags(ctx.job.serviceUserId);
    const nfcTagAvailable = nfcTags.length > 0;
    const nfcVisit = { nfcTagAvailable };
    const methodGrants = methodGrant;
    const latestGrant = methodGrants[0] ?? null;
    const checkInMethod = this.resolveCheckInMethod(ctx, employeeId);
    const gpsCheckIn = checkInMethod === 'GPS';
    const orgMethods = resolveEnabledCheckInMethods(checkInFlags, nfcVisit);
    const enabledMethods = mergeEnabledMethodsWithGrant(orgMethods, latestGrant);
    const manualFromGrant = isAuthorisedManualGrantActive(latestGrant);

    return {
      data: {
        shell: {
          ...(await this.buildShell(ctx, progress, medProgress, employeeId, geofenceSettings)),
          allergies: overviewExtras.allergies,
          flags: overviewExtras.flags,
          operationsLocked: gpsCheckIn && areaLock.operationsLocked,
          operationsLockedAt: gpsCheckIn ? areaLock.lockedAt : null,
          areaContinueAllowed: gpsCheckIn && areaLock.continueAllowed,
          checkInMethod,
        },
        overview: overviewExtras,
        /** SU events (P-E3): the person's events on the visit day and coming up; null when unavailable. */
        serviceUserEvents,
        clockInSettings: {
          enabledMethods,
          maxLocationAccuracyMeters: 50,
          // RT8: the visit's real start tolerance (time-critical slot, organisation late alert, global),
          // the same value clock-out and the office judge a late or early start by.
          timingGraceMinutes: await this.housekeeping.startToleranceMinutes(
            ctx.primaryVisit.visitPlanSlot,
          ),
          allowManualOverride:
            Boolean(checkInFlags.domCheckInManualEnabled) || manualFromGrant,
          allowedRadiusMeters: geofenceSettings.allowedRadiusMeters,
          requestOfficeAvailable: !orgHasOptInCheckInMethod(checkInFlags, nfcVisit),
          // sha256(`${serviceUserId}:${UID}`) per active tag — lets the app reject a
          // wrong tag offline. Empty when NFC is not usable for this visit.
          nfcTagHashes: enabledMethods.includes('NFC')
            ? nfcTags.map((t) => nfcTagHash(ctx.job.serviceUserId, t.uid))
            : [],
          checkInMethodRequest: latestGrant,
          checkInMethodRequests: methodGrants,
          // RC2 / U10: the office catalogue is the only Manual reason list. With an authorised
          // request the app shows its reason (officeReasonLabel) and asks only for a note (X1).
          manualReasons: await this.manualCheckInReasonsForApp(),
          ...(await this.getClockInArrivalReasons()),
        },
        clockOutSettings: {
          ...(await this.getClockOutEndReasons()),
          // X18: which leaving checks to ask and how (the office's care policies for this client).
          leavingChecks: await this.leavingChecksForApp(ctx.job.serviceUserId),
        },
        visitOutcomes: await this.getVisitOutcomesCatalog(),
        officeContact,
        emergencyProtocols,
        incidentCatalog,
      },
    };
  }

  /**
   * Admin Settings → Incident Management catalogs for Report an incident.
   * `required: false` hides a row; empty enabled set falls back to defaults.
   */
  /** Incident form catalog (types, severities, office-form lists) — also used outside a visit. */
  getIncidentCatalog() {
    return this.loadIncidentCatalog();
  }

  private async loadIncidentCatalog() {
    try {
      // Types come from the admin IncidentCategory catalog (same taxonomy as the
      // office incidents module) so the app's type == a real categoryId. Each
      // option carries its subtypes so the app can offer a subtype picker.
      const [settings, categories] = await Promise.all([
        this.prisma.organisationGeneralSettings.findFirst({
          select: { incidentSeveritySettings: true },
        }),
        this.prisma.incidentCategory.findMany({
          where: { isActive: true, deletedAt: null },
          orderBy: { sortOrder: 'asc' },
          select: {
            id: true,
            key: true,
            label: true,
            subtypes: {
              where: { isActive: true, deletedAt: null },
              orderBy: { sortOrder: 'asc' },
              select: { id: true, key: true, label: true },
            },
          },
        }),
      ]);
      // `form` carries the office Raise form's option lists so the app asks the same questions.
      // Who-informed uses that same office list (it adds police, 111 and "no one yet").
      const form = buildIncidentFormCatalog();
      return {
        types: categories.map((c) => ({
          key: c.id,
          code: c.key,
          label: c.label,
          subtypes: c.subtypes.map((s) => ({ key: s.id, code: s.key, label: s.label })),
        })),
        severities: incidentCatalogForApp(
          parseIncidentSeveritySettings(settings?.incidentSeveritySettings),
          DEFAULT_INCIDENT_SEVERITY_SETTINGS,
        ).map((o) => ({ ...o, description: severityHintForAppKey(o.key) })),
        whoInformed: form.whoInformed,
        form,
      };
    } catch {
      return {
        types: [],
        severities: incidentCatalogForApp(
          DEFAULT_INCIDENT_SEVERITY_SETTINGS,
          DEFAULT_INCIDENT_SEVERITY_SETTINGS,
        ),
        whoInformed: buildIncidentFormCatalog().whoInformed,
        form: buildIncidentFormCatalog(),
      };
    }
  }

  /** Admin Settings → Company details (contact name + phone). */
  private async loadOfficeContact() {
    const row = await this.prisma.companyProfile.findFirst({
      select: {
        contactName: true,
        displayName: true,
        companyName: true,
        phoneNumber: true,
      },
    });
    const phoneNumber = row?.phoneNumber?.trim() || null;
    const name =
      row?.contactName?.trim() ||
      row?.displayName?.trim() ||
      row?.companyName?.trim() ||
      'Office';
    return { name, phoneNumber };
  }

  /**
   * Bootstrap snapshot for the complete visit workspace. Tab-specific endpoints
   * remain available for lightweight refreshes after the initial load.
   */
  async getVisitDetails(employeeId: string, jobId: string) {
    const ctx = await this.loadJobForEmployee(employeeId, jobId);
    const [workspace, tasks, medication, observations, log, bodyMap, welfareOutcomes, careConsent, previousVisitNotes, visitPurpose] =
      await Promise.all([
        this.getWorkspace(employeeId, jobId),
        this.getTasks(employeeId, jobId),
        this.getMedication(employeeId, jobId),
        this.getObservations(employeeId, jobId),
        this.getLog(employeeId, jobId),
        this.getBodyMapWizard(employeeId, jobId),
        this.getWelfareOutcomes(),
        this.getCareConsent(employeeId, ctx.primaryVisit.id),
        this.visitTimeline.previousVisitNotes(jobId).catch(() => null),
        visitPurposeForJob(this.prisma, jobId).catch(() => null),
      ]);

    return {
      data: {
        schemaVersion: 1,
        generatedAt: new Date().toISOString(),
        jobId,
        organisationTimezone: ctx.timeZone,
        shell: workspace.data.shell,
        overview: workspace.data.overview,
        serviceUserEvents: workspace.data.serviceUserEvents,
        tasks: tasks.data,
        medication: medication.data,
        observations: observations.data,
        /** Notes, handover and concerns from this person's last visit (null when none were written). */
        previousVisitNotes,
        /** What this visit is for, from the visit plan (null when nothing was written). */
        visitPurpose,
        log: log.data,
        bodyMap: bodyMap.data,
        clockInSettings: workspace.data.clockInSettings,
        clockOutSettings: workspace.data.clockOutSettings,
        visitOutcomes: workspace.data.visitOutcomes,
        officeContact: workspace.data.officeContact,
        emergencyProtocols: workspace.data.emergencyProtocols,
        incidentCatalog: workspace.data.incidentCatalog,
        unableToStart: this.buildUnableToStartPayload(
          ctx,
          employeeId,
          await this.unableToStartBeforeClockIn(ctx),
        ),
        welfareOutcomes,
        careConsent,
      },
    };
  }

  /**
   * Org emergency protocols for the carer-app runner.
   * Maps catalog `code` → app `id`. Empty list → the app uses its built-in list.
   */
  async getEmergencyProtocols() {
    try {
      const rows = await this.prisma.emergencyProtocolCatalog.findMany({
        where: { isActive: true },
        orderBy: [{ sortOrder: 'asc' }, { title: 'asc' }],
        select: {
          code: true,
          title: true,
          subtitle: true,
          version: true,
          iconKey: true,
          steps: {
            orderBy: [{ sortOrder: 'asc' }, { action: 'asc' }],
            select: { action: true, detail: true },
          },
        },
      });
      return rows.map((r) => ({
        id: r.code,
        title: r.title,
        subtitle: r.subtitle,
        version: r.version,
        iconKey: r.iconKey,
        steps: r.steps.map((s) => ({ action: s.action, detail: s.detail })),
      }));
    } catch {
      return [];
    }
  }

  /**
   * Org-configurable on-entry welfare outcomes for the carer-app clock-in sheet.
   * Maps catalog `code` → app `id` (the app's existing shape). Empty list → the
   * app falls back to its built-in options.
   */
  async getWelfareOutcomes() {
    const rows = await this.prisma.visitWelfareOutcomeCatalog.findMany({
      where: { isActive: true },
      orderBy: [{ sortOrder: 'asc' }, { label: 'asc' }],
      select: { code: true, label: true, tone: true },
    });
    return rows.map((r) => ({ id: r.code, label: r.label, tone: r.tone }));
  }

  async getVisitOutcomesCatalog() {
    try {
      await syncMedicationVisitOutcomesFromStatusCodes(this.prisma);
    } catch {
      // Fall through — medication pills still come from status codes below.
    }
    const [statusCodes, rows] = await Promise.all([
      this.prisma.medicationStatusCode.findMany({
        where: { deletedAt: null, isActive: true },
        orderBy: [{ sortOrder: 'asc' }, { label: 'asc' }],
        select: {
          code: true,
          label: true,
          color: true,
          textColor: true,
          reasonRequirement: true,
          sortOrder: true,
        },
      }),
      this.prisma.visitOutcomeCatalog.findMany({
        where: { isActive: true },
        orderBy: [{ sortOrder: 'asc' }, { label: 'asc' }],
        select: {
          area: true,
          code: true,
          label: true,
          allowsReasons: true,
          sortOrder: true,
          reasons: {
            where: { isActive: true },
            orderBy: [{ sortOrder: 'asc' }, { label: 'asc' }],
            select: { label: true, requiresNotes: true, sortOrder: true },
          },
        },
      }),
    ]);
    const reasonsByCode = new Map<
      string,
      Array<{ label: string; requiresNotes: boolean; sortOrder: number }>
    >();
    for (const row of rows) {
      if (row.area !== VisitOutcomeArea.MEDICATION) continue;
      reasonsByCode.set(row.code.toUpperCase(), row.reasons);
    }
    const mapRows = (area: VisitOutcomeArea) =>
      rows
        .filter((r) => r.area === area)
        .map((r) => ({
          code: r.code,
          label: r.label,
          allowsReasons: r.allowsReasons,
          sortOrder: r.sortOrder,
          reasons: r.reasons.map((reason) => ({
            label: reason.label,
            requiresNotes: reason.requiresNotes,
            enabled: true,
            sortOrder: reason.sortOrder,
          })),
        }));
    return {
      medication: mapMedicationOutcomesFromStatusCodes({
        statusCodes,
        reasonsByCode,
      }),
      task: mapRows(VisitOutcomeArea.TASK),
      observation: mapRows(VisitOutcomeArea.OBSERVATION),
    };
  }

  /** Admin Settings catalogues — empty lists mean the app shows no picker. */
  async getClockOutEndReasons() {
    const rows = await this.prisma.visitClockOutEndReasonCatalog.findMany({
      where: { isActive: true },
      orderBy: [{ sortOrder: 'asc' }, { label: 'asc' }],
      select: {
        kind: true,
        label: true,
        requiresNotes: true,
        sortOrder: true,
        isActive: true,
      },
    });
    return {
      earlyEndReasons: rows
        .filter((r) => r.kind === VisitClockInArrivalKind.EARLY)
        .map(mapClockInArrivalReasonRow),
      lateEndReasons: rows
        .filter((r) => r.kind === VisitClockInArrivalKind.LATE)
        .map(mapClockInArrivalReasonRow),
    };
  }

  /** Admin Settings catalogues — empty lists mean the app shows no picker. */
  async getClockInArrivalReasons() {
    const rows = await this.prisma.visitClockInArrivalReasonCatalog.findMany({
      where: { isActive: true },
      orderBy: [{ sortOrder: 'asc' }, { label: 'asc' }],
      select: {
        kind: true,
        label: true,
        requiresNotes: true,
        sortOrder: true,
        isActive: true,
      },
    });
    return {
      earlyArrivalReasons: rows
        .filter((r) => r.kind === VisitClockInArrivalKind.EARLY)
        .map(mapClockInArrivalReasonRow),
      lateArrivalReasons: rows
        .filter((r) => r.kind === VisitClockInArrivalKind.LATE)
        .map(mapClockInArrivalReasonRow),
    };
  }

  /**
   * When a catalogue has rows, early/late check-in must pick one of those labels.
   * LS1-D: returns the code to store: an office arrival reason, or null (notes only, or on time).
   */
  private async assertCheckInArrivalReason(dto: EmployeeAppVisitCheckInDto): Promise<string | null> {
    const status = dto.timingStatus?.trim().toLowerCase();
    const kind =
      status === 'early'
        ? VisitClockInArrivalKind.EARLY
        : status === 'late'
          ? VisitClockInArrivalKind.LATE
          : null;
    if (!kind) return null;
    return this.assertArrivalReasonForKind(kind, dto.timingExceptionReasonCode, dto.timingExceptionNotes);
  }

  /** The arrival-reason rule for one direction (clock-in, or clock-out when it was not given then: LS1). */
  private async assertArrivalReasonForKind(
    kind: VisitClockInArrivalKind,
    reasonCode: string | null | undefined,
    reasonNotes: string | null | undefined,
  ): Promise<string | null> {
    const dto = { timingExceptionReasonCode: reasonCode ?? undefined, timingExceptionNotes: reasonNotes ?? undefined };
    const rows = await this.prisma.visitClockInArrivalReasonCatalog.findMany({
      where: { isActive: true, kind },
      select: { label: true, requiresNotes: true },
    });
    if (rows.length === 0) {
      if (!dto.timingExceptionNotes?.trim()) {
        contractError(
          'TIMING_NOTES_REQUIRED',
          kind === VisitClockInArrivalKind.EARLY
            ? 'Write why you arrived early'
            : 'Write why you arrived late',
        );
      }
      // LS1-D: no office list for this side, so the answer is notes only; a code sent is not stored.
      return null;
    }

    const chosen = dto.timingExceptionReasonCode?.trim();
    if (!chosen) {
      contractError(
        'TIMING_REASON_REQUIRED',
        kind === VisitClockInArrivalKind.EARLY
          ? 'Select a reason for early arrival'
          : 'Select a reason for late arrival',
      );
    }
    const match = rows.find((r) => r.label === chosen);
    if (!match) {
      contractError('INVALID_TIMING_REASON', 'Arrival reason is not in the office catalogue');
    }
    if (match.requiresNotes && !dto.timingExceptionNotes?.trim()) {
      contractError('TIMING_NOTES_REQUIRED', `Add notes for “${match.label}”`);
    }
    return match.label;
  }

  /** Clock-out picker is end-only. Arrival reasons were already captured at check-in. */
  /**
   * RT8: when the shared assessment says the end needs a reason (an early end or short visit, or an
   * overrun), the carer picks one from the office's clock-out catalogue for that direction. A reason
   * needed only for the start (late or early arrival) is the check-in reason, which completion uses.
   * LS1-D: returns the end reason to store. A code is kept only when it is one of the office's end
   * reasons; with no list for that side the answer is notes only and a code sent is dropped (an older
   * app sent the note as the code).
   */
  private async assertClockOutEndReason(
    dto: EmployeeAppVisitCompleteDto,
    timing: { requiresReason: boolean; durationExceptions: string[] } | null,
  ): Promise<ClockOutEndReasonChecked> {
    const sentCode = dto.timingExceptionReasonCode?.trim() || null;
    const sentNotes = dto.timingExceptionNotes?.trim() || null;
    const kind = !timing
      ? null
      : timing.durationExceptions.some((c) => c === 'EARLY_END' || c === 'ACTUAL_SHORT_VISIT')
        ? VisitClockInArrivalKind.EARLY
        : timing.durationExceptions.includes('OVERRUN')
          ? VisitClockInArrivalKind.LATE
          : null;
    if (!timing?.requiresReason || !kind) {
      // No end reason needed: a reason the carer gave anyway is kept only if it is an office end reason.
      if (!sentCode) return { endReasonNeeded: false, code: null, notes: sentNotes, notesOnly: false };
      const known = await this.prisma.visitClockOutEndReasonCatalog.findFirst({
        where: { isActive: true, label: sentCode, ...(kind ? { kind } : {}) },
        select: { label: true },
      });
      return { endReasonNeeded: false, code: known?.label ?? null, notes: sentNotes, notesOnly: false };
    }

    const rows = await this.prisma.visitClockOutEndReasonCatalog.findMany({
      where: { isActive: true, kind },
      select: { label: true, requiresNotes: true },
    });
    if (rows.length === 0) {
      if (!sentNotes) {
        contractError(
          'TIMING_NOTES_REQUIRED',
          kind === VisitClockInArrivalKind.EARLY
            ? 'Write why you clocked out early'
            : 'Write why you clocked out late',
        );
      }
      return { endReasonNeeded: true, code: null, notes: sentNotes, notesOnly: true };
    }

    const chosen = dto.timingExceptionReasonCode?.trim();
    if (!chosen) {
      contractError(
        'TIMING_REASON_REQUIRED',
        kind === VisitClockInArrivalKind.EARLY
          ? 'Select a reason for early clock-out'
          : 'Select a reason for late clock-out',
      );
    }
    const match = rows.find((r) => r.label === chosen);
    if (!match) {
      contractError('INVALID_TIMING_REASON', 'Clock-out reason is not in the office catalogue');
    }
    if (match.requiresNotes && !sentNotes) {
      contractError('TIMING_NOTES_REQUIRED', `Add notes for “${match.label}”`);
    }
    return { endReasonNeeded: true, code: match.label, notes: sentNotes, notesOnly: false };
  }

  private mapCareConsent(row: {
    status: VisitCareConsentStatus;
    reason: string | null;
    deviceRecordedAt: Date | null;
    createdAt: Date;
    updatedAt: Date;
    capturedByEmployeeId: string;
  } | null) {
    if (!row) {
      return {
        required: true,
        status: null,
        reason: null,
        recordedAt: null,
        capturedByEmployeeId: null,
      };
    }
    return {
      required: true,
      status: row.status,
      reason: row.reason,
      recordedAt: (row.deviceRecordedAt ?? row.updatedAt ?? row.createdAt).toISOString(),
      capturedByEmployeeId: row.capturedByEmployeeId,
    };
  }

  async getCareConsent(_employeeId: string, scheduledVisitId: string) {
    // The current delivery's consent; one superseded by "Reset to planned" (JRY-183) stays as evidence only.
    const row = await this.prisma.visitCareConsent.findFirst({
      where: { scheduledVisitId, supersededByResetId: null, voidedAt: null },
      select: {
        status: true,
        reason: true,
        deviceRecordedAt: true,
        createdAt: true,
        updatedAt: true,
        capturedByEmployeeId: true,
      },
    });
    return this.mapCareConsent(row);
  }

  async getCareConsentForJob(employeeId: string, jobId: string) {
    const ctx = await this.loadJobForEmployee(employeeId, jobId);
    return { data: await this.getCareConsent(employeeId, ctx.primaryVisit.id) };
  }

  async saveCareConsent(employeeId: string, jobId: string, dto: EmployeeAppCareConsentDto) {
    const ctx = await this.loadJobForEmployee(employeeId, jobId);
    const visit = ctx.primaryVisit;
    const myAllocation = ctx.job.allocations.find((a) => a.employeeId === employeeId);

    if (!isLeadCarerOnVisit(employeeId, ctx.job.requiredCarers, ctx.job.allocations)) {
      validationError('Only the lead carer can record consent to care');
    }

    if (
      visit.status === ScheduledVisitStatus.COMPLETED ||
      visit.status === ScheduledVisitStatus.NOT_DELIVERED ||
      visit.status === ScheduledVisitStatus.PARTIALLY_COMPLETED ||
      visit.status === ScheduledVisitStatus.CANCELLED ||
      visit.status === ScheduledVisitStatus.CALLED_OFF
    ) {
      contractError('VISIT_COMPLETED', 'Visit is already closed');
    }

    const checkedIn =
      Boolean(myAllocation?.actualStartDateTime) || Boolean(ctx.checkIn);
    if (!checkedIn) {
      contractError('NOT_CHECKED_IN', 'Clock in before recording consent to care');
    }

    if (dto.status === 'DECLINED' && !dto.reason?.trim()) {
      validationError('A reason is required when consent is declined');
    }

    const replay = await this.findIdempotentReplay(jobId, dto.idempotencyKey);
    if (replay) return { data: replay };

    const deviceRecordedAt = dto.deviceRecordedAt ? new Date(dto.deviceRecordedAt) : new Date();
    const status =
      dto.status === 'DECLINED' ? VisitCareConsentStatus.DECLINED : VisitCareConsentStatus.GRANTED;
    const reason = dto.status === 'DECLINED' ? dto.reason!.trim() : dto.reason?.trim() || null;

    // One consent per visit among the CURRENT delivery (partial unique index); a superseded one is kept.
    const timeZone = await this.visitTimeline.timeZone();
    // RC12 (X20): the consent and its visit-log entry are saved together.
    const row = await this.prisma.$transaction(async (tx) => {
      const current = await tx.visitCareConsent.findFirst({
        where: { scheduledVisitId: visit.id, supersededByResetId: null, voidedAt: null },
        select: { id: true },
      });
      const saved = current
        ? await tx.visitCareConsent.update({
            where: { id: current.id },
            data: { capturedByEmployeeId: employeeId, status, reason, deviceRecordedAt },
          })
        : await tx.visitCareConsent.create({
            data: {
              scheduledVisitId: visit.id,
              scheduledJobId: jobId,
              serviceUserId: ctx.job.serviceUserId,
              capturedByEmployeeId: employeeId,
              status,
              reason,
              deviceRecordedAt,
            },
          });
      await this.visitTimeline.record(
        consentTimelineEvent({
          scheduledJobId: jobId,
          scheduledVisitId: visit.id,
          consentId: saved.id,
          employeeId,
          granted: status === VisitCareConsentStatus.GRANTED,
          reason,
          occurredAt: deviceRecordedAt,
        }),
        tx,
        timeZone,
      );
      return saved;
    });

    const data = this.mapCareConsent(row);
    await this.mergeEmployeeAppMeta(jobId, (ea) => ({
      ...ea,
      careConsent: data,
      idempotency: {
        ...((ea.idempotency as Record<string, unknown>) ?? {}),
        [dto.idempotencyKey]: data,
      },
    }));

    return { data };
  }

  async reportAreaPresence(
    employeeId: string,
    jobId: string,
    dto: EmployeeAppAreaPresenceDto,
  ) {
    const ctx = await this.loadJobForEmployee(employeeId, jobId);
    const visit = ctx.primaryVisit;
    const completed =
      visit.status === ScheduledVisitStatus.COMPLETED ||
      visit.status === ScheduledVisitStatus.NOT_DELIVERED ||
      visit.status === ScheduledVisitStatus.PARTIALLY_COMPLETED ||
      ctx.job.status === ScheduledJobStatus.COMPLETED ||
      ctx.job.status === ScheduledJobStatus.NOT_DELIVERED ||
      ctx.job.status === ScheduledJobStatus.PARTIALLY_COMPLETED;
    if (completed) {
      throw new BadRequestException('Visit is already completed');
    }
    if (!this.isEmployeeCheckedInForVisit(employeeId, ctx)) {
      contractError('NOT_CHECKED_IN', 'Clock in before reporting visit area presence');
    }

    const checkInMethod = this.resolveCheckInMethod(ctx, employeeId);
    if (checkInMethod !== 'GPS') {
      return {
        data: {
          operationsLocked: false,
          operationsLockedAt: null,
          withinArea: true,
          skipped: true,
          skipReason: 'CHECK_IN_METHOD',
        },
      };
    }

    const geofence = await this.evaluateGeofence(ctx, dto.latitude, dto.longitude);
    const outsideArea = Boolean(dto.outsideArea) || !geofence.withinArea;
    const state = await this.areaLocks.syncOutsidePresence({
      scheduledJobId: jobId,
      employeeId,
      outsideArea,
      latitude: dto.latitude,
      longitude: dto.longitude,
      distanceMeters: geofence.distanceMeters,
    });

    return {
      data: {
        operationsLocked: state.operationsLocked,
        operationsLockedAt: state.lockedAt,
        withinArea: state.withinArea,
        continueAllowed: state.continueAllowed,
      },
    };
  }

  async checkIn(employeeId: string, jobId: string, dto: EmployeeAppVisitCheckInDto) {
    const ctx = await this.loadJobForEmployee(employeeId, jobId);
    const visit = ctx.primaryVisit;
    const multi = isMultiCarerVisit(ctx.job.requiredCarers, ctx.job.allocations);
    const myAllocation = ctx.job.allocations.find((a) => a.employeeId === employeeId);

    if (
      visit.status === ScheduledVisitStatus.COMPLETED ||
      visit.status === ScheduledVisitStatus.NOT_DELIVERED ||
      visit.status === ScheduledVisitStatus.PARTIALLY_COMPLETED ||
      visit.status === ScheduledVisitStatus.CANCELLED ||
      visit.status === ScheduledVisitStatus.CALLED_OFF
    ) {
      contractError('VISIT_COMPLETED', 'Visit is already closed');
    }

    // Single-carer: visit-level already-checked-in (unchanged).
    // Double-up: each carer clocks in independently via allocation actualStart.
    const arrivalReasonCode = await this.assertCheckInArrivalReason(dto);
    await this.assertCheckInMethodEnabled(dto.method, jobId, employeeId);
    // RC2 / U10 / X1: one reason catalogue; with an office authorisation the reason is the office's.
    const manualReason = await this.resolveManualReasonForCheckIn(dto, jobId, employeeId);

    const alreadyCheckedIn = multi
      ? Boolean(myAllocation?.actualStartDateTime)
      : Boolean(visit.actualStartDateTime) ||
        visit.status === ScheduledVisitStatus.STARTED ||
        Boolean(ctx.checkIn);
    if (alreadyCheckedIn) {
      contractError(
        'ALREADY_CHECKED_IN',
        multi
          ? 'You are already checked in to this visit'
          : 'Visit is already checked in',
      );
    }

    // NFC must prove presence with a real, active tag belonging to this client.
    const nfcTag =
      normalizeCheckInMethod(dto.method) === 'NFC'
        ? await this.resolveCheckInNfcTag(ctx.job.serviceUserId, dto.nfcTagUid, jobId, employeeId)
        : null;

    const now = new Date();
    const deviceRecordedAt = dto.deviceRecordedAt ?? dto.deviceCapturedAt ?? now.toISOString();
    // The visit starts when the carer clocked in on the phone, not when an offline
    // clock-in reached the server. `now` stays as the time the server received it.
    const checkInAt = resolveDeviceEventTime(deviceRecordedAt, now).at;
    const idempotencyKey = dto.idempotencyKey ?? dto.clientEventId ?? null;
    const geofence = await this.evaluateGeofence(ctx, dto.latitude, dto.longitude);

    const checkInMethod = normalizeCheckInMethod(dto.method);
    // GPS is the only method that must be inside the visit area (or give a
    // geofence reason). Manual / NFC / QR already carry their own exception
    // evidence — do not fail them because last-known GPS is far from the job.
    if (checkInMethod === 'GPS') {
      await this.attendance.assertGeofencePolicy({
        outsideGeofence: !geofence.withinArea,
        outsideGeofenceReason:
          dto.outsideGeofenceReason ?? dto.manualOverrideNotes,
        restrictOutside: geofence.restrictOutside,
      });
    }

    const checkInPayload = {
      clientEventId: dto.clientEventId ?? null,
      idempotencyKey,
      deviceCapturedAt: deviceRecordedAt,
      deviceRecordedAt,
      locationCapturedAt: dto.locationCapturedAt ?? null,
      latitude: dto.latitude ?? null,
      longitude: dto.longitude ?? null,
      accuracyMeters: dto.accuracyMeters ?? null,
      isMockLocation: dto.isMockedLocation ?? dto.isMockLocation ?? false,
      outsideGeofence: !geofence.withinArea,
      outsideGeofenceReason: dto.outsideGeofenceReason?.trim() ?? null,
      identityConfirmed: dto.identityConfirmed ?? false,
      method: checkInMethod,
      timingStatus: dto.timingStatus ?? null,
      timingExceptionReasonCode: arrivalReasonCode,
      timingExceptionNotes: dto.timingExceptionNotes ?? null,
      manualOverrideReasonCode: manualReason?.code ?? dto.manualOverrideReasonCode ?? null,
      manualOverrideReasonLabel: manualReason?.label ?? null,
      carerReasonCode: manualReason?.carerReasonCode ?? null,
      manualOverrideNotes: dto.manualOverrideNotes ?? null,
      checkInMethodGrantId: manualReason?.checkInMethodGrantId ?? null,
      authorisedByName: manualReason?.authorisedByName ?? null,
      authorisedAt: manualReason?.authorisedAt ?? null,
      officeNote: manualReason?.officeNote ?? null,
      welfareOutcomeId: dto.welfareOutcomeId ?? null,
      personSeen: dto.personSeen ?? null,
      accessViaKeySafe: dto.accessViaKeySafe ?? null,
      requiresManagerReview: dto.requiresManagerReview ?? false,
      checkedInAt: checkInAt.toISOString(),
      serverReceivedAt: now.toISOString(),
      employeeId,
      distanceMeters: geofence.distanceMeters,
      nfcTagId: nfcTag?.id ?? null,
      nfcTagLabel: nfcTag?.label ?? null,
    };

    // RC2 / A2: the visit, the attendance event and the office authorisation are written together,
    // so a check-in can never be recorded without the authorisation it used (or the other way round).
    const grantId = manualReason?.checkInMethodGrantId ?? null;
    await this.prisma.$transaction(async (tx) => {
      if (grantId && !(await this.checkInMethodGrants.claimForCheckIn(tx, grantId, now))) {
        validationError(
          'The office authorisation for Manual check-in has expired or was already used. Ask the office again.',
        );
      }
      await tx.scheduledVisit.update({
        where: { id: visit.id },
        data: {
          status: ScheduledVisitStatus.STARTED,
          // Envelope start = first carer on site: keep the earliest clock-in, also
          // when a partner's earlier offline clock-in syncs after a later one.
          actualStartDateTime:
            visit.actualStartDateTime && visit.actualStartDateTime <= checkInAt
              ? visit.actualStartDateTime
              : checkInAt,
        },
      });
      if (myAllocation?.id) {
        await tx.jobAllocation.update({
          where: { id: myAllocation.id },
          data: { actualStartDateTime: myAllocation.actualStartDateTime ?? checkInAt },
        });
      }
      const visits = await tx.scheduledVisit.findMany({
        where: { scheduledJobId: jobId, deletedAt: null, isActive: true },
        select: { status: true },
      });
      const jobRow = await tx.scheduledJob.findUnique({ where: { id: jobId } });
      if (jobRow) {
        const nextStatus = deriveJobStatusFromVisits(visits, jobRow.status);
        if (nextStatus !== jobRow.status) {
          await tx.scheduledJob.update({
            where: { id: jobId },
            data: { status: nextStatus },
          });
        }
      }

      const previousMeta = this.parseMetadata(ctx.job.metadata);
      const previousEa =
        typeof previousMeta.employeeApp === 'object' && previousMeta.employeeApp
          ? (previousMeta.employeeApp as Record<string, unknown>)
          : {};
      const previousCheckIns =
        typeof previousEa.checkIns === 'object' && previousEa.checkIns
          ? (previousEa.checkIns as Record<string, unknown>)
          : {};
      const employeeApp = {
        ...previousEa,
        // Keep last checkIn blob for single-carer / legacy clients.
        checkIn: checkInPayload,
        checkIns: { ...previousCheckIns, [employeeId]: checkInPayload },
        identityConfirmed: checkInPayload.identityConfirmed,
      };
      await tx.scheduledJob.update({
        where: { id: jobId },
        data: {
          metadata: { ...previousMeta, employeeApp } as Prisma.InputJsonValue,
        },
      });

      await this.attendance.recordEvent(
        {
          scheduledJobId: jobId,
          scheduledVisitId: visit.id,
          jobAllocationId: ctx.allocationId,
          employeeId,
          eventType: VisitAttendanceEventType.CHECK_IN,
          verificationMethod: toAttendanceVerificationMethod(checkInMethod),
          occurredAt: checkInAt,
          deviceCapturedAt: new Date(deviceRecordedAt),
          clientEventId: idempotencyKey ?? undefined,
          latitude: dto.latitude,
          longitude: dto.longitude,
          accuracyMeters: dto.accuracyMeters,
          isMockLocation: dto.isMockedLocation ?? dto.isMockLocation ?? false,
          outsideGeofence: !geofence.withinArea,
          outsideGeofenceReason: dto.outsideGeofenceReason,
          distanceMeters: geofence.distanceMeters,
          identityConfirmed: dto.identityConfirmed ?? false,
          checkInMethodGrantId: grantId,
        },
        tx,
      );
    });

    await this.checkInMethodGrants.consumeOnSuccessfulCheckIn(jobId, employeeId, grantId);

    if (nfcTag) {
      await this.prisma.serviceUserNfcTag.update({
        where: { id: nfcTag.id },
        data: { lastScannedAt: now },
      });
      await this.prisma.serviceUserNfcTagScan.create({
        data: {
          tagId: nfcTag.id,
          scheduledJobId: jobId,
          visitServiceUserId: ctx.job.serviceUserId,
          employeeId,
          result: 'ACCEPTED',
          source: 'CHECK_IN',
          scannedAt: now,
        },
      });
    }

    await this.ecmEvaluation.evaluateJobSafe(jobId);

    const occurredAt = checkInAt;
    const timelineItem = await this.visitTimeline.upsertEvent({
      scheduledJobId: jobId,
      scheduledVisitId: visit.id,
      eventType: 'clock_in',
      sourceType: 'check_in',
      sourceId: `check_in:${employeeId}`,
      title: 'Clocked in',
      // U1: one trust summary (method, office authorisation, mock location, visit area).
      detail: checkInLogDetail({
        method: checkInMethod,
        isMockLocation: checkInPayload.isMockLocation,
        outsideGeofence: checkInPayload.outsideGeofence,
        distanceMeters: geofence.distanceMeters,
        nfcTagLabel: nfcTag?.label ?? null,
        manualReasonLabel: checkInPayload.manualOverrideReasonLabel,
        authorisedByName: checkInPayload.authorisedByName,
        officeAuthorised: Boolean(checkInPayload.checkInMethodGrantId),
        manualNotes: checkInPayload.manualOverrideNotes,
        outsideGeofenceReason: checkInPayload.outsideGeofenceReason,
      }),
      tone: 'primary',
      occurredAt,
      createdByEmployeeId: employeeId,
      writeIdempotencyKey: idempotencyKey,
    });

    await this.logArrivalAndLocation(jobId, visit.id, employeeId, occurredAt, {
      welfareOutcomeId: checkInPayload.welfareOutcomeId,
      personSeen: checkInPayload.personSeen,
      accessViaKeySafe: checkInPayload.accessViaKeySafe,
      requiresManagerReview: checkInPayload.requiresManagerReview,
      isMockLocation: checkInPayload.isMockLocation,
      outsideArea: checkInPayload.outsideGeofence && checkInMethod === 'GPS',
      distanceMeters: checkInPayload.distanceMeters,
      outsideAreaReason: checkInPayload.outsideGeofenceReason,
    });

    const refreshed = await this.loadJobForEmployee(employeeId, jobId);
    const progress = await this.resolveProgress(refreshed);

    const geofenceSettings = await this.loadGeofenceSettings();
    return {
      data: {
        message: 'Checked in to visit',
        jobId,
        visitId: visit.id,
        isCheckedIn: true,
        checkedInAt: checkInAt.toISOString(),
        checkedInLabel: formatHmInTimeZone(checkInAt, ctx.timeZone),
        method: dto.method ?? 'GPS',
        withinArea: geofence.withinArea,
        distanceMeters: geofence.distanceMeters,
        serverReceivedAt: now.toISOString(),
        shell: await this.buildShell(refreshed, progress, undefined, employeeId, geofenceSettings),
        ...(timelineItem ? { timelineItem } : {}),
      },
    };
  }

  async getTasks(employeeId: string, jobId: string) {
    const ctx = await this.loadJobForEmployee(employeeId, jobId);
    // Heal eMAR-linked tasks if the MAR round is already complete (Home reads completions).
    // Whoever opens Tasks first, the lead gave the doses — credit the lead.
    await this.syncEmarLinkedTasksIfRoundComplete({
      employeeId,
      completedById:
        resolveLeadEmployeeId(ctx.job.requiredCarers, ctx.job.allocations) ?? employeeId,
      jobId,
      serviceUserId: ctx.job.serviceUserId,
      visitId: ctx.primaryVisit.id,
      visitStart: ctx.primaryVisit.scheduledStartDateTime,
      visitEnd:
        ctx.primaryVisit.scheduledEndDateTime ?? ctx.job.scheduledEndDateTime ?? null,
      timeZone: ctx.timeZone,
      medicationRoundCode: ctx.medicationRoundCode,
    });

    const since =
      ctx.primaryVisit.actualStartDateTime ?? ctx.primaryVisit.scheduledStartDateTime;
    const [raw, medProgress, obsCount, progress] = await Promise.all([
      this.housekeeping.getVisitJobTasks('', jobId),
      this.resolveMedicationProgress(ctx),
      this.countVisitObservations(
        ctx.job.serviceUserId,
        since,
        jobId,
        ctx.primaryVisit.actualEndDateTime,
      ),
      this.resolveProgress(ctx),
    ]);

    // X22: the organisation's (or client's) Medication prompt task setting.
    const medicationPromptMode = await this.medicationPromptTask(ctx.job.serviceUserId);
    const tasks = (raw.data.tasks as Array<Record<string, unknown>>).map((task) => {
      const name = String(task.name ?? '');
      const groupCode = String(task.groupCode ?? '');
      const obsLink = resolveTaskObsLink({
        name,
        groupCode,
        flagsJson: task.flagsJson,
      });
      const emarLink = resolveTaskModuleLink(
        name,
        groupCode,
        ctx.primaryVisit.medicationRequired,
      );
      // Obs badge only when a concrete observation type is resolved (never catalog-only).
      const moduleLink =
        emarLink?.id === 'emar'
          ? emarLink
          : obsLink
            ? { id: 'obs' as const, label: 'Obs', tone: 'success' as Tone }
            : null;
      const priority = String(task.priority ?? 'routine');
      // COMPLETED / PARTIAL / DECLINED all count as addressed for progress.
      const isCompleted = isVisitTaskAddressed({
        outcome: typeof task.outcome === 'string' ? task.outcome : null,
        isCompleted: Boolean(task.isCompleted),
        recordedValue: task.recordedValue != null ? String(task.recordedValue) : null,
        notes: task.notes != null ? String(task.notes) : null,
      });
      const outcome = inferVisitTaskOutcome({
        outcome: typeof task.outcome === 'string' ? task.outcome : null,
        isCompleted: Boolean(task.isCompleted),
        recordedValue: task.recordedValue != null ? String(task.recordedValue) : null,
        notes: task.notes != null ? String(task.notes) : null,
      });
      const completedAt = task.completedAt ? String(task.completedAt) : null;
      const twoPersonFlags = mapTwoPersonTaskFlags(Boolean(task.requiresMultipleCarers));

      let subtext: string | null = null;
      if (moduleLink?.id === 'emar') {
        subtext = `${medProgress.givenCount} of ${medProgress.dueCount} medicines given`;
      } else if (task.recordedValue) {
        subtext = String(task.recordedValue);
      } else if (task.notes) {
        subtext = String(task.notes);
      }

      return {
        id: String(task.assignmentId ?? task.taskCatalogueTaskId ?? ''),
        assignmentId: task.assignmentId,
        taskCatalogueTaskId: task.taskCatalogueTaskId,
        title: name,
        name,
        subtitle: subtext,
        subtext,
        category: task.categoryName != null ? String(task.categoryName) : null,
        categoryName: task.categoryName,
        groupCode: task.groupCode,
        priority,
        isExtra: Boolean(task.isExtra),
        done: isCompleted,
        isCompleted,
        outcome,
        // TK7: the office's reason (code + its name) for a partial or declined task.
        outcomeReasonCode: task.outcomeReasonCode ?? null,
        outcomeReasonLabel: task.outcomeReasonLabel ?? null,
        // TK8: the task is consent-flagged in the library; consent is the answer kept on it.
        consentRequired: Boolean(task.consentRequired),
        consent: task.consent ?? null,
        completedAt,
        completedLabel: completedAt
          ? `Completed · ${formatHmInTimeZone(new Date(completedAt), ctx.timeZone)}`
          : null,
        recordedValue: task.recordedValue ?? null,
        notes: stripVisitTaskOutcomeNotes(
          task.notes != null ? String(task.notes) : null,
        ),
        completionInput: task.completionInput,
        instruction:
          task.carerInstructions != null ? String(task.carerInstructions) : null,
        carerInstructions: task.carerInstructions ?? null,
        bodyMapRequired: Boolean(task.bodyMapRequired),
        iconType: iconForTaskGroup(groupCode),
        badge: moduleLink?.label ?? null,
        badgeTone: moduleLink?.tone ?? null,
        linkTab:
          moduleLink?.id === 'emar' ? 'mar' : moduleLink?.id === 'obs' ? 'obs' : null,
        linkedTypeCode: obsLink?.linkedTypeCode ?? null,
        observationTypeCode: obsLink?.observationTypeCode ?? null,
        moduleLink,
        /** X22: this MAR-linked task completes itself once every dose due on the visit is recorded. */
        autoCompletesFromMar: moduleLink?.id === 'emar' && medicationPromptMode === 'AUTO_FROM_MAR',
        /** X22: it was completed from the MAR (not saved by a carer). */
        completedFromMar: isMarAutoCompletion(typeof task.notes === 'string' ? task.notes : null),
        /** Canonical dual-carer flag (from TaskCatalogueTask.requiresMultipleCarers). */
        twoPerson: twoPersonFlags.twoPerson,
        /** Alias for mobile copy (“Your presence needed”); same as twoPerson. */
        requiresSupport: twoPersonFlags.requiresSupport,
        requiredForRoles: twoPersonFlags.requiredForRoles,
        /** HH:mm the task is due (planner time). */
        dueTime: task.dueTime != null ? String(task.dueTime) : null,
        /** No visit covers the due time, so the task was moved to this nearest visit. */
        placedAtNearestVisit: Boolean(task.placedAtNearestVisit),
        /** Visit cancelled / called off — task stays here as not done. */
        visitCancelled: Boolean(task.visitCancelled),
      };
    });

    // One-way heal only: completed Obs-linked tasks mirror into observations.
    // Never re-complete a task from Obs on GET (that fought Home after reopen).
    // Lead only on a shared visit: the lead recorded the task, so a support carer
    // opening Tasks must not create a second copy of the reading in their name.
    const mayHealObservations = isLeadCarerOnVisit(
      employeeId,
      ctx.job.requiredCarers,
      ctx.job.allocations,
    );
    for (const task of mayHealObservations ? tasks : []) {
      if (!task.isCompleted || !task.observationTypeCode) continue;
      if (!task.recordedValue && !task.notes) continue;
      await this.syncObservationFromCompletedTask({
        employeeId,
        jobId,
        serviceUserId: ctx.job.serviceUserId,
        visitId: ctx.primaryVisit.id,
        taskName: String(task.name ?? ''),
        groupCode: task.groupCode != null ? String(task.groupCode) : null,
        recordedValue: task.recordedValue != null ? String(task.recordedValue) : null,
        notes: task.notes != null ? String(task.notes) : null,
      });
    }

    // 24 Aug 2026: every visit task must be addressed — no required/optional split.
    const builtProgress = this.buildProgress(
      { tasksDone: progress.tasksDone, tasksTotal: progress.tasksTotal, obsCount },
      medProgress,
    );

    return {
      data: {
        progress: builtProgress,
        medicationRoundCode: raw.data.medicationRoundCode,
        roundLabel: raw.data.roundLabel,
        windowStart: raw.data.windowStart,
        windowEnd: raw.data.windowEnd,
        /** TK7 / TK8: reason list, what partial / declined needs, and the consent mode. */
        taskOutcomeSettings: raw.data.taskOutcomeSettings,
        /** X22: AUTO_FROM_MAR (the Medication prompt task completes from the MAR) or SEPARATE_SIGN_OFF. */
        medicationPromptTask: medicationPromptMode,
        requiredTasks: tasks,
        optionalTasks: [],
        tasks,
      },
    };
  }

  async saveTasks(employeeId: string, jobId: string, dto: SaveVisitJobTasksDto) {
    await this.assertOperationsUnlocked(employeeId, jobId);
    this.assertLeadMayWriteCareRecord(employeeId, await this.loadJobForEmployee(employeeId, jobId));
    // Which tasks were already done before this save (e.g. marked by the office).
    const doneBefore = await this.prisma.scheduledVisitTaskCompletion.findMany({
      where: { supersededByResetId: null, scheduledJobId: jobId, isCompleted: true },
      select: { assignmentId: true, taskCatalogueTaskId: true },
    });
    const result = await this.housekeeping.saveVisitJobTasks('', jobId, dto);

    // The carer is recorded only on the tasks THIS save completed.
    const alreadyDone = (t: { assignmentId?: string | null; taskCatalogueTaskId?: string | null }) =>
      doneBefore.some((d) =>
        t.assignmentId
          ? d.assignmentId === t.assignmentId
          : d.assignmentId === null && d.taskCatalogueTaskId === t.taskCatalogueTaskId,
      );
    await this.stampTaskCompleter(
      jobId,
      employeeId,
      (dto.tasks ?? []).filter((t) => t.isCompleted && !alreadyDone(t)),
    );
    await this.logBulkTaskOutcomes(jobId, employeeId, dto, alreadyDone);

    return this.getTasks(employeeId, jobId);
  }

  /**
   * RC12 (X20): the bulk task save wrote no visit-log entry. Each task this save completed, or gave a
   * Partial / Declined outcome, gets the same entry as a single task save (keyed per task, so saving
   * again updates it rather than adding another).
   */
  private async logBulkTaskOutcomes(
    jobId: string,
    employeeId: string,
    dto: SaveVisitJobTasksDto,
    alreadyDone: (t: { assignmentId?: string | null; taskCatalogueTaskId?: string | null }) => boolean,
  ) {
    const changed = (dto.tasks ?? [])
      .map((t) => ({
        task: t,
        outcome: t.outcome?.trim() || (t.isCompleted && !alreadyDone(t) ? 'COMPLETED' : null),
      }))
      .filter((c): c is { task: (typeof dto.tasks)[number]; outcome: string } => Boolean(c.outcome));
    if (!changed.length) return;
    const raw = await this.housekeeping.getVisitJobTasks('', jobId);
    const names = new Map<string, string>();
    for (const t of (raw.data.tasks as Array<Record<string, unknown>>) ?? []) {
      const id = t.assignmentId ?? t.taskCatalogueTaskId;
      const key = typeof id === 'string' ? id : '';
      const name = typeof t.name === 'string' && t.name.trim() ? t.name.trim() : 'Task';
      if (key) names.set(key, name);
    }
    const at = new Date();
    for (const { task, outcome } of changed) {
      const sourceId = task.assignmentId ?? task.taskCatalogueTaskId;
      if (!sourceId) continue;
      await this.visitTimeline.upsertEvent({
        scheduledJobId: jobId,
        eventType: 'task',
        sourceType: 'task',
        sourceId,
        title: names.get(sourceId) ?? 'Task',
        detail: taskOutcomeTimelineDetail(outcome),
        tone: taskOutcomeTimelineTone(outcome),
        occurredAt: at,
        createdByEmployeeId: employeeId,
      });
    }
  }

  async getMedication(employeeId: string, jobId: string) {
    const ctx = await this.loadJobForEmployee(employeeId, jobId);
    const [allergies, medicationPayload, progress, medProgress] = await Promise.all([
      this.loadAllergies(ctx.job.serviceUserId),
      this.loadVisitMedicationSections(ctx),
      this.resolveProgress(ctx),
      this.resolveMedicationProgress(ctx),
    ]);

    return {
      data: {
        progress: this.buildProgress(progress, medProgress),
        banner: {
          tone: 'primary' as Tone,
          message: 'Electronic MAR — record every scheduled medicine before clock-out.',
        },
        allergies: {
          tone: 'danger' as Tone,
          label: 'ALLERGIES',
          items: allergies,
        },
        sections: medicationPayload.sections,
        blisterPacks: medicationPayload.blisterPacks,
        // Controlled drug witness: carers who can be picked, and reasons for "no witness".
        witnessOptions: {
          coCarers: this.coCarerWitnessOptions(employeeId, ctx),
          absentReasons: MEDICATION_WITNESS_ABSENT_REASONS.map((code) => ({
            code,
            label: MEDICATION_WITNESS_ABSENT_REASON_LABELS[code],
          })),
        },
        /** MD4 / JRY-79: which dose times are accepted and the dose window, so the app can ask first. */
        medicineSettings: await this.medicineSettingsForApp(ctx.job.serviceUserId),
      },
    };
  }

  /** Other carers allocated to this visit — the only people a "Co-carer" witness can be. */
  private coCarerWitnessOptions(
    employeeId: string,
    ctx: { job: { allocations: VisitJobRow['allocations'] } },
  ): MedicationWitnessCoCarer[] {
    return ctx.job.allocations
      .filter((a) => a.employeeId !== employeeId && ACTIVE_ALLOCATION.includes(a.status))
      .map((a) => ({
        employeeId: a.employeeId,
        name:
          [a.employee?.personalDetail?.firstName, a.employee?.personalDetail?.lastName]
            .filter(Boolean)
            .join(' ')
            .trim() || 'Carer',
      }));
  }

  async getObservations(employeeId: string, jobId: string) {
    const ctx = await this.loadJobForEmployee(employeeId, jobId);
    const since = ctx.primaryVisit.actualStartDateTime ?? ctx.primaryVisit.scheduledStartDateTime;
    const [progress, medProgress, payload] = await Promise.all([
      this.resolveProgress(ctx),
      this.resolveMedicationProgress(ctx),
      this.visitObservationsCatalog.buildVisitObservationsPayload({
        serviceUserId: ctx.job.serviceUserId,
        since,
        scheduledJobId: jobId,
        until: ctx.primaryVisit.actualEndDateTime,
      }),
    ]);

    // Shared visit: label each reading with its recorder's role (lead / support).
    const allocatedIds = new Set(activeAllocations(ctx.job.allocations).map((a) => a.employeeId));
    const recordedThisVisit = payload.recordedThisVisit.map((row) => ({
      ...row,
      recordedByRole:
        row.recordedByEmployeeId && allocatedIds.has(row.recordedByEmployeeId)
          ? resolveCarerRole(row.recordedByEmployeeId, ctx.job.requiredCarers, ctx.job.allocations)
          : null,
    }));

    return {
      data: {
        progress: this.buildProgress(progress, medProgress),
        ...payload,
        recordedThisVisit,
        /** TK3: per-entry maximums; above one, ask "are you sure?" and send confirmedOutOfRange. */
        entryMaxSettings: await this.entryMaxSettingsForApp(ctx.job.serviceUserId),
        /** OB-C1: whether changing a saved reading needs a reason, and how long. */
        correctionReasonSettings: {
          required: await this.observationCorrectionReasonRequired(),
          minLength: OBS_CORRECTION_REASON_MIN_LENGTH,
        },
      },
    };
  }

  private async observationCorrectionReasonRequired(): Promise<boolean> {
    if (!this.carePolicies) return true;
    return (await this.carePolicies.value<string>(OBS_CORRECTION_REASON_KEY)) !== 'OPTIONAL';
  }

  private async entryMaxSettingsForApp(serviceUserId: string) {
    const policy = await this.observationEntryMaxPolicyFor(serviceUserId);
    return {
      unconfirmed: policy.unconfirmed,
      fields: OBS_ENTRY_MAX_FIELDS.map((f) => ({
        observationTypeCode: f.observationTypeCode,
        definitionId: mobileTypeCode(f.observationTypeCode),
        payloadPath: f.payloadPath,
        label: f.label,
        unit: f.unit,
        max: policy.limits[f.ruleKey] ?? null,
      })).filter((f) => f.max != null),
    };
  }

  /**
   * @deprecated Catalog is built by VisitObservationsCatalogService — kept as thin wrapper.
   */
  private async buildObservationsCatalogPayload(serviceUserId: string) {
    return this.visitObservationsCatalog.buildCatalogPayload(serviceUserId);
  }

  private async loadVisitObservations(serviceUserId: string, since: Date) {
    return this.visitObservationsCatalog.loadVisitObservations(serviceUserId, since);
  }

  private async persistWellbeingScores(
    observationId: string,
    scores: Array<{ dimensionCode: string; level: number }>,
  ) {
    if (!scores.length) return;
    const codes = [...new Set(scores.map((s) => s.dimensionCode.toUpperCase()))];
    const dimensions = await this.prisma.wellbeingDimension.findMany({
      where: { code: { in: codes }, isActive: true },
    });
    if (dimensions.length !== codes.length) {
      throw new BadRequestException('One or more wellbeing dimensions are invalid');
    }
    const byCode = new Map(dimensions.map((d) => [d.code, d]));
    await this.prisma.wellbeingObservationScore.deleteMany({ where: { observationId } });
    await this.prisma.wellbeingObservationScore.createMany({
      data: scores.map((s) => ({
        observationId,
        dimensionId: byCode.get(s.dimensionCode.toUpperCase())!.id,
        level: s.level,
      })),
    });
  }

  async createObservation(
    employeeId: string,
    jobId: string,
    dto: CreateServiceUserObservationDto,
  ) {
    await this.assertOperationsUnlocked(employeeId, jobId);
    const ctx = await this.loadJobForEmployee(employeeId, jobId);
    this.assertLeadMayWriteCareRecord(employeeId, ctx);
    const type = await this.prisma.observationType.findFirst({
      where: {
        code: resolveObservationTypeCode(dto.observationTypeCode),
        isActive: true,
      },
    });
    if (!type) throw new BadRequestException('Invalid observation type');
    validateObservationCreate(type.code, type.valueKind, dto);
    let legacyPayload: Record<string, unknown> =
      dto.payload && typeof dto.payload === 'object' && !Array.isArray(dto.payload)
        ? dto.payload
        : {};
    let legacyNumeric = dto.numericValue ?? null;
    if (isFluidType(type.code)) {
      // FL1: one fluid contract whatever shape the caller sent.
      ({ payload: legacyPayload, numericValue: legacyNumeric } = normaliseFluidRecord(
        legacyPayload,
        legacyNumeric,
      ));
    }
    const legacyEntryMark = await this.checkObservationEntryMax({
      serviceUserId: ctx.job.serviceUserId,
      observationTypeCode: type.code,
      payload: legacyPayload,
      numericValue: legacyNumeric,
      confirmed: legacyPayload.confirmedOutOfRange === true,
    });
    const wellbeingScores =
      dto.wellbeingScores?.map((s) => ({
        dimensionCode: s.dimensionCode,
        level: s.level,
      })) ?? extractWellbeingScoresFromPayload(dto.payload);

    const recordedAt = new Date(dto.recordedAt);
    if (Number.isNaN(recordedAt.getTime())) {
      throw new BadRequestException('recordedAt must be a valid ISO date-time');
    }

    const shareCodes = (dto.shareTargetCodes ?? []).map((c) => c.toUpperCase());
    const shareTargets =
      shareCodes.length > 0
        ? await this.prisma.observationShareTarget.findMany({
            where: { code: { in: shareCodes }, isActive: true },
          })
        : [];
    if (shareCodes.length > 0 && shareTargets.length !== shareCodes.length) {
      throw new BadRequestException('One or more share targets are invalid');
    }
    // OB-V1: a reading that isn't possible is refused, not stored.
    if (legacyPayload.outcome !== 'unable') {
      await this.obsEscalation.assertReadingPossible({
        observationTypeId: type.id,
        typeCode: type.code,
        serviceUserId: ctx.job.serviceUserId,
        unit: dto.unit ?? type.unitLabel,
        numericValue: legacyNumeric,
        payload: legacyPayload,
      });
    }

    const row = await this.prisma.serviceUserObservation.create({
      data: {
        serviceUserId: ctx.job.serviceUserId,
        observationTypeId: type.id,
        recordedAt,
        notes: dto.notes?.trim() ?? null,
        numericValue: legacyNumeric,
        unit: dto.unit?.trim() ?? type.unitLabel ?? null,
        payload: {
          ...legacyPayload,
          ...(legacyEntryMark ?? {}),
          scheduledJobId: jobId,
          scheduledVisitId: ctx.primaryVisit.id,
        } as Prisma.InputJsonValue,
        recordedByEmployeeId: employeeId,
        shares:
          shareTargets.length > 0
            ? { create: shareTargets.map((t) => ({ shareTargetId: t.id })) }
            : undefined,
      },
      include: {
        observationType: true,
      },
    });
    await this.persistWellbeingScores(row.id, wellbeingScores);

    const escalation = await this.obsEscalation.gradeAndEscalate({
      observationId: row.id,
      observationTypeId: type.id,
      typeCode: type.code,
      typeName: type.name,
      serviceUserId: ctx.job.serviceUserId,
      numericValue: legacyNumeric,
      unit: row.unit,
      payload: legacyPayload,
      recorded: true,
      scheduledJobId: jobId,
      employeeId,
    });

    return {
      data: {
        id: row.id,
        severity: escalation.severity,
        escalation,
        observationTypeCode: row.observationType.code,
        observationTypeName: row.observationType.name,
        recordedAt: row.recordedAt.toISOString(),
        valueLabel: formatVisitObservationValue(row),
        statusLabel: inferVisitObservationStatus(row.observationType.code, row.numericValue, row.payload),
        tone: (escalation.severity === 'CRITICAL'
          ? 'danger'
          : escalation.severity === 'WARNING'
            ? 'warning'
            : 'success') as Tone,
      },
    };
  }

  async getLog(employeeId: string, jobId: string) {
    const ctx = await this.loadJobForEmployee(employeeId, jobId);
    const [progress, medProgress, timeline, handoverNote] = await Promise.all([
      this.resolveProgress(ctx),
      this.resolveMedicationProgress(ctx),
      this.visitTimeline.listForJob(jobId),
      this.resolveHandoverNote(ctx),
    ]);

    const meta = this.parseMetadata(ctx.job.metadata);
    const employeeApp =
      typeof meta.employeeApp === 'object' && meta.employeeApp
        ? (meta.employeeApp as Record<string, unknown>)
        : {};
    const storedIncidents = Array.isArray(employeeApp.incidents)
      ? (employeeApp.incidents as Array<Record<string, unknown>>)
      : [];

    return {
      data: {
        progress: this.buildProgress(progress, medProgress),
        timeline,
        incidents: {
          title: 'INCIDENTS',
          reportLabel: 'Report an incident',
          description: 'Falls, medication errors, safeguarding concerns.',
          // IN1: a new report can still be linked here (open, or finished within the window).
          canReport: this.incidentLinkAllowed(ctx, await this.incidentLookbackPolicy()),
          items: storedIncidents.map((inc) => {
            const bodyMapRaw =
              inc.bodyMap && typeof inc.bodyMap === 'object' && !Array.isArray(inc.bodyMap)
                ? (inc.bodyMap as Record<string, unknown>)
                : null;
            const regions = Array.isArray(bodyMapRaw?.regions)
              ? bodyMapRaw!.regions.map((r) => String(r))
              : [];
            const marks = Array.isArray(bodyMapRaw?.marks)
              ? bodyMapRaw!.marks
                  .filter((m) => m && typeof m === 'object' && !Array.isArray(m))
                  .map((m) => {
                    const mark = m as Record<string, unknown>;
                    return {
                      view: String(mark.view ?? ''),
                      x: Number(mark.x),
                      y: Number(mark.y),
                      part: String(mark.part ?? ''),
                      ...(mark.canvasView != null ? { canvasView: String(mark.canvasView) } : {}),
                      ...(mark.recordView != null ? { recordView: String(mark.recordView) } : {}),
                    };
                  })
                  .filter((m) => m.view && m.part && !Number.isNaN(m.x) && !Number.isNaN(m.y))
              : [];
            return {
              id: String(inc.id ?? ''),
              incidentType: String(inc.incidentType ?? ''),
              body: String(inc.body ?? ''),
              severity: inc.severity != null ? String(inc.severity) : null,
              isDraft: Boolean(inc.isDraft),
              recordedAt: inc.recordedAt != null ? String(inc.recordedAt) : null,
              ...(bodyMapRaw
                ? {
                    bodyMap: {
                      regions,
                      ...(marks.length > 0 ? { marks } : {}),
                      ...(bodyMapRaw.notes != null ? { notes: String(bodyMapRaw.notes) } : {}),
                    },
                  }
                : {}),
            };
          }),
        },
        handoverNote,
      },
    };
  }

  /**
   * Every carer voice note on the visit, grouped by the record it belongs to (log entry,
   * handover, incident, task …), so any carer on the visit — e.g. support on a double-up —
   * can play what another carer recorded. `timelineEventId` matches the log timeline row.
   */
  async getVoiceNotes(employeeId: string, jobId: string) {
    await this.loadJobForEmployee(employeeId, jobId);
    return {
      data: { jobId, groups: await this.housekeeping.listVoiceNoteGroupsForCarerApp(jobId) },
    };
  }

  /** Voice note file for playback — only for carers allocated to the visit. */
  async getVoiceNoteFile(employeeId: string, jobId: string, voiceNoteId: string) {
    await this.loadJobForEmployee(employeeId, jobId);
    return this.housekeeping.voiceNoteFileForJob(jobId, voiceNoteId);
  }

  async getBodyMap(employeeId: string, jobId: string) {
    const ctx = await this.loadJobForEmployee(employeeId, jobId);
    const serviceUserId = ctx.job.serviceUserId;
    const visit = ctx.primaryVisit;
    const [handover, progress, medProgress, lookups, bodyMapList, observations] = await Promise.all([
      this.bodyMap.handoverPreview(serviceUserId),
      this.resolveProgress(ctx),
      this.resolveMedicationProgress(ctx),
      this.bodyMap.lookups(),
      this.bodyMap.listForServiceUser(serviceUserId, false),
      this.getObservations(employeeId, jobId),
    ]);

    const updateRule = await this.carerBodyMapUpdateRule(serviceUserId);
    const enrichedRecords = bodyMapList.records.map((r) => ({
      ...enrichBodyMapRecordForMobile(r),
      /** BM-R1: the carer can add a better / same / worse update (setting BODY_MAP_CARER_UPDATES). */
      carerCanUpdate: r.status !== 'CLOSED' && carerMayUpdateBodyMapRecord(r.recordType, updateRule),
    }));
    const recordsThisVisit = enrichedRecords.filter((r) => r.scheduledJobId === jobId);
    const chartMaxNumber = enrichedRecords.reduce(
      (max, r) => Math.max(max, r.canvasDisplayNumber ?? 0),
      0,
    );
    const observationPins = flattenObservationBodyMapPins(
      observations.data?.recordedThisVisit ?? [],
      chartMaxNumber,
    );

    return {
      data: {
        serviceUserId,
        scheduledJobId: jobId,
        scheduledVisitId: visit.id,
        progress: this.buildProgress(progress, medProgress),
        handover,
        lookups,
        /** All active chart markers for this client (handover context). */
        records: enrichedRecords,
        /** Chart records linked to this visit — includes admin + mobile saves. */
        recordsThisVisit,
        /** Observation payload pins (API-13) on this visit — blue overlay on admin; render on mobile too. */
        observationPins,
        diagram: bodyMapDiagramCatalogForMobile(),
        canRecord: this.isEmployeeCheckedInForVisit(employeeId, ctx),
      },
    };
  }

  async getBodyMapWizard(employeeId: string, jobId: string) {
    const base = await this.getBodyMap(employeeId, jobId);
    const ctx = await this.loadJobForEmployee(employeeId, jobId);
    const eligibleMedications = await this.listBodyMapEligibleMedications(ctx.job.serviceUserId);
    const photoConsentRow = await this.prisma.serviceUserConsentChange.findFirst({
      where: { serviceUserId: ctx.job.serviceUserId, topic: 'PHOTOGRAPHY' },
      select: { answer: true, details: true, decidedOn: true },
      orderBy: [{ decidedOn: 'desc' }, { createdAt: 'desc' }],
    });
    return {
      data: {
        ...base.data,
        /** Standing consent to photographs (Profile → Privacy). Show before the photo step; still ask each time. */
        photoConsent: carerPhotoConsent(photoConsentRow),
        wizard: {
          ...employeeAppBodyMapWizardCatalog(),
          eligibleMedications,
          /** BM-R2: open concerns to choose from for "Review existing concern" (send existingRecordId). */
          existingConcerns: base.data.records
            .filter((r) => r.carerCanUpdate)
            .map((r) => ({
              recordId: r.id,
              recordType: r.recordType,
              subType: r.subType ?? null,
              label: r.title ?? r.recordType,
              firstNoticedAt: r.firstNoticedAt ?? null,
              recordedByName: r.recordedByName ?? r.createdByName ?? null,
              lastUpdatedAt: r.reviews?.[0]?.reviewedAt ?? null,
            })),
        },
      },
    };
  }

  async submitBodyMapWizardRecord(
    employeeId: string,
    jobId: string,
    dto: EmployeeAppBodyMapWizardSubmitDto,
  ) {
    await this.assertOperationsUnlocked(employeeId, jobId);
    const ctx = await this.loadJobForEmployee(employeeId, jobId);
    this.assertLeadMayWriteCareRecord(employeeId, ctx);
    const replay = await this.findIdempotentReplay(jobId, dto.idempotencyKey);
    if (replay) return { data: replay };

    if (!this.isEmployeeCheckedInForVisit(employeeId, ctx)) {
      contractError('NOT_CHECKED_IN', 'Clock in before recording a body map observation');
    }

    const visitClosed =
      ctx.primaryVisit.status === ScheduledVisitStatus.COMPLETED ||
      ctx.primaryVisit.status === ScheduledVisitStatus.NOT_DELIVERED ||
      ctx.primaryVisit.status === ScheduledVisitStatus.PARTIALLY_COMPLETED ||
      ctx.primaryVisit.status === ScheduledVisitStatus.CANCELLED ||
      ctx.primaryVisit.status === ScheduledVisitStatus.CALLED_OFF ||
      ctx.primaryVisit.status === ScheduledVisitStatus.MISSED;
    if (visitClosed) {
      contractError('VISIT_COMPLETED', 'Visit is already closed');
    }

    // BM-R2: "Review existing concern" with a chosen record is an update on that record.
    if (dto.existingRecordId) {
      const { record: existing } = await this.assertBodyMapRecordOnVisit(
        employeeId,
        jobId,
        dto.existingRecordId,
      );
      await this.assertCarerMayUpdateBodyMap(existing, ctx.job.serviceUserId);
      const reviewed = await this.bodyMap.addReview(
        await this.carerUserId(employeeId),
        existing.id,
        {
          conditionStatus: dto.existingConditionStatus ?? 'UNCHANGED',
          reviewNote: dto.observation?.description?.trim(),
          actionTaken: dto.action?.actionSummary?.trim(),
          nextReviewAt: dto.action?.nextReviewAt,
        },
        employeeId,
      );
      return this.finalizeBodyMapRecordWrite({
        employeeId,
        jobId,
        visitId: ctx.primaryVisit.id,
        idempotencyKey: dto.idempotencyKey,
        deviceRecordedAt: dto.deviceRecordedAt,
        record: reviewed,
      });
    }

    const createDto = mapWizardSubmitToCreateDto(
      jobId,
      ctx.primaryVisit.id,
      ctx.job.serviceUserId,
      employeeId,
      dto,
    );
    // BM-R2: an older app's "Review existing concern" can't say which; keep it new but name the
    // likely matches so the office can link them, instead of silently adding a duplicate.
    if (/review existing/i.test(dto.type?.purpose ?? '')) {
      const matches = await this.bodyMap.likelySameConcern(ctx.job.serviceUserId, createDto);
      createDto.observationDetails = {
        ...(createDto.observationDetails ?? {}),
        reviewOfExistingConcern: { linked: false, possibleSameAs: matches },
      };
    }

    let record;
    try {
      record = await this.bodyMap.createRecord(await this.carerUserId(employeeId), createDto, {
        actorEmployeeId: employeeId,
      });
    } catch (e) {
      if (e instanceof BadRequestException) {
        const msg =
          typeof e.getResponse() === 'string'
            ? e.getResponse()
            : (e.getResponse() as { message?: string | string[] })?.message;
        validationError(Array.isArray(msg) ? msg.join('; ') : String(msg ?? e.message));
      }
      throw e;
    }

    return this.finalizeBodyMapRecordWrite({
      employeeId,
      jobId,
      visitId: ctx.primaryVisit.id,
      idempotencyKey: dto.idempotencyKey,
      deviceRecordedAt: dto.deviceRecordedAt,
      record,
    });
  }

  private async listBodyMapEligibleMedications(serviceUserId: string) {
    const rows = await this.prisma.serviceUserMedication.findMany({
      where: { serviceUserId, deletedAt: null, status: 'ACTIVE' },
      include: {
        medicationType: { select: { code: true, name: true, requiresBodyMapSite: true } },
        route: { select: { code: true, name: true, requiresBodyMapSite: true } },
        frequency: { select: { name: true } },
      },
      orderBy: { medicationName: 'asc' },
    });
    return rows
      .filter((m) => medicationRequiresBodyMapSiteFromMed(m))
      .map((m) => ({
        id: m.id,
        medicationName: m.medicationName,
        strength: m.strength,
        frequencyText: m.frequencyText ?? m.frequency?.name ?? null,
        medicationTypeCode: m.medicationType?.code ?? null,
        routeCode: m.route?.code ?? null,
      }));
  }

  private async finalizeBodyMapRecordWrite(input: {
    employeeId: string;
    jobId: string;
    visitId: string;
    idempotencyKey: string;
    deviceRecordedAt: string;
    record:
      | Awaited<ReturnType<BodyMapService['createRecord']>>
      | Awaited<ReturnType<BodyMapService['addReview']>>;
  }) {
    const { employeeId, jobId, visitId, idempotencyKey, deviceRecordedAt, record } = input;
    const now = new Date().toISOString();
    const auditRecordId = newAuditRecordId();
    const response = {
      recordId: record.id,
      entryType: 'body_map' as const,
      serverConfirmedAt: now,
      auditRecordId,
      record,
      // BM5: what the carer is asked next for a safeguarding entry (office setting).
      incidentPrompt: await this.bodyMapIncidentPrompt(record),
    };

    await this.mergeEmployeeAppMeta(jobId, (ea) => ({
      ...ea,
      idempotency: {
        ...((ea.idempotency as Record<string, unknown>) ?? {}),
        [idempotencyKey]: response,
      },
    }));

    const marker = record.markers?.[0];
    const title = record.title ?? record.recordType ?? 'Body map';
    const detailParts = [
      marker?.locationDisplay ?? marker?.bodyPart,
      record.riskLevel ? `Risk: ${record.riskLevel}` : null,
      record.description,
    ].filter(Boolean);
    await this.visitTimeline.upsertEvent({
      scheduledJobId: jobId,
      scheduledVisitId: visitId,
      eventType: 'body_map',
      sourceType: 'body_map',
      sourceId: record.id,
      title: String(title).slice(0, 120),
      detail: summarizeTimelineDetail(detailParts.join(' · ')),
      tone: record.safeguardingTriggered || record.managerReviewRequired ? 'danger' : 'warning',
      occurredAt: parseOccurredAt(deviceRecordedAt, new Date(now)),
      logEntryId: record.id,
      createdByEmployeeId: employeeId,
      writeIdempotencyKey: idempotencyKey,
    });

    return { data: response };
  }

/**
   * BM5: after a safeguarding body-map entry, offer (or require) an incident report, per
   * Care policies › "Incident report for a safeguarding body-map entry". Null when not asked.
   */
  private async bodyMapIncidentPrompt(record: {
    id: string;
    safeguardingTriggered: boolean;
    links?: Array<{ linkedModule: string }>;
  }): Promise<{ mode: 'OFFER' | 'REQUIRE_BEFORE_CLOCK_OUT'; bodyMapRecordId: string; message: string } | null> {
    if (!record.safeguardingTriggered) return null;
    if (record.links?.some((l) => l.linkedModule === 'INCIDENT')) return null;
    const mode = this.carePolicies ? await this.carePolicies.bodyMapSafeguardingIncident() : 'OFFER';
    if (mode !== 'OFFER' && mode !== 'REQUIRE_BEFORE_CLOCK_OUT') return null;
    return {
      mode,
      bodyMapRecordId: record.id,
      message:
        mode === 'OFFER'
          ? 'This may be a safeguarding concern. Do you want to report an incident now?'
          : 'This may be a safeguarding concern. Report an incident before you clock out.',
    };
  }

  /** BM5: link a carer-app incident to the body-map entry it was reported from. */
  private async linkBodyMapRecordToIncident(
    bodyMapRecordId: string | undefined,
    incidentId: string,
    serviceUserId: string,
  ): Promise<void> {
    if (!bodyMapRecordId) return;
    const record = await this.prisma.bodyMapRecord.findFirst({
      where: { id: bodyMapRecordId, serviceUserId },
      select: { id: true, links: { where: { linkedModule: 'INCIDENT', linkedRecordId: incidentId } } },
    });
    if (!record || record.links.length) return;
    await this.prisma.bodyMapLink.create({
      data: {
        bodyMapRecordId,
        linkedModule: 'INCIDENT',
        linkedRecordId: incidentId,
        label: 'Incident reported from the body map',
      },
    });
  }

  /**
   * BM5: under "Require an incident report before clock-out", a safeguarding body-map entry made
   * on this visit must have a linked incident before the visit can be closed.
   */
  private async assertBodyMapIncidentsReported(
    ctx: Awaited<ReturnType<typeof this.loadJobForEmployee>>,
    status: LocalVisitStatus,
  ): Promise<void> {
    if (!isClosedAfterAttendanceStatus(status) || !this.carePolicies) return;
    if ((await this.carePolicies.bodyMapSafeguardingIncident()) !== 'REQUIRE_BEFORE_CLOCK_OUT') return;
    const unreported = await this.prisma.bodyMapRecord.findMany({
      where: {
        scheduledJobId: ctx.job.id,
        safeguardingTriggered: true,
        links: { none: { linkedModule: 'INCIDENT' } },
      },
      select: { id: true, title: true, recordType: true, createdAt: true },
      orderBy: { createdAt: 'asc' },
    });
    if (unreported.length > 0) {
      // Which entries still need an incident, so the app can open the report from the right one.
      throw new BadRequestException({
        code: 'BODY_MAP_INCIDENT_REQUIRED',
        message:
          unreported.length === 1
            ? 'A body-map entry on this visit may be a safeguarding concern. Report an incident from it before you clock out.'
            : `${unreported.length} body-map entries on this visit may be safeguarding concerns. Report an incident from each before you clock out.`,
        bodyMapRecordId: unreported[0].id,
        bodyMapRecords: unreported.map((r) => ({
          id: r.id,
          title: r.title,
          recordType: r.recordType,
          createdAt: r.createdAt.toISOString(),
        })),
      });
    }
  }

  async createBodyMapRecord(
    employeeId: string,
    jobId: string,
    dto: EmployeeAppCreateBodyMapRecordDto,
  ) {
    await this.assertOperationsUnlocked(employeeId, jobId);
    const ctx = await this.loadJobForEmployee(employeeId, jobId);
    this.assertLeadMayWriteCareRecord(employeeId, ctx);
    const replay = await this.findIdempotentReplay(jobId, dto.idempotencyKey);
    if (replay) return { data: replay };

    if (!this.isEmployeeCheckedInForVisit(employeeId, ctx)) {
      contractError('NOT_CHECKED_IN', 'Clock in before recording a body map observation');
    }

    const visitClosed =
      ctx.primaryVisit.status === ScheduledVisitStatus.COMPLETED ||
      ctx.primaryVisit.status === ScheduledVisitStatus.NOT_DELIVERED ||
      ctx.primaryVisit.status === ScheduledVisitStatus.PARTIALLY_COMPLETED ||
      ctx.primaryVisit.status === ScheduledVisitStatus.CANCELLED ||
      ctx.primaryVisit.status === ScheduledVisitStatus.CALLED_OFF ||
      ctx.primaryVisit.status === ScheduledVisitStatus.MISSED;
    if (visitClosed) {
      contractError('VISIT_COMPLETED', 'Visit is already closed');
    }

    const {
      deviceRecordedAt,
      idempotencyKey,
      clientEntryId,
      ...recordFields
    } = dto;

    const observationDetails = {
      ...(recordFields.observationDetails ?? {}),
      recordedDuringVisit: true,
      scheduledJobId: jobId,
      scheduledVisitId: ctx.primaryVisit.id,
      recordedByEmployeeId: employeeId,
      channel: 'employee_app',
      ...(clientEntryId ? { clientEntryId } : {}),
    };

    const createDto: CreateBodyMapRecordDto = {
      ...(recordFields as Omit<CreateBodyMapRecordDto, 'serviceUserId' | 'observationDetails'>),
      serviceUserId: ctx.job.serviceUserId,
      observationDetails,
    };

    let record;
    try {
      record = await this.bodyMap.createRecord(await this.carerUserId(employeeId), createDto, {
        actorEmployeeId: employeeId,
      });
    } catch (e) {
      if (e instanceof BadRequestException) {
        const msg =
          typeof e.getResponse() === 'string'
            ? e.getResponse()
            : (e.getResponse() as { message?: string | string[] })?.message;
        validationError(Array.isArray(msg) ? msg.join('; ') : String(msg ?? e.message));
      }
      throw e;
    }

    return this.finalizeBodyMapRecordWrite({
      employeeId,
      jobId,
      visitId: ctx.primaryVisit.id,
      idempotencyKey,
      deviceRecordedAt,
      record,
    });
  }

  /** BM-R1: the office's BODY_MAP_CARER_UPDATES setting for this client. */
  private async carerBodyMapUpdateRule(serviceUserId: string): Promise<string> {
    return this.carePolicies
      ? this.carePolicies.value<string>('BODY_MAP_CARER_UPDATES', { serviceUserId })
      : 'ALL';
  }

  private async assertCarerMayUpdateBodyMap(
    record: { recordType: string; status: string },
    serviceUserId: string,
  ) {
    if (record.status === 'CLOSED') {
      contractError('BODY_MAP_RECORD_CLOSED', 'This record is closed. Add a new observation instead.');
    }
    if (!carerMayUpdateBodyMapRecord(record.recordType, await this.carerBodyMapUpdateRule(serviceUserId))) {
      contractError(
        'BODY_MAP_UPDATE_NOT_ALLOWED',
        'The office records updates for this kind of entry. Tell the office what you see.',
      );
    }
  }

  private async assertBodyMapRecordOnVisit(
    employeeId: string,
    jobId: string,
    recordId: string,
  ) {
    const ctx = await this.loadJobForEmployee(employeeId, jobId);
    const record = await this.bodyMap.getRecord(recordId);
    if (record.serviceUserId !== ctx.job.serviceUserId) {
      throw new ForbiddenException('Body map record is not on this visit');
    }
    return { ctx, record };
  }

  async addBodyMapReview(
    employeeId: string,
    jobId: string,
    recordId: string,
    dto: CreateBodyMapReviewDto,
  ) {
    const { ctx, record } = await this.assertBodyMapRecordOnVisit(employeeId, jobId, recordId);
    this.assertLeadMayWriteCareRecord(employeeId, ctx);
    if (!this.isEmployeeCheckedInForVisit(employeeId, ctx)) {
      contractError('NOT_CHECKED_IN', 'Clock in before updating a body map record');
    }
    await this.assertCarerMayUpdateBodyMap(record, ctx.job.serviceUserId);
    return { data: await this.bodyMap.addReview(await this.carerUserId(employeeId), recordId, dto, employeeId) };
  }

  async uploadBodyMapPhoto(
    employeeId: string,
    jobId: string,
    recordId: string,
    file: Express.Multer.File,
    consentStatus: BodyMapPhotoConsentStatus,
    caption?: string,
  ) {
    const { ctx } = await this.assertBodyMapRecordOnVisit(employeeId, jobId, recordId);
    this.assertLeadMayWriteCareRecord(employeeId, ctx);
    if (!this.isEmployeeCheckedInForVisit(employeeId, ctx)) {
      contractError('NOT_CHECKED_IN', 'Clock in before adding a body map photo');
    }
    return {
      data: await this.bodyMap.uploadPhoto(
        await this.carerUserId(employeeId),
        recordId,
        file,
        consentStatus,
        caption,
        employeeId,
      ),
    };
  }

  /**
   * Carer video on a new body map record (max 1). The record is found by the
   * wizard's idempotency key, so a video queued offline uploads after its record.
   * Files arrive in the private incoming dir (multer disk storage) and are moved
   * into place only after validation; anything rejected is deleted.
   */
  async uploadBodyMapVideo(
    employeeId: string,
    jobId: string,
    files: { video?: Express.Multer.File[]; thumbnail?: Express.Multer.File[] },
    body: {
      recordIdempotencyKey?: string;
      clientVideoId?: string;
      originalName?: string;
      durationMs?: string | number;
      source?: string;
    },
  ) {
    const video = files.video?.[0];
    const thumbnail = files.thumbnail?.[0];
    const incoming = [video?.path, thumbnail?.path].filter((p): p is string => !!p);
    const discardIncoming = () =>
      Promise.all(incoming.map((p) => fs.rm(p, { force: true }).catch(() => undefined)));
    try {
      const ctx = await this.loadJobForEmployee(employeeId, jobId);
      this.assertLeadMayWriteCareRecord(employeeId, ctx);
      if (!video) validationError('video is required');
      const recordKey = body.recordIdempotencyKey?.trim() ?? '';
      if (!recordKey || recordKey.length > 128) {
        validationError('recordIdempotencyKey is required (max 128 characters)');
      }
      const clientVideoId = body.clientVideoId?.trim() ?? '';
      if (!clientVideoId || clientVideoId.length > 128) {
        validationError('clientVideoId is required (max 128 characters)');
      }
      if (video.size > BODY_MAP_VIDEO_MAX_BYTES) validationError('Video can be at most 100 MB');
      let durationMs: number | null = null;
      if (body.durationMs != null && String(body.durationMs).trim() !== '') {
        const parsed = Number(body.durationMs);
        if (!Number.isFinite(parsed) || parsed < 0) validationError('durationMs must be a positive number');
        if (parsed > BODY_MAP_VIDEO_MAX_DURATION_MS) validationError('Video can be at most 60 seconds long');
        durationMs = Math.round(parsed);
      }
      const source = body.source === 'camera' || body.source === 'gallery' ? body.source : null;

      // Record not on the server yet (its own write still queued) — retry later.
      const replay = await this.findIdempotentReplay(jobId, recordKey);
      const recordId = typeof replay?.recordId === 'string' ? replay.recordId : null;
      if (!recordId) {
        contractError('BODY_MAP_RECORD_PENDING', 'Body map record is not saved yet');
      }
      const { record } = await this.assertBodyMapRecordOnVisit(employeeId, jobId, recordId);
      if (record.scheduledJobId !== jobId) {
        throw new ForbiddenException('Body map record is not from this visit');
      }

      const existing = await this.prisma.bodyMapVideo.findMany({
        where: { bodyMapRecordId: recordId, deletedAt: null },
      });
      const same = existing.find((v) => v.clientVideoId === clientVideoId);
      if (same) {
        await discardIncoming();
        return { data: { recordId, video: mapBodyMapVideo(same) } };
      }
      if (existing.length >= BODY_MAP_VIDEOS_PER_RECORD) {
        contractError('BODY_MAP_VIDEO_LIMIT', 'This body map record already has a video');
      }

      const format = detectVideoFormat(await readFileHead(video.path, 16));
      if (!format) validationError('Video must be an MP4, MOV or 3GP file');
      let thumbFormat: { mimeType: string; ext: string } | null = null;
      if (thumbnail && thumbnail.size <= BODY_MAP_VIDEO_THUMBNAIL_MAX_BYTES) {
        thumbFormat = detectThumbnailFormat(await readFileHead(thumbnail.path, 16));
      }

      const relDir = path.join(BODY_MAP_VIDEO_STORAGE_DIR, recordId);
      await fs.mkdir(path.join(process.cwd(), relDir), { recursive: true });
      // Server-generated names + sniffed extensions — never trust the client file name.
      const stem = randomUUID();
      const storagePath = path.join(relDir, `${stem}${format.ext}`);
      await fs.rename(video.path, path.join(process.cwd(), storagePath));
      let thumbnailPath: string | null = null;
      if (thumbnail && thumbFormat) {
        thumbnailPath = path.join(relDir, `${stem}-thumb${thumbFormat.ext}`);
        await fs.rename(thumbnail.path, path.join(process.cwd(), thumbnailPath));
      }

      let created;
      try {
        created = await this.prisma.bodyMapVideo.create({
          data: {
            bodyMapRecordId: recordId,
            scheduledJobId: jobId,
            clientVideoId,
            fileName: path.basename(storagePath),
            originalName: sanitizeVideoOriginalName(body.originalName),
            storagePath,
            thumbnailPath,
            mimeType: format.mimeType,
            fileSize: video.size,
            durationMs,
            source,
            uploadedByEmployeeId: employeeId,
          },
        });
      } catch (e) {
        await fs.rm(path.join(process.cwd(), storagePath), { force: true }).catch(() => undefined);
        if (thumbnailPath) {
          await fs.rm(path.join(process.cwd(), thumbnailPath), { force: true }).catch(() => undefined);
        }
        throw e;
      }
      await discardIncoming();
      return { data: { recordId, video: mapBodyMapVideo(created) } };
    } catch (e) {
      await discardIncoming();
      throw e;
    }
  }

  async patchRotationCheckForVisit(
    employeeId: string,
    jobId: string,
    opts: { bodyView: string; x: number; y: number },
  ) {
    const ctx = await this.loadJobForEmployee(employeeId, jobId);
    this.assertLeadMayWriteCareRecord(employeeId, ctx);
    return this.bodyMap.patchRotationCheck(ctx.job.serviceUserId, opts);
  }

  private resolveCheckInMethod(
    ctx: Awaited<ReturnType<typeof this.loadJobForEmployee>>,
    employeeId?: string,
  ): string {
    const checkIns =
      typeof ctx.employeeAppMeta.checkIns === 'object' && ctx.employeeAppMeta.checkIns
        ? (ctx.employeeAppMeta.checkIns as Record<string, unknown>)
        : null;
    const mine =
      employeeId && checkIns && typeof checkIns[employeeId] === 'object' && checkIns[employeeId]
        ? (checkIns[employeeId] as Record<string, unknown>)
        : null;
    const raw = mine?.method ?? ctx.checkIn?.method;
    return normalizeCheckInMethod(typeof raw === 'string' ? raw : null);
  }

  /**
   * IN1: a finished visit can still take an incident within the INCIDENT_VISIT_LOOKBACK window.
   * An entry already on this visit (a draft saved during it, or a report being corrected) is
   * never refused.
   */
  private async assertIncidentLinkable(
    ctx: Awaited<ReturnType<typeof this.loadJobForEmployee>>,
    incidentId: string,
  ) {
    const existing = Array.isArray(ctx.employeeAppMeta.incidents)
      ? (ctx.employeeAppMeta.incidents as unknown[]).some(
          (i) => !!i && typeof i === 'object' && String((i as Record<string, unknown>).id) === incidentId,
        )
      : false;
    if (existing) return;
    const policy = await this.incidentLookbackPolicy();
    if (!this.incidentLinkAllowed(ctx, policy)) {
      throw new ForbiddenException({
        code: 'INCIDENT_VISIT_OUTSIDE_LOOKBACK',
        message: incidentLookbackRefusal(policy),
      });
    }
  }

  /** INCIDENT_VISIT_LOOKBACK for this visit (open visits always pass). */
  private incidentLinkAllowed(
    ctx: Awaited<ReturnType<typeof this.loadJobForEmployee>>,
    policy: IncidentVisitLookback,
  ): boolean {
    const plannedStart = ctx.primaryVisit.scheduledStartDateTime ?? ctx.job.scheduledStartDateTime;
    return canLinkIncidentToVisit({
      jobStatus: ctx.job.status,
      visitDayYmd: dayKeyInTimeZone(plannedStart, ctx.timeZone),
      todayYmd: dayKeyInTimeZone(new Date(), ctx.timeZone),
      policy,
    });
  }

  private async assertOperationsUnlocked(employeeId: string, jobId: string) {
    const job = await this.prisma.scheduledJob.findFirst({
      where: { id: jobId, deletedAt: null },
      select: { metadata: true },
    });
    const metadata =
      job?.metadata && typeof job.metadata === 'object' && !Array.isArray(job.metadata)
        ? (job.metadata as Record<string, unknown>)
        : {};
    const employeeApp =
      typeof metadata.employeeApp === 'object' && metadata.employeeApp
        ? (metadata.employeeApp as Record<string, unknown>)
        : {};
    const checkIns =
      typeof employeeApp.checkIns === 'object' && employeeApp.checkIns
        ? (employeeApp.checkIns as Record<string, unknown>)
        : null;
    const mine =
      checkIns && typeof checkIns[employeeId] === 'object' && checkIns[employeeId]
        ? (checkIns[employeeId] as Record<string, unknown>)
        : null;
    const checkIn =
      typeof employeeApp.checkIn === 'object' && employeeApp.checkIn
        ? (employeeApp.checkIn as Record<string, unknown>)
        : null;
    const raw = mine?.method ?? checkIn?.method;
    if (normalizeCheckInMethod(typeof raw === 'string' ? raw : null) !== 'GPS') {
      return;
    }
    await this.areaLocks.assertUnlocked(jobId);
  }

  private isEmployeeCheckedInForVisit(
    employeeId: string,
    ctx: Awaited<ReturnType<typeof this.loadJobForEmployee>>,
  ): boolean {
    const visit = ctx.primaryVisit;
    const myAllocation = ctx.job.allocations.find((a) => a.employeeId === employeeId);
    const multi = isMultiCarerVisit(ctx.job.requiredCarers, ctx.job.allocations);
    if (multi) {
      return (
        Boolean(myAllocation?.actualStartDateTime) ||
        Boolean(visit.actualStartDateTime) ||
        Boolean(ctx.checkIn)
      );
    }
    return (
      Boolean(visit.actualStartDateTime) ||
      visit.status === ScheduledVisitStatus.STARTED ||
      Boolean(ctx.checkIn)
    );
  }

  /**
   * Resolves this carer's completion times and keeps what the server observed and what the device
   * reported side by side in the carer's own verification record, before the visit is completed,
   * so the first pay evaluation already sees whether this carer's times need review.
   *
   * R-16: each carer has an own record, changed under a row lock, so carers completing a double-up
   * at the same moment cannot overwrite each other's evidence. The office times are read under
   * that lock: an office entry made a moment earlier is taken into account (R-04). A request the
   * device sends twice (same idempotency key) is recorded once.
   */
  private async resolveAndRecordCompletionTimes(
    jobId: string,
    employeeId: string,
    input: {
      jobAllocationId?: string | null;
      idempotencyKey?: string | null;
      kind?: 'COMPLETION' | 'LATE_CLOCK_OUT';
      resolve: (
        office: StoredAttendanceTimeTrust['office'],
        toleranceMinutes: number,
      ) => TrustedCompletionTimes;
    },
  ): Promise<TrustedCompletionTimes> {
    // VW-02 / RT10: Settings › Care policies › "Hold a clock-out for review when its finish is
    // older than (minutes)". Off: never held for that.
    const gap = this.carePolicies
      ? await this.carePolicies.value<number | null>(VISIT_FINISH_REVIEW_GAP_KEY)
      : DEFAULT_TIME_TRUST_TOLERANCE_MINUTES;
    const toleranceMinutes = gap == null ? Number.POSITIVE_INFINITY : gap;
    try {
      const { times } = await recordAttendanceCompletion(this.prisma, {
        scheduledJobId: jobId,
        employeeId,
        jobAllocationId: input.jobAllocationId,
        clientEventId: input.idempotencyKey?.trim() ? `complete:${input.idempotencyKey.trim()}` : null,
        kind: input.kind,
        resolve: (office) => input.resolve(office, toleranceMinutes),
      });
      return times;
    } catch (err) {
      if (err instanceof FutureVisitTimeError) throw new BadRequestException(err.message);
      throw err;
    }
  }

  async complete(employeeId: string, jobId: string, dto: EmployeeAppVisitCompleteDto) {
    await this.assertOperationsUnlocked(employeeId, jobId);
    // RT10 (run 30): the finish the carer sends is not clamped here. VW-02
    // (resolveTrustedCompletionTimes, below) is the one trust rule for it: it refuses a future
    // finish, keeps the carer's finish as CARER_REPORTED, and holds the visit for office review
    // when it is far from when the server received it. A clamp here used to replace any finish
    // older than 24 hours with "now", so a visit left open from an earlier day ("When did you
    // leave?") was recorded as ending at sync time, with a false overrun.
    const ctx = await this.loadJobForEmployee(employeeId, jobId);
    this.assertEndAfterClockIn(ctx, employeeId, dto.actualEndDateTime);
    const role = resolveCarerRole(employeeId, ctx.job.requiredCarers, ctx.job.allocations);

    // Support on double-up: end this carer's attendance only — visit stays open for lead.
    if (role === 'support') {
      return this.completeAsSupport(employeeId, jobId, ctx, dto);
    }

    const status = mapVisitOutcomeToStatus(
      dto.visitOutcome,
      dto.status as LocalVisitStatus | undefined,
    );
    if (!isEmployeeAppCompletionStatus(status)) {
      throw new BadRequestException(
        `Carer app cannot set status ${status}. Allowed: COMPLETED, PARTIALLY_COMPLETED, NOT_DELIVERED, MISSED, NEEDS_ATTENTION. Use office schedule-jobs for cancel/call-off.`,
      );
    }

    // Idempotent: a retry of the same closing outcome (completed, partly met, not delivered)
    // → 200 with the recorded result, not a second completion.
    const visitAlreadyCompleted =
      isClosedAfterAttendanceStatus(status) &&
      (String(ctx.primaryVisit.status) === String(status) ||
        String(ctx.job.status) === String(status));
    if (visitAlreadyCompleted) {
      await this.visitTimeline.upsertEvent({
        scheduledJobId: jobId,
        scheduledVisitId: ctx.primaryVisit.id,
        eventType: 'clock_out',
        sourceType: 'complete',
        sourceId: 'complete',
        title: 'Clocked out',
        detail: 'Visit complete',
        tone: 'success',
        // A replay keeps the recorded clock-out time, not the time the retry arrived (OF3).
        occurredAt:
          ctx.primaryVisit.actualEndDateTime ??
          parseOccurredAt(dto.actualEndDateTime ?? dto.deviceRecordedAt, new Date()),
        createdByEmployeeId: employeeId,
        writeIdempotencyKey: dto.idempotencyKey,
      });
      return this.buildCompleteResponse(employeeId, jobId, ctx, {
        status,
        message: 'Visit already completed',
        actualStartDateTime: dto.actualStartDateTime,
        actualEndDateTime: dto.actualEndDateTime,
      });
    }

    // Enforce clinical gates only for explicit contract full-delivery / leaving-safe flows.
    // Legacy COMPLETED without visitOutcome/leavingSafeChecks stays permissive for one release.
    // Lead may complete even if support is still checked in / on site.
    const enforceGates =
      dto.visitOutcome === 'fully_delivered' ||
      (status === LocalVisitStatus.COMPLETED && dto.leavingSafeChecks != null);
    if (enforceGates) {
      await this.assertFullDeliveryGates(ctx, dto);
    }

    // X18: the leaving checks, as the office's care policies ask for them (D27).
    const leaving = await this.assertLeavingChecks(ctx, status, dto);
    // BM5: a required incident report for a safeguarding body-map entry.
    await this.assertBodyMapIncidentsReported(ctx, status);

    const outcome = EMPLOYEE_APP_COMPLETION_OUTCOMES.find((o) => o.status === status)!;
    const notes = dto.handoverNote?.trim() || dto.notes?.trim() || undefined;
    // X24: the clock-out sheet's "what was not delivered" note answers the notes requirement.
    const outcomeNotes = dto.visitOutcomeNotes?.trim() || undefined;
    if (outcome.requiresNotes && !outcomeNotes && !notes) {
      throw new BadRequestException(`Notes are required when status is ${status}`);
    }

    const myAllocation = ctx.job.allocations.find((a) => a.employeeId === employeeId);
    // VW-02: times the server observed come first; times the app reports are evidence. A reported
    // time the server cannot corroborate still becomes the record (offline visits sync late), but
    // the visit is then held for office review instead of being approved for pay automatically.
    const serverNow = new Date();
    const times = await this.resolveAndRecordCompletionTimes(jobId, employeeId, {
      jobAllocationId: myAllocation?.id,
      idempotencyKey: dto.idempotencyKey,
      resolve: (office, toleranceMinutes) =>
        resolveTrustedCompletionTimes({
          toleranceMinutes,
          serverNow,
          serverCheckInAt:
            myAllocation?.actualStartDateTime ?? ctx.primaryVisit.actualStartDateTime ?? null,
          reportedStart: dto.actualStartDateTime,
          reportedEnd: dto.actualEndDateTime,
          // Times the office entered for this carer while the visit was still open (R-04).
          officeStart: office?.start,
          officeEnd: office?.end,
        }),
    });
    const endIso = times.end.toISOString();
    const startIso = times.start?.toISOString();

    const endDate = new Date(endIso);
    // RT8 (run 28): one rule with completion and the office. Whether this clock-out needs a reason
    // comes from the shared assessment (ECM thresholds), not a fixed 15 minutes here.
    const clockOutTiming =
      times.start && status !== LocalVisitStatus.NOT_DELIVERED
        ? await this.housekeeping.previewClockOutTiming(
            jobId,
            times.start,
            endDate,
            status === LocalVisitStatus.PARTIALLY_COMPLETED,
          )
        : null;
    const endReason = await this.assertClockOutEndReason(dto, clockOutTiming);
    const arrivalAtClockOut = await this.arrivalReasonAtClockOut(ctx.job.metadata, employeeId, dto, clockOutTiming);

    const previousMetaForTiming = this.parseMetadata(ctx.job.metadata);
    const eaMeta =
      typeof previousMetaForTiming.employeeApp === 'object' && previousMetaForTiming.employeeApp
        ? (previousMetaForTiming.employeeApp as Record<string, unknown>)
        : {};
    const checkInsMeta =
      typeof eaMeta.checkIns === 'object' && eaMeta.checkIns
        ? (eaMeta.checkIns as Record<string, unknown>)
        : {};
    const myCheckIn =
      (typeof checkInsMeta[employeeId] === 'object' && checkInsMeta[employeeId]
        ? (checkInsMeta[employeeId] as Record<string, unknown>)
        : null) ??
      (typeof eaMeta.checkIn === 'object' && eaMeta.checkIn
        ? (eaMeta.checkIn as Record<string, unknown>)
        : null);
    const checkInReason =
      typeof myCheckIn?.timingExceptionReasonCode === 'string'
        ? myCheckIn.timingExceptionReasonCode.trim()
        : '';
    const checkInNotes =
      typeof myCheckIn?.timingExceptionNotes === 'string'
        ? myCheckIn.timingExceptionNotes.trim()
        : '';

    // LS1-D: an end reason (when the end needs one) is the checked one, never the arrival reason;
    // otherwise the arrival reason explains a start-only exception. Every code here has been checked
    // against the office's catalogues, so an answer with no code is a notes-only answer.
    const timingReason = endReason.endReasonNeeded
      ? { code: endReason.code, notes: endReason.notes }
      : {
          code: endReason.code || checkInReason || arrivalAtClockOut?.code || null,
          notes: endReason.notes || checkInNotes || arrivalAtClockOut?.notes || null,
        };
    const result = await this.housekeeping.completeJob('', jobId, {
      status,
      notes,
      // The carer's declaration, stored on typed visit columns (RC11 / X24).
      deliveryOutcome: deliveryOutcomeFromContract(dto.visitOutcome),
      deliveryOutcomeNotes: outcomeNotes,
      leavingSafeChecks: leavingSafeChecksRecord(dto.leavingSafeChecks),
      ...(leaving && Object.keys(leaving.notes).length
        ? { leavingSafeCheckNotes: leaving.notes }
        : {}),
      // "Not met" closes as care not delivered (D1); the carer's note is the reason detail.
      ...(status === LocalVisitStatus.NOT_DELIVERED
        ? {
            careNotDeliveredReasonCode: 'OTHER',
            careNotDeliveredNotes: outcomeNotes ?? notes,
            notDeliveredByEmployeeId: employeeId,
          }
        : {}),
      deliveredCarePlanFormIds: dto.deliveredCarePlanFormIds,
      deliveredCarePlanDetails: dto.deliveredCarePlanDetails,
      extraCareNotes: dto.extraCareNotes,
      actualStartDateTime: startIso,
      actualEndDateTime: endIso,
      overrunReason: dto.overrunReason,
      timingExceptionReasonCode: timingReason.code ?? undefined,
      timingExceptionNotes: timingReason.notes ?? undefined,
    }, undefined, { timingReasonNotesOnly: !timingReason.code && Boolean(timingReason.notes) });
    if (arrivalAtClockOut) {
      await this.storeArrivalReasonGivenAtClockOut(jobId, employeeId, arrivalAtClockOut);
    }

    // Lead allocation clock-out only — do not force support allocation end if still on site.
    if (myAllocation?.id) {
      await this.prisma.jobAllocation.update({
        where: { id: myAllocation.id },
        data: {
          // An office-verified start replaces the recorded one (the carer's own check-in event stays
          // in the attendance history); otherwise the recorded check-in is kept.
          actualStartDateTime:
            times.startSource === 'OFFICE' && times.start
              ? times.start
              : (myAllocation.actualStartDateTime ?? (startIso ? new Date(startIso) : new Date())),
          actualEndDateTime: new Date(endIso),
        },
      });
    }

    const now = new Date();
    const hasGps = dto.latitude != null && dto.longitude != null;
    const geofence = hasGps
      ? await this.evaluateGeofence(ctx, dto.latitude, dto.longitude)
      : { withinArea: true, distanceMeters: null as number | null };

    const previousMeta = this.parseMetadata(
      (await this.prisma.scheduledJob.findUnique({ where: { id: jobId }, select: { metadata: true } }))
        ?.metadata,
    );
    const employeeApp = {
      ...(typeof previousMeta.employeeApp === 'object' && previousMeta.employeeApp
        ? (previousMeta.employeeApp as Record<string, unknown>)
        : {}),
      checkOut: {
        latitude: dto.latitude ?? null,
        longitude: dto.longitude ?? null,
        accuracyMeters: dto.accuracyMeters ?? null,
        isMockLocation: dto.isMockedLocation ?? dto.isMockLocation ?? false,
        withinArea: dto.withinArea ?? geofence.withinArea,
        distanceMeters: dto.distanceMeters ?? geofence.distanceMeters,
        completedAt: now.toISOString(),
        deviceRecordedAt: dto.deviceRecordedAt ?? null,
        idempotencyKey: dto.idempotencyKey ?? null,
        employeeId,
        status,
        visitOutcome: dto.visitOutcome ?? null,
        leavingSafeChecks: dto.leavingSafeChecks ?? null,
        leavingSafeCheckNotes: leaving?.notes ?? null,
        leavingChecksMissing: leaving?.flagMissing ?? false,
        outsideGeofence: !geofence.withinArea,
        role: role ?? 'lead',
      },
    };
    await this.prisma.scheduledJob.update({
      where: { id: jobId },
      data: {
        metadata: {
          ...previousMeta,
          ecmCompletionSource: 'mobile',
          employeeApp,
        } as Prisma.InputJsonValue,
      },
    });

    await this.attendance.recordEvent({
      scheduledJobId: jobId,
      scheduledVisitId: ctx.primaryVisit.id,
      jobAllocationId: ctx.allocationId,
      employeeId,
      eventType: VisitAttendanceEventType.CHECK_OUT,
      verificationMethod: VisitAttendanceVerificationMethod.MOBILE_GPS,
      // When the carer clocked out on the phone; the record's createdAt is when it synced.
      occurredAt: endDate,
      latitude: dto.latitude,
      longitude: dto.longitude,
      accuracyMeters: dto.accuracyMeters,
      isMockLocation: dto.isMockedLocation ?? dto.isMockLocation ?? false,
      outsideGeofence: !geofence.withinArea,
      distanceMeters: geofence.distanceMeters,
      clientEventId: dto.idempotencyKey ?? undefined,
    });

    await this.visitTimeline.upsertEvent({
      scheduledJobId: jobId,
      scheduledVisitId: ctx.primaryVisit.id,
      eventType: 'clock_out',
      sourceType: 'complete',
      sourceId: 'complete',
      title: 'Clocked out',
      detail: 'Visit complete',
      tone: 'success',
      // When the carer clocked out (device time, trusted-time checked), not when it synced (OF3).
      occurredAt: endDate,
      createdByEmployeeId: employeeId,
      writeIdempotencyKey: dto.idempotencyKey,
    });

    await this.logMockLocationAtClockOut(jobId, ctx.primaryVisit.id, employeeId, dto.isMockedLocation ?? dto.isMockLocation ?? false, endDate);
    await this.recordClockOutHandover(employeeId, jobId, ctx, dto);
    const leavingChecks = await this.raiseLeavingCheckAlerts(employeeId, jobId, ctx, leaving);

    await this.ecmEvaluation.evaluateJobSafe(jobId);

    this.carerPush.notify({
      employeeIds: [employeeId],
      kind: CarerVisitPushKind.VISIT_COMPLETE,
      title: 'Visit completed',
      body: `"${ctx.job.jobName}" is complete.`,
      scheduledJobId: jobId,
      serviceUserId: ctx.job.serviceUserId,
    });

    const response = await this.buildCompleteResponse(employeeId, jobId, ctx, {
      status,
      message: result.message,
      actualStartDateTime: dto.actualStartDateTime,
      actualEndDateTime: dto.actualEndDateTime,
      job: result.data,
    });
    return leavingChecks ? { ...response, leavingChecks } : response;
  }

  /** X18: the leaving-check rules for a client (defaults when the policy service is absent). */
  private async leavingCheckPolicyFor(serviceUserId: string): Promise<{
    requirements: LeavingCheckRequirements;
    missingPolicy: MissingLeavingChecksPolicy;
  }> {
    if (this.carePolicies) return this.carePolicies.leavingCheckPolicy({ serviceUserId });
    return {
      requirements: Object.fromEntries(
        LEAVING_CHECK_ITEMS.map((i) => [i.key, DEFAULT_LEAVING_CHECK_REQUIREMENT]),
      ) as LeavingCheckRequirements,
      missingPolicy: DEFAULT_MISSING_LEAVING_CHECKS_POLICY,
    };
  }

  /** What the app shows at clock-out: each check that is asked, and how. Never pre-ticked (X23). */
  private async leavingChecksForApp(serviceUserId: string) {
    const { requirements } = await this.leavingCheckPolicyFor(serviceUserId);
    return LEAVING_CHECK_ITEMS.filter((i) => requirements[i.key] !== 'OFF').map((i) => ({
      key: i.key,
      label: i.label,
      requirement: requirements[i.key],
      required: requirements[i.key] !== 'OPTIONAL',
      noAllowed: requirements[i.key] !== 'REQUIRED',
      noNeedsNote: requirements[i.key] !== 'OPTIONAL',
    }));
  }

  /**
   * X18 / D13: refuse a clock-out whose leaving checks the office's policy doesn't accept.
   * Only for visits the carer attended and is leaving (completed, partly met, not delivered).
   */
  private async assertLeavingChecks(
    ctx: Awaited<ReturnType<typeof this.loadJobForEmployee>>,
    status: LocalVisitStatus,
    dto: EmployeeAppVisitCompleteDto,
  ): Promise<{
    concerns: LeavingCheckConcern[];
    flagMissing: boolean;
    notes: Partial<Record<LeavingCheckKey, string>>;
  } | null> {
    if (!isClosedAfterAttendanceStatus(status)) return null;
    const policy = await this.leavingCheckPolicyFor(ctx.job.serviceUserId);
    const verdict = evaluateLeavingChecks({
      requirements: policy.requirements,
      // Sent but empty still counts as sent (every check unanswered), not as an older app.
      checks:
        dto.leavingSafeChecks == null
          ? undefined
          : (leavingSafeChecksRecord(dto.leavingSafeChecks) ?? {}),
      notes: dto.leavingSafeCheckNotes ? { ...dto.leavingSafeCheckNotes } : undefined,
      missingPolicy: policy.missingPolicy,
      careNotDelivered: status === LocalVisitStatus.NOT_DELIVERED,
    });
    if (!verdict.ok) {
      throw new BadRequestException({ code: verdict.code, message: verdict.message });
    }
    return verdict;
  }

  /**
   * X18: a "No" on a safety check reaches the office (LEAVING_SAFETY_CONCERN, urgent by default);
   * a clock-out without checks is flagged when the office asks for that and its
   * "Required check not ticked" alert is on (S1). The carer is told whether the office knows.
   */
  private async raiseLeavingCheckAlerts(
    employeeId: string,
    jobId: string,
    ctx: Awaited<ReturnType<typeof this.loadJobForEmployee>>,
    leaving: { concerns: LeavingCheckConcern[]; flagMissing: boolean } | null,
  ): Promise<{ concerns: string[]; officeAlerted: boolean; escalationMessage: string | null } | null> {
    if (!leaving || !this.careAlerts) return null;
    const base = {
      serviceUserId: ctx.job.serviceUserId,
      scheduledJobId: jobId,
      sourceType: 'ScheduledVisit',
      sourceId: ctx.primaryVisit.id,
      employeeId,
    };
    if (leaving.concerns.length) {
      const labels = leaving.concerns.map((c) => c.label);
      const alert = await this.careAlerts.raise({
        ...base,
        kind: 'LEAVING_SAFETY_CONCERN',
        title: `Leaving check answered No: ${labels.join(', ')}`,
        detail: leaving.concerns
          .map((c) => `${c.label}: ${c.note || 'no note given'}`)
          .join('\n'),
        context: { concerns: leaving.concerns },
      });
      return {
        concerns: labels,
        officeAlerted: alert.officeAlerted,
        escalationMessage: alert.officeAlerted
          ? 'The office has been told.'
          : 'The office could not be told automatically. Call the office now.',
      };
    }
    if (leaving.flagMissing) {
      const alerts = await loadOrganisationAlertsSettings(this.prisma);
      if (alerts.requiredCheckNotTicked) {
        await this.careAlerts.raise({
          ...base,
          kind: 'LEAVING_CHECKS_MISSING',
          title: 'Clocked out without leaving checks',
          detail:
            'The app sent no leaving checks (older app version). Check with the carer that the person was safe and the home secure.',
        });
      }
    }
    return null;
  }

  /**
   * Support carer clock-out on a double-up visit.
   * Does NOT close the visit/job — only ends this allocation's attendance.
   * Gates: twoPerson / requiresSupport tasks must be addressed; no MAR/obs/log/all-tasks.
   */
  private async completeAsSupport(
    employeeId: string,
    jobId: string,
    ctx: Awaited<ReturnType<typeof this.loadJobForEmployee>>,
    dto: EmployeeAppVisitCompleteDto,
  ) {
    const visit = ctx.primaryVisit;
    const myAllocation = ctx.job.allocations.find((a) => a.employeeId === employeeId);

    if (
      visit.status === ScheduledVisitStatus.COMPLETED ||
      visit.status === ScheduledVisitStatus.NOT_DELIVERED ||
      visit.status === ScheduledVisitStatus.PARTIALLY_COMPLETED ||
      visit.status === ScheduledVisitStatus.CANCELLED ||
      visit.status === ScheduledVisitStatus.CALLED_OFF ||
      visit.status === ScheduledVisitStatus.MISSED
    ) {
      // Lead already closed the visit. If this support carer is still clocked in, or was
      // auto-closed at the lead's clock-out, record their REAL clock-out time now.
      const autoClosed = readSupportAutoClosed(ctx.employeeAppMeta)[employeeId];
      if (
        myAllocation?.id &&
        myAllocation.actualStartDateTime &&
        (!myAllocation.actualEndDateTime || autoClosed)
      ) {
        return this.recordSupportCheckoutAfterLead(employeeId, jobId, ctx, dto, {
          allocationId: myAllocation.id,
          actualStartDateTime: myAllocation.actualStartDateTime,
        });
      }
      // Visit already closed by lead — idempotent success for support.
      return this.buildCompleteResponse(employeeId, jobId, ctx, {
        status: visit.status as LocalVisitStatus,
        message: 'Visit already completed by lead',
        actualStartDateTime: dto.actualStartDateTime,
        actualEndDateTime: dto.actualEndDateTime,
        supportCheckoutOnly: true,
        visitRemainsOpen: false,
      });
    }

    if (myAllocation?.actualEndDateTime) {
      return this.buildCompleteResponse(employeeId, jobId, ctx, {
        status: LocalVisitStatus.STARTED,
        message: 'Support carer already clocked out — visit remains open for lead',
        actualStartDateTime:
          dto.actualStartDateTime ?? myAllocation.actualStartDateTime?.toISOString(),
        actualEndDateTime: myAllocation.actualEndDateTime.toISOString(),
        supportCheckoutOnly: true,
        visitRemainsOpen: true,
      });
    }

    if (!myAllocation?.actualStartDateTime && !visit.actualStartDateTime) {
      contractError('NOT_CHECKED_IN', 'Clock in before completing as support');
    }

    await this.assertSupportTwoPersonTasksDone(jobId);

    const now = new Date();
    // VW-02: same time-trust rules as the lead carer's completion.
    const supportTimes = await this.resolveAndRecordCompletionTimes(jobId, employeeId, {
      jobAllocationId: myAllocation?.id,
      idempotencyKey: dto.idempotencyKey,
      resolve: (office, toleranceMinutes) =>
        resolveTrustedCompletionTimes({
          toleranceMinutes,
          serverNow: now,
          serverCheckInAt: myAllocation?.actualStartDateTime ?? visit.actualStartDateTime ?? null,
          reportedStart: dto.actualStartDateTime,
          reportedEnd: dto.actualEndDateTime,
          officeStart: office?.start,
          officeEnd: office?.end,
        }),
    });
    const endAt = supportTimes.end;
    const startAt = supportTimes.start ?? now;

    if (myAllocation?.id) {
      await this.prisma.jobAllocation.update({
        where: { id: myAllocation.id },
        data: {
          actualStartDateTime:
            supportTimes.startSource === 'OFFICE' ? startAt : (myAllocation.actualStartDateTime ?? startAt),
          actualEndDateTime: endAt,
        },
      });
    }

    const previousMeta = this.parseMetadata(
      (await this.prisma.scheduledJob.findUnique({ where: { id: jobId }, select: { metadata: true } }))
        ?.metadata,
    );
    const previousEa =
      typeof previousMeta.employeeApp === 'object' && previousMeta.employeeApp
        ? (previousMeta.employeeApp as Record<string, unknown>)
        : {};
    const previousCheckOuts =
      typeof previousEa.supportCheckOuts === 'object' && previousEa.supportCheckOuts
        ? (previousEa.supportCheckOuts as Record<string, unknown>)
        : {};
    const supportCheckout = {
      completedAt: now.toISOString(),
      actualStartDateTime: startAt.toISOString(),
      actualEndDateTime: endAt.toISOString(),
      deviceRecordedAt: dto.deviceRecordedAt ?? null,
      idempotencyKey: dto.idempotencyKey ?? null,
      latitude: dto.latitude ?? null,
      longitude: dto.longitude ?? null,
      accuracyMeters: dto.accuracyMeters ?? null,
      isMockLocation: dto.isMockedLocation ?? dto.isMockLocation ?? false,
      employeeId,
      role: 'support',
    };
    await this.prisma.scheduledJob.update({
      where: { id: jobId },
      data: {
        metadata: {
          ...previousMeta,
          employeeApp: {
            ...previousEa,
            supportCheckOuts: { ...previousCheckOuts, [employeeId]: supportCheckout },
          },
        } as Prisma.InputJsonValue,
      },
    });

    await this.attendance.recordEvent({
      scheduledJobId: jobId,
      scheduledVisitId: visit.id,
      jobAllocationId: ctx.allocationId,
      employeeId,
      eventType: VisitAttendanceEventType.CHECK_OUT,
      verificationMethod: VisitAttendanceVerificationMethod.MOBILE_GPS,
      occurredAt: endAt,
      latitude: dto.latitude,
      longitude: dto.longitude,
      accuracyMeters: dto.accuracyMeters,
      isMockLocation: dto.isMockedLocation ?? dto.isMockLocation ?? false,
      clientEventId: dto.idempotencyKey ?? undefined,
    });

    await this.visitTimeline.upsertEvent({
      scheduledJobId: jobId,
      scheduledVisitId: visit.id,
      eventType: 'clock_out',
      sourceType: 'complete',
      sourceId: `support_complete:${employeeId}`,
      title: 'Support clocked out',
      detail: 'Support carer left — visit remains open for lead',
      tone: 'primary',
      // Same clock-out time as the allocation (OF3).
      occurredAt: endAt,
      createdByEmployeeId: employeeId,
      writeIdempotencyKey: dto.idempotencyKey,
    });
    await this.logMockLocationAtClockOut(jobId, visit.id, employeeId, dto.isMockedLocation ?? dto.isMockLocation ?? false, endAt);

    await this.ecmEvaluation.evaluateJobSafe(jobId);

    return this.buildCompleteResponse(employeeId, jobId, ctx, {
      status: LocalVisitStatus.STARTED,
      message: 'Support carer clocked out — visit remains open for lead',
      actualStartDateTime: startAt.toISOString(),
      actualEndDateTime: endAt.toISOString(),
      supportCheckoutOnly: true,
      visitRemainsOpen: true,
    });
  }

  /**
   * Support clock-out after the lead completed the visit (rare): store the carer's
   * real clock-out (overwrites an auto-close at lead clock-out), then refresh their
   * pay reconciliation row so pay uses their own times.
   */
  private async recordSupportCheckoutAfterLead(
    employeeId: string,
    jobId: string,
    ctx: Awaited<ReturnType<typeof this.loadJobForEmployee>>,
    dto: EmployeeAppVisitCompleteDto,
    allocation: { allocationId: string; actualStartDateTime: Date },
  ) {
    const visit = ctx.primaryVisit;
    const now = new Date();
    // VW-02: same time-trust rules as every other completion. A finish the carer reports long
    // after the fact is kept as evidence and held for office review; a future one is refused.
    const times = await this.resolveAndRecordCompletionTimes(jobId, employeeId, {
      jobAllocationId: allocation.allocationId,
      idempotencyKey: dto.idempotencyKey,
      kind: 'LATE_CLOCK_OUT',
      resolve: (office, toleranceMinutes) =>
        resolveTrustedCompletionTimes({
          toleranceMinutes,
          serverNow: now,
          serverCheckInAt: allocation.actualStartDateTime,
          reportedEnd: dto.actualEndDateTime,
          officeStart: office?.start,
          officeEnd: office?.end,
        }),
    });
    const endAt = times.end.getTime() < allocation.actualStartDateTime.getTime() ? now : times.end;

    await this.prisma.$transaction(async (tx) => {
      await tx.jobAllocation.update({
        where: { id: allocation.allocationId },
        data: { actualEndDateTime: endAt },
      });
      const jobRow = await tx.scheduledJob.findUnique({
        where: { id: jobId },
        select: { metadata: true },
      });
      const previousMeta = this.parseMetadata(jobRow?.metadata);
      const previousEa =
        typeof previousMeta.employeeApp === 'object' && previousMeta.employeeApp
          ? (previousMeta.employeeApp as Record<string, unknown>)
          : {};
      const autoClosed = { ...readSupportAutoClosed(previousEa) };
      delete autoClosed[employeeId];
      const previousCheckOuts =
        typeof previousEa.supportCheckOuts === 'object' && previousEa.supportCheckOuts
          ? (previousEa.supportCheckOuts as Record<string, unknown>)
          : {};
      await tx.scheduledJob.update({
        where: { id: jobId },
        data: {
          metadata: {
            ...previousMeta,
            employeeApp: {
              ...previousEa,
              [SUPPORT_AUTO_CLOSED_META_KEY]: autoClosed,
              supportCheckOuts: {
                ...previousCheckOuts,
                [employeeId]: {
                  completedAt: now.toISOString(),
                  actualStartDateTime: allocation.actualStartDateTime.toISOString(),
                  actualEndDateTime: endAt.toISOString(),
                  deviceRecordedAt: dto.deviceRecordedAt ?? null,
                  idempotencyKey: dto.idempotencyKey ?? null,
                  latitude: dto.latitude ?? null,
                  longitude: dto.longitude ?? null,
                  accuracyMeters: dto.accuracyMeters ?? null,
                  isMockLocation: dto.isMockedLocation ?? dto.isMockLocation ?? false,
                  employeeId,
                  role: 'support',
                  afterLeadCompleted: true,
                },
              },
            },
          } as Prisma.InputJsonValue,
        },
      });
    });

    await this.attendance.recordEvent({
      scheduledJobId: jobId,
      scheduledVisitId: visit.id,
      jobAllocationId: allocation.allocationId,
      employeeId,
      eventType: VisitAttendanceEventType.CHECK_OUT,
      verificationMethod: VisitAttendanceVerificationMethod.MOBILE_GPS,
      occurredAt: endAt,
      latitude: dto.latitude,
      longitude: dto.longitude,
      accuracyMeters: dto.accuracyMeters,
      isMockLocation: dto.isMockedLocation ?? dto.isMockLocation ?? false,
      clientEventId: dto.idempotencyKey ?? undefined,
    });

    await this.visitTimeline.upsertEvent({
      scheduledJobId: jobId,
      scheduledVisitId: visit.id,
      eventType: 'clock_out',
      sourceType: 'complete',
      sourceId: `support_complete:${employeeId}`,
      title: 'Support clocked out',
      detail: 'Support carer clocked out after the lead completed the visit',
      tone: 'primary',
      occurredAt: endAt,
      createdByEmployeeId: employeeId,
      writeIdempotencyKey: dto.idempotencyKey,
    });
    await this.logMockLocationAtClockOut(jobId, visit.id, employeeId, dto.isMockedLocation ?? dto.isMockLocation ?? false, endAt);

    // The row was priced when the lead closed the visit. Refreshing it re-evaluates it on this
    // carer's own times: an automatic approval given for the earlier times is withdrawn (R-18).
    // A failure is kept as an open pay evaluation failure for the office (R-17).
    await this.visitReconciliations.ensureForCompletedJobSafe(jobId);
    await this.ecmEvaluation.evaluateJobSafe(jobId);

    return this.buildCompleteResponse(employeeId, jobId, ctx, {
      status: visit.status as LocalVisitStatus,
      message: 'Support carer clocked out — visit already completed by lead',
      actualStartDateTime: allocation.actualStartDateTime.toISOString(),
      actualEndDateTime: endAt.toISOString(),
      supportCheckoutOnly: true,
      visitRemainsOpen: false,
    });
  }

  private async assertSupportTwoPersonTasksDone(jobId: string) {
    const raw = await this.housekeeping.getVisitJobTasks('', jobId);
    const tasks = (raw.data.tasks as Array<Record<string, unknown>>) ?? [];
    const twoPerson = tasks.filter((t) => Boolean(t.requiresMultipleCarers));
    if (twoPerson.length === 0) return;

    const incomplete = twoPerson.filter(
      (t) =>
        !isVisitTaskAddressed({
          outcome: typeof t.outcome === 'string' ? t.outcome : null,
          isCompleted: Boolean(t.isCompleted),
          recordedValue: t.recordedValue != null ? String(t.recordedValue) : null,
          notes: t.notes != null ? String(t.notes) : null,
        }),
    );
    if (incomplete.length > 0) {
      contractError(
        'SUPPORT_TASKS_INCOMPLETE',
        `Complete two-person / support-required tasks before clocking out (${twoPerson.length - incomplete.length}/${twoPerson.length} done)`,
      );
    }
  }

  private async buildCompleteResponse(
    employeeId: string,
    jobId: string,
    ctx: Awaited<ReturnType<typeof this.loadJobForEmployee>>,
    opts: {
      status: LocalVisitStatus;
      message: string;
      actualStartDateTime?: string;
      actualEndDateTime?: string;
      job?: unknown;
      supportCheckoutOnly?: boolean;
      visitRemainsOpen?: boolean;
    },
  ) {
    const refreshed = await this.loadJobForEmployee(employeeId, jobId).catch(() => ctx);
    const [progress, medProgress] = await Promise.all([
      this.resolveProgress(refreshed),
      this.resolveMedicationProgress(refreshed),
    ]);

    const now = new Date();
    const start = opts.actualStartDateTime
      ? new Date(opts.actualStartDateTime)
      : refreshed.primaryVisit.actualStartDateTime;
    const end = opts.actualEndDateTime
      ? new Date(opts.actualEndDateTime)
      : refreshed.primaryVisit.actualEndDateTime ?? now;
    const durationMinutes =
      start && end ? Math.max(0, Math.round((end.getTime() - start.getTime()) / 60_000)) : null;

    const role = resolveCarerRole(
      employeeId,
      refreshed.job.requiredCarers,
      refreshed.job.allocations,
    );

    return {
      data: {
        message: opts.message,
        jobId,
        status: statusToContractLabel(opts.status),
        completedAt: (end ?? now).toISOString(),
        durationMinutes,
        tasksDone: progress.tasksDone,
        tasksTotal: progress.tasksTotal,
        medsDone: medProgress.givenCount,
        medsTotal: medProgress.dueCount,
        obsCount: progress.obsCount,
        summaryLabel: `${progress.tasksDone}/${progress.tasksTotal} tasks · ${medProgress.givenCount}/${medProgress.dueCount} meds · ${progress.obsCount} obs`,
        alreadyCompleted: opts.message === 'Visit already completed',
        role: role ?? undefined,
        supportCheckoutOnly: opts.supportCheckoutOnly === true ? true : undefined,
        visitRemainsOpen: opts.visitRemainsOpen === true ? true : undefined,
        visitClosed: opts.visitRemainsOpen === true ? false : undefined,
        ...(opts.job !== undefined ? { job: opts.job } : {}),
      },
    };
  }

  async unableToStart(employeeId: string, jobId: string, dto: EmployeeAppUnableToStartDto) {
    const ctx = await this.loadJobForEmployee(employeeId, jobId);
    const visit = ctx.primaryVisit;

    if (!isLeadCarerOnVisit(employeeId, ctx.job.requiredCarers, ctx.job.allocations)) {
      throw new ForbiddenException({
        code: 'LEAD_ONLY',
        message:
          'Only the lead carer can report unable to start on a double-up visit. Ask the lead to report, or contact the office.',
      });
    }

    const myAllocation = ctx.job.allocations.find((a) => a.employeeId === employeeId);
    const multi = isMultiCarerVisit(ctx.job.requiredCarers, ctx.job.allocations);
    const isCheckedIn = multi
      ? Boolean(myAllocation?.actualStartDateTime) ||
        Boolean(visit.actualStartDateTime) ||
        Boolean(ctx.checkIn)
      : Boolean(visit.actualStartDateTime) ||
        visit.status === ScheduledVisitStatus.STARTED ||
        Boolean(ctx.checkIn);
    // RC1 / D2: before clock-in it is an arrival attempt, as the office allows (never a fake clock-in).
    const beforeClockIn = isCheckedIn ? null : await this.unableToStartBeforeClockIn(ctx);
    if (beforeClockIn === 'CLOCK_IN_FIRST') {
      contractError(
        'NOT_CHECKED_IN',
        'Your office asks you to clock in before reporting unable to start visit',
      );
    }
    let arrivalGeofence: { withinArea: boolean; distanceMeters: number | null } | null = null;
    if (!isCheckedIn && dto.latitude != null && dto.longitude != null) {
      arrivalGeofence = await this.evaluateGeofence(ctx, dto.latitude, dto.longitude);
    }
    if (beforeClockIn === 'AT_ADDRESS' && !arrivalGeofence?.withinArea) {
      contractError(
        'NOT_AT_ADDRESS',
        arrivalGeofence
          ? 'You are not at the address. Your office asks you to report unable to start from the address, or to clock in first.'
          : 'Turn on location so the app can show you are at the address, or clock in first.',
      );
    }

    const visitClosed =
      visit.status === ScheduledVisitStatus.COMPLETED ||
      visit.status === ScheduledVisitStatus.NOT_DELIVERED ||
      visit.status === ScheduledVisitStatus.PARTIALLY_COMPLETED ||
      visit.status === ScheduledVisitStatus.CANCELLED ||
      visit.status === ScheduledVisitStatus.CALLED_OFF ||
      visit.status === ScheduledVisitStatus.MISSED;
    if (visitClosed) {
      contractError('VISIT_COMPLETED', 'Visit is already closed');
    }

    const existingSummary = this.resolveUnableToStartSummary(ctx);
    if (existingSummary) {
      contractError('ALREADY_REPORTED', 'Unable to start has already been reported for this visit');
    }

    if (!isEmployeeAppUnableToStartReasonCode(dto.reasonCode)) {
      validationError(
        `reasonCode must be one of: ${VISIT_CARE_NOT_DELIVERED_REASON_CODES.join(', ')}`,
      );
    }
    if (!dto.notes?.trim()) {
      validationError('notes are required');
    }

    const replay = await this.findIdempotentReplay(jobId, dto.idempotencyKey);
    if (replay) return { data: replay };

    const now = new Date();
    const attemptedAt = parseOccurredAt(dto.attemptedAt, now);
    // Before clock-in the carer was there only at the attempt: start and end are that moment, so no
    // care time is recorded (pay and billing rules are unchanged, D1).
    const actualStart = isCheckedIn
      ? (myAllocation?.actualStartDateTime ??
        visit.actualStartDateTime ??
        parseOccurredAt(checkedInAtOf(ctx.checkIn), attemptedAt))
      : attemptedAt;
    const actualEnd = !isCheckedIn
      ? attemptedAt
      : attemptedAt.getTime() > actualStart.getTime()
        ? attemptedAt
        : now;
    const notes = dto.notes.trim();
    const reasonLabel =
      employeeAppUnableToStartReasonLabel(dto.reasonCode) ?? dto.reasonCode;

    // Carer attended (checked in) but care was not delivered: stored as NOT_DELIVERED (D1).
    await this.housekeeping.completeJob('', jobId, {
      status: LocalVisitStatus.NOT_DELIVERED,
      notDeliveredByEmployeeId: employeeId,
      notes: `[Unable to start: ${dto.reasonCode}] ${notes}`.trim(),
      actualStartDateTime: actualStart.toISOString(),
      actualEndDateTime: actualEnd.toISOString(),
      careNotDelivered: true,
      careNotDeliveredReasonCode: dto.reasonCode,
      careNotDeliveredNotes: notes,
    });

    if (!isCheckedIn) {
      await this.attendance.recordEvent({
        scheduledJobId: jobId,
        scheduledVisitId: visit.id,
        jobAllocationId: myAllocation?.id ?? null,
        employeeId,
        eventType: VisitAttendanceEventType.ARRIVAL_ATTEMPT,
        verificationMethod:
          dto.latitude != null && dto.longitude != null
            ? VisitAttendanceVerificationMethod.MOBILE_GPS
            : VisitAttendanceVerificationMethod.MOBILE_MANUAL,
        occurredAt: attemptedAt,
        deviceCapturedAt: attemptedAt,
        clientEventId: dto.idempotencyKey,
        latitude: dto.latitude ?? null,
        longitude: dto.longitude ?? null,
        accuracyMeters: dto.accuracyMeters ?? null,
        outsideGeofence: arrivalGeofence ? !arrivalGeofence.withinArea : false,
        distanceMeters: arrivalGeofence?.distanceMeters ?? null,
        notes: `UNABLE_TO_START:${dto.reasonCode}`,
      });
    }

    // OB2's rule: the carer is told the office knows only when the alert was raised.
    let officeNotified = false;
    try {
      const alert = await this.ecmExceptions.raiseUnableToStart({
        scheduledJobId: jobId,
        employeeId,
        reasonCode: dto.reasonCode,
        reasonLabel,
        notes,
        beforeClockIn: !isCheckedIn,
      });
      officeNotified = Boolean(alert?.id);
    } catch (err) {
      this.logger.error(`Unable-to-start alert for visit ${jobId} failed: ${String(err)}`);
    }

    const auditRecordId = newAuditRecordId();
    const refreshed = await this.loadJobForEmployee(employeeId, jobId).catch(() => ctx);
    const response = {
      jobId,
      status: 'unable_to_start',
      recordedAt: now.toISOString(),
      auditRecordId,
      reasonCode: dto.reasonCode,
      notes,
      visitStatus: refreshed.primaryVisit.status,
      checkedIn: isCheckedIn,
      officeNotified,
    };

    await this.mergeEmployeeAppMeta(jobId, (ea) => ({
      ...ea,
      unableToStart: {
        reasonCode: dto.reasonCode,
        reasonLabel,
        notes,
        attemptedAt: attemptedAt.toISOString(),
        employeeId,
        recordedAt: now.toISOString(),
        auditRecordId,
        officeNotified,
        // RC1: false when reported before clock-in (an arrival attempt).
        isCheckedIn,
      },
      checkOut: {
        ...(typeof ea.checkOut === 'object' && ea.checkOut
          ? (ea.checkOut as Record<string, unknown>)
          : {}),
        completedAt: actualEnd.toISOString(),
        deviceRecordedAt: attemptedAt.toISOString(),
        employeeId,
        status: LocalVisitStatus.NOT_DELIVERED,
        careNotDelivered: true,
        unableToStart: true,
      },
      idempotency: {
        ...((ea.idempotency as Record<string, unknown>) ?? {}),
        [dto.idempotencyKey]: response,
      },
    }));

    await this.visitTimeline.upsertEvent({
      scheduledJobId: jobId,
      scheduledVisitId: visit.id,
      eventType: 'concern',
      sourceType: 'complete',
      sourceId: 'unable_to_start',
      title: 'Unable to start visit',
      detail: `${reasonLabel}: ${notes}`,
      tone: dto.reasonCode === 'UNSAFE_SITUATION' || dto.reasonCode === 'CLIENT_DECEASED'
        ? 'danger'
        : 'warning',
      occurredAt: attemptedAt,
      logEntryId: auditRecordId,
      createdByEmployeeId: employeeId,
      writeIdempotencyKey: dto.idempotencyKey,
    });

    // completeJob already evaluated the visit once (RC1: no second evaluation).
    return { data: response };
  }

  /** OB-V4: OBS_GLUCOSE_TIMING (default required): before food, after food, fasting or random. */
  private async assertGlucoseTiming(
    serviceUserId: string,
    typeCode: string,
    payload: Record<string, unknown>,
  ) {
    if (typeCode.toUpperCase() !== 'BLOOD_SUGAR') return;
    const rule = this.carePolicies
      ? await this.carePolicies.value<string>('OBS_GLUCOSE_TIMING', { serviceUserId })
      : 'REQUIRED';
    if (rule !== 'REQUIRED') return;
    const timing = typeof payload.timing === 'string' ? payload.timing.trim() : '';
    if (!timing) {
      validationError('Choose the timing: before food, after food, fasting or random.');
    }
  }

  /** MD8: the carer's login (portal account user), so their writes are not shown as "System". */
  private async carerUserId(employeeId: string): Promise<string | null> {
    const account = await this.prisma.employeePortalAccount
      .findUnique({ where: { employeeId }, select: { userId: true } })
      .catch(() => null);
    return account?.userId ?? null;
  }

  /** MD4 / MD5: the office's dose-time and review rules for this client. */
  private async medicineTimingPolicy(serviceUserId: string) {
    if (!this.carePolicies) {
      return {
        timeRule: 'WITHIN_VISIT',
        maxMinutesBeforeClockIn: DEFAULT_MED_MAX_MINUTES_BEFORE_CLOCK_IN,
        review: 'REVIEW',
      };
    }
    const scope = { serviceUserId };
    return {
      timeRule: await this.carePolicies.value<string>('MED_DOSE_TIME_RULE', scope),
      maxMinutesBeforeClockIn: await this.carePolicies.value<number>('MED_DOSE_MAX_MINUTES_BEFORE_CLOCK_IN'),
      review: await this.carePolicies.value<string>('MED_TIMING_REVIEW', scope),
    };
  }

  /**
   * LS1 (run 31): when the start needs a reason (late or early arrival) and this carer gave none at
   * clock-in, the clock-out must carry one (arrivalReasonCode), checked against the same office
   * catalogue as clock-in. Returns it to store, or null when nothing is needed.
   */
  private async arrivalReasonAtClockOut(
    metadata: Prisma.JsonValue | undefined,
    employeeId: string,
    dto: EmployeeAppVisitCompleteDto,
    timing: { durationExceptions: string[]; timingStatus: string; requiresReason: boolean } | null,
  ): Promise<{ code: string | null; notes: string | null; side: 'early' | 'late' } | null> {
    if (!timing?.requiresReason) return null;
    const start = timingReasonSides(timing as Parameters<typeof timingReasonSides>[0]).find((r) => r.part === 'START');
    if (!start || this.checkInReasonOnFile(metadata, employeeId)) return null;
    const code = dto.arrivalReasonCode?.trim() || null;
    const notes = dto.arrivalReasonNotes?.trim() || null;
    if (!code && !notes) {
      throw new ConflictException({
        code: 'TIMING_REASON_REQUIRED',
        message:
          start.side === 'late'
            ? 'You arrived late and no reason was given at clock-in. Choose a reason for the late arrival.'
            : 'You arrived early and no reason was given at clock-in. Choose a reason for the early arrival.',
        part: 'START',
        side: start.side,
      });
    }
    const accepted = await this.assertArrivalReasonForKind(
      start.side === 'late' ? VisitClockInArrivalKind.LATE : VisitClockInArrivalKind.EARLY,
      code,
      notes,
    );
    return { code: accepted, notes, side: start.side };
  }

  /** LS1: the arrival reason given at clock-out is stored where clock-in keeps it (ECM reads it there). */
  private async storeArrivalReasonGivenAtClockOut(
    jobId: string,
    employeeId: string,
    reason: { code: string | null; notes: string | null; side: 'early' | 'late' },
  ) {
    const job = await this.prisma.scheduledJob.findUnique({ where: { id: jobId }, select: { metadata: true } });
    const meta = this.parseMetadata(job?.metadata);
    const ea = typeof meta.employeeApp === 'object' && meta.employeeApp ? (meta.employeeApp as Record<string, unknown>) : {};
    const checkIns = typeof ea.checkIns === 'object' && ea.checkIns ? (ea.checkIns as Record<string, unknown>) : {};
    const mine = typeof checkIns[employeeId] === 'object' && checkIns[employeeId] ? (checkIns[employeeId] as Record<string, unknown>) : {};
    const nextMine = {
      ...mine,
      timingStatus: mine.timingStatus ?? reason.side,
      timingExceptionReasonCode: reason.code,
      timingExceptionNotes: reason.notes,
      reasonGivenAtClockOut: true,
    };
    await this.prisma.scheduledJob.update({
      where: { id: jobId },
      data: {
        metadata: {
          ...meta,
          employeeApp: { ...ea, checkIns: { ...checkIns, [employeeId]: nextMine } },
        } as Prisma.InputJsonValue,
      },
    });
  }

  /** RT10: a finish the carer gives must be after their clock-in (any age; VW-02 flags late ones). */
  private assertEndAfterClockIn(
    ctx: { job: VisitJobRow; primaryVisit: VisitJobRow['visits'][number]; timeZone: string },
    employeeId: string,
    actualEndDateTime: string | undefined,
  ) {
    if (!actualEndDateTime) return;
    const end = new Date(actualEndDateTime);
    if (Number.isNaN(end.getTime())) return;
    const mine = ctx.job.allocations.find((a) => a.employeeId === employeeId);
    const start = mine?.actualStartDateTime ?? ctx.primaryVisit.actualStartDateTime ?? null;
    if (start && end.getTime() <= start.getTime()) {
      contractError(
        'END_BEFORE_CLOCK_IN',
        `The finish time must be after you clocked in (${formatHmInTimeZone(start, ctx.timeZone)}).`,
      );
    }
  }

  /** RT8: the arrival reason this carer gave at check-in, if any. */
  private checkInReasonOnFile(metadata: Prisma.JsonValue | undefined, employeeId: string): string | null {
    const meta = this.parseMetadata(metadata);
    const ea = typeof meta.employeeApp === 'object' && meta.employeeApp ? (meta.employeeApp as Record<string, unknown>) : {};
    const checkIns = typeof ea.checkIns === 'object' && ea.checkIns ? (ea.checkIns as Record<string, unknown>) : {};
    const mine =
      (typeof checkIns[employeeId] === 'object' && checkIns[employeeId]
        ? (checkIns[employeeId] as Record<string, unknown>)
        : null) ??
      (typeof ea.checkIn === 'object' && ea.checkIn ? (ea.checkIn as Record<string, unknown>) : null);
    const code = typeof mine?.timingExceptionReasonCode === 'string' ? mine.timingExceptionReasonCode.trim() : '';
    // LS1-D: with no office list the arrival reason is notes only (no code); that is still a reason.
    const notes = typeof mine?.timingExceptionNotes === 'string' ? mine.timingExceptionNotes.trim() : '';
    return code || notes || null;
  }

  /**
   * RT8 (run 28): the app's check before clock-out. Same rule as the clock-out itself: whether this end
   * time needs a reason, why, and the reasons to offer (the office's catalogue for that direction).
   */
  async clockOutTimingCheck(employeeId: string, jobId: string, actualEndDateTime?: string, partial = false) {
    const ctx = await this.loadJobForEmployee(employeeId, jobId);
    const mine = ctx.job.allocations.find((a) => a.employeeId === employeeId);
    const start = mine?.actualStartDateTime ?? ctx.primaryVisit.actualStartDateTime ?? null;
    if (!start) contractError('NOT_CLOCKED_IN', 'Clock in to this visit first.');
    // RT10: the same end /complete uses (VW-02): the carer's time, refused when in the future or
    // not after clock-in, and never later than now.
    const now = new Date();
    const asked = actualEndDateTime ? new Date(actualEndDateTime) : now;
    if (Number.isNaN(asked.getTime())) validationError('actualEndDateTime must be an ISO date-time');
    if (asked.getTime() > now.getTime() + 2 * 60_000) {
      validationError('The finish time cannot be in the future.');
    }
    this.assertEndAfterClockIn(ctx, employeeId, asked.toISOString());
    const end = asked.getTime() > now.getTime() ? now : asked;
    const timing = await this.housekeeping.previewClockOutTiming(jobId, start, end, partial);
    const startReason = this.checkInReasonOnFile(ctx.job.metadata, employeeId);
    const kind = timing.durationExceptions.some((c) => c === 'EARLY_END' || c === 'ACTUAL_SHORT_VISIT')
      ? VisitClockInArrivalKind.EARLY
      : timing.durationExceptions.includes('OVERRUN')
        ? VisitClockInArrivalKind.LATE
        : null;
    const catalogue = kind
      ? await this.prisma.visitClockOutEndReasonCatalog.findMany({
          where: { isActive: true, kind },
          select: { label: true, requiresNotes: true },
        })
      : [];
    const arrivalCatalogues = await this.getClockInArrivalReasons();
    return {
      data: {
        ...timing,
        actualStartDateTime: start.toISOString(),
        actualEndDateTime: end.toISOString(),
        // EARLY / LATE: the reason is for the end; null with requiresReason: the check-in reason covers it.
        endReasonKind: kind,
        endReasons: catalogue,
        notesRequiredWithoutCatalogue: Boolean(kind) && catalogue.length === 0,
        // RT8: the side and part the reason is for, and whether the check-in reason already covers a
        // start-only exception (if not, the carer is asked for one at clock-out).
        reasonFor: timingReasonSide(timing),
        // LS1: every part that needs a reason (end first). A START entry with no checkInReasonOnFile
        // means: ask why they arrived late/early and send it as arrivalReasonCode.
        reasonsFor: timing.requiresReason ? timingReasonSides(timing) : [],
        checkInReasonOnFile: startReason,
        arrivalReasonNeeded: timing.requiresReason && !startReason && timingReasonSides(timing).some((r) => r.part === 'START'),
        ...arrivalCatalogues,
        // LS1: one entry per section the carer must answer now, with its reasons and the field to
        // send it in. A START already explained at clock-in is left out.
        reasonsNeeded: (timing.requiresReason ? timingReasonSides(timing) : [])
          .filter((r) => r.part === 'END' || !startReason)
          .map((r) => {
            const list =
              r.part === 'END'
                ? catalogue
                : r.side === 'late'
                  ? arrivalCatalogues.lateArrivalReasons
                  : arrivalCatalogues.earlyArrivalReasons;
            const reasons = list.map((x) => ({ code: x.label, label: x.label, requiresNotes: x.requiresNotes }));
            return {
              part: r.part,
              side: r.side,
              kind: r.side === 'late' ? VisitClockInArrivalKind.LATE : VisitClockInArrivalKind.EARLY,
              sendAs:
                r.part === 'END'
                  ? { code: 'timingExceptionReasonCode', notes: 'timingExceptionNotes' }
                  : { code: 'arrivalReasonCode', notes: 'arrivalReasonNotes' },
              reasons,
              notesRequiredWithoutCatalogue: reasons.length === 0,
            };
          }),
      },
    };
  }

  /** X22: MEDICATION_PROMPT_TASK for this client (default: complete it from the MAR). */
  private async medicationPromptTask(serviceUserId: string): Promise<string> {
    if (!this.carePolicies) return 'AUTO_FROM_MAR';
    return this.carePolicies.value<string>(MEDICATION_PROMPT_TASK_KEY, { serviceUserId });
  }

  /** RT6: MED_FULLY_MET_DOSES for this client (default "every dose given"). */
  private async medFullyMetDoses(serviceUserId: string): Promise<string> {
    if (!this.carePolicies) return 'GIVEN';
    return this.carePolicies.value<string>('MED_FULLY_MET_DOSES', { serviceUserId });
  }

  /** MD9: PRN_LIMIT_RULE for this client (default "Block"). */
  private async prnLimitRule(serviceUserId: string): Promise<string> {
    if (!this.carePolicies) return 'BLOCK';
    return this.carePolicies.value<string>('PRN_LIMIT_RULE', { serviceUserId });
  }

  /** What the app needs to ask before saving a dose (MD4, JRY-79). */
  private async medicineSettingsForApp(serviceUserId: string) {
    const policy = await this.medicineTimingPolicy(serviceUserId);
    const mar = parseMarSettings(
      await this.prisma.organisationGeneralSettings.findFirst({ select: MAR_SETTINGS_SELECT }),
    );
    return {
      doseTimeRule: policy.timeRule,
      maxMinutesBeforeClockIn: policy.maxMinutesBeforeClockIn,
      requireCheckIn: mar.requireCheckIn,
      doseWindowMode: mar.windowMode,
      doseWindowMinutes: mar.windowMinutes,
      timingReasonMinLength: MAR_CORRECTION_REASON_MIN_LENGTH,
      // MD9: "BLOCK" or "ALLOW_WITH_REASON" for a PRN dose too soon or over the daily maximum.
      prnLimitRule: await this.prnLimitRule(serviceUserId),
      prnOverrideReasonMinLength: PRN_OVERRIDE_REASON_MIN_LENGTH,
      // RT6: "GIVEN" or "RECORDED": what Fully met needs from the doses due on the visit.
      fullyMetDoses: await this.medFullyMetDoses(serviceUserId),
    };
  }

  /** RC1 / D2: ALLOW, AT_ADDRESS or CLOCK_IN_FIRST for this visit's client and branch. */
  private async unableToStartBeforeClockIn(ctx: {
    job: { serviceUserId: string };
  }): Promise<string> {
    if (!this.carePolicies) return 'ALLOW';
    return this.carePolicies.value<string>('UNABLE_TO_START_BEFORE_CLOCK_IN', {
      serviceUserId: ctx.job.serviceUserId,
    });
  }

  /**
   * Mark a co-carer as arrived/left for two-person task UI sync.
   * Independent of ECM check-in; does not block lead task writes.
   * Auth: caller must be allocated to the job; target must also be an active co-carer.
   */
  async setCoCarerPresence(
    employeeId: string,
    jobId: string,
    targetEmployeeId: string,
    dto: EmployeeAppCoCarerPresenceDto,
  ) {
    const ctx = await this.loadJobForEmployee(employeeId, jobId);
    if (!isMultiCarerVisit(ctx.job.requiredCarers, ctx.job.allocations)) {
      throw new BadRequestException(
        'Partner presence is only available on double-up (multi-carer) visits',
      );
    }

    const target = ctx.job.allocations.find(
      (a) => a.employeeId === targetEmployeeId && ACTIVE_ALLOCATION.includes(a.status),
    );
    if (!target) {
      throw new NotFoundException('Co-carer is not allocated to this visit');
    }

    const visit = ctx.primaryVisit;
    if (
      visit.status === ScheduledVisitStatus.COMPLETED ||
      visit.status === ScheduledVisitStatus.NOT_DELIVERED ||
      visit.status === ScheduledVisitStatus.PARTIALLY_COMPLETED ||
      visit.status === ScheduledVisitStatus.CANCELLED ||
      visit.status === ScheduledVisitStatus.CALLED_OFF ||
      visit.status === ScheduledVisitStatus.MISSED
    ) {
      contractError('VISIT_COMPLETED', 'Visit is already closed');
    }

    const previousMeta = this.parseMetadata(ctx.job.metadata);
    const previousEa =
      typeof previousMeta.employeeApp === 'object' && previousMeta.employeeApp
        ? (previousMeta.employeeApp as Record<string, unknown>)
        : {};
    const presenceMap = readCoCarerPresenceMap(previousEa);
    const existing = presenceMap[targetEmployeeId];
    if (
      existing?.updatedAt &&
      dto.idempotencyKey &&
      previousEa.coCarerPresenceIdempotency &&
      typeof previousEa.coCarerPresenceIdempotency === 'object' &&
      (previousEa.coCarerPresenceIdempotency as Record<string, unknown>)[
        `${targetEmployeeId}:${dto.idempotencyKey}`
      ]
    ) {
      const geofenceSettings = await this.loadGeofenceSettings();
      const progress = await this.resolveProgress(ctx);
      return {
        data: {
          message: 'Presence already recorded',
          jobId,
          employeeId: targetEmployeeId,
          present: existing.present,
          arrivedAt: existing.arrivedAt ?? null,
          leftAt: existing.leftAt ?? null,
          shell: await this.buildShell(ctx, progress, undefined, employeeId, geofenceSettings),
        },
      };
    }

    const at = parseOccurredAt(dto.at, new Date());
    const atIso = at.toISOString();
    const next: CoCarerPresenceRecord = {
      present: dto.present,
      arrivedAt: dto.present ? atIso : existing?.arrivedAt ?? null,
      leftAt: dto.present ? null : atIso,
      markedByEmployeeId: employeeId,
      updatedAt: new Date().toISOString(),
    };
    const idempotency =
      typeof previousEa.coCarerPresenceIdempotency === 'object' &&
      previousEa.coCarerPresenceIdempotency
        ? { ...(previousEa.coCarerPresenceIdempotency as Record<string, unknown>) }
        : {};
    idempotency[`${targetEmployeeId}:${dto.idempotencyKey}`] = next.updatedAt;

    await this.prisma.scheduledJob.update({
      where: { id: jobId },
      data: {
        metadata: {
          ...previousMeta,
          employeeApp: {
            ...previousEa,
            coCarerPresence: { ...presenceMap, [targetEmployeeId]: next },
            coCarerPresenceIdempotency: idempotency,
          },
        } as Prisma.InputJsonValue,
      },
    });

    await this.visitTimeline.upsertEvent({
      scheduledJobId: jobId,
      scheduledVisitId: visit.id,
      eventType: 'presence',
      sourceType: 'presence',
      sourceId: `presence:${targetEmployeeId}:${dto.idempotencyKey}`,
      title: dto.present ? 'Co-carer marked arrived' : 'Co-carer marked left',
      detail: dto.notes?.trim() || null,
      tone: 'primary',
      occurredAt: at,
      createdByEmployeeId: employeeId,
      writeIdempotencyKey: dto.idempotencyKey,
    });

    const refreshed = await this.loadJobForEmployee(employeeId, jobId);
    const progress = await this.resolveProgress(refreshed);
    const geofenceSettings = await this.loadGeofenceSettings();
    return {
      data: {
        message: dto.present ? 'Co-carer marked arrived' : 'Co-carer marked left',
        jobId,
        employeeId: targetEmployeeId,
        present: next.present,
        arrivedAt: next.arrivedAt ?? null,
        leftAt: next.leftAt ?? null,
        shell: await this.buildShell(refreshed, progress, undefined, employeeId, geofenceSettings),
      },
    };
  }

  private buildUnableToStartPayload(
    ctx: Awaited<ReturnType<typeof this.loadJobForEmployee>>,
    employeeId: string | undefined,
    beforeClockIn: string,
  ) {
    const visit = ctx.primaryVisit;
    const myAllocation = employeeId
      ? ctx.job.allocations.find((a) => a.employeeId === employeeId)
      : null;
    const multi = isMultiCarerVisit(ctx.job.requiredCarers, ctx.job.allocations);
    const isCheckedIn = multi
      ? Boolean(myAllocation?.actualStartDateTime) ||
        Boolean(visit.actualStartDateTime) ||
        Boolean(ctx.checkIn)
      : Boolean(visit.actualStartDateTime) ||
        visit.status === ScheduledVisitStatus.STARTED ||
        Boolean(ctx.checkIn);
    const visitClosed =
      visit.status === ScheduledVisitStatus.COMPLETED ||
      visit.status === ScheduledVisitStatus.NOT_DELIVERED ||
      visit.status === ScheduledVisitStatus.PARTIALLY_COMPLETED ||
      visit.status === ScheduledVisitStatus.CANCELLED ||
      visit.status === ScheduledVisitStatus.CALLED_OFF ||
      visit.status === ScheduledVisitStatus.MISSED;
    const block = buildUnableToStartBlock({
      isCheckedIn,
      visitClosed,
      existing: this.resolveUnableToStartSummary(ctx),
      beforeClockIn,
    });
    // Support carers never report unable-to-start on double-up.
    if (
      employeeId &&
      !isLeadCarerOnVisit(employeeId, ctx.job.requiredCarers, ctx.job.allocations)
    ) {
      return { ...block, canReport: false, leadOnly: true };
    }
    return block;
  }

  private resolveUnableToStartSummary(
    ctx: Awaited<ReturnType<typeof this.loadJobForEmployee>>,
  ): UnableToStartSummary | null {
    const ea = ctx.employeeAppMeta;
    const stored =
      typeof ea.unableToStart === 'object' && ea.unableToStart
        ? (ea.unableToStart as Record<string, unknown>)
        : null;
    if (stored?.reasonCode) {
      const code = String(stored.reasonCode);
      return {
        reasonCode: code,
        reasonLabel:
          String(stored.reasonLabel ?? '') ||
          employeeAppUnableToStartReasonLabel(code) ||
          code,
        notes: stored.notes != null ? String(stored.notes) : null,
        recordedAt: String(stored.recordedAt ?? ''),
        attemptedAt: stored.attemptedAt != null ? String(stored.attemptedAt) : null,
        auditRecordId: stored.auditRecordId != null ? String(stored.auditRecordId) : null,
      };
    }

    // Status + typed visit columns first, pre-D1 metadata as fallback.
    const notDelivered = resolveCareNotDelivered({
      jobStatus: ctx.job.status,
      visitStatus: ctx.primaryVisit.status,
      notDeliveredReasonCode: ctx.primaryVisit.notDeliveredReasonCode,
      notDeliveredNotes: ctx.primaryVisit.notDeliveredNotes,
      metadata: ctx.job.metadata,
    });
    if (notDelivered?.reasonCode) {
      const code = notDelivered.reasonCode;
      return {
        reasonCode: code,
        reasonLabel:
          employeeAppUnableToStartReasonLabel(code) || notDelivered.reasonLabel || code,
        notes: notDelivered.notes,
        recordedAt:
          ctx.primaryVisit.actualEndDateTime?.toISOString() ?? new Date().toISOString(),
      };
    }
    return null;
  }

  async saveTask(
    employeeId: string,
    jobId: string,
    taskId: string,
    dto: EmployeeAppSaveTaskDto,
  ) {
    await this.assertOperationsUnlocked(employeeId, jobId);
    const saveCtx = await this.loadJobForEmployee(employeeId, jobId);
    this.assertLeadMayWriteCareRecord(employeeId, saveCtx);
    const outcome = dto.outcome.toUpperCase();
    if (!['COMPLETED', 'PARTIAL', 'DECLINED'].includes(outcome)) {
      validationError('outcome must be COMPLETED, PARTIAL, or DECLINED');
    }
    // TK7: what a partial or declined task needs, as the office set it (D22).
    const outcomePolicy = await this.housekeeping.taskOutcomePolicyFor(saveCtx.job.serviceUserId);
    const reasonCheck = evaluateTaskOutcomeReason({
      outcome,
      reasonCode: dto.outcomeReasonCode,
      notes: dto.notes,
      reasons: outcomePolicy.reasons,
      requires: outcomePolicy.requires,
    });
    if (reasonCheck.error) validationError(reasonCheck.error);
    const outcomeReasonCode = reasonCheck.reasonCode ?? undefined;

    const replay = await this.findIdempotentReplay(jobId, dto.idempotencyKey);
    if (replay) return { data: replay };

    const raw = await this.housekeeping.getVisitJobTasks('', jobId);
    const tasks = (raw.data.tasks as Array<Record<string, unknown>>) ?? [];
    const match = tasks.find(
      (t) =>
        String(t.assignmentId ?? '') === taskId ||
        String(t.taskCatalogueTaskId ?? '') === taskId ||
        String(t.assignmentId ?? t.taskCatalogueTaskId ?? '') === taskId,
    );
    if (!match) throw new NotFoundException(`Task ${taskId} not found on this visit`);

    const isFullyCompleted = outcome === 'COMPLETED';
    // Carer addressed the task (progress). PARTIAL / DECLINED count toward tasksDone.
    const isAddressed = outcome === 'COMPLETED' || outcome === 'PARTIAL' || outcome === 'DECLINED';
    const notesParts = [
      outcome !== 'COMPLETED' ? `Outcome: ${outcome}` : null,
      outcomeReasonCode ? `Reason: ${outcomeReasonCode}` : null,
      dto.notes?.trim() || null,
      dto.checklist?.length
        ? `Checklist: ${dto.checklist.map((c) => `${c.label ?? c.itemId}=${c.checked}`).join(', ')}`
        : null,
    ].filter(Boolean);

    const completionInput =
      match.completionInput && typeof match.completionInput === 'object'
        ? (match.completionInput as { inputMode?: string })
        : null;
    const inputMode = completionInput?.inputMode ?? 'tick';
    const needsRecordedValue = inputMode === 'value' || inputMode === 'value_and_note';

    let recordedValue: string | undefined =
      dto.recordedValue?.trim() ||
      (dto.value != null && String(dto.value).trim() !== '' ? String(dto.value).trim() : undefined);

    // Mobile often puts the reading in `notes` (e.g. "5 mmol/L") for value-input tasks.
    if (!recordedValue && isFullyCompleted && needsRecordedValue && dto.notes?.trim()) {
      recordedValue = dto.notes.trim();
    }

    if (outcome === 'PARTIAL') recordedValue = recordedValue || 'PARTIAL';
    if (outcome === 'DECLINED') recordedValue = recordedValue || 'DECLINED';

    if (isFullyCompleted && needsRecordedValue && !recordedValue) {
      validationError('recordedValue (or notes with the reading) is required for this task');
    }

    // TK8: task-level consent, when the office asks for it on consent-flagged tasks.
    const consentCheck = evaluateTaskConsent({
      consentMode: outcomePolicy.consentMode,
      consentRequired: Boolean(match.consentRequired),
      outcome,
      consent: normalizeTaskConsent(dto.consent),
    });
    if (consentCheck.error) validationError(consentCheck.error);

    // TK3: a reading for an Obs-linked task (e.g. fluids) above the office's per-entry maximum.
    let entryMaxMark: Record<string, unknown> | null = null;
    if (isFullyCompleted) {
      const obsLink = resolveTaskObsLink({
        name: typeof match.name === 'string' ? match.name : '',
        groupCode: typeof match.groupCode === 'string' ? match.groupCode : null,
        flagsJson: match.flagsJson,
      });
      if (obsLink) {
        entryMaxMark = await this.checkObservationEntryMax({
          serviceUserId: saveCtx.job.serviceUserId,
          observationTypeCode: obsLink.observationTypeCode,
          payload: {},
          numericValue: parseObservationNumeric(recordedValue),
          confirmed: dto.confirmedOutOfRange === true,
        });
      }
    }

    await this.housekeeping.saveVisitJobTasks(
      '',
      jobId,
      {
        tasks: [
          {
            assignmentId: match.assignmentId ? String(match.assignmentId) : undefined,
            taskCatalogueTaskId: match.taskCatalogueTaskId
              ? String(match.taskCatalogueTaskId)
              : undefined,
            isExtra: Boolean(match.isExtra),
            isCompleted: isAddressed,
            notes: notesParts.join(' · ') || undefined,
            recordedValue,
            outcomeReasonCode,
            consent: consentCheck.consent ?? undefined,
          },
        ],
      },
      undefined,
      { pruneMissingExtras: false },
    );

    // Record the carer on this task only — never on tasks others completed
    // (office in admin, a previous lead).
    await this.stampTaskCompleter(jobId, employeeId, [
      {
        assignmentId: match.assignmentId ? String(match.assignmentId) : null,
        taskCatalogueTaskId: match.taskCatalogueTaskId ? String(match.taskCatalogueTaskId) : null,
      },
    ]);

    // Only fully completed clinical readings sync into Obs (not decline/partial).
    if (isFullyCompleted) {
      const ctx = await this.loadJobForEmployee(employeeId, jobId);
      await this.syncObservationFromCompletedTask({
        employeeId,
        jobId,
        serviceUserId: ctx.job.serviceUserId,
        visitId: ctx.primaryVisit.id,
        taskName: String(match.name ?? ''),
        groupCode: match.groupCode != null ? String(match.groupCode) : null,
        recordedValue: recordedValue ?? null,
        notes: notesParts.join(' · ') || null,
        payloadExtra: entryMaxMark,
      });
    }

    const now = new Date().toISOString();
    const auditRecordId = newAuditRecordId();
    const progress = await this.resolveProgress(await this.loadJobForEmployee(employeeId, jobId));
    const response = {
      taskId,
      auditRecordId,
      serverConfirmedAt: now,
      taskVersion: dto.taskVersion ?? null,
      syncStatus: 'confirmed',
      progress: this.buildProgress(
        progress,
        await this.resolveMedicationProgress(await this.loadJobForEmployee(employeeId, jobId)),
      ),
    };

    await this.mergeEmployeeAppMeta(jobId, (ea) => ({
      ...ea,
      idempotency: {
        ...((ea.idempotency as Record<string, unknown>) ?? {}),
        [dto.idempotencyKey]: response,
      },
    }));

    const taskTitle = String(match.name ?? 'Task').trim() || 'Task';
    const taskSourceId =
      (match.assignmentId != null ? String(match.assignmentId) : null) ||
      (match.taskCatalogueTaskId != null ? String(match.taskCatalogueTaskId) : null) ||
      taskId;
    await this.visitTimeline.upsertEvent({
      scheduledJobId: jobId,
      eventType: 'task',
      sourceType: 'task',
      sourceId: taskSourceId,
      title: taskTitle,
      detail: taskOutcomeTimelineDetail(outcome),
      tone: taskOutcomeTimelineTone(outcome),
      occurredAt: parseOccurredAt(dto.deviceRecordedAt, new Date(now)),
      createdByEmployeeId: employeeId,
      writeIdempotencyKey: dto.idempotencyKey,
    });

    return { data: response };
  }

  async recordMedicationAdministration(
    employeeId: string,
    jobId: string,
    medicationKey: string,
    dto: EmployeeAppMedicationAdminDto,
  ) {
    await this.assertOperationsUnlocked(employeeId, jobId);
    const ctx = await this.loadJobForEmployee(employeeId, jobId);
    this.assertLeadMayWriteCareRecord(employeeId, ctx);
    const replay = await this.findIdempotentReplay(jobId, dto.idempotencyKey);
    if (replay) return { data: replay };

    const { medId, doseKey } = parseMedicationAdministrationKey(medicationKey);
    if (!medId) validationError('Invalid medicationKey');

    const med = await this.prisma.serviceUserMedication.findFirst({
      where: {
        id: medId,
        serviceUserId: ctx.job.serviceUserId,
        deletedAt: null,
      },
      include: {
        route: { select: { name: true } },
        schedules: {
          where: { deletedAt: null, isActive: true },
          select: { id: true, dueTime: true },
          take: 5,
        },
        // The pack's admin rules can make a medicine time-critical (same rule as the MAR row).
        medicationPack: { select: { adminRules: true } },
      },
    });
    if (!med) throw new NotFoundException('Medication not found for this visit');
    const medTimeCritical = medicineIsTimeSensitive({
      timeCritical: med.timeCritical,
      adminRules: med.medicationPack?.adminRules,
    });

    const allergies = await this.loadAllergies(ctx.job.serviceUserId);
    // JRY-134: by drug class, not by text (a penicillin allergy flags Amoxicillin).
    const allergyHit = matchMedicationAllergies(med.medicationName, allergies).length > 0;
    if (allergyHit && !dto.allergyAcknowledged) {
      validationError('allergyAcknowledged is required when allergy warning applies');
    }
    if (!dto.identityConfirmed) {
      validationError('identityConfirmed must be true to record administration');
    }

    const mapped = mapMarOutcomeCode(dto.outcomeCode);
    // Outcomes and their reasons come from the governed MAR catalogue (Settings › Visit outcomes,
    // medication): an unknown code is refused, and an outcome that has catalogue reasons must give
    // one of them (JRY-80).
    const outcomeRow = await this.prisma.visitOutcomeCatalog.findFirst({
      where: {
        isActive: true,
        area: VisitOutcomeArea.MEDICATION,
        code: { equals: mapped.statusCode, mode: 'insensitive' },
      },
      select: {
        code: true,
        reasons: { where: { isActive: true }, select: { label: true, requiresNotes: true } },
      },
    });
    if (!outcomeRow) {
      const allowed = await this.prisma.visitOutcomeCatalog.findMany({
        where: { isActive: true, area: VisitOutcomeArea.MEDICATION },
        select: { code: true },
        orderBy: { sortOrder: 'asc' },
      });
      validationError(
        `Unknown MAR outcome "${dto.outcomeCode}". Use one of: ${allowed.map((o) => o.code).join(', ')}`,
      );
    }
    const reasonLabel = dto.reasonCode?.trim();
    const catalogReason = reasonLabel
      ? outcomeRow.reasons.find((r) => r.label.toLowerCase() === reasonLabel.toLowerCase())
      : undefined;
    if (outcomeRow.reasons.length > 0 && !catalogReason) {
      validationError(
        `A reason from the list is required for this outcome: ${outcomeRow.reasons.map((r) => r.label).join(' | ')}`,
      );
    }
    const catalogReasonRequiresNotes = catalogReason?.requiresNotes === true;
    assertMarCarerAdministrationFields({
      outcomeCode: mapped.statusCode,
      supportLevel: dto.supportLevel,
      notes: dto.notes,
      reasonCode: dto.reasonCode,
      catalogReasonRequiresNotes,
    });
    const prnTarget = parsePrnDoseKey(doseKey);
    const isPrn = prnTarget != null || med.medicationKind === MedicationKind.PRN;
    const doseHm = doseKey && doseKey !== 'dose' && !prnTarget ? formatHm(doseKey) : null;
    // MD2: a PRN dose given needs a real reason (office sets the minimum length).
    if (isPrn && mapped.status === MedicationAdministrationStatus.GIVEN) {
      const minLength = this.carePolicies
        ? await this.carePolicies.value<number>('PRN_REASON_MIN_LENGTH')
        : DEFAULT_PRN_REASON_MIN_LENGTH;
      const prnReason = dto.prnIndication?.trim() ?? '';
      if (prnReason.length < minLength) {
        contractError(
          'PRN_REASON_TOO_SHORT',
          `Say why the PRN dose was needed (at least ${minLength} characters).`,
        );
      }
    }
    const schedule =
      !isPrn && doseHm
        ? med.schedules.find((s) => formatHm(s.dueTime) === doseHm) ?? med.schedules[0]
        : med.schedules[0];

    const recordedAt = new Date(dto.deviceRecordedAt);
    if (Number.isNaN(recordedAt.getTime())) {
      validationError('deviceRecordedAt must be a valid ISO date-time');
    }

    // JRY-79: doses are recorded at the person's side, during the visit, near their due time.
    // Settings › Dom Care › Medication recording; office staff can record on a carer's behalf
    // from the MAR with a reason (the manager route).
    const marSettings = parseMarSettings(
      await this.prisma.organisationGeneralSettings.findFirst({ select: MAR_SETTINGS_SELECT }),
    );
    if (marSettings.requireCheckIn) {
      const myAllocation = ctx.job.allocations.find((a) => a.employeeId === employeeId);
      if (!myAllocation?.actualStartDateTime && !ctx.checkIn) {
        contractError('NOT_CHECKED_IN', 'Clock in to the visit before recording medication');
      }
    }
    // MD4: the time given (sent as deviceRecordedAt) must be real: never in the future, and not
    // before the carer clocked in unless MED_DOSE_TIME_RULE allows it (with a note).
    const medPolicy = await this.medicineTimingPolicy(ctx.job.serviceUserId);
    const prnLimitRule = isPrn ? await this.prnLimitRule(ctx.job.serviceUserId) : 'BLOCK';
    const carerAllocation = ctx.job.allocations.find((a) => a.employeeId === employeeId);
    const checkedInAt = checkedInAtOf(ctx.checkIn);
    const clockInAt =
      carerAllocation?.actualStartDateTime ??
      ctx.primaryVisit.actualStartDateTime ??
      (checkedInAt ? new Date(checkedInAt) : null);
    const timeCheck = checkDoseGivenTime({
      givenAt: recordedAt,
      now: new Date(),
      clockInAt,
      rule: medPolicy.timeRule,
      maxMinutesBeforeClockIn: medPolicy.maxMinutesBeforeClockIn,
      note: dto.notes,
      timeZone: ctx.timeZone,
    });
    if (!timeCheck.ok) contractError(timeCheck.code, timeCheck.message);
    // MD6: the dose's own slot time on the day nearest the visit (an overnight visit keeps its
    // 23:00 dose on the right day); PRN has no due time.
    const dueAt =
      !isPrn && schedule?.dueTime
        ? doseDueAt(ctx.primaryVisit.scheduledStartDateTime, formatHm(schedule.dueTime), ctx.timeZone)
        : null;
    const minutesFromDue =
      dueAt && !Number.isNaN(dueAt.getTime())
        ? Math.round((recordedAt.getTime() - dueAt.getTime()) / 60_000)
        : null;
    let timingExceptionReason: string | null = null;
    let outsideWindowMinutes: number | null = null;
    if (minutesFromDue != null && mapped.status === MedicationAdministrationStatus.GIVEN) {
      const window = marDoseWindowForMedicine(med, minutesFromDue, marSettings);
      if (window.outside && marSettings.windowMode !== 'OFF') {
        const when = `${Math.abs(minutesFromDue)} min ${minutesFromDue < 0 ? 'early' : 'late'} (window ±${window.toleranceMinutes} min)`;
        if (marSettings.windowMode === 'BLOCK') {
          contractError('MAR_OUTSIDE_DOSE_WINDOW', `This dose is ${when}. Ask the office to record it with a reason.`);
        }
        timingExceptionReason = dto.timingExceptionReason?.trim() || null;
        if (!timingExceptionReason || timingExceptionReason.length < MAR_CORRECTION_REASON_MIN_LENGTH) {
          throw new ConflictException({
            code: 'MAR_TIMING_REASON_REQUIRED',
            message: `This dose is ${when}. Give a reason of at least ${MAR_CORRECTION_REASON_MIN_LENGTH} characters; the office will be told.`,
            minutesFromDue,
            toleranceMinutes: window.toleranceMinutes,
          });
        }
        outsideWindowMinutes = minutesFromDue;
      }
    }
    const witness = resolveMedicationWitnessColumns(
      Boolean(med.isControlledMedication),
      dto,
      {
        given: mapped.status === MedicationAdministrationStatus.GIVEN,
        coCarers: this.coCarerWitnessOptions(employeeId, ctx),
      },
    );
    // MD4: one source of truth: the clock-face time is the given instant in the organisation's zone.
    const timeGiven = formatHmInTimeZone(recordedAt, ctx.timeZone);
    const roundRow = ctx.medicationRoundCode
      ? await this.prisma.medicationAdministrationRound.findFirst({
          where: { code: ctx.medicationRoundCode, deletedAt: null, isActive: true },
          select: { id: true },
        })
      : null;

    const doseFields = {
      medicationScheduleId: schedule?.id,
      roundId: roundRow?.id ?? null,
      administeredById: employeeId,
      actualDateTime: recordedAt,
      status: mapped.status,
      statusCode: mapped.statusCode,
      reason: dto.reasonCode ?? null,
      notes: dto.notes?.trim() || null,
      supportLevel: dto.supportLevel?.trim() || null,
      timeGiven,
      outcomeLabel: dto.outcomeLabel?.trim() || null,
      ...witness,
      prnReason: dto.prnIndication ?? null,
      prnOutcome: dto.prnEffectiveness ?? null,
      minutesFromDue,
      timingExceptionReason,
    };

    // The MAR is append-only (JRY-78). Every PRN dose given is its own record. A scheduled dose
    // has one current record per visit: saving the same outcome again changes nothing, and a
    // different outcome is a correction that needs a reason, creates a new record and marks the
    // old one superseded (it stays on file). Serialise per visit + medicine so two saves arriving
    // together cannot both become the current record.
    // MD8: the carer's login, so the activity log shows them rather than "System".
    const carerUserId = await this.carerUserId(employeeId);
    const { saved: created, previous, unchanged } = await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`mar-dose:${ctx.primaryVisit.id}:${med.id}`}))`;
      // MD3 on JRY-78: every PRN dose given is its own record ("prn", "prn:new"); "prn:<recordId>"
      // corrects that dose: a new record, with a reason, that supersedes it.
      const previous =
        isPrn && prnTarget?.kind !== 'record'
          ? null
          : await tx.medicationAdministrationEvent.findFirst({
              where: {
                ...visitDoseRecordWhere({
                  serviceUserId: ctx.job.serviceUserId,
                  visitId: ctx.primaryVisit.id,
                  medicationId: med.id,
                  isPrn,
                  schedule,
                }),
                ...(prnTarget?.kind === 'record' ? { id: prnTarget.recordId } : {}),
              },
              orderBy: { createdAt: 'desc' },
            });
      if (prnTarget?.kind === 'record' && !previous) {
        throw new NotFoundException('That PRN dose is not recorded on this visit');
      }
      if (previous && sameRecordedDose(previous, doseFields)) {
        return { saved: previous, previous: null, unchanged: true };
      }
      // JRY-145: a stopped, paused or cancelled medicine takes no new doses. A dose already
      // recorded on this visit can still be corrected.
      if (!previous && med.status !== MedicationRecordStatus.ACTIVE) {
        contractError(
          'MEDICATION_NOT_ACTIVE',
          `${med.medicationName} is ${med.status.toLowerCase()}; no new dose can be recorded. Contact the office if it was given.`,
        );
      }
      const correctionReason = previous ? requireMarCorrectionReason(dto.correctionReason) : null;
      // MD9 / M-6: the PRN minimum gap and 24-hour maximum, shared with office recording
      // (PRN_LIMIT_RULE: refused, or saved with a reason and marked so the office reviews it).
      // Every current PRN dose of this medicine in the 24 hours before this one counts, on any
      // visit (not the dose this one corrects, MD3).
      const overLimitFields =
        isPrn && mapped.status === MedicationAdministrationStatus.GIVEN
          ? await checkPrnDoseLimits(tx, {
              serviceUserId: ctx.job.serviceUserId,
              medication: med,
              at: recordedAt,
              excludeEventId: previous?.id ?? null,
              rule: prnLimitRule,
              overrideReason: dto.prnOverrideReason,
              timeZone: ctx.timeZone,
            })
          : { prnOverLimit: false, prnOverLimitDetail: null, prnOverrideReason: null };

      // MD4 / MD5: outside the window, before clock-in, or a carer's correction goes to the
      // medicines review queue when MED_TIMING_REVIEW says so.
      const timingNeedsReview =
        medPolicy.review === 'REVIEW' &&
        (outsideWindowMinutes != null || timeCheck.beforeClockIn || Boolean(previous));
      const saved = await tx.medicationAdministrationEvent.create({
        data: {
          ...doseFields,
          ...overLimitFields,
          givenBeforeClockIn: timeCheck.beforeClockIn,
          timingNeedsReview,
          serviceUserId: ctx.job.serviceUserId,
          serviceUserMedicationId: med.id,
          // The dose's own due time (JRY-79); PRN and unscheduled doses keep the visit start.
          ...(dueAt && !Number.isNaN(dueAt.getTime())
            ? marDueColumns(dayKeyInTimeZone(dueAt, ctx.timeZone), schedule?.dueTime?.trim(), ctx.timeZone)
            : { scheduledDateTime: ctx.primaryVisit.scheduledStartDateTime }),
          visitId: ctx.primaryVisit.id,
          isPrn,
          correctionReason,
          medicationNameSnapshot: med.medicationName,
          doseSnapshot: med.dose,
          strengthSnapshot: med.strength,
          routeNameSnapshot: med.route?.name ?? null,
        },
      });
      if (previous) await supersedeMarEvent(tx, previous.id, saved.id, new Date(), null);
      // Stock ledger (JRY-81): a given dose uses stock; a superseded given dose gives it back.
      if (previous?.status === MedicationAdministrationStatus.GIVEN) {
        await reverseDoseUsed(tx, {
          supersededEventId: previous.id,
          at: new Date(),
          reason: correctionReason ?? 'corrected',
          employeeId,
        });
      }
      if (saved.status === MedicationAdministrationStatus.GIVEN) {
        await recordDoseUsed(tx, {
          eventId: saved.id,
          medicationId: med.id,
          dose: saved.doseGiven ?? med.dose,
          at: recordedAt,
          employeeId,
        });
      }
      // Every MAR record is audited when it is written, with the record it replaces if any.
      await this.auditLogs.logAudit({
        tx,
        userId: carerUserId ?? undefined,
        module: AuditModule.MEDICATION,
        action: AuditAction.MEDICATION_ADMINISTERED,
        recordType: 'MedicationAdministrationEvent',
        recordId: saved.id,
        oldValues: previous ? auditSnapshot(previous) : {},
        newValues: auditSnapshot(saved),
        metadata: {
          serviceUserId: ctx.job.serviceUserId,
          scheduledJobId: jobId,
          employeeId,
          channel: 'employee_app',
          correction: Boolean(previous),
          supersedesEventId: previous?.id ?? null,
          correctionReason,
        },
      });
      return { saved, previous, unchanged: false };
    });

    // Tell the office about a new record, a correction that changed the outcome,
    // or a PRN dose over its limit.
    const newlyOverLimit = created.prnOverLimit && !previous?.prnOverLimit;
    if (
      !unchanged &&
      (!previous || previous.status !== created.status || newlyOverLimit || outsideWindowMinutes != null)
    ) {
      await this.medNotifications.notifyAdministrationEvent({
        eventId: created.id,
        serviceUserId: ctx.job.serviceUserId,
        medicationName: med.medicationName,
        status: mapped.status,
        controlled: Boolean(med.isControlledMedication),
        // MD9: an allowed override carries the carer's reason to the office.
        prnOverLimitDetail:
          created.prnOverLimitDetail && created.prnOverrideReason
            ? `${created.prnOverLimitDetail}. Reason given: ${created.prnOverrideReason}`
            : created.prnOverLimitDetail,
        occurredAt: recordedAt,
        actorEmployeeId: employeeId,
        isPrn,
        timeCritical: medTimeCritical,
        outsideWindowMinutes,
        timingExceptionReason,
        metadata: { medicationId: med.id, scheduledJobId: jobId },
      });
    }

    // Controlled-drug register (JRY-81): more given than the register shows received.
    if (!unchanged && med.isControlledMedication && created.status === MedicationAdministrationStatus.GIVEN) {
      const stock = await stockBalance(this.prisma, med.id);
      if (stock.balance != null && stock.balance < 0) {
        await this.medNotifications.notifyStockDiscrepancy({
          serviceUserId: ctx.job.serviceUserId,
          medicationId: med.id,
          medicationName: med.medicationName,
          balance: stock.balance,
        });
      }
    }

    // When the scheduled MAR round is fully recorded, close eMAR-linked visit tasks
    // (e.g. "Medication prompt") so Home + Details task progress stay aligned.
    await this.syncEmarLinkedTasksIfRoundComplete({
      employeeId,
      jobId,
      serviceUserId: ctx.job.serviceUserId,
      visitId: ctx.primaryVisit.id,
      visitStart: ctx.primaryVisit.scheduledStartDateTime,
      visitEnd:
        ctx.primaryVisit.scheduledEndDateTime ?? ctx.job.scheduledEndDateTime ?? null,
      timeZone: ctx.timeZone,
      medicationRoundCode: ctx.medicationRoundCode,
    });

    const auditRecordId = newAuditRecordId();
    const progress = await this.resolveProgress(ctx);
    const medProgress = await this.resolveMedicationProgress(ctx);
    const response = {
      administrationId: created.id,
      medicationKey,
      outcomeCode: dto.outcomeCode,
      serverConfirmedAt: new Date().toISOString(),
      auditRecordId,
      progress: this.buildProgress(progress, medProgress),
      /** MD4 / MD6 / JRY-79: when the dose was due and how the given time compares. */
      timing: {
        dueAt: dueAt?.toISOString() ?? null,
        timeGiven: created.timeGiven,
        minutesFromDue: created.minutesFromDue,
        outsideWindow: outsideWindowMinutes != null,
        timingExceptionReason: created.timingExceptionReason,
        givenBeforeClockIn: created.givenBeforeClockIn,
        needsReview: created.timingNeedsReview,
      },
      corrected: Boolean(previous),
    };

    await this.mergeEmployeeAppMeta(jobId, (ea) => ({
      ...ea,
      idempotency: {
        ...((ea.idempotency as Record<string, unknown>) ?? {}),
        [dto.idempotencyKey]: response,
      },
    }));

    const medTitle = [med.medicationName, med.dose].filter(Boolean).join(' · ');
    await this.visitTimeline.upsertEvent({
      scheduledJobId: jobId,
      scheduledVisitId: ctx.primaryVisit.id,
      eventType: 'medication',
      sourceType: 'medication',
      sourceId: created.id,
      title: medTitle || 'Medication',
      detail: [
        medicationOutcomeLabel(dto.outcomeLabel, mapped.status),
        medicationWitnessTimelineDetail(buildMedicationWitnessEcho(witness)),
      ]
        .filter(Boolean)
        .join(' · '),
      tone: medicationTimelineTone(mapped.status),
      occurredAt: parseOccurredAt(dto.deviceRecordedAt, recordedAt),
      createdByEmployeeId: employeeId,
      writeIdempotencyKey: dto.idempotencyKey,
    });

    return { data: response };
  }

  async createObservationContract(
    employeeId: string,
    jobId: string,
    dto: EmployeeAppObservationWriteDto,
  ) {
    await this.assertOperationsUnlocked(employeeId, jobId);
    // Legacy path: admin CreateServiceUserObservationDto shape
    if (dto.observationTypeCode && dto.recordedAt && !dto.typeCode && !dto.definitionId) {
      return this.createObservation(employeeId, jobId, dto as CreateServiceUserObservationDto);
    }

    // Support on a shared visit may record Obs-tab readings too; task-linked readings
    // come from the task flow, which only the lead can save.
    const ctx = await this.loadJobForEmployee(employeeId, jobId);
    if (dto.idempotencyKey) {
      const replay = await this.findIdempotentReplay(jobId, dto.idempotencyKey);
      if (replay) return { data: replay };
    }

    const rawType = dto.typeCode ?? dto.definitionId ?? dto.observationTypeCode ?? '';
    const typeCode = resolveObservationTypeCode(rawType);
    if (!typeCode) validationError('typeCode (or observationTypeCode) is required');
    if (!dto.outcome) validationError('outcome is required');
    if (dto.outcome === 'recorded' && dto.value == null && dto.numericValue == null) {
      validationError('value is required when outcome is recorded');
    }
    if (dto.outcome === 'unable' && !dto.unableReasonCode) {
      validationError('unableReasonCode is required when outcome is unable');
    }

    const type = await this.prisma.observationType.findFirst({
      where: { code: typeCode, isActive: true },
    });
    if (!type) throw new BadRequestException('Invalid observation type');

    const recordedAt = new Date(dto.deviceRecordedAt ?? dto.recordedAt ?? new Date().toISOString());
    if (Number.isNaN(recordedAt.getTime())) {
      validationError('deviceRecordedAt must be a valid ISO date-time');
    }
    let payloadRecord =
      dto.payload && typeof dto.payload === 'object' && !Array.isArray(dto.payload)
        ? (dto.payload as Record<string, unknown>)
        : {};
    const wellbeingScores = extractWellbeingScoresFromPayload(payloadRecord);
    let numericValue =
      dto.numericValue ??
      parseObservationNumeric(dto.value) ??
      parseObservationNumeric(dto.notes);
    if (type.code === 'NEWS2' && numericValue == null) {
      numericValue = calculateNews2Score(payloadRecord);
    }
    if (isFluidType(type.code) && dto.outcome === 'recorded') {
      // FL1: the app's single amount becomes fluidInMl (the contract the office chart reads).
      ({ payload: payloadRecord, numericValue } = normaliseFluidRecord(payloadRecord, numericValue));
    }
    if (dto.outcome === 'recorded' && shouldValidateEmployeeObservationPayload(type.code)) {
      validateObservationCreate(type.code, type.valueKind, {
        payload: payloadRecord,
        wellbeingScores,
        numericValue,
        notes: dto.notes,
      } as CreateServiceUserObservationDto);
    }

    if (dto.outcome === 'recorded') {
      // OB-V1: a reading that isn't possible is refused, not stored.
      await this.obsEscalation.assertReadingPossible({
        observationTypeId: type.id,
        typeCode: type.code,
        serviceUserId: ctx.job.serviceUserId,
        unit: dto.unit?.trim() || type.unitLabel,
        numericValue: numericValue ?? null,
        value: dto.value,
        secondaryValue: dto.secondaryValue,
        payload: payloadRecord,
      });
      // OB-V4: blood sugar timing, when the office requires it.
      await this.assertGlucoseTiming(ctx.job.serviceUserId, type.code, payloadRecord);
    }

    const unableReasonCode = dto.unableReasonCode?.trim() || null;
    const carerNotes = dto.notes?.trim() || null;
    // TK3: per-entry maximum ("are you sure?"), as the office set it.
    const entryMark =
      dto.outcome === 'recorded'
        ? await this.checkObservationEntryMax({
            serviceUserId: ctx.job.serviceUserId,
            observationTypeCode: type.code,
            payload: payloadRecord,
            numericValue,
            confirmed: dto.confirmedOutOfRange === true,
          })
        : null;

    const row = await this.prisma.serviceUserObservation.create({
      data: {
        serviceUserId: ctx.job.serviceUserId,
        observationTypeId: type.id,
        recordedAt,
        notes: carerNotes,
        numericValue,
        unit: dto.unit?.trim() ?? type.unitLabel ?? null,
        payload: {
          ...payloadRecord,
          definitionId: dto.definitionId ?? mobileTypeCode(type.code),
          outcome: dto.outcome,
          value: dto.value ?? numericValue ?? null,
          secondaryValue: dto.secondaryValue ?? null,
          unableReasonCode: dto.outcome === 'unable' ? unableReasonCode : null,
          // What the app thought (kept for audit). The server grades the reading itself
          // (RC15) and writes abnormal / critical below; the app flags never escalate.
          appAbnormal: dto.abnormal ?? false,
          appCritical: dto.critical ?? false,
          emergencyProtocolOpened: dto.emergencyProtocolOpened ?? false,
          escalationAction: dto.escalationAction ?? null,
          deviceRecordedAt: recordedAt.toISOString(),
          scheduledJobId: jobId,
          scheduledVisitId: ctx.primaryVisit.id,
          recordedByEmployeeId: employeeId,
          ...(entryMark ?? {}),
        } as Prisma.InputJsonValue,
        recordedByEmployeeId: employeeId,
      },
    });
    await this.persistWellbeingScores(row.id, wellbeingScores);

    const escalation = await this.obsEscalation.gradeAndEscalate({
      observationId: row.id,
      observationTypeId: type.id,
      typeCode: type.code,
      typeName: type.name,
      serviceUserId: ctx.job.serviceUserId,
      numericValue: numericValue ?? null,
      value: dto.value,
      secondaryValue: dto.secondaryValue,
      unit: row.unit,
      payload: payloadRecord,
      recorded: dto.outcome === 'recorded',
      scheduledJobId: jobId,
      employeeId,
    });

    // A reading completes the matching visit task only when the lead takes it —
    // tasks are the lead's on a shared visit; a support reading stays a reading.
    if (
      (dto.outcome === 'recorded' || dto.outcome === 'unable') &&
      isLeadCarerOnVisit(employeeId, ctx.job.requiredCarers, ctx.job.allocations)
    ) {
      await this.syncVisitTaskFromObservation({
        employeeId,
        jobId,
        serviceUserId: ctx.job.serviceUserId,
        medicationRoundCode: ctx.medicationRoundCode,
        visitStart: ctx.primaryVisit.scheduledStartDateTime,
        visitEnd: ctx.primaryVisit.scheduledEndDateTime ?? ctx.job.scheduledEndDateTime ?? null,
        timeZone: ctx.timeZone,
        observationTypeCode: type.code,
        valueLabel:
          numericValue != null
            ? String(numericValue)
            : dto.value != null
              ? String(dto.value)
              : null,
        notes: dto.notes ?? null,
      });
    }

    const auditRecordId = newAuditRecordId();
    const response = {
      observationId: row.id,
      definitionId: dto.definitionId ?? type.code.toLowerCase(),
      outcome: dto.outcome,
      serverConfirmedAt: new Date().toISOString(),
      auditRecordId,
      // Server grading (RC15), not the flags the app sent.
      abnormal: escalation.severity !== 'NORMAL',
      critical: escalation.severity === 'CRITICAL',
      severity: escalation.severity,
      escalation,
    };

    if (dto.idempotencyKey) {
      await this.mergeEmployeeAppMeta(jobId, (ea) => ({
        ...ea,
        idempotency: {
          ...((ea.idempotency as Record<string, unknown>) ?? {}),
          [dto.idempotencyKey!]: response,
        },
      }));
    }

    const valueSummary = observationTimelineDetail({
      typeCode: type.code,
      numericValue,
      unit: dto.unit ?? type.unitLabel,
      payload: payloadRecord,
      value: dto.value,
      outcome: dto.outcome,
      unableReasonCode: dto.unableReasonCode,
      abnormal: response.abnormal,
      critical: response.critical,
    });
    await this.visitTimeline.upsertEvent({
      scheduledJobId: jobId,
      scheduledVisitId: ctx.primaryVisit.id,
      eventType: 'observation',
      sourceType: 'observation',
      sourceId: row.id,
      title: type.name,
      detail: valueSummary,
      tone: observationTimelineTone({
        abnormal: response.abnormal,
        critical: response.critical,
      }),
      occurredAt: parseOccurredAt(dto.deviceRecordedAt ?? dto.recordedAt, new Date()),
      createdByEmployeeId: employeeId,
      writeIdempotencyKey: dto.idempotencyKey,
    });

    return { data: response };
  }

  async updateObservationContract(
    employeeId: string,
    jobId: string,
    observationId: string,
    dto: EmployeeAppObservationWriteDto,
  ) {
    await this.assertOperationsUnlocked(employeeId, jobId);
    const ctx = await this.loadJobForEmployee(employeeId, jobId);
    if (dto.idempotencyKey) {
      const replay = await this.findIdempotentReplay(jobId, dto.idempotencyKey);
      if (replay) return { data: replay };
    }

    const existing = await this.prisma.serviceUserObservation.findFirst({
      where: {
        id: observationId,
        serviceUserId: ctx.job.serviceUserId,
        deletedAt: null,
      },
      include: { observationType: true },
    });
    if (!existing) throw new NotFoundException('Observation not found');
    // A reading is changed only by the carer who took it. "Until clock-out" is
    // enforced in the app when the edit is made — not here, so an edit queued
    // offline before clock-out still syncs after the visit closes.
    if (existing.recordedByEmployeeId && existing.recordedByEmployeeId !== employeeId) {
      throw new ForbiddenException({
        code: 'NOT_RECORDER',
        message: 'Only the carer who recorded this reading can change it',
      });
    }
    // OB-C1: why the reading changed (OBS_CORRECTION_REASON, Required by default).
    const correctionReason = observationCorrectionReason(
      dto.correctionReason,
      await this.observationCorrectionReasonRequired(),
    );

    const prevPayload =
      existing.payload && typeof existing.payload === 'object' && !Array.isArray(existing.payload)
        ? (existing.payload as Record<string, unknown>)
        : {};

    const incomingPayload =
      dto.payload && typeof dto.payload === 'object' && !Array.isArray(dto.payload)
        ? (dto.payload as Record<string, unknown>)
        : {};
    const wellbeingScores = extractWellbeingScoresFromPayload({
      ...prevPayload,
      ...incomingPayload,
    });
    // FL4: "20099999 ml" is a number too; before, only a bare number updated numericValue, so the
    // stored number stayed at the first reading while the text changed.
    let numericValue: number | undefined =
      dto.numericValue ?? parseObservationNumeric(dto.value) ?? undefined;
    const merged: Record<string, unknown> = { ...prevPayload, ...incomingPayload };
    if (
      isFluidType(existing.observationType.code) &&
      (dto.outcome ?? prevPayload.outcome) === 'recorded'
    ) {
      // FL1: a new single amount replaces the old in/out unless the caller sent in/out itself.
      if (
        numericValue !== undefined &&
        !('fluidInMl' in incomingPayload) &&
        !('fluidOutMl' in incomingPayload)
      ) {
        delete merged.fluidInMl;
        delete merged.fluidOutMl;
      }
      const fluid = normaliseFluidRecord(
        merged,
        numericValue ?? (existing.numericValue != null ? Number(existing.numericValue) : null),
      );
      Object.assign(merged, fluid.payload);
      if (fluid.numericValue != null) numericValue = fluid.numericValue;
    }
    if (existing.observationType.code === 'NEWS2' && numericValue == null) {
      numericValue = calculateNews2Score(merged) ?? undefined;
    }
    if (
      (dto.outcome ?? prevPayload.outcome) === 'recorded' &&
      shouldValidateEmployeeObservationPayload(existing.observationType.code)
    ) {
      validateObservationCreate(existing.observationType.code, existing.observationType.valueKind, {
        payload: merged,
        wellbeingScores,
        numericValue: numericValue ?? (existing.numericValue != null ? Number(existing.numericValue) : undefined),
        notes: dto.notes ?? existing.notes ?? undefined,
      } as CreateServiceUserObservationDto);
    }

    if ((dto.outcome ?? prevPayload.outcome) === 'recorded') {
      // OB-V1 / OB-V4: the corrected reading is checked the same way as a new one.
      await this.obsEscalation.assertReadingPossible({
        observationTypeId: existing.observationTypeId,
        typeCode: existing.observationType.code,
        serviceUserId: ctx.job.serviceUserId,
        unit: dto.unit ?? existing.unit,
        numericValue:
          numericValue ?? (existing.numericValue != null ? Number(existing.numericValue) : null),
        value: dto.value ?? prevPayload.value,
        secondaryValue: dto.secondaryValue ?? prevPayload.secondaryValue,
        payload: merged,
      });
      await this.assertGlucoseTiming(ctx.job.serviceUserId, existing.observationType.code, {
        ...prevPayload,
        ...incomingPayload,
      });
    }

    // TK3: the corrected reading against the per-entry maximum (only when the reading changes).
    const updateEntryMark =
      dto.payload !== undefined || numericValue !== undefined
        ? await this.checkObservationEntryMax({
            serviceUserId: ctx.job.serviceUserId,
            observationTypeCode: existing.observationType.code,
            payload: merged,
            numericValue:
              numericValue ?? (existing.numericValue != null ? Number(existing.numericValue) : null),
            confirmed: dto.confirmedOutOfRange === true,
          }).then((mark) => mark ?? { entryAboveMax: null, confirmedOutOfRange: null })
        : null;

    const updated = await this.prisma.serviceUserObservation.update({
      where: { id: observationId },
      data: {
        notes: dto.notes !== undefined ? dto.notes?.trim() || null : existing.notes,
        numericValue: numericValue !== undefined ? numericValue : existing.numericValue,
        unit: dto.unit !== undefined ? dto.unit : existing.unit,
        // FL4: a correction never moves the time the reading was taken (it is in the history).
        recordedAt: existing.recordedAt,
        payload: {
          ...merged,
          ...(updateEntryMark ?? {}),
          definitionId: dto.definitionId ?? prevPayload.definitionId ?? null,
          outcome: dto.outcome ?? prevPayload.outcome ?? null,
          value: dto.value ?? prevPayload.value ?? null,
          secondaryValue: dto.secondaryValue ?? prevPayload.secondaryValue ?? null,
          unableReasonCode:
            dto.unableReasonCode !== undefined
              ? dto.unableReasonCode
              : prevPayload.unableReasonCode ?? null,
          appAbnormal: dto.abnormal ?? prevPayload.appAbnormal ?? false,
          appCritical: dto.critical ?? prevPayload.appCritical ?? false,
          escalationAction:
            dto.escalationAction !== undefined
              ? dto.escalationAction
              : prevPayload.escalationAction ?? null,
          deviceRecordedAt: prevPayload.deviceRecordedAt ?? dto.deviceRecordedAt ?? null,
          correctionReason,
          correctedByEmployeeId: employeeId,
          correctedAt: new Date().toISOString(),
        } as Prisma.InputJsonValue,
      },
    });
    await this.persistWellbeingScores(updated.id, wellbeingScores);
    // FL4: what the reading was before, who changed it and when.
    await this.prisma.serviceUserObservationCorrection.create({
      data: {
        observationId: updated.id,
        correctedByEmployeeId: employeeId,
        reason: correctionReason,
        before: observationSnapshot(existing),
        after: observationSnapshot(updated),
      },
    });

    // A corrected reading is graded again; a new or worse alert is raised if needed (RC15).
    const escalation = await this.obsEscalation.gradeAndEscalate({
      observationId: updated.id,
      observationTypeId: existing.observationTypeId,
      typeCode: existing.observationType.code,
      typeName: existing.observationType.name,
      serviceUserId: ctx.job.serviceUserId,
      numericValue: updated.numericValue != null ? Number(updated.numericValue) : null,
      value: dto.value ?? prevPayload.value,
      secondaryValue: dto.secondaryValue ?? prevPayload.secondaryValue,
      unit: updated.unit,
      payload: merged,
      recorded: (dto.outcome ?? prevPayload.outcome) === 'recorded',
      scheduledJobId: jobId,
      employeeId,
    });

    const auditRecordId = newAuditRecordId();
    const response = {
      observationId: updated.id,
      definitionId: dto.definitionId ?? String(prevPayload.definitionId ?? existing.observationType.code.toLowerCase()),
      outcome: dto.outcome ?? String(prevPayload.outcome ?? 'recorded'),
      serverConfirmedAt: new Date().toISOString(),
      auditRecordId,
      abnormal: escalation.severity !== 'NORMAL',
      critical: escalation.severity === 'CRITICAL',
      severity: escalation.severity,
      escalation,
    };

    if (dto.idempotencyKey) {
      await this.mergeEmployeeAppMeta(jobId, (ea) => ({
        ...ea,
        idempotency: {
          ...((ea.idempotency as Record<string, unknown>) ?? {}),
          [dto.idempotencyKey!]: response,
        },
      }));
    }

    const mergedPayload = merged;
    const updateValueSummary = observationTimelineDetail({
      typeCode: existing.observationType.code,
      numericValue:
        numericValue !== undefined
          ? numericValue
          : existing.numericValue != null
            ? Number(existing.numericValue)
            : null,
      unit: dto.unit !== undefined ? dto.unit : existing.unit,
      payload: mergedPayload,
      value: dto.value ?? prevPayload.value,
      outcome: String(dto.outcome ?? prevPayload.outcome ?? response.outcome),
      unableReasonCode:
        dto.unableReasonCode ??
        (typeof prevPayload.unableReasonCode === 'string'
          ? prevPayload.unableReasonCode
          : null),
      abnormal: response.abnormal,
      critical: response.critical,
    });
    await this.visitTimeline.upsertEvent({
      scheduledJobId: jobId,
      scheduledVisitId: ctx.primaryVisit.id,
      eventType: 'observation',
      sourceType: 'observation',
      sourceId: updated.id,
      title: existing.observationType.name,
      detail: updateValueSummary,
      tone: observationTimelineTone({
        abnormal: response.abnormal,
        critical: response.critical,
      }),
      occurredAt: parseOccurredAt(dto.deviceRecordedAt, existing.recordedAt),
      createdByEmployeeId: employeeId,
      writeIdempotencyKey: dto.idempotencyKey,
    });

    return { data: response };
  }

  async addObservationPhoto(
    employeeId: string,
    jobId: string,
    observationId: string,
    file: Express.Multer.File | undefined,
    body: {
      idempotencyKey?: string;
      clientPhotoId?: string;
      consentStatus?: string;
      caption?: string;
      capturedAt?: string;
    },
  ) {
    const ctx = await this.loadJobForEmployee(employeeId, jobId);
    if (!this.isEmployeeCheckedInForVisit(employeeId, ctx)) {
      contractError('NOT_CHECKED_IN', 'Clock in before adding an observation photo');
    }
    // Photos go on your own reading only (lead or support).
    const photoTarget = await this.prisma.serviceUserObservation.findFirst({
      where: { id: observationId, serviceUserId: ctx.job.serviceUserId, deletedAt: null },
      select: { recordedByEmployeeId: true },
    });
    if (
      photoTarget?.recordedByEmployeeId &&
      photoTarget.recordedByEmployeeId !== employeeId
    ) {
      throw new ForbiddenException({
        code: 'NOT_RECORDER',
        message: 'Only the carer who recorded this reading can add photos to it',
      });
    }
    if (!file) validationError('file is required');
    const idempotencyKey = body.idempotencyKey?.trim() ?? '';
    if (!idempotencyKey) validationError('idempotencyKey is required');

    const consent = body.consentStatus?.trim().toUpperCase();
    if (
      !consent ||
      !Object.values(BodyMapPhotoConsentStatus).includes(consent as BodyMapPhotoConsentStatus)
    ) {
      validationError('Valid consentStatus is required (GRANTED, DENIED, PENDING)');
    }
    if (consent !== BodyMapPhotoConsentStatus.GRANTED) {
      validationError('Photo consent must be granted before upload');
    }

    const allowed = new Set(['image/jpeg', 'image/png', 'image/webp']);
    if (!allowed.has(file.mimetype)) {
      validationError('Only JPEG, PNG, and WebP images are allowed');
    }

    const replay = await this.findIdempotentReplay(jobId, idempotencyKey);
    if (replay) return { data: replay };

    const observation = await this.prisma.serviceUserObservation.findFirst({
      where: {
        id: observationId,
        serviceUserId: ctx.job.serviceUserId,
        deletedAt: null,
      },
      select: { id: true, payload: true },
    });
    if (!observation) throw new NotFoundException('Observation not found');

    const payload =
      observation.payload && typeof observation.payload === 'object' && !Array.isArray(observation.payload)
        ? (observation.payload as Record<string, unknown>)
        : {};
    const payloadJobId = typeof payload.scheduledJobId === 'string' ? payload.scheduledJobId : null;
    if (payloadJobId && payloadJobId !== jobId) {
      throw new NotFoundException('Observation not found');
    }

    const dir = path.join(process.cwd(), 'uploads', 'employee-app-observations', jobId);
    await fs.mkdir(dir, { recursive: true });
    const ext = path.extname(file.originalname) || '.jpg';
    const storedName = `${randomUUID()}${ext}`;
    const abs = path.join(dir, storedName);
    await fs.writeFile(abs, file.buffer);
    const fileUrl = `/uploads/employee-app-observations/${jobId}/${storedName}`;
    const now = new Date().toISOString();

    const created = await this.prisma.serviceUserObservationPhoto.create({
      data: {
        observationId,
        fileName: storedName,
        originalName: file.originalname,
        fileUrl,
        fileSize: file.size,
        mimeType: file.mimetype,
        consentStatus: BodyMapPhotoConsentStatus.GRANTED,
        caption: body.caption?.trim() || null,
        uploadedByEmployeeId: employeeId,
      },
    });

    const response = {
      id: created.id,
      photoId: created.id,
      fileUrl: created.fileUrl,
      url: created.fileUrl,
      consentStatus: created.consentStatus,
      caption: created.caption,
      mimeType: created.mimeType,
      sizeBytes: created.fileSize,
      serverConfirmedAt: now,
      capturedAt: body.capturedAt ?? null,
    };

    await this.mergeEmployeeAppMeta(jobId, (current) => ({
      ...current,
      idempotency: {
        ...((current.idempotency as Record<string, unknown>) ?? {}),
        [idempotencyKey]: response,
      },
    }));

    return { data: response };
  }

  async createLogNote(employeeId: string, jobId: string, dto: EmployeeAppLogNoteDto) {
    assertBodyOrVoiceNote(dto, 'Enter a note or record a voice note before saving');
    await this.assertOperationsUnlocked(employeeId, jobId);
    const ctx = await this.loadJobForEmployee(employeeId, jobId);
    /**
     * Same `clientEntryId` + `idempotencyKey` may be reused to edit a note.
     * Only short-circuit when there is no clientEntryId (pure offline replay of create).
     */
    if (!dto.clientEntryId?.trim()) {
      const replay = await this.findIdempotentReplay(jobId, dto.idempotencyKey);
      if (replay) return { data: replay };
    }

    const entryId = dto.clientEntryId?.trim() || randomUUID();
    const now = new Date().toISOString();
    const occurredAt = parseOccurredAt(dto.deviceRecordedAt, new Date(now));
    const occurredAtIso = occurredAt.toISOString();
    const title = dto.title?.trim() || 'Visit note';
    const detail = logEntryTimelineDetail(dto.body, dto);
    const timelineItem = await this.visitTimeline.upsertEvent({
      scheduledJobId: jobId,
      scheduledVisitId: ctx.primaryVisit.id,
      eventType: 'visit_note',
      sourceType: 'log_note',
      sourceId: this.perCarerLogSourceId(VISIT_NOTE_TIMELINE_SOURCE_ID, employeeId, ctx),
      title,
      detail,
      tone: 'ink',
      occurredAt,
      logEntryId: entryId,
      isDraft: Boolean(dto.isDraft),
      createdByEmployeeId: employeeId,
      writeIdempotencyKey: dto.idempotencyKey,
    });
    const response = {
      entryId,
      entryType: 'note',
      isDraft: Boolean(dto.isDraft),
      serverConfirmedAt: now,
      deviceRecordedAt: occurredAtIso,
      ...(timelineItem && !dto.isDraft ? { timelineItem } : {}),
    };

    await this.mergeEmployeeAppMeta(jobId, (ea) => {
      const notes = Array.isArray(ea.notes) ? [...(ea.notes as unknown[])] : [];
      const entry = {
        id: entryId,
        entryType: 'note',
        body: dto.body,
        title: dto.title ?? null,
        voiceNoteIds: voiceNoteIdsOf(dto),
        voiceNoteDurationMs: hasVoiceNotes(dto) ? (dto.voiceNoteDurationMs ?? null) : null,
        isDraft: Boolean(dto.isDraft),
        deviceRecordedAt: occurredAtIso,
        recordedByEmployeeId: employeeId,
        // Lead / Support on a shared visit at the time of writing (null on single-carer).
        recordedByRole: resolveCarerRole(employeeId, ctx.job.requiredCarers, ctx.job.allocations),
        recordedAt: occurredAtIso,
      };
      const idx = notes.findIndex((n) => (n as { id?: string }).id === entryId);
      if (idx >= 0) notes[idx] = entry;
      else notes.push(entry);
      return {
        ...ea,
        notes,
        idempotency: {
          ...((ea.idempotency as Record<string, unknown>) ?? {}),
          [dto.idempotencyKey]: response,
        },
      };
    });

    return { data: response };
  }

  async createLogHandover(employeeId: string, jobId: string, dto: EmployeeAppLogHandoverDto) {
    assertBodyOrVoiceNote(dto, 'Enter a handover message or record a voice note before saving');
    await this.assertOperationsUnlocked(employeeId, jobId);
    const ctx = await this.loadJobForEmployee(employeeId, jobId);
    return this.saveHandover(employeeId, jobId, ctx, dto);
  }

  /**
   * A handover typed on the clock-out screen is the carer's handover for the visit: it goes to the
   * visit Log, the next carer's "Last handover" and the office handover report, exactly as one saved
   * from the Log tab. Skipped when the carer already saved the same words from the Log tab.
   */
  private async recordClockOutHandover(
    employeeId: string,
    jobId: string,
    ctx: Awaited<ReturnType<typeof this.loadJobForEmployee>>,
    dto: EmployeeAppVisitCompleteDto,
  ): Promise<void> {
    const body = dto.handoverNote?.trim();
    if (!body) return;
    try {
      const ea = await this.readEmployeeAppMeta(jobId);
      const isSupport =
        resolveCarerRole(employeeId, ctx.job.requiredCarers, ctx.job.allocations) === 'support';
      const supportHandovers =
        typeof ea.supportHandovers === 'object' && ea.supportHandovers && !Array.isArray(ea.supportHandovers)
          ? (ea.supportHandovers as Record<string, unknown>)
          : {};
      const own = isSupport ? supportHandovers[employeeId] : ea.handoverNote;
      const ownBody =
        typeof own === 'object' && own && typeof (own as Record<string, unknown>).body === 'string'
          ? ((own as Record<string, unknown>).body as string).trim()
          : '';
      if (ownBody === body) return;
      if (ownBody) {
        // A handover was already saved from the Log tab (it may be high priority, with an outstanding action):
        // keep it, and add the clock-out words as their own Log row and to what the next carer reads.
        await this.visitTimeline.upsertEvent({
          scheduledJobId: jobId,
          scheduledVisitId: ctx.primaryVisit.id,
          eventType: 'handover',
          sourceType: 'handover',
          sourceId: `${this.perCarerLogSourceId(HANDOVER_TIMELINE_SOURCE_ID, employeeId, ctx)}:clock_out`,
          title: 'Handover (at clock-out)',
          detail: body,
          tone: 'ink',
          occurredAt: parseOccurredAt(dto.deviceRecordedAt, new Date()),
          createdByEmployeeId: employeeId,
        });
        if (!isSupport) {
          await this.mergeEmployeeAppMeta(jobId, (meta) => {
            const last =
              typeof meta.lastHandover === 'object' && meta.lastHandover
                ? (meta.lastHandover as Record<string, unknown>)
                : null;
            if (!last) return meta;
            const message = [String(last.message ?? last.body ?? '').trim(), body].filter(Boolean).join('\n\n');
            return { ...meta, lastHandover: { ...last, message, body: message } };
          });
        }
        return;
      }
      await this.saveHandover(employeeId, jobId, ctx, {
        body,
        deviceRecordedAt: dto.deviceRecordedAt ?? new Date().toISOString(),
        idempotencyKey: `${dto.idempotencyKey ?? randomUUID()}:handover`,
      });
    } catch {
      // The visit is completed; its notes are still on the visit and in the handover report.
    }
  }

  private async saveHandover(
    employeeId: string,
    jobId: string,
    ctx: Awaited<ReturnType<typeof this.loadJobForEmployee>>,
    dto: EmployeeAppLogHandoverDto,
  ) {
    /**
     * Handover is a visit singleton. POST is always upsert: reuse of the same
     * `idempotencyKey` / `clientEntryId` applies the latest body, priority,
     * outstandingAction, isDraft, and deviceRecordedAt (does not replay the first save).
     * True network retries with identical content are safe (idempotent overwrite).
     */
    const existingEa = await this.readEmployeeAppMeta(jobId);
    // Shared visit: each support carer keeps their own handover; the lead's stays
    // the visit handover (Overview "Last handover", acknowledgement).
    const isSupport =
      resolveCarerRole(employeeId, ctx.job.requiredCarers, ctx.job.allocations) === 'support';
    const supportHandovers =
      typeof existingEa.supportHandovers === 'object' &&
      existingEa.supportHandovers &&
      !Array.isArray(existingEa.supportHandovers)
        ? (existingEa.supportHandovers as Record<string, unknown>)
        : {};
    const ownHandover = isSupport ? supportHandovers[employeeId] : existingEa.handoverNote;
    const existingHandover =
      typeof ownHandover === 'object' && ownHandover
        ? (ownHandover as Record<string, unknown>)
        : null;
    const entryId =
      dto.clientEntryId?.trim() ||
      (existingHandover?.id != null ? String(existingHandover.id) : '') ||
      randomUUID();
    const now = new Date().toISOString();
    const occurredAt = parseOccurredAt(dto.deviceRecordedAt, new Date(now));
    const occurredAtIso = occurredAt.toISOString();
    // Rich handover detail for the timeline / admin Log tab: priority + full
    // note + outstanding action (not truncated like a generic timeline summary).
    const handoverParts: string[] = [];
    if (dto.priority === 'high') handoverParts.push('⚠ High priority');
    const handoverBody = dto.body?.trim();
    if (handoverBody) handoverParts.push(handoverBody);
    else if (hasVoiceNotes(dto)) {
      handoverParts.push(voiceOnlyTimelineDetail(dto.voiceNoteDurationMs, voiceNoteIdsOf(dto).length));
    }
    const outstandingAction = dto.outstandingAction?.trim();
    if (outstandingAction) handoverParts.push(`Outstanding action: ${outstandingAction}`);
    const detail = handoverParts.length
      ? handoverParts.join('\n')
      : summarizeTimelineDetail(dto.body, LOG_DETAIL_MAX);
    const timelineItem = await this.visitTimeline.upsertEvent({
      scheduledJobId: jobId,
      scheduledVisitId: ctx.primaryVisit.id,
      eventType: 'handover',
      sourceType: 'handover',
      sourceId: this.perCarerLogSourceId(HANDOVER_TIMELINE_SOURCE_ID, employeeId, ctx),
      title: 'Handover',
      detail,
      tone: handoverTimelineTone(dto.priority),
      occurredAt,
      logEntryId: entryId,
      isDraft: Boolean(dto.isDraft),
      createdByEmployeeId: employeeId,
      writeIdempotencyKey: dto.idempotencyKey,
    });
    const response = {
      entryId,
      entryType: 'handover',
      isDraft: Boolean(dto.isDraft),
      serverConfirmedAt: now,
      deviceRecordedAt: occurredAtIso,
      ...(timelineItem && !dto.isDraft ? { timelineItem } : {}),
    };

    const handoverRecord = {
      id: entryId,
      body: dto.body,
      priority: dto.priority ?? 'normal',
      outstandingAction: dto.outstandingAction ?? null,
      voiceNoteIds: voiceNoteIdsOf(dto),
      voiceNoteDurationMs: hasVoiceNotes(dto) ? (dto.voiceNoteDurationMs ?? null) : null,
      isDraft: Boolean(dto.isDraft),
      deviceRecordedAt: occurredAtIso,
      recordedByEmployeeId: employeeId,
      recordedByRole: resolveCarerRole(employeeId, ctx.job.requiredCarers, ctx.job.allocations),
      recordedAt: occurredAtIso,
    };
    if (isSupport) {
      await this.mergeEmployeeAppMeta(jobId, (ea) => ({
        ...ea,
        supportHandovers: {
          ...(typeof ea.supportHandovers === 'object' &&
          ea.supportHandovers &&
          !Array.isArray(ea.supportHandovers)
            ? (ea.supportHandovers as Record<string, unknown>)
            : {}),
          [employeeId]: handoverRecord,
        },
        idempotency: {
          ...((ea.idempotency as Record<string, unknown>) ?? {}),
          [dto.idempotencyKey]: response,
        },
      }));
      return { data: response };
    }

    await this.mergeEmployeeAppMeta(jobId, (ea) => ({
      ...ea,
      handoverNote: {
        id: entryId,
        body: dto.body,
        priority: dto.priority ?? 'normal',
        outstandingAction: dto.outstandingAction ?? null,
        voiceNoteIds: voiceNoteIdsOf(dto),
        voiceNoteDurationMs: hasVoiceNotes(dto) ? (dto.voiceNoteDurationMs ?? null) : null,
        isDraft: Boolean(dto.isDraft),
        deviceRecordedAt: occurredAtIso,
        recordedByEmployeeId: employeeId,
        recordedByRole: resolveCarerRole(employeeId, ctx.job.requiredCarers, ctx.job.allocations),
        recordedAt: occurredAtIso,
      },
      lastHandover: {
        // Next carer's app can't play audio yet — say a voice handover exists.
        message: handoverBody || (hasVoiceNotes(dto) ? VOICE_ONLY_HANDOVER_MESSAGE : dto.body),
        body: handoverBody || (hasVoiceNotes(dto) ? VOICE_ONLY_HANDOVER_MESSAGE : dto.body),
        requiresAck: true,
        badgeLabel: dto.priority === 'high' ? 'High priority' : 'Temporary note',
        acknowledged: false,
        priority: dto.priority ?? 'normal',
        outstandingAction: dto.outstandingAction ?? null,
        deviceRecordedAt: occurredAtIso,
      },
      handoverAcknowledged: false,
      handoverAcknowledgedAt: null,
      idempotency: {
        ...((ea.idempotency as Record<string, unknown>) ?? {}),
        [dto.idempotencyKey]: response,
      },
    }));

    return { data: response };
  }

  async createLogConcern(employeeId: string, jobId: string, dto: EmployeeAppLogConcernDto) {
    assertBodyOrVoiceNote(dto, 'Describe what was observed or record a voice note before saving');
    await this.assertOperationsUnlocked(employeeId, jobId);
    const ctx = await this.loadJobForEmployee(employeeId, jobId);
    const replay = await this.findIdempotentReplay(jobId, dto.idempotencyKey);
    if (replay) return { data: replay };

    const entryId = dto.clientEntryId ?? randomUUID();
    const now = new Date().toISOString();
    const officeNotified = !dto.isDraft;
    const response = {
      entryId,
      entryType: 'concern',
      isDraft: Boolean(dto.isDraft),
      serverConfirmedAt: now,
      officeNotified,
      auditRecordId: newAuditRecordId(),
    };

    await this.mergeEmployeeAppMeta(jobId, (ea) => {
      const concerns = Array.isArray(ea.concerns) ? [...(ea.concerns as unknown[])] : [];
      concerns.push({
        id: entryId,
        ...dto,
        recordedByEmployeeId: employeeId,
        recordedByRole: resolveCarerRole(employeeId, ctx.job.requiredCarers, ctx.job.allocations),
        recordedAt: now,
        officeNotified,
      });
      return {
        ...ea,
        concerns,
        idempotency: {
          ...((ea.idempotency as Record<string, unknown>) ?? {}),
          [dto.idempotencyKey]: response,
        },
      };
    });

    await this.visitTimeline.upsertEvent({
      scheduledJobId: jobId,
      scheduledVisitId: ctx.primaryVisit.id,
      eventType: 'concern',
      sourceType: 'concern',
      sourceId: entryId,
      title: (dto.concernType ?? 'Concern').toString().trim() || 'Concern',
      detail: logEntryTimelineDetail(dto.body, dto),
      tone: concernTimelineTone(dto.severity),
      occurredAt: parseOccurredAt(dto.deviceRecordedAt, new Date(now)),
      logEntryId: entryId,
      isDraft: Boolean(dto.isDraft),
      createdByEmployeeId: employeeId,
      writeIdempotencyKey: dto.idempotencyKey,
    });

    return { data: response };
  }

  /**
   * Carer voice note (audio) for a visit note / handover / concern.
   *
   * Uploaded separately from the entry (offline outbox) — the entry carries
   * `voiceNoteIds` (clientVoiceNoteIds, max 3), which decide the voice notes shown.
   * Stored in private storage, never under the public `/uploads` path.
   */
  async addLogVoiceNote(
    employeeId: string,
    jobId: string,
    file: Express.Multer.File | undefined,
    body: {
      idempotencyKey?: string;
      clientVoiceNoteId?: string;
      logEntryId?: string;
      entryType?: string;
      durationMs?: string | number;
      recordedAt?: string;
    },
  ) {
    const entryType = body.entryType?.trim();
    if (!isVisitVoiceNoteEntryType(entryType)) {
      validationError('entryType is not a voice-note record type');
    }
    // Office-contact voice notes (SOS, unable to start …) must get through an area lock.
    if (VISIT_VOICE_NOTE_AREA_LOCKED_TYPES.has(entryType)) {
      await this.assertOperationsUnlocked(employeeId, jobId);
    }
    await this.loadJobForEmployee(employeeId, jobId);
    if (!file) validationError('file is required');
    const idempotencyKey = body.idempotencyKey?.trim() ?? '';
    if (!idempotencyKey || idempotencyKey.length > 128) {
      validationError('idempotencyKey is required (max 128 characters)');
    }
    const clientVoiceNoteId = body.clientVoiceNoteId?.trim() ?? '';
    if (!clientVoiceNoteId || clientVoiceNoteId.length > 128) {
      validationError('clientVoiceNoteId is required (max 128 characters)');
    }
    const logEntryId = body.logEntryId?.trim() ?? '';
    if (!logEntryId || logEntryId.length > 128) {
      validationError('logEntryId is required (max 128 characters)');
    }
    if (file.size > VISIT_VOICE_NOTE_MAX_BYTES) {
      validationError('Voice note is too large');
    }
    const format = detectVoiceNoteFormat(file.buffer);
    if (!isAcceptedVoiceNoteDeclaredType(file.mimetype) || !format) {
      validationError('Voice note must be an AAC / M4A audio file');
    }
    let durationMs: number | null = null;
    if (body.durationMs != null && String(body.durationMs).trim() !== '') {
      const parsed = Number(body.durationMs);
      if (!Number.isFinite(parsed) || parsed < 0) validationError('durationMs must be a positive number');
      if (parsed > VISIT_VOICE_NOTE_MAX_DURATION_MS) {
        validationError('Voice note can be at most 5 minutes long');
      }
      durationMs = Math.round(parsed);
    }
    const recordedAtRaw = body.recordedAt?.trim();
    const recordedAtDate = recordedAtRaw ? new Date(recordedAtRaw) : null;
    const recordedAt =
      recordedAtDate && !Number.isNaN(recordedAtDate.getTime()) ? recordedAtDate : null;

    // Replay: same idempotency key, or the same voice note re-sent.
    const existing = await this.prisma.visitVoiceNote.findFirst({
      where: {
        OR: [{ idempotencyKey }, { scheduledJobId: jobId, clientVoiceNoteId }],
      },
    });
    if (existing) {
      if (existing.scheduledJobId !== jobId) {
        validationError('idempotencyKey already used for another visit');
      }
      return { data: mapVoiceNoteUploadResponse(existing) };
    }

    const relDir = path.join(VISIT_VOICE_NOTE_STORAGE_DIR, jobId);
    await fs.mkdir(path.join(process.cwd(), relDir), { recursive: true });
    // Server-generated name + sniffed extension — never trust the client file name.
    const storedName = `${randomUUID()}${format.ext}`;
    const storagePath = path.join(relDir, storedName);
    await fs.writeFile(path.join(process.cwd(), storagePath), file.buffer);

    const created = await this.prisma.visitVoiceNote.create({
      data: {
        scheduledJobId: jobId,
        logEntryId,
        entryType,
        clientVoiceNoteId,
        fileName: storedName,
        originalName: file.originalname?.slice(0, 255) || null,
        storagePath,
        mimeType: format.mimeType,
        fileSize: file.size,
        durationMs,
        recordedAt,
        uploadedByEmployeeId: employeeId,
        idempotencyKey,
      },
    });
    return { data: mapVoiceNoteUploadResponse(created) };
  }

  /**
   * Points a record (task, MAR save, observation, incident, clock out …) at its voice
   * notes. Upsert — re-sent on every save / edit; an empty list clears. Voice files are
   * uploaded separately (POST …/log/voice-notes); the order of the two doesn't matter.
   */
  async saveVoiceNoteLinks(employeeId: string, jobId: string, dto: EmployeeAppVoiceNoteLinkDto) {
    if (VISIT_VOICE_NOTE_AREA_LOCKED_TYPES.has(dto.entryType)) {
      await this.assertOperationsUnlocked(employeeId, jobId);
    }
    await this.loadJobForEmployee(employeeId, jobId);
    const entryId = dto.entryId.trim();
    if (!entryId) validationError('entryId is required');
    const voiceNoteIds = voiceNoteIdsOfEntry({ voiceNoteIds: dto.voiceNoteIds });
    const writeIdempotencyKey = dto.writeIdempotencyKey?.trim() || null;
    const key = voiceNoteLinkKey({ entryType: dto.entryType, entryId, writeIdempotencyKey });
    const now = new Date().toISOString();
    await this.mergeEmployeeAppMeta(jobId, (ea) => {
      const links =
        ea.voiceNoteLinks && typeof ea.voiceNoteLinks === 'object' && !Array.isArray(ea.voiceNoteLinks)
          ? { ...(ea.voiceNoteLinks as Record<string, unknown>) }
          : {};
      if (voiceNoteIds.length === 0) {
        delete links[key];
      } else {
        links[key] = {
          entryType: dto.entryType,
          entryId,
          writeIdempotencyKey,
          voiceNoteIds,
          recordedByEmployeeId: employeeId,
          deviceRecordedAt: dto.deviceRecordedAt ?? null,
          updatedAt: now,
        };
      }
      return { ...ea, voiceNoteLinks: links };
    });
    return {
      data: {
        entryType: dto.entryType,
        entryId,
        writeIdempotencyKey,
        voiceNoteIds,
        serverConfirmedAt: now,
      },
    };
  }

  async createIncident(
    employeeId: string,
    jobId: string,
    dto: EmployeeAppIncidentDto,
    userId?: string,
  ) {
    await this.assertOperationsUnlocked(employeeId, jobId);
    const ctx = await this.loadJobForEmployee(employeeId, jobId);
    const replay = await this.findIdempotentReplay(jobId, dto.idempotencyKey);
    if (replay) return { data: replay };

    const incidentId = dto.clientEntryId ?? randomUUID();
    await this.assertIncidentLinkable(ctx, incidentId);
    const now = new Date().toISOString();
    // Same clientEntryId already submitted from this visit = the carer edited their report.
    // (Newer app builds send a new idempotency key per save, so it is not a replay.)
    const prior = dto.isDraft ? null : await this.findSubmittedBlobIncident(jobId, incidentId);
    const params = dto.isDraft || !userId ? null : this.carerAppIncidentParams(dto, ctx, employeeId, userId, jobId, now);

    if (prior) {
      return this.updateSubmittedIncident(jobId, incidentId, dto, ctx, employeeId, prior, params, now);
    }

    const auditRecordId = newAuditRecordId();
    const officeNotified = !dto.isDraft;
    const response = {
      incidentId,
      entryType: 'incident',
      isDraft: Boolean(dto.isDraft),
      serverConfirmedAt: now,
      auditRecordId,
      officeNotified,
    };

    await this.mergeEmployeeAppMeta(jobId, (ea) => {
      // A server-side draft of the same entry is replaced by the final submit.
      const incidents = (Array.isArray(ea.incidents) ? [...(ea.incidents as unknown[])] : []).filter(
        (i) => !(i && typeof i === 'object' && String((i as Record<string, unknown>).id) === incidentId),
      );
      incidents.push({
        id: incidentId,
        ...dto,
        attachments: [],
        recordedByEmployeeId: employeeId,
        recordedByRole: resolveCarerRole(employeeId, ctx.job.requiredCarers, ctx.job.allocations),
        recordedAt: now,
        auditRecordId,
        officeNotified,
      });
      return {
        ...ea,
        incidents,
        idempotency: {
          ...((ea.idempotency as Record<string, unknown>) ?? {}),
          [dto.idempotencyKey]: response,
        },
      };
    });

    await this.upsertIncidentTimelineEvent(jobId, ctx, incidentId, dto, employeeId, now);

    // Mirror the submitted (non-draft) incident into the real Incident register so it
    // appears in the admin Accident & Incident module, linked to this visit. The blob
    // above is kept for offline sync + the visit timeline. A failure here must never
    // break the carer's submit (the incident is already saved locally/on the blob).
    if (params) {
      try {
        const created = await this.incidents.createFromCarerApp(params);
        await this.linkBodyMapRecordToIncident(dto.bodyMapRecordId, created.id, ctx.job.serviceUserId);
        this.logger.log(
          `Carer-app incident ${incidentId} mirrored to register as ${created.referenceNumber}`,
        );
        await this.setBlobIncidentFields(jobId, incidentId, { registerIncidentId: created.id });
      } catch (e) {
        // Don't tell the carer the office was notified when the register copy failed.
        response.officeNotified = false;
        this.logger.error(
          `Failed to mirror carer-app incident ${incidentId} to the register: ${e}`,
        );
        await this.mergeEmployeeAppMeta(jobId, (current) => {
          const list = Array.isArray(current.incidents)
            ? [...(current.incidents as Array<Record<string, unknown>>)]
            : [];
          const idx = list.findIndex((i) => String(i.id) === incidentId);
          if (idx >= 0) list[idx] = { ...list[idx], officeNotified: false };
          return {
            ...current,
            incidents: list,
            idempotency: {
              ...((current.idempotency as Record<string, unknown>) ?? {}),
              [dto.idempotencyKey]: response,
            },
          };
        }).catch(() => undefined);
      }
    }

    return { data: response };
  }

  /**
   * The carer changed a report they already submitted. The register copy is updated only while
   * the office has not started the review; after that the change is refused (nothing is saved)
   * so the app shows it was not accepted.
   */
  private async updateSubmittedIncident(
    jobId: string,
    incidentId: string,
    dto: EmployeeAppIncidentDto,
    ctx: Awaited<ReturnType<typeof this.loadJobForEmployee>>,
    employeeId: string,
    prior: Record<string, unknown>,
    params: CarerAppIncidentParams | null,
    now: string,
  ) {
    if (prior.recordedByEmployeeId && prior.recordedByEmployeeId !== employeeId) {
      throw new ForbiddenException('Only the carer who reported this incident can change it');
    }
    const registerIncidentId =
      typeof prior.registerIncidentId === 'string' ? prior.registerIncidentId : null;
    let newRegisterId: string | null = null;
    if (params) {
      if (registerIncidentId) {
        // Throws 409 once the office has started the review — before anything is saved.
        await this.incidents.updateFromCarerApp(registerIncidentId, params);
      } else {
        // The first register copy failed earlier: create it now.
        const created = await this.incidents.createFromCarerApp(params);
        newRegisterId = created.id;
      }
    }
    const response = {
      incidentId,
      entryType: 'incident',
      isDraft: false,
      serverConfirmedAt: now,
      auditRecordId: (prior.auditRecordId as string | undefined) ?? newAuditRecordId(),
      officeNotified: Boolean(params) || prior.officeNotified === true,
      updated: true,
    };
    await this.mergeEmployeeAppMeta(jobId, (ea) => {
      const list = Array.isArray(ea.incidents)
        ? [...(ea.incidents as Array<Record<string, unknown>>)]
        : [];
      const idx = list.findIndex((i) => String(i.id) === incidentId);
      const keep = idx >= 0 ? list[idx] : {};
      const next = {
        ...keep,
        ...dto,
        id: incidentId,
        attachments: keep.attachments ?? [],
        recordedByEmployeeId: keep.recordedByEmployeeId ?? employeeId,
        recordedAt: keep.recordedAt ?? now,
        updatedAt: now,
        officeNotified: response.officeNotified,
        ...(newRegisterId ? { registerIncidentId: newRegisterId } : {}),
      };
      if (idx >= 0) list[idx] = next;
      else list.push(next);
      return {
        ...ea,
        incidents: list,
        idempotency: {
          ...((ea.idempotency as Record<string, unknown>) ?? {}),
          [dto.idempotencyKey]: response,
        },
      };
    });
    await this.upsertIncidentTimelineEvent(jobId, ctx, incidentId, dto, employeeId, now);
    return { data: response };
  }

  private async upsertIncidentTimelineEvent(
    jobId: string,
    ctx: Awaited<ReturnType<typeof this.loadJobForEmployee>>,
    incidentId: string,
    dto: EmployeeAppIncidentDto,
    employeeId: string,
    now: string,
  ) {
    await this.visitTimeline.upsertEvent({
      scheduledJobId: jobId,
      scheduledVisitId: ctx.primaryVisit.id,
      eventType: 'incident',
      sourceType: 'incident',
      sourceId: incidentId,
      title: (dto.incidentType ?? 'Incident').toString().trim() || 'Incident',
      detail: summarizeTimelineDetail(
        [dto.body, dto.severity ? `Severity: ${dto.severity}` : null].filter(Boolean).join(' · '),
        LOG_DETAIL_MAX,
      ),
      tone: 'danger',
      occurredAt: parseOccurredAt(dto.deviceRecordedAt, new Date(now)),
      logEntryId: incidentId,
      isDraft: Boolean(dto.isDraft),
      createdByEmployeeId: employeeId,
      writeIdempotencyKey: dto.idempotencyKey,
    });
  }

  /** A non-draft incident already on this visit's blob (by clientEntryId), if any. */
  private async findSubmittedBlobIncident(
    jobId: string,
    incidentId: string,
  ): Promise<Record<string, unknown> | null> {
    const ea = await this.readEmployeeAppMeta(jobId);
    const list = Array.isArray(ea.incidents) ? (ea.incidents as Array<Record<string, unknown>>) : [];
    const hit = list.find((i) => String(i.id) === incidentId);
    return hit && hit.isDraft !== true ? hit : null;
  }

  private async setBlobIncidentFields(
    jobId: string,
    incidentId: string,
    fields: Record<string, unknown>,
  ) {
    await this.mergeEmployeeAppMeta(jobId, (current) => {
      const list = Array.isArray(current.incidents)
        ? [...(current.incidents as Array<Record<string, unknown>>)]
        : [];
      const idx = list.findIndex((i) => String(i.id) === incidentId);
      if (idx >= 0) list[idx] = { ...list[idx], ...fields };
      return { ...current, incidents: list };
    });
  }

  /** Map the app submission to the register fields (the same questions as the office form). */
  private carerAppIncidentParams(
    dto: EmployeeAppIncidentDto,
    ctx: Awaited<ReturnType<typeof this.loadJobForEmployee>>,
    employeeId: string,
    userId: string,
    jobId: string,
    now: string,
  ): CarerAppIncidentParams {
    return this.buildCarerAppIncidentParams(dto, {
      employeeId,
      userId,
      scheduledJobId: jobId,
      serviceUserId: ctx.job.serviceUserId ?? null,
      timeZone: ctx.timeZone,
      visitCarerIds: ctx.job.allocations
        .map((a) => a.employeeId)
        .filter((id): id is string => Boolean(id)),
      now,
    });
  }

  /** Shared by visit reports and reports made outside a visit (Me tab). */
  buildCarerAppIncidentParams(
    dto: EmployeeAppIncidentDto,
    x: {
      employeeId: string;
      userId: string;
      scheduledJobId: string | null;
      serviceUserId: string | null;
      timeZone: string;
      visitCarerIds: string[];
      now: string;
    },
  ): CarerAppIncidentParams {
    const { employeeId, userId, now } = x;
    // IN5 (run 25): a report on a client's visit that names nobody affected is about that client.
    const kinds = (
      dto.affectedPersonKinds?.length
        ? dto.affectedPersonKinds
        : x.scheduledJobId && x.serviceUserId
          ? [IncidentPersonKind.SERVICE_USER]
          : []
    ) as IncidentPersonKind[];
    // Staff choices must be carers on this visit (allocations can change while offline,
    // so unknown ids are dropped rather than rejecting the report). Outside a visit
    // the only staff member is the reporter.
    const onVisit = new Set<string>([employeeId, ...x.visitCarerIds]);
    const visitCarer = (id?: string | null) => (id && onVisit.has(id) ? id : null);
    const affectedEmployeeId = visitCarer(dto.affectedEmployeeId) ?? employeeId;
    const injuries = dto.injuries?.map((i) => ({
      ...i,
      personEmployeeId: i.personKind === 'EMPLOYEE' ? (visitCarer(i.personEmployeeId) ?? employeeId) : null,
    }));
    return {
      userId,
      employeeId,
      scheduledJobId: x.scheduledJobId,
      visitServiceUserId: x.serviceUserId,
      categoryRef: dto.incidentTypeKey ?? null,
      subtypeRef: dto.subtypeKey ?? null,
      incidentTypeLabel: dto.incidentType ?? null,
      // Carer-entered date/time is organisation wall-clock time, not UTC.
      occurredAt: parseCarerDateTimeInZone(
        dto.incidentDate,
        dto.incidentTime,
        x.timeZone,
        parseOccurredAt(dto.deviceRecordedAt, new Date(now)),
      ),
      // API-18 documents `severity`; newer app builds send `severityKey`.
      severity: this.mapAppIncidentSeverity(dto.severityKey ?? dto.severity),
      primaryServiceUserId: kinds.includes(IncidentPersonKind.SERVICE_USER)
        ? x.serviceUserId
        : null,
      primaryEmployeeId: kinds.includes(IncidentPersonKind.EMPLOYEE) ? affectedEmployeeId : null,
      affectedPersonKinds: kinds,
      primaryPersonName: dto.affectedPersonName ?? null,
      description: dto.body,
      contextBefore: dto.contextBefore ?? null,
      contextAfter: dto.contextAfter ?? null,
      immediateActions: dto.immediateAction ?? null,
      injuryOccurred: Boolean(dto.injuryInfo?.trim()) || Boolean(dto.bodyMap) || Boolean(injuries?.length),
      witnesses: dto.witnesses ?? null,
      injuryType: null,
      specificArea: dto.location ?? null,
      injuryDetails: dto.injuryInfo ?? null,
      peopleInvolved: dto.peopleInvolved ?? null,
      whoInformedKeys: dto.whoInformedKeys ?? [],
      carerSafeguardingConcern: dto.safeguardingConcern ?? null,
      followUpRequired: dto.followUpRequired ?? false,
      emergencyServicesDetails: dto.emergencyServices ?? null,
      familyInformed: dto.familyInformed ?? false,
      carerNotes: dto.notes ?? null,
      locationKey: dto.locationKey ?? null,
      locationDetail: dto.locationDetail ?? null,
      immediateActionCodes: dto.immediateActionCodes ?? [],
      ambulanceAttended: dto.ambulanceAttended ?? null,
      takenToAe: dto.takenToAe ?? null,
      admittedToHospital: dto.admittedToHospital ?? null,
      categoryDetails: dto.categoryDetails ?? null,
      involvedEmployeeIds: (dto.involvedEmployeeIds ?? [])
        .map((id) => visitCarer(id))
        .filter((id): id is string => Boolean(id)),
      injuries: injuries ?? null,
      // Older app builds: body-map marks only (no structured injuries).
      bodyMap:
        !injuries?.length && dto.bodyMap
          ? {
              marks: (dto.bodyMap.marks ?? []).map((m) => ({
                view: m.view ?? null,
                recordView: m.recordView ?? null,
                canvasView: m.canvasView ?? null,
                x: m.x,
                y: m.y,
                part: m.part ?? null,
              })),
            }
          : null,
    };
  }

  /** Map the carer-app severity key to the office IncidentSeverity enum. */
  private mapAppIncidentSeverity(key?: string | null): IncidentSeverity {
    // The carer app sends the catalog severity keys low/medium/high/critical
    // (DEFAULT_INCIDENT_SEVERITY_SETTINGS). Legacy keys (no_harm/moderate/
    // severe/death) are kept for backward compatibility.
    switch ((key ?? '').toLowerCase()) {
      case 'critical':
      case 'death':
        return IncidentSeverity.CRITICAL;
      case 'high':
      case 'severe':
        return IncidentSeverity.HIGH;
      case 'medium':
      case 'moderate':
        return IncidentSeverity.MEDIUM;
      case 'low':
      case 'no_harm':
      default:
        return IncidentSeverity.LOW;
    }
  }

  async addIncidentAttachment(
    employeeId: string,
    jobId: string,
    incidentId: string,
    file: Express.Multer.File | undefined,
    idempotencyKey: string,
    clientAttachmentId?: string,
    capturedAt?: string,
    caption?: string,
  ) {
    await this.loadJobForEmployee(employeeId, jobId);
    if (!file) validationError('file is required');
    if (!idempotencyKey) validationError('idempotencyKey is required');
    // Only real images: the declared type must be allowed AND match the file's bytes.
    const mimeType = file.mimetype === 'image/jpg' ? 'image/jpeg' : file.mimetype;
    const storedExt = CARER_INCIDENT_PHOTO_TYPES[mimeType];
    if (!storedExt || !incidentAttachmentBytesMatchType(file.buffer, mimeType)) {
      validationError('Incident photo must be a JPEG, PNG, WebP or HEIC image');
    }

    const replay = await this.findIdempotentReplay(jobId, idempotencyKey);
    if (replay) return { data: replay };

    const ea = await this.readEmployeeAppMeta(jobId);
    const incidents = Array.isArray(ea.incidents) ? (ea.incidents as Array<Record<string, unknown>>) : [];
    const incident = incidents.find((i) => String(i.id) === incidentId);
    if (!incident) throw new NotFoundException('Incident not found');

    const attachmentId = clientAttachmentId ?? randomUUID();
    const dir = path.join(process.cwd(), 'uploads', 'employee-app-incidents', jobId);
    await fs.mkdir(dir, { recursive: true });
    // Server-generated name + type-derived extension: unpredictable, and never .exe/.html/.svg.
    const filename = `${randomUUID()}${storedExt}`;
    const abs = path.join(dir, filename);
    await fs.writeFile(abs, file.buffer);
    const url = `/uploads/employee-app-incidents/${jobId}/${filename}`;
    const now = new Date().toISOString();
    const response = {
      attachmentId,
      url,
      mimeType,
      sizeBytes: file.size,
      serverConfirmedAt: now,
      capturedAt: capturedAt ?? null,
    };

    await this.mergeEmployeeAppMeta(jobId, (current) => {
      const list = Array.isArray(current.incidents)
        ? [...(current.incidents as Array<Record<string, unknown>>)]
        : [];
      const idx = list.findIndex((i) => String(i.id) === incidentId);
      if (idx >= 0) {
        const attachments = Array.isArray(list[idx].attachments)
          ? [...(list[idx].attachments as unknown[])]
          : [];
        attachments.push({ ...response, recordedByEmployeeId: employeeId });
        list[idx] = { ...list[idx], attachments };
      }
      return {
        ...current,
        incidents: list,
        idempotency: {
          ...((current.idempotency as Record<string, unknown>) ?? {}),
          [idempotencyKey]: response,
        },
      };
    });

    // Mirror the photo onto the real incident register (if this incident was
    // submitted, not a draft) so it shows in the admin "Documents & attachments"
    // section. Non-fatal — the carer's photo is already saved on the blob.
    const registerIncidentId =
      typeof incident.registerIncidentId === 'string' ? incident.registerIncidentId : null;
    if (registerIncidentId) {
      await this.incidents
        .addCarerAppAttachment(registerIncidentId, {
          sourceAbsolutePath: abs,
          originalName: file.originalname,
          mimeType,
          fileSize: file.size,
          caption: caption ?? null,
        })
        .catch((e) =>
          this.logger.warn(
            `Failed to mirror carer-app incident photo to register ${registerIncidentId}: ${e}`,
          ),
        );
    }

    return { data: response };
  }

  async recordIdentity(employeeId: string, jobId: string, dto: EmployeeAppIdentityDto) {
    this.assertLeadMayWriteCareRecord(employeeId, await this.loadJobForEmployee(employeeId, jobId));
    if (!['confirmed', 'mismatch'].includes(dto.result)) {
      validationError('result must be confirmed or mismatch');
    }
    const replay = await this.findIdempotentReplay(jobId, dto.idempotencyKey);
    if (replay) return { data: replay };

    const now = new Date().toISOString();
    const auditRecordId = newAuditRecordId();
    const identityConfirmed = dto.result === 'confirmed';
    const identityMismatch = dto.result === 'mismatch';
    const response = {
      identityConfirmed,
      identityMismatch,
      recordedAt: now,
      auditRecordId,
    };

    await this.mergeEmployeeAppMeta(jobId, (ea) => ({
      ...ea,
      identityConfirmed,
      identityMismatch,
      identity: {
        result: dto.result,
        method: dto.method ?? null,
        notes: dto.notes ?? null,
        deviceRecordedAt: dto.deviceRecordedAt,
        recordedByEmployeeId: employeeId,
        recordedAt: now,
        auditRecordId,
        officeAlerted: identityMismatch,
      },
      idempotency: {
        ...((ea.idempotency as Record<string, unknown>) ?? {}),
        [dto.idempotencyKey]: response,
      },
    }));
    // RC12 (X20): who the carer found, in the visit log.
    await this.visitTimeline.upsertEvent({
      scheduledJobId: jobId,
      eventType: 'identity',
      sourceType: 'identity',
      sourceId: `identity:${employeeId}`,
      title: identityConfirmed ? 'Identity confirmed' : 'Identity mismatch reported',
      detail:
        [dto.method ? `Method: ${dto.method}` : null, dto.notes?.trim() || null]
          .filter(Boolean)
          .join('\n') || null,
      tone: identityConfirmed ? 'success' : 'danger',
      occurredAt: parseOccurredAt(dto.deviceRecordedAt, new Date(now)),
      createdByEmployeeId: employeeId,
    });

    return { data: response };
  }

  async acknowledgeHandover(
    employeeId: string,
    jobId: string,
    dto: EmployeeAppHandoverAcknowledgeDto,
  ) {
    await this.loadJobForEmployee(employeeId, jobId);
    const replay = await this.findIdempotentReplay(jobId, dto.idempotencyKey);
    if (replay) return { data: replay };

    const auditRecordId = newAuditRecordId();
    const response = {
      acknowledged: true,
      acknowledgedAt: dto.acknowledgedAt,
      auditRecordId,
    };

    await this.mergeEmployeeAppMeta(jobId, (ea) => ({
      ...ea,
      handoverAcknowledged: true,
      handoverAcknowledgedAt: dto.acknowledgedAt,
      handoverAcknowledgedByEmployeeId: employeeId,
      lastHandover:
        typeof ea.lastHandover === 'object' && ea.lastHandover
          ? {
              ...(ea.lastHandover as Record<string, unknown>),
              acknowledged: true,
              acknowledgedAt: dto.acknowledgedAt,
            }
          : ea.lastHandover,
      idempotency: {
        ...((ea.idempotency as Record<string, unknown>) ?? {}),
        [dto.idempotencyKey]: response,
      },
    }));
    // RC12 (X20): the carer read the last handover before starting care.
    await this.visitTimeline.upsertEvent({
      scheduledJobId: jobId,
      eventType: 'handover',
      sourceType: 'handover',
      sourceId: `handover_ack:${employeeId}`,
      title: 'Read the last handover',
      tone: 'teal',
      occurredAt: parseOccurredAt(dto.acknowledgedAt, new Date()),
      createdByEmployeeId: employeeId,
    });

    return { data: response };
  }

  /**
   * Metadata for the mobile “Record visit outcome” screen — mirrors schedule-jobs
   * Complete dialog outcomes carers are allowed to set.
   */
  async getCompletionOptions(employeeId: string, jobId: string) {
    const ctx = await this.loadJobForEmployee(employeeId, jobId);
    const visit = ctx.primaryVisit;
    const job = ctx.job;

    const closed =
      job.status === ScheduledJobStatus.COMPLETED ||
      job.status === ScheduledJobStatus.NOT_DELIVERED ||
      job.status === ScheduledJobStatus.CANCELLED ||
      job.status === ScheduledJobStatus.CALLED_OFF ||
      visit.status === ScheduledVisitStatus.COMPLETED ||
      visit.status === ScheduledVisitStatus.NOT_DELIVERED ||
      visit.status === ScheduledVisitStatus.CANCELLED ||
      visit.status === ScheduledVisitStatus.CALLED_OFF;

    const plannedEnd =
      visit.scheduledEndDateTime ??
      job.scheduledEndDateTime ??
      (job.estimatedDurationMinutes
        ? new Date(
            visit.scheduledStartDateTime.getTime() + job.estimatedDurationMinutes * 60_000,
          )
        : null);

    const defaultStatus = isEmployeeAppCompletionStatus(visit.status)
      ? visit.status
      : ScheduledVisitStatus.COMPLETED;

    const [taskRaw, medProgress, obsCount, bodyMapHandover, prnCount] = await Promise.all([
      this.housekeeping.getVisitJobTasks('', jobId).catch(() => ({
        data: {
          tasks: [] as Array<Record<string, unknown>>,
          medicationRoundCode: null as string | null,
          roundLabel: null as string | null,
        },
      })),
      this.resolveMedicationProgress(ctx),
      this.countVisitObservations(
        job.serviceUserId,
        visit.actualStartDateTime ?? visit.scheduledStartDateTime,
        jobId,
        visit.actualEndDateTime,
      ),
      this.bodyMap.handoverPreview(job.serviceUserId).catch(() => null),
      this.prisma.serviceUserMedication.count({
        where: {
          serviceUserId: job.serviceUserId,
          deletedAt: null,
          isActive: true,
          status: MedicationRecordStatus.ACTIVE,
          medicationKind: MedicationKind.PRN,
        },
      }),
    ]);

    const taskRows = (taskRaw.data.tasks as Array<Record<string, unknown>>) ?? [];
    const tasks = taskRows.map((task) => {
      const isCompleted = isVisitTaskAddressed({
        outcome: typeof task.outcome === 'string' ? task.outcome : null,
        isCompleted: Boolean(task.isCompleted),
        recordedValue: task.recordedValue != null ? String(task.recordedValue) : null,
        notes: task.notes != null ? String(task.notes) : null,
      });
      return {
        assignmentId: (task.assignmentId as string | null) ?? null,
        taskCatalogueTaskId: String(task.taskCatalogueTaskId ?? ''),
        name: String(task.name ?? ''),
        isExtra: Boolean(task.isExtra),
        isCompleted,
      };
    });
    const tasksDone = tasks.filter((t) => t.isCompleted).length;
    const remainingTasks = Math.max(0, tasks.length - tasksDone);
    const allTasksComplete = tasks.length === 0 || remainingTasks === 0;
    const incompleteRequired = tasks
      .filter((t) => !t.isCompleted)
      .map((t) => ({
        assignmentId: t.assignmentId,
        taskCatalogueTaskId: t.taskCatalogueTaskId,
        name: t.name,
      }));

    const medsDue = medProgress.dueCount;
    const medsGiven = medProgress.givenCount;
    const medsRemaining = Math.max(0, medsDue - medsGiven);
    const hasScheduledMeds = medsDue > 0;
    const hasPrnMeds = prnCount > 0;
    // hasAny reflects actual due/PRN meds — not the overloaded visit-plan round label.
    const hasMedications = hasScheduledMeds || hasPrnMeds;
    const hasTasks = tasks.length > 0;
    const hasObservations = obsCount > 0;
    const bodyMapActive = bodyMapHandover?.activeCount ?? 0;
    const bodyMapHighRisk = bodyMapHandover?.highRiskCount ?? 0;
    const hasBodyMap = bodyMapActive > 0;

    const checklist = {
      tasks: {
        hasAny: hasTasks,
        total: tasks.length,
        done: tasksDone,
        remaining: Math.max(0, tasks.length - tasksDone),
        requiredTotal: tasks.length,
        requiredDone: tasksDone,
        requiredRemaining: remainingTasks,
        optionalTotal: 0,
        incompleteRequired,
        allRequiredComplete: allTasksComplete,
      },
      medications: {
        hasAny: hasMedications,
        medicationRequiredOnVisit: Boolean(visit.medicationRequired),
        roundCode: ctx.medicationRoundCode ?? taskRaw.data.medicationRoundCode ?? null,
        roundLabel: taskRaw.data.roundLabel ?? null,
        scheduledDue: medsDue,
        scheduledGiven: medsGiven,
        scheduledRemaining: medsRemaining,
        prnAvailable: prnCount,
        allScheduledGiven: medsDue === 0 || medsGiven >= medsDue,
      },
      observations: {
        hasAny: hasObservations,
        recordedCount: obsCount,
      },
      bodyMap: {
        hasAny: hasBodyMap,
        activeCount: bodyMapActive,
        highRiskCount: bodyMapHighRisk,
      },
      summary: {
        hasTasks,
        hasMedications,
        hasObservations,
        hasBodyMap,
        pendingRequiredTasks: remainingTasks,
        pendingScheduledMeds: medsRemaining,
        readyForComplete: allTasksComplete && (medsDue === 0 || medsGiven >= medsDue),
      },
      tabs: [
        {
          id: 'tasks',
          label: 'Tasks',
          hasContent: hasTasks,
          incomplete: remainingTasks > 0,
          countLabel: hasTasks ? `${tasksDone}/${tasks.length}` : null,
        },
        {
          id: 'mar',
          label: 'MAR',
          hasContent: hasMedications,
          incomplete: medsRemaining > 0,
          countLabel: hasScheduledMeds
            ? `${medsGiven}/${medsDue}`
            : hasPrnMeds
              ? `${prnCount} PRN`
              : null,
        },
        {
          id: 'obs',
          label: 'Obs',
          hasContent: hasObservations,
          incomplete: false,
          countLabel: hasObservations ? String(obsCount) : null,
        },
        {
          id: 'body-map',
          label: 'Body map',
          hasContent: hasBodyMap,
          incomplete: bodyMapHighRisk > 0,
          countLabel: hasBodyMap ? String(bodyMapActive) : null,
        },
      ],
    };

    return {
      data: {
        jobId: job.id,
        visitId: visit.id,
        canComplete: !closed,
        closedReason: closed ? `Visit is already ${visit.status}` : null,
        currentStatus: visit.status,
        jobStatus: job.status,
        defaultStatus,
        outcomes: EMPLOYEE_APP_COMPLETION_OUTCOMES,
        timingExceptionReasons: employeeAppTimingExceptionReasons(),
        planned: {
          startIso: visit.scheduledStartDateTime.toISOString(),
          endIso: plannedEnd?.toISOString() ?? null,
          startLabel: formatHmInTimeZone(visit.scheduledStartDateTime, ctx.timeZone),
          endLabel: plannedEnd ? formatHmInTimeZone(plannedEnd, ctx.timeZone) : null,
        },
        actual: {
          startIso: visit.actualStartDateTime?.toISOString() ?? null,
          endIso: visit.actualEndDateTime?.toISOString() ?? null,
          startLabel: visit.actualStartDateTime
            ? formatHmInTimeZone(visit.actualStartDateTime, ctx.timeZone)
            : null,
          endLabel: visit.actualEndDateTime
            ? formatHmInTimeZone(visit.actualEndDateTime, ctx.timeZone)
            : null,
        },
        checklist,
        hints: {
          useCheckInFirst: !visit.actualStartDateTime && visit.status === ScheduledVisitStatus.PLANNED,
          requiresActualTimesFor: ['COMPLETED', 'PARTIALLY_COMPLETED'],
          cancelCallOffViaOffice: true,
          completeIncompleteTasksVia: hasTasks
            ? 'PATCH /employee-app/visits/{jobId}/tasks'
            : null,
          completeMedicationsVia: hasMedications
            ? 'GET /employee-app/visits/{jobId}/medication'
            : null,
        },
      },
    };
  }

  private async loadJobForEmployee(employeeId: string, jobId: string): Promise<{
    job: VisitJobRow;
    primaryVisit: VisitJobRow['visits'][number];
    medicationRoundCode: string | null;
    employeeAppMeta: Record<string, unknown>;
    checkIn: Record<string, unknown> | null;
    identityConfirmed: boolean;
    allocationId: string | null;
    timeZone: string;
  }> {
    const [job, timeZone] = await Promise.all([
      this.prisma.scheduledJob.findFirst({
      where: {
        id: jobId,
        deletedAt: null,
        isActive: true,
        status: { notIn: EXCLUDED_JOB_STATUSES },
        allocations: {
          some: {
            employeeId,
            deletedAt: null,
            isActive: true,
            status: { in: ACTIVE_ALLOCATION },
          },
        },
      },
      include: {
        serviceUser: {
          select: {
            id: true,
            firstName: true,
            lastName: true,
            preferredName: true,
            dateOfBirth: true,
            nhsNumber: true,
            address: {
              select: {
                addressLine1: true,
                addressLine2: true,
                town: true,
                county: true,
                postcode: true,
                latitude: true,
                longitude: true,
                accessInstructions: true,
                keySafeNumber: true,
                accessMethod: true,
                keySafeLocation: true,
                deletedAt: true,
              },
            },
          },
        },
        visits: {
          where: { deletedAt: null, isActive: true },
          orderBy: { scheduledStartDateTime: 'asc' },
          select: {
            id: true,
            visitName: true,
            status: true,
            scheduledStartDateTime: true,
            scheduledEndDateTime: true,
            actualStartDateTime: true,
            actualEndDateTime: true,
            medicationRequired: true,
            notes: true,
            // Typed delivery record (D1 / RC11).
            deliveryOutcome: true,
            notDeliveredReasonCode: true,
            notDeliveredNotes: true,
            visitPlanSlot: {
              select: {
                slotCode: true,
                medicationRoundCode: true,
                nightDuty: true,
                timeCritical: true,
                timeToleranceMinutes: true,
              },
            },
          },
        },
        allocations: {
          where: { deletedAt: null, isActive: true },
          // Stable order: lead fallback + co-carer list never flip after an update.
          orderBy: [{ allocatedAt: 'asc' }, { id: 'asc' }],
          select: {
            id: true,
            status: true,
            employeeId: true,
            isLeadCarer: true,
            allocatedAt: true,
            actualStartDateTime: true,
            actualEndDateTime: true,
            scheduledStartDateTime: true,
            scheduledEndDateTime: true,
            durationMinutes: true,
            employee: {
              select: {
                id: true,
                personalDetail: { select: { firstName: true, lastName: true } },
              },
            },
          },
        },
      },
    }),
      this.orgSettings.getOperationalTimezone(),
    ]);

    if (!job) {
      const exists = await this.prisma.scheduledJob.findFirst({
        where: { id: jobId, deletedAt: null, isActive: true },
        select: { id: true },
      });
      if (exists) throw new ForbiddenException('You are not allocated to this visit');
      throw new NotFoundException('Visit not found');
    }

    const primaryVisit = job.visits[0];
    if (!primaryVisit) {
      // Can't happen for jobs created since RC9 (job and visit are written together); a
      // data problem the carer can't fix, so tell them who can.
      throw new ConflictException({
        code: 'VISIT_NOT_SET_UP',
        message: "This visit isn't set up yet. Call the office.",
      });
    }

    const metadata = this.parseMetadata(job.metadata);
    const employeeAppMeta =
      typeof metadata.employeeApp === 'object' && metadata.employeeApp
        ? (metadata.employeeApp as Record<string, unknown>)
        : {};
    const checkIn =
      typeof employeeAppMeta.checkIn === 'object' && employeeAppMeta.checkIn
        ? (employeeAppMeta.checkIn as Record<string, unknown>)
        : null;

    const allocationId =
      job.allocations.find((a) => a.employeeId === employeeId)?.id ?? null;

    return {
      job,
      primaryVisit,
      medicationRoundCode: resolveJobMedicationRoundCode(job.visits),
      employeeAppMeta,
      checkIn,
      identityConfirmed: Boolean(employeeAppMeta.identityConfirmed ?? checkIn?.identityConfirmed),
      allocationId,
      timeZone,
    };
  }

  private async buildShell(
    ctx: Awaited<ReturnType<typeof this.loadJobForEmployee>>,
    progress: Awaited<ReturnType<typeof this.resolveProgress>>,
    medProgress?: { dueCount: number; givenCount: number },
    employeeId?: string,
    geofenceSettings?: { allowedRadiusMeters: number },
  ) {
    const su = ctx.job.serviceUser;
    const visit = ctx.primaryVisit;
    const fullName = displayName(su.firstName, su.lastName);
    const myAllocation = employeeId
      ? ctx.job.allocations.find((a) => a.employeeId === employeeId)
      : null;
    const multiCarerVisit = isMultiCarerVisit(ctx.job.requiredCarers, ctx.job.allocations);
    const resolved = resolveAllocationWindow(
      myAllocation
        ? {
            scheduledStartDateTime: myAllocation.scheduledStartDateTime ?? null,
            scheduledEndDateTime: myAllocation.scheduledEndDateTime ?? null,
            durationMinutes: myAllocation.durationMinutes ?? null,
          }
        : null,
      {
        scheduledStartDateTime: visit.scheduledStartDateTime,
        scheduledEndDateTime: visit.scheduledEndDateTime,
        estimatedDurationMinutes: ctx.job.estimatedDurationMinutes,
      },
    );
    const scheduledStart = formatHmInTimeZone(resolved.start, ctx.timeZone);
    const scheduledEnd = formatHmInTimeZone(resolved.end, ctx.timeZone);
    const checkedInAt =
      (multiCarerVisit
        ? myAllocation?.actualStartDateTime
        : null) ??
      visit.actualStartDateTime ??
      (ctx.checkIn?.checkedInAt ? new Date(String(ctx.checkIn.checkedInAt)) : null);
    const isCheckedIn = multiCarerVisit
      ? Boolean(myAllocation?.actualStartDateTime) ||
        Boolean(
          employeeId &&
            typeof ctx.employeeAppMeta.checkIns === 'object' &&
            ctx.employeeAppMeta.checkIns &&
            (ctx.employeeAppMeta.checkIns as Record<string, unknown>)[employeeId],
        )
      : visit.status === ScheduledVisitStatus.STARTED ||
        Boolean(visit.actualStartDateTime);

    const address =
      su.address && !su.address.deletedAt
        ? {
            line1: su.address.addressLine1 ?? null,
            line2: su.address.addressLine2 ?? null,
            town: su.address.town ?? null,
            county: su.address.county ?? null,
            postcode: su.address.postcode ?? null,
            latitude: formatCoord4(
              su.address.latitude != null ? Number(su.address.latitude) : null,
            ),
            longitude: formatCoord4(
              su.address.longitude != null ? Number(su.address.longitude) : null,
            ),
          }
        : null;
    const serviceUserLatitude =
      su.address && !su.address.deletedAt && su.address.latitude != null
        ? roundCoord4(Number(su.address.latitude))
        : null;
    const serviceUserLongitude =
      su.address && !su.address.deletedAt && su.address.longitude != null
        ? roundCoord4(Number(su.address.longitude))
        : null;
    const jobLatitude =
      ctx.job.latitude != null ? roundCoord4(Number(ctx.job.latitude)) : null;
    const jobLongitude =
      ctx.job.longitude != null ? roundCoord4(Number(ctx.job.longitude)) : null;
    /** Prefer job pin when set; otherwise service-user address (same rule as geofence). */
    const destinationLatitude = jobLatitude ?? serviceUserLatitude;
    const destinationLongitude = jobLongitude ?? serviceUserLongitude;
    const allowedRadiusMeters =
      geofenceSettings?.allowedRadiusMeters ?? DEFAULT_GEOFENCE_DISTANCE_METERS;
    const nightDuty = resolveStoredNightDuty({
      slotNightDuty: visit.visitPlanSlot?.nightDuty,
      jobMetadata: ctx.job.metadata,
    });
    const visitRefById = await loadVisitRefsByScheduledVisitIds(this.prisma, [visit.id]);
    const visitRef =
      visitRefById.get(visit.id) ??
      (await this.visitReconciliations.issueVisitRef(visit.id));
    const jobMeta = this.parseMetadata(ctx.job.metadata);
    const deliveryResetAt =
      typeof jobMeta.deliveryResetAt === 'string' ? jobMeta.deliveryResetAt : null;
    const taskResets = parseTaskResets(jobMeta.taskResets);

    return {
      jobId: ctx.job.id,
      visitId: visit.id,
      visitRef: visitRef ?? null,
      clientId: su.id,
      organisationTimezone: ctx.timeZone,
      client: {
        name: fullName,
        initials: initialsFromName(su.firstName, su.lastName),
        dateOfBirth: su.dateOfBirth ? formatDob(su.dateOfBirth) : null,
        dateOfBirthIso: su.dateOfBirth?.toISOString().slice(0, 10) ?? null,
        nhsNumber: su.nhsNumber ?? null,
        latitude: formatCoord4(serviceUserLatitude),
        longitude: formatCoord4(serviceUserLongitude),
        address,
      },
      visitWindow: {
        scheduledStart,
        scheduledEnd,
        label:
          scheduledEnd != null ? `${scheduledStart}–${scheduledEnd}` : scheduledStart,
        scheduledStartIso: visit.scheduledStartDateTime.toISOString(),
        scheduledEndIso: visit.scheduledEndDateTime?.toISOString() ?? null,
      },
      visitName: visit.visitName,
      nightDuty,
      nightDutyLabel: nightDutyAppLabel(nightDuty),
      isOvernight:
        jobMetadataIsOvernight(ctx.job.metadata) ||
        (visit.scheduledEndDateTime != null &&
          dayKeyInTimeZone(visit.scheduledStartDateTime, ctx.timeZone) !==
            dayKeyInTimeZone(visit.scheduledEndDateTime, ctx.timeZone)),
      status: mapUiStatus(ctx.job.status, visit.status),
      identityConfirmed: ctx.identityConfirmed,
      identityBadge: ctx.identityConfirmed ? { label: 'ID', tone: 'success' as Tone } : null,
      isCheckedIn,
      checkedInAt: checkedInAt?.toISOString() ?? null,
      checkedInLabel: checkedInAt ? `In ${formatHmInTimeZone(checkedInAt, ctx.timeZone)}` : null,
      deliveryResetAt,
      taskResets,
      progress: this.buildProgress(progress, medProgress),
      location: buildShellLocation({
        latitude: destinationLatitude,
        longitude: destinationLongitude,
        allowedRadiusMeters,
      }),
      ...this.buildCoCarerShellFields(
        ctx.job.allocations,
        ctx.job.requiredCarers,
        employeeId,
        ctx.employeeAppMeta,
        visit.status,
      ),
      requiredCarers: ctx.job.requiredCarers,
      myRole: employeeId
        ? resolveCarerRole(employeeId, ctx.job.requiredCarers, ctx.job.allocations)
        : null,
    };
  }

  private buildCoCarerShellFields(
    allocations: VisitJobRow['allocations'],
    requiredCarers: number,
    employeeId?: string,
    employeeAppMeta?: Record<string, unknown>,
    visitStatus?: string,
  ) {
    const activeCoCarers = allocations.filter((a) => ACTIVE_ALLOCATION.includes(a.status));
    const multiCarer = activeCoCarers.length >= 2 || requiredCarers >= 2;
    const leadId = resolveLeadEmployeeId(requiredCarers, allocations);
    const presenceMap = readCoCarerPresenceMap(employeeAppMeta);
    const autoClosedMap = readSupportAutoClosed(employeeAppMeta);

    const coCarers = activeCoCarers.map((a) => {
      const name = displayName(
        a.employee.personalDetail?.firstName,
        a.employee.personalDetail?.lastName,
      );
      const checkedInAt = allocationIso(a.actualStartDateTime);
      const checkedOutAt = allocationIso(a.actualEndDateTime);
      const presence: CoCarerPresenceRecord | undefined = presenceMap[a.employeeId];
      const base = {
        employeeId: a.employeeId,
        name,
        isYou: employeeId ? a.employeeId === employeeId : false,
      };
      if (!multiCarer) return base;

      const isLead = leadId != null && a.employeeId === leadId;
      return {
        ...base,
        isLeadCarer: isLead,
        role: isLead ? ('lead' as const) : ('support' as const),
        // Currently on site: clocked in and not yet clocked out.
        isCheckedIn: Boolean(checkedInAt) && !checkedOutAt,
        checkedInAt,
        checkedOutAt,
        // Support clock-out set by the system at the lead's clock-out.
        checkedOutAutoClosed: Boolean(checkedOutAt && autoClosedMap[a.employeeId]),
        // Partner presence (mark arrived/left) — independent of ECM clock-in.
        present: presence ? presence.present : null,
        arrivedAt: presence?.arrivedAt ?? null,
        leftAt: presence?.leftAt ?? null,
      };
    });
    const leadAllocation =
      multiCarer && leadId
        ? activeCoCarers.find((a) => a.employeeId === leadId) ?? activeCoCarers[0] ?? null
        : null;
    const leadCarer = leadAllocation
      ? {
          employeeId: leadAllocation.employeeId,
          name: displayName(
            leadAllocation.employee.personalDetail?.firstName,
            leadAllocation.employee.personalDetail?.lastName,
          ),
          isYou: employeeId ? leadAllocation.employeeId === employeeId : false,
        }
      : null;

    const supportClockedOutBeforeLeadComplete =
      visitStatus != null
        ? buildSupportClockedOutBeforeLeadComplete({
            requiredCarers,
            allocations,
            visitStatus,
            viewingEmployeeId: employeeId,
          })
        : null;

    return {
      coCarers,
      leadCarer,
      ...(supportClockedOutBeforeLeadComplete
        ? { supportClockedOutBeforeLeadComplete }
        : {}),
    };
  }

  /** Visit-area radius the app shows and checks against — from the organisation settings. */
  private async loadGeofenceSettings() {
    const settings = await this.prisma.organisationGeneralSettings.findFirst({
      select: { domGeofenceDistanceMeters: true, domGeofenceToleranceMeters: true },
    });
    return { allowedRadiusMeters: resolveCarerGeofenceRadiusMeters(settings) };
  }

  private async loadCheckInMethodFlags() {
    const settings = await this.prisma.organisationGeneralSettings.findFirst({
      select: {
        domCheckInGpsEnabled: true,
        domCheckInManualEnabled: true,
        domCheckInNfcEnabled: true,
        domCheckInQrEnabled: true,
      },
    });
    return {
      domCheckInGpsEnabled: settings?.domCheckInGpsEnabled,
      domCheckInManualEnabled: settings?.domCheckInManualEnabled,
      domCheckInNfcEnabled: settings?.domCheckInNfcEnabled,
      domCheckInQrEnabled: settings?.domCheckInQrEnabled,
    };
  }

  /** App rejected a tag locally (often offline) — record it for the office. */
  async reportNfcTagMismatch(
    employeeId: string,
    jobId: string,
    dto: EmployeeAppNfcTagMismatchDto,
  ) {
    const ctx = await this.loadJobForEmployee(employeeId, jobId);
    const uid = normalizeNfcTagUid(dto.nfcTagUid);
    if (!uid) validationError('nfcTagUid must be a tag UID in hex.');
    const isClientTag = await this.prisma.serviceUserNfcTag.findFirst({
      where: { serviceUserId: ctx.job.serviceUserId, uid, status: 'ACTIVE', deletedAt: null },
      select: { id: true },
    });
    if (isClientTag) return { data: { recorded: false } };
    const scannedAt = dto.deviceRecordedAt ? new Date(dto.deviceRecordedAt) : undefined;
    await this.raiseNfcMismatchSafe(
      ctx.job.serviceUserId,
      uid,
      jobId,
      employeeId,
      'APP_REPORT',
      scannedAt && !Number.isNaN(scannedAt.getTime()) ? scannedAt : undefined,
    );
    return { data: { recorded: true } };
  }

  /** Never let exception bookkeeping change the carer's response. */
  private async raiseNfcMismatchSafe(
    serviceUserId: string,
    uid: string,
    jobId: string,
    employeeId: string,
    source: 'CHECK_IN' | 'APP_REPORT',
    scannedAt: Date = new Date(),
  ) {
    try {
      // A registered tag scanned in the wrong place goes into that tag's history.
      const known = await this.prisma.serviceUserNfcTag.findFirst({
        where: { uid, deletedAt: null },
        orderBy: [{ status: 'asc' }, { updatedAt: 'desc' }],
        select: { id: true, serviceUserId: true },
      });
      if (known) {
        await this.prisma.serviceUserNfcTagScan.create({
          data: {
            tagId: known.id,
            scheduledJobId: jobId,
            visitServiceUserId: serviceUserId,
            employeeId,
            result: known.serviceUserId === serviceUserId ? 'INACTIVE' : 'WRONG_CLIENT',
            source,
            scannedAt,
          },
        });
      }
    } catch (err) {
      this.logger.warn(`NFC scan history not recorded job=${jobId}: ${String(err)}`);
    }
    try {
      await this.ecmExceptions.raiseNfcTagMismatch({
        scheduledJobId: jobId,
        employeeId,
        uid,
        source,
        detail: await this.describeNfcMismatch(serviceUserId, uid),
      });
    } catch (err) {
      this.logger.warn(`NFC mismatch exception not recorded job=${jobId}: ${String(err)}`);
    }
  }

  /** Office-facing reason a scanned tag was not accepted. */
  private async describeNfcMismatch(serviceUserId: string, uid: string): Promise<string> {
    const shown = formatNfcTagUid(uid);
    const own = await this.prisma.serviceUserNfcTag.findFirst({
      where: { serviceUserId, uid, deletedAt: null },
      select: { label: true, status: true },
    });
    if (own) {
      return `Tag ${shown} ("${own.label}") is marked ${own.status.toLowerCase()} for this client.`;
    }
    const elsewhere = await this.prisma.serviceUserNfcTag.findFirst({
      where: { uid, status: 'ACTIVE', deletedAt: null },
      select: { label: true, serviceUser: { select: { firstName: true, lastName: true } } },
    });
    if (elsewhere) {
      const who = [elsewhere.serviceUser.firstName, elsewhere.serviceUser.lastName]
        .filter(Boolean)
        .join(' ');
      return `Tag ${shown} belongs to another client (${who || 'unknown'}, "${elsewhere.label}").`;
    }
    return `Tag ${shown} is not registered to any client.`;
  }

  /** Active, non-deleted NFC tags fixed in this service user's home. */
  private async loadActiveNfcTags(serviceUserId: string) {
    return this.prisma.serviceUserNfcTag.findMany({
      where: { serviceUserId, status: 'ACTIVE', deletedAt: null },
      select: { id: true, uid: true, label: true },
    });
  }

  /**
   * NFC check-in: the scanned UID must be an ACTIVE tag of this visit's client.
   * A wrong client's tag, a lost/retired tag or an unknown tag is rejected so
   * NFC always proves the carer was at this address.
   */
  private async resolveCheckInNfcTag(
    serviceUserId: string,
    rawUid: string | null | undefined,
    jobId: string,
    employeeId: string,
  ) {
    const uid = normalizeNfcTagUid(rawUid);
    if (!uid) {
      validationError('Scan the NFC tag in the client’s home to clock in with NFC.');
    }
    const tag = await this.prisma.serviceUserNfcTag.findFirst({
      where: { serviceUserId, uid, status: 'ACTIVE', deletedAt: null },
      select: { id: true, label: true },
    });
    if (!tag) {
      await this.raiseNfcMismatchSafe(serviceUserId, uid, jobId, employeeId, 'CHECK_IN');
      contractError(
        'NFC_TAG_NOT_RECOGNISED',
        'This tag is not registered for this client. Scan the client’s tag, or clock in with GPS.',
      );
    }
    return tag;
  }

  private async assertCheckInMethodEnabled(
    method?: string,
    jobId?: string,
    employeeId?: string,
  ) {
    const enabled = resolveEnabledCheckInMethods(await this.loadCheckInMethodFlags());
    if (isCheckInMethodEnabled(method, enabled)) return;
    if (normalizeCheckInMethod(method) === 'MANUAL' && jobId && employeeId) {
      const grant = await this.checkInMethodGrants.findActiveAuthorised(jobId, employeeId);
      if (grant) return;
    }
    validationError(
      'This check-in method is not enabled for your organisation.',
    );
  }

  /** RC2 / U10 / X1: the reason for a carer-app Manual check-in (null for other methods). */
  private async resolveManualReasonForCheckIn(
    dto: EmployeeAppVisitCheckInDto,
    jobId: string,
    employeeId: string,
  ): Promise<ResolvedManualCheckInReason | null> {
    if (normalizeCheckInMethod(dto.method) !== 'MANUAL') return null;
    const [grant, catalogue] = await Promise.all([
      this.checkInMethodGrants.findActiveAuthorised(jobId, employeeId),
      this.prisma.visitManualAuthorisationReasonCatalog.findMany({
        select: { code: true, label: true, requiresNotes: true, isActive: true },
      }),
    ]);
    const verdict = resolveManualCheckInReason({
      carerReasonCode: dto.manualOverrideReasonCode,
      carerNotes: dto.manualOverrideNotes,
      grant: grant ?? null,
      catalogue,
    });
    if (!verdict.ok) validationError(verdict.message);
    return verdict.reason;
  }

  /** RC2 / U10: the one manual-reason list (office catalogue) for the app's Manual check-in. */
  private async manualCheckInReasonsForApp() {
    return this.prisma.visitManualAuthorisationReasonCatalog.findMany({
      where: { isActive: true },
      orderBy: [{ sortOrder: 'asc' }, { label: 'asc' }],
      select: { code: true, label: true, requiresNotes: true },
    });
  }

  private buildProgress(
    progress: { tasksDone: number; tasksTotal: number; obsCount?: number },
    medProgress?: { dueCount: number; givenCount: number; recordedCount?: number },
  ) {
    const tasksPercent =
      progress.tasksTotal === 0
        ? 0
        : Math.round((progress.tasksDone / progress.tasksTotal) * 100);
    return {
      tasksDone: progress.tasksDone,
      tasksTotal: progress.tasksTotal,
      tasksLabel: `${progress.tasksDone}/${progress.tasksTotal} done`,
      tasksPercent,
      medsDone: medProgress?.givenCount ?? 0,
      medsTotal: medProgress?.dueCount ?? 0,
      // RT6: doses with any outcome (a refusal included), the clock-out rule's first check.
      medsRecorded: medProgress?.recordedCount ?? medProgress?.givenCount ?? 0,
      medsLabel:
        medProgress != null
          ? `${medProgress.givenCount}/${medProgress.dueCount}`
          : '0/0',
      obsCount: progress.obsCount ?? 0,
    };
  }

  /**
   * Planned tasks on this visit: placed by due time across the client's day (covering visit,
   * else nearest visit), plus any already recorded on the visit.
   */
  private async loadVisitWindowAssignments(input: {
    serviceUserId: string;
    visitStart: Date;
    visitEnd: Date | null;
    timeZone: string;
    medicationRoundCode: string | null;
    jobId: string;
  }) {
    const [assignments, taskCtx, recorded] = await Promise.all([
      this.prisma.serviceUserVisitTaskAssignment.findMany({
        where: { serviceUserId: input.serviceUserId, deletedAt: null, isActive: true },
        orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
        include: {
          task: {
            select: {
              id: true,
              name: true,
              flagsJson: true,
              category: { select: { group: { select: { code: true } } } },
            },
          },
        },
      }),
      loadVisitTaskPlacement(
        this.prisma,
        [
          {
            id: input.jobId,
            serviceUserId: input.serviceUserId,
            start: input.visitStart,
            end: input.visitEnd,
          },
        ],
        input.timeZone,
      ),
      this.prisma.scheduledVisitTaskCompletion.findMany({
        where: { supersededByResetId: null, scheduledJobId: input.jobId, assignmentId: { not: null } },
        select: { assignmentId: true },
      }),
    ]);
    const placed = new Set((taskCtx.byJob.get(input.jobId) ?? []).map((p) => p.assignmentId));
    const recordedIds = new Set(recorded.map((r) => r.assignmentId));
    return assignments.filter((a) => placed.has(a.id) || recordedIds.has(a.id));
  }

  private async resolveProgress(ctx: Awaited<ReturnType<typeof this.loadJobForEmployee>>) {
    const since =
      ctx.primaryVisit.actualStartDateTime ?? ctx.primaryVisit.scheduledStartDateTime;

    const [windowAssignments, completions, obsCount] = await Promise.all([
      this.loadVisitWindowAssignments({
        serviceUserId: ctx.job.serviceUserId,
        visitStart: ctx.primaryVisit.scheduledStartDateTime,
        visitEnd: ctx.primaryVisit.scheduledEndDateTime ?? ctx.job.scheduledEndDateTime ?? null,
        timeZone: ctx.timeZone,
        medicationRoundCode: resolveJobMedicationRoundCode(ctx.job.visits),
        jobId: ctx.job.id,
      }),
      this.prisma.scheduledVisitTaskCompletion.findMany({
        where: { supersededByResetId: null, scheduledJobId: ctx.job.id },
        select: {
          assignmentId: true,
          isCompleted: true,
          recordedValue: true,
          notes: true,
        },
      }),
      this.countVisitObservations(
        ctx.job.serviceUserId,
        since,
        ctx.job.id,
        ctx.primaryVisit.actualEndDateTime,
      ),
    ]);

    // Org-local calendar day of the visit (UTC-midnight label) for weekday task rules.
    const visitDay = new Date(
      `${dayKeyInTimeZone(ctx.primaryVisit.scheduledStartDateTime, ctx.timeZone)}T00:00:00.000Z`,
    );
    const plannedAssignmentIds = windowAssignments
      .filter((a) => {
        if (completions.some((c) => c.assignmentId === a.id)) return true;
        return visitTaskMatchesDay(pickScheduleFromAssignment(a), visitDay, visitDay);
      })
      .map((a) => a.id);

    // Same formula as Home (`buildVisitTaskProgressByJobId`) — completion rows only.
    const progress = computeVisitTaskProgress({
      plannedAssignmentIds,
      completions,
    });

    return {
      tasksDone: progress.completed,
      tasksTotal: progress.total,
      obsCount,
    };
  }

  /**
   * When an Obs-linked visit task is completed with a reading, mirror it into observations
   * so Tasks + Obs tabs stay consistent.
   */
  /**
   * TK3: an entry above the office's per-entry maximum. Refused only when the carer did not
   * confirm and the office chose "Refuse"; otherwise returns what to keep on the payload.
   */
  private async checkObservationEntryMax(input: {
    serviceUserId: string;
    observationTypeCode: string;
    payload: Record<string, unknown>;
    numericValue: number | null | undefined;
    confirmed: boolean;
  }): Promise<Record<string, unknown> | null> {
    const policy = await this.observationEntryMaxPolicyFor(input.serviceUserId);
    const result = evaluateObservationEntryMax({ ...input, ...policy });
    if (result.reject) {
      throw new BadRequestException({
        code: 'OBS_ENTRY_ABOVE_MAX',
        message: observationEntryMaxMessage(result.over),
        over: result.over,
      });
    }
    return result.mark;
  }

  private async observationEntryMaxPolicyFor(serviceUserId: string) {
    if (!this.carePolicies) {
      return {
        limits: Object.fromEntries(OBS_ENTRY_MAX_FIELDS.map((f) => [f.ruleKey, f.default])),
        unconfirmed: 'ACCEPT_AND_MARK',
      };
    }
    return this.carePolicies.observationEntryMaxPolicy(serviceUserId);
  }

  private async syncObservationFromCompletedTask(input: {
    employeeId: string;
    jobId: string;
    serviceUserId: string;
    visitId: string;
    taskName: string;
    groupCode?: string | null;
    flagsJson?: unknown;
    recordedValue?: string | null;
    notes?: string | null;
    payloadExtra?: Record<string, unknown> | null;
  }) {
    await syncObservationFromCompletedVisitTask(this.prisma, {
      payloadExtra: input.payloadExtra,
      serviceUserId: input.serviceUserId,
      jobId: input.jobId,
      visitId: input.visitId,
      taskName: input.taskName,
      groupCode: input.groupCode,
      flagsJson: input.flagsJson,
      recordedValue: input.recordedValue,
      notes: input.notes,
      recordedByEmployeeId: input.employeeId,
    });
  }

  /**
   * When every scheduled (non-PRN) dose for this visit window has been recorded,
   * mark eMAR-linked planned tasks (e.g. "Medication prompt") complete so Home
   * and Details share the same tasksDone count.
   */
  private async syncEmarLinkedTasksIfRoundComplete(input: {
    employeeId: string;
    /** Who the auto-completed task is credited to (the lead on a shared visit). */
    completedById?: string;
    jobId: string;
    serviceUserId: string;
    visitId: string;
    visitStart: Date;
    visitEnd: Date | null;
    timeZone: string;
    medicationRoundCode?: string | null;
  }) {
    if (!input.visitEnd) return;
    // X22: the organisation (or client) may want the carer to sign the task off separately.
    if ((await this.medicationPromptTask(input.serviceUserId)) !== 'AUTO_FROM_MAR') return;

    const visitDate = dayKeyInTimeZone(input.visitStart, input.timeZone);
    const { start, end } = operationalDayBounds(visitDate, input.timeZone);
    const startHm = formatHmInTimeZone(input.visitStart, input.timeZone);
    const endHm = formatHmInTimeZone(input.visitEnd, input.timeZone);

    const meds = await this.prisma.serviceUserMedication.findMany({
      where: {
        serviceUserId: input.serviceUserId,
        deletedAt: null,
        isActive: true,
        // JRY-145: a dose recorded on this visit still counts after the medicine is stopped.
        OR: [
          { status: MedicationRecordStatus.ACTIVE },
          { events: { some: { ...CURRENT_MAR_EVENT, visitId: input.visitId } } },
        ],
        medicationKind: { not: MedicationKind.PRN },
        schedules: {
          some: {
            deletedAt: null,
            isActive: true,
            dueTime: { not: null },
          },
        },
      },
      select: {
        id: true,
        medicationName: true,
        ...VISIT_DUE_MEDICATION_SELECT,
        schedules: {
          where: { deletedAt: null, isActive: true, dueTime: { not: null } },
          select: { dueTime: true, daysOfWeek: true },
        },
      },
    });
    const dueMeds = meds.filter(
      (m) => filterSchedulesDueOnVisit(m, visitDate, { startHm, endHm }).length > 0,
    );
    const dueCount = dueMeds.length;
    if (dueCount === 0) return;

    // X22: the latest record of each medicine's dose for THIS visit (several records for one dose
    // are one medicine; another dose of the same medicine that day does not count). Any recorded
    // outcome answers the prompt; a dose not given makes the task Partial (RT6 / D47).
    const visitWindow = { startHm, endHm };
    const picked = pickVisitDoseRecords(
      await this.prisma.medicationAdministrationEvent.findMany({
        where: {
          serviceUserId: input.serviceUserId,
          deletedAt: null,
          supersededAt: null,
          OR: [
            { scheduledDateTime: { gte: start, lte: end } },
            { actualDateTime: { gte: start, lte: end } },
          ],
          serviceUserMedicationId: { in: dueMeds.map((m) => m.id) },
        },
        orderBy: { createdAt: 'desc' },
        select: { ...VISIT_DOSE_RECORD_SELECT, status: true },
      }),
      new Map(dueMeds.map((m) => [m.id, dueTimesInVisitWindow(m.schedules, visitWindow)])),
      { visitId: input.visitId, window: visitWindow, timeZone: input.timeZone },
    );
    const fromMar = medicationPromptOutcomeFromMar(
      dueMeds.map((m) => ({ medicationId: m.id, name: m.medicationName })),
      new Map([...picked].map(([id, r]) => [id, r.status])),
    );
    if (!fromMar) return;

    // Visit tasks attach by clock window, same as the medicines checked above.
    const assignments = await this.loadVisitWindowAssignments({
      serviceUserId: input.serviceUserId,
      visitStart: input.visitStart,
      visitEnd: input.visitEnd,
      timeZone: input.timeZone,
      medicationRoundCode: input.medicationRoundCode ?? null,
      jobId: input.jobId,
    });

    const emarAssignments = assignments.filter((a) => {
      const link = resolveTaskModuleLink(
        a.task.name,
        a.task.category.group.code,
        true,
      );
      return link?.id === 'emar';
    });
    if (emarAssignments.length === 0) return;

    const now = new Date();
    for (const match of emarAssignments) {
      const existing = await this.prisma.scheduledVisitTaskCompletion.findFirst({
        where: { supersededByResetId: null, scheduledJobId: input.jobId, assignmentId: match.id },
      });
      // Do not overwrite an existing row — office unmark (isCompleted false)
      // must survive GET details. Heal only fills a missing completion.
      if (existing) continue;

      await this.prisma.scheduledVisitTaskCompletion.create({
        data: {
          scheduledJobId: input.jobId,
          assignmentId: match.id,
          taskCatalogueTaskId: match.task.id,
          medicationRoundCode:
            input.medicationRoundCode ?? match.medicationRoundCode ?? undefined,
          isAdHoc: false,
          isCompleted: fromMar.outcome === 'COMPLETED',
          recordedValue: fromMar.outcome,
          outcome: fromMar.outcome,
          notes: fromMar.notes,
          completedAt: now,
          completedById: input.completedById ?? input.employeeId,
        },
      });
      // Same visit history as a carer's task save, credited to the same carer.
      await this.visitTimeline.upsertEvent({
        scheduledJobId: input.jobId,
        eventType: 'task',
        sourceType: 'task',
        sourceId: match.id,
        title: String(match.task.name ?? 'Task').trim() || 'Task',
        detail: `${taskOutcomeTimelineDetail(fromMar.outcome)} (from the MAR)`,
        tone: taskOutcomeTimelineTone(fromMar.outcome),
        occurredAt: now,
        createdByEmployeeId: input.completedById ?? input.employeeId,
        writeIdempotencyKey: `mar-auto:${input.jobId}:${match.id}`,
      });
    }
  }

  /** When an observation is recorded, complete the matching planned visit task if any. */
  private async syncVisitTaskFromObservation(input: {
    employeeId: string;
    jobId: string;
    serviceUserId: string;
    medicationRoundCode: string | null;
    visitStart: Date;
    visitEnd: Date | null;
    timeZone: string;
    observationTypeCode: string;
    valueLabel?: string | null;
    notes?: string | null;
  }) {
    const assignments = await this.loadVisitWindowAssignments({
      serviceUserId: input.serviceUserId,
      visitStart: input.visitStart,
      visitEnd: input.visitEnd,
      timeZone: input.timeZone,
      medicationRoundCode: input.medicationRoundCode,
      jobId: input.jobId,
    });

    const match = assignments.find((a) => {
      const link = resolveTaskObsLink({
        name: a.task.name,
        groupCode: a.task.category.group.code,
        flagsJson: a.task.flagsJson,
      });
      return link?.observationTypeCode === input.observationTypeCode.toUpperCase();
    });
    if (!match) return;

    const existing = await this.prisma.scheduledVisitTaskCompletion.findFirst({
      where: { supersededByResetId: null, scheduledJobId: input.jobId, assignmentId: match.id },
    });
    if (existing?.isCompleted) return;

    const now = new Date();
    if (existing) {
      await this.prisma.scheduledVisitTaskCompletion.update({
        where: { id: existing.id },
        data: {
          isCompleted: true,
          recordedValue: input.valueLabel?.trim() || existing.recordedValue,
          outcome: 'COMPLETED',
          outcomeReasonCode: null,
          notes: input.notes?.trim() || existing.notes,
          completedAt: now,
          completedById: input.employeeId,
        },
      });
      return;
    }

    await this.prisma.scheduledVisitTaskCompletion.create({
      data: {
        scheduledJobId: input.jobId,
        assignmentId: match.id,
        taskCatalogueTaskId: match.task.id,
        medicationRoundCode: input.medicationRoundCode ?? match.medicationRoundCode,
        isAdHoc: false,
        isCompleted: true,
        recordedValue: input.valueLabel?.trim() || null,
        outcome: 'COMPLETED',
        notes: input.notes?.trim() || null,
        completedAt: now,
        completedById: input.employeeId,
      },
    });
  }

  private async resolveMedicationProgress(ctx: Awaited<ReturnType<typeof this.loadJobForEmployee>>) {
    const visitDate = dayKeyInTimeZone(
      ctx.primaryVisit.scheduledStartDateTime,
      ctx.timeZone,
    );
    const { start, end } = operationalDayBounds(visitDate, ctx.timeZone);
    const visitWindow = this.resolveVisitMedicationHmWindow(ctx);
    const none = { dueCount: 0, givenCount: 0, recordedCount: 0, notGiven: [], notRecorded: [] } as {
      dueCount: number;
      givenCount: number;
      recordedCount: number;
      notGiven: Array<{ name: string; status: MedicationAdministrationStatus }>;
      notRecorded: string[];
    };
    if (!visitWindow) return none;

    const meds = await this.prisma.serviceUserMedication.findMany({
      where: {
        serviceUserId: ctx.job.serviceUserId,
        deletedAt: null,
        isActive: true,
        OR: [
          { status: MedicationRecordStatus.ACTIVE },
          { events: { some: { ...CURRENT_MAR_EVENT, visitId: ctx.primaryVisit.id } } },
        ],
        medicationKind: { not: MedicationKind.PRN },
        schedules: {
          some: {
            deletedAt: null,
            isActive: true,
            dueTime: { not: null },
          },
        },
      },
      select: {
        id: true,
        medicationName: true,
        ...VISIT_DUE_MEDICATION_SELECT,
        schedules: {
          where: { deletedAt: null, isActive: true, dueTime: { not: null } },
          select: { dueTime: true, roundId: true, daysOfWeek: true },
        },
      },
    });

    const dueMeds = meds.filter(
      (m) => filterSchedulesDueOnVisit(m, visitDate, visitWindow).length > 0,
    );
    const dueCount = dueMeds.length;
    if (dueCount === 0) return none;

    // RT6: the visit's dose per medicine, matched exactly as the MAR list matches it (pickVisitDoseRecords):
    // the latest current record with an outcome. Several records for one dose are one medicine, and
    // another dose of the same medicine that day does not count. "Recorded" is any outcome (given,
    // refused, held, not given, missed); "given" is the subset the outcome GIVEN.
    const picked = pickVisitDoseRecords(
      await this.prisma.medicationAdministrationEvent.findMany({
        where: {
          serviceUserId: ctx.job.serviceUserId,
          deletedAt: null,
          supersededAt: null,
          ...VISIT_DOSE_HAS_OUTCOME,
          OR: [
            { scheduledDateTime: { gte: start, lte: end } },
            { actualDateTime: { gte: start, lte: end } },
          ],
          serviceUserMedicationId: { in: dueMeds.map((m) => m.id) },
        },
        orderBy: { createdAt: 'desc' },
        select: { ...VISIT_DOSE_RECORD_SELECT, status: true },
      }),
      new Map(dueMeds.map((m) => [m.id, dueTimesInVisitWindow(m.schedules, visitWindow)])),
      { visitId: ctx.primaryVisit.id, window: visitWindow, timeZone: ctx.timeZone },
    );
    const nameById = new Map(dueMeds.map((m) => [m.id, m.medicationName]));
    const givenCount = [...picked.values()].filter((r) => r.status === MedicationAdministrationStatus.GIVEN).length;
    const notGiven = [...picked.values()]
      .filter((r) => r.status !== MedicationAdministrationStatus.GIVEN)
      .map((r) => ({ name: nameById.get(r.serviceUserMedicationId) ?? 'Medicine', status: r.status }));
    const notRecorded = dueMeds.filter((m) => !picked.has(m.id)).map((m) => m.medicationName);

    return { dueCount, givenCount, recordedCount: picked.size, notGiven, notRecorded };
  }

  /** Visit planned clock window as HH:mm in org TZ — used to attach meds by dueTime. */
  private resolveVisitMedicationHmWindow(
    ctx: Awaited<ReturnType<typeof this.loadJobForEmployee>>,
  ): { startHm: string; endHm: string } | null {
    const startAt = ctx.primaryVisit.scheduledStartDateTime;
    const endAt =
      ctx.primaryVisit.scheduledEndDateTime ??
      ctx.job.scheduledEndDateTime ??
      null;
    if (!startAt || !endAt) return null;
    return {
      startHm: formatHmInTimeZone(startAt, ctx.timeZone),
      endHm: formatHmInTimeZone(endAt, ctx.timeZone),
    };
  }

  private async loadOverviewExtras(ctx: Awaited<ReturnType<typeof this.loadJobForEmployee>>) {
    const suId = ctx.job.serviceUserId;
    const [allergies, openRiskRows, flash, carePlans, ia, progress, medProgress, bodyMapHandover, medSupport, sosAlerts, iaSubmissionMeta] =
      await Promise.all([
        this.loadAllergies(suId),
        this.prisma.initialAssessmentRiskRecord.findMany({
          where: {
            serviceUserId: suId,
            status: InitialAssessmentRiskStatus.OPEN,
            ...CARER_VISIBLE_RISK_WHERE,
            riskType: {
              in: [
                InitialAssessmentRiskType.FALLS,
                InitialAssessmentRiskType.HYDRATION,
                InitialAssessmentRiskType.SKIN_INTEGRITY,
                InitialAssessmentRiskType.MOVING_HANDLING,
                InitialAssessmentRiskType.LONE_WORKER,
              ],
            },
          },
          select: { riskType: true, riskLevel: true, description: true, supersededBySubmissionId: true },
        }),
        this.prisma.serviceUserFlashMessage.findFirst({
          where: { serviceUserId: suId, ...activeServiceUserFlashMessageWhere() },
          select: { id: true, message: true, displayUntil: true },
        }),
        this.prisma.serviceUserCarePlanInstance.findMany({
          // Suspended / archived plans are not current instructions for carers.
          where: { serviceUserId: suId, lifecycleStatus: 'ACTIVE' },
          take: 4,
          orderBy: { updatedAt: 'desc' },
          select: {
            id: true,
            carePathwayForm: { select: { name: true } },
            publishedVersions: {
              orderBy: { versionNumber: 'desc' },
              take: 1,
              select: { summary: true, valuesJson: true },
            },
          },
        }),
        this.prisma.serviceUserInitialAssessment.findFirst({
          where: { serviceUserId: suId, deletedAt: null },
          select: { previousMedicalHistory: true, careInstructions: true },
        }),
        this.resolveProgress(ctx),
        this.resolveMedicationProgress(ctx),
        this.bodyMap.handoverPreview(suId).catch(() => null),
        this.prisma.medicationSupportProfile.findFirst({
          where: { serviceUserId: suId, deletedAt: null, isActive: true },
          select: { storageLocation: true },
        }),
        this.sos.listForJob(ctx.job.id),
        // Never a draft / in-progress reassessment: reviewed first, else submitted (flagged).
        findCarerVisibleIa(this.prisma, suId, { metadata: true }),
      ]);

    // DC1: the current risks only, and one header chip per risk type (the highest level).
    const openRisks = currentCarerRisks(openRiskRows);
    const riskTags = onePerRiskType(openRisks).map((r) => ({
      id: r.riskType.toLowerCase(),
      label: riskLabel(r.riskType),
      tone: 'warning' as Tone,
    }));

    const extraFlags = riskTags.filter((t) => !/allerg/i.test(t.label));
    const communicationNotes = extractCommunicationNotes(ia?.careInstructions ?? '');

    // Lone worker / staff safety briefing for the carer (level from the open risk
    // record; factors + control measures from the IA Environment Assessment snapshot).
    // Pick the most severe open lone-worker risk (a service user can have more
    // than one, e.g. a manually-added record alongside the auto-generated one).
    const loneWorkerLevelRank = (l: InitialAssessmentRiskLevel): number =>
      l === InitialAssessmentRiskLevel.HIGH ? 3 : l === InitialAssessmentRiskLevel.MEDIUM ? 2 : 1;
    const loneWorkerRiskRecord = openRisks
      .filter((r) => r.riskType === InitialAssessmentRiskType.LONE_WORKER)
      .sort((a, b) => loneWorkerLevelRank(b.riskLevel) - loneWorkerLevelRank(a.riskLevel))[0];
    const loneWorkerBriefing = loneWorkerRiskRecord
      ? (() => {
          const { factors, controlMeasures } = extractLoneWorkerBriefing(
            iaSubmissionMeta?.submission.metadata ?? null,
          );
          return {
            level: riskLevelWord(loneWorkerRiskRecord.riskLevel),
            summary: loneWorkerRiskRecord.description ?? null,
            factors,
            controlMeasures,
            pendingManagerReview: iaSubmissionMeta?.pendingReview ?? false,
          };
        })()
      : null;

    const carePlanEssentials = carePlans
      .map((plan) => {
        const pub = plan.publishedVersions[0];
        if (!pub) return null;
        const description =
          (typeof pub.summary === 'string' && pub.summary.trim()) ||
          extractCarePlanBlurb(pub.valuesJson);
        return {
          id: plan.id,
          title: plan.carePathwayForm.name,
          description,
          subtitle: description,
          iconType: iconForCarePlan(plan.carePathwayForm.name),
          iconKey: iconForCarePlan(plan.carePathwayForm.name),
        };
      })
      .filter((x): x is NonNullable<typeof x> => x != null)
      .slice(0, 4);

    const keySafe = employeeAppKeySafePayload(ctx.job.serviceUser.address);

    const medicationLocation =
      medSupport?.storageLocation != null && medSupport.storageLocation.trim()
        ? medSupport.storageLocation.trim()
        : null;

    const lastHandoverMeta =
      typeof ctx.employeeAppMeta.lastHandover === 'object' && ctx.employeeAppMeta.lastHandover
        ? (ctx.employeeAppMeta.lastHandover as Record<string, unknown>)
        : null;

    return {
      allergies: {
        tone: 'danger' as Tone,
        label: 'ALLERGIES',
        items: allergies,
        display: allergies.length > 0 ? `Allergies: ${allergies.join(', ')}` : null,
      },
      flags: {
        extraCount: extraFlags.length,
        extraCountLabel: extraFlags.length > 0 ? `+${extraFlags.length} flags` : null,
        items: extraFlags.map((t) => t.label),
        chipItems: riskTags,
      },
      keySafe,
      medicationLocation,
      lastHandover: lastHandoverMeta
        ? {
            message: String(lastHandoverMeta.message ?? lastHandoverMeta.body ?? ''),
            requiresAck: lastHandoverMeta.requiresAck !== false,
            badgeLabel: String(lastHandoverMeta.badgeLabel ?? 'Temporary note'),
            acknowledged: Boolean(lastHandoverMeta.acknowledged),
          }
        : null,
      flashMessage: flash
        ? { id: flash.id, message: flash.message, displayUntil: flash.displayUntil.toISOString() }
        : null,
      summaryWidgets: [
        {
          id: 'tasks',
          label: 'Tasks',
          value: `${progress.tasksDone}/${progress.tasksTotal}`,
        },
        {
          id: 'meds',
          label: 'Medicines',
          value: `${medProgress.givenCount}/${medProgress.dueCount}`,
        },
        {
          id: 'obs',
          label: 'Observations',
          value: String(progress.obsCount),
        },
      ],
      safetyBriefing: {
        title: 'Pre-visit safety briefing',
        risks: [],
        loneWorkerNote: 'Lone-worker & SOS',
        loneWorker: loneWorkerBriefing,
      },
      communication: {
        title: 'Communication & sensory',
        items: communicationNotes,
      },
      carePlanEssentials,
      sosAlerts,
      bodyMapHandover: bodyMapHandover
        ? {
            activeCount: bodyMapHandover.activeCount,
            highRiskCount: bodyMapHandover.highRiskCount,
            concerns: bodyMapHandover.concerns.slice(0, 4),
          }
        : null,
    };
  }

  private async loadVisitMedicationSections(ctx: Awaited<ReturnType<typeof this.loadJobForEmployee>>) {
    const visitDate = dayKeyInTimeZone(
      ctx.primaryVisit.scheduledStartDateTime,
      ctx.timeZone,
    );
    const { start, end } = operationalDayBounds(visitDate, ctx.timeZone);
    const roundCode = ctx.medicationRoundCode;
    const visitWindow = this.resolveVisitMedicationHmWindow(ctx);
    const allergies = await this.loadAllergies(ctx.job.serviceUserId);

    const round = roundCode
      ? await this.prisma.medicationAdministrationRound.findFirst({
          where: { code: roundCode, deletedAt: null, isActive: true },
          select: { id: true, name: true, code: true, time: true },
        })
      : null;
    const visitRound = resolveVisitMedicationRoundFromDb(round);

    const [scheduledMedsRaw, prnMeds, activePacks] = await Promise.all([
      this.prisma.serviceUserMedication.findMany({
        where: {
          serviceUserId: ctx.job.serviceUserId,
          deletedAt: null,
          isActive: true,
          // JRY-145: a medicine stopped after a dose was recorded on this visit stays listed.
          OR: [
            { status: MedicationRecordStatus.ACTIVE },
            { events: { some: { ...CURRENT_MAR_EVENT, visitId: ctx.primaryVisit.id } } },
          ],
          medicationKind: { not: MedicationKind.PRN },
          schedules: {
            some: {
              deletedAt: null,
              isActive: true,
              dueTime: { not: null },
            },
          },
        },
        orderBy: { medicationName: 'asc' },
        select: {
          id: true,
          medicationName: true,
          dose: true,
          strength: true,
          instructions: true,
          reasonForMedication: true,
          howAssisted: true,
          isControlledMedication: true,
          timeCritical: true,
          timeToleranceMinutes: true,
          medicationPackId: true,
          status: true,
          ...VISIT_DUE_MEDICATION_SELECT,
          route: { select: { name: true } },
          schedules: {
            where: { deletedAt: null, isActive: true },
            select: {
              dueTime: true,
              dose: true,
              daysOfWeek: true,
              round: { select: { name: true } },
            },
          },
          medicationPack: { select: { adminRules: true } },
        },
      }),
      this.prisma.serviceUserMedication.findMany({
        where: {
          serviceUserId: ctx.job.serviceUserId,
          deletedAt: null,
          isActive: true,
          OR: [
            { status: MedicationRecordStatus.ACTIVE },
            { events: { some: { ...CURRENT_MAR_EVENT, visitId: ctx.primaryVisit.id } } },
          ],
          medicationKind: MedicationKind.PRN,
        },
        orderBy: { medicationName: 'asc' },
        select: {
          id: true,
          status: true,
          medicationName: true,
          dose: true,
          strength: true,
          instructions: true,
          reasonForMedication: true,
          howAssisted: true,
          isControlledMedication: true,
          timeCritical: true,
          timeToleranceMinutes: true,
          prnMinGapHours: true,
          prnMaxDosesIn24Hours: true,
          prnMaxDosePerTime: true,
          route: { select: { name: true } },
        },
      }),
      this.prisma.medicationPack.findMany({
        where: {
          serviceUserId: ctx.job.serviceUserId,
          deletedAt: null,
          status: MedicationPackStatus.ACTIVE,
        },
        orderBy: { name: 'asc' },
        select: {
          id: true,
          name: true,
          packType: true,
          status: true,
          roundLabel: true,
          compartments: {
            where: { deletedAt: null, isActive: true },
            orderBy: [{ sortOrder: 'asc' }, { dueTime: 'asc' }],
            select: {
              id: true,
              label: true,
              dueTime: true,
              windowStart: true,
              windowEnd: true,
              witnessRequired: true,
            },
          },
          members: {
            where: { deletedAt: null, status: 'ACTIVE' },
            select: {
              id: true,
              serviceUserMedicationId: true,
              serviceUserMedication: {
                select: {
                  id: true,
                  medicationName: true,
                  dose: true,
                  strength: true,
                  instructions: true,
                  reasonForMedication: true,
                  howAssisted: true,
                  isControlledMedication: true,
                  timeCritical: true,
                  timeToleranceMinutes: true,
                  route: { select: { name: true } },
                  medicationPack: { select: { adminRules: true } },
                  ...VISIT_DUE_MEDICATION_SELECT,
                  schedules: {
                    where: { deletedAt: null, isActive: true },
                    select: {
                      id: true,
                      dueTime: true,
                      daysOfWeek: true,
                      round: { select: { name: true } },
                    },
                  },
                },
              },
            },
          },
        },
      }),
    ]);

    // Attach meds whose dueTime falls in this visit's clock window and that are due on
    // the visit day (start/end date + daily/weekly/monthly pattern). 1A: no window → none.
    const scheduledMeds = visitWindow
      ? scheduledMedsRaw
          .map((m) => {
            const inWindow = filterSchedulesDueOnVisit(m, visitDate, visitWindow);
            if (!inWindow.length) return null;
            const primary = inWindow[0]!;
            return {
              ...m,
              dose: primary.dose?.trim() || m.dose,
              schedules: [primary],
            };
          })
          .filter((m): m is NonNullable<typeof m> => m != null)
      : [];

    const packMedicationIds = collectActivePackMedicationIds(activePacks);
    const standaloneScheduledMeds = scheduledMeds.filter((m) => !packMedicationIds.has(m.id));

    const medIds = [
      ...new Set([
        ...standaloneScheduledMeds.map((m) => m.id),
        ...prnMeds.map((m) => m.id),
        ...packMedicationIds,
      ]),
    ];
    const [events, bodyMapSites] =
      medIds.length > 0
        ? await Promise.all([
            this.prisma.medicationAdministrationEvent.findMany({
              where: {
                serviceUserId: ctx.job.serviceUserId,
                deletedAt: null,
                supersededAt: null,
                ...VISIT_DOSE_HAS_OUTCOME,
                serviceUserMedicationId: { in: medIds },
                OR: [
                  { scheduledDateTime: { gte: start, lte: end } },
                  { actualDateTime: { gte: start, lte: end } },
                ],
              },
              // Newest first: the row shown for a medicine is its latest record.
              orderBy: { createdAt: 'desc' },
              select: {
                id: true,
                serviceUserMedicationId: true,
                status: true,
                statusCode: true,
                reason: true,
                notes: true,
                supportLevel: true,
                outcomeLabel: true,
                witnessPresent: true,
                witnessName: true,
                witnessRelationCode: true,
                witnessRelationDetail: true,
                witnessNotes: true,
                witnessEmployeeId: true,
                witnessAbsentReasonCode: true,
                actualDateTime: true,
                prnReason: true,
                prnOutcome: true,
                isPrn: true,
                visitId: true,
                medicationScheduleId: true,
                ...MAR_DUE_SELECT,
              },
            }),
            this.prisma.bodyMapMedicationSite.findMany({
              where: {
                serviceUserMedicationId: { in: medIds },
                bodyMapRecord: {
                  serviceUserId: ctx.job.serviceUserId,
                  isArchived: false,
                  status: { notIn: [BodyMapRecordStatus.CLOSED, BodyMapRecordStatus.RESOLVED] },
                },
              },
              orderBy: { updatedAt: 'desc' },
              select: {
                serviceUserMedicationId: true,
                bodyMapRecord: {
                    select: {
                    id: true,
                    subType: true,
                    observationDetails: true,
                    markers: {
                      where: { isVisible: true },
                      orderBy: { markerNumber: 'asc' },
                      take: 1,
                      select: {
                        bodyView: true,
                        bodyPart: true,
                        side: true,
                        specificLocation: true,
                        xCoordinate: true,
                        yCoordinate: true,
                      },
                    },
                  },
                },
              },
            }),
          ])
        : [[], []];

    const bodyMapSiteByMedId = indexMarBodyMapSites(bodyMapSites);

    // A scheduled medicine is "recorded" only by a record for the dose due on THIS
    // visit — the morning dose must not tick the evening one.
    const dueTimesByMed = new Map<string, Array<string | null>>();
    if (visitWindow) {
      for (const m of scheduledMedsRaw) {
        dueTimesByMed.set(m.id, dueTimesInVisitWindow(m.schedules, visitWindow));
      }
      for (const pack of activePacks) {
        for (const member of pack.members) {
          dueTimesByMed.set(
            member.serviceUserMedicationId,
            dueTimesInVisitWindow(member.serviceUserMedication.schedules, visitWindow),
          );
        }
      }
    }
    const eventByMed = pickVisitDoseRecords(
      events.filter((e) => !e.isPrn),
      dueTimesByMed,
      { visitId: ctx.primaryVisit.id, window: visitWindow, timeZone: ctx.timeZone },
    );

    // PRN is "as needed" — it can be given in each visit independently. Its
    // "recorded" status must be scoped to THIS visit, otherwise a PRN given in
    // an earlier same-day visit would wrongly show as already given here.
    const prnEventThisVisit = new Map<string, (typeof events)[number]>();
    // MD3: every PRN dose of this visit, so a second dose can be recorded and each one changed.
    const prnEventsThisVisit = new Map<string, (typeof events)[number][]>();
    for (const e of events) {
      if (e.isPrn && e.visitId === ctx.primaryVisit.id) {
        if (!prnEventThisVisit.has(e.serviceUserMedicationId)) {
          prnEventThisVisit.set(e.serviceUserMedicationId, e);
        }
        const list = prnEventsThisVisit.get(e.serviceUserMedicationId) ?? [];
        list.push(e);
        prnEventsThisVisit.set(e.serviceUserMedicationId, list);
      }
    }

    // PRN doses given in the last 24 hours on any visit, by any carer or the office —
    // shown to the carer so a dose is not repeated too soon.
    const now = new Date();
    const prnGiven24h =
      prnMeds.length > 0
        ? await this.prisma.medicationAdministrationEvent.findMany({
            where: {
              serviceUserId: ctx.job.serviceUserId,
              deletedAt: null,
              supersededAt: null,
              isPrn: true,
              status: MedicationAdministrationStatus.GIVEN,
              serviceUserMedicationId: { in: prnMeds.map((m) => m.id) },
              actualDateTime: { gte: new Date(now.getTime() - 24 * 3_600_000), lte: now },
            },
            select: { serviceUserMedicationId: true, actualDateTime: true },
          })
        : [];
    const prnInfoFor = (m: (typeof prnMeds)[number]) => {
      const limits = prnLimitsFromMedication(m);
      const evaluation = evaluatePrnLimits({
        limits,
        givenAt: prnGiven24h
          .filter((e) => e.serviceUserMedicationId === m.id && e.actualDateTime)
          .map((e) => e.actualDateTime as Date),
        at: now,
      });
      return {
        ...limits,
        countIn24h: evaluation.countIn24h,
        lastGivenAt: evaluation.lastGivenAt?.toISOString() ?? null,
        nextAllowedAt: evaluation.nextAllowedAt?.toISOString() ?? null,
        status: evaluation.status,
        ...prnLimitLabels(limits),
        summary: prnSummaryLine({ limits, evaluation, now, timeZone: ctx.timeZone }),
        warning: prnWarningLine({ limits, evaluation, now, timeZone: ctx.timeZone }),
        checkedAt: now.toISOString(),
        checkedAtLabel: formatHmInTimeZone(now, ctx.timeZone),
      };
    };

    // JRY-79 window on each row, so the app can ask for a reason before saving.
    const marWindowSettings = parseMarSettings(
      await this.prisma.organisationGeneralSettings.findFirst({ select: MAR_SETTINGS_SELECT }),
    );
    const mapMed = (m: (typeof scheduledMeds)[number] | (typeof prnMeds)[number], isPrn: boolean) => {
      const dose = [m.dose, m.strength].filter(Boolean).join(' ') || null;
      const route = m.route?.name ?? null;
      const timing = isPrn
        ? 'PRN'
        : 'schedules' in m && m.schedules[0]?.round?.name
          ? m.schedules[0].round.name
          : null;
      const detailParts = [dose, route, timing].filter(Boolean);
      const allergyMatches = matchMedicationAllergies(m.medicationName, allergies);
      const allergyHit = allergyMatches.length > 0;
      const adminRules =
        'medicationPack' in m &&
        m.medicationPack?.adminRules &&
        typeof m.medicationPack.adminRules === 'object'
          ? (m.medicationPack.adminRules as Record<string, unknown>)
          : {};
      const tags: Array<{ id: string; label: string; tone: Tone }> = [];
      if (allergyHit) tags.push({ id: 'allergy', label: 'Allergy', tone: 'danger' });
      if (m.isControlledMedication) tags.push({ id: 'cd', label: 'CD', tone: 'warning' });
      // JRY-145: listed only because a dose was recorded on this visit before it was stopped.
      const medicationStatus = 'status' in m ? m.status : MedicationRecordStatus.ACTIVE;
      if (medicationStatus !== MedicationRecordStatus.ACTIVE) {
        tags.push({ id: 'stopped', label: medicationStatus === MedicationRecordStatus.PAUSED ? 'Paused' : 'Stopped', tone: 'neutral' });
      }
      if (Boolean(m.timeCritical) || Boolean(adminRules.timeCritical)) {
        tags.push({ id: 'time_critical', label: 'Time-critical', tone: 'warning' });
      }

      // PRN → only this visit's administration counts; scheduled → day-scoped.
      const evt = isPrn ? prnEventThisVisit.get(m.id) : eventByMed.get(m.id);
      const echo = evt ? buildMarAdminEchoFields(evt, ctx.timeZone) : emptyMarAdminEchoFields();
      const dueTime =
        'schedules' in m && m.schedules[0]?.dueTime ? String(m.schedules[0].dueTime) : null;
      const scheduledDoseId = isPrn ? `${m.id}:prn` : `${m.id}:${dueTime ?? 'dose'}`;
      // MD6 / JRY-79: the dose's due instant and its window (same rule as the write).
      const rowDueAt =
        !isPrn && dueTime ? doseDueAt(ctx.primaryVisit.scheduledStartDateTime, formatHm(dueTime), ctx.timeZone) : null;
      const rowTolerance = isPrn
        ? null
        : marDoseWindowForMedicine(m, 0, marWindowSettings).toleranceMinutes;
      const prnInfo = isPrn && 'prnMinGapHours' in m ? prnInfoFor(m) : null;
      const relatedAllergy = allergyHit ? allergyMatches.map((x) => x.allergy).join(', ') : null;

      return {
        id: m.id,
        scheduledDoseId,
        /** MD6 / JRY-79: when this dose is due and the window either side (minutes); null for PRN. */
        dueAt: rowDueAt?.toISOString() ?? null,
        toleranceMinutes: rowTolerance,
        windowStart: rowDueAt && rowTolerance != null ? new Date(rowDueAt.getTime() - rowTolerance * 60_000).toISOString() : null,
        windowEnd: rowDueAt && rowTolerance != null ? new Date(rowDueAt.getTime() + rowTolerance * 60_000).toISOString() : null,
        doseWindowMode: isPrn ? null : marWindowSettings.windowMode,
        name: m.medicationName,
        strength: m.strength ?? null,
        dose: m.dose ?? null,
        route,
        form: null as string | null,
        detailLine: detailParts.join(' · '),
        detail: detailParts.join(' · '),
        isPrn,
        controlled: Boolean(m.isControlledMedication),
        timeCritical: Boolean(m.timeCritical) || Boolean(adminRules.timeCritical),
        allergyWarning: Boolean(allergyHit),
        allergyWarningMessage: allergyHit ? `Allergy: ${describeAllergyMatches(allergyMatches)}` : null,
        relatedAllergy,
        dueStatus: isPrn ? (echo.done ? 'recorded' : 'prn') : echo.done ? 'recorded' : 'due',
        /** JRY-145: not ACTIVE means no new dose can be recorded; the recorded one can be corrected. */
        medicationStatus,
        countsTowardScheduledProgress: !isPrn,
        prnInfo,
        /** MD3: PRN doses already recorded on this visit (newest first); each key changes that dose. */
        prnDosesThisVisit: isPrn
          ? (prnEventsThisVisit.get(m.id) ?? []).map((e) => ({
              recordId: e.id,
              scheduledDoseId: `${m.id}:prn:${e.id}`,
              timeGiven: e.timeGiven ?? null,
              statusCode: e.statusCode ?? null,
              prnReason: e.prnReason ?? null,
            }))
          : [],
        /** MD3: send this key to record another PRN dose (gap and 24-hour limits still checked). */
        recordAnotherDoseId: isPrn ? `${m.id}:prn:new` : null,
        // Flat copies of the PRN lines the carer app shows on the row and the dose sheet.
        lastAdministrationLabel: prnInfo?.summary ?? null,
        minIntervalLabel: prnInfo?.minIntervalLabel ?? null,
        maxDoseLabel: prnInfo?.maxDoseLabel ?? null,
        prnMaxPerTimeLabel: prnInfo?.maxPerTimeLabel ?? null,
        prnWarning: prnInfo?.warning ?? null,
        prnCheckedAtLabel: prnInfo?.checkedAtLabel ?? null,
        reasonForMedication: m.reasonForMedication ?? null,
        instructions: m.instructions ?? null,
        howAssisted: plannedHowAssistedLabel(m.howAssisted),
        bodyMapSite: bodyMapSiteByMedId.get(m.id) ?? null,
        scheduledLabel: dueTime,
        tags,
        ...echo,
      };
    };

    const sections: Array<{
      id: string;
      title: string;
      label: string;
      medicines: ReturnType<typeof mapMed>[];
      items: ReturnType<typeof mapMed>[];
    }> = [];

    if (standaloneScheduledMeds.length > 0) {
      const medicines = standaloneScheduledMeds.map((m) => mapMed(m, false));
      const title = round ? `SCHEDULED · ${round.name.toUpperCase()}` : 'SCHEDULED';
      sections.push({
        id: 'scheduled',
        title,
        label: title,
        medicines,
        items: medicines,
      });
    }

    if (prnMeds.length > 0) {
      const medicines = prnMeds.map((m) => mapMed(m, true));
      sections.push({
        id: 'prn',
        title: 'PRN · AS REQUIRED',
        label: 'PRN · AS REQUIRED',
        medicines,
        items: medicines,
      });
    }

    const blisterPacks = buildVisitBlisterPacks({
      packs: activePacks,
      visitRound,
      visitWindow,
      recordedAllergies: allergies,
      eventByMed,
      bodyMapSiteByMedId,
      timeZone: ctx.timeZone,
      visitAt: ctx.primaryVisit.scheduledStartDateTime,
      visitDayKey: visitDate,
    });

    return { sections, blisterPacks };
  }

  /** Readings on this visit — same rules as the Obs tab list (stamped to the visit). */
  private async countVisitObservations(
    serviceUserId: string,
    since: Date,
    jobId: string,
    until: Date | null,
  ) {
    return this.visitObservationsCatalog.countVisitObservations(serviceUserId, since, jobId, until);
  }

  private resolveHandoverNote(ctx: Awaited<ReturnType<typeof this.loadJobForEmployee>>) {
    const meta = this.parseMetadata(ctx.job.metadata);
    const employeeApp =
      typeof meta.employeeApp === 'object' && meta.employeeApp
        ? (meta.employeeApp as Record<string, unknown>)
        : {};
    const handover =
      typeof employeeApp.handoverNote === 'object' && employeeApp.handoverNote
        ? (employeeApp.handoverNote as Record<string, unknown>)
        : null;
    const extra =
      typeof meta.extraCareNotes === 'string' ? meta.extraCareNotes.trim() : '';
    const visitNotes = ctx.primaryVisit.notes?.trim() ?? '';
    const value =
      (handover?.body != null ? String(handover.body).trim() : '') ||
      extra ||
      visitNotes ||
      null;
    const deviceRecordedAt =
      handover?.deviceRecordedAt != null
        ? String(handover.deviceRecordedAt)
        : handover?.recordedAt != null
          ? String(handover.recordedAt)
          : null;
    return {
      title: 'VISIT NOTE / HANDOVER',
      value,
      body: value,
      priority: handover?.priority != null ? String(handover.priority) : null,
      outstandingAction:
        handover?.outstandingAction != null ? String(handover.outstandingAction) : null,
      deviceRecordedAt,
      recordedAt: deviceRecordedAt,
      acknowledged: Boolean(employeeApp.handoverAcknowledged),
      acknowledgedAt:
        employeeApp.handoverAcknowledgedAt != null
          ? String(employeeApp.handoverAcknowledgedAt)
          : null,
      placeholder: 'Add handover notes for the next carer or office…',
    };
  }

  private async loadAllergies(serviceUserId: string) {
    const rows = await this.prisma.serviceUserAllergy.findMany({
      where: { serviceUserId, deletedAt: null, isActive: true },
      select: { allergyName: true },
      orderBy: { allergyName: 'asc' },
    });
    return rows.map((r) => r.allergyName.trim()).filter(Boolean);
  }

  private parseMetadata(raw: Prisma.JsonValue | null | undefined): Record<string, unknown> {
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
      return { ...(raw as Record<string, unknown>) };
    }
    return {};
  }

  private async readEmployeeAppMeta(jobId: string): Promise<Record<string, unknown>> {
    const job = await this.prisma.scheduledJob.findUnique({
      where: { id: jobId },
      select: { metadata: true },
    });
    const meta = this.parseMetadata(job?.metadata);
    if (meta.employeeApp && typeof meta.employeeApp === 'object' && !Array.isArray(meta.employeeApp)) {
      return { ...(meta.employeeApp as Record<string, unknown>) };
    }
    return {};
  }

  private async mergeEmployeeAppMeta(
    jobId: string,
    mutator: (employeeApp: Record<string, unknown>) => Record<string, unknown>,
  ) {
    const job = await this.prisma.scheduledJob.findUnique({
      where: { id: jobId },
      select: { metadata: true },
    });
    const previousMeta = this.parseMetadata(job?.metadata);
    const previousEa =
      typeof previousMeta.employeeApp === 'object' && previousMeta.employeeApp
        ? (previousMeta.employeeApp as Record<string, unknown>)
        : {};
    const employeeApp = mutator({ ...previousEa });
    await this.prisma.scheduledJob.update({
      where: { id: jobId },
      data: {
        metadata: { ...previousMeta, employeeApp } as Prisma.InputJsonValue,
      },
    });
  }

  private async findIdempotentReplay(
    jobId: string,
    idempotencyKey: string | null | undefined,
  ): Promise<Record<string, unknown> | null> {
    if (!idempotencyKey) return null;
    const ea = await this.readEmployeeAppMeta(jobId);
    const map =
      ea.idempotency && typeof ea.idempotency === 'object' && !Array.isArray(ea.idempotency)
        ? (ea.idempotency as Record<string, unknown>)
        : {};
    const hit = map[idempotencyKey];
    if (hit && typeof hit === 'object' && !Array.isArray(hit)) {
      return hit as Record<string, unknown>;
    }
    return null;
  }

  private async assertFullDeliveryGates(
    ctx: Awaited<ReturnType<typeof this.loadJobForEmployee>>,
    dto: EmployeeAppVisitCompleteDto,
  ) {
    const [progress, medProgress] = await Promise.all([
      this.resolveProgress(ctx),
      this.resolveMedicationProgress(ctx),
    ]);

    if (progress.tasksTotal > 0 && progress.tasksDone < progress.tasksTotal) {
      contractError(
        'REQUIRED_TASKS_INCOMPLETE',
        `Required tasks incomplete (${progress.tasksDone}/${progress.tasksTotal}). Record the remaining tasks, or choose Partially met.`,
      );
    }

    // RT6: one rule with the MAR list. A dose with no outcome is always outstanding; a dose refused,
    // held or not given blocks "Fully met" only when MED_FULLY_MET_DOSES is "every dose given".
    if (medProgress.dueCount > 0 && medProgress.recordedCount < medProgress.dueCount) {
      throw new ConflictException({
        code: 'OUTSTANDING_MEDICATION',
        reason: 'NOT_RECORDED',
        message: `Outstanding medication (${medProgress.recordedCount}/${medProgress.dueCount} recorded: ${medProgress.notRecorded.join(', ')} still to record). Record the remaining doses, or choose Partially met.`,
        medicines: medProgress.notRecorded,
      });
    }
    if (
      medProgress.dueCount > 0 &&
      medProgress.givenCount < medProgress.dueCount &&
      (await this.medFullyMetDoses(ctx.job.serviceUserId)) === 'GIVEN'
    ) {
      const list = medProgress.notGiven.map((m) => `${m.name}: ${humaniseCode(m.status).toLowerCase()}`).join(', ');
      throw new ConflictException({
        code: 'OUTSTANDING_MEDICATION',
        reason: 'NOT_GIVEN',
        message: `Every dose is recorded, but not all were given (${list}). Choose Partially met.`,
        medicines: medProgress.notGiven.map((m) => m.name),
      });
    }

    void dto;

    const ea = this.parseMetadata(ctx.job.metadata).employeeApp as
      | Record<string, unknown>
      | undefined;
    const handover =
      ea && typeof ea.handoverNote === 'object' && ea.handoverNote
        ? (ea.handoverNote as Record<string, unknown>)
        : null;
    if (
      handover &&
      String(handover.priority) === 'high' &&
      !Boolean(ea?.handoverAcknowledged) &&
      !String(handover.body ?? '').trim()
    ) {
      contractError('HANDOVER_REQUIRED', 'High-priority handover note is required');
    }
  }

  private async evaluateGeofence(
    ctx: Awaited<ReturnType<typeof this.loadJobForEmployee>>,
    latitude?: number,
    longitude?: number,
  ) {
    const settings = await this.prisma.organisationGeneralSettings.findFirst({
      select: {
        domGeofenceDistanceMeters: true,
        domGeofenceToleranceMeters: true,
        domRestrictJobOutsideGeofence: true,
      },
    });
    const restrictOutside = Boolean(settings?.domRestrictJobOutsideGeofence);

    if (latitude == null || longitude == null) {
      return {
        withinArea: true,
        label: 'Within area',
        tone: 'success' as Tone,
        distanceMeters: null as number | null,
        restrictOutside,
      };
    }

    const addr = ctx.job.serviceUser.address;
    const jobLat = ctx.job.latitude != null ? Number(ctx.job.latitude) : null;
    const jobLng = ctx.job.longitude != null ? Number(ctx.job.longitude) : null;
    const suLat =
      addr && !addr.deletedAt && addr.latitude != null ? Number(addr.latitude) : null;
    const suLng =
      addr && !addr.deletedAt && addr.longitude != null ? Number(addr.longitude) : null;
    const targetLat = jobLat ?? suLat;
    const targetLng = jobLng ?? suLng;

    if (targetLat == null || targetLng == null) {
      return {
        withinArea: true,
        label: 'Within area',
        tone: 'success' as Tone,
        distanceMeters: null as number | null,
        restrictOutside,
      };
    }

    const radius = resolveCarerGeofenceRadiusMeters(settings);
    const distanceMeters = haversineMeters(latitude, longitude, targetLat, targetLng);
    const withinArea = distanceMeters <= radius;

    return {
      withinArea,
      label: withinArea ? 'Within area' : 'Outside area',
      tone: (withinArea ? 'success' : 'warning') as Tone,
      distanceMeters: Math.round(distanceMeters),
      restrictOutside,
    };
  }

  private evaluateGeofenceFromMeta(ctx: Awaited<ReturnType<typeof this.loadJobForEmployee>>) {
    const checkIn = ctx.checkIn;
    if (!checkIn) {
      return { withinArea: true, label: 'Within area', tone: 'success' as Tone };
    }
    const outside = Boolean(checkIn.outsideGeofence);
    return {
      withinArea: !outside,
      label: outside ? 'Outside area' : 'Within area',
      tone: (outside ? 'warning' : 'success') as Tone,
    };
  }
}

function mapVoiceNoteUploadResponse(row: {
  id: string;
  clientVoiceNoteId: string;
  logEntryId: string;
  entryType: string;
  durationMs: number | null;
  mimeType: string;
  fileSize: number;
  createdAt: Date;
}) {
  return {
    voiceNoteId: row.id,
    clientVoiceNoteId: row.clientVoiceNoteId,
    logEntryId: row.logEntryId,
    entryType: row.entryType,
    durationMs: row.durationMs,
    mimeType: row.mimeType,
    sizeBytes: row.fileSize,
    serverConfirmedAt: row.createdAt.toISOString(),
  };
}

/** Shown to the next carer when the previous handover was recorded as audio only. */
const VOICE_ONLY_HANDOVER_MESSAGE =
  'Voice handover recorded by the previous carer — ask the office for details.';

type LogEntryVoiceFields = {
  body?: string | null;
  isDraft?: boolean;
  voiceNoteId?: string | null;
  voiceNoteIds?: string[] | null;
  voiceNoteDurationMs?: number | null;
};

/** The entry's voice notes (max 3) — `voiceNoteIds`, or legacy `voiceNoteId`. */
function voiceNoteIdsOf(dto: LogEntryVoiceFields): string[] {
  return voiceNoteIdsOfEntry(dto);
}

function hasVoiceNotes(dto: LogEntryVoiceFields): boolean {
  return voiceNoteIdsOf(dto).length > 0;
}

/** Saved (non-draft) log entries need text or a voice note. */
function assertBodyOrVoiceNote(dto: LogEntryVoiceFields, message: string): void {
  if (dto.isDraft) return;
  if (dto.body?.trim() || hasVoiceNotes(dto)) return;
  validationError(message);
}

/** Timeline detail: the text, or a "Voice note (m:ss)" placeholder for voice-only entries. */
function logEntryTimelineDetail(body: string | null | undefined, dto: LogEntryVoiceFields) {
  const text = summarizeTimelineDetail(body, LOG_DETAIL_MAX);
  if (text) return text;
  return hasVoiceNotes(dto)
    ? voiceOnlyTimelineDetail(dto.voiceNoteDurationMs, voiceNoteIdsOf(dto).length)
    : text;
}

function resolveTaskModuleLink(
  name: string,
  groupCode: string,
  medicationRequired: boolean,
): { id: string; label: string; tone: Tone } | null {
  const lower = name.toLowerCase();
  if (/medication|medicine|\bmar\b|prompt.*med/.test(lower) || (medicationRequired && /prompt/.test(lower))) {
    return { id: 'emar', label: 'eMAR', tone: 'danger' };
  }
  if (/observations_monitoring|observation/.test(groupCode)) {
    return { id: 'obs', label: 'Obs', tone: 'success' };
  }
  if (/fluid|drink|glucose|pressure|observation|mood|reposition|skin|body map/.test(lower)) {
    return { id: 'obs', label: 'Obs', tone: 'success' };
  }
  return null;
}

function mapUiStatus(
  jobStatus: ScheduledJobStatus,
  visitStatus: ScheduledVisitStatus,
): string {
  if (
    jobStatus === ScheduledJobStatus.CANCELLED ||
    jobStatus === ScheduledJobStatus.CALLED_OFF ||
    visitStatus === ScheduledVisitStatus.CANCELLED ||
    visitStatus === ScheduledVisitStatus.CALLED_OFF
  ) {
    return 'cancelled';
  }
  if (jobStatus === ScheduledJobStatus.IN_PROGRESS || visitStatus === ScheduledVisitStatus.STARTED) {
    return 'in_progress';
  }
  if (
    jobStatus === ScheduledJobStatus.COMPLETED ||
    jobStatus === ScheduledJobStatus.NOT_DELIVERED ||
    visitStatus === ScheduledVisitStatus.COMPLETED ||
    visitStatus === ScheduledVisitStatus.NOT_DELIVERED ||
    visitStatus === ScheduledVisitStatus.PARTIALLY_COMPLETED
  ) {
    return 'completed';
  }
  if (jobStatus === ScheduledJobStatus.MISSED || visitStatus === ScheduledVisitStatus.MISSED) {
    return 'missed';
  }
  if (
    jobStatus === ScheduledJobStatus.NEEDS_ATTENTION ||
    visitStatus === ScheduledVisitStatus.NEEDS_ATTENTION
  ) {
    return 'needs_attention';
  }
  return 'upcoming';
}

export function isVisitClosedForCarerSos(
  visitStatus: ScheduledVisitStatus,
  jobStatus: ScheduledJobStatus,
): boolean {
  return (
    visitStatus === ScheduledVisitStatus.COMPLETED ||
    visitStatus === ScheduledVisitStatus.NOT_DELIVERED ||
    visitStatus === ScheduledVisitStatus.PARTIALLY_COMPLETED ||
    visitStatus === ScheduledVisitStatus.CANCELLED ||
    visitStatus === ScheduledVisitStatus.CALLED_OFF ||
    visitStatus === ScheduledVisitStatus.MISSED ||
    jobStatus === ScheduledJobStatus.COMPLETED ||
    jobStatus === ScheduledJobStatus.NOT_DELIVERED ||
    jobStatus === ScheduledJobStatus.PARTIALLY_COMPLETED ||
    jobStatus === ScheduledJobStatus.CANCELLED ||
    jobStatus === ScheduledJobStatus.CALLED_OFF ||
    jobStatus === ScheduledJobStatus.MISSED
  );
}

function displayName(first: string | null | undefined, last: string | null | undefined) {
  return [first, last].filter(Boolean).join(' ').trim() || 'Service user';
}

function initialsFromName(first: string | null | undefined, last: string | null | undefined) {
  const a = first?.trim().charAt(0) ?? '';
  const b = last?.trim().charAt(0) ?? '';
  return (a + b).toUpperCase() || '?';
}

function formatDob(d: Date) {
  return formatUkDateLabel(d);
}

function riskLevelWord(level: InitialAssessmentRiskLevel): string {
  if (level === InitialAssessmentRiskLevel.HIGH) return 'High';
  if (level === InitialAssessmentRiskLevel.MEDIUM) return 'Medium';
  return 'Low';
}

function riskLabel(risk: InitialAssessmentRiskType) {
  switch (risk) {
    case InitialAssessmentRiskType.FALLS:
      return 'Falls risk';
    case InitialAssessmentRiskType.HYDRATION:
      return 'Dehydration risk';
    case InitialAssessmentRiskType.SKIN_INTEGRITY:
      return 'Pressure ulcer risk';
    case InitialAssessmentRiskType.MOVING_HANDLING:
      return 'Moving & handling risk';
    case InitialAssessmentRiskType.LONE_WORKER:
      return 'Lone worker risk';
    default:
      return 'Risk flagged';
  }
}

function iconForTaskGroup(groupCode: string) {
  if (/hygiene|personal/.test(groupCode)) return 'hygiene';
  if (/nutrition|fluid/.test(groupCode)) return 'fluid';
  if (/medication/.test(groupCode)) return 'medication';
  if (/observation|monitor/.test(groupCode)) return 'observation';
  return 'task';
}

function iconForCarePlan(name: string) {
  if (/diabet/i.test(name)) return 'medication';
  if (/memory|dement/i.test(name)) return 'memory';
  if (/nutrition|hydrat/i.test(name)) return 'fluid';
  return 'care_plan';
}

function extractCarePlanBlurb(valuesJson: Prisma.JsonValue | null | undefined): string | null {
  if (!valuesJson || typeof valuesJson !== 'object' || Array.isArray(valuesJson)) return null;
  const obj = valuesJson as Record<string, unknown>;
  for (const key of ['summary', 'goal', 'overview', 'description']) {
    const v = obj[key];
    if (typeof v === 'string' && v.trim()) return v.trim().slice(0, 240);
  }
  return null;
}

function extractCommunicationNotes(text: string): string[] {
  const items: string[] = [];
  const lower = text.toLowerCase();
  if (/glasses|spectacle/.test(lower)) items.push('Reading glasses');
  if (/hard of hearing|hearing aid|deaf/.test(lower)) items.push('Hard of hearing');
  if (/announce yourself|knock before/.test(lower)) items.push('Announce yourself');
  return items;
}

function haversineMeters(lat1: number, lon1: number, lat2: number, lon2: number) {
  const R = 6371000;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

async function readFileHead(filePath: string, bytes: number): Promise<Buffer> {
  const handle = await fs.open(filePath, 'r');
  try {
    const buf = Buffer.alloc(bytes);
    const { bytesRead } = await handle.read(buf, 0, bytes, 0);
    return buf.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}
