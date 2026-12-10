import { cleanBodyMapLocationText } from './body-map-location-text.util';
import { assessPressureDamage, isNewPressureDamage, PRESSURE_DAMAGE_LABEL, type PressureDamageLevel } from './body-map-pressure-damage.util';
import { BadRequestException, Injectable, NotFoundException, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { existsSync, mkdirSync } from 'fs';
import { join } from 'path';
import {
  BodyMapAuditAction,
  BodyMapConditionStatus,
  BodyMapLinkedModule,
  BodyMapPhotoConsentStatus,
  BodyMapRecordStatus,
  BodyMapRecordType,
  BodyMapRiskLevel,
  Prisma,
} from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { OrgScopeService } from '../common/org-scope/org-scope.service';
import type { RequestUser } from '../common/decorators/current-user.decorator';
import { CreateBodyMapMarkerDto } from './dto/create-body-map-marker.dto';
import { BodyMapSafeguardingCheckDto } from './dto/body-map-safeguarding.dto';
import {
  BodyMapPressureAssessmentDto,
  BodyMapWoundAssessmentDto,
  CreateBodyMapLinkDto,
} from './dto/body-map-assessments.dto';
import {
  CloseBodyMapRecordDto,
  CreateBodyMapRecordDto,
  CreateBodyMapReviewDto,
  UpdateBodyMapRecordDto,
} from './dto/create-body-map-record.dto';
import { UpdateBodyMapMarkerDto } from './dto/update-body-map-marker.dto';
import { evaluateSafeguardingTrigger } from './body-map-safeguarding.util';
import {
  buildBodyMapRecordTypeCatalogLookups,
  staticBodyMapRecordTypeCatalogLookups,
} from './body-map-record-type-catalog.util';
import {
  BodyMapMedicationSiteService,
  mapMedicationSite,
  medicationSiteInclude,
} from './body-map-medication-site.service';
import { BodyMapAlertsService } from './body-map-alerts.service';
import {
  deriveWoundLifecycleFromAssessment,
  deriveWoundLifecycleFromReview,
  initialWoundLifecycleData,
  readWoundLifecycleStatus,
  withWoundLifecycle,
  woundLifecycleLabel,
} from './body-map-wound-lifecycle.util';
import { medicationRequiresBodyMapSiteFromMed } from './body-map-medication-eligibility.util';
import { assignBodyMapCanvasDisplayNumbers } from './body-map-canvas-display-numbers.util';
import {
  BodyMapMedicationSiteDto,
  CreateMedicationBodyMapSiteFromMarDto,
  PatchBodyMapMedicationSiteAdministrationDto,
} from './dto/body-map-medication-site.dto';
import { computeBodyMapOutstandingGaps } from './body-map-gaps.util';
import { buildBodyMapCqcPdf } from './body-map-cqc-pdf.util';
import { mapBodyMapVideo } from './body-map-video.util';
import { uploadBasePath } from '../common/utils/upload-path.util';
import { CareAlertService, type CareAlertResult } from '../care-alerts/care-alert.service';
import { loadOperationalTimeZone } from '../visit-tasks/visit-task-window.util';
import { formatUkDateTimeInZone } from '../common/utils/uk-date-label.util';
import { CarePolicyService } from '../care-policies/care-policy.service';
import type { BodyMapBodyView, BodyMapSide } from '@prisma/client';
import {
  bodyMapLocationLabel,
  bodyMapMarkerDisplay,
  isBodyMapRegionId,
} from './body-map-location-label.util';

const PHOTO_SEGMENTS = ['body-map', 'photos'] as const;

const recordInclude = {
  markers: { orderBy: { markerNumber: 'asc' as const } },
  reviews: {
    orderBy: { reviewedAt: 'desc' as const },
    take: 5,
    include: { reviewedBy: { select: { id: true, firstName: true, lastName: true, email: true } } },
  },
  photos: { orderBy: { createdAt: 'desc' as const } },
  videos: { where: { deletedAt: null }, orderBy: { createdAt: 'desc' as const } },
  safeguardingCheck: true,
  woundAssessment: true,
  pressureAssessment: true,
  medicationSite: { include: medicationSiteInclude },
  links: { orderBy: { createdAt: 'desc' as const } },
  createdBy: { select: { id: true, firstName: true, lastName: true, email: true } },
  recordedByEmployee: {
    select: { id: true, personalDetail: { select: { firstName: true, lastName: true } } },
  },
  serviceUser: { select: { id: true, firstName: true, lastName: true, preferredName: true } },
} satisfies Prisma.BodyMapRecordInclude;

type RecordRow = Prisma.BodyMapRecordGetPayload<{ include: typeof recordInclude }>;

function userDisplayName(u: {
  firstName: string | null;
  lastName: string | null;
  email: string;
} | null): string | null {
  if (!u) return null;
  const name = [u.firstName, u.lastName].filter(Boolean).join(' ').trim();
  return name || u.email;
}

function employeeDisplayName(
  e: { personalDetail: { firstName: string; lastName: string } | null } | null | undefined,
): string | null {
  const p = e?.personalDetail;
  if (!p) return null;
  return [p.firstName, p.lastName].filter(Boolean).join(' ').trim() || null;
}

function mapMarker(m: RecordRow['markers'][number]) {
  return {
    id: m.id,
    bodyMapRecordId: m.bodyMapRecordId,
    bodyView: m.bodyView,
    side: m.side,
    bodyPart: m.bodyPart,
    specificLocation: m.specificLocation,
    regionId: m.regionId,
    /** BM2 / BM9: e.g. "Right forearm (front)"; never the raw region id. */
    locationLabel: bodyMapLocationLabel(m),
    /** The label plus the carer's own detail, if any. */
    locationDisplay: bodyMapMarkerDisplay(m),
    xCoordinate: Number(m.xCoordinate),
    yCoordinate: Number(m.yCoordinate),
    markerNumber: m.markerNumber,
    markerType: m.markerType,
    riskLevel: m.riskLevel,
    status: m.status,
    isVisible: m.isVisible,
    createdAt: m.createdAt.toISOString(),
  };
}

function mapWoundAssessment(w: NonNullable<RecordRow['woundAssessment']>) {
  const lifecycleStatus = readWoundLifecycleStatus(w.assessmentData);
  return {
    id: w.id,
    woundType: w.woundType,
    exudate: w.exudate,
    dressing: w.dressing,
    nextDressingChange: w.nextDressingChange?.toISOString() ?? null,
    measurements: w.measurements,
    infectionSigns: w.infectionSigns,
    professionalInvolvement: w.professionalInvolvement,
    assessmentData: w.assessmentData,
    woundLifecycleStatus: lifecycleStatus,
    woundLifecycleLabel: lifecycleStatus ? woundLifecycleLabel(lifecycleStatus) : null,
    createdAt: w.createdAt.toISOString(),
    updatedAt: w.updatedAt.toISOString(),
  };
}

function mapPressureAssessment(p: NonNullable<RecordRow['pressureAssessment']>) {
  return {
    id: p.id,
    riskTool: p.riskTool,
    blanching: p.blanching,
    skinIntact: p.skinIntact,
    repositioningRecorded: p.repositioningRecorded,
    nonBlanching: p.nonBlanching,
    repositioningFrequency: p.repositioningFrequency,
    pressureEquipment: p.pressureEquipment,
    assessmentData: p.assessmentData,
    createdAt: p.createdAt.toISOString(),
    updatedAt: p.updatedAt.toISOString(),
  };
}

function extractStringField(json: unknown, key: string): string | null {
  if (!json || typeof json !== 'object' || Array.isArray(json)) return null;
  const val = (json as Record<string, unknown>)[key];
  return typeof val === 'string' && val.trim() ? val.trim() : null;
}

function mapRecord(row: RecordRow) {
  return {
    id: row.id,
    serviceUserId: row.serviceUserId,
    recordType: row.recordType,
    subType: row.subType,
    title: row.title,
    description: row.description,
    riskLevel: row.riskLevel,
    status: row.status,
    firstNoticedAt: row.firstNoticedAt?.toISOString() ?? null,
    noticedByType: row.noticedByType,
    noticedByName: row.noticedByName,
    causeSummary: row.causeSummary,
    actionSummary: row.actionSummary,
    observationDetails: row.observationDetails,
    // BM6: typed links; older rows not backfilled fall back to the details JSON.
    scheduledJobId:
      row.scheduledJobId ?? extractStringField(row.observationDetails, 'scheduledJobId'),
    scheduledVisitId:
      row.scheduledVisitId ?? extractStringField(row.observationDetails, 'scheduledVisitId'),
    recordedByEmployeeId: row.recordedByEmployeeId,
    recordedByName: employeeDisplayName(row.recordedByEmployee),
    reviewRequired: row.reviewRequired,
    nextReviewAt: row.nextReviewAt?.toISOString() ?? null,
    safeguardingTriggered: row.safeguardingTriggered,
    managerReviewRequired: row.managerReviewRequired,
    closedAt: row.closedAt?.toISOString() ?? null,
    closureNote: row.closureNote,
    isArchived: row.isArchived,
    // BM7: a record made in the carer app has no office user; show the carer.
    createdByName: userDisplayName(row.createdBy) ?? employeeDisplayName(row.recordedByEmployee),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    markers: row.markers.map(mapMarker),
    reviews: row.reviews.map(r => ({
      id: r.id,
      conditionStatus: r.conditionStatus,
      reviewNote: r.reviewNote,
      actionTaken: r.actionTaken,
      escalationRequired: r.escalationRequired,
      nextReviewAt: r.nextReviewAt?.toISOString() ?? null,
      reviewedAt: r.reviewedAt.toISOString(),
      reviewDetails: r.reviewDetails ?? null,
      /** BM-R1 / BM-R5: who made the update (office user or carer login). */
      reviewedByEmployeeId: r.reviewedByEmployeeId ?? null,
      reviewedByName: userDisplayName(r.reviewedBy),
    })),
    photos: row.photos.map(p => ({
      id: p.id,
      fileUrl: p.fileUrl,
      consentStatus: p.consentStatus,
      caption: p.caption,
      createdAt: p.createdAt.toISOString(),
    })),
    videos: row.videos.map(mapBodyMapVideo),
    safeguardingCheck: row.safeguardingCheck
      ? {
          id: row.safeguardingCheck.id,
          causeKnown: row.safeguardingCheck.causeKnown,
          explanationConsistent: row.safeguardingCheck.explanationConsistent,
          happenedBefore: row.safeguardingCheck.happenedBefore,
          immediateRisk: row.safeguardingCheck.immediateRisk,
          managerInformed: row.safeguardingCheck.managerInformed,
          incidentRequired: row.safeguardingCheck.incidentRequired,
          referralRequired: row.safeguardingCheck.referralRequired,
          referralReason: row.safeguardingCheck.referralReason,
          managerNotes: row.safeguardingCheck.managerNotes,
          completedAt: row.safeguardingCheck.completedAt.toISOString(),
        }
      : null,
    woundAssessment: row.woundAssessment ? mapWoundAssessment(row.woundAssessment) : null,
    pressureAssessment: row.pressureAssessment
      ? mapPressureAssessment(row.pressureAssessment)
      : null,
    medicationSite: row.medicationSite ? mapMedicationSite(row.medicationSite) : null,
    links: row.links.map(l => ({
      id: l.id,
      linkedModule: l.linkedModule,
      linkedRecordId: l.linkedRecordId,
      label: l.label,
      createdAt: l.createdAt.toISOString(),
    })),
    serviceUserName: row.serviceUser
      ? [row.serviceUser.preferredName, row.serviceUser.firstName, row.serviceUser.lastName]
          .filter(Boolean)
          .join(' ')
          .trim() || null
      : null,
  };
}

@Injectable()
export class BodyMapService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly medicationSiteService: BodyMapMedicationSiteService,
    private readonly alertsService: BodyMapAlertsService,
    private readonly orgScope: OrgScopeService,
    @Optional() private readonly careAlerts?: CareAlertService,
    @Optional() private readonly carePolicies?: CarePolicyService,
  ) {}

  /**
   * BM4: a safeguarding-triggered or high-risk entry reaches the office through the
   * care-alert pipeline (before, `BodyMapAlertsService` only kept an internal list nobody
   * was notified about). Routing (urgent / bell / off) comes from the care-alert policy.
   */
  private async escalateRecord(record: {
    id: string;
    serviceUserId: string;
    recordType: string;
    title: string | null;
    riskLevel: string;
    safeguardingTriggered: boolean;
    managerReviewRequired: boolean;
    observationDetails: unknown;
    scheduledJobId?: string | null;
    recordedByEmployeeId?: string | null;
    markers?: Array<{
      bodyPart: string;
      side: string | null;
      bodyView?: string | null;
    }>;
  }): Promise<CareAlertResult | null> {
    if (!this.careAlerts) return null;
    const highRisk =
      record.riskLevel === BodyMapRiskLevel.HIGH ||
      record.riskLevel === BodyMapRiskLevel.URGENT ||
      record.managerReviewRequired;
    if (!record.safeguardingTriggered && !highRisk) return null;
    const marker = record.markers?.[0];
    const where = marker
      ? bodyMapLocationLabel({
          bodyPart: marker.bodyPart,
          side: (marker.side as BodyMapSide | null) ?? null,
          bodyView: (marker.bodyView as BodyMapBodyView | null | undefined) ?? null,
        })
      : null;
    const kind = record.safeguardingTriggered ? 'BODY_MAP_SAFEGUARDING' : 'BODY_MAP_HIGH_RISK';
    const what = record.safeguardingTriggered
      ? 'Possible safeguarding concern'
      : 'High-risk body map entry';
    return this.careAlerts.raise({
      kind,
      serviceUserId: record.serviceUserId,
      scheduledJobId:
        record.scheduledJobId ?? extractStringField(record.observationDetails, 'scheduledJobId'),
      sourceType: 'BodyMapRecord',
      sourceId: record.id,
      title: where ? `${what}: ${where}` : what,
      detail: record.safeguardingTriggered
        ? `Unexplained ${record.recordType.toLowerCase()} recorded${where ? ` on the ${where.charAt(0).toLowerCase()}${where.slice(1)}` : ''}. Review the body map and decide on a safeguarding referral.`
        : `${record.title ?? record.recordType} (risk ${record.riskLevel.toLowerCase()}).`,
      employeeId:
        record.recordedByEmployeeId ??
        extractStringField(record.observationDetails, 'recordedByEmployeeId'),
      context: { bodyMapRecordId: record.id, riskLevel: record.riskLevel },
    });
  }

  /**
   * BM-R3 / D39: whether a pressure-area entry is new pressure damage (sub-type and answers, see
   * assessPressureDamage), and what the office's settings say to do with it.
   */
  private async pressureDamageOutcome(input: {
    serviceUserId: string;
    subType?: string | null;
    blanching?: string | null;
    nonBlanching?: string | null;
    skinIntact?: string | null;
  }) {
    const assessment = assessPressureDamage(input);
    const scope = { serviceUserId: input.serviceUserId };
    const from = this.carePolicies
      ? await this.carePolicies.value<string>('BODY_MAP_PRESSURE_DAMAGE_FROM', scope)
      : 'NON_BLANCHING';
    const action = this.carePolicies
      ? await this.carePolicies.value<string>('BODY_MAP_PRESSURE_DAMAGE_ACTION', scope)
      : 'REVIEW_AND_NOTIFY';
    const newDamage = isNewPressureDamage(assessment.level, from);
    return {
      ...assessment,
      newDamage,
      // A contradiction always goes to a manager: the record can't be trusted as it stands.
      review: (newDamage && action !== 'NOTIFY_ONLY') || assessment.contradictions.length > 0,
      notify: newDamage && action !== 'REVIEW_ONLY',
    };
  }

  /** BM-R3: tell the office about new pressure damage (routing: ALERT_ROUTING_BODY_MAP_PRESSURE_DAMAGE). */
  private async escalatePressureDamage(
    record: {
      id: string;
      serviceUserId: string;
      subType: string | null;
      riskLevel: string;
      observationDetails: unknown;
      scheduledJobId?: string | null;
      recordedByEmployeeId?: string | null;
      markers?: Array<{ bodyPart: string; side: string | null; bodyView?: string | null }>;
    },
    outcome: { level: PressureDamageLevel; contradictions: string[] },
  ): Promise<CareAlertResult | null> {
    if (!this.careAlerts) return null;
    const marker = record.markers?.[0];
    const where = marker
      ? bodyMapLocationLabel({
          bodyPart: marker.bodyPart,
          side: (marker.side as BodyMapSide | null) ?? null,
          bodyView: (marker.bodyView as BodyMapBodyView | null | undefined) ?? null,
        })
      : null;
    const what = record.subType?.trim() || PRESSURE_DAMAGE_LABEL[outcome.level];
    return this.careAlerts.raise({
      kind: 'BODY_MAP_PRESSURE_DAMAGE',
      serviceUserId: record.serviceUserId,
      scheduledJobId:
        record.scheduledJobId ?? extractStringField(record.observationDetails, 'scheduledJobId'),
      sourceType: 'BodyMapRecord',
      sourceId: record.id,
      title: where ? `New pressure damage: ${what}, ${where}` : `New pressure damage: ${what}`,
      detail: [
        `${what} recorded (risk ${record.riskLevel.toLowerCase()}). Check the area, the repositioning plan and whether it must be reported.`,
        ...outcome.contradictions.map((c) => `Check the answers: ${c}.`),
      ].join(' '),
      employeeId:
        record.recordedByEmployeeId ??
        extractStringField(record.observationDetails, 'recordedByEmployeeId'),
      context: { bodyMapRecordId: record.id, riskLevel: record.riskLevel, pressureLevel: outcome.level },
    });
  }

  /**
   * BM-R2: open records of the same type on the same part of the body, newest first: the likely
   * concern an older app's "Review existing concern" meant. Shown to the office to link.
   */
  async likelySameConcern(
    serviceUserId: string,
    dto: { recordType: BodyMapRecordType; bodyPart: string; bodyView?: BodyMapBodyView | null; regionId?: string | null },
  ): Promise<string[]> {
    const rows = await this.prisma.bodyMapRecord.findMany({
      where: {
        serviceUserId,
        recordType: dto.recordType,
        isArchived: false,
        status: { notIn: [BodyMapRecordStatus.CLOSED, BodyMapRecordStatus.RESOLVED] },
        markers: {
          some: dto.regionId
            ? { OR: [{ regionId: dto.regionId }, { bodyPart: { equals: dto.bodyPart, mode: 'insensitive' } }] }
            : { bodyPart: { equals: dto.bodyPart, mode: 'insensitive' } },
        },
      },
      orderBy: { createdAt: 'desc' },
      take: 5,
      select: { id: true },
    });
    return rows.map((r) => r.id);
  }

  private photoUploadRoot(): string {
    const base = this.config.get<string>('app.uploadBasePath', 'uploads');
    return join(uploadBasePath(base), ...PHOTO_SEGMENTS);
  }

  private photoPublicUrl(fileName: string): string {
    return `/uploads/${PHOTO_SEGMENTS.join('/')}/${fileName}`;
  }

  ensurePhotoUploadDir(): string {
    const root = this.photoUploadRoot();
    if (!existsSync(root)) mkdirSync(root, { recursive: true });
    return root;
  }

  maxPhotoBytes(): number {
    return this.config.get<number>('app.uploadMaxFileSizeBytes', 10_485_760);
  }

  private requiresManagerSignOff(record: {
    safeguardingTriggered: boolean;
    managerReviewRequired: boolean;
    riskLevel: BodyMapRiskLevel;
    status: BodyMapRecordStatus;
  }): boolean {
    return (
      record.safeguardingTriggered ||
      record.managerReviewRequired ||
      record.status === BodyMapRecordStatus.AWAITING_REVIEW ||
      record.riskLevel === BodyMapRiskLevel.HIGH ||
      record.riskLevel === BodyMapRiskLevel.URGENT
    );
  }

  private mapWoundInput(dto: BodyMapWoundAssessmentDto) {
    return {
      woundType: dto.woundType,
      exudate: dto.exudate,
      dressing: dto.dressing,
      nextDressingChange: dto.nextDressingChange ? new Date(dto.nextDressingChange) : undefined,
      measurements: dto.measurements,
      infectionSigns: dto.infectionSigns,
      professionalInvolvement: dto.professionalInvolvement,
      assessmentData: dto.assessmentData as Prisma.InputJsonValue | undefined,
    };
  }

  private mapPressureInput(dto: BodyMapPressureAssessmentDto) {
    return {
      riskTool: dto.riskTool,
      blanching: dto.blanching,
      skinIntact: dto.skinIntact,
      repositioningRecorded: dto.repositioningRecorded,
      nonBlanching: dto.nonBlanching,
      repositioningFrequency: dto.repositioningFrequency,
      pressureEquipment: dto.pressureEquipment,
      assessmentData: dto.assessmentData as Prisma.InputJsonValue | undefined,
    };
  }

  private mapSafeguardingInput(dto: BodyMapSafeguardingCheckDto) {
    return {
      causeKnown: dto.causeKnown,
      explanationConsistent: dto.explanationConsistent,
      happenedBefore: dto.happenedBefore,
      immediateRisk: dto.immediateRisk,
      managerInformed: dto.managerInformed,
      incidentRequired: dto.incidentRequired,
      referralRequired: dto.referralRequired,
      referralReason: dto.referralReason,
      managerReviewRequired: dto.managerReviewRequired ?? true,
      managerNotes: dto.managerNotes,
      checklistData: dto.checklistData as Prisma.InputJsonValue | undefined,
    };
  }

  private async ensureServiceUser(serviceUserId: string) {
    const u = await this.prisma.serviceUser.findFirst({
      where: { id: serviceUserId, deletedAt: null },
    });
    if (!u) throw new NotFoundException('Service user not found');
  }

  private async ensureRecord(recordId: string) {
    const r = await this.prisma.bodyMapRecord.findUnique({ where: { id: recordId } });
    if (!r) throw new NotFoundException('Body map record not found');
    return r;
  }

