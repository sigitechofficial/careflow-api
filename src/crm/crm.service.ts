import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import {
  AuditEventType,
  EnquiryKind,
  EnquiryLostReason,
  EnquiryQuotePayerType,
  EnquiryStage,
  Prisma,
} from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { yearInTimeZone } from '../common/utils/uk-date-label.util';
import { loadOperationalTimeZone } from '../visit-tasks/visit-task-window.util';
import { auditSnapshot } from '../common/utils/audit-snapshot.util';
import type { RequestAuditMeta } from '../common/utils/request-audit-meta.util';
import type { RequestUser } from '../common/decorators/current-user.decorator';
import { OrgScopeService, andWhereFragment } from '../common/org-scope/org-scope.service';
import { AuditLogsService } from '../audit-logs/audit-logs.service';
import { AuditModule } from '../audit-logs/enums/audit-module.enum';
import { AuditAction } from '../audit-logs/enums/audit-action.enum';
import { CreateEnquiryDto } from './dto/create-enquiry.dto';
import { UpdateEnquiryDto } from './dto/update-enquiry.dto';
import { MoveEnquiryDto } from './dto/move-enquiry.dto';
import { EnquiryNoteDto } from './dto/note-enquiry.dto';
import { ListEnquiriesQueryDto } from './dto/list-enquiries-query.dto';
import { EnquiryDuplicatesQueryDto } from './dto/duplicates-query.dto';
import { InitialAssessmentsService } from '../initial-assessments/initial-assessments.service';
import { QuoteBillingCarryOverService } from '../billing/quote-billing-carry-over.service';
import { EnquiryStageService } from './enquiry-stage.service';
import { OnboardingService } from '../care-start-readiness/onboarding.service';
import { EnquiryAssessmentBookingService } from './enquiry-assessment-booking.service';
import { enqueueConversionSideEffect } from './conversion-side-effects.util';
import { ORGANISATION_FUNDERS } from '../funders/funder-scope.util';
import { syncServiceUserActiveFlag } from '../service-users/service-user-active-flag.util';
import {
  assertNoServiceUserDuplicate,
  DUPLICATE_REASON_LABEL,
  findServiceUserDuplicates,
  normaliseNhsNumber,
} from '../service-users/service-user-duplicates.util';
import {
  CareStartReadinessService,
  type CareStartOverrideRequest,
} from '../care-start-readiness/care-start-readiness.service';
import { openEnquiryWhere } from './person-enquiry.util';
import { findOpenEnquiryMatches, formatDayInZone, openEnquiryNotice } from './open-enquiry-match.util';

type EventRow = Prisma.EnquiryEventGetPayload<object>;
type EnquiryRow = Prisma.EnquiryGetPayload<{ include: { events: true } }>;
type AnyEnquiryRow = EnquiryRow | Prisma.EnquiryGetPayload<object>;

/** RoleTask.sourceType for "please convert this enquiry" (RP-05). */
export const ENQUIRY_CONVERSION_TASK = 'ENQUIRY_CONVERSION_REQUEST';

export const LOST_REASON_LABELS: Record<EnquiryLostReason, string> = {
  PRICE: 'Price / cost',
  CHOSE_ANOTHER_PROVIDER: 'Chose another provider',
  NO_CAPACITY: 'We had no capacity',
  OUT_OF_AREA: 'Outside our area',
  NEEDS_NOT_MET: 'We could not meet the care needs',
  MOVED_TO_CARE_HOME: 'Moved to a care home',
  NO_LONGER_NEEDED: 'Care no longer needed',
  DECEASED: 'Person passed away',
  NO_RESPONSE: 'No response from enquirer',
  FUNDING_DECLINED: 'Funding declined',
  OTHER: 'Other',
  MERGED: 'Merged into another enquiry',
};

/** Date and time in the organisation's zone (RC17). */
function orgDateTime(timeZone: string): Intl.DateTimeFormatOptions {
  return { dateStyle: 'medium', timeStyle: 'short', timeZone };
}

function mapEvent(row: EventRow) {
  return {
    id: row.id,
    action: row.action,
    note: row.note,
    userId: row.userId,
    at: row.at.toISOString(),
  };
}

type NameMaps = {
  users?: Map<string, string | null>;
  funding?: Map<string, string>;
  locations?: Map<string, string>;
  carePlans?: Map<string, string>;
  /** Latest initial assessment of the linked service user, by service user id. */
  assessments?: Map<string, { id: string; status: string; updatedAt: string }>;
  /** The linked person's status, by service user id. */
  people?: Map<string, { id: string; statusCode: string | null; statusName: string | null }>;
};

function mapEnquiry(row: AnyEnquiryRow, maps: NameMaps = {}) {
  const events = 'events' in row && Array.isArray(row.events) ? row.events : [];
  const user = (id: string | null) => (id ? (maps.users?.get(id) ?? null) : null);
  return {
    id: row.id,
    referenceNumber: row.referenceNumber,
    stage: row.stage,
    kind: row.kind,
    referringOrganisation: row.referringOrganisation,
    referrerRole: row.referrerRole,
    referralReference: row.referralReference,
    referralDate: row.referralDate?.toISOString() ?? null,
    firstName: row.firstName,
    lastName: row.lastName,
    dateOfBirth: row.dateOfBirth?.toISOString() ?? null,
    contactName: row.contactName,
    contactRelationship: row.contactRelationship,
    contactPhone: row.contactPhone,
    contactEmail: row.contactEmail,
    source: row.source,
    sourceDetail: row.sourceDetail,
    enquiryType: row.enquiryType,
    urgency: row.urgency,
    needs: row.needs,
    carePlanFormIds: row.carePlanFormIds,
    // A care plan removed since keeps its id but has no name; it is left out of the list.
    carePlans: row.carePlanFormIds
      .filter(id => maps.carePlans?.has(id))
      .map(id => ({ id, name: maps.carePlans!.get(id)! })),
    ownerId: row.ownerId,
    ownerName: user(row.ownerId),
    locationId: row.locationId,
    locationName: row.locationId ? (maps.locations?.get(row.locationId) ?? null) : null,
    receivedVia: row.receivedVia,
    sentAt: row.sentAt?.toISOString() ?? null,
    receivedAt: row.receivedAt?.toISOString() ?? null,
    addressLine: row.addressLine,
    postcode: row.postcode,
    nhsNumber: row.nhsNumber ?? null,
    latitude: row.latitude == null ? null : Number(row.latitude),
    longitude: row.longitude == null ? null : Number(row.longitude),
    fundingType: row.fundingType,
    fundingTypeId: row.fundingTypeId,
    fundingTypeName: row.fundingTypeId ? (maps.funding?.get(row.fundingTypeId) ?? null) : null,
    funderName: row.funderName,
    hoursPerWeek: row.hoursPerWeek,
    visitsPerDay: row.visitsPerDay,
    requestedStartDate: row.requestedStartDate?.toISOString() ?? null,
    nextFollowUpAt: row.nextFollowUpAt?.toISOString() ?? null,
    nextAction: row.nextAction,
    assessmentAt: row.assessmentAt?.toISOString() ?? null,
    assessorId: row.assessorId,
    assessorName: user(row.assessorId),
    assessmentLocation: row.assessmentLocation,
    // RP-35: exact pounds and pence (a string such as "540.00"), not a float.
    quoteWeeklyAmount: row.quoteWeeklyAmount == null ? null : row.quoteWeeklyAmount.toFixed(2),
    quoteHourlyRate: row.quoteHourlyRate == null ? null : row.quoteHourlyRate.toFixed(2),
    quoteSentAt: row.quoteSentAt?.toISOString() ?? null,
    quoteNotes: row.quoteNotes,
    lostReasonCode: row.lostReasonCode,
    lostReason: row.lostReason,
    /** A4b: set when this enquiry was merged into another (closed as LOST / MERGED). */
    mergedIntoEnquiryId: row.mergedIntoEnquiryId ?? null,
    mergedAt: row.mergedAt?.toISOString() ?? null,
    convertedServiceUserId: row.convertedServiceUserId,
    /** RP-05/RP-10: the converted person's status (so the UI never infers it from the stage). */
    convertedServiceUser: row.convertedServiceUserId ? (maps.people?.get(row.convertedServiceUserId) ?? null) : null,
    commissioning: row.commissioningReference
      ? {
          reference: row.commissioningReference,
          commissionedBy: row.commissionedBy,
          confirmedOn: row.commissioningConfirmedOn?.toISOString() ?? null,
          note: row.commissioningNote,
          recordedAt: row.commissioningRecordedAt?.toISOString() ?? null,
        }
      : null,
    initialAssessment: row.convertedServiceUserId
      ? (maps.assessments?.get(row.convertedServiceUserId) ?? null)
      : null,
    recordedById: row.recordedById,
    recordedByName: user(row.recordedById),
    stageChangedAt: row.stageChangedAt.toISOString(),
    /** RP-09: what happened at the booked assessment visit. */
    assessmentOutcome: row.assessmentOutcome ?? null,
    assessmentOutcomeAt: row.assessmentOutcomeAt?.toISOString() ?? null,
    assessmentOutcomeNote: row.assessmentOutcomeNote ?? null,
    /** RP-06: the enquiry's one accepted quote version (the agreement conversion and billing use). */
    acceptedQuotationVersionId: row.acceptedQuotationVersionId ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    events: [...events].sort((a, b) => a.at.getTime() - b.at.getTime()).map(mapEvent),
  };
}

/** Quote payer type for a funder's funding type: council, NHS, the person themselves, or other. */
export function payerTypeForFundingType(code: string | null | undefined): EnquiryQuotePayerType {
  switch (code) {
    case 'LOCAL_AUTHORITY':
      return EnquiryQuotePayerType.LOCAL_AUTHORITY;
    case 'NHS':
      return EnquiryQuotePayerType.NHS;
    case 'PRIVATE':
    case 'SELF_FUNDED':
      return EnquiryQuotePayerType.PRIVATE_CLIENT;
    default:
      return EnquiryQuotePayerType.OTHER;
  }
}

const digitsOnly = (v: string | null | undefined) => (v ?? '').replace(/\D/g, '');

/** RP-10: funding types paid by the person or family: converted from an accepted quote, never a commissioning confirmation. */
const SELF_FUNDED_CODES: ReadonlySet<string> = new Set(['PRIVATE', 'SELF_FUNDED', 'FAMILY_FUNDED']);

/** RP-56: relationships that make a contact a professional, never family / next of kin. */
const PROFESSIONAL_RELATIONSHIP_CODES: ReadonlySet<string> = new Set(['GP', 'SOCIAL_WORKER']);
/** Relationships that make someone family (or legally acting for the person) for next of kin. */
const FAMILY_RELATIONSHIP_CODES: ReadonlySet<string> = new Set([
  'MOTHER', 'FATHER', 'SON', 'DAUGHTER', 'BROTHER', 'SISTER', 'HUSBAND', 'WIFE', 'PARTNER',
  'NEXT_OF_KIN', 'POWER_OF_ATTORNEY', 'GUARDIAN', 'FRIEND',
]);

