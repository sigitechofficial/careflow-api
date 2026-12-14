import {
  BadRequestException,
  ConflictException,
  Injectable,
} from '@nestjs/common';
import {
  AuditEventType,
  EnquiryKind,
  EnquiryLostReason,
  EnquiryStage,
  Prisma,
  ReferralEmailStatus,
} from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { AuditLogsService } from '../audit-logs/audit-logs.service';
import { AuditModule } from '../audit-logs/enums/audit-module.enum';
import { AuditAction } from '../audit-logs/enums/audit-action.enum';
import { auditSnapshot } from '../common/utils/audit-snapshot.util';
import type { RequestAuditMeta } from '../common/utils/request-audit-meta.util';
import type { RequestUser } from '../common/decorators/current-user.decorator';
import { CrmService } from './crm.service';
import type { FurtherReferralDto } from './dto/enquiry-merge.dto';
import { findOpenEnquiryMatches } from './open-enquiry-match.util';

const CLOSED_STAGES: EnquiryStage[] = [EnquiryStage.WON, EnquiryStage.LOST];
type Tx = Prisma.TransactionClient;

/** Fields copied from the merged enquiry onto the kept one only where the kept one has nothing. */
const FILL_BLANK_FIELDS = [
  'dateOfBirth',
  'nhsNumber',
  'addressLine',
  'postcode',
  'latitude',
  'longitude',
  'contactName',
  'contactRelationship',
  'contactPhone',
  'contactEmail',
  'needs',
  'hoursPerWeek',
  'visitsPerDay',
  'requestedStartDate',
  'fundingType',
  'fundingTypeId',
  'funderName',
  'ownerId',
  'assessmentAt',
  'assessorId',
  'assessmentLocation',
  'nextAction',
] as const;

const parseDate = (v: string | null | undefined): Date | null => {
  if (!v) return null;
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) throw new BadRequestException('Invalid date');
  return d;
};

const referrerOf = (r: {
  referringOrganisation: string | null;
  contactName: string | null;
  contactRelationship?: string | null;
}) =>
  r.referringOrganisation ??
  (r.contactName
    ? `${r.contactName}${r.contactRelationship ? ` (${r.contactRelationship})` : ''}`
    : null);

/**
 * A4b: one open enquiry per person.
 * - "Add to this referral": another referral for someone whose enquiry is open becomes a further
 *   referral on that enquiry (from the enquiry form or the referral inbox), never a second enquiry.
 * - Merge: two open enquiries that turn out to be the same person become one. Staff choose which to
 *   keep; the other is closed as LOST / MERGED ("Merged into ENQ-…"), never deleted, and its work
 *   moves to the kept one. Two different service users are never merged here (a separate job).
 */
