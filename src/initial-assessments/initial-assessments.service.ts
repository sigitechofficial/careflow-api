import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  Injectable,
  InternalServerErrorException,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import {
  CarePathwayFormType,
  DataAccessType,
  InitialAssessmentStatus as PrismaStatus,
  Prisma,
  ServiceUserCarePlanInstanceStatus,
  ServiceUserClinicalDataSource,
} from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { OrgScopeService } from '../common/org-scope/org-scope.service';
import type { RequestUser } from '../common/decorators/current-user.decorator';
import { buildPaginationMeta } from '../common/utils/pagination.util';
import { auditSnapshot } from '../common/utils/audit-snapshot.util';
import type { RequestAuditMeta } from '../common/utils/request-audit-meta.util';
import { AuditLogsService } from '../audit-logs/audit-logs.service';
import { AuditModule } from '../audit-logs/enums/audit-module.enum';
import { AuditAction } from '../audit-logs/enums/audit-action.enum';
import { InitialAssessmentStatus } from './enums/initial-assessment-status.enum';
import { CreateInitialAssessmentSubmissionDto } from './dto/create-initial-assessment-submission.dto';
import { UpdateInitialAssessmentSubmissionDto } from './dto/update-initial-assessment-submission.dto';
import { InitialAssessmentQueryDto } from './dto/initial-assessment-query.dto';
import { SaveInitialAssessmentAnswersDto } from './dto/save-initial-assessment-answers.dto';
import { SubmitInitialAssessmentDto } from './dto/submit-initial-assessment.dto';
import { ReviewInitialAssessmentDto } from './dto/review-initial-assessment.dto';
import { UpdateInitialAssessmentStatusDto } from './dto/update-initial-assessment-status.dto';
import { InitialAssessmentNotificationHook } from './initial-assessment-notification.hook';
import { expandAnswersWithCrossFieldSync } from './initial-assessment-cross-field-sync.util';
import {
  ABOUT_ME_REF_TYPE,
  aboutMeAnswerText,
  aboutMeKeyForQuestion,
  applyAboutMeAnswers,
  isAboutMeJsonEmpty,
  parseAboutMeJson,
  practicalCareAboutMeChanges,
} from './initial-assessment-about-me-sync.util';
import { domCareChangesFromAnswers } from './initial-assessment-dom-care-sync.util';
import {
  LPA_CONTACT_FIELD_KEY,
  LPA_NAME_FIELD_KEY,
  LPA_RELATIONSHIP_CODE,
  fieldKeyOf,
  lpaContactWrite,
  parseLpaContactText,
} from './initial-assessment-lpa-contact-sync.util';
import {
  MED_ADMINISTERED_BY_FIELD_KEY,
  MED_LEVEL_FIELD_KEY,
  firstOption,
  medicationSupportChangesFromAnswers,
} from './initial-assessment-medication-sync.util';
import {
  partitionSubmitValidationBlocks,
  validateInitialAssessmentSubmission,
  waterlowScoreFromMetadata,
} from './initial-assessment-validation.util';
import { buildAutoActionsFromSubmission } from './initial-assessment-action-generation.util';
import {
  addDays,
  buildAutoRiskRecordsFromSubmission,
  calculateRiskLevel,
  reviewDaysFor,
} from './initial-assessment-risk-generation.util';
import { loadReviewSettings } from '../organisation-general-settings/review-settings.util';
import { buildLoneWorkerRiskDraft } from './initial-assessment-lone-worker-risk.util';
import {
  bodyMapMetadataPatch,
  bodyMapRequiredFromSubmission,
  ensureBodyMapBaseline,
  existingBodyMapRecordId,
} from './initial-assessment-body-map.util';
import { InitialAssessmentCarePlanRulesService } from './initial-assessment-care-plan-rules.service';
import { buildCarePlanRecommendations } from './initial-assessment-care-plan.util';
import { loadRequiredAssessments } from './initial-assessment-required-assessments.util';
import {
  applyCarePlanDecisions,
  carePlanDecisionChangeError,
  effectiveCarePlanDecision,
  findCarePlanRecommendation,
  readCarePlanDecisions,
  type StoredCarePlanDecision,
} from './initial-assessment-care-plan-decisions.util';
import { CarePlanComposeService } from '../service-user-care-plans/care-plan-compose.service';
import { CarePlanReassessmentService } from './care-plan-reassessment.service';
import {
  buildAcceptedRecommendationDraft,
  type AcceptedRecommendationDraft,
} from '../service-user-care-plans/ia-accepted-recommendation-draft.util';
import { storedStatusForDecision } from './initial-assessment-care-plan-recommendation-store.util';
import { assertInitialAssessmentStatusTransition } from './initial-assessment-status-transition.util';
import { resolveCarePlanFormFromCatalogue } from './initial-assessment-care-plan-area-map.util';
import { ServiceUserVisitPlansService } from '../service-user-visit-plans/service-user-visit-plans.service';
import { CarePlanRecommendationDecision } from './dto/initial-assessment-care-plan-decision.dto';
import type { InitialAssessmentReviewQueueQueryDto } from './dto/initial-assessment-review-queue-query.dto';
import { comparableAnswerValue } from './initial-assessment-answer-format.util';
import { loadInitialAssessmentAgencySettings } from './initial-assessment-agency-settings.util';
import { syncEmergencyContactAnswerFromProfile } from './initial-assessment-contacts-sync.util';
import {
  careActivationBlockedFromValidation,
  careActivationBlockReasons,
  careActivationBlockerText,
  evaluateCareActivation,
} from './initial-assessment-care-activation.util';
import {
  buildClinicalMetadataPatch,
  buildFallsAssessmentSnapshot,
  buildMedicationListSnapshot,
  buildVitalsSnapshot,
  parseStoredClinicalMetadata,
  syncFallsToObservation,
  syncVitalsToObservations,
} from './initial-assessment-clinical.util';
import {
  CreateInitialAssessmentActionDto,
  UpdateInitialAssessmentActionDto,
} from './dto/initial-assessment-action.dto';
import {
  CreateInitialAssessmentRiskRecordDto,
  UpdateInitialAssessmentRiskRecordDto,
} from './dto/initial-assessment-risk-record.dto';
import { UploadInitialAssessmentAttachmentDto } from './dto/initial-assessment-attachment.dto';
import { initialAssessmentFilePublicUrl } from './initial-assessment-upload.util';
import {
  InitialAssessmentActionPriority,
  InitialAssessmentActionStatus,
  InitialAssessmentActionType,
  InitialAssessmentAttachmentCategory,
  InitialAssessmentRiskLevel,
  InitialAssessmentRiskStatus,
} from '@prisma/client';
import {
  IA_TRANSFER_SUPPORT_FIELD_KEY,
  IA_USES_HOIST_FIELD_KEY,
  movingHandlingNeedsTransferSupport,
  movingHandlingUsesHoist,
} from './initial-assessment-moving-handling.util';
import {
  decryptSecureText,
  encryptSecureText,
  IA_DOOR_CODE_FIELD_KEY,
  isSecureQuestionMetadata,
  maskSecureAnswer,
} from './initial-assessment-secure-field.util';
import {
  buildInitialAssessmentHtml,
  initialAssessmentHtmlFilename,
} from './initial-assessment-html.util';
import { embedOrganisationLogoForExport } from './initial-assessment-export-logo.util';
import {
  buildInitialAssessmentPdf,
  initialAssessmentPdfFilename,
} from './initial-assessment-pdf.util';
import { buildInitialAssessmentPdfData, type InitialAssessmentPdfData } from './initial-assessment-pdf-data.util';
import { loadOperationalTimeZone } from '../visit-tasks/visit-task-window.util';
import { buildSignOffSnapshot } from './initial-assessment-sign-off.util';
import { enrichWaterlowMetadata } from './initial-assessment-waterlow.util';
import {
  cleanConditionText,
  normalizeConditionProposals,
  planConditionPromotion,
} from './initial-assessment-condition-proposals.util';
import {
  categoryFromConsentAnswer,
  LEGAL_AUTHORITY_CATEGORY_LABEL,
} from '../service-user-documents/legal-authority-coverage.util';
import { promoteIaAssessmentsOnSubmit } from '../service-user-assessments/ia-assessment-promotion.util';
import { decideKeySafeProposal } from './initial-assessment-key-safe.util';
import { encryptKeySafeCode, revealKeySafeCode } from '../service-user-addresses/key-safe.util';
import { buildLoneWorkerSystemFacts } from './initial-assessment-lone-worker-facts.util';
import { EnquiryStageService } from '../crm/enquiry-stage.service';
import { openEnquiryWhere, personEnquiryOrder } from '../crm/person-enquiry.util';

const submissionUserSelect = {
  id: true,
  email: true,
  firstName: true,
  lastName: true,
} as const;

/** Care plan work prepared (outside the transaction) for an accept. `draft` is null when an instance exists. */
type AcceptedCarePlanPrep = { carePathwayFormId: string; draft: AcceptedRecommendationDraft | null };

/** The care plan an accepted recommendation was linked to. */
type AcceptedCarePlanLink = {
  instanceId: string;
  carePathwayFormId: string;
  status: ServiceUserCarePlanInstanceStatus;
  hasDraft: boolean;
  action: 'created' | 'linked';
  prefilled?: boolean;
  prefillSkippedReason?: string;
};

type LinkedCarePlanSummary = {
  instanceId: string;
  carePathwayFormId: string;
  status: ServiceUserCarePlanInstanceStatus;
  hasDraft: boolean;
};

const submissionInclude = {
  template: { select: { id: true, name: true, version: true } },
  submittedBy: { select: submissionUserSelect },
  reviewedBy: { select: submissionUserSelect },
  createdBy: { select: submissionUserSelect },
  updatedBy: { select: submissionUserSelect },
} satisfies Prisma.InitialAssessmentSubmissionInclude;

const EDITABLE_STATUSES: PrismaStatus[] = [PrismaStatus.DRAFT, PrismaStatus.IN_PROGRESS];

/** What happened to the visit-plan draft that approving an IA for care start tries to create. */
export type VisitPlanDraftOutcome =
  | { status: 'created' | 'exists' }
  /** RP-14: noted on the admission's onboarding care package instead of a second draft. */
  | { status: 'merged'; message: string }
  | { status: 'skipped'; message: string };

@Injectable()
export class InitialAssessmentsService {
  private readonly logger = new Logger(InitialAssessmentsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditLogsService,
    private readonly notifications: InitialAssessmentNotificationHook,
    private readonly carePlanRules: InitialAssessmentCarePlanRulesService,
    private readonly visitPlans: ServiceUserVisitPlansService,
    private readonly carePlanCompose: CarePlanComposeService,
    private readonly orgScope: OrgScopeService,
    @Optional() private readonly carePlanReassessment?: CarePlanReassessmentService,
  ) {
    this.enquiryStages = new EnquiryStageService(audit);
  }

  /** RP-05: the enquiry stage writer, for the "assessment done" milestone. */
  private readonly enquiryStages: EnquiryStageService;

  /**
   * Branch scope (RP-38), checked again here behind the route's RecordScopeGuard: a branch-limited
   * actor may only work with assessments of service users in their branches (404 otherwise).
   */
  private async assertActorInScope(actor: RequestUser, serviceUserId: string) {
    await this.orgScope.assertServiceUserInScope(this.orgScope.fromRequestUser(actor), serviceUserId);
  }

  private async ensureServiceUser(serviceUserId: string) {
    const su = await this.prisma.serviceUser.findFirst({
      where: { id: serviceUserId, deletedAt: null },
    });
    if (!su) throw new NotFoundException('Service user not found');
    return su;
  }

  private async resolveTemplate(templateId?: string) {
    if (templateId) {
      const t = await this.prisma.initialAssessmentTemplate.findFirst({
        where: { id: templateId, isActive: true, deletedAt: null },
      });
      if (!t) throw new NotFoundException('Initial assessment template not found');
      return t;
    }
    const t = await this.prisma.initialAssessmentTemplate.findFirst({
      where: { isDefault: true, isActive: true, deletedAt: null },
    });
    if (!t) throw new NotFoundException('Default initial assessment template not found');
    return t;
  }

  private async getSubmissionOrThrow(serviceUserId: string, submissionId: string) {
    const row = await this.prisma.initialAssessmentSubmission.findFirst({
      where: { id: submissionId, serviceUserId, deletedAt: null },
      include: submissionInclude,
    });
    if (!row) throw new NotFoundException('Initial assessment submission not found');
    return row;
  }

  async assertSubmissionExists(actor: RequestUser, serviceUserId: string, submissionId: string) {
    await this.assertActorInScope(actor, serviceUserId);
    const row = await this.prisma.initialAssessmentSubmission.findFirst({
      where: { id: submissionId, serviceUserId, deletedAt: null },
      select: { id: true },
    });
    if (!row) throw new NotFoundException('Initial assessment submission not found');
  }

  private async logDataAccess(
    userId: string,
    params: {
      recordType: string;
      recordId: string;
      serviceUserId: string;
      submissionId?: string;
      templateId?: string;
      metadata?: Record<string, unknown>;
    },
    meta?: RequestAuditMeta,
  ) {
    await this.audit.logDataAccess({
      userId,
      module: AuditModule.SERVICE_USER,
      recordType: params.recordType,
      recordId: params.recordId,
      accessType: DataAccessType.VIEW,
      ipAddress: meta?.ipAddress,
      userAgent: meta?.userAgent,
      metadata: {
        serviceUserId: params.serviceUserId,
        submissionId: params.submissionId,
        templateId: params.templateId,
        ...params.metadata,
      },
    });
  }

  private mapSubmission(row: {
    id: string;
    serviceUserId: string;
    templateId: string;
    status: PrismaStatus;
    startedAt: Date | null;
    completedAt: Date | null;
    submittedAt: Date | null;
    reviewedAt: Date | null;
    reviewNotes: string | null;
    overallNotes: string | null;
    metadata?: Prisma.JsonValue;
    createdAt: Date;
    updatedAt: Date;
    template?: { id: string; name: string; version: number };
    submittedBy?: { id: string; email: string; firstName: string | null; lastName: string | null } | null;
    reviewedBy?: { id: string; email: string; firstName: string | null; lastName: string | null } | null;
    createdBy?: { id: string; email: string; firstName: string | null; lastName: string | null } | null;
    updatedBy?: { id: string; email: string; firstName: string | null; lastName: string | null } | null;
  }) {
    return {
      id: row.id,
      serviceUserId: row.serviceUserId,
      templateId: row.templateId,
      status: row.status,
      startedAt: row.startedAt?.toISOString() ?? null,
      completedAt: row.completedAt?.toISOString() ?? null,
      submittedAt: row.submittedAt?.toISOString() ?? null,
      reviewedAt: row.reviewedAt?.toISOString() ?? null,
      reviewNotes: row.reviewNotes,
      overallNotes: row.overallNotes,
      metadata:
        row.metadata && typeof row.metadata === 'object' && !Array.isArray(row.metadata)
          ? (row.metadata as Record<string, unknown>)
          : {},
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
      template: row.template,
      submittedBy: row.submittedBy,
      reviewedBy: row.reviewedBy,
      createdBy: row.createdBy,
      updatedBy: row.updatedBy,
    };
  }

  async createSubmission(
    actor: RequestUser,
    serviceUserId: string,
    dto: CreateInitialAssessmentSubmissionDto,
    meta?: RequestAuditMeta,
  ) {
    const userId = actor.id;
    await this.assertActorInScope(actor, serviceUserId);
    await this.ensureServiceUser(serviceUserId);
    const template = await this.resolveTemplate(dto.templateId);

    const activeDraft = await this.prisma.initialAssessmentSubmission.findFirst({
      where: {
        serviceUserId,
        templateId: template.id,
        deletedAt: null,
        status: { in: [PrismaStatus.DRAFT, PrismaStatus.IN_PROGRESS] },
      },
    });
    if (activeDraft) {
      throw new ConflictException(
        'An active draft or in-progress assessment already exists for this service user and template',
      );
    }

    return this.prisma.$transaction(async (tx) => {
      const created = await tx.initialAssessmentSubmission.create({
        data: {
          serviceUserId,
          templateId: template.id,
          status: PrismaStatus.DRAFT,
          startedAt: new Date(),
          overallNotes: dto.overallNotes?.trim() ?? null,
          createdById: userId,
        },
        include: submissionInclude,
      });
      await this.audit.logAudit({
        tx,
        userId,
        module: AuditModule.SERVICE_USER,
        action: AuditAction.INITIAL_ASSESSMENT_SUBMISSION_CREATED,
        recordType: 'InitialAssessmentSubmission',
        recordId: created.id,
        newValues: auditSnapshot(created),
        metadata: { serviceUserId, templateId: template.id, status: created.status },
        ipAddress: meta?.ipAddress,
        userAgent: meta?.userAgent,
      });
      return {
        message: 'Initial assessment submission created',
        data: this.mapSubmission(created),
      };
    });
  }

  async getSubmissions(
    actor: RequestUser,
    serviceUserId: string,
    query: InitialAssessmentQueryDto,
    meta?: RequestAuditMeta,
  ) {
    const userId = actor.id;
    await this.assertActorInScope(actor, serviceUserId);
    await this.ensureServiceUser(serviceUserId);
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;
    const skip = (page - 1) * limit;
    const where: Prisma.InitialAssessmentSubmissionWhereInput = {
      serviceUserId,
      deletedAt: null,
    };
    if (query.status) where.status = query.status as PrismaStatus;
    if (query.templateId) where.templateId = query.templateId;
    if (query.createdById) where.createdById = query.createdById;
    if (query.reviewedById) where.reviewedById = query.reviewedById;
    if (query.dateFrom || query.dateTo) {
      where.createdAt = {};
      if (query.dateFrom) where.createdAt.gte = new Date(query.dateFrom);
      if (query.dateTo) {
        const d = new Date(query.dateTo);
        d.setUTCHours(23, 59, 59, 999);
        where.createdAt.lte = d;
      }
    }
    const sortBy = query.sortBy ?? 'createdAt';
    const sortOrder = query.sortOrder ?? 'desc';
    const orderBy = { [sortBy]: sortOrder } as Prisma.InitialAssessmentSubmissionOrderByWithRelationInput;

    const [total, rows] = await this.prisma.$transaction([
      this.prisma.initialAssessmentSubmission.count({ where }),
      this.prisma.initialAssessmentSubmission.findMany({
        where,
        orderBy,
        skip,
        take: limit,
        include: submissionInclude,
      }),
    ]);

    await this.logDataAccess(
      userId,
      {
        recordType: 'InitialAssessmentSubmission',
        recordId: serviceUserId,
        serviceUserId,
        metadata: { list: true, count: total },
      },
      meta,
    );

    return {
      data: rows.map(r => this.mapSubmission(r)),
      meta: buildPaginationMeta({ page, limit, total }),
    };
  }

  async getLatestSubmission(actor: RequestUser, serviceUserId: string, meta?: RequestAuditMeta) {
    const userId = actor.id;
    await this.assertActorInScope(actor, serviceUserId);
    await this.ensureServiceUser(serviceUserId);
    const row = await this.prisma.initialAssessmentSubmission.findFirst({
      where: { serviceUserId, deletedAt: null },
      orderBy: { createdAt: 'desc' },
      include: submissionInclude,
    });
    if (!row) throw new NotFoundException('No initial assessment submission found');
    await this.logDataAccess(
      userId,
      {
        recordType: 'InitialAssessmentSubmission',
        recordId: row.id,
        serviceUserId,
        submissionId: row.id,
        templateId: row.templateId,
      },
      meta,
    );
    return { data: this.mapSubmission(row) };
  }

