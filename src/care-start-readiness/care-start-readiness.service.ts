import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { AuditEventType, Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { AuditLogsService } from '../audit-logs/audit-logs.service';
import { AuditModule } from '../audit-logs/enums/audit-module.enum';
import { AuditAction } from '../audit-logs/enums/audit-action.enum';
import { auditSnapshot } from '../common/utils/audit-snapshot.util';
import type { RequestAuditMeta } from '../common/utils/request-audit-meta.util';
import type { RequestUser } from '../common/decorators/current-user.decorator';
import { OrgScopeService } from '../common/org-scope/org-scope.service';
import { operationalTodayIso } from '../common/utils/operational-day.util';
import {
  CARE_START_GATE_LABELS,
  parseCareStartReadinessPolicy,
  validateCareStartReadinessPolicyInput,
  type CareStartGateCode,
  type CareStartReadinessPolicy,
} from './care-start-readiness.policy';
import {
  blockingSummary,
  evaluateCareStartReadiness,
  notReadyMessage,
  rosterRefusalMessage,
  TERMINAL_SERVICE_USER_STATUS_CODES,
  NEVER_ROSTERED_STATUS_CODES,
  type CareStartReadinessInput,
  type CareStartReadinessResult,
} from './care-start-readiness.util';
import { personEnquiryOrder, pickPersonEnquiry } from '../crm/person-enquiry.util';
import { assessmentFormAvailable, assessmentFormNames, loadRecordGates, type CareStartAnswerTopic } from './care-start-record-checks';
import { DEFAULT_PRE_ASSESSMENT_FORMS } from '../organisation-general-settings/pre-assessment-settings.util';

type Db = Prisma.TransactionClient | PrismaService;

/** Legacy enquiry funding enum → billing funding type code. */
const ENQUIRY_FUNDING_TO_BILLING: Record<string, string | null> = {
  SELF_FUNDED: 'SELF_FUNDED',
  LOCAL_AUTHORITY: 'LOCAL_AUTHORITY',
  NHS_CHC: 'NHS',
  MIXED: 'MIXED',
  UNKNOWN: null,
};
/** Who commissioned a referral → the billing type that pays (a hospital referral says nothing about the payer). */
const COMMISSIONER_TO_BILLING: Record<string, string | null> = {
  LOCAL_AUTHORITY: 'LOCAL_AUTHORITY',
  NHS: 'NHS',
  PRIVATE: 'PRIVATE',
  HOSPITAL: null,
};

/**
 * Who is expected to pay before any funding line exists: the person's funding type, else the source
 * enquiry's funding type (lookup, then the legacy field), else who commissioned the referral.
 */
function expectedPayerOf(
  personCode: string | null,
  enquiry: { enquiryType: string | null; fundingType: string | null; fundingTypeId: string | null } | null,
  billingCodeOf: Map<string, string | null>,
): CareStartReadinessInput['expectedPayer'] {
  if (personCode) return { code: personCode, source: 'PERSON' };
  if (!enquiry) return null;
  const enquiryCode =
    (enquiry.fundingTypeId ? billingCodeOf.get(enquiry.fundingTypeId) : null) ??
    (enquiry.fundingType ? ENQUIRY_FUNDING_TO_BILLING[enquiry.fundingType] : null) ??
    null;
  if (enquiryCode) return { code: enquiryCode, source: 'ENQUIRY_FUNDING' };
  const commissioned = enquiry.enquiryType ? COMMISSIONER_TO_BILLING[enquiry.enquiryType] : null;
  return commissioned ? { code: commissioned, source: 'REFERRAL_COMMISSIONER' } : null;
}

export const CARE_START_OVERRIDE_PERMISSION = 'service_users.care_start.override';

export type CareStartContext = 'ACTIVATION' | 'VISIT_PLAN_ACTIVATION' | 'SCHEDULING' | 'CONVERSION';

/** What a caller sends to override unmet hard gates. */
export type CareStartOverrideRequest = { reason?: string | null } | null | undefined;

/**
 * RP-12: the one care-start readiness model. Every route that starts care (makes a person Active,
 * activates a care package, puts visits on the rota, converts an enquiry) asks this service, so the
 * rules cannot drift between modules. It reuses `evaluateCareActivation` (assessment),
 * `assessFundingBillingReadiness` (funding) and the charge-card resolution order (charge card).
 */
@Injectable()
export class CareStartReadinessService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditLogsService,
    private readonly orgScope: OrgScopeService,
  ) {}

  /* ─── policy ─────────────────────────────────────────────────────────── */

  async policy(db: Db = this.prisma): Promise<CareStartReadinessPolicy> {
    const row = await db.organisationGeneralSettings.findFirst({ select: { careStartReadinessPolicy: true } });
    return parseCareStartReadinessPolicy(row?.careStartReadinessPolicy ?? {});
  }

  private async timezone(db: Db): Promise<string | undefined> {
    const row = await db.organisationGeneralSettings.findFirst({ select: { timezone: true } });
    return row?.timezone || undefined;
  }

  async getPolicy() {
    const [policy, formNames] = await Promise.all([this.policy(), assessmentFormNames(this.prisma)]);
    return {
      data: {
        ...policy,
        labels: CARE_START_GATE_LABELS,
        /** SET-2: pre-assessment forms nobody can complete yet (no such form is set up), so they are never required. */
        unavailableForms: DEFAULT_PRE_ASSESSMENT_FORMS.filter((f) => !assessmentFormAvailable(f, formNames)).map((f) => f.key),
      },
    };
  }

  async updatePolicy(actor: RequestUser, input: Partial<CareStartReadinessPolicy>, meta?: RequestAuditMeta) {
    const errors = validateCareStartReadinessPolicyInput(input);
    if (errors.length) throw new BadRequestException(errors.join('; '));
    return this.prisma.$transaction(async (tx) => {
      const row = await tx.organisationGeneralSettings.findFirst({ select: { id: true, careStartReadinessPolicy: true } });
      if (!row) throw new NotFoundException('Organisation settings not found');
      const before = parseCareStartReadinessPolicy(row.careStartReadinessPolicy);
      // Only the fields sent change (the validated DTO carries the others as undefined).
      const sent = Object.fromEntries(Object.entries(input).filter(([, v]) => v !== undefined));
      const next = parseCareStartReadinessPolicy({
        ...before,
        ...sent,
        gates: { ...before.gates, ...(input.gates ?? {}) },
      });
      await tx.organisationGeneralSettings.update({
        where: { id: row.id },
        data: { careStartReadinessPolicy: next as unknown as Prisma.InputJsonValue },
      });
      await this.audit.logAudit({
        tx,
        userId: actor.id,
        module: AuditModule.SETTINGS,
        action: AuditAction.CARE_START_READINESS_POLICY_UPDATED,
        eventType: AuditEventType.UPDATE,
        recordType: 'OrganisationGeneralSettings',
        recordId: row.id,
        description: 'Care start readiness policy changed',
        oldValues: auditSnapshot(before as unknown as Record<string, unknown>),
        newValues: auditSnapshot(next as unknown as Record<string, unknown>),
        ipAddress: meta?.ipAddress ?? undefined,
        userAgent: meta?.userAgent ?? undefined,
      });
      return { message: 'Care start readiness policy saved', data: { ...next, labels: CARE_START_GATE_LABELS } };
    });
  }

  /* ─── evaluation ─────────────────────────────────────────────────────── */

  /** Today in the organisation's timezone, as a UTC midnight date. */
  async today(db: Db = this.prisma): Promise<Date> {
    return new Date(`${operationalTodayIso(new Date(), await this.timezone(db))}T00:00:00Z`);
  }

  /**
   * Evaluates several people at once (bulk rota). `at` is the day care starts: by default the later
   * of today and the person's service start date.
   */
  async evaluateMany(
    db: Db,
    serviceUserIds: string[],
    opts: { at?: Date; policy?: CareStartReadinessPolicy } = {},
  ): Promise<Map<string, CareStartReadinessResult>> {
    const ids = [...new Set(serviceUserIds)];
    const out = new Map<string, CareStartReadinessResult>();
    if (!ids.length) return out;
    const policy = opts.policy ?? (await this.policy(db));
    const today = await this.today(db);
    const now = new Date();

    const [recordGates, people, assessments, fundings, cards, carePlans, enquiries, overrides] = await Promise.all([
      loadRecordGates(db, ids),
      db.serviceUser.findMany({
        where: { id: { in: ids }, deletedAt: null },
        select: {
          id: true,
          firstName: true,
          lastName: true,
          preferredName: true,
          locationId: true,
          careLevel: true,
          defaultChargeCardId: true,
          serviceStartDate: true,
          createdAt: true,
          careAgreementRecordedAt: true,
          careAgreementReference: true,
          status: { select: { code: true, name: true } },
          fundingType: { select: { billingFundingType: { select: { code: true } } } },
        },
      }),
      db.initialAssessmentSubmission.findMany({
        where: { serviceUserId: { in: ids }, deletedAt: null, status: { notIn: ['ARCHIVED', 'CANCELLED'] } },
        orderBy: { updatedAt: 'desc' },
        distinct: ['serviceUserId'],
        select: { id: true, serviceUserId: true, status: true, metadata: true },
      }),
      db.serviceUserFunding.findMany({
        where: { serviceUserId: { in: ids }, deletedAt: null },
        select: {
          id: true,
          serviceUserId: true,
          status: true,
          isActive: true,
          isPrimary: true,
          startDate: true,
          endDate: true,
          funderId: true,
          defaultChargeCardId: true,
          packageName: true,
          purchaseOrderNumber: true,
          purchaseOrderExpiresAt: true,
          billingContactName: true,
          fundingType: { select: { code: true } },
          funder: {
            select: { name: true, defaultChargeCardId: true, contactName: true, email: true, privateClientServiceUserId: true },
          },
        },
      }),
      db.chargeCard.findMany({ where: { deletedAt: null, status: 'ACTIVE' } }),
      db.serviceUserCarePlanInstance.findMany({
        where: { serviceUserId: { in: ids } },
        select: {
          serviceUserId: true,
          status: true,
          lifecycleStatus: true,
          publishedVersions: { where: { supersededAt: null }, select: { id: true }, take: 1 },
        },
      }),
      db.enquiry.findMany({
        where: { convertedServiceUserId: { in: ids }, deletedAt: null },
        orderBy: personEnquiryOrder,
        select: {
          stage: true,
          convertedServiceUserId: true,
          enquiryType: true,
          fundingType: true,
          fundingTypeId: true,
          quotations: {
            select: { versions: { where: { status: 'ACCEPTED' }, select: { agreementReceivedAt: true } } },
          },
        },
      }),
      db.careStartReadinessOverride.findMany({
        where: { serviceUserId: { in: ids }, revokedAt: null, expiresAt: { gt: now } },
        orderBy: { createdAt: 'desc' },
      }),
    ]);

    // The enquiry's funding type comes from the shared lookup (its billing type), as on the quote (RP-19).
    const enquiryFundingTypeIds = [...new Set(enquiries.map((e) => e.fundingTypeId).filter((x): x is string => !!x))];
    const enquiryFundingTypes = enquiryFundingTypeIds.length
      ? await db.serviceUserFundingType.findMany({
          where: { id: { in: enquiryFundingTypeIds } },
          select: { id: true, billingFundingType: { select: { code: true } } },
        })
      : [];
    const billingCodeOf = new Map(enquiryFundingTypes.map((t) => [t.id, t.billingFundingType?.code ?? null]));

    for (const su of people) {
      const start = su.serviceStartDate && su.serviceStartDate > today ? su.serviceStartDate : today;
      const quoteAgreementAt =
        enquiries
          .filter((e) => e.convertedServiceUserId === su.id)
          .flatMap((e) => e.quotations.flatMap((q) => q.versions.map((v) => v.agreementReceivedAt)))
          .filter((d): d is Date => d != null)
          .sort((a, b) => b.getTime() - a.getTime())[0] ?? null;
      const plans = carePlans.filter((p) => p.serviceUserId === su.id);
      // A4: a person can have several enquiries; the open one, else the latest.
      const sourceEnquiry = pickPersonEnquiry(enquiries, su.id);
      const assessment = assessments.find((a) => a.serviceUserId === su.id) ?? null;
      const input: CareStartReadinessInput = {
        serviceUserId: su.id,
        personName: `${su.firstName ?? ''} ${su.lastName ?? ''}`.trim() || su.preferredName || null,
        statusCode: su.status?.code ?? null,
        statusName: su.status?.name ?? null,
        locationId: su.locationId,
        careLevel: su.careLevel,
        serviceUserDefaultChargeCardId: su.defaultChargeCardId,
        serviceUserFundingTypeCode: su.fundingType?.billingFundingType?.code ?? null,
        expectedPayer: expectedPayerOf(su.fundingType?.billingFundingType?.code ?? null, sourceEnquiry, billingCodeOf),
        assessment: assessment ? { id: assessment.id, status: assessment.status, metadata: assessment.metadata } : null,
        fundingLines: fundings
          .filter((f) => f.serviceUserId === su.id)
          .map((f) => ({ ...f, fundingTypeCode: f.fundingType?.code ?? null })),
        chargeCards: cards,
        carePlans: {
          current: plans.filter((p) => p.status === 'PUBLISHED' && p.lifecycleStatus === 'ACTIVE' && p.publishedVersions.length).length,
          drafts: plans.filter((p) => p.status === 'DRAFT').length,
        },
        agreement: { quoteAgreementAt, recordedAt: su.careAgreementRecordedAt, reference: su.careAgreementReference },
        overrides: overrides.filter((o) => o.serviceUserId === su.id),
        recordGates: recordGates.get(su.id),
        at: opts.at ?? start,
        establishedBeforePolicy:
          policy.enforceFrom != null &&
          (su.serviceStartDate ?? su.createdAt).getTime() < new Date(`${policy.enforceFrom}T00:00:00Z`).getTime(),
      };
      out.set(su.id, evaluateCareStartReadiness(input, policy, now));
    }
    return out;
  }

  async evaluate(db: Db, serviceUserId: string, opts: { at?: Date; policy?: CareStartReadinessPolicy } = {}) {
    const r = (await this.evaluateMany(db, [serviceUserId], opts)).get(serviceUserId);
    if (!r) throw new NotFoundException('Service user not found');
    return r;
  }

  /** GET /service-users/:id/care-start-readiness (branch-checked by the route and here). */
  async getForServiceUser(actor: RequestUser, serviceUserId: string) {
    await this.orgScope.assertServiceUserInScope(this.orgScope.fromRequestUser(actor), serviceUserId);
    const [result, policy] = await Promise.all([this.evaluate(this.prisma, serviceUserId), this.policy()]);
    return {
      data: {
        ...result,
        canOverride: actor.permissions?.includes(CARE_START_OVERRIDE_PERMISSION) ?? false,
        overrideReasonMinLength: policy.overrideReasonMinLength,
        overrideValidDays: policy.overrideValidDays,
      },
    };
  }

  /* ─── enforcement ────────────────────────────────────────────────────── */

  /** Row lock on the person, so two status changes (or a change and an activation) queue. */
  async lockServiceUser(tx: Prisma.TransactionClient, serviceUserId: string) {
    const rows = await tx.$queryRaw<Array<{ id: string; statusCode: string | null }>>`
      SELECT su."id", st."code" AS "statusCode"
      FROM "service_users"."ServiceUser" su
      LEFT JOIN "service_users"."ServiceUserStatus" st ON st."id" = su."statusId"
      WHERE su."id" = ${serviceUserId}::uuid AND su."deletedAt" IS NULL
      FOR UPDATE OF su`;
    if (!rows.length) throw new NotFoundException('Service user not found');
    return rows[0];
  }

  /**
   * The one rule for a person's status change (RP-12), for every route that changes it: leaving
   * Discharged only through re-admission, never Active from Deceased or Discharged, and Active only
   * when care-start readiness is met (or overridden). Call inside the transaction, before writing.
   */
  async guardStatusChange(
    tx: Prisma.TransactionClient,
    actor: RequestUser,
    serviceUserId: string,
    opts: { fromCode: string | null; toStatusId: string | null; override?: CareStartOverrideRequest; meta?: RequestAuditMeta; isNew?: boolean },
  ): Promise<CareStartReadinessResult | null> {
    const to = opts.toStatusId
      ? await tx.serviceUserStatus.findUnique({ where: { id: opts.toStatusId }, select: { code: true, name: true } })
      : null;
    if (opts.toStatusId && !to) throw new BadRequestException('Unknown status');
    const toCode = to?.code ?? null;
    if (!opts.isNew && toCode === opts.fromCode) return null;
    if (opts.fromCode === 'DISCHARGED' && !CareStartReadinessService.isTerminalStatus(toCode)) {
      throw new ConflictException({
        code: 'CARE_START_TERMINAL_STATUS',
        message: 'This person was discharged. Re-admit them (with a reason) to start a new admission.',
      });
    }
    if (CareStartReadinessService.isTerminalStatus(opts.fromCode) && toCode === 'ACTIVE') {
      throw new ConflictException({
        code: 'CARE_START_TERMINAL_STATUS',
        message: 'A deceased or discharged person cannot be made active.',
      });
    }
    if (toCode !== 'ACTIVE') return null;
    return this.assertCanStartCare(tx, actor, serviceUserId, { context: 'ACTIVATION', override: opts.override, meta: opts.meta });
  }

  private notReady(result: CareStartReadinessResult, context: CareStartContext, extra: Record<string, unknown> = {}) {
    return new ConflictException({
      code: 'CARE_START_NOT_READY',
      message: notReadyMessage(result, context),
      readiness: result,
      ...extra,
    });
  }

  /**
   * A person is about to start care (made Active, care package activated, enquiry converted). Call
   * inside the transaction that does it, after locking the person's row. A Deceased or Discharged
   * person is refused whatever the policy; unmet hard gates are refused unless the actor holds the
   * override permission and gives a reason, which is recorded (override row + audit) in `tx`.
   */
  async assertCanStartCare(
    tx: Prisma.TransactionClient,
    actor: RequestUser,
    serviceUserId: string,
    opts: { context: CareStartContext; override?: CareStartOverrideRequest; at?: Date; meta?: RequestAuditMeta },
  ): Promise<CareStartReadinessResult> {
    const policy = await this.policy(tx);
    const result = await this.evaluate(tx, serviceUserId, { at: opts.at, policy });
    if (result.terminal) {
      throw new ConflictException({
        code: 'CARE_START_TERMINAL_STATUS',
        message: `${result.status.name ?? 'This person'} cannot be made active from this status. Re-admit them first (Service user › Status › Re-admit).`,
        readiness: result,
      });
    }
    if (result.ready) return result;
    const reason = opts.override?.reason?.trim();
    if (!reason) throw this.notReady(result, opts.context, { canOverride: actor.permissions?.includes(CARE_START_OVERRIDE_PERMISSION) ?? false });
    return this.recordOverride(tx, actor, result, reason, policy, opts.context, opts.meta);
  }

  /** Records a manager override of the result's blocking gates and returns the result as overridden. */
  private async recordOverride(
    tx: Prisma.TransactionClient,
    actor: RequestUser,
    result: CareStartReadinessResult,
    reason: string,
    policy: CareStartReadinessPolicy,
    context: CareStartContext,
    meta?: RequestAuditMeta,
  ): Promise<CareStartReadinessResult> {
    if (!actor.permissions?.includes(CARE_START_OVERRIDE_PERMISSION)) {
      throw new ForbiddenException('Only a manager with the care-start override permission can start care before these checks are met');
    }
    if (reason.length < policy.overrideReasonMinLength) {
      throw new BadRequestException(`Give a reason of at least ${policy.overrideReasonMinLength} characters for starting care before these checks are met`);
    }
    const gates = [...result.blocking];
    const expiresAt = new Date(Date.now() + policy.overrideValidDays * 86_400_000);
    const row = await tx.careStartReadinessOverride.create({
      data: { serviceUserId: result.serviceUserId, gates, reason, context, createdById: actor.id, expiresAt },
    });
    await this.audit.logAudit({
      tx,
      userId: actor.id,
      module: AuditModule.SERVICE_USER,
      action: AuditAction.CARE_START_READINESS_OVERRIDDEN,
      eventType: AuditEventType.UPDATE,
      recordType: 'ServiceUser',
      recordId: result.serviceUserId,
      description: `Care start allowed before readiness checks were met (${gates.map((g) => CARE_START_GATE_LABELS[g]).join('; ')})`,
      newValues: auditSnapshot({ overrideId: row.id, gates, context, expiresAt: expiresAt.toISOString() }),
      metadata: { reason, unmet: blockingSummary(result) },
      ipAddress: meta?.ipAddress ?? undefined,
      userAgent: meta?.userAgent ?? undefined,
    });
    const override = { id: row.id, reason, createdById: actor.id, createdAt: row.createdAt.toISOString(), expiresAt: expiresAt.toISOString() };
    return {
      ...result,
      gates: result.gates.map((g) => (gates.includes(g.code) ? { ...g, override } : g)),
      blocking: [],
      ready: true,
    };
  }

  /**
   * Whether people may be put on the rota: their status allows it (never Pre-admission, Deceased,
   * Discharged or Inactive) and no hard gate is unmet without an override. Returns the reasons per
   * person (empty = may be rostered). A person Active since before the policy took effect keeps their
   * visits; their unmet gates come back in `rosterWarnings` instead.
   */
  async rosterBlockers(db: Db, serviceUserIds: string[]): Promise<Map<string, string[]>> {
    return (await this.rosterCheck(db, serviceUserIds)).blockers;
  }

  async rosterCheck(db: Db, serviceUserIds: string[]) {
    const results = await this.evaluateMany(db, serviceUserIds);
    const blockers = new Map<string, string[]>();
    const warnings = new Map<string, string[]>();
    for (const id of new Set(serviceUserIds)) {
      const r = results.get(id);
      if (!r) {
        blockers.set(id, ['Service user not found']);
        continue;
      }
      const reasons: string[] = [];
      if (!r.rosterableStatus) reasons.push(`${r.status.name ?? 'This status'} people are not put on the rota`);
      const gaps = blockingSummary(r);
      if (r.establishedBeforePolicy) warnings.set(id, gaps.map((g) => `${g} (care started before the readiness policy)`));
      else reasons.push(...gaps);
      blockers.set(id, reasons);
    }
    return { blockers, warnings };
  }

  /** Throws 409 when the person may not be put on the rota (scheduling create paths). */
  async assertCanRoster(db: Db, serviceUserId: string): Promise<void> {
    const reasons = (await this.rosterBlockers(db, [serviceUserId])).get(serviceUserId) ?? [];
    if (reasons.length) {
      throw new ConflictException({
        code: 'CARE_START_NOT_READY',
        message: rosterRefusalMessage(reasons),
        reasons,
      });
    }
  }

  /** Statuses used by callers that only need the status rule (no gates). */
  static isTerminalStatus(code: string | null | undefined) {
    return code != null && TERMINAL_SERVICE_USER_STATUS_CODES.has(code);
  }

  static isNeverRosteredStatus(code: string | null | undefined) {
    return code != null && NEVER_ROSTERED_STATUS_CODES.has(code);
  }

  /* ─── person-level records ───────────────────────────────────────────── */

  /** Records (or clears) the signed care agreement for a private client. */
  async recordAgreement(
    actor: RequestUser,
    serviceUserId: string,
    dto: { signedOn?: string | null; reference?: string | null; clear?: boolean },
    meta?: RequestAuditMeta,
  ) {
    await this.orgScope.assertServiceUserInScope(this.orgScope.fromRequestUser(actor), serviceUserId);
    const signedOn = dto.clear ? null : dto.signedOn ? new Date(dto.signedOn) : new Date();
    if (signedOn && Number.isNaN(signedOn.getTime())) throw new BadRequestException('Invalid date');
    if (signedOn && signedOn.getTime() > Date.now() + 86_400_000) throw new BadRequestException('The agreement cannot be signed in the future');
    return this.prisma.$transaction(async (tx) => {
      const before = await tx.serviceUser.findFirst({
        where: { id: serviceUserId, deletedAt: null },
        select: { careAgreementRecordedAt: true, careAgreementReference: true },
      });
      if (!before) throw new NotFoundException('Service user not found');
      await tx.serviceUser.update({
        where: { id: serviceUserId },
        data: {
          careAgreementRecordedAt: signedOn,
          careAgreementRecordedById: signedOn ? actor.id : null,
          careAgreementReference: signedOn ? dto.reference?.trim() || null : null,
          updatedById: actor.id,
        },
      });
      await this.audit.logAudit({
        tx,
        userId: actor.id,
        module: AuditModule.SERVICE_USER,
        action: AuditAction.SERVICE_USER_CARE_AGREEMENT_RECORDED,
        eventType: AuditEventType.UPDATE,
        recordType: 'ServiceUser',
        recordId: serviceUserId,
        description: signedOn ? 'Signed care agreement recorded' : 'Care agreement record cleared',
        oldValues: auditSnapshot({ careAgreementRecordedAt: before.careAgreementRecordedAt, careAgreementReference: before.careAgreementReference }),
        newValues: auditSnapshot({ careAgreementRecordedAt: signedOn, careAgreementReference: dto.reference ?? null }),
        ipAddress: meta?.ipAddress ?? undefined,
        userAgent: meta?.userAgent ?? undefined,
      });
      return { message: signedOn ? 'Care agreement recorded' : 'Care agreement cleared', data: { serviceUserId } };
    });
  }

  /**
   * SET-2: records a yes / no answer a care-start check asks for: takes medicines (only "no" can be recorded; a
   * person who takes medicines has a medicine list), subject to the Mental Health Act, restraint agreed. Answers
   * are added, never changed, so the history stays; the newest one counts.
   */
  async recordAnswer(
    actor: RequestUser,
    serviceUserId: string,
    dto: { topic: CareStartAnswerTopic; answer: boolean; details?: string | null },
    meta?: RequestAuditMeta,
  ) {
    await this.orgScope.assertServiceUserInScope(this.orgScope.fromRequestUser(actor), serviceUserId);
    const details = dto.details?.trim() || null;
    if (dto.topic === 'MEDICINES' && dto.answer) throw new BadRequestException('Add their medicines to the medicine list instead');
    if (dto.answer && !details) throw new BadRequestException('Say what applies and who agreed it');
    return this.prisma.$transaction(async (tx) => {
      const person = await tx.serviceUser.findFirst({ where: { id: serviceUserId, deletedAt: null }, select: { id: true } });
      if (!person) throw new NotFoundException('Service user not found');
      if (dto.topic === 'MEDICINES') {
        const taking = await tx.serviceUserMedication.count({
          where: { serviceUserId, deletedAt: null, status: { in: ['ACTIVE', 'PAUSED'] } },
        });
        if (taking) throw new ConflictException('This person has current medicines on their list');
      }
      const row = await tx.serviceUserCareStartAnswer.create({
        data: { serviceUserId, topic: dto.topic, answer: dto.answer, details, recordedById: actor.id },
      });
      await this.audit.logAudit({
        tx,
        userId: actor.id,
        module: AuditModule.SERVICE_USER,
        action: AuditAction.CARE_START_ANSWER_RECORDED,
        eventType: AuditEventType.CREATE,
        recordType: 'ServiceUser',
        recordId: serviceUserId,
        description: 'Care start record added',
        newValues: auditSnapshot({ topic: dto.topic, answer: dto.answer, details }),
        ipAddress: meta?.ipAddress ?? undefined,
        userAgent: meta?.userAgent ?? undefined,
      });
      return { message: 'Recorded', data: { id: row.id, serviceUserId } };
    });
  }

  /** Revokes an override early (the gate applies again at once). */
  async revokeOverride(actor: RequestUser, serviceUserId: string, overrideId: string, reason: string, meta?: RequestAuditMeta) {
    await this.orgScope.assertServiceUserInScope(this.orgScope.fromRequestUser(actor), serviceUserId);
    if (!actor.permissions?.includes(CARE_START_OVERRIDE_PERMISSION)) {
      throw new ForbiddenException('Only a manager with the care-start override permission can revoke an override');
    }
    const why = reason?.trim();
    if (!why || why.length < 10) throw new BadRequestException('Give a reason of at least 10 characters');
    return this.prisma.$transaction(async (tx) => {
      const done = await tx.careStartReadinessOverride.updateMany({
        where: { id: overrideId, serviceUserId, revokedAt: null },
        data: { revokedAt: new Date(), revokedById: actor.id, revokeReason: why },
      });
      if (!done.count) throw new ConflictException('This override is not in force (already revoked or not found)');
      await this.audit.logAudit({
        tx,
        userId: actor.id,
        module: AuditModule.SERVICE_USER,
        action: AuditAction.CARE_START_READINESS_OVERRIDE_REVOKED,
        eventType: AuditEventType.UPDATE,
        recordType: 'ServiceUser',
        recordId: serviceUserId,
        description: 'Care start override revoked',
        newValues: auditSnapshot({ overrideId }),
        metadata: { reason: why },
        ipAddress: meta?.ipAddress ?? undefined,
        userAgent: meta?.userAgent ?? undefined,
      });
      return { message: 'Override revoked', data: { overrideId } };
    });
  }
}

export type { CareStartGateCode };