/**
   * BM6: the visit links a record is created with must exist and be this client's visit; a
   * visit id alone is completed with its job.
   */
  private async resolveVisitLinks(dto: CreateBodyMapRecordDto): Promise<{
    scheduledJobId: string | null;
    scheduledVisitId: string | null;
  }> {
    const jobId = dto.scheduledJobId?.trim() || null;
    const visitId = dto.scheduledVisitId?.trim() || null;
    if (!jobId && !visitId) return { scheduledJobId: null, scheduledVisitId: null };
    const visit = visitId
      ? await this.prisma.scheduledVisit.findFirst({
          where: { id: visitId },
          select: { id: true, scheduledJobId: true, serviceUserId: true },
        })
      : null;
    const job = await this.prisma.scheduledJob.findFirst({
      where: { id: jobId ?? visit?.scheduledJobId ?? '' },
      select: { id: true, serviceUserId: true },
    });
    if ((visitId && !visit) || !job || job.serviceUserId !== dto.serviceUserId) {
      throw new BadRequestException('The visit given is not a visit of this service user');
    }
    if (visit && visit.scheduledJobId !== job.id) {
      throw new BadRequestException('The visit given is not part of that job');
    }
    return { scheduledJobId: job.id, scheduledVisitId: visit?.id ?? null };
  }

  private async writeAudit(
    recordId: string,
    action: BodyMapAuditAction,
    actorUserId: string | null | undefined,
    payload?: Record<string, unknown>,
    actorEmployeeId?: string | null,
  ) {
    await this.prisma.bodyMapAuditLog.create({
      data: {
        bodyMapRecordId: recordId,
        action,
        actorUserId: actorUserId ?? undefined,
        actorEmployeeId: actorEmployeeId ?? undefined,
        payload: payload ? (payload as Prisma.InputJsonValue) : Prisma.JsonNull,
      },
    });
  }

  async listForServiceUser(serviceUserId: string, includeResolved = false) {
    await this.ensureServiceUser(serviceUserId);
    const rows = await this.prisma.bodyMapRecord.findMany({
      where: {
        serviceUserId,
        isArchived: false,
        ...(includeResolved ? {} : { status: { notIn: [BodyMapRecordStatus.CLOSED, BodyMapRecordStatus.RESOLVED] } }),
      },
      include: recordInclude,
      orderBy: [{ status: 'asc' }, { createdAt: 'desc' }],
    });
    return { records: assignBodyMapCanvasDisplayNumbers(rows.map(mapRecord)) };
  }

  async summary(serviceUserId: string) {
    await this.ensureServiceUser(serviceUserId);
    const now = new Date();
    const [activeCount, reviewDueCount, highRiskCount, safeguardingCount, lastReview] =
      await Promise.all([
      this.prisma.bodyMapRecord.count({
        where: {
          serviceUserId,
          isArchived: false,
          status: { in: [BodyMapRecordStatus.ACTIVE, BodyMapRecordStatus.MONITORING, BodyMapRecordStatus.AWAITING_REVIEW] },
        },
      }),
      this.prisma.bodyMapRecord.count({
        where: {
          serviceUserId,
          isArchived: false,
          status: { not: BodyMapRecordStatus.CLOSED },
          nextReviewAt: { lte: now },
        },
      }),
      this.prisma.bodyMapRecord.count({
        where: {
          serviceUserId,
          isArchived: false,
          riskLevel: { in: [BodyMapRiskLevel.HIGH, BodyMapRiskLevel.URGENT] },
          status: { not: BodyMapRecordStatus.CLOSED },
        },
      }),
      this.prisma.bodyMapRecord.count({
        where: {
          serviceUserId,
          isArchived: false,
          safeguardingTriggered: true,
          status: { not: BodyMapRecordStatus.CLOSED },
        },
      }),
      this.prisma.bodyMapReview.findFirst({
        where: { bodyMapRecord: { serviceUserId } },
        orderBy: { reviewedAt: 'desc' },
        select: { reviewedAt: true },
      }),
    ]);
    const medicationAlerts = await this.medicationSiteAlerts(serviceUserId);

    return {
      activeCount,
      reviewDueCount,
      highRiskCount,
      safeguardingCount,
      lastReviewAt: lastReview?.reviewedAt.toISOString() ?? null,
      medicationAlerts,
    };
  }

  /** Active markers summary for visit handover (§13, §23). */
  async handoverPreview(serviceUserId: string) {
    await this.ensureServiceUser(serviceUserId);
    const { records } = await this.listForServiceUser(serviceUserId, false);
    const now = Date.now();
    const concerns = records.map(r => {
      const marker = r.markers[0];
      return {
        recordId: r.id,
        recordType: r.recordType,
        subType: r.subType,
        riskLevel: r.riskLevel,
        status: r.status,
        bodyPart: marker?.bodyPart ?? null,
        specificLocation: marker?.specificLocation ?? null,
        locationLabel: marker?.locationLabel ?? null,
        bodyView: marker?.bodyView ?? null,
        nextReviewAt: r.nextReviewAt,
        reviewOverdue: r.nextReviewAt
          ? new Date(r.nextReviewAt).getTime() < now
          : false,
        safeguardingTriggered: r.safeguardingTriggered,
        descriptionPreview: r.description
          ? r.description.length > 160
            ? `${r.description.slice(0, 160)}…`
            : r.description
          : null,
      };
    });

    const patchSites = records
      .filter(
        r =>
          r.recordType === BodyMapRecordType.MEDICATION &&
          r.medicationSite &&
          (r.subType?.toLowerCase().includes('patch') ||
            r.medicationSite.medication?.medicationType?.code === 'PATCH'),
      )
      .map(r => ({
        recordId: r.id,
        medicineName:
          r.medicationSite!.medicineNameSnapshot ??
          r.medicationSite!.medication?.medicationName ??
          null,
        bodyPart: r.markers[0]?.bodyPart ?? null,
        nextChangeDue: r.medicationSite!.nextChangeDue,
        marMedicationId: r.medicationSite!.serviceUserMedicationId,
      }));

    return {
      serviceUserId,
      generatedAt: new Date().toISOString(),
      activeCount: records.length,
      highRiskCount: concerns.filter(c =>
        ['HIGH', 'URGENT'].includes(c.riskLevel),
      ).length,
      safeguardingCount: concerns.filter(c => c.safeguardingTriggered).length,
      reviewDueCount: concerns.filter(c => c.reviewOverdue).length,
      concerns,
      patchSites,
    };
  }

  async medicationSiteAlerts(serviceUserId: string) {
    const activeMeds = await this.prisma.serviceUserMedication.findMany({
      where: {
        serviceUserId,
        deletedAt: null,
        status: 'ACTIVE',
      },
      include: { medicationType: true, route: true },
      orderBy: { medicationName: 'asc' },
    });

    const siteLinkedMedIds = new Set(
      (
        await this.prisma.bodyMapMedicationSite.findMany({
          where: {
            serviceUserMedication: { serviceUserId },
            bodyMapRecord: {
              isArchived: false,
              status: { notIn: [BodyMapRecordStatus.CLOSED, BodyMapRecordStatus.RESOLVED] },
            },
          },
          select: { serviceUserMedicationId: true },
        })
      ).map(s => s.serviceUserMedicationId),
    );

    const missingBodyMapSites = activeMeds
      .filter(m => medicationRequiresBodyMapSiteFromMed(m) && !siteLinkedMedIds.has(m.id))
      .map(m => ({
        medicationId: m.id,
        medicationName: m.medicationName,
        medicationTypeCode: m.medicationType?.code ?? null,
      }));

    const now = new Date();
    const overduePatchSites = await this.prisma.bodyMapMedicationSite.findMany({
      where: {
        serviceUserMedication: { serviceUserId },
        nextChangeDue: { lt: now },
        bodyMapRecord: {
          isArchived: false,
          status: { notIn: [BodyMapRecordStatus.CLOSED, BodyMapRecordStatus.RESOLVED] },
        },
        OR: [
          { serviceUserMedication: { medicationType: { code: 'PATCH' } } },
          { bodyMapRecord: { subType: { contains: 'patch', mode: 'insensitive' } } },
        ],
      },
      include: {
        bodyMapRecord: { include: { markers: { take: 1, orderBy: { markerNumber: 'asc' } } } },
      },
      orderBy: { nextChangeDue: 'asc' },
      take: 20,
    });

    return {
      missingBodyMapSiteCount: missingBodyMapSites.length,
      missingBodyMapSites,
      overduePatchChangeCount: overduePatchSites.length,
      overduePatchChanges: overduePatchSites.map(s => ({
        recordId: s.bodyMapRecordId,
        medicationId: s.serviceUserMedicationId,
        medicineName: s.medicineNameSnapshot,
        nextChangeDue: s.nextChangeDue?.toISOString() ?? null,
        bodyPart: s.bodyMapRecord.markers[0]?.bodyPart ?? null,
      })),
    };
  }

  async getRecord(recordId: string) {
    const row = await this.prisma.bodyMapRecord.findUnique({
      where: { id: recordId },
      include: recordInclude,
    });
    if (!row) throw new NotFoundException('Body map record not found');
    return mapRecord(row);
  }

  /**
   * @param opts.actorEmployeeId the carer, when recorded in the carer app (BM6, BM7): stored as
   *   the record's carer and as the actor on its audit rows.
   */
  async createRecord(
    userId: string | null | undefined,
    dto: CreateBodyMapRecordDto,
    opts: { actorEmployeeId?: string | null } = {},
  ) {
    const actorUserId = userId?.trim() ? userId.trim() : undefined;
    const actorEmployeeId = opts.actorEmployeeId ?? undefined;
    await this.ensureServiceUser(dto.serviceUserId);
    const visitLinks = await this.resolveVisitLinks(dto);
    if (!dto.bodyPart?.trim()) {
      throw new BadRequestException('Body part is required');
    }

    const riskLevel = dto.riskLevel ?? BodyMapRiskLevel.MEDIUM;
    const status = dto.status ?? BodyMapRecordStatus.ACTIVE;
    const recordType = dto.recordType;
    const safeguarding = evaluateSafeguardingTrigger({
      recordType,
      subType: dto.subType,
      causeSummary: dto.causeSummary,
      observationDetails: dto.observationDetails,
    });
    const safeguardingTriggered = dto.safeguardingTriggered ?? safeguarding.safeguardingTriggered;
    const managerReviewRequired = dto.managerReviewRequired ?? safeguarding.managerReviewRequired;

    if (safeguardingTriggered && !dto.safeguardingCheck) {
      throw new BadRequestException(
        'Safeguarding checklist is required before saving this record',
      );
    }
    if (
      dto.safeguardingCheck?.referralRequired === 'No' &&
      !dto.safeguardingCheck.referralReason?.trim()
    ) {
      throw new BadRequestException(
        'Provide a reason when safeguarding referral is not required',
      );
    }
    if (dto.woundAssessment && recordType !== BodyMapRecordType.WOUND) {
      throw new BadRequestException('Wound assessment applies only to WOUND records');
    }
    if (dto.pressureAssessment && recordType !== BodyMapRecordType.PRESSURE) {
      throw new BadRequestException('Pressure assessment applies only to PRESSURE records');
    }
    this.medicationSiteService.validateMedicationSiteForRecord(recordType, dto);
    if (dto.medicationSite) {
      const med = await this.medicationSiteService.loadMedicationForSite(
        dto.serviceUserId,
        dto.medicationSite.serviceUserMedicationId,
      );
      this.medicationSiteService.assertMedicationEligible(med);
      const subType = dto.subType ?? this.medicationSiteService.suggestSubType(med);
      this.medicationSiteService.requireCreamFireRisk(
        subType,
        dto.medicationSite.fireRiskEmollient,
      );
      this.medicationSiteService.assertPatchSiteRules(dto.medicationSite, subType, med);
    }

    let patchWarnings: string[] = [];
    if (dto.medicationSite && dto.recordType === BodyMapRecordType.MEDICATION) {
      patchWarnings = await this.medicationSiteService.patchRotationWarnings({
        serviceUserId: dto.serviceUserId,
        bodyView: dto.bodyView,
        x: dto.xCoordinate,
        y: dto.yCoordinate,
      });
    }

    const pressure =
      recordType === BodyMapRecordType.PRESSURE
        ? await this.pressureDamageOutcome({
            serviceUserId: dto.serviceUserId,
            subType: dto.subType,
            blanching: dto.pressureAssessment?.blanching,
            nonBlanching: dto.pressureAssessment?.nonBlanching,
            skinIntact:
              dto.pressureAssessment?.skinIntact ??
              extractStringField(dto.observationDetails, 'skinIntact'),
          })
        : null;

    // BM8: no date chosen → the office's review interval for this type (and risk).
    const reviewRequired = dto.reviewRequired ?? true;
    const nextReviewAt = dto.nextReviewAt
      ? new Date(dto.nextReviewAt)
      : reviewRequired && this.carePolicies
        ? await this.carePolicies.bodyMapReviewDueAt({
            recordType,
            riskLevel,
            serviceUserId: dto.serviceUserId,
            from: dto.firstNoticedAt ? new Date(dto.firstNoticedAt) : new Date(),
          })
        : null;

    const created = await this.prisma.$transaction(async tx => {
      const record = await tx.bodyMapRecord.create({
        data: {
          serviceUserId: dto.serviceUserId,
          recordType,
          subType: dto.subType,
          title: dto.title ?? `${dto.recordType} — ${dto.bodyPart}`,
          description: dto.description,
          riskLevel,
          status:
            safeguardingTriggered || pressure?.review ? BodyMapRecordStatus.AWAITING_REVIEW : status,
          firstNoticedAt: dto.firstNoticedAt ? new Date(dto.firstNoticedAt) : new Date(),
          noticedByType: dto.noticedByType,
          noticedByName: dto.noticedByName,
          causeSummary: dto.causeSummary,
          actionSummary: dto.actionSummary,
          observationDetails: {
            ...(dto.observationDetails ?? {}),
            ...(dto.scheduledJobId ? { scheduledJobId: dto.scheduledJobId } : {}),
            ...(dto.scheduledVisitId ? { scheduledVisitId: dto.scheduledVisitId } : {}),
            ...(!extractStringField(dto.observationDetails, 'channel') ? { channel: 'admin' } : {}),
            ...(pressure
              ? {
                  pressureDamage: {
                    level: pressure.level,
                    newDamage: pressure.newDamage,
                    contradictions: pressure.contradictions,
                  },
                }
              : {}),
          } as Prisma.InputJsonValue,
          reviewRequired: dto.reviewRequired ?? true,
          nextReviewAt,
          safeguardingTriggered,
          // BM-R3: a carer's "review required: No" can't switch off a review the rules require.
          managerReviewRequired: managerReviewRequired || Boolean(pressure?.review),
          createdById: actorUserId,
          updatedById: actorUserId,
          scheduledJobId: visitLinks.scheduledJobId,
          scheduledVisitId: visitLinks.scheduledVisitId,
          recordedByEmployeeId: actorEmployeeId,
        },
      });

      const marker = await tx.bodyMapMarker.create({
        data: {
          bodyMapRecordId: record.id,
          bodyView: dto.bodyView,
          side: dto.side,
          bodyPart: dto.bodyPart.trim(),
          // BM2: a raw anatomy id is not location text; it is kept as the region id.
          // BM-R6: only the carer's own words; generated summaries are stripped.
          specificLocation: isBodyMapRegionId(dto.specificLocation)
            ? null
            : cleanBodyMapLocationText(dto.specificLocation, {
                bodyPart: dto.bodyPart,
                side: dto.side,
                bodyView: dto.bodyView,
              }),
          regionId:
            dto.regionId?.trim() ||
            extractStringField(dto.observationDetails, 'regionId') ||
            (isBodyMapRegionId(dto.specificLocation) ? dto.specificLocation!.trim() : null),
          xCoordinate: dto.xCoordinate,
          yCoordinate: dto.yCoordinate,
          markerNumber: 1,
          markerType: recordType,
          riskLevel,
          status,
          createdById: actorUserId,
        },
      });

      await tx.bodyMapAuditLog.create({
        data: {
          bodyMapRecordId: record.id,
          action: BodyMapAuditAction.CREATE,
          actorUserId: actorUserId,
          actorEmployeeId,
          payload: { markerId: marker.id },
        },
      });

      if (dto.safeguardingCheck) {
        await tx.bodyMapSafeguardingCheck.create({
          data: {
            bodyMapRecordId: record.id,
            ...this.mapSafeguardingInput(dto.safeguardingCheck),
            completedById: actorUserId,
          },
        });
        await tx.bodyMapAuditLog.create({
          data: {
            bodyMapRecordId: record.id,
            action: BodyMapAuditAction.SAFEGUARDING_CHECK,
            actorUserId: actorUserId,
            actorEmployeeId,
            payload: { referralRequired: dto.safeguardingCheck.referralRequired },
          },
        });
      }

      if (recordType === BodyMapRecordType.WOUND) {
        const woundInput = dto.woundAssessment
          ? this.mapWoundInput(dto.woundAssessment)
          : { assessmentData: undefined as Prisma.InputJsonValue | undefined };
        const priorData =
          woundInput.assessmentData && typeof woundInput.assessmentData === 'object'
            ? (woundInput.assessmentData as Record<string, unknown>)
            : {};
        let lifecycleData = withWoundLifecycle(
          { ...initialWoundLifecycleData(), ...priorData },
          'NEW',
        );
        const planned = deriveWoundLifecycleFromAssessment({
          dressing: dto.woundAssessment?.dressing,
          nextDressingChange: dto.woundAssessment?.nextDressingChange
            ? new Date(dto.woundAssessment.nextDressingChange)
            : null,
          professionalInvolvement: dto.woundAssessment?.professionalInvolvement,
          current: 'NEW',
        });
        if (planned) lifecycleData = withWoundLifecycle(lifecycleData, planned);
        await tx.bodyMapWoundAssessment.create({
          data: {
            bodyMapRecordId: record.id,
            ...woundInput,
            assessmentData: lifecycleData as Prisma.InputJsonValue,
            createdById: actorUserId,
          },
        });
        await tx.bodyMapAuditLog.create({
          data: {
            bodyMapRecordId: record.id,
            action: BodyMapAuditAction.WOUND_ASSESSMENT,
            actorUserId: actorUserId,
            actorEmployeeId,
          },
        });
      }

      if (dto.pressureAssessment) {
        await tx.bodyMapPressureAssessment.create({
          data: {
            bodyMapRecordId: record.id,
            ...this.mapPressureInput(dto.pressureAssessment),
            createdById: actorUserId,
          },
        });
        await tx.bodyMapAuditLog.create({
          data: {
            bodyMapRecordId: record.id,
            action: BodyMapAuditAction.PRESSURE_ASSESSMENT,
            actorUserId: actorUserId,
            actorEmployeeId,
          },
        });
      }

      if (dto.medicationSite) {
        await this.medicationSiteService.persistSiteInTransaction(tx, {
          recordId: record.id,
          serviceUserId: dto.serviceUserId,
          userId: actorUserId,
          dto: dto.medicationSite,
          isCreate: true,
          auditAction: BodyMapAuditAction.MEDICATION_SITE_CREATE,
        });
      }

      return tx.bodyMapRecord.findUniqueOrThrow({
        where: { id: record.id },
        include: recordInclude,
      });
    });

    const mapped = mapRecord(created);
    await this.alertsService.syncForServiceUser(dto.serviceUserId);
    // BM-R3: new pressure damage has its own alert; the generic high-risk one would repeat it.
    const escalation = pressure?.notify
      ? await this.escalatePressureDamage(created, pressure)
      : await this.escalateRecord(created);
    const withEscalation = { ...mapped, escalation, ...(pressure ? { pressureDamage: pressure } : {}) };
    return patchWarnings.length > 0 ? { ...withEscalation, warnings: patchWarnings } : withEscalation;
  }

  async updateRecord(userId: string, recordId: string, dto: UpdateBodyMapRecordDto) {
    const existing = await this.ensureRecord(recordId);
    if (existing.status === BodyMapRecordStatus.CLOSED) {
      throw new BadRequestException('Closed records cannot be edited');
    }

    const updated = (await this.prisma.bodyMapRecord.update({
      where: { id: recordId },
      data: {
        subType: dto.subType,
        title: dto.title,
        description: dto.description,
        riskLevel: dto.riskLevel,
        status: dto.status,
        nextReviewAt: dto.nextReviewAt ? new Date(dto.nextReviewAt) : undefined,
        causeSummary: dto.causeSummary,
        actionSummary: dto.actionSummary,
        observationDetails: dto.observationDetails as Prisma.InputJsonValue | undefined,
        updatedById: userId,
      },
      include: recordInclude,
    })) as RecordRow;

    if (dto.riskLevel) {
      await this.prisma.bodyMapMarker.updateMany({
        where: { bodyMapRecordId: recordId },
        data: { riskLevel: dto.riskLevel },
      });
    }

    await this.writeAudit(recordId, BodyMapAuditAction.UPDATE, userId, {
      editReason: dto.editReason,
      fields: Object.keys(dto).filter(k => k !== 'editReason'),
    });

    return mapRecord(updated);
  }

  async addMarker(userId: string, recordId: string, dto: CreateBodyMapMarkerDto) {
    const record = await this.ensureRecord(recordId);
    const count = await this.prisma.bodyMapMarker.count({ where: { bodyMapRecordId: recordId } });
    const marker = await this.prisma.bodyMapMarker.create({
      data: {
        bodyMapRecordId: recordId,
        bodyView: dto.bodyView,
        side: dto.side,
        bodyPart: dto.bodyPart.trim(),
        specificLocation: dto.specificLocation,
        xCoordinate: dto.xCoordinate,
        yCoordinate: dto.yCoordinate,
        markerNumber: count + 1,
        markerType: dto.markerType ?? record.recordType,
        riskLevel: dto.riskLevel ?? record.riskLevel,
        status: record.status,
        createdById: userId,
      },
    });
    await this.writeAudit(recordId, BodyMapAuditAction.ADD_MARKER, userId, { markerId: marker.id });
    return mapMarker(marker);
  }

  async updateMarker(userId: string, markerId: string, dto: UpdateBodyMapMarkerDto) {
    const marker = await this.prisma.bodyMapMarker.findUnique({ where: { id: markerId } });
    if (!marker) throw new NotFoundException('Marker not found');
    const updated = await this.prisma.bodyMapMarker.update({
      where: { id: markerId },
      data: {
        bodyView: dto.bodyView,
        side: dto.side,
        bodyPart: dto.bodyPart,
        specificLocation: dto.specificLocation,
        xCoordinate: dto.xCoordinate,
        yCoordinate: dto.yCoordinate,
        riskLevel: dto.riskLevel,
        status: dto.status,
        isVisible: dto.isVisible,
      },
    });
    await this.writeAudit(marker.bodyMapRecordId, BodyMapAuditAction.UPDATE_MARKER, userId, {
      markerId,
    });
    return mapMarker(updated);
  }

  /** @param actorEmployeeId the carer, when reviewed in the carer app (BM7). */
  async addReview(
    userId: string | null | undefined,
    recordId: string,
    dto: CreateBodyMapReviewDto,
    actorEmployeeId?: string | null,
  ) {
    const record = await this.ensureRecord(recordId);
    const conditionStatus = dto.conditionStatus as BodyMapConditionStatus;
    const reviewDetails = dto.woundReview
      ? (dto.woundReview as Prisma.InputJsonValue)
      : undefined;
    await this.prisma.$transaction(async tx => {
      await tx.bodyMapReview.create({
        data: {
          bodyMapRecordId: recordId,
          reviewedById: userId ?? undefined,
          reviewedByEmployeeId: actorEmployeeId ?? undefined,
          conditionStatus,
          reviewNote: dto.reviewNote,
          actionTaken: dto.actionTaken,
          escalationRequired: dto.escalationRequired ?? false,
          nextReviewAt: dto.nextReviewAt ? new Date(dto.nextReviewAt) : null,
          reviewDetails,
        },
      });
      let status: BodyMapRecordStatus =
        conditionStatus === BodyMapConditionStatus.RESOLVED
          ? BodyMapRecordStatus.RESOLVED
          : BodyMapRecordStatus.MONITORING;
      if (conditionStatus === BodyMapConditionStatus.WORSENING) {
        status = BodyMapRecordStatus.AWAITING_REVIEW;
      }
      const recordPatch: {
        status: BodyMapRecordStatus;
        nextReviewAt?: Date;
        updatedById?: string;
        managerReviewRequired?: boolean;
      } = {
        status,
        ...(userId ? { updatedById: userId } : {}),
      };
      if (dto.nextReviewAt) recordPatch.nextReviewAt = new Date(dto.nextReviewAt);
      if (conditionStatus === BodyMapConditionStatus.WORSENING) {
        recordPatch.managerReviewRequired = true;
      }
      await tx.bodyMapRecord.update({ where: { id: recordId }, data: recordPatch });
      await tx.bodyMapMarker.updateMany({
        where: { bodyMapRecordId: recordId },
        data: { status },
      });

      if (record.recordType === BodyMapRecordType.WOUND && dto.woundReview) {
        const existing = await tx.bodyMapWoundAssessment.findUnique({
          where: { bodyMapRecordId: recordId },
        });
        const priorData =
          existing?.assessmentData && typeof existing.assessmentData === 'object'
            ? (existing.assessmentData as Record<string, unknown>)
            : {};
        const lifecycle = deriveWoundLifecycleFromReview({
          conditionStatus,
          progressionComparison: dto.woundReview.progressionComparison,
          escalationRequired: dto.escalationRequired,
          professionalInvolvement: existing?.professionalInvolvement,
        });
        const assessmentData = withWoundLifecycle(
          { ...priorData, lastProgression: dto.woundReview.progressionComparison },
          lifecycle,
        );
        await tx.bodyMapWoundAssessment.upsert({
          where: { bodyMapRecordId: recordId },
          create: {
            bodyMapRecordId: recordId,
            measurements: dto.woundReview.measurements,
            dressing: dto.woundReview.dressing,
            nextDressingChange: dto.woundReview.nextDressingChange
              ? new Date(dto.woundReview.nextDressingChange)
              : undefined,
            assessmentData: assessmentData as Prisma.InputJsonValue,
            createdById: userId ?? undefined,
          },
          update: {
            measurements: dto.woundReview.measurements ?? existing?.measurements,
            dressing: dto.woundReview.dressing ?? existing?.dressing,
            nextDressingChange: dto.woundReview.nextDressingChange
              ? new Date(dto.woundReview.nextDressingChange)
              : existing?.nextDressingChange,
            assessmentData: assessmentData as Prisma.InputJsonValue,
          },
        });
      }
    });
    await this.writeAudit(
      recordId,
      BodyMapAuditAction.ADD_REVIEW,
      userId,
      { conditionStatus, woundReview: Boolean(dto.woundReview) },
      actorEmployeeId,
    );
    await this.alertsService.syncForServiceUser(record.serviceUserId);
    return this.getRecord(recordId);
  }

  listAlerts(serviceUserId: string) {
    return this.alertsService.listForServiceUser(serviceUserId);
  }

  dismissAlert(userId: string, serviceUserId: string, alertId: string) {
    return this.alertsService.dismiss(serviceUserId, alertId, userId);
  }

  /** Governance alerts; `actor` limits them to the user's branches (`null` = organisation-level caller). */
  branchGovernanceAlerts(actor: RequestUser | null) {
    return this.alertsService.listBranchGovernanceAlerts(this.orgScope.serviceUserAudienceWhere(actor));
  }

  async closeRecord(userId: string, recordId: string, dto: CloseBodyMapRecordDto) {
    const existing = await this.ensureRecord(recordId);
    if (existing.status === BodyMapRecordStatus.CLOSED) {
      throw new BadRequestException('Record is already closed');
    }
    if (this.requiresManagerSignOff(existing) && !dto.managerSignOff) {
      throw new BadRequestException(
        'Manager sign-off is required to close safeguarding, high-risk, or manager-review records',
      );
    }
    const closed = await this.prisma.$transaction(async tx => {
      const record = await tx.bodyMapRecord.update({
        where: { id: recordId },
        data: {
          status: BodyMapRecordStatus.CLOSED,
          closedAt: new Date(),
          closedById: userId,
          closureNote: dto.closureNote,
          updatedById: userId,
        },
        include: recordInclude,
      });
      await tx.bodyMapMarker.updateMany({
        where: { bodyMapRecordId: recordId },
        data: { status: BodyMapRecordStatus.CLOSED, isVisible: false },
      });
      if (existing.recordType === BodyMapRecordType.WOUND) {
        const wa = await tx.bodyMapWoundAssessment.findUnique({
          where: { bodyMapRecordId: recordId },
        });
        const priorData =
          wa?.assessmentData && typeof wa.assessmentData === 'object'
            ? (wa.assessmentData as Record<string, unknown>)
            : {};
        await tx.bodyMapWoundAssessment.upsert({
          where: { bodyMapRecordId: recordId },
          create: {
            bodyMapRecordId: recordId,
            assessmentData: withWoundLifecycle(priorData, 'CLOSED') as Prisma.InputJsonValue,
            createdById: userId,
          },
          update: {
            assessmentData: withWoundLifecycle(priorData, 'CLOSED') as Prisma.InputJsonValue,
          },
        });
      }
      return record;
    });
    await this.writeAudit(recordId, BodyMapAuditAction.CLOSE, userId, {
      closureNote: dto.closureNote,
      managerSignOff: dto.managerSignOff ?? false,
    });
    await this.alertsService.syncForServiceUser(closed.serviceUserId);
    return mapRecord(closed);
  }

  async saveWoundAssessment(userId: string, recordId: string, dto: BodyMapWoundAssessmentDto) {
    const record = await this.ensureRecord(recordId);
    if (record.recordType !== BodyMapRecordType.WOUND) {
      throw new BadRequestException('Wound assessment applies only to WOUND records');
    }
    const existing = await this.prisma.bodyMapWoundAssessment.findUnique({
      where: { bodyMapRecordId: recordId },
    });
    const mapped = this.mapWoundInput(dto);
    const priorData =
      (mapped.assessmentData && typeof mapped.assessmentData === 'object'
        ? (mapped.assessmentData as Record<string, unknown>)
        : null) ??
      (existing?.assessmentData && typeof existing.assessmentData === 'object'
        ? (existing.assessmentData as Record<string, unknown>)
        : initialWoundLifecycleData());
    const current = readWoundLifecycleStatus(priorData);
    const nextLifecycle = deriveWoundLifecycleFromAssessment({
      dressing: dto.dressing ?? existing?.dressing,
      nextDressingChange: dto.nextDressingChange
        ? new Date(dto.nextDressingChange)
        : existing?.nextDressingChange,
      professionalInvolvement: dto.professionalInvolvement ?? existing?.professionalInvolvement,
      current,
    });
    const assessmentData = nextLifecycle
      ? withWoundLifecycle(priorData, nextLifecycle)
      : priorData;
    await this.prisma.bodyMapWoundAssessment.upsert({
      where: { bodyMapRecordId: recordId },
      create: {
        bodyMapRecordId: recordId,
        ...mapped,
        assessmentData: assessmentData as Prisma.InputJsonValue,
        createdById: userId,
      },
      update: {
        ...mapped,
        assessmentData: assessmentData as Prisma.InputJsonValue,
      },
    });
    await this.writeAudit(recordId, BodyMapAuditAction.WOUND_ASSESSMENT, userId);
    await this.alertsService.syncForServiceUser(record.serviceUserId);
    return this.getRecord(recordId);
  }

  async savePressureAssessment(userId: string, recordId: string, dto: BodyMapPressureAssessmentDto) {
    const record = await this.ensureRecord(recordId);
    if (record.recordType !== BodyMapRecordType.PRESSURE) {
      throw new BadRequestException('Pressure assessment applies only to PRESSURE records');
    }
    await this.prisma.bodyMapPressureAssessment.upsert({
      where: { bodyMapRecordId: recordId },
      create: {
        bodyMapRecordId: recordId,
        ...this.mapPressureInput(dto),
        createdById: userId,
      },
      update: { ...this.mapPressureInput(dto) },
    });
    // BM-R3: judged with the record's sub-type, the same as at creation.
    const pressure = await this.pressureDamageOutcome({
      serviceUserId: record.serviceUserId,
      subType: record.subType,
      blanching: dto.blanching,
      nonBlanching: dto.nonBlanching,
      skinIntact: dto.skinIntact,
    });
    const wasFlagged = record.managerReviewRequired;
    if (pressure.review) {
      await this.prisma.bodyMapRecord.update({
        where: { id: recordId },
        data: {
          managerReviewRequired: true,
          status: BodyMapRecordStatus.AWAITING_REVIEW,
        },
      });
    }
    await this.writeAudit(recordId, BodyMapAuditAction.PRESSURE_ASSESSMENT, userId);
    if (pressure.notify && !wasFlagged) {
      const fresh = await this.prisma.bodyMapRecord.findUniqueOrThrow({
        where: { id: recordId },
        include: recordInclude,
      });
      await this.escalatePressureDamage(fresh, pressure);
    }
    return this.getRecord(recordId);
  }

  async addLink(userId: string, recordId: string, dto: CreateBodyMapLinkDto) {
    const record = await this.ensureRecord(recordId);
    let label = dto.label;
    if (dto.linkedModule === BodyMapLinkedModule.MAR) {
      const mar = await this.medicationSiteService.validateMarLink(
        record.serviceUserId,
        dto.linkedRecordId,
      );
      label = label ?? mar.medicationName;
    }
    const link = await this.prisma.bodyMapLink.create({
      data: {
        bodyMapRecordId: recordId,
        linkedModule: dto.linkedModule,
        linkedRecordId: dto.linkedRecordId,
        label,
        createdById: userId,
      },
    });
    await this.writeAudit(recordId, BodyMapAuditAction.ADD_LINK, userId, {
      linkId: link.id,
      linkedModule: dto.linkedModule,
      linkedRecordId: dto.linkedRecordId,
    });
    await this.alertsService.syncForServiceUser(record.serviceUserId);
    return {
      id: link.id,
      linkedModule: link.linkedModule,
      linkedRecordId: link.linkedRecordId,
      label: link.label,
      createdAt: link.createdAt.toISOString(),
    };
  }

  async exportEvidence(serviceUserId: string) {
    await this.ensureServiceUser(serviceUserId);
    const su = await this.prisma.serviceUser.findUnique({
      where: { id: serviceUserId },
      select: {
        id: true,
        firstName: true,
        lastName: true,
        preferredName: true,
        dateOfBirth: true,
        serviceUserNumber: true,
      },
    });
    const { records } = await this.listForServiceUser(serviceUserId, true);
    const audits = await Promise.all(
      records.map(async r => {
        const trail = await this.auditTrail(r.id);
        return { recordId: r.id, entries: trail.entries };
      }),
    );
    const activeMedicationSites = records
      .filter(r => r.recordType === BodyMapRecordType.MEDICATION && r.medicationSite)
      .map(r => ({
        recordId: r.id,
        subType: r.subType,
        status: r.status,
        medicationSite: r.medicationSite,
        markers: r.markers,
      }));

    const handoverPatchSites = activeMedicationSites
      .filter(
        r =>
          r.medicationSite &&
          (r.subType?.toLowerCase().includes('patch') ||
            r.medicationSite.medication?.medicationType?.code === 'PATCH'),
      )
      .map(r => ({
        recordId: r.recordId,
        medicineName: r.medicationSite!.medicineNameSnapshot,
        strength: r.medicationSite!.strength,
        bodyPart: r.markers[0]?.bodyPart ?? null,
        specificLocation: r.markers[0]?.specificLocation ?? null,
        bodyView: r.markers[0]?.bodyView ?? null,
        oldPatchBodyPart: r.medicationSite!.oldPatchBodyPart,
        nextChangeDue: r.medicationSite!.nextChangeDue,
        lastAdministrationAt:
          r.medicationSite!.lastAdministrationEvent?.actualDateTime ?? null,
        marMedicationId: r.medicationSite!.serviceUserMedicationId,
      }));

    const activeRecords = records.filter(
      r => !['CLOSED', 'RESOLVED', 'ARCHIVED'].includes(r.status),
    );
    const outstandingGaps = computeBodyMapOutstandingGaps(activeRecords);

    return {
      exportedAt: new Date().toISOString(),
      activeMedicationSites,
      handoverPatchSites,
      serviceUser: su
        ? {
            id: su.id,
            name: [su.preferredName, su.firstName, su.lastName].filter(Boolean).join(' '),
            dateOfBirth: su.dateOfBirth?.toISOString() ?? null,
            serviceUserNumber: su.serviceUserNumber,
          }
        : null,
      summary: await this.summary(serviceUserId),
      records,
      auditTrails: audits,
      outstandingGaps,
      format: 'cqc-evidence-v1',
    };
  }

  async cqcEvidenceForRecord(recordId: string) {
    const record = await this.getRecord(recordId);
    const trail = await this.auditTrail(recordId);
    const gaps = computeBodyMapOutstandingGaps([record]);
    const su = await this.prisma.serviceUser.findUnique({
      where: { id: record.serviceUserId },
      select: {
        id: true,
        firstName: true,
        lastName: true,
        preferredName: true,
        dateOfBirth: true,
        serviceUserNumber: true,
      },
    });
    return {
      format: 'cqc-evidence-record-v1',
      generatedAt: new Date().toISOString(),
      serviceUser: su
        ? {
            id: su.id,
            name: [su.preferredName, su.firstName, su.lastName].filter(Boolean).join(' '),
            dateOfBirth: su.dateOfBirth?.toISOString() ?? null,
            serviceUserNumber: su.serviceUserNumber,
          }
        : null,
      record,
      auditTrail: trail.entries,
      outstandingGaps: gaps,
    };
  }

  async exportEvidencePdf(serviceUserId: string) {
    const pack = await this.exportEvidence(serviceUserId);
    const su = pack.serviceUser;
    const active = pack.records.filter(
      r => !['CLOSED', 'RESOLVED', 'ARCHIVED'].includes(r.status),
    );
    const pdf = await buildBodyMapCqcPdf({
      serviceUserName: su?.name ?? 'Service user',
      serviceUserNumber: su?.serviceUserNumber ?? null,
      // Date of birth is a calendar date; the export time is shown in the org's zone (RC17).
      dateOfBirth: su?.dateOfBirth
        ? new Date(su.dateOfBirth).toLocaleDateString('en-GB', { timeZone: 'UTC' })
        : null,
      generatedAt: formatUkDateTimeInZone(
        new Date(pack.exportedAt),
        await loadOperationalTimeZone(this.prisma),
      ),
      summary: {
        activeCount: pack.summary.activeCount,
        reviewDueCount: pack.summary.reviewDueCount,
        highRiskCount: pack.summary.highRiskCount,
        safeguardingCount: pack.summary.safeguardingCount ?? 0,
      },
      gaps: pack.outstandingGaps ?? [],
      records: active.map(r => ({
        recordType: r.recordType,
        subType: r.subType,
        status: r.status,
        riskLevel: r.riskLevel,
        bodyPart: r.markers[0]?.bodyPart ?? null,
        description: r.description,
        nextReviewAt: r.nextReviewAt,
      })),
    });
    return { pdf, filename: `body-map-cqc-${serviceUserId.slice(0, 8)}.pdf` };
  }

  /** Counts and samples across records; `actor` limits them to the user's branches. */
  async analytics(actor: RequestUser | null) {
    const now = new Date();
    const audience = this.orgScope.serviceUserAudienceWhere(actor);
    const baseWhere: Prisma.BodyMapRecordWhereInput = {
      isArchived: false,
      ...(audience ? { AND: [{ serviceUser: audience }] } : {}),
      status: {
        notIn: [BodyMapRecordStatus.CLOSED, BodyMapRecordStatus.RESOLVED],
      },
    };

    const [activeCount, reviewDueCount, highRiskCount, safeguardingCount, byType] =
      await Promise.all([
        this.prisma.bodyMapRecord.count({ where: baseWhere }),
        this.prisma.bodyMapRecord.count({
          where: { ...baseWhere, nextReviewAt: { lte: now } },
        }),
        this.prisma.bodyMapRecord.count({
          where: {
            ...baseWhere,
            riskLevel: { in: [BodyMapRiskLevel.HIGH, BodyMapRiskLevel.URGENT] },
          },
        }),
        this.prisma.bodyMapRecord.count({
          where: { ...baseWhere, safeguardingTriggered: true },
        }),
        this.prisma.bodyMapRecord.groupBy({
          by: ['recordType'],
          where: baseWhere,
          _count: { _all: true },
        }),
      ]);

    const queue = await this.reviewQueue(actor);

    const gapSample = await this.prisma.bodyMapRecord.findMany({
      where: baseWhere,
      include: {
        medicationSite: { select: { lastAdministrationEventId: true } },
        links: { select: { linkedModule: true } },
      },
      take: 500,
    });
    const outstandingGaps = computeBodyMapOutstandingGaps(
      gapSample.map(r => ({
        id: r.id,
        recordType: r.recordType,
        subType: r.subType,
        status: r.status,
        nextReviewAt: r.nextReviewAt?.toISOString() ?? null,
        medicationSite: r.medicationSite,
        links: r.links,
        actionSummary: r.actionSummary,
      })),
    );

    return {
      generatedAt: new Date().toISOString(),
      totals: {
        activeCount,
        reviewDueCount,
        highRiskCount,
        safeguardingCount,
        reviewQueueCount: queue.records.length,
        outstandingGapCount: outstandingGaps.length,
      },
      byRecordType: byType.map(row => ({
        recordType: row.recordType,
        count: row._count?._all ?? 0,
      })),
      gapCodes: outstandingGaps.reduce(
        (acc, g) => {
          acc[g.code] = (acc[g.code] ?? 0) + 1;
          return acc;
        },
        {} as Record<string, number>,
      ),
    };
  }

  async patchRotationCheck(
    serviceUserId: string,
    opts: { bodyView: string; x: number; y: number; excludeRecordId?: string },
  ) {
    await this.ensureServiceUser(serviceUserId);
    const bodyViews = ['FRONT', 'BACK', 'LEFT', 'RIGHT', 'FACE', 'HAND', 'FOOT'] as const;
    if (!bodyViews.includes(opts.bodyView as (typeof bodyViews)[number])) {
      throw new BadRequestException('Invalid bodyView for patch rotation check');
    }
    if (!Number.isFinite(opts.x) || !Number.isFinite(opts.y)) {
      throw new BadRequestException('x and y coordinates are required');
    }
    const warnings = await this.medicationSiteService.patchRotationWarnings({
      serviceUserId,
      bodyView: opts.bodyView as (typeof bodyViews)[number],
      x: opts.x,
      y: opts.y,
      excludeRecordId: opts.excludeRecordId,
    });
    return { warnings };
  }

  async saveMedicationSite(userId: string, recordId: string, dto: BodyMapMedicationSiteDto) {
    const record = await this.ensureRecord(recordId);
    if (record.recordType !== BodyMapRecordType.MEDICATION) {
      throw new BadRequestException('Medication site applies only to MEDICATION records');
    }
    if (record.status === BodyMapRecordStatus.CLOSED) {
      throw new BadRequestException('Closed records cannot be updated');
    }
    const med = await this.medicationSiteService.loadMedicationForSite(
      record.serviceUserId,
      dto.serviceUserMedicationId,
    );
    this.medicationSiteService.assertMedicationEligible(med);
    const subType = record.subType ?? this.medicationSiteService.suggestSubType(med);
    this.medicationSiteService.requireCreamFireRisk(subType, dto.fireRiskEmollient);
    this.medicationSiteService.assertPatchSiteRules(dto, subType, med);

    const existing = await this.prisma.bodyMapMedicationSite.findUnique({
      where: { bodyMapRecordId: recordId },
    });

    await this.prisma.$transaction(async tx => {
      await this.medicationSiteService.persistSiteInTransaction(tx, {
        recordId,
        serviceUserId: record.serviceUserId,
        userId,
        dto,
        isCreate: !existing,
        auditAction: existing
          ? BodyMapAuditAction.MEDICATION_SITE_UPDATE
          : BodyMapAuditAction.MEDICATION_SITE_CREATE,
      });
    });

    return this.getRecord(recordId);
  }

  async getMedicationSiteForChart(serviceUserId: string, medicationId: string) {
    await this.ensureServiceUser(serviceUserId);
    const site = await this.medicationSiteService.findActiveSiteForMedication(
      serviceUserId,
      medicationId,
    );
    if (!site) {
      return { linked: false, bodyMapRecordId: null, medicationSite: null, record: null };
    }
    const record = await this.getRecord(site.bodyMapRecordId);
    return {
      linked: true,
      bodyMapRecordId: site.bodyMapRecordId,
      medicationSite: mapMedicationSite(site),
      record,
    };
  }

  async createMedicationSiteFromMar(
    userId: string,
    serviceUserId: string,
    medicationId: string,
    dto: CreateMedicationBodyMapSiteFromMarDto,
  ) {
    await this.ensureServiceUser(serviceUserId);
    const med = await this.medicationSiteService.loadMedicationForSite(serviceUserId, medicationId);
    this.medicationSiteService.assertMedicationEligible(med);

    const existing = await this.medicationSiteService.findActiveSiteForMedication(
      serviceUserId,
      medicationId,
    );
    if (existing) {
      throw new BadRequestException(
        'An active body map site already exists for this medication. Open the existing record or close it before creating another.',
      );
    }

    const subType =
      dto.subType ?? this.medicationSiteService.suggestSubType(med) ?? 'Medication site';
    this.medicationSiteService.requireCreamFireRisk(
      subType,
      dto.medicationSite.fireRiskEmollient,
    );

    const createDto: CreateBodyMapRecordDto = {
      serviceUserId,
      recordType: BodyMapRecordType.MEDICATION,
      subType,
      title: dto.title ?? `${med.medicationName} — ${dto.bodyPart}`,
      description: dto.description,
      riskLevel: dto.riskLevel,
      bodyView: dto.bodyView,
      side: dto.side,
      bodyPart: dto.bodyPart,
      specificLocation: dto.specificLocation,
      xCoordinate: dto.xCoordinate,
      yCoordinate: dto.yCoordinate,
      medicationSite: {
        ...dto.medicationSite,
        serviceUserMedicationId: medicationId,
        medicineNameSnapshot:
          dto.medicationSite.medicineNameSnapshot ?? med.medicationName,
        strength: dto.medicationSite.strength ?? med.strength ?? undefined,
        frequencyText:
          dto.medicationSite.frequencyText ?? med.frequencyText ?? med.frequency?.name ?? undefined,
      },
    };

    return this.createRecord(userId, createDto);
  }

  async patchMedicationSiteAdministration(
    userId: string,
    recordId: string,
    dto: PatchBodyMapMedicationSiteAdministrationDto,
  ) {
    const record = await this.ensureRecord(recordId);
    const site = await this.prisma.bodyMapMedicationSite.findUnique({
      where: { bodyMapRecordId: recordId },
    });
    if (!site) {
      throw new NotFoundException('Medication site not found on this record');
    }
    if (dto.lastAdministrationEventId) {
      await this.medicationSiteService.validateAdministrationEvent(
        record.serviceUserId,
        site.serviceUserMedicationId,
        dto.lastAdministrationEventId,
      );
    }
    await this.prisma.bodyMapMedicationSite.update({
      where: { bodyMapRecordId: recordId },
      data: { lastAdministrationEventId: dto.lastAdministrationEventId },
    });
    await this.writeAudit(recordId, BodyMapAuditAction.MEDICATION_SITE_UPDATE, userId, {
      lastAdministrationEventId: dto.lastAdministrationEventId,
      administrationLinkCleared: dto.lastAdministrationEventId === null,
    });
    return this.getRecord(recordId);
  }

  async lookups() {
    const count = await this.prisma.bodyMapRecordTypeCatalog.count({ where: { isActive: true } });
    if (count === 0) {
      return staticBodyMapRecordTypeCatalogLookups();
    }
    return buildBodyMapRecordTypeCatalogLookups(this.prisma);
  }

  /**
   * Manager review queue. `actor` limits it to people in the user's branches (RP-38 follow-up: body map
   * photos and injuries are special-category data); `null` is an organisation-level system caller.
   */
  async reviewQueue(
    actor: RequestUser | null,
    opts?: { overdueOnly?: boolean; serviceUserId?: string; locationId?: string },
  ) {
    const now = new Date();
    const audience = this.orgScope.serviceUserAudienceWhere(actor);
    const rows = await this.prisma.bodyMapRecord.findMany({
      where: {
        isArchived: false,
        ...(audience ? { AND: [{ serviceUser: audience }] } : {}),
        status: { notIn: [BodyMapRecordStatus.CLOSED, BodyMapRecordStatus.RESOLVED] },
        ...(opts?.serviceUserId ? { serviceUserId: opts.serviceUserId } : {}),
        ...(opts?.locationId
          ? { serviceUser: { locationId: opts.locationId, deletedAt: null } }
          : {}),
        OR: opts?.overdueOnly
          ? [{ nextReviewAt: { lte: now } }]
          : [
              { status: BodyMapRecordStatus.AWAITING_REVIEW },
              { managerReviewRequired: true },
              { safeguardingTriggered: true },
              { nextReviewAt: { lte: now } },
            ],
      },
      include: recordInclude,
      orderBy: [
        { riskLevel: 'desc' },
        { safeguardingTriggered: 'desc' },
        { nextReviewAt: 'asc' },
        { createdAt: 'asc' },
      ],
      take: 200,
    });
    return {
      records: rows.map(r => ({
        ...mapRecord(r),
        queueReasons: [
          r.status === BodyMapRecordStatus.AWAITING_REVIEW ? 'Awaiting manager review' : null,
          r.safeguardingTriggered ? 'Safeguarding triggered' : null,
          r.managerReviewRequired ? 'Manager review required' : null,
          r.nextReviewAt && r.nextReviewAt <= now ? 'Review overdue' : null,
        ].filter(Boolean) as string[],
      })),
      total: rows.length,
    };
  }

  async uploadPhoto(
    userId: string | null | undefined,
    recordId: string,
    file: Express.Multer.File,
    consentStatus: BodyMapPhotoConsentStatus,
    caption?: string,
    /** The carer, when uploaded from the carer app (BM7). */
    actorEmployeeId?: string | null,
  ) {
    if (consentStatus !== BodyMapPhotoConsentStatus.GRANTED) {
      throw new BadRequestException('Photo consent must be granted before upload');
    }
    await this.ensureRecord(recordId);
    const allowed = new Set(['image/jpeg', 'image/png', 'image/webp']);
    if (!allowed.has(file.mimetype)) {
      throw new BadRequestException('Only JPEG, PNG, and WebP images are allowed');
    }
    if (file.size > this.maxPhotoBytes()) {
      throw new BadRequestException('File exceeds maximum allowed size');
    }
    const fileUrl = this.photoPublicUrl(file.filename);

    const photo = await this.prisma.$transaction(async tx => {
      const created = await tx.bodyMapPhoto.create({
        data: {
          bodyMapRecordId: recordId,
          fileName: file.filename,
          originalName: file.originalname,
          fileUrl,
          fileSize: file.size,
          mimeType: file.mimetype,
          consentStatus,
          caption,
          uploadedById: userId ?? undefined,
        },
      });
      await tx.bodyMapAuditLog.create({
        data: {
          bodyMapRecordId: recordId,
          action: BodyMapAuditAction.ADD_PHOTO,
          actorUserId: userId ?? undefined,
          actorEmployeeId: actorEmployeeId ?? undefined,
          payload: { photoId: created.id, consentStatus },
        },
      });
      return created;
    });

    return {
      id: photo.id,
      fileUrl: photo.fileUrl,
      consentStatus: photo.consentStatus,
      caption: photo.caption,
      createdAt: photo.createdAt.toISOString(),
    };
  }

  async addSafeguardingCheck(userId: string, recordId: string, dto: BodyMapSafeguardingCheckDto) {
    const record = await this.ensureRecord(recordId);
    if (!record.safeguardingTriggered) {
      throw new BadRequestException('Record is not flagged for safeguarding');
    }
    const existing = await this.prisma.bodyMapSafeguardingCheck.findUnique({
      where: { bodyMapRecordId: recordId },
    });
    if (existing) {
      throw new BadRequestException('Safeguarding checklist already completed for this record');
    }
    await this.prisma.$transaction(async tx => {
      await tx.bodyMapSafeguardingCheck.create({
        data: {
          bodyMapRecordId: recordId,
          ...this.mapSafeguardingInput(dto),
          completedById: userId,
        },
      });
      await tx.bodyMapAuditLog.create({
        data: {
          bodyMapRecordId: recordId,
          action: BodyMapAuditAction.SAFEGUARDING_CHECK,
          actorUserId: userId,
        },
      });
    });
    return this.getRecord(recordId);
  }

  async auditTrail(recordId: string) {
    await this.ensureRecord(recordId);
    const rows = await this.prisma.bodyMapAuditLog.findMany({
      where: { bodyMapRecordId: recordId },
      orderBy: { createdAt: 'desc' },
      include: {
        actor: { select: { id: true, firstName: true, lastName: true, email: true } },
        actorEmployee: {
    select: { id: true, personalDetail: { select: { firstName: true, lastName: true } } },
  },
      },
    });
    return {
      entries: rows.map(e => ({
        id: e.id,
        action: e.action,
        // BM7: carer actions name the carer (they were shown as "System").
        actorName: userDisplayName(e.actor) ?? employeeDisplayName(e.actorEmployee),
        actorType: e.actor ? 'OFFICE' : e.actorEmployee ? 'CARER' : 'SYSTEM',
        payload: e.payload,
        createdAt: e.createdAt.toISOString(),
      })),
    };
  }
}