  async getSubmissionById(
    actor: RequestUser,
    serviceUserId: string,
    submissionId: string,
    meta?: RequestAuditMeta,
  ) {
    const userId = actor.id;
    await this.assertActorInScope(actor, serviceUserId);
    const row = await this.getSubmissionOrThrow(serviceUserId, submissionId);
    await this.logDataAccess(
      userId,
      {
        recordType: 'InitialAssessmentSubmission',
        recordId: row.id,
        serviceUserId,
        submissionId: row.id,
        templateId: row.templateId,
      },
      meta,
    );
    return { data: this.mapSubmission(row) };
  }

  async updateSubmission(
    actor: RequestUser,
    serviceUserId: string,
    submissionId: string,
    dto: UpdateInitialAssessmentSubmissionDto,
    meta?: RequestAuditMeta,
  ) {
    const userId = actor.id;
    await this.assertActorInScope(actor, serviceUserId);
    const existing = await this.getSubmissionOrThrow(serviceUserId, submissionId);
    if (!EDITABLE_STATUSES.includes(existing.status)) {
      throw new ForbiddenException('Cannot update a submitted or reviewed assessment');
    }
    const existingMeta =
      existing.metadata && typeof existing.metadata === 'object' && !Array.isArray(existing.metadata)
        ? (existing.metadata as Record<string, unknown>)
        : {};
    const result = await this.prisma.$transaction(async (tx) => {
      let mergedMeta: Record<string, unknown> | undefined;
      if (dto.metadata !== undefined) {
        mergedMeta = { ...existingMeta, ...dto.metadata };
        const prevComments =
          existingMeta.sectionComments &&
          typeof existingMeta.sectionComments === 'object' &&
          !Array.isArray(existingMeta.sectionComments)
            ? (existingMeta.sectionComments as Record<string, string>)
            : {};
        const nextComments =
          dto.metadata.sectionComments &&
          typeof dto.metadata.sectionComments === 'object' &&
          !Array.isArray(dto.metadata.sectionComments)
            ? (dto.metadata.sectionComments as Record<string, unknown>)
            : null;
        if (nextComments) {
          const mergedComments = { ...prevComments };
          for (const [k, v] of Object.entries(nextComments)) {
            if (v === '' || v === null) delete mergedComments[k];
            else mergedComments[k] = v as string;
          }
          mergedMeta.sectionComments = mergedComments;
        }
      }

      if (dto.metadata && 'movingHandlingOperations' in dto.metadata) {
        await this.syncHoistAnswerFromMovingHandling(tx, submissionId, existing.templateId, dto.metadata);
      }

      const updated = await tx.initialAssessmentSubmission.update({
        where: { id: submissionId },
        data: {
          overallNotes: dto.overallNotes !== undefined ? dto.overallNotes?.trim() ?? null : undefined,
          metadata: mergedMeta as Prisma.InputJsonValue,
          status:
            existing.status === PrismaStatus.DRAFT ? PrismaStatus.IN_PROGRESS : existing.status,
          updatedById: userId,
        },
        include: submissionInclude,
      });
      await this.audit.logAudit({
        tx,
        userId,
        module: AuditModule.SERVICE_USER,
        action: AuditAction.INITIAL_ASSESSMENT_SUBMISSION_UPDATED,
        recordType: 'InitialAssessmentSubmission',
        recordId: updated.id,
        oldValues: auditSnapshot(existing),
        newValues: auditSnapshot(updated),
        metadata: { serviceUserId, templateId: existing.templateId, status: updated.status },
        ipAddress: meta?.ipAddress,
        userAgent: meta?.userAgent,
      });
      return { message: 'Submission updated', data: this.mapSubmission(updated) };
    });

    // §12 Practical tasks (shopping, laundry, cleaning) are the About Me shopping / domestic support fields.
    if (dto.metadata && 'practicalCare' in dto.metadata) {
      await this.writeAboutMeProfile(
        userId,
        serviceUserId,
        submissionId,
        practicalCareAboutMeChanges(existingMeta.practicalCare, dto.metadata.practicalCare),
        meta,
      );
    }
    return result;
  }

  /**
   * Keeps the hidden §12.5a hoist and §12.5c transfer-support answers (risk + care-plan triggers)
   * in step with the M&H worksheet. Nothing is written until the worksheet records the task.
   */
  private async syncHoistAnswerFromMovingHandling(
    tx: Prisma.TransactionClient,
    submissionId: string,
    templateId: string,
    metadata: Prisma.JsonValue | Record<string, unknown> | null | undefined,
  ): Promise<void> {
    const derived: Array<[string, boolean | undefined]> = [
      [IA_USES_HOIST_FIELD_KEY, movingHandlingUsesHoist(metadata)],
      [IA_TRANSFER_SUPPORT_FIELD_KEY, movingHandlingNeedsTransferSupport(metadata)],
    ];
    for (const [fieldKey, value] of derived) {
      if (value === undefined) continue;
      const question = await tx.initialAssessmentQuestion.findFirst({
        where: {
          metadata: { path: ['fieldKey'], equals: fieldKey },
          isActive: true,
          deletedAt: null,
          section: { templateId, deletedAt: null },
        },
        select: { id: true, riskFlag: true, carePlanTrigger: true },
      });
      if (!question) continue;
      const row = {
        checked: value,
        booleanValue: value,
        riskFlag: question.riskFlag && value,
        carePlanTrigger: question.carePlanTrigger && value,
      };
      await tx.initialAssessmentAnswer.upsert({
        where: { submissionId_questionId: { submissionId, questionId: question.id } },
        create: { submissionId, questionId: question.id, ...row },
        update: row,
      });
    }
  }

  async softDeleteSubmission(
    actor: RequestUser,
    serviceUserId: string,
    submissionId: string,
    meta?: RequestAuditMeta,
  ) {
    const userId = actor.id;
    await this.assertActorInScope(actor, serviceUserId);
    const existing = await this.getSubmissionOrThrow(serviceUserId, submissionId);
    return this.prisma.$transaction(async (tx) => {
      const deleted = await tx.initialAssessmentSubmission.update({
        where: { id: submissionId },
        data: { deletedAt: new Date(), deletedById: userId, isActive: false },
        include: submissionInclude,
      });
      await this.audit.logAudit({
        tx,
        userId,
        module: AuditModule.SERVICE_USER,
        action: AuditAction.INITIAL_ASSESSMENT_SUBMISSION_DELETED,
        recordType: 'InitialAssessmentSubmission',
        recordId: deleted.id,
        oldValues: auditSnapshot(existing),
        metadata: { serviceUserId, templateId: existing.templateId },
        ipAddress: meta?.ipAddress,
        userAgent: meta?.userAgent,
      });
      return { message: 'Submission deleted', data: this.mapSubmission(deleted) };
    });
  }

  private async getTemplateQuestionIds(templateId: string): Promise<Set<string>> {
    const questions = await this.prisma.initialAssessmentQuestion.findMany({
      where: { section: { templateId, deletedAt: null }, deletedAt: null, isActive: true },
      select: { id: true, questionType: true, isRequired: true, riskFlag: true, carePlanTrigger: true },
    });
    return new Set(questions.map(q => q.id));
  }

  private isAnswered(
    q: { questionType: string; isRequired: boolean },
    answer?: {
      checked: boolean | null;
      booleanValue: boolean | null;
      textValue: string | null;
      numberValue: Prisma.Decimal | null;
      dateValue: Date | null;
      timeValue: string | null;
      selectedOptions: Prisma.JsonValue;
    },
  ): boolean {
    if (!answer) return false;
    if (q.questionType === 'CHECKBOX' || q.questionType === 'YES_NO') {
      return answer.checked === true || answer.booleanValue === true;
    }
    if (answer.textValue?.trim()) return true;
    if (answer.numberValue != null) return true;
    if (answer.dateValue) return true;
    if (answer.timeValue?.trim()) return true;
    if (answer.selectedOptions != null) {
      if (Array.isArray(answer.selectedOptions) && answer.selectedOptions.length > 0) return true;
      if (typeof answer.selectedOptions === 'object' && Object.keys(answer.selectedOptions as object).length > 0) {
        return true;
      }
    }
    return false;
  }

  async saveAnswers(
    actor: RequestUser,
    serviceUserId: string,
    submissionId: string,
    dto: SaveInitialAssessmentAnswersDto,
    meta?: RequestAuditMeta,
  ) {
    const userId = actor.id;
    await this.assertActorInScope(actor, serviceUserId);
    const submission = await this.getSubmissionOrThrow(serviceUserId, submissionId);
    if (!EDITABLE_STATUSES.includes(submission.status)) {
      throw new ForbiddenException('Cannot save answers on a submitted or reviewed assessment');
    }

    const submissionMeta =
      typeof submission.metadata === 'object' && submission.metadata && !Array.isArray(submission.metadata)
        ? (submission.metadata as Record<string, unknown>)
        : {};
    const correctionRequired = submissionMeta.correctionRequired === true;
    const correctionReason = dto.correctionReason?.trim() ?? '';

    const validIds = await this.getTemplateQuestionIds(submission.templateId);
    const allTemplateQuestions = await this.prisma.initialAssessmentQuestion.findMany({
      where: {
        isActive: true,
        deletedAt: null,
        section: { templateId: submission.templateId, deletedAt: null },
      },
      select: { id: true, questionText: true, questionType: true, metadata: true },
    });

    const expandedAnswers = expandAnswersWithCrossFieldSync(allTemplateQuestions, dto.answers);

    for (const a of expandedAnswers) {
      if (!validIds.has(a.questionId)) {
        throw new BadRequestException(`Question ${a.questionId} does not belong to this assessment template`);
      }
    }

    const questions = await this.prisma.initialAssessmentQuestion.findMany({
      where: { id: { in: expandedAnswers.map(a => a.questionId) } },
    });
    const questionMap = new Map(questions.map(q => [q.id, q]));

    const existingAnswers = await this.prisma.initialAssessmentAnswer.findMany({
      where: {
        submissionId,
        questionId: { in: expandedAnswers.map(a => a.questionId) },
      },
    });
    const existingAnswerMap = new Map(existingAnswers.map(a => [a.questionId, a]));

    const answerCorrections: Array<{
      questionId: string;
      questionText: string;
      oldValue: string | null;
      newValue: string | null;
    }> = [];

    await this.prisma.$transaction(async (tx) => {
      for (const item of expandedAnswers) {
        const q = questionMap.get(item.questionId)!;
        const isSecure = isSecureQuestionMetadata(q.metadata);
        const textValue = isSecure
          ? item.textValue === undefined
            ? (existingAnswerMap.get(item.questionId)?.textValue ?? null)
            : encryptSecureText(item.textValue)
          : (item.textValue?.trim() ?? null);
        const isPositive =
          item.checked === true ||
          item.booleanValue === true ||
          Boolean(textValue?.trim());
        const riskFlag = q.riskFlag && isPositive;
        const carePlanTrigger = q.carePlanTrigger && isPositive;

        const existing = existingAnswerMap.get(item.questionId);
        const nextRow = {
          checked: item.checked ?? null,
          booleanValue: item.booleanValue ?? null,
          textValue,
          numberValue: item.numberValue != null ? item.numberValue : null,
          dateValue: item.dateValue ? new Date(item.dateValue) : null,
          timeValue: item.timeValue ?? null,
          selectedOptions:
            item.selectedOptions === undefined
              ? undefined
              : (item.selectedOptions as Prisma.InputJsonValue),
          notes: item.notes?.trim() ?? null,
          riskFlag,
          carePlanTrigger,
        };

        if (correctionRequired && existing) {
          const oldValue = comparableAnswerValue(q, existing);
          const newValue = comparableAnswerValue(q, {
            checked: nextRow.checked,
            booleanValue: nextRow.booleanValue,
            textValue: nextRow.textValue,
            numberValue:
              nextRow.numberValue != null
                ? (nextRow.numberValue as unknown as Prisma.Decimal)
                : null,
            dateValue: nextRow.dateValue,
            timeValue: nextRow.timeValue,
            selectedOptions: (nextRow.selectedOptions ?? null) as Prisma.JsonValue,
            notes: nextRow.notes,
          });
          if (oldValue !== newValue) {
            answerCorrections.push({
              questionId: q.id,
              questionText: q.questionText,
              oldValue,
              newValue,
            });
          }
        }

        await tx.initialAssessmentAnswer.upsert({
          where: {
            submissionId_questionId: { submissionId, questionId: item.questionId },
          },
          create: {
            submissionId,
            questionId: item.questionId,
            ...nextRow,
          },
          update: nextRow,
        });
      }

      await tx.initialAssessmentSubmission.update({
        where: { id: submissionId },
        data: {
          status: PrismaStatus.IN_PROGRESS,
          updatedById: userId,
        },
      });

      await this.audit.logAudit({
        tx,
        userId,
        module: AuditModule.SERVICE_USER,
        action: AuditAction.INITIAL_ASSESSMENT_ANSWERS_SAVED,
        recordType: 'InitialAssessmentAnswer',
        recordId: submissionId,
        metadata: {
          serviceUserId,
          templateId: submission.templateId,
          submissionId,
          answerCount: dto.answers.length,
          correctionRequired,
          ...(correctionReason ? { correctionReason } : {}),
        },
        ipAddress: meta?.ipAddress,
        userAgent: meta?.userAgent,
      });

      for (const correction of answerCorrections) {
        await this.audit.logAudit({
          tx,
          userId,
          module: AuditModule.SERVICE_USER,
          action: AuditAction.INITIAL_ASSESSMENT_ANSWER_CORRECTED,
          recordType: 'InitialAssessmentAnswer',
          recordId: submissionId,
          oldValues: { value: correction.oldValue },
          newValues: { value: correction.newValue },
          metadata: {
            serviceUserId,
            submissionId,
            questionId: correction.questionId,
            questionText: correction.questionText,
            correctionReason,
          },
          ipAddress: meta?.ipAddress,
          userAgent: meta?.userAgent,
        });
      }
    });

    // DOM Care / Home & access fields linked to IA questions (changed answers only). The key-safe code is
    // not copied here: the IA answer is a proposal applied to Home & access when the manager reviews it.
    await this.syncDomCareFromAnswers(
      userId,
      serviceUserId,
      submissionId,
      questionMap,
      expandedAnswers,
      existingAnswerMap,
      meta,
    );

    await this.syncAboutMeProfileFromAnswers(
      userId,
      serviceUserId,
      submissionId,
      questionMap,
      expandedAnswers,
      existingAnswerMap,
      meta,
    );

    await this.syncLpaContactFromAnswers(
      userId,
      serviceUserId,
      submissionId,
      questionMap,
      expandedAnswers,
      existingAnswerMap,
      meta,
    );

    await this.syncMedicationSupportFromAnswers(
      userId,
      serviceUserId,
      submissionId,
      questionMap,
      expandedAnswers,
      existingAnswerMap,
      meta,
    );

    return { message: 'Answers saved', data: { submissionId, savedCount: dto.answers.length } };
  }