@Injectable()
export class EnquiryMergeService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditLogsService,
    private readonly crm: CrmService,
  ) {}

  /* ─── Add to this referral ─────────────────────────────────────────── */

  async addFurtherReferral(
    actor: RequestUser,
    enquiryId: string,
    dto: FurtherReferralDto,
    meta?: RequestAuditMeta,
    opts: { referralEmailId?: string | null; tx?: Tx; system?: boolean } = {},
  ) {
    const work = async (tx: Tx) => {
      const enquiry = await this.crm.lockInScope(actor, enquiryId, tx);
      if (CLOSED_STAGES.includes(enquiry.stage)) {
        throw new ConflictException({
          code: 'ENQUIRY_CLOSED',
          message: `${enquiry.referenceNumber} is ${enquiry.stage === EnquiryStage.WON ? 'won' : 'closed'}, so a referral is not added to it. Create a new enquiry instead.`,
        });
      }
      const row = await tx.enquiryFurtherReferral.create({
        data: {
          enquiryId,
          kind: dto.kind ?? EnquiryKind.REFERRAL,
          source: dto.source ?? 'OTHER',
          referringOrganisation: dto.referringOrganisation ?? null,
          referrerRole: dto.referrerRole ?? null,
          referralReference: dto.referralReference ?? null,
          referralDate: parseDate(dto.referralDate),
          contactName: dto.contactName ?? null,
          contactRelationship: dto.contactRelationship ?? null,
          contactPhone: dto.contactPhone ?? null,
          contactEmail: dto.contactEmail ?? null,
          receivedAt: parseDate(dto.receivedAt) ?? new Date(),
          reason: dto.needs ?? null,
          hoursPerWeek: dto.hoursPerWeek ?? null,
          visitsPerDay: dto.visitsPerDay ?? null,
          requestedStartDate: parseDate(dto.requestedStartDate),
          notes: dto.notes ?? null,
          referralEmailId: opts.referralEmailId ?? null,
          createdById: opts.system ? null : actor.id,
        },
      });
      if (opts.referralEmailId) {
        await tx.referralEmail.update({
          where: { id: opts.referralEmailId },
          data: {
            enquiryId,
            status: ReferralEmailStatus.ENQUIRY_CREATED,
            handledById: opts.system ? null : actor.id,
            handledAt: new Date(),
          },
        });
      }
      const who = referrerOf(row) ?? 'Referrer not recorded';
      const hours =
        row.hoursPerWeek != null ? `${row.hoursPerWeek} h/week` : null;
      await tx.enquiryEvent.create({
        data: {
          enquiryId,
          action: 'Further referral added',
          note: [
            who,
            hours,
            row.reason?.slice(0, 300),
            opts.referralEmailId ? 'from the referral inbox' : null,
          ]
            .filter(Boolean)
            .join(' · '),
          userId: opts.system ? null : actor.id,
        },
      });
      await this.audit.logAudit({
        tx,
        userId: opts.system ? null : actor.id,
        module: AuditModule.CRM,
        action: AuditAction.ENQUIRY_FURTHER_REFERRAL_ADDED,
        eventType: AuditEventType.CREATE,
        recordType: 'Enquiry',
        recordId: enquiryId,
        description: `Further referral added to ${enquiry.referenceNumber}`,
        newValues: auditSnapshot({
          furtherReferralId: row.id,
          referredBy: who,
          hoursPerWeek: row.hoursPerWeek,
          referralEmailId: row.referralEmailId,
        }),
        ipAddress: meta?.ipAddress ?? undefined,
        userAgent: meta?.userAgent ?? undefined,
      });
      return {
        message: `Added to ${enquiry.referenceNumber} as a further referral`,
        data: {
          enquiryId,
          referenceNumber: enquiry.referenceNumber,
          furtherReferralId: row.id,
        },
      };
    };
    return opts.tx ? work(opts.tx) : this.prisma.$transaction(work);
  }

  /** Further referrals on an enquiry, newest first (enquiry page). */
  async furtherReferrals(
    enquiryId: string,
    db: Pick<Tx, 'enquiryFurtherReferral' | 'enquiry' | 'user'> = this.prisma,
  ) {
    const rows = await db.enquiryFurtherReferral.findMany({
      where: { enquiryId },
      orderBy: [{ receivedAt: 'desc' }, { createdAt: 'desc' }],
    });
    const fromIds = rows
      .map((r) => r.mergedFromEnquiryId)
      .filter((v): v is string => !!v);
    const from = fromIds.length
      ? new Map(
          (
            await db.enquiry.findMany({
              where: { id: { in: fromIds } },
              select: { id: true, referenceNumber: true },
            })
          ).map((e) => [e.id, e.referenceNumber]),
        )
      : new Map<string, string>();
    const userIds = rows
      .map((r) => r.createdById)
      .filter((v): v is string => !!v);
    const users = userIds.length
      ? new Map(
          (
            await db.user.findMany({
              where: { id: { in: userIds } },
              select: { id: true, firstName: true, lastName: true },
            })
          ).map((u) => [
            u.id,
            `${u.firstName ?? ''} ${u.lastName ?? ''}`.trim(),
          ]),
        )
      : new Map<string, string>();
    return rows.map((r) => ({
      id: r.id,
      kind: r.kind,
      source: r.source,
      referredBy: referrerOf(r),
      referringOrganisation: r.referringOrganisation,
      referrerRole: r.referrerRole,
      referralReference: r.referralReference,
      referralDate: r.referralDate?.toISOString() ?? null,
      contactName: r.contactName,
      contactRelationship: r.contactRelationship,
      contactPhone: r.contactPhone,
      contactEmail: r.contactEmail,
      receivedAt: r.receivedAt.toISOString(),
      reason: r.reason,
      hoursPerWeek: r.hoursPerWeek,
      visitsPerDay: r.visitsPerDay,
      requestedStartDate: r.requestedStartDate?.toISOString() ?? null,
      notes: r.notes,
      referralEmailId: r.referralEmailId,
      mergedFrom: r.mergedFromEnquiryId
        ? {
            id: r.mergedFromEnquiryId,
            referenceNumber: from.get(r.mergedFromEnquiryId) ?? null,
          }
        : null,
      addedBy: r.createdById ? (users.get(r.createdById) ?? null) : null,
      createdAt: r.createdAt.toISOString(),
    }));
  }

  /** The enquiry page's A4b parts: further referrals, and what it was merged into or from. */
  async enquiryExtras(enquiryId: string) {
    const [furtherReferrals, row, mergedFrom] = await Promise.all([
      this.furtherReferrals(enquiryId),
      this.prisma.enquiry.findUnique({
        where: { id: enquiryId },
        select: { mergedInto: { select: { id: true, referenceNumber: true } } },
      }),
      this.prisma.enquiry.findMany({
        where: { mergedIntoEnquiryId: enquiryId },
        select: { id: true, referenceNumber: true, mergedAt: true },
        orderBy: { mergedAt: 'asc' },
      }),
    ]);
    return {
      furtherReferrals,
      mergedInto: row?.mergedInto ?? null,
      mergedFrom: mergedFrom.map((m) => ({
        id: m.id,
        referenceNumber: m.referenceNumber,
        mergedAt: m.mergedAt?.toISOString() ?? null,
      })),
    };
  }

  /* ─── Merge ────────────────────────────────────────────────────────── */

  /** Other OPEN enquiries for the same person, each side by side with this one. */
  async possibleDuplicates(actor: RequestUser, id: string) {
    const enquiry = await this.crm.getInScope(actor, id);
    if (CLOSED_STAGES.includes(enquiry.stage))
      return { data: { current: null, candidates: [] } };
    const matches = await findOpenEnquiryMatches(this.prisma, enquiry, {
      scope: this.crm.scopeWhere(actor),
      excludeIds: [id],
    });
    if (!matches.length) return { data: { current: null, candidates: [] } };
    const cards = await this.sideBySide([id, ...matches.map((m) => m.id)]);
    return {
      data: {
        current: cards.get(id) ?? null,
        candidates: matches.map((m) => ({
          ...cards.get(m.id)!,
          reasons: m.reasons,
          match: m.match,
          strong: m.strong,
        })),
      },
    };
  }

  /** What staff compare before choosing which enquiry to keep: referrer, dates, stage, quote, assessment. */
  private async sideBySide(ids: string[]) {
    const rows = await this.prisma.enquiry.findMany({
      where: { id: { in: ids } },
      select: {
        id: true,
        referenceNumber: true,
        kind: true,
        stage: true,
        firstName: true,
        lastName: true,
        dateOfBirth: true,
        postcode: true,
        nhsNumber: true,
        referringOrganisation: true,
        referrerRole: true,
        contactName: true,
        contactRelationship: true,
        source: true,
        needs: true,
        hoursPerWeek: true,
        visitsPerDay: true,
        receivedAt: true,
        createdAt: true,
        nextFollowUpAt: true,
        assessmentAt: true,
        convertedServiceUserId: true,
        acceptedQuotationVersionId: true,
        quotations: {
          where: { deletedAt: null },
          select: {
            quotationNumber: true,
            versions: {
              orderBy: { versionNumber: 'desc' },
              take: 1,
              select: {
                id: true,
                versionNumber: true,
                status: true,
                weeklyTotal: true,
              },
            },
          },
        },
        _count: { select: { events: true, furtherReferrals: true } },
      },
    });
    const suIds = rows
      .map((r) => r.convertedServiceUserId)
      .filter((v): v is string => !!v);
    const [people, assessments] = await Promise.all([
      suIds.length
        ? this.prisma.serviceUser.findMany({
            where: { id: { in: suIds } },
            select: {
              id: true,
              firstName: true,
              lastName: true,
              status: { select: { code: true, name: true } },
            },
          })
        : [],
      suIds.length
        ? this.prisma.initialAssessmentSubmission.findMany({
            where: {
              serviceUserId: { in: suIds },
              deletedAt: null,
              status: { notIn: ['ARCHIVED', 'CANCELLED'] },
            },
            orderBy: { updatedAt: 'desc' },
            distinct: ['serviceUserId'],
            select: { serviceUserId: true, status: true, updatedAt: true },
          })
        : [],
    ]);
    const person = new Map(people.map((p) => [p.id, p]));
    const assessment = new Map(assessments.map((a) => [a.serviceUserId, a]));
    return new Map(
      rows.map((r) => {
        const su = r.convertedServiceUserId
          ? person.get(r.convertedServiceUserId)
          : undefined;
        const ia = r.convertedServiceUserId
          ? assessment.get(r.convertedServiceUserId)
          : undefined;
        return [
          r.id,
          {
            id: r.id,
            referenceNumber: r.referenceNumber,
            kind: r.kind,
            stage: r.stage,
            name: `${r.firstName} ${r.lastName}`,
            dateOfBirth: r.dateOfBirth?.toISOString().slice(0, 10) ?? null,
            postcode: r.postcode,
            nhsNumber: r.nhsNumber,
            referredBy: referrerOf(r),
            referrerRole: r.referrerRole,
            source: r.source,
            reason: r.needs,
            hoursPerWeek: r.hoursPerWeek,
            visitsPerDay: r.visitsPerDay,
            receivedAt: r.receivedAt?.toISOString() ?? null,
            createdAt: r.createdAt.toISOString(),
            nextFollowUpAt: r.nextFollowUpAt?.toISOString() ?? null,
            assessmentAt: r.assessmentAt?.toISOString() ?? null,
            quotes: r.quotations.map((q) => ({
              quotationNumber: q.quotationNumber,
              versionNumber: q.versions[0]?.versionNumber ?? null,
              status: q.versions[0]?.status ?? null,
              weeklyTotal: q.versions[0]
                ? Number(q.versions[0].weeklyTotal)
                : null,
              accepted: Boolean(
                q.versions[0] &&
                q.versions[0].id === r.acceptedQuotationVersionId,
              ),
            })),
            serviceUser: su
              ? {
                  id: su.id,
                  name: `${su.firstName} ${su.lastName}`,
                  statusName: su.status?.name ?? null,
                }
              : null,
            assessment: ia
              ? { status: ia.status, updatedAt: ia.updatedAt.toISOString() }
              : null,
            activityCount: r._count.events,
            furtherReferralCount: r._count.furtherReferrals,
          },
        ] as const;
      }),
    );
  }

  /**
   * Merge `mergeId` into `keepId`. Both must be open. Everything worked on the merged enquiry moves to
   * the kept one (activity, quotes, referral emails and attachments, conversion steps, quote billing
   * carry-over, further referrals) and its referral details become a further referral; blank details
   * on the kept enquiry are filled from it. The merged enquiry is closed as LOST / MERGED and points
   * at the kept one.
   */
  async merge(
    actor: RequestUser,
    keepId: string,
    mergeId: string,
    meta?: RequestAuditMeta,
  ) {
    if (keepId === mergeId)
      throw new BadRequestException('Choose two different enquiries to merge.');
    return this.prisma.$transaction(async (tx) => {
      // Lock both rows in a fixed order so two merges of the same pair cannot deadlock or both run.
      const [firstId, secondId] = [keepId, mergeId].sort();
      const first = await this.crm.lockInScope(actor, firstId, tx);
      const second = await this.crm.lockInScope(actor, secondId, tx);
      const keep = first.id === keepId ? first : second;
      const other = first.id === keepId ? second : first;

      for (const e of [keep, other]) {
        if (CLOSED_STAGES.includes(e.stage)) {
          throw new ConflictException({
            code: 'ENQUIRY_CLOSED',
            message: `${e.referenceNumber} is ${e.stage === EnquiryStage.WON ? 'won' : 'closed'}. Only open enquiries are merged.`,
          });
        }
      }

      // Two different people already made from these enquiries: never merged here.
      if (
        keep.convertedServiceUserId &&
        other.convertedServiceUserId &&
        keep.convertedServiceUserId !== other.convertedServiceUserId
      ) {
        const people = await tx.serviceUser.findMany({
          where: {
            id: {
              in: [keep.convertedServiceUserId, other.convertedServiceUserId],
            },
          },
          select: {
            id: true,
            firstName: true,
            lastName: true,
            serviceUserNumber: true,
          },
        });
        throw new ConflictException({
          code: 'SERVICE_USER_MERGE_NEEDED',
          message: `${keep.referenceNumber} and ${other.referenceNumber} each already have their own service user record. Merging the service users is a separate job; these enquiries are left as they are.`,
          serviceUsers: people.map((p) => ({
            id: p.id,
            name: `${p.firstName} ${p.lastName}`,
            number: p.serviceUserNumber,
          })),
        });
      }

      // At most one accepted quote per enquiry (RP-06). Both accepted: staff decide which stands first.
      if (keep.acceptedQuotationVersionId && other.acceptedQuotationVersionId) {
        const versions = await tx.enquiryQuotationVersion.findMany({
          where: {
            id: {
              in: [
                keep.acceptedQuotationVersionId,
                other.acceptedQuotationVersionId,
              ],
            },
          },
          select: {
            versionNumber: true,
            quotation: { select: { quotationNumber: true } },
          },
        });
        throw new ConflictException({
          code: 'BOTH_QUOTES_ACCEPTED',
          message: `Both enquiries have an accepted quote (${versions.map((v) => `${v.quotation.quotationNumber} V${v.versionNumber}`).join(' and ')}). Withdraw the one that no longer applies, then merge.`,
        });
      }

      // 1. Move the merged enquiry's work to the kept one (before it is closed, so its closing stays on it).
      const move = {
        where: { enquiryId: other.id },
        data: { enquiryId: keep.id },
      };
      const events = await tx.enquiryEvent.updateMany(move);
      const quotations = await tx.enquiryQuotation.updateMany(move);
      await tx.enquiryQuotationVersion.updateMany(move);
      const emails = await tx.referralEmail.updateMany(move);
      const furtherReferrals = await tx.enquiryFurtherReferral.updateMany(move);
      const carryOvers = await tx.quoteBillingCarryOver.updateMany(move);
      // Conversion steps move unless the kept enquiry already has the same step for the same person.
      const keptSteps = await tx.conversionSideEffect.findMany({
        where: { enquiryId: keep.id },
        select: { serviceUserId: true, kind: true },
      });
      const taken = new Set(
        keptSteps.map((s) => `${s.serviceUserId}:${s.kind}`),
      );
      const steps = (
        await tx.conversionSideEffect.findMany({
          where: { enquiryId: other.id },
          select: { id: true, serviceUserId: true, kind: true },
        })
      ).filter((s) => !taken.has(`${s.serviceUserId}:${s.kind}`));
      if (steps.length)
        await tx.conversionSideEffect.updateMany({
          where: { id: { in: steps.map((s) => s.id) } },
          data: { enquiryId: keep.id },
        });

      // 2. The merged enquiry's referral details, kept as a further referral on the kept one.
      await tx.enquiryFurtherReferral.create({
        data: {
          enquiryId: keep.id,
          kind: other.kind,
          source: other.source,
          referringOrganisation: other.referringOrganisation,
          referrerRole: other.referrerRole,
          referralReference: other.referralReference,
          referralDate: other.referralDate,
          contactName: other.contactName,
          contactRelationship: other.contactRelationship,
          contactPhone: other.contactPhone,
          contactEmail: other.contactEmail,
          receivedAt: other.receivedAt ?? other.createdAt,
          reason: other.needs,
          hoursPerWeek: other.hoursPerWeek,
          visitsPerDay: other.visitsPerDay,
          requestedStartDate: other.requestedStartDate,
          notes: other.nextAction
            ? `Next action on ${other.referenceNumber}: ${other.nextAction}`
            : null,
          mergedFromEnquiryId: other.id,
          createdById: actor.id,
        },
      });

      // 3. Close the merged enquiry (LOST / MERGED, never deleted) and point it at the kept one.
      await this.crm.stages.transition(tx, {
        enquiryId: other.id,
        to: EnquiryStage.LOST,
        cause: 'MERGED',
        actor,
        note: `Merged into ${keep.referenceNumber}`,
        lost: {
          code: EnquiryLostReason.MERGED,
          detail: `Merged into ${keep.referenceNumber}`,
        },
        meta,
      });
      const now = new Date();
      const movedAccepted = other.acceptedQuotationVersionId;
      await tx.enquiry.update({
        where: { id: other.id },
        data: {
          mergedIntoEnquiryId: keep.id,
          mergedAt: now,
          mergedById: actor.id,
          nextFollowUpAt: null,
          ...(movedAccepted ? { acceptedQuotationVersionId: null } : {}),
        },
      });

      // 4. The kept enquiry: blanks filled, the earlier follow-up, care plans joined, the person and
      //    the accepted quote carried over when only the merged one had them.
      const fill: Record<string, unknown> = {};
      for (const k of FILL_BLANK_FIELDS) {
        const mine = keep[k] as unknown;
        const theirs = other[k] as unknown;
        if (
          (mine === null || mine === '' || mine === undefined) &&
          theirs !== null &&
          theirs !== undefined &&
          theirs !== ''
        )
          fill[k] = theirs;
      }
      if (
        other.nextFollowUpAt &&
        (!keep.nextFollowUpAt || other.nextFollowUpAt < keep.nextFollowUpAt)
      )
        fill.nextFollowUpAt = other.nextFollowUpAt;
      const plans = [
        ...new Set([...keep.carePlanFormIds, ...other.carePlanFormIds]),
      ];
      if (plans.length !== keep.carePlanFormIds.length)
        fill.carePlanFormIds = plans;
      if (!keep.convertedServiceUserId && other.convertedServiceUserId)
        fill.convertedServiceUserId = other.convertedServiceUserId;
      if (movedAccepted) fill.acceptedQuotationVersionId = movedAccepted;
      if (Object.keys(fill).length)
        await tx.enquiry.update({
          where: { id: keep.id },
          data: fill,
        });

      const moved = {
        activity: events.count,
        quotes: quotations.count,
        referralEmails: emails.count,
        furtherReferrals: furtherReferrals.count,
        conversionSteps: steps.length,
        billingCarryOver: carryOvers.count,
      };
      const movedWords = [
        moved.activity &&
          `${moved.activity} activity entr${moved.activity === 1 ? 'y' : 'ies'}`,
        moved.quotes && `${moved.quotes} quote${moved.quotes === 1 ? '' : 's'}`,
        moved.referralEmails &&
          `${moved.referralEmails} referral email${moved.referralEmails === 1 ? '' : 's'} with attachments`,
        moved.furtherReferrals &&
          `${moved.furtherReferrals} further referral${moved.furtherReferrals === 1 ? '' : 's'}`,
        fill.convertedServiceUserId ? 'the link to the service user' : null,
      ].filter(Boolean);
      await tx.enquiryEvent.create({
        data: {
          enquiryId: keep.id,
          action: `Merged with ${other.referenceNumber}`,
          note: `${other.referenceNumber} was merged into this enquiry and closed.${movedWords.length ? ` Moved here: ${movedWords.join(', ')}.` : ''} Its referral details are kept as a further referral.`,
          userId: actor.id,
        },
      });
      await tx.enquiryEvent.create({
        data: {
          enquiryId: other.id,
          action: `Merged into ${keep.referenceNumber}`,
          note: `Continue on ${keep.referenceNumber}; this enquiry's work was moved there.`,
          userId: actor.id,
        },
      });
      await this.audit.logAudit({
        tx,
        userId: actor.id,
        module: AuditModule.CRM,
        action: AuditAction.ENQUIRY_MERGED,
        eventType: AuditEventType.UPDATE,
        recordType: 'Enquiry',
        recordId: keep.id,
        description: `Enquiry ${other.referenceNumber} merged into ${keep.referenceNumber}`,
        oldValues: auditSnapshot({
          mergedStage: other.stage,
          keptFieldsBefore: Object.fromEntries(
            Object.keys(fill).map((k) => [k, keep[k as keyof typeof keep]]),
          ),
        }),
        newValues: auditSnapshot({
          keptEnquiryId: keep.id,
          mergedEnquiryId: other.id,
          filled: Object.keys(fill),
        }),
        metadata: {
          keptEnquiryId: keep.id,
          keptReference: keep.referenceNumber,
          mergedEnquiryId: other.id,
          mergedReference: other.referenceNumber,
          moved,
          mergedAt: now.toISOString(),
        },
        ipAddress: meta?.ipAddress ?? undefined,
        userAgent: meta?.userAgent ?? undefined,
      });
      return {
        message: `${other.referenceNumber} merged into ${keep.referenceNumber}`,
        data: {
          keptId: keep.id,
          keptReference: keep.referenceNumber,
          mergedId: other.id,
          mergedReference: other.referenceNumber,
          moved,
        },
      };
    });
  }
}