@Injectable()
export class CrmService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditLogsService,
    private readonly orgScope: OrgScopeService,
    private readonly initialAssessments: InitialAssessmentsService,
    private readonly quoteBilling: QuoteBillingCarryOverService,
    private readonly careStart: CareStartReadinessService,
    @Optional() private readonly onboarding?: OnboardingService,
    @Optional()
    private readonly assessmentBooking?: EnquiryAssessmentBookingService,
  ) {
    this.stages = new EnquiryStageService(audit);
  }

  /** RP-05: the only writer of an enquiry's stage (shared with quotations and referral automation). */
  readonly stages: EnquiryStageService;

  private parseDate(value: string | null | undefined): Date | null | undefined {
    if (value === undefined) return undefined;
    if (value === null || value === '') return null;
    const d = new Date(value);
    if (Number.isNaN(d.getTime())) throw new BadRequestException('Invalid date');
    return d;
  }

  /* ─── scoping ───────────────────────────────────────────────────────── */

  /**
   * Rows the actor may see. Branch-restricted users see their branches' enquiries plus the ones
   * they recorded; company-wide users see all (optionally narrowed to the header branch).
   */
  scopeWhere(actor: RequestUser, requestedLocationId?: string): Prisma.EnquiryWhereInput {
    const scope = this.orgScope.fromRequestUser(actor);
    const ids = this.orgScope.resolveListLocationIds(scope, requestedLocationId);
    const where: Prisma.EnquiryWhereInput = { deletedAt: null };
    if (!ids) return where;
    // One definition of enquiry scope, shared with the route guard (OrgScopeService.enquiryScopeWhere).
    andWhereFragment(where, this.orgScope.enquiryScopeWhere({ ...scope, userId: actor.id }, ids));
    return where;
  }

  /** The enquiry if the actor may see it (used by quotations too). */
  async getInScope(actor: RequestUser, id: string, tx: Prisma.TransactionClient = this.prisma) {
    const row = await tx.enquiry.findFirst({ where: { ...this.scopeWhere(actor), id } });
    if (!row) throw new NotFoundException('Enquiry not found');
    return row;
  }

  /**
   * RP-11: claim the enquiry before deciding anything about its person. Takes the row lock, then reads
   * the enquiry (in scope) as committed after any conversion that held the lock first, so two
   * conversions of one enquiry run one after the other and the second sees the first's person.
   */
  async lockInScope(actor: RequestUser, id: string, tx: Prisma.TransactionClient) {
    await tx.$queryRaw`SELECT "id" FROM "service_users"."Enquiry" WHERE "id" = ${id}::uuid AND "deletedAt" IS NULL FOR UPDATE`;
    return this.getInScope(actor, id, tx);
  }

  /**
   * RP-11: Idempotency-Key replay for the conversion endpoints. Call inside the transaction, after
   * `lockInScope`: a key already used for this enquiry and action returns the first response; a key
   * used for something else is refused. Returns a `save` to store the response once the work is done
   * (in the same transaction, so a failed conversion leaves no key behind).
   */
  async idempotent<T>(
    tx: Prisma.TransactionClient,
    actor: RequestUser,
    enquiryId: string,
    action: string,
    key: string | null | undefined,
    work: () => Promise<T>,
  ): Promise<T> {
    const k = key?.trim();
    if (!k) return work();
    if (k.length > 128) throw new BadRequestException('Idempotency-Key is at most 128 characters');
    const seen = await tx.enquiryConversionRequest.findUnique({ where: { idempotencyKey: k } });
    if (seen) {
      if (seen.enquiryId !== enquiryId || seen.action !== action) {
        throw new ConflictException('This Idempotency-Key was already used for a different request');
      }
      return seen.response as T;
    }
    const result = await work();
    const serviceUserId = (result as { serviceUserId?: string; data?: { serviceUserId?: string } })?.serviceUserId
      ?? (result as { data?: { serviceUserId?: string } })?.data?.serviceUserId
      ?? null;
    await tx.enquiryConversionRequest.create({
      data: {
        idempotencyKey: k,
        enquiryId,
        actorId: actor.id,
        action,
        serviceUserId,
        response: JSON.parse(JSON.stringify(result ?? null)) as Prisma.InputJsonValue,
      },
    });
    return result;
  }

  /** Validate a requested branch; default to the actor's only branch when none is given. */
  private resolveLocationId(actor: RequestUser, requested: string | null | undefined): string | null | undefined {
    const scope = this.orgScope.fromRequestUser(actor);
    if (requested) {
      this.orgScope.assertLocationAccess(scope, requested);
      return requested;
    }
    if (requested === undefined && scope.locationIds?.length === 1) return scope.locationIds[0];
    return requested;
  }

  /* ─── name resolution ───────────────────────────────────────────────── */

  private async userNames(ids: Array<string | null | undefined>) {
    const unique = [...new Set(ids.filter((v): v is string => !!v))];
    if (unique.length === 0) return new Map<string, string | null>();
    const users = await this.prisma.user.findMany({
      where: { id: { in: unique } },
      select: { id: true, firstName: true, lastName: true },
    });
    return new Map(
      users.map(u => [u.id, [u.firstName, u.lastName].filter(Boolean).join(' ').trim() || null]),
    );
  }

  private async fundingNames(ids: Array<string | null | undefined>) {
    const unique = [...new Set(ids.filter((v): v is string => !!v))];
    if (unique.length === 0) return new Map<string, string>();
    const rows = await this.prisma.serviceUserFundingType.findMany({
      where: { id: { in: unique } },
      select: { id: true, name: true },
    });
    return new Map(rows.map(r => [r.id, r.name]));
  }

  /**
   * C7: funding routes paid by the person or family (billing type in SELF_FUNDED_CODES). Their
   * enquiries convert from an accepted quote only, never a commissioner's reference.
   */
  private async selfFundedRoutes(ids: Array<string | null | undefined>) {
    const unique = [...new Set(ids.filter((v): v is string => !!v))];
    if (unique.length === 0) return new Set<string>();
    const rows = await this.prisma.serviceUserFundingType.findMany({
      where: {
        id: { in: unique },
        billingFundingType: { code: { in: [...SELF_FUNDED_CODES] } },
      },
      select: { id: true },
    });
    return new Set(rows.map((r) => r.id));
  }

  private async carePlanNames(ids: string[]) {
    const unique = [...new Set(ids)];
    if (unique.length === 0) return new Map<string, string>();
    const rows = await this.prisma.carePathwayForm.findMany({
      where: { id: { in: unique } },
      select: { id: true, name: true },
    });
    return new Map(rows.map(r => [r.id, r.name]));
  }

  private async locationNames(ids: Array<string | null | undefined>) {
    const unique = [...new Set(ids.filter((v): v is string => !!v))];
    if (unique.length === 0) return new Map<string, string>();
    const rows = await this.prisma.location.findMany({
      where: { id: { in: unique } },
      select: { id: true, name: true },
    });
    return new Map(rows.map(r => [r.id, r.name]));
  }

  private async latestAssessments(ids: Array<string | null | undefined>) {
    const unique = [...new Set(ids.filter((v): v is string => !!v))];
    if (unique.length === 0) return new Map<string, { id: string; status: string; updatedAt: string }>();
    const rows = await this.prisma.initialAssessmentSubmission.findMany({
      where: {
        serviceUserId: { in: unique },
        deletedAt: null,
        status: { notIn: ['ARCHIVED', 'CANCELLED'] },
      },
      orderBy: { updatedAt: 'desc' },
      distinct: ['serviceUserId'],
      select: { id: true, serviceUserId: true, status: true, updatedAt: true },
    });
    return new Map(
      rows.map(r => [r.serviceUserId, { id: r.id, status: r.status, updatedAt: r.updatedAt.toISOString() }]),
    );
  }

  /** Map rows to API shape with user / funding / branch names resolved. */
  private async present<T extends AnyEnquiryRow>(rows: T[]) {
    const [
      users,
      funding,
      locations,
      carePlans,
      assessments,
      attachments,
      people,
      selfFunded,
    ] = await Promise.all([
      this.userNames(rows.flatMap(r => [r.recordedById, r.ownerId, r.assessorId])),
      this.fundingNames(rows.map(r => r.fundingTypeId)),
      this.locationNames(rows.map(r => r.locationId)),
      this.carePlanNames(rows.flatMap(r => r.carePlanFormIds)),
      this.latestAssessments(rows.map(r => r.convertedServiceUserId)),
      this.attachmentCounts(rows.map(r => r.id)),
      this.personStatuses(rows.map(r => r.convertedServiceUserId)),
      this.selfFundedRoutes(rows.map((r) => r.fundingTypeId)),
    ]);
    // RP-16: the onboarding stage of each converted person (shown on Won cards), from the readiness model.
    const won = rows.filter(r => r.stage === EnquiryStage.WON && r.convertedServiceUserId).map(r => r.convertedServiceUserId as string);
    const onboarding = this.onboarding && won.length ? await this.onboarding.forPeople(this.prisma, won) : new Map();
    return rows.map(r => {
      const o = r.convertedServiceUserId ? onboarding.get(r.convertedServiceUserId) : undefined;
      return {
        ...mapEnquiry(r, { users, funding, locations, carePlans, assessments, people }),
        attachmentCount: attachments.get(r.id) ?? 0,
        // C7: the same rule convert() enforces: a self- or family-funded enquiry is won from an
        // accepted quote, so the commissioner's reference route is not offered for it.
        commissioningAllowed: !(
          r.fundingTypeId && selfFunded.has(r.fundingTypeId)
        ),
        onboarding: o ? { stage: o.stage, stageLabel: o.stageLabel, complete: o.complete, blocker: o.blockers[0] ?? null, daysInStage: o.daysInStage } : null,
      };
    });
  }

  private async personStatuses(ids: Array<string | null | undefined>) {
    const unique = [...new Set(ids.filter((v): v is string => !!v))];
    if (!unique.length) return new Map<string, { id: string; statusCode: string | null; statusName: string | null }>();
    const rows = await this.prisma.serviceUser.findMany({
      where: { id: { in: unique } },
      select: { id: true, status: { select: { code: true, name: true } } },
    });
    return new Map(rows.map(r => [r.id, { id: r.id, statusCode: r.status?.code ?? null, statusName: r.status?.name ?? null }]));
  }

  /** Files that came in with each enquiry's referral emails (only those kept in storage). */
  private async attachmentCounts(enquiryIds: string[]) {
    const counts = new Map<string, number>();
    if (!enquiryIds.length) return counts;
    const emails = await this.prisma.referralEmail.findMany({
      where: { enquiryId: { in: enquiryIds } },
      select: { enquiryId: true, attachments: true },
    });
    for (const m of emails) {
      const files = Array.isArray(m.attachments) ? (m.attachments as Array<{ storedName?: string | null }>) : [];
      const kept = files.filter(f => f && typeof f === 'object' && f.storedName).length;
      if (m.enquiryId && kept) counts.set(m.enquiryId, (counts.get(m.enquiryId) ?? 0) + kept);
    }
    return counts;
  }

  /* ─── reads ─────────────────────────────────────────────────────────── */

  /** Active funders (Settings → Funders) for a quote's "who pays", with the quote payer type of each. */
  async funders() {
    const rows = await this.prisma.funder.findMany({
      // Organisation funders only (a private payer account belongs to one person's record).
      where: { isActive: true, deletedAt: null, ...ORGANISATION_FUNDERS },
      orderBy: { name: 'asc' },
      select: { id: true, name: true, fundingType: { select: { code: true, name: true } } },
    });
    return {
      data: rows.map(r => ({
        id: r.id,
        name: r.name,
        fundingTypeName: r.fundingType?.name ?? null,
        payerType: payerTypeForFundingType(r.fundingType?.code),
      })),
    };
  }

  async fundingTypes() {
    const rows = await this.prisma.serviceUserFundingType.findMany({
      where: { isActive: true },
      orderBy: { name: 'asc' },
      select: { id: true, name: true, code: true },
    });
    return { data: rows };
  }

  /** Published, active care plan forms (Settings → Care pathway), for the care needs list. */
  async carePlans() {
    const rows = await this.prisma.carePathwayForm.findMany({
      // C8: only care plan forms marked as a care need (Form builder › "Offered as a care need on
      // enquiries"), so review and other non-care-need forms are not offered.
      where: {
        formType: 'CARE_PLAN',
        offeredAsCareNeed: true,
        status: 'PUBLISHED',
        isActive: true,
        deletedAt: null,
      },
      orderBy: { name: 'asc' },
      select: { id: true, name: true },
    });
    return { data: rows };
  }

  /** Active office users that an enquiry can be assigned to. */
  async owners() {
    const users = await this.prisma.user.findMany({
      where: { deletedAt: null, isActive: true, userRoles: { some: {} } },
      select: { id: true, firstName: true, lastName: true, email: true },
      orderBy: [{ firstName: 'asc' }, { lastName: 'asc' }],
    });
    return {
      data: users.map(u => ({
        id: u.id,
        name: [u.firstName, u.lastName].filter(Boolean).join(' ').trim() || u.email,
      })),
    };
  }

  async list(actor: RequestUser, query: ListEnquiriesQueryDto) {
    const where = this.scopeWhere(actor, query.locationId);
    andWhereFragment(where, {
      ...(query.stage ? { stage: query.stage } : {}),
      ...(query.kind ? { kind: query.kind } : {}),
      ...(query.source ? { source: query.source } : {}),
      ...(query.ownerId ? { ownerId: query.ownerId } : {}),
    });
    const search = query.search?.trim();
    if (search) {
      const contains = { contains: search, mode: 'insensitive' as const };
      andWhereFragment(where, {
        OR: [
          { referenceNumber: contains },
          { firstName: contains },
          { lastName: contains },
          { contactName: contains },
          { contactEmail: contains },
          { contactPhone: contains },
          { postcode: contains },
          { referringOrganisation: contains },
          { referralReference: contains },
        ],
      });
    }
    const rows = await this.prisma.enquiry.findMany({ where, orderBy: { createdAt: 'desc' } });
    return { data: await this.present(rows) };
  }

  async summary(actor: RequestUser, locationId?: string) {
    const rows = await this.prisma.enquiry.findMany({
      where: this.scopeWhere(actor, locationId),
      select: { stage: true, nextFollowUpAt: true, lostReasonCode: true },
    });
    const now = Date.now();
    const byStage: Record<string, number> = {};
    const lostByReason: Record<string, number> = {};
    let followUpsDue = 0;
    // A4b: an enquiry merged into another is not a loss; it is counted apart and left out of the win rate.
    let merged = 0;
    for (const r of rows) {
      byStage[r.stage] = (byStage[r.stage] ?? 0) + 1;
      const open = r.stage !== EnquiryStage.WON && r.stage !== EnquiryStage.LOST;
      if (open && r.nextFollowUpAt && r.nextFollowUpAt.getTime() <= now) followUpsDue++;
      if (r.stage === EnquiryStage.LOST && r.lostReasonCode === EnquiryLostReason.MERGED) {
        merged++;
        byStage[r.stage]--;
        continue;
      }
      if (r.stage === EnquiryStage.LOST) {
        const key = r.lostReasonCode ?? 'UNSPECIFIED';
        lostByReason[key] = (lostByReason[key] ?? 0) + 1;
      }
    }
    const won = byStage[EnquiryStage.WON] ?? 0;
    const lost = byStage[EnquiryStage.LOST] ?? 0;
    const decided = won + lost;
    return {
      data: {
        total: rows.length - merged,
        open: rows.length - merged - decided,
        won,
        lost,
        merged,
        winRate: decided ? Math.round((won / decided) * 100) : 0,
        followUpsDue,
        byStage,
        lostByReason,
      },
    };
  }

  async getById(actor: RequestUser, id: string) {
    const row = await this.prisma.enquiry.findFirst({
      where: { ...this.scopeWhere(actor), id },
      include: { events: true },
    });
    if (!row) throw new NotFoundException('Enquiry not found');
    const [data] = await this.present([row]);
    return { data };
  }

  /**
   * Possible duplicates of a person: same first + last name (case-insensitive) with a matching or
   * missing date of birth, or the same phone number. Searches enquiries and service users in scope.
   */
  async duplicates(actor: RequestUser, q: EnquiryDuplicatesQueryDto) {
    const first = q.firstName?.trim();
    const last = q.lastName?.trim();
    const phone = digitsOnly(q.phone);
    const dob = this.parseDate(q.dateOfBirth) ?? null;
    const hasName = Boolean(first && last);
    const hasPhone = phone.length >= 7;
    const nhs = normaliseNhsNumber(q.nhsNumber);
    if (!hasName && !hasPhone && !nhs) return { data: { enquiries: [], serviceUsers: [] } };

    const sameDay = (a: Date | null, b: Date | null) =>
      !a || !b || a.toISOString().slice(0, 10) === b.toISOString().slice(0, 10);
    const nameFilter = hasName
      ? {
          firstName: { equals: first!, mode: Prisma.QueryMode.insensitive },
          lastName: { equals: last!, mode: Prisma.QueryMode.insensitive },
        }
      : undefined;
    const phoneTail = phone.slice(-7);

    // Enquiries
    const enquiryWhere = this.scopeWhere(actor);
    if (q.excludeId) andWhereFragment(enquiryWhere, { id: { not: q.excludeId } });
    andWhereFragment(enquiryWhere, {
      OR: [
        ...(nameFilter ? [nameFilter] : []),
        ...(hasPhone ? [{ contactPhone: { contains: phoneTail } }] : []),
        ...(nhs ? [{ nhsNumber: nhs }] : []),
      ],
    });
    const enquiryRows = await this.prisma.enquiry.findMany({
      where: enquiryWhere,
      select: { id: true, referenceNumber: true, firstName: true, lastName: true, stage: true, dateOfBirth: true, contactPhone: true, nhsNumber: true },
      take: 20,
    });
    const enquiries = enquiryRows
      .map(r => {
        const sameNhs = Boolean(nhs && r.nhsNumber === nhs);
        const byName = hasName && r.firstName.toLowerCase() === first!.toLowerCase()
          && r.lastName.toLowerCase() === last!.toLowerCase() && sameDay(r.dateOfBirth, dob);
        const byPhone = hasPhone && digitsOnly(r.contactPhone).endsWith(phoneTail);
        return { r, sameNhs, hit: sameNhs || byName || byPhone };
      })
      .filter(x => x.hit)
      .sort((a, b) => Number(b.sameNhs) - Number(a.sameNhs))
      .slice(0, 5)
      .map(({ r, sameNhs }) => ({
        id: r.id,
        referenceNumber: r.referenceNumber,
        name: `${r.firstName} ${r.lastName}`,
        stage: r.stage,
        ...(sameNhs ? { match: DUPLICATE_REASON_LABEL.NHS_NUMBER, strong: true } : {}),
      }));

    // Service users
    const scope = this.orgScope.fromRequestUser(actor);
    // Stored NHS numbers may hold spaces: compared as digits only (the shared duplicate check's rule).
    const nhsIds = nhs
      ? (
          await this.prisma.$queryRaw<Array<{ id: string }>>`
            SELECT "id" FROM "service_users"."ServiceUser"
            WHERE "deletedAt" IS NULL
              AND regexp_replace(COALESCE("nhsNumber", ''), '[^0-9]', '', 'g') = ${nhs}
            LIMIT 20`
        ).map(r => r.id)
      : [];
    const suWhere: Prisma.ServiceUserWhereInput = { deletedAt: null };
    andWhereFragment(suWhere, this.orgScope.serviceUserScopeWhere(scope));
    andWhereFragment(suWhere, {
      OR: [
        ...(nameFilter ? [nameFilter] : []),
        ...(hasPhone ? [{ phone: { contains: phoneTail } }, { mobile: { contains: phoneTail } }] : []),
        ...(nhsIds.length ? [{ id: { in: nhsIds } }] : []),
      ],
    });
    const suRows = await this.prisma.serviceUser.findMany({
      where: suWhere,
      select: { id: true, firstName: true, lastName: true, dateOfBirth: true, phone: true, mobile: true },
      take: 20,
    });
    const nhsSet = new Set(nhsIds);
    const serviceUsers = suRows
      .map(r => {
        const sameNhs = nhsSet.has(r.id);
        const byName = hasName && r.firstName.toLowerCase() === first!.toLowerCase()
          && r.lastName.toLowerCase() === last!.toLowerCase() && sameDay(r.dateOfBirth, dob);
        const byPhone = hasPhone
          && (digitsOnly(r.phone).endsWith(phoneTail) || digitsOnly(r.mobile).endsWith(phoneTail));
        return { r, sameNhs, hit: sameNhs || byName || byPhone };
      })
      .filter(x => x.hit)
      .sort((a, b) => Number(b.sameNhs) - Number(a.sameNhs))
      .slice(0, 5)
      .map(({ r, sameNhs }) => ({
        id: r.id,
        name: `${r.firstName} ${r.lastName}`,
        dateOfBirth: r.dateOfBirth?.toISOString() ?? null,
        ...(sameNhs ? { match: DUPLICATE_REASON_LABEL.NHS_NUMBER, strong: true } : {}),
      }));

    return { data: { enquiries, serviceUsers } };
  }

  /* ─── writes ────────────────────────────────────────────────────────── */

  async create(actor: RequestUser, dto: CreateEnquiryDto, meta?: RequestAuditMeta) {
    const userId = actor.id;
    const locationId = this.resolveLocationId(actor, dto.locationId) ?? null;
    // Every enquiry belongs to the branch that received it (drives who sees and manages it).
    if (!locationId) throw new BadRequestException('Choose the branch that received this enquiry');

    // A4b: one open enquiry per person. A new referral for someone whose enquiry is still open is
    // added to that enquiry ("Add to this referral") unless staff confirm it is someone else, with a
    // reason. A match never merges anything by itself.
    const openMatches = await findOpenEnquiryMatches(this.prisma, dto, { scope: this.scopeWhere(actor) });
    const notSamePerson = dto.notSamePersonReason?.trim() || null;
    if (openMatches.length && !notSamePerson) {
      const tz = await loadOperationalTimeZone(this.prisma);
      throw new ConflictException({
        code: 'OPEN_ENQUIRY_EXISTS',
        message: openEnquiryNotice(openMatches[0], iso => formatDayInZone(iso, tz)),
        matches: openMatches,
      });
    }
    const notSameNote = notSamePerson && openMatches.length
      ? `Checked against ${openMatches.map(m => `${m.referenceNumber} (${m.match.toLowerCase()})`).join(', ')}: ${notSamePerson}`
      : null;
    // B2: an assessment visit booked with the enquiry follows the same rules as booking it later.
    const bookedAt = this.parseDate(dto.assessmentAt) ?? null;
    const assessmentWarning =
      (await this.assessmentBooking?.checkPast(bookedAt)) ?? null;

    const created = await this.prisma.$transaction(async (tx) => {
      // Reference numbers run per organisation year, not the server's (RC17).
      const year = yearInTimeZone(new Date(), await loadOperationalTimeZone(this.prisma));
      const seq = await tx.enquiryNumberSequence.upsert({
        where: { year },
        create: { year, lastValue: 1 },
        update: { lastValue: { increment: 1 } },
      });
      const referenceNumber = `ENQ-${year}-${String(seq.lastValue).padStart(4, '0')}`;

      const isReferral = dto.kind === EnquiryKind.REFERRAL;
      const created = await tx.enquiry.create({
        data: {
          referenceNumber,
          kind: dto.kind ?? EnquiryKind.ENQUIRY,
          referringOrganisation: isReferral ? (dto.referringOrganisation ?? null) : null,
          referrerRole: isReferral ? (dto.referrerRole ?? null) : null,
          referralReference: isReferral ? (dto.referralReference ?? null) : null,
          referralDate: isReferral ? (this.parseDate(dto.referralDate) ?? null) : null,
          firstName: dto.firstName,
          lastName: dto.lastName,
          dateOfBirth: this.parseDate(dto.dateOfBirth) ?? null,
          contactName: dto.contactName ?? null,
          contactRelationship: dto.contactRelationship ?? null,
          contactPhone: dto.contactPhone ?? null,
          contactEmail: dto.contactEmail ?? null,
          source: dto.source ?? 'OTHER',
          sourceDetail: dto.sourceDetail ?? null,
          enquiryType: dto.enquiryType ?? null,
          urgency: dto.urgency ?? 'ROUTINE',
          needs: dto.needs ?? null,
          carePlanFormIds: dto.carePlanFormIds ?? [],
          ownerId: dto.ownerId ?? null,
          locationId,
          receivedVia: dto.receivedVia ?? null,
          sentAt: this.parseDate(dto.sentAt) ?? null,
          receivedAt: this.parseDate(dto.receivedAt) ?? null,
          addressLine: dto.addressLine ?? null,
          postcode: dto.postcode ?? null,
          nhsNumber: dto.nhsNumber ?? null,
          latitude: dto.latitude ?? null,
          longitude: dto.longitude ?? null,
          fundingType: dto.fundingType ?? null,
          fundingTypeId: dto.fundingTypeId ?? null,
          funderName: dto.funderName ?? null,
          hoursPerWeek: dto.hoursPerWeek ?? null,
          visitsPerDay: dto.visitsPerDay ?? null,
          requestedStartDate: this.parseDate(dto.requestedStartDate) ?? null,
          nextFollowUpAt: this.parseDate(dto.nextFollowUpAt) ?? null,
          nextAction: dto.nextAction ?? null,
          assessmentAt: this.parseDate(dto.assessmentAt) ?? null,
          assessorId: dto.assessorId ?? null,
          assessmentLocation: dto.assessmentLocation ?? null,
          quoteWeeklyAmount: dto.quoteWeeklyAmount ?? null,
          quoteHourlyRate: dto.quoteHourlyRate ?? null,
          quoteSentAt: this.parseDate(dto.quoteSentAt) ?? null,
          quoteNotes: dto.quoteNotes ?? null,
          recordedById: userId,
          events: {
            create: [
              { action: isReferral ? 'Referral created' : 'Enquiry created', userId },
              ...(notSameNote ? [{ action: 'Not the same person', note: notSameNote, userId }] : []),
            ],
          },
        },
        include: { events: true },
      });

      await this.audit.logAudit({
        tx,
        userId,
        module: AuditModule.CRM,
        action: AuditAction.ENQUIRY_CREATED,
        eventType: AuditEventType.CREATE,
        recordType: 'Enquiry',
        recordId: created.id,
        description: `${isReferral ? 'Referral' : 'Enquiry'} ${referenceNumber} created`,
        newValues: auditSnapshot({
          referenceNumber,
          name: `${created.firstName} ${created.lastName}`,
          ...(notSameNote ? { notSamePerson: { reason: notSamePerson, checkedAgainst: openMatches.map(m => m.id) } } : {}),
        }),
        ipAddress: meta?.ipAddress ?? undefined,
        userAgent: meta?.userAgent ?? undefined,
      });

      const [data] = await this.present([created]);
      return { message: isReferral ? 'Referral created' : 'Enquiry created', data };
    });
    if (bookedAt && dto.assessorId) {
      await this.assessmentBooking?.notifyAssessor({
        enquiryId: created.data.id,
        referenceNumber: created.data.referenceNumber,
        personName: `${dto.firstName} ${dto.lastName}`.trim(),
        assessorId: dto.assessorId,
        at: bookedAt,
        location: dto.assessmentLocation ?? null,
        bookedById: userId,
        rebooked: false,
      });
    }
    return { ...created, warning: assessmentWarning ?? undefined };
  }

  async update(actor: RequestUser, id: string, dto: UpdateEnquiryDto, meta?: RequestAuditMeta) {
    const crmTimeZone = await loadOperationalTimeZone(this.prisma);
    const userId = actor.id;
    const dates = {
      dateOfBirth: this.parseDate(dto.dateOfBirth),
      sentAt: this.parseDate(dto.sentAt),
      receivedAt: this.parseDate(dto.receivedAt),
      requestedStartDate: this.parseDate(dto.requestedStartDate),
      referralDate: this.parseDate(dto.referralDate),
      nextFollowUpAt: this.parseDate(dto.nextFollowUpAt),
      assessmentAt: this.parseDate(dto.assessmentAt),
      quoteSentAt: this.parseDate(dto.quoteSentAt),
    };
    if (dto.locationId === null || dto.locationId === '') {
      throw new BadRequestException('An enquiry must keep the branch that received it');
    }
    const locationId =
      dto.locationId === undefined ? undefined : this.resolveLocationId(actor, dto.locationId);

    const result = await this.prisma.$transaction(async (tx) => {
      const before = await this.getInScope(actor, id, tx);

      const data: Record<string, unknown> = {};
      (['firstName', 'lastName', 'contactName', 'contactRelationship', 'contactPhone',
        'contactEmail', 'source', 'sourceDetail', 'enquiryType', 'urgency', 'needs', 'carePlanFormIds',
        'ownerId', 'receivedVia', 'addressLine', 'postcode', 'nhsNumber', 'latitude', 'longitude', 'fundingType', 'fundingTypeId', 'funderName',
        'hoursPerWeek', 'visitsPerDay', 'nextAction', 'assessorId', 'assessmentLocation',
        'quoteWeeklyAmount', 'quoteHourlyRate', 'quoteNotes', 'kind', 'referringOrganisation', 'referrerRole',
        'referralReference'] as const).forEach(k => {
        if (dto[k] !== undefined) data[k] = dto[k];
      });
      for (const [k, v] of Object.entries(dates)) if (v !== undefined) data[k] = v;
      // An enquiry keeps no referral details (they are cleared when a referral is changed back).
      if ((data.kind ?? before.kind) === EnquiryKind.ENQUIRY) {
        for (const k of ['referringOrganisation', 'referrerRole', 'referralReference', 'referralDate']) data[k] = null;
      }
      if (locationId !== undefined) data.locationId = locationId;

      // Only record what actually changed.
      const norm = (x: unknown) =>
        x instanceof Date
          ? x.getTime()
          : x instanceof Prisma.Decimal
            ? x.toNumber()
            : Array.isArray(x)
              ? [...x].sort().join(',')
              : (x ?? null);
      const prev = before as Record<string, unknown>;
      const changedKeys = Object.keys(data).filter(k => norm(prev[k]) !== norm(data[k]));
      const has = (...keys: string[]) => keys.some(k => changedKeys.includes(k));
      // RP-09: a new visit time is a new booking; the previous visit's outcome no longer applies.
      if (changedKeys.includes('assessmentAt')) {
        Object.assign(data, { assessmentOutcome: null, assessmentOutcomeAt: null, assessmentOutcomeById: null, assessmentOutcomeNote: null });
      }
      const special = new Set([
        'ownerId', 'nextFollowUpAt', 'nextAction',
        'assessmentAt', 'assessorId', 'assessmentLocation',
        'quoteWeeklyAmount', 'quoteHourlyRate', 'quoteSentAt', 'quoteNotes',
      ]);
      const pick = <T>(k: string) => (k in data ? data[k] : prev[k]) as T;

      const events: Prisma.EnquiryEventCreateWithoutEnquiryInput[] = [];
      if (changedKeys.some(k => !special.has(k))) events.push({ action: 'Details updated', userId });

      // B2: booking (or moving) the assessment visit. A time in the past is warned about or refused
      // by the organisation's setting, and the booking answers the open follow-up ("call to book the
      // assessment") unless this save sets a new one.
      let assessmentWarning: string | null = null;
      if (has('assessmentAt') && data.assessmentAt instanceof Date) {
        assessmentWarning =
          (await this.assessmentBooking?.checkPast(data.assessmentAt)) ?? null;
        if (
          !has('nextFollowUpAt', 'nextAction') &&
          (prev.nextFollowUpAt || prev.nextAction)
        ) {
          data.nextFollowUpAt = null;
          data.nextAction = null;
          events.push({
            action: 'Follow-up closed',
            note: [
              (prev.nextAction as string | null) ?? null,
              'assessment visit booked',
            ]
              .filter(Boolean)
              .join(' · '),
            userId,
          });
        }
      }

      if (has('ownerId')) {
        const newOwner = pick<string | null>('ownerId');
        const ownerName = newOwner ? (await this.userNames([newOwner])).get(newOwner) : null;
        events.push({ action: newOwner ? `Assigned to ${ownerName ?? 'a user'}` : 'Unassigned', userId });
      }

      if (has('nextFollowUpAt', 'nextAction')) {
        const due = pick<Date | null>('nextFollowUpAt');
        const action = pick<string | null>('nextAction');
        events.push(
          due
            ? {
                action: 'Follow-up scheduled',
                note: [action, `due ${due.toLocaleString('en-GB', orgDateTime(crmTimeZone))}`].filter(Boolean).join(' · '),
                userId,
              }
            : { action: 'Follow-up cleared', userId },
        );
      }

      if (has('assessmentAt', 'assessorId', 'assessmentLocation')) {
        const at = pick<Date | null>('assessmentAt');
        const assessorId = pick<string | null>('assessorId');
        const assessor = assessorId ? (await this.userNames([assessorId])).get(assessorId) : null;
        const where = pick<string | null>('assessmentLocation');
        events.push(
          at
            ? {
                action: 'Assessment booked',
                note: [
                  at.toLocaleString('en-GB', orgDateTime(crmTimeZone)),
                  assessor ? `with ${assessor}` : null,
                  where ? `at ${where}` : null,
                  assessmentWarning ? 'time in the past' : null,
                ].filter(Boolean).join(' · '),
                userId,
              }
            : { action: 'Assessment details updated', userId },
        );
      }

      if (has('quoteWeeklyAmount', 'quoteHourlyRate', 'quoteSentAt', 'quoteNotes')) {
        const weekly = pick<number | null>('quoteWeeklyAmount');
        const hourly = pick<number | null>('quoteHourlyRate');
        events.push({
          action: 'Quote recorded',
          note: [
            weekly != null ? `£${weekly.toFixed(2)}/week` : null,
            hourly != null ? `£${hourly.toFixed(2)}/hour` : null,
          ].filter(Boolean).join(' · ') || null,
          userId,
        });
      }

      const updated = await tx.enquiry.update({
        where: { id },
        data: {
          ...(data as Prisma.EnquiryUpdateInput),
          ...(events.length ? { events: { create: events } } : {}),
        },
        include: { events: true },
      });
      await this.syncPreAdmissionServiceUser(tx, updated, changedKeys, userId);
      // RP-05 milestone: booking the assessment visit moves an earlier enquiry to Assessment.
      const booked =
        changedKeys.includes('assessmentAt') && updated.assessmentAt
          ? await this.stages.milestone(tx, id, 'ASSESSMENT_BOOKED', actor, { meta })
          : null;

      await this.audit.logAudit({
        tx,
        userId,
        module: AuditModule.CRM,
        action: AuditAction.ENQUIRY_UPDATED,
        eventType: AuditEventType.UPDATE,
        recordType: 'Enquiry',
        recordId: id,
        description: `Enquiry ${updated.referenceNumber} updated`,
        ipAddress: meta?.ipAddress ?? undefined,
        userAgent: meta?.userAgent ?? undefined,
      });

      const fresh = booked?.changed ? await tx.enquiry.findUniqueOrThrow({ where: { id }, include: { events: true } }) : updated;
      const [mapped] = await this.present([fresh]);
      const assessorId = pick<string | null>('assessorId');
      const notify =
        assessorId &&
        updated.assessmentAt &&
        has('assessmentAt', 'assessorId', 'assessmentLocation')
          ? {
              enquiryId: id,
              referenceNumber: updated.referenceNumber,
              personName: `${updated.firstName} ${updated.lastName}`.trim(),
              assessorId,
              at: updated.assessmentAt,
              location: updated.assessmentLocation,
              bookedById: userId,
              rebooked:
                Boolean(before.assessmentAt) &&
                before.assessorId === assessorId,
            }
          : null;
      return {
        message: 'Enquiry updated',
        data: mapped,
        assessmentWarning,
        notify,
      };
    });
    // B2: the assessor hears about it once the booking is saved.
    if (result.notify)
      await this.assessmentBooking?.notifyAssessor(result.notify);
    return {
      message: result.message,
      data: result.data,
      ...(result.assessmentWarning
        ? { warning: result.assessmentWarning }
        : {}),
    };
  }

  /**
   * POST /crm/enquiries/:id/move — a hand move (board drag, Change stage, Mark as lost). Goes through
   * the stage policy: never to Won (that is conversion), never out of Won, and a lost enquiry only
   * moves again when reopened. The refusal says why, so the board can show it.
   */
  async move(actor: RequestUser, id: string, dto: MoveEnquiryDto, meta?: RequestAuditMeta) {
    return this.prisma.$transaction(async tx => {
      await this.getInScope(actor, id, tx);
      const losing = dto.stage === EnquiryStage.LOST;
      const detail = dto.lostReason?.trim() || null;
      const note = losing ? [dto.lostReasonCode ? LOST_REASON_LABELS[dto.lostReasonCode] : null, detail].filter(Boolean).join(' — ') : (dto.note ?? null);
      await this.stages.transition(tx, {
        enquiryId: id,
        to: dto.stage,
        cause: 'MANUAL',
        actor,
        note: note || null,
        lost: losing ? { code: dto.lostReasonCode as EnquiryLostReason, detail } : undefined,
        meta,
      });
      const updated = await tx.enquiry.findUniqueOrThrow({ where: { id }, include: { events: true } });
      const [data] = await this.present([updated]);
      return { message: `Enquiry moved to ${dto.stage}`, data };
    });
  }

  /**
   * POST /crm/enquiries/:id/assessment-outcome (RP-09): what happened at the booked assessment visit
   * — attended, or it did not happen (no-show, cancelled on the day). Only once the visit time has
   * passed. Recorded on the booking, the timeline and the audit log; a no-show asks for a new
   * booking (rebooking clears the outcome). It never counts as the assessment itself: that is the
   * initial assessment's status.
   */
  async recordAssessmentOutcome(actor: RequestUser, id: string, dto: { outcome: 'ATTENDED' | 'NO_SHOW'; note?: string | null }, meta?: RequestAuditMeta) {
    const crmTimeZone = await loadOperationalTimeZone(this.prisma);
    return this.prisma.$transaction(async tx => {
      const before = await this.lockInScope(actor, id, tx);
      if (!before.assessmentAt) throw new ConflictException('No assessment visit is booked on this enquiry');
      if (before.assessmentAt.getTime() > Date.now()) {
        throw new ConflictException('The assessment visit has not happened yet. Record the outcome after the visit time.');
      }
      if (before.stage === EnquiryStage.WON || before.stage === EnquiryStage.LOST) {
        throw new ConflictException('This enquiry is decided; its assessment visit outcome no longer changes.');
      }
      const note = dto.note?.trim() || null;
      const at = new Date();
      await tx.enquiry.update({
        where: { id },
        data: {
          assessmentOutcome: dto.outcome,
          assessmentOutcomeAt: at,
          assessmentOutcomeById: actor.id,
          assessmentOutcomeNote: note,
          events: {
            create: {
              action: dto.outcome === 'ATTENDED' ? 'Assessment visit attended' : 'Assessment visit did not happen',
              note: [before.assessmentAt.toLocaleString('en-GB', orgDateTime(crmTimeZone)), note, dto.outcome === 'NO_SHOW' ? 'Book the visit again' : null]
                .filter(Boolean)
                .join(' · '),
              userId: actor.id,
            },
          },
        },
      });
      await this.audit.logAudit({
        tx,
        userId: actor.id,
        module: AuditModule.CRM,
        action: AuditAction.ENQUIRY_ASSESSMENT_OUTCOME_RECORDED,
        eventType: AuditEventType.UPDATE,
        recordType: 'Enquiry',
        recordId: id,
        description: `Assessment visit on enquiry ${before.referenceNumber}: ${dto.outcome === 'ATTENDED' ? 'attended' : 'did not happen'}`,
        oldValues: auditSnapshot({ assessmentOutcome: before.assessmentOutcome ?? null }),
        newValues: auditSnapshot({ assessmentOutcome: dto.outcome, assessmentAt: before.assessmentAt.toISOString() }),
        metadata: note ? { note } : undefined,
        ipAddress: meta?.ipAddress ?? undefined,
        userAgent: meta?.userAgent ?? undefined,
      });
      const updated = await tx.enquiry.findUniqueOrThrow({ where: { id }, include: { events: true } });
      const [data] = await this.present([updated]);
      return { message: dto.outcome === 'ATTENDED' ? 'Assessment visit recorded as attended' : 'Assessment visit recorded as not happened: book it again', data };
    });
  }

  /**
   * POST /crm/enquiries/:id/reopen — a manager (crm.enquiries.reopen) reopens a lost enquiry at an
   * open stage with a reason (audited as enquiry_reopened).
   */
  async reopen(actor: RequestUser, id: string, dto: { stage?: EnquiryStage; reason: string }, meta?: RequestAuditMeta) {
    return this.prisma.$transaction(async tx => {
      await this.getInScope(actor, id, tx);
      await this.stages.transition(tx, {
        enquiryId: id,
        to: dto.stage ?? EnquiryStage.CONTACTED,
        cause: 'REOPEN',
        actor,
        reason: dto.reason,
        meta,
      });
      const updated = await tx.enquiry.findUniqueOrThrow({ where: { id }, include: { events: true } });
      const [data] = await this.present([updated]);
      return { message: 'Enquiry reopened', data };
    });
  }

  /**
   * POST /crm/enquiries/:id/request-conversion — someone who works the enquiry but cannot create
   * people asks for it to be converted. Raises one open task for each role in the organisation that
   * may convert (holds crm.manage and service_users.create), at the enquiry's branch; asking again
   * while a request is open changes nothing. The tasks close when the enquiry is converted.
   */
  async requestConversion(actor: RequestUser, id: string, dto: { note?: string | null }, meta?: RequestAuditMeta) {
    return this.prisma.$transaction(async tx => {
      const enquiry = await this.lockInScope(actor, id, tx);
      if (enquiry.convertedServiceUserId && enquiry.stage === EnquiryStage.WON) {
        throw new ConflictException('This enquiry is already converted');
      }
      if (enquiry.stage === EnquiryStage.LOST) throw new ConflictException('This enquiry is lost. Reopen it before asking for conversion.');
      const open = await tx.roleTask.count({
        where: { sourceType: ENQUIRY_CONVERSION_TASK, sourceId: id, status: { in: ['OPEN', 'IN_PROGRESS'] } },
      });
      if (open) return { message: 'Conversion already requested', data: { requested: false, openTasks: open } };
      const roles = await tx.role.findMany({
        where: {
          deletedAt: null,
          isActive: true,
          AND: [
            { rolePermissions: { some: { permission: { key: 'service_users.create', deletedAt: null } } } },
            { rolePermissions: { some: { permission: { key: 'crm.manage', deletedAt: null } } } },
          ],
        },
        select: { id: true },
      });
      if (!roles.length) throw new BadRequestException('No role can convert enquiries (needs crm.manage and service_users.create)');
      const note = dto.note?.trim() || null;
      const due = new Date(Date.now() + 2 * 86_400_000);
      for (const role of roles) {
        await tx.roleTask.create({
          data: {
            sourceType: ENQUIRY_CONVERSION_TASK,
            sourceId: id,
            roleId: role.id,
            locationId: enquiry.locationId ?? null,
            title: `Convert ${enquiry.firstName} ${enquiry.lastName} (${enquiry.referenceNumber}) to a service user`,
            description: [`Requested by a colleague who cannot create service users.`, note].filter(Boolean).join(' '),
            link: `/crm/${id}`,
            dueDate: due,
          },
        });
      }
      await tx.enquiryEvent.create({ data: { enquiryId: id, action: 'Conversion requested', note, userId: actor.id } });
      await this.audit.logAudit({
        tx,
        userId: actor.id,
        module: AuditModule.CRM,
        action: AuditAction.ENQUIRY_CONVERSION_REQUESTED,
        eventType: AuditEventType.UPDATE,
        recordType: 'Enquiry',
        recordId: id,
        description: `Conversion of enquiry ${enquiry.referenceNumber} requested`,
        metadata: { roles: roles.length, ...(note ? { note } : {}) },
        ipAddress: meta?.ipAddress ?? undefined,
        userAgent: meta?.userAgent ?? undefined,
      });
      return { message: 'Conversion requested', data: { requested: true, openTasks: roles.length } };
    });
  }

  /** A service user made from the enquiry's details (name, date of birth, branch, funding type, address). */
  private async createServiceUserFromEnquiry(
    tx: Prisma.TransactionClient,
    actor: RequestUser,
    enquiry: Prisma.EnquiryGetPayload<object>,
    statusCode: 'PRE_ADMISSION' | 'ACTIVE',
    serviceStartDate: Date | null,
    quotationVersionId?: string | null,
    opts: { confirmDuplicate?: boolean } = {},
  ) {
    // A4: the same duplicate check as Add service user. The client links the enquiry to the
    // existing person instead, or resends with confirmDuplicate when it is a different person.
    await assertNoServiceUserDuplicate(tx, this.orgScope, actor, enquiry, {
      confirmDuplicate: opts.confirmDuplicate,
      linkHint: ' and link this enquiry to them',
    });
    const locationId = enquiry.locationId ?? this.resolveLocationId(actor, undefined) ?? null;
    const status = await tx.serviceUserStatus.findFirst({
      where: { code: statusCode, isActive: true },
      select: { id: true },
    });
    const su = await tx.serviceUser.create({
      data: {
        firstName: enquiry.firstName,
        lastName: enquiry.lastName,
        dateOfBirth: enquiry.dateOfBirth,
        statusId: status?.id ?? null,
        locationId,
        fundingTypeId: enquiry.fundingTypeId,
        nhsNumber: enquiry.nhsNumber,
        serviceStartDate,
        // RP-11: unique — a second person for the same enquiry cannot be stored.
        sourceEnquiryId: enquiry.id,
        createdById: actor.id,
      },
    });
    await syncServiceUserActiveFlag(tx, su.id);
    if (locationId) {
      await tx.serviceUserAssignment.create({
        data: { serviceUserId: su.id, locationId, createdById: actor.id },
      });
    }
    if (enquiry.addressLine || enquiry.postcode) {
      await tx.serviceUserAddress.create({
        data: {
          serviceUserId: su.id,
          addressLine1: enquiry.addressLine,
          postcode: enquiry.postcode,
          latitude: enquiry.latitude,
          longitude: enquiry.longitude,
        },
      });
    }
    await this.copyEnquiryPeople(tx, actor, enquiry, su.id, quotationVersionId);
    return su;
  }

  /**
   * RP-56: who from the enquiry becomes one of the person's contacts (each once, matched by name).
   * - A REFERRAL's contact is the referrer: a professional contact with the referring organisation,
   *   their role and reference, never family / next of kin and never the primary contact.
   * - An ENQUIRY's contact is the person or their family: a family contact (the first family
   *   contact is the primary one), unless their relationship is itself a professional one.
   * - The accepted quote's payer, when their relationship is family (not "Self", not a professional),
   *   is added as a family contact: a real family member the family named.
   * The family / next-of-kin gap stays open until a real family contact exists.
   */
  private async copyEnquiryPeople(
    tx: Prisma.TransactionClient,
    actor: RequestUser,
    enquiry: Prisma.EnquiryGetPayload<object>,
    serviceUserId: string,
    quotationVersionId?: string | null,
  ) {
    const existing = await tx.serviceUserContact.findMany({
      where: { serviceUserId, deletedAt: null },
      select: { firstName: true, lastName: true, isProfessional: true },
    });
    const fullName = (c: { firstName: string; lastName: string | null }) =>
      [c.firstName, c.lastName].filter(Boolean).join(' ').trim().toLowerCase();
    const has = (name: string) => existing.some(c => fullName(c) === name.trim().toLowerCase());
    let familyCount = existing.filter(c => !c.isProfessional).length;
    const relationshipFor = async (label: string | null | undefined) => {
      const relationship = label?.trim() ?? '';
      const code = relationship.toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_+|_+$/g, '');
      if (!code) return null;
      return tx.relationshipType.findFirst({
        where: { isActive: true, OR: [{ code }, { name: { equals: relationship, mode: 'insensitive' } }] },
        select: { id: true, code: true },
      });
    };
    const split = (name: string) => {
      const space = name.indexOf(' ');
      return space < 0 ? [name, null] as const : [name.slice(0, space), name.slice(space + 1).trim()] as const;
    };

    const contactName = enquiry.contactName?.trim();
    if (contactName && !has(contactName)) {
      if (enquiry.kind === EnquiryKind.REFERRAL) {
        const roleText = [enquiry.referrerRole, enquiry.contactRelationship].filter(Boolean).join(' ').toLowerCase();
        const code = /\bgp\b|general practi/.test(roleText) ? 'GP' : /social work/.test(roleText) ? 'SOCIAL_WORKER' : 'OTHER';
        const type = await tx.relationshipType.findFirst({ where: { code, isActive: true }, select: { id: true } });
        await tx.serviceUserContact.create({
          data: {
            serviceUserId,
            // A professional's name is kept whole (it may be a team or practice).
            firstName: contactName,
            lastName: null,
            relationshipTypeId: type?.id ?? null,
            isProfessional: true,
            organisation: enquiry.referringOrganisation,
            role: enquiry.referrerRole ?? enquiry.contactRelationship,
            professionalReference: enquiry.referralReference,
            phone: enquiry.contactPhone,
            email: enquiry.contactEmail,
            isPrimary: false,
            sourceEnquiryId: enquiry.id,
            notes: `Referrer on ${enquiry.referenceNumber}`,
            createdById: actor.id,
          },
        });
      } else {
        const type = await relationshipFor(enquiry.contactRelationship);
        const professional = PROFESSIONAL_RELATIONSHIP_CODES.has(type?.code ?? '');
        const [firstName, lastName] = professional ? [contactName, null] : split(contactName);
        await tx.serviceUserContact.create({
          data: {
            serviceUserId,
            firstName,
            lastName,
            relationshipTypeId: type?.id ?? null,
            isProfessional: professional,
            phone: enquiry.contactPhone,
            email: enquiry.contactEmail,
            isPrimary: !professional && familyCount === 0,
            sourceEnquiryId: enquiry.id,
            notes:
              enquiry.contactRelationship && !type
                ? `From enquiry ${enquiry.referenceNumber} (relationship: ${enquiry.contactRelationship})`
                : `From enquiry ${enquiry.referenceNumber}`,
            createdById: actor.id,
          },
        });
        if (!professional) familyCount++;
        existing.push({ firstName, lastName, isProfessional: professional });
      }
    }

    const version = await tx.enquiryQuotationVersion.findFirst({
      where: quotationVersionId
        ? { id: quotationVersionId, quotation: { enquiryId: enquiry.id } }
        : { id: enquiry.acceptedQuotationVersionId ?? undefined, status: 'ACCEPTED', quotation: { enquiryId: enquiry.id } },
      select: {
        clientPayerName: true,
        clientPayerRelationship: true,
        clientPayerEmail: true,
        clientPayerPhone: true,
        clientPayerAddressLine1: true,
        clientPayerAddressLine2: true,
        clientPayerTown: true,
        clientPayerPostcode: true,
      },
    });
    const payerName = version?.clientPayerName?.trim();
    if (payerName && !has(payerName)) {
      const type = await relationshipFor(version!.clientPayerRelationship);
      if (type && FAMILY_RELATIONSHIP_CODES.has(type.code)) {
        const [firstName, lastName] = split(payerName);
        await tx.serviceUserContact.create({
          data: {
            serviceUserId,
            firstName,
            lastName,
            relationshipTypeId: type.id,
            isProfessional: false,
            phone: version!.clientPayerPhone,
            email: version!.clientPayerEmail,
            address: [version!.clientPayerAddressLine1, version!.clientPayerAddressLine2, version!.clientPayerTown, version!.clientPayerPostcode]
              .filter(Boolean)
              .join(', ') || null,
            isPrimary: familyCount === 0,
            sourceEnquiryId: enquiry.id,
            notes: `Pays for care on the accepted quote (${enquiry.referenceNumber})`,
            createdById: actor.id,
          },
        });
      }
    }
  }

  /**
   * RP-10: the one conversion of an enquiry into a service user, behind every entry point (enquiry
   * "Convert to service user", Mark as won, a board drop on Won, the quote page). In one transaction,
   * holding the enquiry's row lock (RP-11):
   * 1. the agreement: an accepted quote on this enquiry (`quotationVersionId`, else its latest accepted
   *    version), or — for a council / NHS commissioned package with no private quote — the
   *    commissioning confirmation (reference, who commissioned, date), recorded on the enquiry;
   * 2. the person: the Pre-admission person already linked (made for the assessment), else a new
   *    Pre-admission person; the same fields every time (name, date of birth, branch, funding type,
   *    address with map position, service start, contacts per RP-56, source enquiry);
   * 3. the enquiry becomes Won and linked, with a timeline event and audit;
   * 4. the accepted quote's payers, rates and extras are carried into billing (RP-19; refused with
   *    QUOTE_BILLING_NOT_READY when the quote is not ready to bill);
   * 5. with `activate`, the person is made Active only if care-start readiness passes or a manager
   *    overrides the unmet hard gates (RP-12); otherwise the conversion rolls back (409 with the gates).
   * The care-start readiness is returned either way for the onboarding view. Never from a Lost
   * enquiry; never re-activates a Deceased or Discharged person. Safe to repeat.
   */
  async convert(
    actor: RequestUser,
    id: string,
    opts: {
      serviceStartDate?: Date | null;
      quotationVersionId?: string | null;
      commissioning?: { reference: string; commissionedBy?: string | null; confirmedOn?: Date | null; note?: string | null } | null;
      activate?: boolean;
      override?: CareStartOverrideRequest;
      idempotencyKey?: string | null;
      action?: string;
      /** RP-13: record the draft care package from the accepted quote as a side effect of this conversion. */
      createCarePackage?: boolean;
      /** A4: create the person even though a likely duplicate exists. */
      confirmDuplicate?: boolean;
    },
    meta?: RequestAuditMeta,
  ) {
    const userId = actor.id;
    return this.prisma.$transaction(async tx => {
      const before = await this.lockInScope(actor, id, tx);
      return this.idempotent(tx, actor, id, opts.action ?? 'CONVERT', opts.idempotencyKey, async () => {
        if (!before.locationId) throw new BadRequestException('Set the branch on the enquiry first');
        if (before.stage === EnquiryStage.LOST) {
          throw new ConflictException('This enquiry is marked Lost. Reopen it before converting it.');
        }

        /* 1. the agreement */
        const version = await this.acceptedVersion(tx, id, opts.quotationVersionId ?? null);
        let commissioningNote: string | null = null;
        if (!version) {
          const c = opts.commissioning;
          const alreadyCommissioned = Boolean(before.commissioningReference);
          if (!c?.reference?.trim() && !alreadyCommissioned) {
            throw new ConflictException({
              code: 'CONVERSION_NEEDS_AGREEMENT',
              message:
                "Record the client's acceptance of a quote, or — for a council or NHS commissioned package — the commissioning confirmation, before converting.",
            });
          }
          if (c?.reference?.trim()) {
            const route = before.fundingTypeId
              ? await tx.serviceUserFundingType.findUnique({
                  where: { id: before.fundingTypeId },
                  select: { billingFundingType: { select: { code: true } } },
                })
              : null;
            const code = route?.billingFundingType?.code ?? null;
            if (code && SELF_FUNDED_CODES.has(code)) {
              throw new BadRequestException('A self-funded or family-funded package needs an accepted quote, not a commissioning confirmation');
            }
            const confirmedOn = c.confirmedOn ?? new Date();
            if (confirmedOn.getTime() > Date.now() + 86_400_000) throw new BadRequestException('The commissioning date cannot be in the future');
            await tx.enquiry.update({
              where: { id },
              data: {
                commissioningReference: c.reference.trim(),
                commissionedBy: c.commissionedBy?.trim() || before.referringOrganisation || null,
                commissioningConfirmedOn: confirmedOn,
                commissioningNote: c.note?.trim() || null,
                commissioningRecordedAt: new Date(),
                commissioningRecordedById: userId,
              },
            });
            commissioningNote = `Commissioning confirmed: ${c.reference.trim()}${c.commissionedBy ? ` (${c.commissionedBy.trim()})` : ''}`;
          }
        }
        const serviceStartDate =
          opts.serviceStartDate ?? version?.proposedStartDate ?? before.requestedStartDate ?? null;

        /* 2. the person */
        const active = await tx.serviceUserStatus.findFirst({ where: { code: 'ACTIVE', isActive: true }, select: { id: true } });
        if (opts.activate && !active) throw new BadRequestException('The Active service user status is not set up');
        let serviceUserId = before.convertedServiceUserId;
        let created = false;
        let statusBefore: string | null = null;
        if (serviceUserId) {
          const locked = await this.careStart.lockServiceUser(tx, serviceUserId);
          statusBefore = locked.statusCode;
          if (CareStartReadinessService.isTerminalStatus(statusBefore)) {
            throw new ConflictException({
              code: 'CARE_START_TERMINAL_STATUS',
              message: 'The linked person is deceased or discharged and cannot be converted again from the enquiry. Re-admit them first.',
            });
          }
          await this.fillPersonFromEnquiry(tx, actor, before, serviceUserId, serviceStartDate, version?.id ?? null);
        } else {
          const su = await this.createServiceUserFromEnquiry(tx, actor, before, 'PRE_ADMISSION', serviceStartDate, version?.id ?? null, {
            confirmDuplicate: opts.confirmDuplicate,
          });
          serviceUserId = su.id;
          created = true;
          statusBefore = 'PRE_ADMISSION';
          await this.audit.logAudit({
            tx,
            userId,
            module: AuditModule.SERVICE_USER,
            action: AuditAction.SERVICE_USER_CREATED,
            recordType: 'ServiceUser',
            recordId: su.id,
            description: `Service user created from enquiry ${before.referenceNumber}`,
            newValues: auditSnapshot({ id: su.id, firstName: su.firstName, lastName: su.lastName, statusId: su.statusId, locationId: su.locationId }),
            ipAddress: meta?.ipAddress ?? undefined,
            userAgent: meta?.userAgent ?? undefined,
          });
        }

        /* 3. Won and linked */
        const agreement = version
          ? `accepted quote ${version.quotation.quotationNumber} V${version.versionNumber}`
          : commissioningNote ?? `commissioning ${before.commissioningReference}`;
        await tx.enquiry.update({
          where: { id },
          data: {
            convertedServiceUserId: serviceUserId,
            events: {
              create: {
                action: 'Converted to service user',
                note: `${before.firstName} ${before.lastName} — ${created ? 'created' : 'linked'} (${agreement})`,
                userId,
              },
            },
          },
        });
        // RP-13: the draft care package is a side effect recorded in this transaction (never lost),
        // made straight after the commit and retried until it is made or shown as failed.
        if (version && opts.createCarePackage) {
          await enqueueConversionSideEffect(tx, {
            enquiryId: id,
            serviceUserId,
            kind: 'CARE_PACKAGE_DRAFT',
            quotationVersionId: version.id,
            createdById: actor.id,
          });
        }
        // RP-05: Won only through conversion, written by the stage service (event + audit).
        await this.stages.transition(tx, { enquiryId: id, to: EnquiryStage.WON, cause: 'CONVERSION', actor, note: agreement, meta });
        // Anyone asked to convert it has nothing left to do.
        await tx.roleTask.updateMany({
          where: { sourceType: ENQUIRY_CONVERSION_TASK, sourceId: id, status: { in: ['OPEN', 'IN_PROGRESS'] } },
          data: { status: 'DONE' },
        });
        await this.audit.logAudit({
          tx,
          userId,
          module: AuditModule.CRM,
          action: AuditAction.ENQUIRY_CONVERTED,
          eventType: AuditEventType.UPDATE,
          recordType: 'Enquiry',
          recordId: id,
          description: `Enquiry ${before.referenceNumber} converted to a service user (${agreement})`,
          newValues: auditSnapshot({
            convertedServiceUserId: serviceUserId,
            stage: EnquiryStage.WON,
            quotationVersionId: version?.id ?? null,
            commissioningReference: opts.commissioning?.reference ?? before.commissioningReference ?? null,
          }),
          ipAddress: meta?.ipAddress ?? undefined,
          userAgent: meta?.userAgent ?? undefined,
        });

        /* 4. billing from the accepted quote (RP-19) */
        const billing = version
          ? await this.quoteBilling.applyInTx(tx, {
              actorId: userId,
              serviceUserId: serviceUserId!,
              enquiryId: id,
              quotationVersionId: version.id,
              meta,
            })
          : null;

        /* 5. care start (RP-12) */
        let activated = false;
        let readiness: Awaited<ReturnType<CareStartReadinessService['evaluate']>> | null = null;
        if (opts.activate && statusBefore !== 'ACTIVE') {
          readiness = await this.careStart.assertCanStartCare(tx, actor, serviceUserId!, { context: 'CONVERSION', override: opts.override, meta });
          const prev = await tx.serviceUser.findUniqueOrThrow({ where: { id: serviceUserId! }, select: { statusId: true } });
          await tx.serviceUser.update({ where: { id: serviceUserId! }, data: { statusId: active!.id, updatedById: userId } });
          await syncServiceUserActiveFlag(tx, serviceUserId!);
          activated = true;
          readiness = { ...readiness, status: { code: 'ACTIVE', name: 'Active' }, rosterableStatus: true };
          await this.audit.logAudit({
            tx,
            userId,
            module: AuditModule.SERVICE_USER,
            action: AuditAction.SERVICE_USER_STATUS_CHANGED,
            recordType: 'ServiceUser',
            recordId: serviceUserId!,
            description: `Service user made active on converting enquiry ${before.referenceNumber}`,
            oldValues: auditSnapshot({ statusId: prev.statusId }),
            newValues: auditSnapshot({ statusId: active!.id }),
            ipAddress: meta?.ipAddress ?? undefined,
            userAgent: meta?.userAgent ?? undefined,
          });
        }
        readiness ??= await this.careStart.evaluate(tx, serviceUserId!);
        return {
          serviceUserId: serviceUserId!,
          created,
          activated,
          status: activated ? 'ACTIVE' : statusBefore,
          quotationVersionId: version?.id ?? null,
          billing,
          readiness,
        };
      });
    });
  }

  /**
   * RP-06: the agreement to convert from is the enquiry's one accepted quote
   * (`Enquiry.acceptedQuotationVersionId`). A version asked for must be that one.
   */
  private async acceptedVersion(tx: Prisma.TransactionClient, enquiryId: string, versionId: string | null) {
    const enquiry = await tx.enquiry.findUnique({ where: { id: enquiryId }, select: { acceptedQuotationVersionId: true } });
    const acceptedId = enquiry?.acceptedQuotationVersionId ?? null;
    if (versionId) {
      const asked = await tx.enquiryQuotationVersion.findFirst({
        where: { id: versionId, quotation: { enquiryId, deletedAt: null } },
        select: { id: true, status: true },
      });
      if (!asked) throw new NotFoundException('Quotation version not found on this enquiry');
      if (asked.status !== 'ACCEPTED' || asked.id !== acceptedId) {
        throw new ConflictException(
          asked.status === 'SUPERSEDED'
            ? 'This quote was replaced by a later accepted quote. Convert from the accepted one.'
            : "Record the client's acceptance of this quote before converting",
        );
      }
    }
    if (!acceptedId) return null;
    return tx.enquiryQuotationVersion.findFirst({
      where: { id: acceptedId, status: 'ACCEPTED' },
      select: { id: true, status: true, versionNumber: true, proposedStartDate: true, quotation: { select: { quotationNumber: true } } },
    });
  }

  /** The linked Pre-admission person gets the enquiry's details they do not have yet (same field set as a new person). */
  private async fillPersonFromEnquiry(
    tx: Prisma.TransactionClient,
    actor: RequestUser,
    enquiry: Prisma.EnquiryGetPayload<object>,
    serviceUserId: string,
    serviceStartDate: Date | null,
    quotationVersionId: string | null,
  ) {
    const su = await tx.serviceUser.findFirst({
      where: { id: serviceUserId, deletedAt: null },
      select: { dateOfBirth: true, locationId: true, fundingTypeId: true, serviceStartDate: true, sourceEnquiryId: true },
    });
    if (!su) throw new NotFoundException('The linked service user no longer exists');
    // A4: a person linked to this enquiry with "Link to existing person" was made from another
    // enquiry (or added directly). They keep that source; blanks are still filled from this enquiry.
    await tx.serviceUser.update({
      where: { id: serviceUserId },
      data: {
        dateOfBirth: su.dateOfBirth ?? enquiry.dateOfBirth,
        locationId: su.locationId ?? enquiry.locationId,
        fundingTypeId: su.fundingTypeId ?? enquiry.fundingTypeId,
        serviceStartDate: su.serviceStartDate ?? serviceStartDate,
        sourceEnquiryId: su.sourceEnquiryId ?? enquiry.id,
        updatedById: actor.id,
      },
    });
    if (!su.locationId && enquiry.locationId) {
      const assigned = await tx.serviceUserAssignment.findFirst({ where: { serviceUserId, deletedAt: null }, select: { id: true } });
      if (!assigned) await tx.serviceUserAssignment.create({ data: { serviceUserId, locationId: enquiry.locationId, createdById: actor.id } });
    }
    const address = await tx.serviceUserAddress.findUnique({ where: { serviceUserId }, select: { id: true, latitude: true } });
    if (!address && (enquiry.addressLine || enquiry.postcode)) {
      await tx.serviceUserAddress.create({
        data: {
          serviceUserId,
          addressLine1: enquiry.addressLine,
          postcode: enquiry.postcode,
          latitude: enquiry.latitude,
          longitude: enquiry.longitude,
        },
      });
    } else if (address && address.latitude == null && enquiry.latitude != null) {
      // An address kept without a map position gets the enquiry's.
      await tx.serviceUserAddress.update({ where: { id: address.id }, data: { latitude: enquiry.latitude, longitude: enquiry.longitude } });
    }
    await this.copyEnquiryPeople(tx, actor, enquiry, serviceUserId, quotationVersionId);
  }

  /**
   * Convert and make Active in one go (Mark as won, the quote page's "Create service user"): the
   * conversion above with `activate`, so care-start readiness applies.
   */
  async activateServiceUser(
    actor: RequestUser,
    id: string,
    opts: {
      serviceStartDate: Date | null;
      quotationVersionId?: string | null;
      override?: CareStartOverrideRequest;
      idempotencyKey?: string | null;
      commissioning?: { reference: string; commissionedBy?: string | null; confirmedOn?: Date | null; note?: string | null } | null;
      confirmDuplicate?: boolean;
    },
    meta?: RequestAuditMeta,
  ) {
    return this.convert(actor, id, { ...opts, activate: true, action: 'ACTIVATE' }, meta);
  }

  /** "Mark as won" with a service user: convert and make Active, starting on the requested start date. */
  async activateServiceUserFromEnquiry(
    actor: RequestUser,
    id: string,
    meta?: RequestAuditMeta,
    override?: CareStartOverrideRequest,
    idempotencyKey?: string | null,
    person: { confirmDuplicate?: boolean } = {},
  ) {
    const result = await this.activateServiceUser(
      actor,
      id,
      { serviceStartDate: null, override, idempotencyKey, confirmDuplicate: person.confirmDuplicate },
      meta,
    );
    return {
      message: result.created ? 'Active service user created' : 'Service user made active',
      data: result,
    };
  }

  /**
   * The full initial assessment is kept on a service user. An enquiry without one gets a
   * Pre-admission service user made from its details and linked to it; the enquiry keeps its
   * stage (it is not marked Won), and the new service user gets a draft assessment to fill in.
   * Returns the existing link when there is one.
   */
  async startInitialAssessment(
    actor: RequestUser,
    id: string,
    meta?: RequestAuditMeta,
    idempotencyKey?: string | null,
    person: { confirmDuplicate?: boolean } = {},
  ) {
    const linked = await this.linkPreAdmissionServiceUser(
      actor,
      id,
      'Initial assessment started',
      'for the initial assessment',
      meta,
      { action: 'INITIAL_ASSESSMENT', idempotencyKey, confirmDuplicate: person.confirmDuplicate },
    );

    if (!linked.created) {
      // A4: a referral linked to someone already in care leads to a reassessment of that person:
      // no Pre-admission record and no status change.
      if (linked.existingClient) {
        return { message: 'Reassessment started for the existing service user', data: { serviceUserId: linked.serviceUserId, created: false, reassessment: true } };
      }
      return { message: 'Enquiry already has a service user', data: { serviceUserId: linked.serviceUserId, created: false } };
    }
    // The draft initial assessment is an outbox side effect (EnquiryConversionService runs it).
    return { message: 'Pre-admission service user created', data: { serviceUserId: linked.serviceUserId, created: true } };
  }

  /**
   * A Pre-admission service user made from the enquiry (no assessment), so details only the
   * service user holds (title, GP, NHS number…) can be added before it is made active.
   * Returns the existing link when there is one.
   */
  async createPreAdmissionServiceUser(
    actor: RequestUser,
    id: string,
    meta?: RequestAuditMeta,
    idempotencyKey?: string | null,
    person: { confirmDuplicate?: boolean } = {},
  ) {
    const linked = await this.linkPreAdmissionServiceUser(
      actor,
      id,
      'Pre-admission service user created',
      'to add their details',
      meta,
      { action: 'PRE_ADMISSION', idempotencyKey, confirmDuplicate: person.confirmDuplicate },
    );
    return {
      message: linked.created ? 'Pre-admission service user created' : 'Enquiry already has a service user',
      data: { serviceUserId: linked.serviceUserId },
    };
  }

  /**
   * A4: the existing people this enquiry is likely about — the same check every person-creating
   * path runs (name with date of birth or postcode). Empty once the enquiry is linked to a person.
   */
  async possiblePeople(actor: RequestUser, id: string) {
    const enquiry = await this.getInScope(actor, id);
    if (enquiry.convertedServiceUserId) return { data: { matches: [], otherBranchMatches: 0, basis: null } };
    const found = await findServiceUserDuplicates(this.prisma, this.orgScope, actor, enquiry);
    return { data: found ?? { matches: [], otherBranchMatches: 0, basis: null } };
  }

  /**
   * A4: "Link to existing person". A new referral for someone already on the system is linked to
   * their record instead of making a second one. Convert, initial assessment and pre-admission
   * then use that person; their own details are kept (blanks are filled from the enquiry).
   */
  async linkExistingServiceUser(actor: RequestUser, id: string, serviceUserId: string, meta?: RequestAuditMeta) {
    const userId = actor.id;
    return this.prisma.$transaction(async tx => {
      const before = await this.lockInScope(actor, id, tx);
      if (before.convertedServiceUserId === serviceUserId) {
        return { message: 'Enquiry already linked to this person', data: { serviceUserId, linked: false } };
      }
      if (before.convertedServiceUserId) {
        throw new ConflictException('This enquiry is already linked to a service user');
      }
      const where: Prisma.ServiceUserWhereInput = { id: serviceUserId, deletedAt: null };
      andWhereFragment(where, this.orgScope.serviceUserScopeWhere(this.orgScope.fromRequestUser(actor)));
      const su = await tx.serviceUser.findFirst({
        where,
        select: { id: true, firstName: true, lastName: true, status: { select: { code: true } } },
      });
      if (!su) throw new NotFoundException('Service user not found');
      if (su.status?.code === 'DECEASED') {
        throw new ConflictException('This person is recorded as deceased and cannot be linked to a new enquiry');
      }
      // A4 (option a): a person keeps every enquiry and referral they have had (won or lost), but
      // only one is worked on at a time (index Enquiry_convertedServiceUserId_open_key). A person
      // with another OPEN enquiry is refused by name, so staff finish or close that one first.
      const other = await tx.enquiry.findFirst({
        where: { ...openEnquiryWhere(su.id), id: { not: id } },
        select: { id: true, referenceNumber: true },
      });
      if (other) {
        throw new ConflictException({
          code: 'SERVICE_USER_HAS_ENQUIRY',
          message: `${su.firstName} ${su.lastName} already has an open enquiry, ${other.referenceNumber}. Continue on that one, or mark it won or lost, before linking this referral.`,
          enquiryId: other.id,
          referenceNumber: other.referenceNumber,
        });
      }
      await tx.enquiry.update({
        where: { id },
        data: {
          convertedServiceUserId: su.id,
          events: {
            create: {
              action: 'Linked to existing person',
              note: `Linked to the existing service user ${su.firstName} ${su.lastName}`,
              userId,
            },
          },
        },
      });
      await this.audit.logAudit({
        tx,
        userId,
        module: AuditModule.CRM,
        action: AuditAction.ENQUIRY_LINKED_TO_SERVICE_USER,
        eventType: AuditEventType.UPDATE,
        recordType: 'Enquiry',
        recordId: id,
        description: `Enquiry ${before.referenceNumber} linked to the existing service user ${su.firstName} ${su.lastName}`,
        oldValues: auditSnapshot({ convertedServiceUserId: null }),
        newValues: auditSnapshot({ convertedServiceUserId: su.id }),
        ipAddress: meta?.ipAddress ?? undefined,
        userAgent: meta?.userAgent ?? undefined,
      });
      return { message: 'Enquiry linked to the existing person', data: { serviceUserId: su.id, linked: true } };
    });
  }

  /** Makes and links a Pre-admission service user from the enquiry, unless one is linked already. */
  private async linkPreAdmissionServiceUser(
    actor: RequestUser,
    id: string,
    eventAction: string,
    purpose: string,
    meta?: RequestAuditMeta,
    replay: { action: string; idempotencyKey?: string | null; confirmDuplicate?: boolean } = { action: 'PRE_ADMISSION' },
  ) {
    const userId = actor.id;
    return this.prisma.$transaction(async tx => {
      const before = await this.lockInScope(actor, id, tx);
      return this.idempotent(tx, actor, id, replay.action, replay.idempotencyKey, async () => {
        if (before.convertedServiceUserId) {
          const linkedTo = await tx.serviceUser.findFirst({
            where: { id: before.convertedServiceUserId, deletedAt: null },
            select: { status: { select: { code: true } } },
          });
          // A4: linked to someone already in care (not a Pre-admission record made from this
          // enquiry): Start initial assessment starts their reassessment. The draft is made after
          // the commit, unless they already have an unfinished assessment; once per referral.
          const statusCode = linkedTo?.status?.code ?? null;
          const existingClient = Boolean(statusCode && statusCode !== 'PRE_ADMISSION');
          if (existingClient && replay.action === 'INITIAL_ASSESSMENT') {
            await this.stages.milestone(tx, id, 'ASSESSMENT_STARTED', actor, { meta });
            await enqueueConversionSideEffect(tx, {
              enquiryId: id,
              serviceUserId: before.convertedServiceUserId,
              kind: 'INITIAL_ASSESSMENT_DRAFT',
              createdById: actor.id,
            });
            await tx.enquiryEvent.create({
              data: { enquiryId: id, action: 'Reassessment started', note: 'Reassessment of the existing service user for this referral', userId },
            });
          }
          return { serviceUserId: before.convertedServiceUserId, created: false, existingClient };
        }
        const su = await this.createServiceUserFromEnquiry(tx, actor, before, 'PRE_ADMISSION', null, null, {
          confirmDuplicate: replay.confirmDuplicate,
        });
        if (replay.action === 'INITIAL_ASSESSMENT') {
          await this.stages.milestone(tx, id, 'ASSESSMENT_STARTED', actor, { meta });
          // RP-13: the draft initial assessment is recorded here, in the transaction that makes the
          // person, and made straight after it (retried until made or shown as failed).
          await enqueueConversionSideEffect(tx, { enquiryId: id, serviceUserId: su.id, kind: 'INITIAL_ASSESSMENT_DRAFT', createdById: actor.id });
        }
        await tx.enquiry.update({
          where: { id },
          data: {
            convertedServiceUserId: su.id,
            events: {
              create: {
                action: eventAction,
                note: `Pre-admission service user created for ${su.firstName} ${su.lastName}`,
                userId,
              },
            },
          },
        });

        await this.audit.logAudit({
          tx,
          userId,
          module: AuditModule.SERVICE_USER,
          action: AuditAction.SERVICE_USER_CREATED,
          recordType: 'ServiceUser',
          recordId: su.id,
          description: `Pre-admission service user created from enquiry ${before.referenceNumber}`,
          newValues: auditSnapshot({
            id: su.id,
            firstName: su.firstName,
            lastName: su.lastName,
            statusId: su.statusId,
            locationId: su.locationId,
          }),
          ipAddress: meta?.ipAddress ?? undefined,
          userAgent: meta?.userAgent ?? undefined,
        });
        await this.audit.logAudit({
          tx,
          userId,
          module: AuditModule.CRM,
          action: AuditAction.ENQUIRY_CONVERTED,
          eventType: AuditEventType.UPDATE,
          recordType: 'Enquiry',
          recordId: id,
          description: `Enquiry ${before.referenceNumber} linked to a pre-admission service user ${purpose}`,
          newValues: auditSnapshot({ convertedServiceUserId: su.id, stage: before.stage }),
          ipAddress: meta?.ipAddress ?? undefined,
          userAgent: meta?.userAgent ?? undefined,
        });

        return { serviceUserId: su.id, created: true };
      });
    });
  }

  /**
   * While the linked service user is still Pre-admission (made from this enquiry for the initial
   * assessment), the person's details changed on the enquiry are copied to it. Only changed fields
   * are copied, so a correction made on the service user is not undone by an unrelated edit.
   */
  private async syncPreAdmissionServiceUser(
    tx: Prisma.TransactionClient,
    enquiry: Prisma.EnquiryGetPayload<object>,
    changedKeys: string[],
    userId: string,
  ) {
    if (!enquiry.convertedServiceUserId) return;
    const changed = (k: string) => changedKeys.includes(k);
    const personKeys = [
      'firstName', 'lastName', 'dateOfBirth', 'locationId', 'fundingTypeId', 'addressLine', 'postcode', 'latitude', 'longitude',
    ];
    if (!personKeys.some(changed)) return;
    const su = await tx.serviceUser.findFirst({
      // A4: only a person made from this enquiry follows its edits. An existing person the enquiry
      // was linked to ("Link to existing person") keeps their own details.
      where: { id: enquiry.convertedServiceUserId, deletedAt: null, sourceEnquiryId: enquiry.id, status: { code: 'PRE_ADMISSION' } },
      select: { id: true },
    });
    if (!su) return;

    await tx.serviceUser.update({
      where: { id: su.id },
      data: {
        ...(changed('firstName') ? { firstName: enquiry.firstName } : {}),
        ...(changed('lastName') ? { lastName: enquiry.lastName } : {}),
        ...(changed('dateOfBirth') ? { dateOfBirth: enquiry.dateOfBirth } : {}),
        ...(changed('locationId') ? { locationId: enquiry.locationId } : {}),
        ...(changed('fundingTypeId') ? { fundingTypeId: enquiry.fundingTypeId } : {}),
        updatedById: userId,
      },
    });
    if (changed('locationId')) {
      await tx.serviceUserAssignment.updateMany({
        where: { serviceUserId: su.id, deletedAt: null },
        data: { locationId: enquiry.locationId },
      });
    }
    if (changed('addressLine') || changed('postcode') || changed('latitude') || changed('longitude')) {
      const coords = changed('latitude') || changed('longitude');
      await tx.serviceUserAddress.upsert({
        where: { serviceUserId: su.id },
        update: {
          ...(changed('addressLine') ? { addressLine1: enquiry.addressLine } : {}),
          ...(changed('postcode') ? { postcode: enquiry.postcode } : {}),
          ...(coords ? { latitude: enquiry.latitude, longitude: enquiry.longitude } : {}),
        },
        create: {
          serviceUserId: su.id,
          addressLine1: enquiry.addressLine,
          postcode: enquiry.postcode,
          latitude: enquiry.latitude,
          longitude: enquiry.longitude,
        },
      });
    }
  }

  async addNote(actor: RequestUser, id: string, dto: EnquiryNoteDto, meta?: RequestAuditMeta) {
    const userId = actor.id;
    return this.prisma.$transaction(async tx => {
      const existing = await this.getInScope(actor, id, tx);

      await tx.enquiryEvent.create({ data: { enquiryId: id, action: 'Note', note: dto.note, userId } });
      const updated = await tx.enquiry.findFirstOrThrow({ where: { id }, include: { events: true } });

      await this.audit.logAudit({
        tx,
        userId,
        module: AuditModule.CRM,
        action: AuditAction.ENQUIRY_NOTE_ADDED,
        eventType: AuditEventType.UPDATE,
        recordType: 'Enquiry',
        recordId: id,
        description: `Note added to enquiry ${existing.referenceNumber}`,
        ipAddress: meta?.ipAddress ?? undefined,
        userAgent: meta?.userAgent ?? undefined,
      });

      const [data] = await this.present([updated]);
      return { message: 'Note added', data };
    });
  }

  async remove(actor: RequestUser, id: string, meta?: RequestAuditMeta) {
    const userId = actor.id;
    return this.prisma.$transaction(async tx => {
      const before = await this.getInScope(actor, id, tx);

      await tx.enquiry.update({
        where: { id },
        data: { deletedAt: new Date(), deletedById: userId, isActive: false },
      });

      await this.audit.logAudit({
        tx,
        userId,
        module: AuditModule.CRM,
        action: AuditAction.ENQUIRY_DELETED,
        eventType: AuditEventType.DELETE,
        recordType: 'Enquiry',
        recordId: id,
        description: `Enquiry ${before.referenceNumber} deleted`,
        ipAddress: meta?.ipAddress ?? undefined,
        userAgent: meta?.userAgent ?? undefined,
      });

      return { message: 'Enquiry deleted', data: { id } };
    });
  }
}