  /**
   * Changed answers linked to the DOM Care tab (care instructions, planned carers, gender preference,
   * accommodation, access instructions) are copied there, so the two stay the same (DOM Care already
   * prefills the assessment). A failure is logged and does not fail the save.
   */
  private async syncDomCareFromAnswers(
    userId: string,
    serviceUserId: string,
    submissionId: string,
    questionMap: Map<string, { metadata: Prisma.JsonValue; questionText?: string | null }>,
    answers: Array<{ questionId: string; textValue?: string | null; numberValue?: number | null; selectedOptions?: unknown }>,
    existingAnswerMap: Map<
      string,
      { textValue: string | null; numberValue: Prisma.Decimal | null; selectedOptions: Prisma.JsonValue }
    >,
    meta?: RequestAuditMeta,
  ) {
    const changes = domCareChangesFromAnswers(questionMap, answers, existingAnswerMap);
    const dom = changes.domCare;
    try {
      if (Object.keys(dom).length) {
        const data = {
          ...(dom.careInstructions !== undefined ? { careInstructions: dom.careInstructions } : {}),
          ...(dom.numberOfCarers !== undefined ? { numberOfCarers: dom.numberOfCarers } : {}),
          ...(dom.staffGenderPreference !== undefined ? { staffGenderPreference: dom.staffGenderPreference } : {}),
          ...(dom.accommodationType !== undefined
            ? { accommodationType: dom.accommodationType ?? Prisma.JsonNull }
            : {}),
        };
        const existingDom = await this.prisma.serviceUserDomCare.findUnique({ where: { serviceUserId } });
        const saved = existingDom
          ? await this.prisma.serviceUserDomCare.update({
              where: { id: existingDom.id },
              data: { ...data, updatedById: userId },
            })
          : await this.prisma.serviceUserDomCare.create({
              data: { serviceUserId, numberOfCarers: 1, createdById: userId, ...data },
            });
        await this.audit.logAudit({
          userId,
          module: AuditModule.SERVICE_USER,
          action: AuditAction.SERVICE_USER_UPDATED,
          recordType: 'ServiceUserDomCare',
          recordId: saved.id,
          description: 'DOM Care updated from the initial assessment',
          metadata: { serviceUserId, submissionId, source: 'INITIAL_ASSESSMENT', fields: Object.keys(dom) },
          ipAddress: meta?.ipAddress,
          userAgent: meta?.userAgent,
        });
      }
      if (changes.accessInstructions !== undefined) {
        const accessInstructions = changes.accessInstructions || null;
        const saved = await this.prisma.serviceUserAddress.upsert({
          where: { serviceUserId },
          create: { serviceUserId, accessInstructions, createdById: userId, updatedById: userId },
          update: { accessInstructions, updatedById: userId },
          select: { id: true },
        });
        await this.audit.logAudit({
          userId,
          module: AuditModule.SERVICE_USER,
          action: AuditAction.SERVICE_USER_ADDRESS_UPDATED,
          recordType: 'ServiceUserAddress',
          recordId: saved.id,
          metadata: { serviceUserId, submissionId, field: 'accessInstructions', source: 'INITIAL_ASSESSMENT' },
          ipAddress: meta?.ipAddress,
          userAgent: meta?.userAgent,
        });
      }
    } catch (err) {
      this.logger.warn(
        `DOM Care sync failed for service user ${serviceUserId}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  /**
   * IA "LPA name" / "LPA contact details" → the profile's Power of Attorney contact, when either answer
   * changed. Like the GP contact, the profile is never overwritten: empty details are filled, or the
   * contact is created. A failure is logged and does not fail the save.
   */
  private async syncLpaContactFromAnswers(
    userId: string,
    serviceUserId: string,
    submissionId: string,
    questionMap: Map<string, { metadata: Prisma.JsonValue }>,
    answers: Array<{ questionId: string; textValue?: string | null }>,
    existingAnswerMap: Map<string, { textValue: string | null }>,
    meta?: RequestAuditMeta,
  ) {
    const lpaKeys = new Set([LPA_NAME_FIELD_KEY, LPA_CONTACT_FIELD_KEY]);
    const changed = answers.some(a => {
      const q = questionMap.get(a.questionId);
      if (!q || a.textValue === undefined || !lpaKeys.has(fieldKeyOf(q.metadata) ?? '')) return false;
      return aboutMeAnswerText(a.textValue) !== aboutMeAnswerText(existingAnswerMap.get(a.questionId)?.textValue);
    });
    if (!changed) return;

    try {
      // Both answers as saved now (either may live on more than one template question).
      const stored = await this.prisma.initialAssessmentAnswer.findMany({
        where: {
          submissionId,
          OR: [...lpaKeys].map(k => ({ question: { metadata: { path: ['fieldKey'], equals: k } } })),
        },
        select: { textValue: true, question: { select: { metadata: true } } },
      });
      const firstText = (key: string) =>
        stored.map(r => (fieldKeyOf(r.question.metadata) === key ? r.textValue : null)).find(v => v?.trim()) ?? '';
      const { contact, address } = parseLpaContactText(firstText(LPA_CONTACT_FIELD_KEY));
      const lpa = { name: aboutMeAnswerText(firstText(LPA_NAME_FIELD_KEY)), contact, address };

      const relationship = await this.prisma.relationshipType.findFirst({
        where: { code: LPA_RELATIONSHIP_CODE, isActive: true },
        select: { id: true },
      });
      if (!relationship) return;
      const existing = await this.prisma.serviceUserContact.findFirst({
        where: { serviceUserId, relationshipTypeId: relationship.id, deletedAt: null },
        orderBy: { createdAt: 'asc' },
      });
      const write = lpaContactWrite(lpa, existing);
      if (!write) return;
      if ('create' in write) {
        const created = await this.prisma.serviceUserContact.create({
          data: {
            serviceUserId,
            relationshipTypeId: relationship.id,
            ...write.create,
            createdById: userId,
            updatedById: userId,
          },
          select: { id: true },
        });
        await this.audit.logAudit({
          userId,
          module: AuditModule.SERVICE_USER,
          action: AuditAction.SERVICE_USER_CONTACT_ADDED,
          recordType: 'ServiceUserContact',
          recordId: created.id,
          description: 'Power of Attorney contact added from the initial assessment',
          metadata: { serviceUserId, submissionId, source: 'INITIAL_ASSESSMENT' },
          ipAddress: meta?.ipAddress,
          userAgent: meta?.userAgent,
        });
      } else if (existing) {
        await this.prisma.serviceUserContact.update({
          where: { id: existing.id },
          data: { ...write.update, updatedById: userId },
        });
        await this.audit.logAudit({
          userId,
          module: AuditModule.SERVICE_USER,
          action: AuditAction.SERVICE_USER_CONTACT_UPDATED,
          recordType: 'ServiceUserContact',
          recordId: existing.id,
          description: 'Power of Attorney contact details filled from the initial assessment',
          metadata: { serviceUserId, submissionId, source: 'INITIAL_ASSESSMENT', fields: Object.keys(write.update) },
          ipAddress: meta?.ipAddress,
          userAgent: meta?.userAgent,
        });
      }
    } catch (err) {
      this.logger.warn(
        `LPA contact sync failed for service user ${serviceUserId}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  /**
   * IA §9 → the Meds tab medication support profile: support level / "administered by" set its support
   * ticks, and storage details / medication safety notes its storage location and notes. Changed answers
   * only. A failure is logged and does not fail the save.
   */
  private async syncMedicationSupportFromAnswers(
    userId: string,
    serviceUserId: string,
    submissionId: string,
    questionMap: Map<string, { metadata: Prisma.JsonValue }>,
    answers: Array<{ questionId: string; textValue?: string | null; selectedOptions?: unknown }>,
    existingAnswerMap: Map<string, { textValue: string | null; selectedOptions: Prisma.JsonValue }>,
    meta?: RequestAuditMeta,
  ) {
    const linked = new Set([
      MED_LEVEL_FIELD_KEY,
      MED_ADMINISTERED_BY_FIELD_KEY,
      'medicationStorageDetails',
      'medicationSafetyNotes',
    ]);
    if (!answers.some(a => linked.has(fieldKeyOf(questionMap.get(a.questionId)?.metadata) ?? ''))) return;
    try {
      // Saved level / "administered by" (the ticks need both even when only one is in this save).
      const selects = await this.prisma.initialAssessmentAnswer.findMany({
        where: {
          submissionId,
          OR: [MED_LEVEL_FIELD_KEY, MED_ADMINISTERED_BY_FIELD_KEY].map(k => ({
            question: { metadata: { path: ['fieldKey'], equals: k } },
          })),
        },
        select: { selectedOptions: true, question: { select: { metadata: true } } },
      });
      const currentOption = (key: string) =>
        selects.map(r => (fieldKeyOf(r.question.metadata) === key ? firstOption(r.selectedOptions) : null)).find(Boolean) ??
        null;
      const changes = medicationSupportChangesFromAnswers(questionMap, answers, existingAnswerMap, currentOption);
      if (changes.storageLocation === undefined && changes.notes === undefined && !changes.flags) return;

      let row = await this.prisma.medicationSupportProfile.findFirst({ where: { serviceUserId, deletedAt: null } });
      const data = {
        ...(changes.flags ?? {}),
        ...(changes.storageLocation !== undefined ? { storageLocation: changes.storageLocation } : {}),
        ...(changes.notes !== undefined ? { notes: changes.notes } : {}),
        updatedById: userId,
      };
      const before = row;
      row = row
        ? await this.prisma.medicationSupportProfile.update({ where: { id: row.id }, data })
        : await this.prisma.medicationSupportProfile.create({ data: { serviceUserId, createdById: userId, ...data } });
      await this.audit.logAudit({
        userId,
        module: AuditModule.MEDICATION,
        action: AuditAction.MEDICATION_SUPPORT_PROFILE_UPDATED,
        recordType: 'MedicationSupportProfile',
        recordId: row.id,
        description: 'Medication support updated from the initial assessment',
        oldValues: before ? auditSnapshot(before) : undefined,
        newValues: auditSnapshot(row),
        metadata: { serviceUserId, submissionId, source: 'INITIAL_ASSESSMENT' },
        ipAddress: meta?.ipAddress,
        userAgent: meta?.userAgent,
      });
    } catch (err) {
      this.logger.warn(
        `Medication support sync failed for service user ${serviceUserId}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  /**
   * About Me answers changed in this save are copied to the service user's About Me profile, so the
   * two stay the same (the profile already prefills the assessment). Answers re-sent unchanged with the
   * rest of the tab are left alone, so a later edit on the profile is not undone. A failure is logged
   * and does not fail the save: the answers are already stored.
   */
  private async syncAboutMeProfileFromAnswers(
    userId: string,
    serviceUserId: string,
    submissionId: string,
    questionMap: Map<string, { metadata: Prisma.JsonValue; questionText?: string | null }>,
    answers: Array<{ questionId: string; textValue?: string | null }>,
    existingAnswerMap: Map<string, { textValue: string | null }>,
    meta?: RequestAuditMeta,
  ) {
    const changes: Array<{ prefillKey: string; text: string }> = [];
    for (const item of answers) {
      const q = questionMap.get(item.questionId);
      if (!q || item.textValue === undefined || isSecureQuestionMetadata(q.metadata)) continue;
      const prefillKey = aboutMeKeyForQuestion(q);
      if (!prefillKey) continue;
      const text = aboutMeAnswerText(item.textValue);
      if (text === aboutMeAnswerText(existingAnswerMap.get(item.questionId)?.textValue)) continue;
      changes.push({ prefillKey, text });
    }
    await this.writeAboutMeProfile(userId, serviceUserId, submissionId, changes, meta);
  }

  /** Writes About Me field changes to the service user's About Me profile (see syncAboutMeProfileFromAnswers). */
  private async writeAboutMeProfile(
    userId: string,
    serviceUserId: string,
    submissionId: string,
    changes: Array<{ prefillKey: string; text: string }>,
    meta?: RequestAuditMeta,
  ) {
    if (!changes.length) return;

    try {
      const row = await this.prisma.serviceUserReference.findFirst({
        where: { serviceUserId, referenceType: ABOUT_ME_REF_TYPE, deletedAt: null },
        orderBy: { updatedAt: 'desc' },
      });
      const about = parseAboutMeJson(row?.referenceValue);
      if (!applyAboutMeAnswers(about, changes)) return;
      if (!row && isAboutMeJsonEmpty(about)) return;
      const referenceValue = JSON.stringify(about);
      const saved = row
        ? await this.prisma.serviceUserReference.update({ where: { id: row.id }, data: { referenceValue } })
        : await this.prisma.serviceUserReference.create({
            data: { serviceUserId, referenceType: ABOUT_ME_REF_TYPE, referenceValue },
          });
      await this.audit.logAudit({
        userId,
        module: AuditModule.SERVICE_USER,
        action: AuditAction.SERVICE_USER_UPDATED,
        recordType: 'ServiceUserReference',
        recordId: saved.id,
        description: 'About Me profile updated from the initial assessment',
        metadata: {
          serviceUserId,
          submissionId,
          source: 'INITIAL_ASSESSMENT',
          fields: changes.map(c => c.prefillKey),
        },
        ipAddress: meta?.ipAddress,
        userAgent: meta?.userAgent,
      });
    } catch (err) {
      this.logger.warn(
        `About Me profile sync failed for service user ${serviceUserId}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  async getAnswers(actor: RequestUser, serviceUserId: string, submissionId: string, meta?: RequestAuditMeta) {
    const userId = actor.id;
    await this.assertActorInScope(actor, serviceUserId);
    const submission = await this.getSubmissionOrThrow(serviceUserId, submissionId);
    const answers = await this.prisma.initialAssessmentAnswer.findMany({
      where: { submissionId },
      include: {
        question: {
          select: {
            id: true,
            questionText: true,
            questionType: true,
            sectionId: true,
            riskFlag: true,
            carePlanTrigger: true,
            metadata: true,
          },
        },
      },
    });
    await this.logDataAccess(
      userId,
      {
        recordType: 'InitialAssessmentAnswer',
        recordId: submissionId,
        serviceUserId,
        submissionId,
        templateId: submission.templateId,
      },
      meta,
    );
    return {
      data: answers.map(a => {
        const base = {
          id: a.id,
          questionId: a.questionId,
          checked: a.checked,
          booleanValue: a.booleanValue,
          numberValue: a.numberValue != null ? Number(a.numberValue) : null,
          dateValue: a.dateValue?.toISOString() ?? null,
          timeValue: a.timeValue,
          selectedOptions: a.selectedOptions,
          notes: a.notes,
          riskFlag: a.riskFlag,
          carePlanTrigger: a.carePlanTrigger,
          question: a.question,
        };
        if (isSecureQuestionMetadata(a.question.metadata)) {
          return { ...base, ...maskSecureAnswer(a.textValue) };
        }
        return { ...base, textValue: a.textValue };
      }),
    };
  }

  async revealSecureFieldAnswer(
    actor: RequestUser,
    serviceUserId: string,
    submissionId: string,
    questionId: string,
    meta?: RequestAuditMeta,
  ) {
    const userId = actor.id;
    await this.assertActorInScope(actor, serviceUserId);
    const submission = await this.getSubmissionOrThrow(serviceUserId, submissionId);
    const question = await this.prisma.initialAssessmentQuestion.findFirst({
      where: {
        id: questionId,
        section: { templateId: submission.templateId, deletedAt: null },
        deletedAt: null,
      },
    });
    if (!question) throw new NotFoundException('Question not found');
    if (!isSecureQuestionMetadata(question.metadata)) {
      throw new BadRequestException('Question is not a secure field');
    }

    const answer = await this.prisma.initialAssessmentAnswer.findUnique({
      where: { submissionId_questionId: { submissionId, questionId } },
    });
    if (!answer?.textValue?.trim()) {
      return { data: { questionId, textValue: null } };
    }

    const textValue = decryptSecureText(answer.textValue);
    await this.audit.logAudit({
      userId,
      module: AuditModule.SERVICE_USER,
      action: AuditAction.INITIAL_ASSESSMENT_SECURE_FIELD_REVEALED,
      recordType: 'InitialAssessmentAnswer',
      recordId: answer.id,
      metadata: {
        serviceUserId,
        submissionId,
        templateId: submission.templateId,
        questionId,
        questionText: question.questionText,
      },
      ipAddress: meta?.ipAddress,
      userAgent: meta?.userAgent,
    });
    return { data: { questionId, textValue } };
  }

  async submitAssessment(
    actor: RequestUser,
    serviceUserId: string,
    submissionId: string,
    dto: SubmitInitialAssessmentDto,
    meta?: RequestAuditMeta,
  ) {
    const userId = actor.id;
    await this.assertActorInScope(actor, serviceUserId);
    const submission = await this.getSubmissionOrThrow(serviceUserId, submissionId);
    if (!EDITABLE_STATUSES.includes(submission.status)) {
      throw new BadRequestException('Assessment is not in a submittable state');
    }

    const questions = await this.prisma.initialAssessmentQuestion.findMany({
      where: {
        isActive: true,
        deletedAt: null,
        section: { templateId: submission.templateId, deletedAt: null },
      },
      select: {
        id: true,
        questionText: true,
        questionType: true,
        isRequired: true,
        metadata: true,
        section: { select: { sectionNumber: true } },
      },
    });
    await syncEmergencyContactAnswerFromProfile(this.prisma, {
      serviceUserId,
      submissionId,
      questions,
    });
    await this.syncHoistAnswerFromMovingHandling(
      this.prisma,
      submissionId,
      submission.templateId,
      submission.metadata,
    );
    const answers = await this.prisma.initialAssessmentAnswer.findMany({ where: { submissionId } });
    const agencySettings = await loadInitialAssessmentAgencySettings(this.prisma);
    const validation = validateInitialAssessmentSubmission({
      status: submission.status,
      questions,
      answers,
      metadata: submission.metadata,
      agencySettings,
    });
    const skipIncomplete = dto.skipIncompleteValidation === true;
    const { hardBlocks, skippableBlocks } = partitionSubmitValidationBlocks(validation.blocks, {
      allowWithoutConsentAndSignOff: agencySettings.allowSubmitWithoutConsentAndSignOff,
    });
    const canSubmitIncomplete =
      validation.canSubmitIncomplete ??
      (hardBlocks.length === 0 && skippableBlocks.length > 0);
    if (!validation.canSubmit) {
      const allowIncomplete = skipIncomplete && canSubmitIncomplete;
      if (!allowIncomplete) {
        const previewSource =
          skipIncomplete && hardBlocks.length > 0 ? hardBlocks : validation.blocks;
        const preview = previewSource
          .slice(0, 5)
          .map((b) => b.message)
          .join('; ');
        const suffix =
          previewSource.length > 5
            ? '…'
            : skipIncomplete && hardBlocks.length > 0
              ? ' — fix these before submitting incomplete.'
              : '';
        throw new BadRequestException(preview ? `${preview}${suffix}` : 'Submission validation failed');
      }
    }

    const managerReviewRequired =
      validation.warnings.some((w) => w.message.toLowerCase().includes('manager review')) ||
      validation.warnings.some((w) => w.message.toLowerCase().includes('safeguarding')) ||
      waterlowScoreFromMetadata(submission.metadata) >= agencySettings.managerReviewWaterlowThreshold;

    const bodyMapNeed = bodyMapRequiredFromSubmission({ questions, answers });
    const careActivationBlocked = careActivationBlockedFromValidation(validation.blocks);
    // A3: the rule(s) that block care, by name, for the review page and onboarding.
    const careActivationBlockedReasons = careActivationBlockReasons(validation.blocks);

    const result = await this.prisma.$transaction(async (tx) => {
      let submissionMetadata: Prisma.InputJsonValue = {
        ...(typeof submission.metadata === 'object' && submission.metadata && !Array.isArray(submission.metadata)
          ? submission.metadata
          : {}),
        managerReviewRequired,
        careActivationBlocked,
        careActivationBlockedReasons,
        // A3: what was left out when "Submit incomplete" was used (shown on the review page).
        incompleteItems: skipIncomplete ? skippableBlocks.map((b) => b.message) : [],
      } as Prisma.InputJsonValue;

      if (bodyMapNeed.required) {
        const baseline = await ensureBodyMapBaseline(tx, {
          userId,
          serviceUserId,
          submissionId,
          recordType: bodyMapNeed.recordType,
          existingRecordId: existingBodyMapRecordId(submission.metadata),
        });
        if (baseline) {
          submissionMetadata = bodyMapMetadataPatch(submissionMetadata, {
            required: true,
            recordId: baseline.recordId,
            created: baseline.created,
            submissionId,
          });
        }
      }

      const capturedAt = new Date();
      const clinicalBase = buildClinicalMetadataPatch({
        submissionId,
        questions,
        answers,
        metadata: submission.metadata,
        capturedAt,
      });
      const medications = await buildMedicationListSnapshot(tx, {
        serviceUserId,
        questions,
        answers,
        capturedAt,
      });

      let vitals = clinicalBase.vitals;
      if (vitals) {
        const observationIds = await syncVitalsToObservations(tx, {
          serviceUserId,
          userId,
          submissionId,
          vitals,
        });
        vitals = { ...vitals, observationIds };
      }

      let falls = clinicalBase.falls;
      const fallsObservationId = await syncFallsToObservation(tx, {
        serviceUserId,
        userId,
        submissionId,
        falls,
      });
      if (fallsObservationId) {
        falls = { ...falls, observationId: fallsObservationId };
      }

      const signOffQuestions = questions.filter((q) => q.section.sectionNumber === 14);
      const signOff = buildSignOffSnapshot({
        questions: signOffQuestions,
        answers,
        submittedAt: capturedAt,
      });

      const metaBase: Record<string, unknown> =
        typeof submissionMetadata === 'object' && submissionMetadata && !Array.isArray(submissionMetadata)
          ? {
              ...(submissionMetadata as Record<string, unknown>),
              ...(skipIncomplete ? { submittedWithIncompleteFields: true } : {}),
            }
          : skipIncomplete
            ? { submittedWithIncompleteFields: true }
            : {};
      const existingWaterlow = metaBase.waterlow;
      const waterlow =
        existingWaterlow && typeof existingWaterlow === 'object' && !Array.isArray(existingWaterlow)
          ? enrichWaterlowMetadata(
              existingWaterlow as Parameters<typeof enrichWaterlowMetadata>[0],
              agencySettings.managerReviewWaterlowThreshold,
            )
          : undefined;

      submissionMetadata = {
        ...metaBase,
        vitals: vitals ?? undefined,
        medications,
        falls,
        signOff,
        correctionRequired: false,
        ...(waterlow ? { waterlow } : {}),
      } as Prisma.InputJsonValue;

      const updated = await tx.initialAssessmentSubmission.update({
        where: { id: submissionId },
        data: {
          status: PrismaStatus.SUBMITTED,
          submittedAt: new Date(),
          submittedById: userId,
          overallNotes:
            dto.notes !== undefined
              ? dto.notes.trim()
              : submission.overallNotes,
          metadata: submissionMetadata,
          updatedById: userId,
        },
        include: submissionInclude,
      });
      // RP-05 / RP-09 milestone: the assessment is done when the initial assessment is submitted;
      // the person's source enquiry moves forward to Assessment (never back, never out of Won / Lost).
      // A4: the person's open enquiry (a re-referral being assessed); won or lost ones never move.
      const sourceEnquiry = await tx.enquiry.findFirst({
        where: openEnquiryWhere(serviceUserId),
        orderBy: personEnquiryOrder,
        select: { id: true },
      });
      if (sourceEnquiry) {
        await this.enquiryStages.milestone(tx, sourceEnquiry.id, 'ASSESSMENT_DONE', { id: userId, permissions: [] }, { meta });
      }
      await this.audit.logAudit({
        tx,
        userId,
        module: AuditModule.SERVICE_USER,
        action: AuditAction.INITIAL_ASSESSMENT_SUBMITTED,
        recordType: 'InitialAssessmentSubmission',
        recordId: updated.id,
        newValues: auditSnapshot(updated),
        metadata: { serviceUserId, templateId: submission.templateId, status: updated.status },
        ipAddress: meta?.ipAddress,
        userAgent: meta?.userAgent,
      });
      await this.syncAutoActions(tx, {
        submissionId,
        serviceUserId,
        templateId: submission.templateId,
        metadata: submissionMetadata as Prisma.JsonValue,
        userId,
      });
      await this.syncAutoRiskRecords(tx, {
        submissionId,
        serviceUserId,
        templateId: submission.templateId,
        metadata: submissionMetadata as Prisma.JsonValue,
        userId,
      });
      await promoteIaAssessmentsOnSubmit(tx, {
        audit: this.audit,
        serviceUserId,
        submissionId,
        submittedById: userId,
        submittedAt: updated.submittedAt ?? new Date(),
        metadata: submissionMetadata as Prisma.JsonValue,
        questions,
        answers,
      });
      await this.applyConditionProposalsOnSubmit(tx, userId, serviceUserId, submissionId, submissionMetadata);
      await this.carePlanRules.persistRecommendations(tx, {
        submissionId,
        serviceUserId,
        metadata: submissionMetadata as Prisma.JsonValue,
      });
      return updated;
    });

    const serviceUser = await this.prisma.serviceUser.findFirst({
      where: { id: serviceUserId, deletedAt: null },
      select: { firstName: true, lastName: true, preferredName: true },
    });
    const serviceUserName = serviceUser
      ? [serviceUser.preferredName ?? serviceUser.firstName, serviceUser.lastName].filter(Boolean).join(' ')
      : undefined;

    await this.notifications.onSubmitted({
      submissionId,
      serviceUserId,
      serviceUserName,
      submittedById: userId,
      managerReviewRequired,
      notifyManagers: agencySettings.notifyManagersOnHighRiskSubmit,
    });
    // Reassessment: flag affected active care plans and earlier risks for review (never fails submit).
    await this.carePlanReassessment?.onAssessmentCompleted(submissionId, userId);

    return { message: 'Initial assessment submitted', data: this.mapSubmission(result) };
  }

  async getLoneWorkerSystemFacts(actor: RequestUser, serviceUserId: string) {
    await this.assertActorInScope(actor, serviceUserId);
    const exists = await this.prisma.serviceUser.findFirst({
      where: { id: serviceUserId, deletedAt: null },
      select: { id: true },
    });
    if (!exists) throw new NotFoundException('Service user not found');
    return { data: await buildLoneWorkerSystemFacts(this.prisma, serviceUserId) };
  }

  async reviewAssessment(
    actor: RequestUser,
    serviceUserId: string,
    submissionId: string,
    dto: ReviewInitialAssessmentDto,
    meta?: RequestAuditMeta,
  ) {
    const userId = actor.id;
    await this.assertActorInScope(actor, serviceUserId);
    const submission = await this.getSubmissionOrThrow(serviceUserId, submissionId);
    if (submission.status !== PrismaStatus.SUBMITTED) {
      throw new BadRequestException('Only submitted assessments can be reviewed');
    }
    if (dto.status === PrismaStatus.REVIEWED) {
      const check = await this.computeReviewCheck(actor, submission);
      if (!check.canMarkReviewed) throw new ForbiddenException(check.markReviewedRefusal);
      if (dto.approvedForCareStart === true && !check.canApproveCareStart) {
        throw new BadRequestException(check.approveCareStartRefusal);
      }
    }

    const result = await this.prisma.$transaction(async (tx) => {
      const prevMeta =
        typeof submission.metadata === 'object' && submission.metadata && !Array.isArray(submission.metadata)
          ? (submission.metadata as Record<string, unknown>)
          : {};
      const nextMeta: Record<string, unknown> = { ...prevMeta };
      if (dto.status === PrismaStatus.REVIEWED) {
        if (dto.approvedForCareStart !== undefined) {
          nextMeta.approvedForCareStart = dto.approvedForCareStart;
        }
        if (dto.careStartConditions !== undefined) {
          nextMeta.careStartConditions = dto.careStartConditions.trim() || null;
        }
      }

      const updated = await tx.initialAssessmentSubmission.update({
        where: { id: submissionId },
        data: {
          status: dto.status as PrismaStatus,
          reviewedAt: new Date(),
          reviewedById: userId,
          reviewNotes: dto.reviewNotes?.trim() ?? null,
          metadata: nextMeta as Prisma.InputJsonValue,
          updatedById: userId,
        },
        include: submissionInclude,
      });
      if (dto.status === PrismaStatus.REVIEWED) {
        await this.applyKeySafeProposalOnReview(tx, userId, serviceUserId, submissionId);
        await this.applyDolAuthorisationOnReview(tx, userId, serviceUserId, submissionId);
        await this.applyLegalAuthorityProposalOnReview(tx, userId, serviceUserId, submissionId);
      }
      await this.audit.logAudit({
        tx,
        userId,
        module: AuditModule.SERVICE_USER,
        action: AuditAction.INITIAL_ASSESSMENT_REVIEWED,
        recordType: 'InitialAssessmentSubmission',
        recordId: updated.id,
        newValues: auditSnapshot(updated),
        metadata: { serviceUserId, templateId: submission.templateId, status: updated.status },
        ipAddress: meta?.ipAddress,
        userAgent: meta?.userAgent,
      });
      return updated;
    });

    await this.notifications.onReviewed({ submissionId, serviceUserId, reviewedById: userId });
    if (result.status === PrismaStatus.REVIEWED) {
      await this.carePlanReassessment?.onAssessmentCompleted(submissionId, userId);
    }

    const visitPlanDraft =
      dto.status === PrismaStatus.REVIEWED && dto.approvedForCareStart === true
        ? await this.createVisitPlanDraftAfterReview(userId, serviceUserId, submissionId, meta)
        : null;

    return {
      message: 'Initial assessment reviewed',
      data: { ...this.mapSubmission(result), visitPlanDraft },
    };
  }

  /**
   * A3: what the review page needs before a manager marks an assessment reviewed: what was left
   * out, what blocks care from starting (by rule), and whether this person may review it.
   * Computed live from the answers, so it is right for assessments submitted before this existed.
   */
  async reviewCheck(actor: RequestUser, serviceUserId: string, submissionId: string) {
    await this.assertActorInScope(actor, serviceUserId);
    const submission = await this.getSubmissionOrThrow(serviceUserId, submissionId);
    return { data: await this.computeReviewCheck(actor, submission) };
  }

  private async computeReviewCheck(
    actor: RequestUser,
    submission: { id: string; templateId: string; status: PrismaStatus; metadata: Prisma.JsonValue; submittedById: string | null },
  ) {
    const agencySettings = await loadInitialAssessmentAgencySettings(this.prisma);
    const questions = await this.prisma.initialAssessmentQuestion.findMany({
      where: { isActive: true, deletedAt: null, section: { templateId: submission.templateId, deletedAt: null } },
      select: {
        id: true,
        questionText: true,
        questionType: true,
        isRequired: true,
        metadata: true,
        section: { select: { sectionNumber: true } },
      },
    });
    const answers = await this.prisma.initialAssessmentAnswer.findMany({
      where: { submissionId: submission.id },
      select: {
        questionId: true,
        checked: true,
        booleanValue: true,
        textValue: true,
        numberValue: true,
        dateValue: true,
        timeValue: true,
        selectedOptions: true,
      },
    });
    // Validate the answers as they stand (validation only runs on editable statuses).
    const validation = validateInitialAssessmentSubmission({
      status: PrismaStatus.IN_PROGRESS,
      questions,
      answers,
      metadata: submission.metadata,
      agencySettings,
    });
    const meta =
      submission.metadata && typeof submission.metadata === 'object' && !Array.isArray(submission.metadata)
        ? (submission.metadata as Record<string, unknown>)
        : {};
    const evaluation = evaluateCareActivation({ status: PrismaStatus.REVIEWED, metadata: { ...meta, approvedForCareStart: true } });
    const careActivationBlockers = [
      ...new Set([...careActivationBlockReasons(validation.blocks).map(careActivationBlockerText), ...evaluation.blockers]),
    ];
    const submitter = submission.submittedById
      ? await this.prisma.user.findUnique({
          where: { id: submission.submittedById },
          select: { firstName: true, lastName: true, email: true },
        })
      : null;
    const submittedByName = submitter
      ? [submitter.firstName, submitter.lastName].filter(Boolean).join(' ').trim() || submitter.email
      : null;
    const youSubmittedIt = !!submission.submittedById && submission.submittedById === actor.id;
    const sameReviewerBlocked = agencySettings.reviewerMustDifferFromAssessor && youSubmittedIt;
    const canMarkReviewed = submission.status === PrismaStatus.SUBMITTED && !sameReviewerBlocked;
    return {
      submittedWithIncompleteFields: meta.submittedWithIncompleteFields === true,
      incompleteItems: validation.blocks.map((b) => b.message),
      careActivationBlockers,
      submittedById: submission.submittedById,
      submittedByName,
      youSubmittedIt,
      reviewerMustDifferFromAssessor: agencySettings.reviewerMustDifferFromAssessor,
      canMarkReviewed,
      markReviewedRefusal: sameReviewerBlocked
        ? 'You submitted this assessment, so another person must review it (Settings › General › Pre-assessment: "Assessment reviewer must be a different person from the assessor").'
        : submission.status !== PrismaStatus.SUBMITTED
          ? 'Only submitted assessments can be reviewed'
          : null,
      canApproveCareStart: canMarkReviewed && careActivationBlockers.length === 0,
      approveCareStartRefusal: careActivationBlockers.length
        ? `Care start can't be approved while the assessment blocks it: ${careActivationBlockers.join('; ')}. Return it to the assessor to fix.`
        : null,
    };
  }

  /**
   * A3: send a submitted assessment back to the assessor with a reason. It goes back to In progress
   * (answers kept), the reason is stored and audited, and the assessor is told.
   */
  async returnToAssessor(
    actor: RequestUser,
    serviceUserId: string,
    submissionId: string,
    reason: string,
    meta?: RequestAuditMeta,
  ) {
    await this.assertActorInScope(actor, serviceUserId);
    const submission = await this.getSubmissionOrThrow(serviceUserId, submissionId);
    if (submission.status !== PrismaStatus.SUBMITTED) {
      throw new BadRequestException('Only a submitted assessment can be returned to the assessor');
    }
    const text = reason.trim();
    const prevMeta =
      submission.metadata && typeof submission.metadata === 'object' && !Array.isArray(submission.metadata)
        ? (submission.metadata as Record<string, unknown>)
        : {};
    const returnedAt = new Date();
    const history = Array.isArray(prevMeta.returnsToAssessor) ? prevMeta.returnsToAssessor : [];
    const returned = { reason: text, returnedAt: returnedAt.toISOString(), returnedById: actor.id };
    const updated = await this.prisma.$transaction(async (tx) => {
      const claimed = await tx.initialAssessmentSubmission.updateMany({
        where: { id: submissionId, status: PrismaStatus.SUBMITTED, deletedAt: null },
        data: {
          status: PrismaStatus.IN_PROGRESS,
          reviewNotes: text,
          updatedById: actor.id,
          metadata: {
            ...prevMeta,
            returnedToAssessor: returned,
            returnsToAssessor: [...history, returned],
          } as Prisma.InputJsonValue,
        },
      });
      if (!claimed.count) throw new ConflictException('This assessment changed while you were returning it. Reload and try again.');
      const row = await tx.initialAssessmentSubmission.findUniqueOrThrow({ where: { id: submissionId }, include: submissionInclude });
      await this.audit.logAudit({
        tx,
        userId: actor.id,
        module: AuditModule.SERVICE_USER,
        action: AuditAction.INITIAL_ASSESSMENT_RETURNED_TO_ASSESSOR,
        recordType: 'InitialAssessmentSubmission',
        recordId: submissionId,
        oldValues: { status: submission.status },
        newValues: { status: row.status },
        metadata: { serviceUserId, templateId: submission.templateId, reason: text, assessorUserId: submission.submittedById },
        ipAddress: meta?.ipAddress,
        userAgent: meta?.userAgent,
      });
      return row;
    });
    await this.notifications.onReturnedToAssessor({
      submissionId,
      serviceUserId,
      returnedById: actor.id,
      assessorUserId: submission.submittedById,
      reason: text,
    });
    return { message: 'Initial assessment returned to the assessor', data: this.mapSubmission(updated) };
  }

  /**
   * IA §3.5 key-safe code → Home & access (the master carers see). Fills an empty master only; a
   * different existing code is never overwritten — the office gets a task to confirm which is right.
   * Codes are never written to audit values.
   */
  private async applyKeySafeProposalOnReview(
    tx: Prisma.TransactionClient,
    userId: string,
    serviceUserId: string,
    submissionId: string,
  ) {
    const answer = await tx.initialAssessmentAnswer.findFirst({
      where: {
        submissionId,
        question: { metadata: { path: ['fieldKey'], equals: IA_DOOR_CODE_FIELD_KEY } },
      },
      select: { textValue: true },
    });
    const iaCode = decryptSecureText(answer?.textValue ?? null)?.trim() || null;
    const address = await tx.serviceUserAddress.findUnique({
      where: { serviceUserId },
      select: { id: true, keySafeNumber: true, deletedAt: true },
    });
    const master = address && !address.deletedAt ? revealKeySafeCode(address.keySafeNumber) : null;
    const decision = decideKeySafeProposal(iaCode, master);
    if (decision === 'fill_master') {
      const saved = await tx.serviceUserAddress.upsert({
        where: { serviceUserId },
        // RP-41: the master code is stored encrypted, like the assessment's own secure answer.
        create: { serviceUserId, keySafeNumber: encryptKeySafeCode(iaCode), createdById: userId, updatedById: userId },
        update: { keySafeNumber: encryptKeySafeCode(iaCode), updatedById: userId },
        select: { id: true },
      });
      await this.audit.logAudit({
        tx,
        userId,
        module: AuditModule.SERVICE_USER,
        action: AuditAction.SERVICE_USER_ADDRESS_UPDATED,
        recordType: 'ServiceUserAddress',
        recordId: saved.id,
        metadata: { serviceUserId, submissionId, field: 'keySafeNumber', source: 'initial_assessment_review' },
      });
    } else if (decision === 'conflict') {
      const title = 'Confirm key safe code — assessment differs from Home & access';
      const exists = await tx.initialAssessmentAction.findFirst({
        where: { submissionId, title },
        select: { id: true },
      });
      if (!exists) {
        await tx.initialAssessmentAction.create({
          data: {
            submissionId,
            serviceUserId,
            title,
            actionType: InitialAssessmentActionType.OTHER,
            priority: InitialAssessmentActionPriority.HIGH,
            status: InitialAssessmentActionStatus.OPEN,
            dueDate: new Date(Date.now() + 2 * 24 * 60 * 60 * 1000),
            sourceSectionNumber: 3,
            autoGenerated: true,
            createdById: userId,
            updatedById: userId,
          },
        });
      }
    }
  }

  /**
   * An authorised deprivation of liberty recorded in the IA → the service user's DoL record (read by
   * alerts, compliance and the carer app). Creates a record only when none is current; an existing
   * record is never overwritten — the office gets a task to check it matches the assessment.
   */
  /**
   * Current conditions staged in the IA → the conditions register (never overwrites; see
   * planConditionPromotion). Differences go to the office as an action.
   */
  private async applyConditionProposalsOnSubmit(
    tx: Prisma.TransactionClient,
    userId: string,
    serviceUserId: string,
    submissionId: string,
    metadata: unknown,
  ) {
    const proposals = normalizeConditionProposals(
      metadata && typeof metadata === 'object' && !Array.isArray(metadata)
        ? (metadata as Record<string, unknown>).conditionProposals
        : undefined,
    );
    if (!proposals.length) return;
    const catalog = await tx.medicalConditionCatalog.findMany({
      where: { id: { in: proposals.map((p) => p.conditionId) }, isActive: true },
      select: { id: true, name: true },
    });
    const nameById = new Map(catalog.map((c) => [c.id, c.name]));
    const valid = proposals.filter((p) => nameById.has(p.conditionId));
    const register = await tx.serviceUserMedicalCondition.findMany({
      where: { serviceUserId, deletedAt: null, conditionId: { in: valid.map((p) => p.conditionId) } },
      select: {
        id: true,
        conditionId: true,
        status: true,
        impactOnCare: true,
        carerGuidance: true,
        confirmationSource: true,
      },
    });
    const plan = planConditionPromotion(valid, register);
    for (const p of plan.create) {
      const created = await tx.serviceUserMedicalCondition.create({
        data: {
          serviceUserId,
          conditionId: p.conditionId,
          status: 'ACTIVE',
          impactOnCare: cleanConditionText(p.impactOnCare),
          carerGuidance: cleanConditionText(p.carerGuidance),
          confirmationSource: cleanConditionText(p.confirmationSource),
          source: ServiceUserClinicalDataSource.INITIAL_ASSESSMENT,
          sourceSubmissionId: submissionId,
          createdById: userId,
          updatedById: userId,
        },
        select: { id: true },
      });
      await this.audit.logAudit({
        tx,
        userId,
        module: AuditModule.SERVICE_USER,
        action: AuditAction.SERVICE_USER_UPDATED,
        recordType: 'ServiceUserMedicalCondition',
        recordId: created.id,
        newValues: { conditionId: p.conditionId, source: 'INITIAL_ASSESSMENT', submissionId },
      });
    }
    for (const f of plan.fill) {
      await tx.serviceUserMedicalCondition.update({ where: { id: f.rowId }, data: { ...f.data, updatedById: userId } });
      await this.audit.logAudit({
        tx,
        userId,
        module: AuditModule.SERVICE_USER,
        action: AuditAction.SERVICE_USER_UPDATED,
        recordType: 'ServiceUserMedicalCondition',
        recordId: f.rowId,
        newValues: { filledFromAssessment: Object.keys(f.data), submissionId },
      });
    }
    for (const r of plan.review) {
      const name = nameById.get(r.proposal.conditionId) ?? 'condition';
      const title =
        r.reason === 'inactive_on_register'
          ? `Confirm whether ${name} is current — reported in the assessment but inactive on the record`
          : `Review ${name} details — assessment differs from the conditions record`;
      const exists = await tx.initialAssessmentAction.findFirst({ where: { submissionId, title }, select: { id: true } });
      if (exists) continue;
      await tx.initialAssessmentAction.create({
        data: {
          submissionId,
          serviceUserId,
          title,
          notes: [
            r.proposal.impactOnCare && `Assessment — impact on care: ${cleanConditionText(r.proposal.impactOnCare)}`,
            r.proposal.carerGuidance && `Assessment — carer guidance: ${cleanConditionText(r.proposal.carerGuidance)}`,
          ]
            .filter(Boolean)
            .join('\n') || null,
          actionType: InitialAssessmentActionType.OTHER,
          priority: InitialAssessmentActionPriority.MEDIUM,
          status: InitialAssessmentActionStatus.OPEN,
          dueDate: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
          sourceSectionNumber: 1,
          autoGenerated: true,
          createdById: userId,
          updatedById: userId,
        },
      });
    }
  }

  /**
   * Consent tab named a health & welfare LPA / deputy / court order → propose it on the legal authority
   * register as "reported" (never overwrites a row) and ask the office to check the document before
   * anyone relies on it. Next of kin and "unsure" never create an authority.
   */
  private async applyLegalAuthorityProposalOnReview(
    tx: Prisma.TransactionClient,
    userId: string,
    serviceUserId: string,
    submissionId: string,
  ) {
    const rows = await tx.initialAssessmentAnswer.findMany({
      where: {
        submissionId,
        question: {
          OR: ['legalAuthority', 'legalAuthorityName', 'legalAuthorityRole', 'legalAuthorityEvidence'].map(
            (fieldKey) => ({ metadata: { path: ['fieldKey'], equals: fieldKey } }),
          ),
        },
      },
      select: { textValue: true, selectedOptions: true, question: { select: { metadata: true } } },
    });
    const byKey = new Map(
      rows.map((r) => [String((r.question.metadata as Record<string, unknown> | null)?.fieldKey ?? ''), r]),
    );
    const raw = byKey.get('legalAuthority')?.selectedOptions;
    const category = categoryFromConsentAnswer(Array.isArray(raw) ? String(raw[0] ?? '') : typeof raw === 'string' ? raw : '');
    if (!category) return;
    const text = (key: string) => byKey.get(key)?.textValue?.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim() || '';
    const holderName = text('legalAuthorityName') || 'Name not recorded';
    const existing = await tx.serviceUserLegalAuthority.findMany({
      where: { serviceUserId, deletedAt: null, isActive: true, category },
      select: { id: true, holderName: true, verificationStatus: true },
    });
    const same = existing.find((a) => a.holderName.trim().toLowerCase() === holderName.toLowerCase()) ?? existing[0];
    if (!same) {
      const created = await tx.serviceUserLegalAuthority.create({
        data: {
          serviceUserId,
          category,
          holderName,
          holderRelationship: text('legalAuthorityRole'),
          verificationStatus: 'REPORTED',
          notes: [
            text('legalAuthorityEvidence') && `Evidence noted at assessment: ${text('legalAuthorityEvidence')}`,
            'Reported in the initial assessment — check the document before relying on it.',
          ]
            .filter(Boolean)
            .join('\n'),
          source: ServiceUserClinicalDataSource.INITIAL_ASSESSMENT,
          sourceSubmissionId: submissionId,
          createdById: userId,
          updatedById: userId,
        },
        select: { id: true },
      });
      await this.audit.logAudit({
        tx,
        userId,
        module: AuditModule.SERVICE_USER,
        action: AuditAction.SERVICE_USER_LEGAL_AUTHORITY_CREATED,
        recordType: 'ServiceUserLegalAuthority',
        recordId: created.id,
        newValues: { category, source: 'INITIAL_ASSESSMENT', submissionId, verificationStatus: 'REPORTED' },
      });
    }
    if (same && (same.verificationStatus === 'DOCUMENT_SEEN' || same.verificationStatus === 'VERIFIED')) return;
    const title = `Verify legal authority: ${LEGAL_AUTHORITY_CATEGORY_LABEL[category]} (${holderName})`;
    const exists = await tx.initialAssessmentAction.findFirst({ where: { submissionId, title }, select: { id: true } });
    if (exists) return;
    await tx.initialAssessmentAction.create({
      data: {
        submissionId,
        serviceUserId,
        title,
        notes:
          'See the original or certified copy (or search the OPG register / court order) and record what it covers on the legal authority register.',
        actionType: InitialAssessmentActionType.OTHER,
        priority: InitialAssessmentActionPriority.HIGH,
        status: InitialAssessmentActionStatus.OPEN,
        dueDate: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
        sourceSectionNumber: 2,
        autoGenerated: true,
        createdById: userId,
        updatedById: userId,
      },
    });
  }

  private async applyDolAuthorisationOnReview(
    tx: Prisma.TransactionClient,
    userId: string,
    serviceUserId: string,
    submissionId: string,
  ) {
    const rows = await tx.initialAssessmentAnswer.findMany({
      where: {
        submissionId,
        question: {
          OR: ['dolAuthorisationStatus', 'dolsAuthorisingBody', 'dolsReference', 'dolsExpiryDate', 'dolsDetails'].map(
            (fieldKey) => ({ metadata: { path: ['fieldKey'], equals: fieldKey } }),
          ),
        },
      },
      select: { textValue: true, dateValue: true, selectedOptions: true, question: { select: { metadata: true } } },
    });
    const byKey = new Map(
      rows.map((r) => [String((r.question.metadata as Record<string, unknown> | null)?.fieldKey ?? ''), r]),
    );
    const statusRaw = byKey.get('dolAuthorisationStatus')?.selectedOptions;
    const status = Array.isArray(statusRaw) ? String(statusRaw[0] ?? '') : '';
    if (status !== 'authorised_cop' && status !== 'authorised_dols') return;
    const current = await tx.serviceUserDolsRecord.findFirst({
      where: { serviceUserId, deletedAt: null, isCurrent: true },
      select: { id: true },
    });
    if (current) {
      const title = 'Check the deprivation of liberty record matches the assessment';
      const exists = await tx.initialAssessmentAction.findFirst({ where: { submissionId, title }, select: { id: true } });
      if (!exists) {
        await tx.initialAssessmentAction.create({
          data: {
            submissionId,
            serviceUserId,
            title,
            actionType: InitialAssessmentActionType.OTHER,
            priority: InitialAssessmentActionPriority.MEDIUM,
            status: InitialAssessmentActionStatus.OPEN,
            dueDate: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
            sourceSectionNumber: 2,
            autoGenerated: true,
            createdById: userId,
            updatedById: userId,
          },
        });
      }
      return;
    }
    const text = (key: string) => byKey.get(key)?.textValue?.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim() || '';
    const notes = [
      status === 'authorised_cop' ? 'Court of Protection order' : 'DoLS authorisation',
      text('dolsAuthorisingBody') && `Authorised by: ${text('dolsAuthorisingBody')}`,
      text('dolsReference') && `Reference: ${text('dolsReference')}`,
      text('dolsDetails') && `Conditions carers must follow: ${text('dolsDetails')}`,
      'Recorded from the initial assessment on manager review.',
    ]
      .filter(Boolean)
      .join('\n');
    const created = await tx.serviceUserDolsRecord.create({
      data: {
        serviceUserId,
        isCurrent: true,
        renewalDate: byKey.get('dolsExpiryDate')?.dateValue ?? null,
        notes,
        createdById: userId,
        updatedById: userId,
      },
      select: { id: true },
    });
    await this.audit.logAudit({
      tx,
      userId,
      module: AuditModule.SERVICE_USER,
      action: AuditAction.SERVICE_USER_UPDATED,
      recordType: 'ServiceUserDolsRecord',
      recordId: created.id,
      metadata: { serviceUserId, submissionId, source: 'initial_assessment_review' },
    });
  }

  /**
   * The review is already committed, so a visit-plan problem (e.g. DOM Care weekly hours not set yet)
   * is reported as an outcome instead of failing the request and making the review look unsaved.
   */
  private async createVisitPlanDraftAfterReview(
    userId: string,
    serviceUserId: string,
    submissionId: string,
    meta?: RequestAuditMeta,
  ): Promise<VisitPlanDraftOutcome> {
    try {
      const res = await this.visitPlans.createDraftFromAssessment(userId, serviceUserId, submissionId, meta);
      if (res && 'merged' in res && res.merged) return { status: 'merged', message: res.message };
      return { status: res?.message === 'Visit plan already exists for this assessment' ? 'exists' : 'created' };
    } catch (err) {
      if (err instanceof HttpException) {
        return { status: 'skipped', message: err.message };
      }
      this.logger.error(
        `Visit plan draft failed after IA review ${submissionId}`,
        err instanceof Error ? err.stack : String(err),
      );
      return { status: 'skipped', message: 'The visit plan draft could not be created — create it from the Visit Plan tab.' };
    }
  }

  async updateStatus(
    actor: RequestUser,
    serviceUserId: string,
    submissionId: string,
    dto: UpdateInitialAssessmentStatusDto,
    meta?: RequestAuditMeta,
  ) {
    const userId = actor.id;
    await this.assertActorInScope(actor, serviceUserId);
    const submission = await this.getSubmissionOrThrow(serviceUserId, submissionId);
    // SUBMITTED / REVIEWED only through /submit and /review, so their checks and side effects always run.
    assertInitialAssessmentStatusTransition(submission.status, dto.status as PrismaStatus);
    const priorMeta =
      typeof submission.metadata === 'object' && submission.metadata && !Array.isArray(submission.metadata)
        ? (submission.metadata as Record<string, unknown>)
        : {};
    const reopening =
      dto.status === InitialAssessmentStatus.IN_PROGRESS &&
      (submission.status === PrismaStatus.SUBMITTED || submission.status === PrismaStatus.REVIEWED);
    const nextMetadata = reopening
      ? ({
          ...priorMeta,
          correctionRequired: true,
          lastReopenReason: dto.reason?.trim() ?? null,
          reopenedAt: new Date().toISOString(),
        } as Prisma.InputJsonValue)
      : undefined;

    const result = await this.prisma.$transaction(async (tx) => {
      const updated = await tx.initialAssessmentSubmission.update({
        where: { id: submissionId },
        data: {
          status: dto.status as PrismaStatus,
          updatedById: userId,
          ...(nextMetadata !== undefined ? { metadata: nextMetadata } : {}),
        },
        include: submissionInclude,
      });
      await this.audit.logAudit({
        tx,
        userId,
        module: AuditModule.SERVICE_USER,
        action: AuditAction.INITIAL_ASSESSMENT_STATUS_CHANGED,
        recordType: 'InitialAssessmentSubmission',
        recordId: updated.id,
        oldValues: { status: submission.status },
        newValues: { status: updated.status, reason: dto.reason },
        metadata: { serviceUserId, templateId: submission.templateId },
        ipAddress: meta?.ipAddress,
        userAgent: meta?.userAgent,
      });
      return updated;
    });
    return { message: 'Status updated', data: this.mapSubmission(result) };
  }

  private async getFlaggedAnswers(submissionId: string, flag: 'risk' | 'carePlan') {
    const submission = await this.prisma.initialAssessmentSubmission.findFirst({
      where: { id: submissionId, deletedAt: null },
    });
    if (!submission) throw new NotFoundException('Submission not found');
    // Same evaluation the recommendations use: Yes answers or substantive text, still shown on the form.
    if (flag === 'carePlan') return this.carePlanRules.loadCarePlanTriggerItems(submissionId);

    const answers = await this.prisma.initialAssessmentAnswer.findMany({
      where: {
        submissionId,
        riskFlag: true,
      },
      include: {
        question: {
          select: {
            id: true,
            questionText: true,
            questionType: true,
            riskFlag: true,
            carePlanTrigger: true,
            section: { select: { id: true, title: true, sectionNumber: true, carePlanArea: true } },
            metadata: true,
          },
        },
      },
    });

    return answers
      .filter(a => a.checked === true || a.booleanValue === true || Boolean(a.textValue?.trim()))
      .map(a => {
        const meta = a.question.metadata;
        const specRef =
          meta && typeof meta === 'object' && !Array.isArray(meta) && typeof (meta as { specRef?: unknown }).specRef === 'string'
            ? (meta as { specRef: string }).specRef
            : undefined;
        return {
          answerId: a.id,
          questionId: a.questionId,
          questionText: a.question.questionText,
          notes: a.notes,
          textValue: isSecureQuestionMetadata(a.question.metadata) ? null : a.textValue,
          section: a.question.section,
          carePlanArea: a.question.section.carePlanArea,
          specRef,
        };
      });
  }

  async getClinicalSnapshot(
    actor: RequestUser,
    serviceUserId: string,
    submissionId: string,
    meta?: RequestAuditMeta,
  ) {
    const userId = actor.id;
    await this.assertActorInScope(actor, serviceUserId);
    const submission = await this.getSubmissionOrThrow(serviceUserId, submissionId);
    const stored = parseStoredClinicalMetadata(submission.metadata);
    const isFrozen = submission.status === PrismaStatus.SUBMITTED || submission.status === PrismaStatus.REVIEWED;

    if (isFrozen && (stored.vitals || stored.medications || stored.falls)) {
      await this.logDataAccess(
        userId,
        {
          recordType: 'InitialAssessmentClinical',
          recordId: submissionId,
          serviceUserId,
          submissionId,
          templateId: submission.templateId,
        },
        meta,
      );
      return {
        data: {
          frozen: true,
          vitals: stored.vitals,
          medications: stored.medications,
          falls: stored.falls,
        },
      };
    }

    const questions = await this.prisma.initialAssessmentQuestion.findMany({
      where: {
        isActive: true,
        deletedAt: null,
        section: { templateId: submission.templateId, deletedAt: null },
      },
      select: { id: true, questionText: true, metadata: true },
    });
    const answers = await this.prisma.initialAssessmentAnswer.findMany({
      where: { submissionId },
      select: {
        questionId: true,
        checked: true,
        booleanValue: true,
        textValue: true,
        numberValue: true,
        dateValue: true,
      },
    });

    const vitals =
      stored.vitals ??
      buildVitalsSnapshot({
        submissionId,
        questions,
        answers,
      });
    const falls =
      stored.falls ??
      buildFallsAssessmentSnapshot({
        questions,
        answers,
        metadata: submission.metadata,
      });
    const medications =
      stored.medications ??
      (await buildMedicationListSnapshot(this.prisma, {
        serviceUserId,
        questions,
        answers,
      }));

    await this.logDataAccess(
      userId,
      {
        recordType: 'InitialAssessmentClinical',
        recordId: submissionId,
        serviceUserId,
        submissionId,
        templateId: submission.templateId,
        metadata: { preview: !isFrozen },
      },
      meta,
    );

    return {
      data: {
        frozen: isFrozen,
        vitals,
        medications,
        falls,
      },
    };
  }

  async getAcceptedCarePlans(actor: RequestUser, serviceUserId: string, meta?: RequestAuditMeta) {
    const userId = actor.id;
    await this.assertActorInScope(actor, serviceUserId);
    await this.ensureServiceUser(serviceUserId);

    const submissions = await this.prisma.initialAssessmentSubmission.findMany({
      where: {
        serviceUserId,
        deletedAt: null,
        status: { in: [PrismaStatus.SUBMITTED, PrismaStatus.REVIEWED] },
      },
      select: { id: true, metadata: true },
      orderBy: { submittedAt: 'desc' },
    });

    const carePlanCatalogue = await this.prisma.carePathwayForm.findMany({
      where: { formType: CarePathwayFormType.CARE_PLAN, deletedAt: null },
      select: { id: true, name: true, pictureUrl: true },
    });

    const byFormId = new Map<
      string,
      { formId: string; formName: string; pictureUrl: string | null; acceptedAt: string; carePlanArea: string }
    >();
    const unresolved: Array<{
      recommendationId: string;
      title: string;
      carePlanArea: string;
      acceptedAt: string;
    }> = [];
    let acceptedRecommendationCount = 0;

    for (const submission of submissions) {
      const decisions = readCarePlanDecisions(submission.metadata);
      const recommendations = await this.carePlanRules.loadRecommendations(submission.id);
      const withDecisions = applyCarePlanDecisions(recommendations, decisions);
      // Decisions may be stored under an id that was later merged into another recommendation.
      const recById = new Map(
        withDecisions.flatMap((r) => [r.id, ...(r.aliasIds ?? [])].map((id) => [id, r] as const)),
      );

      const processAccepted = (
        recommendationId: string,
        acceptedAt: string,
        stored: (typeof decisions)[string] | undefined,
        rec: (typeof withDecisions)[number] | undefined,
      ) => {
        acceptedRecommendationCount += 1;
        const catalogueRow =
          stored?.carePathwayFormId != null
            ? carePlanCatalogue.find((f) => f.id === stored.carePathwayFormId)
            : resolveCarePlanFormFromCatalogue(
                carePlanCatalogue,
                stored?.carePlanArea ?? rec?.carePlanArea ?? '',
                stored?.carePathwayFormName ?? rec?.carePathwayFormName,
              );
        const formId =
          stored?.carePathwayFormId ?? rec?.carePathwayFormId ?? catalogueRow?.id;

        if (!formId) {
          unresolved.push({
            recommendationId,
            title: stored?.title ?? rec?.title ?? recommendationId,
            carePlanArea: stored?.carePlanArea ?? rec?.carePlanArea ?? 'Unknown',
            acceptedAt,
          });
          return;
        }

        const formName =
          stored?.carePathwayFormName ??
          rec?.carePathwayFormName ??
          catalogueRow?.name ??
          stored?.carePlanArea ??
          rec?.carePlanArea ??
          'Care plan';
        const pictureUrl =
          carePlanCatalogue.find((f) => f.id === formId)?.pictureUrl ?? null;
        const existing = byFormId.get(formId);
        if (!existing || acceptedAt > existing.acceptedAt) {
          byFormId.set(formId, {
            formId,
            formName,
            pictureUrl,
            acceptedAt,
            carePlanArea: stored?.carePlanArea ?? rec?.carePlanArea ?? formName,
          });
        }
      };

      for (const [recommendationId, stored] of Object.entries(decisions)) {
        if (stored.decision !== 'accepted') continue;
        processAccepted(recommendationId, stored.decidedAt, stored, recById.get(recommendationId));
      }
    }

    const items = [...byFormId.values()].sort((a, b) => b.acceptedAt.localeCompare(a.acceptedAt));

    await this.logDataAccess(
      userId,
      {
        recordType: 'ServiceUserAcceptedCarePlans',
        recordId: serviceUserId,
        serviceUserId,
      },
      meta,
    );

    return {
      message: 'Accepted care plans loaded',
      data: { items, acceptedRecommendationCount, unresolved },
    };
  }

  async getSummary(actor: RequestUser, serviceUserId: string, submissionId: string, meta?: RequestAuditMeta) {
    const userId = actor.id;
    await this.assertActorInScope(actor, serviceUserId);
    const submission = await this.getSubmissionOrThrow(serviceUserId, submissionId);
    const [answeredCount, sectionCount, riskItems, triggerItems, openActionsCount] = await Promise.all([
      this.prisma.initialAssessmentAnswer.count({ where: { submissionId } }),
      this.prisma.initialAssessmentSection.count({
        where: { templateId: submission.templateId, deletedAt: null },
      }),
      this.getFlaggedAnswers(submissionId, 'risk'),
      this.getFlaggedAnswers(submissionId, 'carePlan'),
      this.prisma.initialAssessmentAction.count({
        where: {
          submissionId,
          status: { in: ['OPEN', 'IN_PROGRESS'] as const },
        },
      }),
    ]);

    const submissionMeta =
      typeof submission.metadata === 'object' && submission.metadata && !Array.isArray(submission.metadata)
        ? (submission.metadata as Record<string, unknown>)
        : {};
    const managerReviewRequired = submissionMeta.managerReviewRequired === true;
    const clinical = parseStoredClinicalMetadata(submission.metadata);
    const carePlanDecisions = readCarePlanDecisions(submission.metadata);
    const carePlanRecommendations = await this.withLinkedCarePlans(
      submission.serviceUserId,
      applyCarePlanDecisions(await this.carePlanRules.loadRecommendations(submissionId), carePlanDecisions),
    );
    const requiredAssessments = await loadRequiredAssessments(
      this.prisma,
      submission.serviceUserId,
      carePlanRecommendations,
    );
    const agencySettings = await loadInitialAssessmentAgencySettings(this.prisma);
    const careActivation = evaluateCareActivation({
      status: submission.status,
      metadata: submission.metadata,
    });

    await this.logDataAccess(
      userId,
      {
        recordType: 'InitialAssessmentSummary',
        recordId: submissionId,
        serviceUserId,
        submissionId,
        templateId: submission.templateId,
      },
      meta,
    );
    await this.audit.logAudit({
      userId,
      module: AuditModule.SERVICE_USER,
      action: AuditAction.INITIAL_ASSESSMENT_SUMMARY_VIEWED,
      recordType: 'InitialAssessmentSummary',
      recordId: submissionId,
      metadata: { serviceUserId, submissionId, templateId: submission.templateId },
      ipAddress: meta?.ipAddress,
      userAgent: meta?.userAgent,
    });
    return {
      data: {
        submission: this.mapSubmission(submission),
        answeredCount,
        sectionCount,
        status: submission.status,
        riskCount: riskItems.length,
        carePlanTriggerCount: triggerItems.length,
        openActionsCount,
        managerReviewRequired,
        clinical,
        carePlanRecommendations,
        requiredAssessments,
        agencySettings,
        careActivation,
      },
    };
  }

  async getRiskSummary(actor: RequestUser, serviceUserId: string, submissionId: string, meta?: RequestAuditMeta) {
    const userId = actor.id;
    await this.assertActorInScope(actor, serviceUserId);
    await this.getSubmissionOrThrow(serviceUserId, submissionId);
    const items = await this.getFlaggedAnswers(submissionId, 'risk');
    await this.logDataAccess(
      userId,
      {
        recordType: 'InitialAssessmentSummary',
        recordId: submissionId,
        serviceUserId,
        submissionId,
        metadata: { type: 'risk' },
      },
      meta,
    );
    await this.audit.logAudit({
      userId,
      module: AuditModule.SERVICE_USER,
      action: AuditAction.INITIAL_ASSESSMENT_RISK_SUMMARY_VIEWED,
      recordType: 'InitialAssessmentSummary',
      recordId: submissionId,
      metadata: { serviceUserId, submissionId, riskCount: items.length },
      ipAddress: meta?.ipAddress,
      userAgent: meta?.userAgent,
    });
    return { data: { items, count: items.length } };
  }

  async getCarePlanTriggers(
    actor: RequestUser,
    serviceUserId: string,
    submissionId: string,
    meta?: RequestAuditMeta,
  ) {
    const userId = actor.id;
    await this.assertActorInScope(actor, serviceUserId);
    await this.getSubmissionOrThrow(serviceUserId, submissionId);
    const items = await this.getFlaggedAnswers(submissionId, 'carePlan');
    await this.logDataAccess(
      userId,
      {
        recordType: 'InitialAssessmentSummary',
        recordId: submissionId,
        serviceUserId,
        submissionId,
        metadata: { type: 'carePlanTriggers' },
      },
      meta,
    );
    await this.audit.logAudit({
      userId,
      module: AuditModule.SERVICE_USER,
      action: AuditAction.INITIAL_ASSESSMENT_CARE_PLAN_TRIGGERS_VIEWED,
      recordType: 'InitialAssessmentSummary',
      recordId: submissionId,
      metadata: { serviceUserId, submissionId, triggerCount: items.length },
      ipAddress: meta?.ipAddress,
      userAgent: meta?.userAgent,
    });
    return { data: { items, count: items.length } };
  }

  async validateSubmission(
    actor: RequestUser,
    serviceUserId: string,
    submissionId: string,
    meta?: RequestAuditMeta,
  ) {
    const userId = actor.id;
    await this.assertActorInScope(actor, serviceUserId);
    const submission = await this.getSubmissionOrThrow(serviceUserId, submissionId);
    await this.logDataAccess(
      userId,
      {
        recordType: 'InitialAssessmentSubmission',
        recordId: submissionId,
        serviceUserId,
        submissionId,
        templateId: submission.templateId,
        metadata: { action: 'validate' },
      },
      meta,
    );

    const questions = await this.prisma.initialAssessmentQuestion.findMany({
      where: {
        isActive: true,
        deletedAt: null,
        section: { templateId: submission.templateId, deletedAt: null },
      },
      select: {
        id: true,
        questionText: true,
        questionType: true,
        isRequired: true,
        metadata: true,
        section: { select: { sectionNumber: true } },
      },
    });

    await syncEmergencyContactAnswerFromProfile(this.prisma, {
      serviceUserId,
      submissionId,
      questions,
    });

    const answers = await this.prisma.initialAssessmentAnswer.findMany({
      where: { submissionId },
      select: {
        questionId: true,
        checked: true,
        booleanValue: true,
        textValue: true,
        numberValue: true,
        dateValue: true,
        timeValue: true,
        selectedOptions: true,
      },
    });

    const result = validateInitialAssessmentSubmission({
      status: submission.status,
      questions,
      answers,
      metadata: submission.metadata,
      agencySettings: await loadInitialAssessmentAgencySettings(this.prisma),
    });

    const riskRows = await this.prisma.initialAssessmentRiskRecord.findMany({
      where: { submissionId },
      select: {
        description: true,
        controlMeasures: true,
        reviewDate: true,
        riskLevel: true,
        status: true,
        sourceSectionNumber: true,
        responsiblePersonId: true,
      },
    });
    for (const risk of riskRows) {
      if (risk.status === 'CLOSED') continue;
      if (risk.riskLevel === 'HIGH' && !risk.responsiblePersonId) {
        result.warnings.push({
          message: `Risk matrix: choose who is responsible for “${risk.description.slice(0, 60)}${risk.description.length > 60 ? '…' : ''}”`,
          sectionNumber: risk.sourceSectionNumber ?? 13,
          blocking: false,
        });
      }
      if (!risk.controlMeasures?.trim()) {
        result.warnings.push({
          message: `Risk matrix: add control measures for “${risk.description.slice(0, 80)}${risk.description.length > 80 ? '…' : ''}”`,
          sectionNumber: risk.sourceSectionNumber ?? 13,
          blocking: false,
        });
      }
      if (!risk.reviewDate) {
        result.warnings.push({
          message: `Risk matrix: set review date for “${risk.description.slice(0, 60)}…”`,
          sectionNumber: risk.sourceSectionNumber ?? 13,
          blocking: false,
        });
      }
      if (risk.riskLevel === InitialAssessmentRiskLevel.HIGH && risk.status === InitialAssessmentRiskStatus.OPEN) {
        result.warnings.push({
          message: `High risk level open — manager review recommended (${risk.description.slice(0, 60)}…)`,
          sectionNumber: risk.sourceSectionNumber ?? 13,
          blocking: false,
        });
      }
    }

    return { data: result };
  }

  private mapAction(row: {
    id: string;
    submissionId: string;
    serviceUserId: string;
    title: string;
    actionType: string;
    priority: string;
    status: string;
    dueDate: Date | null;
    notes: string | null;
    sourceSectionNumber: number | null;
    sourceQuestionId: string | null;
    sourceQuestionText: string | null;
    assignedToId: string | null;
    autoGenerated: boolean;
    createdAt: Date;
    updatedAt: Date;
    assignedTo?: { id: string; email: string; firstName: string | null; lastName: string | null } | null;
  }) {
    return {
      id: row.id,
      submissionId: row.submissionId,
      serviceUserId: row.serviceUserId,
      title: row.title,
      actionType: row.actionType,
      priority: row.priority,
      status: row.status,
      dueDate: row.dueDate?.toISOString() ?? null,
      notes: row.notes,
      sourceSectionNumber: row.sourceSectionNumber,
      sourceQuestionId: row.sourceQuestionId,
      sourceQuestionText: row.sourceQuestionText,
      assignedToId: row.assignedToId,
      autoGenerated: row.autoGenerated,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
      assignedTo: row.assignedTo
        ? {
            id: row.assignedTo.id,
            email: row.assignedTo.email,
            firstName: row.assignedTo.firstName,
            lastName: row.assignedTo.lastName,
          }
        : null,
    };
  }

  private async syncAutoActions(
    tx: Prisma.TransactionClient,
    params: {
      submissionId: string;
      serviceUserId: string;
      templateId: string;
      metadata: Prisma.JsonValue;
      userId: string;
    },
  ) {
    const existing = await tx.initialAssessmentAction.findMany({
      where: { submissionId: params.submissionId, autoGenerated: true },
      select: { sourceQuestionId: true, actionType: true },
    });
    const existingKeys = new Set(
      existing.map((e) => `${e.sourceQuestionId ?? 'none'}:${e.actionType}`),
    );

    const questions = await tx.initialAssessmentQuestion.findMany({
      where: {
        isActive: true,
        deletedAt: null,
        section: { templateId: params.templateId, deletedAt: null },
      },
      select: {
        id: true,
        questionText: true,
        riskFlag: true,
        carePlanTrigger: true,
        metadata: true,
        section: { select: { sectionNumber: true } },
      },
    });

    const answers = await tx.initialAssessmentAnswer.findMany({
      where: { submissionId: params.submissionId },
      select: { questionId: true, checked: true, booleanValue: true, selectedOptions: true },
    });

    const legal = await tx.serviceUserLegalDocument.findUnique({
      where: { serviceUserId: params.serviceUserId },
      select: { dnacprStatusConfirmation: true },
    });
    const drafts = buildAutoActionsFromSubmission({
      questions,
      answers,
      metadata: params.metadata,
      dnacprVerifiedByOffice: legal?.dnacprStatusConfirmation === 'IN_PLACE',
    });

    for (const draft of drafts) {
      const key = `${draft.sourceQuestionId ?? 'none'}:${draft.actionType}`;
      if (existingKeys.has(key)) continue;
      existingKeys.add(key);
      await tx.initialAssessmentAction.create({
        data: {
          submissionId: params.submissionId,
          serviceUserId: params.serviceUserId,
          title: draft.title,
          actionType: draft.actionType,
          priority: draft.priority,
          status: InitialAssessmentActionStatus.OPEN,
          dueDate: draft.dueDate,
          sourceSectionNumber: draft.sourceSectionNumber,
          sourceQuestionId: draft.sourceQuestionId,
          sourceQuestionText: draft.sourceQuestionText,
          autoGenerated: true,
          createdById: params.userId,
          updatedById: params.userId,
        },
      });
    }
  }

  private async syncAutoRiskRecords(
    tx: Prisma.TransactionClient,
    params: {
      submissionId: string;
      serviceUserId: string;
      templateId: string;
      metadata: Prisma.JsonValue;
      userId: string;
    },
  ) {
    const existing = await tx.initialAssessmentRiskRecord.findMany({
      where: { submissionId: params.submissionId, autoGenerated: true },
      select: { sourceQuestionId: true, riskType: true },
    });
    const existingKeys = new Set(
      existing.map((e) => `${e.sourceQuestionId ?? 'none'}:${e.riskType}`),
    );

    const questions = await tx.initialAssessmentQuestion.findMany({
      where: {
        isActive: true,
        deletedAt: null,
        section: { templateId: params.templateId, deletedAt: null },
      },
      select: {
        id: true,
        questionText: true,
        riskFlag: true,
        carePlanTrigger: true,
        metadata: true,
        section: { select: { sectionNumber: true } },
      },
    });

    const answers = await tx.initialAssessmentAnswer.findMany({
      where: { submissionId: params.submissionId },
      select: {
        questionId: true,
        checked: true,
        booleanValue: true,
        riskFlag: true,
        selectedOptions: true,
      },
    });

    const { riskReviewDays } = await loadReviewSettings(tx);
    const drafts = buildAutoRiskRecordsFromSubmission({
      questions,
      answers,
      metadata: params.metadata,
      riskReviewDays,
    });

    // Aggregated lone-worker / staff-safety risk, scored across tagged DB
    // questions and the Environment Assessment snapshot (single risk record).
    const loneWorkerDraft = buildLoneWorkerRiskDraft({
      questions,
      answers,
      metadata: params.metadata,
      riskReviewDays,
    });
    if (loneWorkerDraft) drafts.push(loneWorkerDraft);

    for (const draft of drafts) {
      const key = `${draft.sourceQuestionId ?? 'none'}:${draft.riskType}`;
      if (existingKeys.has(key)) continue;
      existingKeys.add(key);
      await tx.initialAssessmentRiskRecord.create({
        data: {
          submissionId: params.submissionId,
          serviceUserId: params.serviceUserId,
          riskType: draft.riskType,
          description: draft.description,
          likelihood: draft.likelihood,
          severity: draft.severity,
          riskLevel: draft.riskLevel,
          reviewDate: draft.reviewDate,
          sourceSectionNumber: draft.sourceSectionNumber,
          sourceQuestionId: draft.sourceQuestionId,
          sourceQuestionText: draft.sourceQuestionText,
          autoGenerated: true,
          status: InitialAssessmentRiskStatus.OPEN,
          createdById: params.userId,
          updatedById: params.userId,
        },
      });
    }
  }

  async listActions(actor: RequestUser, serviceUserId: string, submissionId: string, meta?: RequestAuditMeta) {
    const userId = actor.id;
    await this.assertActorInScope(actor, serviceUserId);
    await this.getSubmissionOrThrow(serviceUserId, submissionId);
    await this.logDataAccess(
      userId,
      {
        recordType: 'InitialAssessmentAction',
        recordId: submissionId,
        serviceUserId,
        submissionId,
        metadata: { list: true },
      },
      meta,
    );
    const rows = await this.prisma.initialAssessmentAction.findMany({
      where: { submissionId },
      orderBy: [{ status: 'asc' }, { dueDate: 'asc' }, { createdAt: 'asc' }],
      include: {
        assignedTo: { select: { id: true, email: true, firstName: true, lastName: true } },
      },
    });
    return { data: rows.map((r) => this.mapAction(r)) };
  }

  async createAction(
    actor: RequestUser,
    serviceUserId: string,
    submissionId: string,
    dto: CreateInitialAssessmentActionDto,
    meta?: RequestAuditMeta,
  ) {
    const userId = actor.id;
    await this.assertActorInScope(actor, serviceUserId);
    const submission = await this.getSubmissionOrThrow(serviceUserId, submissionId);
    const row = await this.prisma.initialAssessmentAction.create({
      data: {
        submissionId,
        serviceUserId,
        title: dto.title.trim(),
        actionType: dto.actionType,
        priority: dto.priority ?? InitialAssessmentActionPriority.MEDIUM,
        status: InitialAssessmentActionStatus.OPEN,
        dueDate: dto.dueDate ? new Date(dto.dueDate) : null,
        notes: dto.notes?.trim() ?? null,
        assignedToId: dto.assignedToId ?? null,
        autoGenerated: false,
        createdById: userId,
        updatedById: userId,
      },
      include: {
        assignedTo: { select: { id: true, email: true, firstName: true, lastName: true } },
      },
    });
    await this.logDataAccess(
      userId,
      {
        recordType: 'InitialAssessmentAction',
        recordId: row.id,
        serviceUserId,
        submissionId,
        templateId: submission.templateId,
      },
      meta,
    );
    return { data: this.mapAction(row) };
  }

  async updateAction(
    actor: RequestUser,
    serviceUserId: string,
    submissionId: string,
    actionId: string,
    dto: UpdateInitialAssessmentActionDto,
    meta?: RequestAuditMeta,
  ) {
    const userId = actor.id;
    await this.assertActorInScope(actor, serviceUserId);
    await this.getSubmissionOrThrow(serviceUserId, submissionId);
    const existing = await this.prisma.initialAssessmentAction.findFirst({
      where: { id: actionId, submissionId },
    });
    if (!existing) throw new NotFoundException('Initial assessment action not found');

    const row = await this.prisma.initialAssessmentAction.update({
      where: { id: actionId },
      data: {
        title: dto.title?.trim(),
        priority: dto.priority,
        status: dto.status,
        dueDate: dto.dueDate !== undefined ? (dto.dueDate ? new Date(dto.dueDate) : null) : undefined,
        notes: dto.notes !== undefined ? dto.notes?.trim() ?? null : undefined,
        assignedToId: dto.assignedToId !== undefined ? dto.assignedToId : undefined,
        updatedById: userId,
      },
      include: {
        assignedTo: { select: { id: true, email: true, firstName: true, lastName: true } },
      },
    });
    await this.logDataAccess(
      userId,
      {
        recordType: 'InitialAssessmentAction',
        recordId: row.id,
        serviceUserId,
        submissionId,
      },
      meta,
    );
    return { data: this.mapAction(row) };
  }

  async regenerateActions(
    actor: RequestUser,
    serviceUserId: string,
    submissionId: string,
    meta?: RequestAuditMeta,
  ) {
    const userId = actor.id;
    await this.assertActorInScope(actor, serviceUserId);
    const submission = await this.getSubmissionOrThrow(serviceUserId, submissionId);
    await this.prisma.$transaction(async (tx) => {
      await this.syncAutoActions(tx, {
        submissionId,
        serviceUserId,
        templateId: submission.templateId,
        metadata: submission.metadata,
        userId,
      });
    });
    return this.listActions(actor, serviceUserId, submissionId, meta);
  }

  private mapAttachment(row: {
    id: string;
    submissionId: string;
    serviceUserId: string;
    category: InitialAssessmentAttachmentCategory;
    label: string | null;
    sectionNumber: number | null;
    fileName: string;
    originalName: string;
    fileUrl: string;
    mimeType: string;
    fileSize: number;
    uploadedById: string;
    createdAt: Date;
    updatedAt: Date;
    uploadedBy?: { id: string; email: string; firstName: string | null; lastName: string | null };
  }) {
    return {
      id: row.id,
      submissionId: row.submissionId,
      serviceUserId: row.serviceUserId,
      category: row.category,
      label: row.label,
      sectionNumber: row.sectionNumber,
      fileName: row.fileName,
      originalName: row.originalName,
      fileUrl: row.fileUrl,
      mimeType: row.mimeType,
      fileSize: row.fileSize,
      uploadedById: row.uploadedById,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
      uploadedBy: row.uploadedBy
        ? {
            id: row.uploadedBy.id,
            email: row.uploadedBy.email,
            firstName: row.uploadedBy.firstName,
            lastName: row.uploadedBy.lastName,
          }
        : null,
    };
  }

  async listAttachments(
    actor: RequestUser,
    serviceUserId: string,
    submissionId: string,
    meta?: RequestAuditMeta,
  ) {
    const userId = actor.id;
    await this.assertActorInScope(actor, serviceUserId);
    await this.getSubmissionOrThrow(serviceUserId, submissionId);
    await this.logDataAccess(
      userId,
      {
        recordType: 'InitialAssessmentAttachment',
        recordId: submissionId,
        serviceUserId,
        submissionId,
        metadata: { list: true },
      },
      meta,
    );
    const rows = await this.prisma.initialAssessmentAttachment.findMany({
      where: { submissionId, deletedAt: null },
      orderBy: [{ createdAt: 'desc' }],
      include: {
        uploadedBy: { select: { id: true, email: true, firstName: true, lastName: true } },
      },
    });
    return { data: rows.map(r => this.mapAttachment(r)) };
  }

  async uploadAttachment(
    actor: RequestUser,
    serviceUserId: string,
    submissionId: string,
    dto: UploadInitialAssessmentAttachmentDto,
    file: Express.Multer.File,
    meta?: RequestAuditMeta,
  ) {
    const userId = actor.id;
    await this.assertActorInScope(actor, serviceUserId);
    const submission = await this.getSubmissionOrThrow(serviceUserId, submissionId);
    if (!EDITABLE_STATUSES.includes(submission.status)) {
      throw new ForbiddenException('Cannot add attachments to a submitted or reviewed assessment');
    }
    if (!file) throw new BadRequestException('File is required');

    const fileUrl = initialAssessmentFilePublicUrl(submissionId, file.filename);
    const row = await this.prisma.initialAssessmentAttachment.create({
      data: {
        submissionId,
        serviceUserId,
        category: dto.category,
        label: dto.label?.trim() ?? null,
        sectionNumber: dto.sectionNumber ?? null,
        fileName: file.filename,
        originalName: file.originalname,
        fileUrl,
        mimeType: file.mimetype,
        fileSize: file.size,
        uploadedById: userId,
      },
      include: {
        uploadedBy: { select: { id: true, email: true, firstName: true, lastName: true } },
      },
    });

    await this.audit.logAudit({
      userId,
      module: AuditModule.SERVICE_USER,
      action: AuditAction.INITIAL_ASSESSMENT_ATTACHMENT_UPLOADED,
      recordType: 'InitialAssessmentAttachment',
      recordId: row.id,
      newValues: auditSnapshot({
        id: row.id,
        category: row.category,
        originalName: row.originalName,
        mimeType: row.mimeType,
        fileSize: row.fileSize,
      }),
      metadata: { serviceUserId, submissionId, templateId: submission.templateId },
      ipAddress: meta?.ipAddress,
      userAgent: meta?.userAgent,
    });

    return { data: this.mapAttachment(row) };
  }

  async deleteAttachment(
    actor: RequestUser,
    serviceUserId: string,
    submissionId: string,
    attachmentId: string,
    meta?: RequestAuditMeta,
  ) {
    const userId = actor.id;
    await this.assertActorInScope(actor, serviceUserId);
    const submission = await this.getSubmissionOrThrow(serviceUserId, submissionId);
    if (!EDITABLE_STATUSES.includes(submission.status)) {
      throw new ForbiddenException('Cannot remove attachments from a submitted or reviewed assessment');
    }
    const existing = await this.prisma.initialAssessmentAttachment.findFirst({
      where: { id: attachmentId, submissionId, deletedAt: null },
    });
    if (!existing) throw new NotFoundException('Attachment not found');

    await this.prisma.initialAssessmentAttachment.update({
      where: { id: attachmentId },
      data: { deletedAt: new Date() },
    });

    await this.audit.logAudit({
      userId,
      module: AuditModule.SERVICE_USER,
      action: AuditAction.INITIAL_ASSESSMENT_ATTACHMENT_DELETED,
      recordType: 'InitialAssessmentAttachment',
      recordId: attachmentId,
      oldValues: auditSnapshot({
        id: existing.id,
        category: existing.category,
        originalName: existing.originalName,
      }),
      metadata: { serviceUserId, submissionId, templateId: submission.templateId },
      ipAddress: meta?.ipAddress,
      userAgent: meta?.userAgent,
    });

    return { message: 'Attachment removed' };
  }

  private mapRiskRecord(row: {
    id: string;
    submissionId: string;
    serviceUserId: string;
    riskType: string;
    description: string;
    likelihood: string;
    severity: string;
    riskLevel: string;
    controlMeasures: string | null;
    residualRisk: string | null;
    reviewDate: Date | null;
    status: string;
    sourceSectionNumber: number | null;
    sourceQuestionId: string | null;
    sourceQuestionText: string | null;
    responsiblePersonId: string | null;
    autoGenerated: boolean;
    createdAt: Date;
    updatedAt: Date;
    responsiblePerson?: { id: string; email: string; firstName: string | null; lastName: string | null } | null;
  }) {
    return {
      id: row.id,
      submissionId: row.submissionId,
      serviceUserId: row.serviceUserId,
      riskType: row.riskType,
      description: row.description,
      likelihood: row.likelihood,
      severity: row.severity,
      riskLevel: row.riskLevel,
      controlMeasures: row.controlMeasures,
      residualRisk: row.residualRisk,
      reviewDate: row.reviewDate?.toISOString() ?? null,
      status: row.status,
      sourceSectionNumber: row.sourceSectionNumber,
      sourceQuestionId: row.sourceQuestionId,
      sourceQuestionText: row.sourceQuestionText,
      responsiblePersonId: row.responsiblePersonId,
      autoGenerated: row.autoGenerated,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
      responsiblePerson: row.responsiblePerson
        ? {
            id: row.responsiblePerson.id,
            email: row.responsiblePerson.email,
            firstName: row.responsiblePerson.firstName,
            lastName: row.responsiblePerson.lastName,
          }
        : null,
    };
  }

  async listRiskRecords(
    actor: RequestUser,
    serviceUserId: string,
    submissionId: string,
    meta?: RequestAuditMeta,
  ) {
    const userId = actor.id;
    await this.assertActorInScope(actor, serviceUserId);
    await this.getSubmissionOrThrow(serviceUserId, submissionId);
    await this.logDataAccess(
      userId,
      {
        recordType: 'InitialAssessmentRiskRecord',
        recordId: submissionId,
        serviceUserId,
        submissionId,
        metadata: { list: true },
      },
      meta,
    );
    const rows = await this.prisma.initialAssessmentRiskRecord.findMany({
      where: { submissionId },
      orderBy: [{ riskLevel: 'desc' }, { reviewDate: 'asc' }, { createdAt: 'asc' }],
      include: {
        responsiblePerson: { select: { id: true, email: true, firstName: true, lastName: true } },
      },
    });
    return { data: rows.map((r) => this.mapRiskRecord(r)) };
  }

  async createRiskRecord(
    actor: RequestUser,
    serviceUserId: string,
    submissionId: string,
    dto: CreateInitialAssessmentRiskRecordDto,
    meta?: RequestAuditMeta,
  ) {
    const userId = actor.id;
    await this.assertActorInScope(actor, serviceUserId);
    const submission = await this.getSubmissionOrThrow(serviceUserId, submissionId);
    const riskLevel = calculateRiskLevel(dto.likelihood, dto.severity);
    const row = await this.prisma.initialAssessmentRiskRecord.create({
      data: {
        submissionId,
        serviceUserId,
        riskType: dto.riskType,
        description: dto.description.trim(),
        likelihood: dto.likelihood,
        severity: dto.severity,
        riskLevel,
        controlMeasures: dto.controlMeasures?.trim() ?? null,
        residualRisk: dto.residualRisk ?? null,
        // No date given: the organisation's review period for this risk level (Settings → Reviews & reminders).
        reviewDate: dto.reviewDate
          ? new Date(dto.reviewDate)
          : addDays(new Date(), reviewDaysFor(riskLevel, (await loadReviewSettings(this.prisma)).riskReviewDays)),
        responsiblePersonId: dto.responsiblePersonId ?? null,
        autoGenerated: false,
        status: InitialAssessmentRiskStatus.OPEN,
        createdById: userId,
        updatedById: userId,
      },
      include: {
        responsiblePerson: { select: { id: true, email: true, firstName: true, lastName: true } },
      },
    });
    await this.logDataAccess(
      userId,
      {
        recordType: 'InitialAssessmentRiskRecord',
        recordId: row.id,
        serviceUserId,
        submissionId,
        templateId: submission.templateId,
      },
      meta,
    );
    return { data: this.mapRiskRecord(row) };
  }

  async updateRiskRecord(
    actor: RequestUser,
    serviceUserId: string,
    submissionId: string,
    riskRecordId: string,
    dto: UpdateInitialAssessmentRiskRecordDto,
    meta?: RequestAuditMeta,
  ) {
    const userId = actor.id;
    await this.assertActorInScope(actor, serviceUserId);
    await this.getSubmissionOrThrow(serviceUserId, submissionId);
    const existing = await this.prisma.initialAssessmentRiskRecord.findFirst({
      where: { id: riskRecordId, submissionId },
    });
    if (!existing) throw new NotFoundException('Risk record not found');

    const likelihood = dto.likelihood ?? existing.likelihood;
    const severity = dto.severity ?? existing.severity;
    const riskLevel =
      dto.likelihood !== undefined || dto.severity !== undefined
        ? calculateRiskLevel(likelihood, severity)
        : existing.riskLevel;

    const row = await this.prisma.initialAssessmentRiskRecord.update({
      where: { id: riskRecordId },
      data: {
        riskType: dto.riskType,
        description: dto.description?.trim(),
        likelihood: dto.likelihood,
        severity: dto.severity,
        riskLevel,
        controlMeasures: dto.controlMeasures !== undefined ? dto.controlMeasures?.trim() ?? null : undefined,
        residualRisk: dto.residualRisk !== undefined ? dto.residualRisk : undefined,
        reviewDate:
          dto.reviewDate !== undefined ? (dto.reviewDate ? new Date(dto.reviewDate) : null) : undefined,
        status: dto.status,
        responsiblePersonId:
          dto.responsiblePersonId !== undefined ? dto.responsiblePersonId : undefined,
        updatedById: userId,
        // Setting a status is the authorised decision a superseded risk was waiting for.
        ...(dto.status !== undefined && existing.supersedeReviewRequired ? { supersedeReviewRequired: false } : {}),
      },
      include: {
        responsiblePerson: { select: { id: true, email: true, firstName: true, lastName: true } },
      },
    });
    const materialChange =
      row.riskLevel !== existing.riskLevel ||
      row.severity !== existing.severity ||
      row.status !== existing.status ||
      (row.controlMeasures ?? null) !== (existing.controlMeasures ?? null);
    if (materialChange) {
      // Care plans linked to this risk must re-check their controls.
      await this.prisma.carePlanRiskLink.updateMany({
        where: { riskRecordId: row.id },
        data: { status: 'REVIEW_REQUIRED', reviewReason: 'The risk record changed (level, severity, controls or status).' },
      });
    }
    await this.logDataAccess(
      userId,
      {
        recordType: 'InitialAssessmentRiskRecord',
        recordId: row.id,
        serviceUserId,
        submissionId,
      },
      meta,
    );
    return { data: this.mapRiskRecord(row) };
  }

  private resolvePublicAssetUrl(
    path: string | null | undefined,
    publicOrigin: string | null | undefined,
  ): string | null {
    const raw = path?.trim();
    if (!raw) return null;
    if (/^https?:\/\//i.test(raw)) return raw;
    if (!publicOrigin?.trim()) return null;
    const base = publicOrigin.replace(/\/$/, '');
    return `${base}${raw.startsWith('/') ? raw : `/${raw}`}`;
  }

  private async buildSubmissionExportData(
    userId: string,
    serviceUserId: string,
    submissionId: string,
    includeSecureFields: boolean,
    publicOrigin?: string | null,
    options?: { embedOrganisationLogo?: boolean },
  ): Promise<{ pdfData: InitialAssessmentPdfData; templateId: string }> {
    const submission = await this.getSubmissionOrThrow(serviceUserId, submissionId);
    const serviceUser = await this.ensureServiceUser(serviceUserId);
    // A finalised record must export exactly as it was answered, even if a question
    // was later retired from the template.
    const isFinalised = !EDITABLE_STATUSES.includes(submission.status);
    const questionWhere: Prisma.InitialAssessmentQuestionWhereInput = isFinalised
      ? {
          OR: [
            { isActive: true, deletedAt: null },
            { answers: { some: { submissionId } } },
          ],
        }
      : { isActive: true, deletedAt: null };

    const [sectionRows, answers, actions, risks, company, exporter] = await Promise.all([
      this.prisma.initialAssessmentSection.findMany({
        where: { templateId: submission.templateId, deletedAt: null },
        orderBy: { sectionNumber: 'asc' },
        select: {
          sectionNumber: true,
          title: true,
          questions: {
            where: questionWhere,
            orderBy: { sortOrder: 'asc' },
            select: {
              id: true,
              questionText: true,
              questionType: true,
              options: true,
              metadata: true,
              sortOrder: true,
            },
          },
        },
      }),
      this.prisma.initialAssessmentAnswer.findMany({ where: { submissionId } }),
      this.prisma.initialAssessmentAction.findMany({
        where: {
          submissionId,
          status: { in: ['OPEN', 'IN_PROGRESS'] as const },
        },
        orderBy: { dueDate: 'asc' },
        select: { title: true, priority: true, status: true, dueDate: true },
      }),
      this.prisma.initialAssessmentRiskRecord.findMany({
        where: { submissionId },
        orderBy: { createdAt: 'desc' },
        select: { description: true, riskLevel: true, riskType: true },
        take: 50,
      }),
      this.prisma.companyProfile.findFirst({
        select: {
          displayName: true,
          companyName: true,
          displayLogoUrl: true,
          companyLogoUrl: true,
        },
      }),
      this.prisma.user.findFirst({
        where: { id: userId, deletedAt: null },
        select: { firstName: true, lastName: true, email: true },
      }),
    ]);

    const signOffQuestions = sectionRows
      .filter((s) => s.sectionNumber === 14)
      .flatMap((s) => s.questions.map((q) => ({ id: q.id, questionText: q.questionText, metadata: q.metadata })));

    const submittedByName = submission.submittedBy
      ? [submission.submittedBy.firstName, submission.submittedBy.lastName].filter(Boolean).join(' ').trim() ||
        submission.submittedBy.email
      : null;
    const reviewedByName = submission.reviewedBy
      ? [submission.reviewedBy.firstName, submission.reviewedBy.lastName].filter(Boolean).join(' ').trim() ||
        submission.reviewedBy.email
      : null;
    const generatedByName = exporter
      ? [exporter.firstName, exporter.lastName].filter(Boolean).join(' ').trim() || exporter.email
      : null;

    const logoRelative = company?.displayLogoUrl ?? company?.companyLogoUrl;
    const organisationLogoUrl = options?.embedOrganisationLogo
      ? (await embedOrganisationLogoForExport(
          company?.displayLogoUrl,
          company?.companyLogoUrl,
        )) ?? this.resolvePublicAssetUrl(logoRelative, publicOrigin)
      : this.resolvePublicAssetUrl(logoRelative, publicOrigin);

    const pdfData = buildInitialAssessmentPdfData({
      organisationName: company?.displayName ?? company?.companyName ?? null,
      organisationLogoUrl,
      companyLegalName: company?.companyName ?? null,
      productBrandName: 'CareAdmin',
      serviceUser: {
        firstName: serviceUser.firstName,
        lastName: serviceUser.lastName,
        preferredName: serviceUser.preferredName,
        serviceUserNumber: serviceUser.serviceUserNumber,
        dateOfBirth: serviceUser.dateOfBirth,
      },
      template: submission.template,
      submission: {
        id: submission.id,
        status: submission.status,
        submittedAt: submission.submittedAt,
        reviewedAt: submission.reviewedAt,
        reviewNotes: submission.reviewNotes,
        metadata: submission.metadata,
      },
      submittedByName,
      reviewedByName,
      generatedByName,
      timeZone: await loadOperationalTimeZone(this.prisma),
      includeSecureFields,
      sectionRows: sectionRows.map((s) => ({
        sectionNumber: s.sectionNumber,
        title: s.title,
        questions: s.questions,
      })),
      answers,
      actions,
      risks,
      signOffQuestions,
    });

    return { pdfData, templateId: submission.templateId };
  }

  async exportSubmissionPdf(
    actor: RequestUser,
    serviceUserId: string,
    submissionId: string,
    includeSecureFields: boolean,
    meta?: RequestAuditMeta,
    publicOrigin?: string | null,
  ) {
    const userId = actor.id;
    await this.assertActorInScope(actor, serviceUserId);
    const { pdfData, templateId } = await this.buildSubmissionExportData(
      userId,
      serviceUserId,
      submissionId,
      includeSecureFields,
      publicOrigin,
      { embedOrganisationLogo: true },
    );

    const pdf = await buildInitialAssessmentPdf(pdfData);
    const filename = initialAssessmentPdfFilename(pdfData);

    await this.audit.logAudit({
      userId,
      module: AuditModule.SERVICE_USER,
      action: AuditAction.PDF_EXPORTED,
      recordType: 'InitialAssessmentSubmission',
      recordId: submissionId,
      metadata: {
        serviceUserId,
        submissionId,
        templateId,
        includeSecureFields,
        format: 'pdf',
      },
      ipAddress: meta?.ipAddress,
      userAgent: meta?.userAgent,
    });

    return { pdf, filename };
  }

  async exportSubmissionHtml(
    actor: RequestUser,
    serviceUserId: string,
    submissionId: string,
    includeSecureFields: boolean,
    meta?: RequestAuditMeta,
    publicOrigin?: string | null,
  ) {
    const userId = actor.id;
    await this.assertActorInScope(actor, serviceUserId);
    const { pdfData, templateId } = await this.buildSubmissionExportData(
      userId,
      serviceUserId,
      submissionId,
      includeSecureFields,
      publicOrigin,
      { embedOrganisationLogo: true },
    );

    const html = buildInitialAssessmentHtml(pdfData);
    const filename = initialAssessmentHtmlFilename(pdfData);

    await this.audit.logAudit({
      userId,
      module: AuditModule.SERVICE_USER,
      action: AuditAction.PDF_EXPORTED,
      recordType: 'InitialAssessmentSubmission',
      recordId: submissionId,
      metadata: {
        serviceUserId,
        submissionId,
        templateId,
        includeSecureFields,
        format: 'html',
      },
      ipAddress: meta?.ipAddress,
      userAgent: meta?.userAgent,
    });

    return { html, filename };
  }

  async regenerateRiskRecords(
    actor: RequestUser,
    serviceUserId: string,
    submissionId: string,
    meta?: RequestAuditMeta,
  ) {
    const userId = actor.id;
    await this.assertActorInScope(actor, serviceUserId);
    const submission = await this.getSubmissionOrThrow(serviceUserId, submissionId);
    await this.prisma.$transaction(async (tx) => {
      await this.syncAutoRiskRecords(tx, {
        submissionId,
        serviceUserId,
        templateId: submission.templateId,
        metadata: submission.metadata,
        userId,
      });
    });
    return this.listRiskRecords(actor, serviceUserId, submissionId, meta);
  }

  async reviewQueue(
    actor: RequestUser,
    query: InitialAssessmentReviewQueueQueryDto,
    meta?: RequestAuditMeta,
  ) {
    const userId = actor.id;
    const now = new Date();
    const overdueActionsOnly = query.overdueActionsOnly === true;
    // Branch scope (RP-38): the queue holds only people in the actor's branches (home or assignment),
    // narrowed to the requested branch when one is given; no branches = an empty queue.
    const locationIds = this.orgScope.resolveListLocationIds(this.orgScope.fromRequestUser(actor), query.locationId);
    const serviceUserWhere: Prisma.ServiceUserWhereInput = { deletedAt: null };
    if (locationIds) {
      serviceUserWhere.OR = locationIds.length
        ? [
            { locationId: { in: locationIds } },
            { assignments: { some: { deletedAt: null, locationId: { in: locationIds } } } },
          ]
        : [{ id: { in: [] } }];
    }

    const rows = await this.prisma.initialAssessmentSubmission.findMany({
      where: {
        deletedAt: null,
        serviceUser: serviceUserWhere,
        ...(overdueActionsOnly
          ? {
              actions: {
                some: {
                  status: { in: ['OPEN', 'IN_PROGRESS'] },
                  dueDate: { lte: now },
                },
              },
            }
          : {
              OR: [
                { status: PrismaStatus.SUBMITTED },
                {
                  actions: {
                    some: {
                      status: { in: ['OPEN', 'IN_PROGRESS'] },
                      dueDate: { lte: now },
                    },
                  },
                },
              ],
            }),
      },
      include: {
        serviceUser: {
          select: {
            id: true,
            firstName: true,
            lastName: true,
            preferredName: true,
            serviceUserNumber: true,
          },
        },
        submittedBy: { select: { id: true, firstName: true, lastName: true, email: true } },
        template: { select: { id: true, name: true, version: true } },
        _count: {
          select: {
            actions: { where: { status: { in: ['OPEN', 'IN_PROGRESS'] } } },
            riskRecords: { where: { status: 'OPEN' } },
          },
        },
      },
      orderBy: [{ submittedAt: 'asc' }, { updatedAt: 'asc' }],
      take: 200,
    });

    await this.audit.logAudit({
      userId,
      module: AuditModule.SERVICE_USER,
      action: AuditAction.INITIAL_ASSESSMENT_SUMMARY_VIEWED,
      recordType: 'InitialAssessmentReviewQueue',
      recordId: 'review-queue',
      metadata: {
        overdueActionsOnly,
        locationId: query.locationId ?? null,
        count: rows.length,
      },
      ipAddress: meta?.ipAddress,
      userAgent: meta?.userAgent,
    });

    return {
      data: {
        submissions: rows.map((row) => {
          const metaObj =
            typeof row.metadata === 'object' && row.metadata && !Array.isArray(row.metadata)
              ? (row.metadata as Record<string, unknown>)
              : {};
          const managerReviewRequired = metaObj.managerReviewRequired === true;
          const careActivationBlocked = metaObj.careActivationBlocked === true;
          const queueReasons = [
            row.status === PrismaStatus.SUBMITTED ? 'Awaiting manager review' : null,
            managerReviewRequired ? 'Manager review required' : null,
            careActivationBlocked ? 'Care activation blocked' : null,
            row._count.actions > 0 ? `${row._count.actions} open action(s)` : null,
            row._count.riskRecords > 0 ? `${row._count.riskRecords} open risk(s)` : null,
          ].filter(Boolean) as string[];

          const su = row.serviceUser;
          const serviceUserName = [su.preferredName, su.firstName, su.lastName]
            .filter(Boolean)
            .join(' ')
            .trim();

          return {
            id: row.id,
            serviceUserId: row.serviceUserId,
            serviceUserName: serviceUserName || 'Service user',
            serviceUserNumber: su.serviceUserNumber,
            status: row.status,
            submittedAt: row.submittedAt?.toISOString() ?? null,
            managerReviewRequired,
            openActionsCount: row._count.actions,
            openRiskCount: row._count.riskRecords,
            templateVersion: row.template.version,
            queueReasons,
          };
        }),
        total: rows.length,
      },
    };
  }

  async decideCarePlanRecommendation(
    actor: RequestUser,
    serviceUserId: string,
    submissionId: string,
    recommendationId: string,
    dto: { decision: CarePlanRecommendationDecision; reason?: string },
    meta?: RequestAuditMeta,
  ) {
    const userId = actor.id;
    await this.assertActorInScope(actor, serviceUserId);
    const submission = await this.getSubmissionOrThrow(serviceUserId, submissionId);
    if (submission.status !== PrismaStatus.REVIEWED) {
      throw new BadRequestException(
        'Care plan decisions are only allowed after manager review is complete',
      );
    }

    const recommendations = await this.carePlanRules.loadRecommendations(submissionId);
    // A recommendation may also be addressed by an id that was merged into it (aliasIds).
    const target = findCarePlanRecommendation(recommendations, recommendationId);
    if (!target) {
      throw new NotFoundException('Care plan recommendation not found');
    }
    const decisionId = target.id;

    // Early check for a clear error before any work; re-checked under lock in the transaction.
    const priorDecision = effectiveCarePlanDecision(target, readCarePlanDecisions(submission.metadata));
    const changeError = carePlanDecisionChangeError({
      prior: priorDecision,
      next: dto.decision,
      reason: dto.reason,
    });
    if (changeError) throw new BadRequestException(changeError);

    const catalogue = await this.prisma.carePathwayForm.findMany({
      where: { formType: CarePathwayFormType.CARE_PLAN, deletedAt: null, isActive: true },
      select: { id: true, name: true },
    });
    // A recommendation whose care plan form has since been deleted or deactivated is no longer valid.
    if (target.carePathwayFormId && !catalogue.some((f) => f.id === target.carePathwayFormId)) {
      throw new BadRequestException('The care plan form for this recommendation is no longer available');
    }

    let resolvedFormId = target.carePathwayFormId;
    let resolvedFormName = target.carePathwayFormName;
    let carePlanPrep: AcceptedCarePlanPrep | null = null;
    if (dto.decision === CarePlanRecommendationDecision.ACCEPTED) {
      const row = resolveCarePlanFormFromCatalogue(
        catalogue,
        target.carePlanArea,
        target.carePathwayFormName,
      );
      resolvedFormId = target.carePathwayFormId ?? row?.id;
      resolvedFormName = target.carePathwayFormName ?? row?.name;
      if (!resolvedFormId) {
        throw new BadRequestException(
          'No active care plan form matches this recommendation, so it cannot be accepted yet',
        );
      }
      carePlanPrep = await this.prepareAcceptedCarePlan({
        serviceUserId,
        submissionId,
        recommendationId: decisionId,
        carePathwayFormId: resolvedFormId,
      });
    }

    const decidedAt = new Date().toISOString();

    const { updated, carePlanLink } = await this.prisma.$transaction(async (tx) => {
      // Serialise decisions on this assessment, then re-check against the committed state so two
      // managers acting at once cannot both "accept" or overwrite each other's decision.
      await tx.$queryRaw`SELECT "id" FROM "service_users"."InitialAssessmentSubmission" WHERE "id" = ${submissionId}::uuid FOR UPDATE`;
      const current = await tx.initialAssessmentSubmission.findUniqueOrThrow({
        where: { id: submissionId },
        select: { status: true, metadata: true },
      });
      if (current.status !== PrismaStatus.REVIEWED) {
        throw new BadRequestException('Care plan decisions are only allowed after manager review is complete');
      }
      const currentMeta =
        typeof current.metadata === 'object' && current.metadata && !Array.isArray(current.metadata)
          ? (current.metadata as Record<string, unknown>)
          : {};
      const currentDecisions = readCarePlanDecisions(current.metadata);
      const prior = effectiveCarePlanDecision(target, currentDecisions);
      const concurrentError = carePlanDecisionChangeError({ prior, next: dto.decision, reason: dto.reason });
      if (concurrentError) throw new BadRequestException(concurrentError);

      const carePlanLink = carePlanPrep
        ? await this.linkAcceptedCarePlan(tx, { userId, serviceUserId, prep: carePlanPrep })
        : null;

      // A care plan linked by an earlier accept stays linked (for audit) when the decision changes.
      const keptInstanceId = carePlanLink?.instanceId ?? prior?.carePlanInstanceId;
      const nextDecision: StoredCarePlanDecision = {
        decision: dto.decision,
        // Required for decline/defer/corrections; optional note on accept.
        reason: dto.reason?.trim() || null,
        decidedAt,
        decidedById: userId,
        ...(dto.decision === CarePlanRecommendationDecision.ACCEPTED
          ? {
              carePathwayFormId: resolvedFormId,
              carePathwayFormName: resolvedFormName,
              title: target.title,
              carePlanArea: target.carePlanArea,
            }
          : {}),
        ...(keptInstanceId ? { carePlanInstanceId: keptInstanceId } : {}),
        ...(dto.decision !== CarePlanRecommendationDecision.ACCEPTED && prior?.decision === 'accepted' && keptInstanceId
          ? { linkedCarePlanReviewRequired: true }
          : {}),
      };

      let managerReviewRequired = currentMeta.managerReviewRequired === true;
      if (dto.decision === CarePlanRecommendationDecision.DECLINED) {
        const highRiskCount = await tx.initialAssessmentRiskRecord.count({
          where: {
            submissionId,
            status: 'OPEN',
            riskLevel: { in: ['HIGH'] },
          },
        });
        if (highRiskCount > 0) {
          managerReviewRequired = true;
        }
      }

      const row = await tx.initialAssessmentSubmission.update({
        where: { id: submissionId },
        data: {
          metadata: {
            ...currentMeta,
            managerReviewRequired,
            carePlanDecisions: { ...currentDecisions, [decisionId]: nextDecision },
          } as Prisma.InputJsonValue,
          updatedById: userId,
        },
        include: submissionInclude,
      });
      // Mirror the decision onto the stored recommendation (older assessments have none).
      await tx.initialAssessmentCarePlanRecommendation.updateMany({
        where: { submissionId, legacyRecommendationId: decisionId },
        data: {
          status: storedStatusForDecision(nextDecision),
          decisionReason: nextDecision.reason,
          decidedById: userId,
          decidedAt: new Date(decidedAt),
          ...(carePlanLink ? { carePlanInstanceId: carePlanLink.instanceId } : {}),
        },
      });
      await this.audit.logAudit({
        tx,
        userId,
        module: AuditModule.SERVICE_USER,
        action: AuditAction.INITIAL_ASSESSMENT_CARE_PLAN_DECISION,
        recordType: 'InitialAssessmentSubmission',
        recordId: submissionId,
        oldValues: {
          recommendationId: decisionId,
          status: prior?.decision ?? 'pending',
          reason: prior?.reason ?? null,
          decidedById: prior?.decidedById ?? null,
          decidedAt: prior?.decidedAt ?? null,
          carePlanInstanceId: prior?.carePlanInstanceId ?? null,
        },
        newValues: {
          recommendationId: decisionId,
          ...(decisionId !== recommendationId ? { requestedRecommendationId: recommendationId } : {}),
          carePlanArea: target.carePlanArea,
          carePathwayFormId: resolvedFormId ?? null,
          previousStatus: prior?.decision ?? 'pending',
          newStatus: dto.decision,
          decision: dto.decision,
          reason: nextDecision.reason,
          decidedById: userId,
          decidedAt,
          correction: prior?.decision === 'accepted' || prior?.decision === 'declined',
          carePlanInstanceId: keptInstanceId ?? null,
          ...(carePlanLink ? { carePlan: carePlanLink } : {}),
          ...(nextDecision.linkedCarePlanReviewRequired ? { linkedCarePlanReviewRequired: true } : {}),
        },
        metadata: { serviceUserId, submissionId, recommendationId: decisionId },
        ipAddress: meta?.ipAddress,
        userAgent: meta?.userAgent,
      });
      return { updated: row, carePlanLink };
    });

    const [merged] = await this.withLinkedCarePlans(
      serviceUserId,
      applyCarePlanDecisions([target], readCarePlanDecisions(updated.metadata)),
    );
    return {
      message: 'Care plan recommendation updated',
      data: {
        submission: this.mapSubmission(updated),
        recommendation: merged ?? null,
        ...(carePlanLink ? { carePlan: carePlanLink } : {}),
      },
    };
  }

  /**
   * Work done before an accept is committed (reads only): if the service user has no care plan for
   * the form yet, compose its first draft. Throws — so nothing is recorded — when compose fails.
   */
  private async prepareAcceptedCarePlan(input: {
    serviceUserId: string;
    submissionId: string;
    recommendationId: string;
    carePathwayFormId: string;
  }): Promise<AcceptedCarePlanPrep> {
    const form = await this.prisma.carePathwayForm.findFirst({
      where: {
        id: input.carePathwayFormId,
        formType: CarePathwayFormType.CARE_PLAN,
        deletedAt: null,
        isActive: true,
      },
      select: { id: true, name: true, reviewFrequencyMonths: true },
    });
    if (!form) {
      throw new BadRequestException('The care plan form for this recommendation is no longer available');
    }
    const existing = await this.prisma.serviceUserCarePlanInstance.findUnique({
      where: {
        serviceUserId_carePathwayFormId: {
          serviceUserId: input.serviceUserId,
          carePathwayFormId: form.id,
        },
      },
      select: { id: true },
    });
    if (existing) return { carePathwayFormId: form.id, draft: null };

    let compose: Awaited<ReturnType<CarePlanComposeService['compose']>>['data'];
    try {
      compose = (await this.carePlanCompose.compose(input.serviceUserId, form.id)).data;
    } catch (error) {
      this.logger.error(
        `Compose failed while accepting IA recommendation ${input.recommendationId} (submission ${input.submissionId})`,
        error instanceof Error ? error.stack : String(error),
      );
      throw new InternalServerErrorException(
        'Could not prepare the care plan draft. The decision was not saved — please try again.',
      );
    }
    return {
      carePathwayFormId: form.id,
      draft: buildAcceptedRecommendationDraft({
        compose,
        formName: form.name,
        reviewFrequencyMonths: form.reviewFrequencyMonths,
        submissionId: input.submissionId,
        recommendationId: input.recommendationId,
      }),
    };
  }

  /**
   * Inside the decision transaction: create the care plan instance (and its first draft) only when
   * none exists; otherwise link the existing one untouched. Insert-if-absent on the
   * (service user, form) unique key means concurrent accepts can never create two instances.
   */
  private async linkAcceptedCarePlan(
    tx: Prisma.TransactionClient,
    input: { userId: string; serviceUserId: string; prep: AcceptedCarePlanPrep },
  ): Promise<AcceptedCarePlanLink> {
    const { serviceUserId, prep, userId } = input;
    const inserted = await tx.serviceUserCarePlanInstance.createMany({
      data: [{ serviceUserId, carePathwayFormId: prep.carePathwayFormId, createdById: userId, updatedById: userId }],
      skipDuplicates: true,
    });
    const instance = await tx.serviceUserCarePlanInstance.findUniqueOrThrow({
      where: { serviceUserId_carePathwayFormId: { serviceUserId, carePathwayFormId: prep.carePathwayFormId } },
      select: { id: true, status: true, draft: { select: { id: true } } },
    });
    const created = inserted.count === 1;

    let prefilled: boolean | undefined;
    let prefillSkippedReason: string | undefined;
    let hasDraft = Boolean(instance.draft);
    if (created && prep.draft) {
      await tx.serviceUserCarePlanDraft.createMany({
        data: [
          {
            instanceId: instance.id,
            valuesJson: prep.draft.valuesJson,
            composedFromJson: prep.draft.composedFromJson,
            gapsJson: prep.draft.gapsJson,
            updatedById: userId,
          },
        ],
        skipDuplicates: true,
      });
      hasDraft = true;
      prefilled = prep.draft.prefilled;
      prefillSkippedReason = prep.draft.prefillSkippedReason;
      await this.audit.logAudit({
        tx,
        userId,
        module: AuditModule.CARE_PLAN,
        action: AuditAction.CARE_PLAN_DRAFT_SAVED,
        recordType: 'ServiceUserCarePlanInstance',
        recordId: instance.id,
        newValues: { carePathwayFormId: prep.carePathwayFormId, source: 'ia_recommendation_accept', prefilled },
        metadata: { serviceUserId, carePathwayFormId: prep.carePathwayFormId, instanceId: instance.id },
      });
    }

    return {
      instanceId: instance.id,
      carePathwayFormId: prep.carePathwayFormId,
      status: instance.status,
      hasDraft,
      action: created ? 'created' : 'linked',
      ...(prefilled !== undefined ? { prefilled } : {}),
      ...(prefillSkippedReason ? { prefillSkippedReason } : {}),
    };
  }

  /** Adds the linked care plan's current state (draft or published) to recommendations that have one. */
  private async withLinkedCarePlans<T extends { carePlanInstanceId?: string | null }>(
    serviceUserId: string,
    recommendations: T[],
  ): Promise<Array<T & { linkedCarePlan?: LinkedCarePlanSummary }>> {
    const ids = [...new Set(recommendations.map((r) => r.carePlanInstanceId).filter((id): id is string => !!id))];
    if (ids.length === 0) return recommendations;
    const instances = await this.prisma.serviceUserCarePlanInstance.findMany({
      where: { id: { in: ids }, serviceUserId },
      select: { id: true, carePathwayFormId: true, status: true, draft: { select: { id: true } } },
    });
    const byId = new Map(instances.map((i) => [i.id, i]));
    return recommendations.map((rec) => {
      const instance = rec.carePlanInstanceId ? byId.get(rec.carePlanInstanceId) : undefined;
      if (!instance) return rec;
      return {
        ...rec,
        linkedCarePlan: {
          instanceId: instance.id,
          carePathwayFormId: instance.carePathwayFormId,
          status: instance.status,
          hasDraft: Boolean(instance.draft),
        },
      };
    });
  }

  async exportCqcEvidence(
    actor: RequestUser,
    serviceUserId: string,
    submissionId: string,
    meta?: RequestAuditMeta,
  ) {
    const userId = actor.id;
    await this.assertActorInScope(actor, serviceUserId);
    const submission = await this.getSubmissionOrThrow(serviceUserId, submissionId);
    const serviceUser = await this.ensureServiceUser(serviceUserId);

    const [riskItems, triggerItems, openActions, openRisks, auditRows] = await Promise.all([
      this.getFlaggedAnswers(submissionId, 'risk'),
      this.getFlaggedAnswers(submissionId, 'carePlan'),
      this.prisma.initialAssessmentAction.findMany({
        where: { submissionId, status: { in: ['OPEN', 'IN_PROGRESS'] } },
        orderBy: [{ priority: 'desc' }, { dueDate: 'asc' }],
        take: 50,
      }),
      this.prisma.initialAssessmentRiskRecord.findMany({
        where: { submissionId, status: 'OPEN' },
        orderBy: [{ riskLevel: 'desc' }, { reviewDate: 'asc' }],
        take: 50,
      }),
      this.prisma.auditLog.findMany({
        where: {
          module: AuditModule.SERVICE_USER,
          OR: [
            { recordId: submissionId },
            { metadata: { path: ['submissionId'], equals: submissionId } },
          ],
        },
        orderBy: { createdAt: 'desc' },
        take: 30,
        select: {
          id: true,
          action: true,
          createdAt: true,
          userId: true,
          oldValues: true,
          newValues: true,
          metadata: true,
        },
      }),
    ]);

    const submissionMeta =
      typeof submission.metadata === 'object' && submission.metadata && !Array.isArray(submission.metadata)
        ? (submission.metadata as Record<string, unknown>)
        : {};
    const carePlanRecommendations = applyCarePlanDecisions(
      await this.carePlanRules.loadRecommendations(submissionId),
      readCarePlanDecisions(submission.metadata),
    );
    const clinical = parseStoredClinicalMetadata(submission.metadata);
    const waterlowTotal = waterlowScoreFromMetadata(submission.metadata);

    const pack = {
      format: 'initial-assessment-cqc-evidence-v1',
      generatedAt: new Date().toISOString(),
      serviceUser: {
        id: serviceUser.id,
        name: [serviceUser.preferredName, serviceUser.firstName, serviceUser.lastName]
          .filter(Boolean)
          .join(' ')
          .trim(),
        serviceUserNumber: serviceUser.serviceUserNumber,
        dateOfBirth: serviceUser.dateOfBirth?.toISOString().slice(0, 10) ?? null,
      },
      submission: {
        id: submission.id,
        status: submission.status,
        submittedAt: submission.submittedAt?.toISOString() ?? null,
        reviewedAt: submission.reviewedAt?.toISOString() ?? null,
        managerReviewRequired: submissionMeta.managerReviewRequired === true,
        careActivationBlocked: submissionMeta.careActivationBlocked === true,
        templateVersion: submission.template.version,
      },
      summary: {
        riskFlagCount: riskItems.length,
        carePlanTriggerCount: triggerItems.length,
        openActionsCount: openActions.length,
        openRiskCount: openRisks.length,
        waterlowScore: waterlowTotal > 0 ? waterlowTotal : null,
      },
      carePlanRecommendations,
      openActions: openActions.map((a) => ({
        id: a.id,
        title: a.title,
        actionType: a.actionType,
        priority: a.priority,
        status: a.status,
        dueDate: a.dueDate?.toISOString().slice(0, 10) ?? null,
      })),
      openRisks: openRisks.map((r) => ({
        id: r.id,
        riskType: r.riskType,
        description: r.description,
        riskLevel: r.riskLevel,
        reviewDate: r.reviewDate?.toISOString().slice(0, 10) ?? null,
      })),
      clinical: {
        vitals: clinical.vitals,
        falls: clinical.falls,
        waterlow: submissionMeta.waterlow ?? null,
      },
      auditExcerpt: auditRows.map((row) => ({
        id: row.id,
        action: row.action,
        at: row.createdAt.toISOString(),
        userId: row.userId,
        metadata: row.metadata,
      })),
    };

    await this.audit.logAudit({
      userId,
      module: AuditModule.SERVICE_USER,
      action: AuditAction.INITIAL_ASSESSMENT_CQC_EVIDENCE_EXPORTED,
      recordType: 'InitialAssessmentSubmission',
      recordId: submissionId,
      metadata: { serviceUserId, submissionId },
      ipAddress: meta?.ipAddress,
      userAgent: meta?.userAgent,
    });

    return { data: pack };
  }
}
