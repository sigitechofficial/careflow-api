import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { ApprovalKind, AuditEventType, BillingFrequency, FundingStatus, Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { ApprovalsService } from '../approvals/approvals.service';
import { fundingApprovalSnapshot } from '../service-user-funding/funding-transitions.util';
import { AuditLogsService } from '../audit-logs/audit-logs.service';
import { AuditModule } from '../audit-logs/enums/audit-module.enum';
import { AuditAction } from '../audit-logs/enums/audit-action.enum';
import { OrgScopeService } from '../common/org-scope/org-scope.service';
import type { RequestUser } from '../common/decorators/current-user.decorator';
import type { RequestAuditMeta } from '../common/utils/request-audit-meta.util';
import { operationalTodayIso } from '../common/utils/operational-day.util';
import { OrganisationGeneralSettingsService } from '../organisation-general-settings/organisation-general-settings.service';
import { mondayOnOrAfter } from '../crm/quotations/quote-pricing.util';
import { ChargeCardsService } from './billing-cards.service';
import { VisitReconciliationsService } from './visit-reconciliations.service';
import { pickBestMatchingChargeCard } from './charge-card-assignment.util';
import { buildFundingSplits } from './billing-run.util';
import { shouldUsePerFunderChargeCards } from './multi-funder-charge.util';
import {
  assertFundingSplitCoverage,
  findFundingSplitCoverageViolations,
  loadSplitCoverageLines,
  lockServiceUserFunding,
} from './funding-contract.util';
import {
  buildQuoteChargeRules,
  compareQuoteWithChargeCard,
  frozenQuoteRates,
  planAgreedCharges,
  planQuoteFundingLines,
  quotePatternInputs,
  resolveInvoiceBillingFrequency,
  type InvoiceFrequencySource,
  type ParityRow,
  type PlannedFundingLine,
  type QuoteSnapshotLike,
} from './quote-billing-carry-over.util';
import { assessQuoteBillingReadiness, clientPayerOf, type QuoteBillingReadiness } from './quote-billing-readiness.util';

type Tx = Prisma.TransactionClient;

const versionInclude = {
  patterns: { orderBy: { sortOrder: 'asc' as const } },
  fundings: { orderBy: { sortOrder: 'asc' as const } },
  extras: { orderBy: { sortOrder: 'asc' as const } },
  quotation: { select: { id: true, enquiryId: true, quotationNumber: true, isCurrent: true, deletedAt: true } },
} satisfies Prisma.EnquiryQuotationVersionInclude;
type VersionRow = Prisma.EnquiryQuotationVersionGetPayload<{ include: typeof versionInclude }>;

const isoDay = (d: Date | null | undefined) => (d ? d.toISOString().slice(0, 10) : null);
const toDay = (iso: string) => new Date(`${iso}T00:00:00.000Z`);

/** What the carry-over did, stored on QuoteBillingCarryOver.summary and returned to the caller. */
export type QuoteBillingCarryOverSummary = {
  quotation: { versionId: string; quotationNumber: string; versionNumber: number; acceptedAt: string | null };
  startDate: string;
  endDate: string | null;
  fundingLines: Array<{
    fundingId: string;
    payerKey: string;
    payer: string;
    splitPercent: string | null;
    status: FundingStatus;
    created: boolean;
  }>;
  /** Set when funding lines were not created, with the reason. */
  fundingNotCarried: string | null;
  chargeCard: { id: string; code: string; rules: number; created: boolean } | null;
  agreedCharges: Array<{ id: string; kind: string; description: string; created: boolean }>;
  privateFunder: { id: string; name: string; created: boolean } | null;
  invoiceBillingFrequency: { value: BillingFrequency; source: InvoiceFrequencySource | 'UNCHANGED' };
  /** Things a person should look at (approximations, rates the card cannot hold, missing funders…). */
  issues: string[];
};

export type QuoteBillingCarryOverResult =
  | { status: 'NO_ACCEPTED_QUOTE' }
  | { status: 'OTHER_VERSION_APPLIED'; quotationVersionId: string }
  | {
      status: 'APPLIED' | 'ALREADY_APPLIED';
      quotationVersionId: string;
      carryOverId: string;
      summary: QuoteBillingCarryOverSummary;
    };

/**
 * RP-19: carry an accepted quotation into billing — funding lines from its payers, a service-user
 * charge card from its frozen rates, agreed charges from its extras — in the conversion
 * transaction. Every part is keyed to the quotation version (and payer / extra), so running it again
 * creates only what is missing and never duplicates. Also answers "does billing match the quote?".
 */
@Injectable()
export class QuoteBillingCarryOverService {
  private readonly logger = new Logger(QuoteBillingCarryOverService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditLogsService,
    private readonly orgScope: OrgScopeService,
    private readonly orgSettings: OrganisationGeneralSettingsService,
    private readonly chargeCards: ChargeCardsService,
    private readonly visitReconciliations: VisitReconciliationsService,
    private readonly approvals: ApprovalsService,
  ) {}

  /* ─── which version ─────────────────────────────────────────────────── */

  /** The given version (must be ACCEPTED and on this enquiry), else the enquiry's most recent accepted one. */
  private async acceptedVersion(
    tx: Tx,
    enquiryId: string,
    versionId?: string | null,
  ): Promise<VersionRow | null> {
    if (versionId) {
      const v = await tx.enquiryQuotationVersion.findFirst({
        where: { id: versionId, quotation: { enquiryId, deletedAt: null } },
        include: versionInclude,
      });
      if (!v) throw new NotFoundException('Quotation version not found on this enquiry');
      if (v.status !== 'ACCEPTED') {
        throw new ConflictException("Only an accepted quotation can be carried into billing");
      }
      return v;
    }
    // RP-06: the enquiry's one accepted quote (a database rule), never a guess between versions.
    const enquiry = await tx.enquiry.findUnique({ where: { id: enquiryId }, select: { acceptedQuotationVersionId: true } });
    if (!enquiry?.acceptedQuotationVersionId) return null;
    return tx.enquiryQuotationVersion.findFirst({
      where: { id: enquiry.acceptedQuotationVersionId, status: 'ACCEPTED' },
      include: versionInclude,
    });
  }

  /* ─── carry-over ────────────────────────────────────────────────────── */

  /**
   * Run inside the conversion transaction (CrmService.convert) or the
   * explicit "Apply accepted quote" action. Takes the person's funding lock first (RP-21).
   */
  async applyInTx(
    tx: Tx,
    input: {
      actorId: string;
      serviceUserId: string;
      enquiryId: string;
      quotationVersionId?: string | null;
      meta?: RequestAuditMeta;
    },
  ): Promise<QuoteBillingCarryOverResult> {
    const { actorId, serviceUserId, enquiryId } = input;
    await lockServiceUserFunding(tx, serviceUserId);
    const version = await this.acceptedVersion(tx, enquiryId, input.quotationVersionId);
    if (!version) return { status: 'NO_ACCEPTED_QUOTE' };

    const other = await tx.quoteBillingCarryOver.findFirst({
      where: { serviceUserId, quotationVersionId: { not: version.id } },
      select: { quotationVersionId: true },
    });
    if (other) return { status: 'OTHER_VERSION_APPLIED', quotationVersionId: other.quotationVersionId };
    const previous = await tx.quoteBillingCarryOver.findUnique({ where: { quotationVersionId: version.id } });
    if (previous && previous.serviceUserId !== serviceUserId) {
      throw new ConflictException("This quotation is already carried into another service user's billing");
    }

    const [enquiry, su, timeZone] = await Promise.all([
      tx.enquiry.findUniqueOrThrow({ where: { id: enquiryId } }),
      tx.serviceUser.findUniqueOrThrow({
        where: { id: serviceUserId },
        select: {
          id: true,
          firstName: true,
          lastName: true,
          preferredName: true,
          locationId: true,
          careLevel: true,
          serviceStartDate: true,
          defaultChargeCardId: true,
          invoiceBillingFrequency: true,
        },
      }),
      this.orgSettings.getOperationalTimezone(),
    ]);
    const suName = `${su.firstName} ${su.lastName}`.trim();
    const label = `${version.quotation.quotationNumber} V${version.versionNumber}`;
    const now = new Date();
    const todayIso = operationalTodayIso(now, timeZone);
    const startIso = isoDay(version.proposedStartDate) ?? isoDay(su.serviceStartDate) ?? todayIso;
    const endIso = isoDay(version.proposedEndDate);
    const startDate = toDay(startIso);
    const endDate = endIso ? toDay(endIso) : null;
    const issues: string[] = [];

    const snapshot = (version.pricingSnapshot ?? null) as QuoteSnapshotLike | null;
    const frozen = frozenQuoteRates(version);
    const patterns = quotePatternInputs(version.patterns);

    /* ready to bill? (named client payer; council-funded referrals not silently billed to the client) */
    const readiness = await this.readinessFor(tx, version, enquiry.fundingTypeId);
    if (!readiness.ready) {
      throw new ConflictException({
        message: `Billing cannot be set up from ${label} yet. ${readiness.blockers.map((b) => b.message).join(' ')}`,
        code: 'QUOTE_BILLING_NOT_READY',
        blockers: readiness.blockers,
      });
    }
    const payer = clientPayerOf(version);

    /* who pays */
    const fundingPlan = planQuoteFundingLines({
      fundings: version.fundings.map((f) => ({ ...f, payerType: f.payerType, method: f.method, status: f.status })),
      fundingCategory: version.fundingCategory,
      weeklyTotal: snapshot?.pricing?.weeklyTotal ?? version.weeklyTotal,
      clientWeeklyLiability: snapshot?.pricing?.clientWeeklyLiability ?? version.clientWeeklyLiability,
    });
    issues.push(...fundingPlan.issues);

    const fundingTypes = await tx.fundingType.findMany({ where: { deletedAt: null, isActive: true } });
    const typeByCode = new Map(fundingTypes.map((t) => [t.code, t.id]));
    const funderIds = [...new Set(fundingPlan.lines.map((l) => l.funderId).filter((x): x is string => !!x))];
    const knownFunders = await tx.funder.findMany({
      where: { id: { in: funderIds }, deletedAt: null },
      include: {
        defaultInvoiceTemplate: { select: { billingFrequency: true, deletedAt: true } },
        defaultChargeCard: { select: { billingFrequency: true, deletedAt: true } },
      },
    });
    const funderById = new Map(knownFunders.map((f) => [f.id, f]));
    // A third-party payer typed by name only: use the funder of that exact name when there is just one.
    for (const line of fundingPlan.lines) {
      if (line.payerType === 'PRIVATE_CLIENT' || line.funderId || !line.payerName?.trim()) continue;
      const matches = await tx.funder.findMany({
        // Organisation funders only: another person's private payer account is never matched.
        where: {
          deletedAt: null,
          isActive: true,
          privateClientServiceUserId: null,
          name: { equals: line.payerName.trim(), mode: 'insensitive' },
        },
        include: {
          defaultInvoiceTemplate: { select: { billingFrequency: true, deletedAt: true } },
          defaultChargeCard: { select: { billingFrequency: true, deletedAt: true } },
        },
        take: 2,
      });
      if (matches.length === 1) {
        line.funderId = matches[0]!.id;
        funderById.set(matches[0]!.id, matches[0]!);
      }
    }
    for (const line of fundingPlan.lines) {
      if (line.payerType !== 'PRIVATE_CLIENT' && !line.funderId) {
        issues.push(
          `${line.payerName || line.payerType.replace('_', ' ').toLowerCase()}: no funder record on the quote; choose the funder on the funding line before invoicing.`,
        );
      }
    }

    /* how often invoiced (RP-29) */
    const primaryPlanned = fundingPlan.lines.find((l) => l.isPrimary) ?? null;
    const primaryFunder = primaryPlanned?.funderId ? funderById.get(primaryPlanned.funderId) : undefined;
    const quoteCardId = frozen.legacyCardId ?? version.chargeCardId ?? null;
    const quoteCard = quoteCardId
      ? await tx.chargeCard.findFirst({ where: { id: quoteCardId, deletedAt: null }, select: { billingFrequency: true } })
      : null;
    const matchContext = {
      serviceUserId: su.id,
      locationId: su.locationId,
      fundingId: null,
      funderId: primaryFunder?.id ?? null,
      packageName: null,
      householdKey: null,
      serviceTypeKey: su.careLevel === 'COMPLEX' ? 'Complex care' : su.careLevel === 'STANDARD' ? 'Standard care' : null,
    };
    const sharedCards = await tx.chargeCard.findMany({ where: { deletedAt: null, assignmentLevel: { not: 'SERVICE_USER' } } });
    // The main payer's card: its own default, else a card attached to that funder (Charge cards → attach to funder).
    const funderCard = primaryFunder
      ? primaryFunder.defaultChargeCard && !primaryFunder.defaultChargeCard.deletedAt
        ? primaryFunder.defaultChargeCard
        : pickBestMatchingChargeCard(matchContext, sharedCards.filter((c) => c.assignmentLevel === 'FUNDER'))
      : null;
    const fallbackCard = pickBestMatchingChargeCard(
      { ...matchContext, funderId: null },
      sharedCards.filter((c) => c.assignmentLevel !== 'FUNDER'),
    );
    const frequency = resolveInvoiceBillingFrequency({
      primaryFunderTemplateFrequency: primaryFunder?.defaultInvoiceTemplate?.deletedAt
        ? null
        : primaryFunder?.defaultInvoiceTemplate?.billingFrequency,
      primaryFunderCardFrequency: funderCard?.billingFrequency,
      quoteCardFrequency: quoteCard?.billingFrequency,
      fallbackCardFrequency: fallbackCard?.billingFrequency,
    });

    let created = false;

    /* the quoted rates: a service-user charge card for this version */
    // Worked out every run (pure), so the issues stay on the summary after the card exists.
    const cardPlan = frozen.legacyCardId ? null : buildQuoteChargeRules({ frozen, patterns });
    if (cardPlan) issues.push(...cardPlan.issues);
    if (frozen.legacyCardId) {
      issues.push(
        'This quote was priced from a shared charge card before quotes had their own rates; its rules were copied as they were when billing was set up.',
      );
    }
    let card = await tx.chargeCard.findUnique({
      where: { sourceQuotationVersionId: version.id },
      include: { _count: { select: { rules: true } } },
    });
    let cardCreated = false;
    if (!card) {
      let rules: Prisma.ChargeCardRuleCreateWithoutChargeCardInput[] = [];
      if (frozen.legacyCardId) {
        const source = await tx.chargeCardRule.findMany({ where: { chargeCardId: frozen.legacyCardId } });
        rules = source.map((r) => ({
          label: r.label,
          serviceType: r.serviceType,
          dayType: r.dayType,
          startTime: r.startTime,
          endTime: r.endTime,
          chargeMethod: r.chargeMethod,
          rateType: r.rateType,
          amount: r.amount,
          multiplier: r.multiplier,
          minimumMinutes: r.minimumMinutes,
          roundingRule: r.roundingRule,
          chargeableFlag: r.chargeableFlag,
          priority: r.priority,
          sortOrder: r.sortOrder,
        }));
      } else {
        rules = cardPlan!.rules.map((r) => ({
          label: r.label,
          dayType: r.dayType,
          chargeMethod: r.chargeMethod,
          rateType: r.rateType,
          amount: r.amount,
          minimumMinutes: r.minimumMinutes,
          chargeableFlag: true,
          priority: r.priority,
          sortOrder: r.sortOrder,
        }));
      }
      if (rules.length) {
        const baseCode = `Q-${version.quotation.quotationNumber}-V${version.versionNumber}`.toUpperCase();
        const taken = await tx.chargeCard.findUnique({ where: { code: baseCode }, select: { id: true } });
        card = await tx.chargeCard.create({
          data: {
            name: `${suName} — quoted rates (${label})`,
            code: taken ? `${baseCode}-${version.id.slice(0, 8).toUpperCase()}` : baseCode,
            assignmentLevel: 'SERVICE_USER',
            assignmentTargetId: su.id,
            assignmentLabel: su.preferredName?.trim() || suName,
            currency: version.currency || 'GBP',
            billingFrequency: frequency.frequency,
            defaultChargeMethod: 'HOURLY_PRO_RATA',
            status: 'ACTIVE',
            effectiveFrom: startDate,
            effectiveTo: endDate,
            notes: `Built from the rates on accepted quotation ${label}. Change prices by re-quoting or by an audited amendment of this card.`,
            createdById: actorId,
            sourceQuotationVersionId: version.id,
            rules: { create: rules },
          },
          include: { _count: { select: { rules: true } } },
        });
        cardCreated = true;
        created = true;
      }
    }

    /* private payer account */
    let privateFunder: { id: string; name: string; created: boolean } | null = null;
    const needsPrivate = fundingPlan.lines.some((l) => l.payerType === 'PRIVATE_CLIENT');
    if (needsPrivate) {
      const existing = await tx.funder.findUnique({ where: { privateClientServiceUserId: su.id } });
      if (existing) {
        privateFunder = { id: existing.id, name: existing.name, created: false };
      } else {
        const privateType = typeByCode.get('PRIVATE') ?? typeByCode.get('SELF_FUNDED') ?? null;
        // The payer named on the quote (readiness above guarantees it), never the enquiry contact.
        const f = await tx.funder.create({
          data: {
            name: `${payer.name!.trim()} (paying for ${suName})`,
            fundingTypeId: privateType,
            contactName: payer.name!.trim(),
            email: payer.email?.trim() || null,
            phone: payer.phone?.trim() || null,
            addressLine1: payer.addressLine1?.trim() || null,
            addressLine2: payer.addressLine2?.trim() || null,
            town: payer.town?.trim() || null,
            postcode: payer.postcode?.trim() || null,
            country: 'United Kingdom',
            notes: `Person / family payer for ${suName} (${payer.relationship?.trim()}), from accepted quotation ${label}. Visible only on ${suName}'s record.`,
            privateClientServiceUserId: su.id,
            createdById: actorId,
          },
        });
        privateFunder = { id: f.id, name: f.name, created: true };
        created = true;
      }
    }

    /* funding lines */
    const existingLines = await tx.serviceUserFunding.findMany({
      where: { sourceQuotationVersionId: version.id },
      include: { funder: { select: { name: true } } },
    });
    const missing = fundingPlan.lines.filter((l) => !existingLines.some((e) => e.sourceQuotationPayerKey === l.payerKey));
    let fundingNotCarried: string | null = null;
    const createdLines: Array<{ id: string; line: PlannedFundingLine; status: FundingStatus }> = [];
    if (missing.length) {
      const typeFor = (l: PlannedFundingLine): string | null => {
        const f = l.funderId ? funderById.get(l.funderId) : null;
        if (f?.fundingTypeId) return f.fundingTypeId;
        if (l.payerType === 'PRIVATE_CLIENT') return typeByCode.get('PRIVATE') ?? typeByCode.get('SELF_FUNDED') ?? null;
        return typeByCode.get(l.payerType) ?? typeByCode.get('UNKNOWN') ?? null;
      };
      const untyped = missing.filter((l) => !typeFor(l));
      // Simulate the split rule (RP-21) with the new lines before writing anything.
      const current = await loadSplitCoverageLines(tx, su.id);
      const violations = findFundingSplitCoverageViolations(
        [
          ...current,
          ...missing.map((l) => ({
            id: `new:${l.payerKey}`,
            label: l.payerName || (l.payerType === 'PRIVATE_CLIENT' ? 'Client' : l.payerType),
            startDate,
            endDate,
            splitPercent: l.splitPercent,
          })),
        ],
        [{ startDate, endDate }],
      );
      if (untyped.length) {
        fundingNotCarried = 'Set up funding types (Settings → Funding types) — no type matches the payers on the quote.';
      } else if (violations.length) {
        fundingNotCarried = `Funding already recorded for this person overlaps the quote's start (${startIso}): ${violations
          .map((v) => v.message)
          .join(' ')} End or adjust those lines, then use "Apply accepted quote" on the Funding tab.`;
      } else {
        for (const l of missing) {
          const isPrivate = l.payerType === 'PRIVATE_CLIENT';
          // RP-20 / RP-37: a third-party line confirmed on the quote is still a funding approval: it is
          // created Pending and asked for approval (below), so someone other than the person converting
          // approves it (or the organisation's policy lets it through as a single-person approval). The
          // client's own share was approved with the quote itself (quote approval, RP-07), so it starts
          // in force, recorded as approved by the quote's approver.
          const approvedWithQuote = isPrivate && l.agreed;
          const status: FundingStatus = approvedWithQuote
            ? startIso > todayIso
              ? FundingStatus.APPROVED
              : FundingStatus.ACTIVE
            : FundingStatus.PENDING;
          const funderId = isPrivate ? privateFunder!.id : l.funderId;
          const row = await tx.serviceUserFunding.create({
            data: {
              serviceUserId: su.id,
              fundingTypeId: typeFor(l)!,
              funderId,
              status,
              fundingReference: l.reference?.trim() || null,
              approvalReference: l.agreed
                ? isPrivate
                  ? `Accepted quotation ${label}`
                  : l.reference?.trim() || `Confirmed on quotation ${label}`
                : null,
              packageName: isPrivate ? null : l.payerName?.trim() || null,
              startDate,
              endDate,
              weeklyBudget: l.weeklyAmount,
              hourlyRate: frozen.hourlyRate,
              contributionAmount: l.contributionAmount,
              splitPercent: l.splitPercent,
              splitPriority: l.splitPriority,
              authorisedWeeklyHours: this.weeklyCarerHours(version),
              billingContactName: isPrivate ? payer.name?.trim() || null : null,
              billingContactEmail: isPrivate ? payer.email?.trim() || null : null,
              billingContactPhone: isPrivate ? payer.phone?.trim() || null : null,
              billingAddressLine1: isPrivate ? payer.addressLine1?.trim() || null : null,
              billingAddressLine2: isPrivate ? payer.addressLine2?.trim() || null : null,
              billingTown: isPrivate ? payer.town?.trim() || null : null,
              billingPostcode: isPrivate ? payer.postcode?.trim() || null : null,
              isPrimary: l.isPrimary,
              isActive: true,
              approvedAt: approvedWithQuote ? now : null,
              approvedById: approvedWithQuote ? (version.approvedById ?? actorId) : null,
              notes: [
                `Carried over from accepted quotation ${label}.`,
                l.agreed
                  ? isPrivate
                    ? 'Agreed by the client accepting the quote.'
                    : 'Funding was confirmed on the quote; it is waiting for approval by someone other than the person who converted the enquiry.'
                  : 'Funding was pending approval on the quote — approve it here once the funder confirms.',
                l.approximateSplit ? 'Split worked out from a £ amount on the quote.' : null,
              ]
                .filter(Boolean)
                .join(' '),
              defaultChargeCardId: card?.id ?? null,
              createdById: actorId,
              updatedById: actorId,
              sourceQuotationVersionId: version.id,
              sourceQuotationPayerKey: l.payerKey,
            },
          });
          createdLines.push({ id: row.id, line: l, status });
          if (!isPrivate && l.agreed) {
            // RP-37: ask for the funding approval in the same transaction (maker = the person converting).
            await this.approvals.request(tx, {
              kind: ApprovalKind.FUNDING,
              subjectType: 'ServiceUserFunding',
              subjectId: row.id,
              title: `Funding · ${[su.firstName, su.lastName].filter(Boolean).join(' ')} · ${l.payerName?.trim() || 'funder'}${l.weeklyAmount ? ` · £${new Prisma.Decimal(l.weeklyAmount).toFixed(2)} a week` : ''}`,
              amount: l.weeklyAmount ? new Prisma.Decimal(l.weeklyAmount) : null,
              snapshot: fundingApprovalSnapshot(row, { approvalReference: row.approvalReference, notes: null }),
              locationId: su.locationId ?? null,
              serviceUserId: su.id,
              actor: { id: actorId },
              preparedByIds: [actorId],
              reason: `Carried over from accepted quotation ${label}; funding confirmed on the quote`,
              actorApproves: false,
              meta: input.meta,
            });
          }
        }
        created = true;
        const primary = createdLines.find((c) => c.line.isPrimary);
        if (primary && existingLines.length === 0) {
          await tx.serviceUserFunding.updateMany({
            where: { serviceUserId: su.id, deletedAt: null, isPrimary: true, id: { not: primary.id } },
            data: { isPrimary: false, updatedById: actorId },
          });
          await tx.serviceUser.update({ where: { id: su.id }, data: { currentFundingId: primary.id } });
        }
        await assertFundingSplitCoverage(tx, su.id, [{ startDate, endDate }]);
      }
    }
    const allLines = await tx.serviceUserFunding.findMany({
      where: { sourceQuotationVersionId: version.id },
      include: { funder: { select: { name: true } } },
      orderBy: { splitPriority: 'asc' },
    });

    /* extras */
    const plannedCharges = planAgreedCharges(version.extras);
    const existingCharges = await tx.serviceUserAgreedCharge.findMany({
      where: { sourceQuotationExtraId: { in: version.extras.map((e) => e.id) } },
    });
    const liveLines = allLines.filter((l) => !l.deletedAt);
    const chargeLine =
      liveLines.find((l) => l.sourceQuotationPayerKey === 'client-remainder') ??
      liveLines.find((l) => l.funderId && l.funderId === privateFunder?.id) ??
      liveLines.find((l) => l.isPrimary) ??
      null;
    const agreedCharges: QuoteBillingCarryOverSummary['agreedCharges'] = existingCharges.map((c) => ({
      id: c.id,
      kind: c.kind,
      description: c.description,
      created: false,
    }));
    for (const c of plannedCharges) {
      if (existingCharges.some((e) => e.sourceQuotationExtraId === c.quoteExtraId)) continue;
      const row = await tx.serviceUserAgreedCharge.create({
        data: {
          serviceUserId: su.id,
          serviceUserFundingId: chargeLine?.id ?? null,
          kind: c.kind,
          description: c.description,
          frequency: c.frequency,
          amount: c.amount,
          percent: c.percent,
          quantity: c.quantity,
          unitAmount: c.unitAmount,
          effectiveFrom: startDate,
          effectiveTo: c.frequency === 'ONE_OFF' ? null : endDate,
          status: 'ACTIVE',
          sourceQuotationVersionId: version.id,
          sourceQuotationExtraId: c.quoteExtraId,
          notes: `From accepted quotation ${label}.`,
          createdById: actorId,
        },
      });
      agreedCharges.push({ id: row.id, kind: row.kind, description: row.description, created: true });
      created = true;
    }

    /* the person: default card, invoice frequency (first carry-over only) */
    const suPatch: Prisma.ServiceUserUncheckedUpdateInput = {};
    if (card && !su.defaultChargeCardId) suPatch.defaultChargeCardId = card.id;
    if (!previous) suPatch.invoiceBillingFrequency = frequency.frequency;
    if (Object.keys(suPatch).length) {
      await tx.serviceUser.update({ where: { id: su.id }, data: { ...suPatch, updatedById: actorId } });
    }

    const summary: QuoteBillingCarryOverSummary = {
      quotation: {
        versionId: version.id,
        quotationNumber: version.quotation.quotationNumber,
        versionNumber: version.versionNumber,
        acceptedAt: version.acceptedAt?.toISOString() ?? null,
      },
      startDate: startIso,
      endDate: endIso,
      fundingLines: allLines.map((l) => ({
        fundingId: l.id,
        payerKey: l.sourceQuotationPayerKey ?? '',
        payer: l.funder?.name ?? l.packageName ?? 'Funding line',
        splitPercent: l.splitPercent?.toFixed(2) ?? null,
        status: l.status,
        created: createdLines.some((c) => c.id === l.id),
      })),
      fundingNotCarried,
      chargeCard: card ? { id: card.id, code: card.code, rules: card._count.rules, created: cardCreated } : null,
      agreedCharges,
      privateFunder,
      // Decided once, at the first carry-over; a re-run keeps what was recorded then.
      invoiceBillingFrequency: previous
        ? ((previous.summary as QuoteBillingCarryOverSummary | null)?.invoiceBillingFrequency ?? {
            value: su.invoiceBillingFrequency,
            source: 'UNCHANGED',
          })
        : { value: frequency.frequency, source: frequency.source },
      issues: [...new Set([...issues, ...(fundingNotCarried ? [fundingNotCarried] : [])])],
    };

    const record = await tx.quoteBillingCarryOver.upsert({
      where: { quotationVersionId: version.id },
      create: {
        serviceUserId: su.id,
        quotationVersionId: version.id,
        enquiryId,
        chargeCardId: card?.id ?? null,
        invoiceBillingFrequency: frequency.frequency,
        summary: summary as unknown as Prisma.InputJsonValue,
        createdById: actorId,
      },
      update: {
        chargeCardId: card?.id ?? null,
        summary: summary as unknown as Prisma.InputJsonValue,
      },
    });

    if (created) {
      await this.audit.logAudit({
        tx,
        userId: actorId,
        module: AuditModule.BILLING,
        action: AuditAction.QUOTE_BILLING_CARRIED_OVER,
        eventType: AuditEventType.CREATE,
        recordType: 'ServiceUser',
        recordId: su.id,
        description: `Accepted quotation ${label} carried into billing`,
        newValues: {
          fundingLines: createdLines.map((c) => ({
            id: c.id,
            payerKey: c.line.payerKey,
            splitPercent: c.line.splitPercent?.toFixed(2) ?? null,
            status: c.status,
          })),
          chargeCardId: cardCreated ? card?.id : null,
          agreedCharges: agreedCharges.filter((c) => c.created).map((c) => c.id),
          privateFunderId: privateFunder?.created ? privateFunder.id : null,
          invoiceBillingFrequency: previous ? undefined : frequency.frequency,
        },
        metadata: { enquiryId, quotationVersionId: version.id, carryOverId: record.id },
        ipAddress: input.meta?.ipAddress,
        userAgent: input.meta?.userAgent,
      });
    }

    return {
      status: previous && !created ? 'ALREADY_APPLIED' : 'APPLIED',
      quotationVersionId: version.id,
      carryOverId: record.id,
      summary,
    };
  }

  /** Readiness of an accepted version to become billing (see quote-billing-readiness.util). */
  async readinessFor(
    db: Tx,
    version: VersionRow,
    enquiryFundingRouteId: string | null,
  ): Promise<QuoteBillingReadiness> {
    const route = enquiryFundingRouteId
      ? await db.serviceUserFundingType.findUnique({
          where: { id: enquiryFundingRouteId },
          select: { name: true, billingFundingType: { select: { code: true } } },
        })
      : null;
    const snapshot = (version.pricingSnapshot ?? null) as QuoteSnapshotLike | null;
    return assessQuoteBillingReadiness({
      enquiryFundingTypeCode: route?.billingFundingType?.code ?? null,
      enquiryFundingTypeName: route?.name ?? null,
      fundings: version.fundings,
      fundingCategory: version.fundingCategory,
      weeklyTotal: snapshot?.pricing?.weeklyTotal ?? version.weeklyTotal,
      clientWeeklyLiability: snapshot?.pricing?.clientWeeklyLiability ?? version.clientWeeklyLiability,
      clientPayer: clientPayerOf(version),
      clientPaysReason: version.clientPaysReason,
    });
  }

  /** Carer hours a week on the quote (visit time × carers), for the lines' authorised hours. */
  private weeklyCarerHours(version: VersionRow): number | null {
    const minutes =
      version.weeklyCarerMinutes ||
      version.patterns.reduce(
        (sum, p) =>
          sum +
          p.durationMinutes *
            p.carersPerVisit *
            (p.frequency === 'ONE_OFF'
              ? 0
              : p.daysOfWeek.length / ({ WEEKLY: 1, FORTNIGHTLY: 2, FOUR_WEEKLY: 4, ONE_OFF: 1 }[p.frequency] ?? 1)),
        0,
      );
    return minutes ? Math.round((minutes / 60) * 100) / 100 : null;
  }

  /** The enquiry this person was converted from that has an accepted quote (or holds the given version). */
  private async enquiryForServiceUser(serviceUserId: string, versionId?: string | null) {
    if (versionId) {
      const v = await this.prisma.enquiryQuotationVersion.findFirst({
        where: { id: versionId },
        select: { quotation: { select: { enquiryId: true, enquiry: { select: { convertedServiceUserId: true } } } } },
      });
      if (!v) throw new NotFoundException('Quotation version not found');
      if (v.quotation.enquiry.convertedServiceUserId !== serviceUserId) {
        throw new BadRequestException("That quotation's enquiry is not linked to this service user");
      }
      return v.quotation.enquiryId;
    }
    const carried = await this.prisma.quoteBillingCarryOver.findFirst({
      where: { serviceUserId },
      orderBy: { createdAt: 'desc' },
      select: { enquiryId: true },
    });
    if (carried) return carried.enquiryId;
    const enquiry = await this.prisma.enquiry.findFirst({
      where: {
        convertedServiceUserId: serviceUserId,
        deletedAt: null,
        acceptedQuotationVersionId: { not: null },
      },
      orderBy: { updatedAt: 'desc' },
      select: { id: true },
    });
    return enquiry?.id ?? null;
  }

  /** "Apply accepted quote" on the Funding tab: the same carry-over, for people converted before it existed. */
  async apply(
    actor: RequestUser,
    serviceUserId: string,
    dto: { quotationVersionId?: string | null },
    meta?: RequestAuditMeta,
  ) {
    await this.orgScope.assertServiceUserInScope(this.orgScope.fromRequestUser(actor), serviceUserId);
    const enquiryId = await this.enquiryForServiceUser(serviceUserId, dto.quotationVersionId);
    if (!enquiryId) throw new NotFoundException('No accepted quotation is linked to this service user');
    const result = await this.prisma.$transaction((tx) =>
      this.applyInTx(tx, {
        actorId: actor.id,
        serviceUserId,
        enquiryId,
        quotationVersionId: dto.quotationVersionId ?? null,
        meta,
      }),
    );
    if (result.status === 'NO_ACCEPTED_QUOTE') {
      throw new NotFoundException('No accepted quotation is linked to this service user');
    }
    if (result.status === 'OTHER_VERSION_APPLIED') {
      throw new ConflictException(
        'Billing was already carried over from a different version of the quote. Price changes go through a re-quote or a charge card amendment.',
      );
    }
    try {
      await this.visitReconciliations.reEvaluateForServiceUser(serviceUserId);
    } catch (err) {
      this.logger.warn(
        `Failed to refresh visit reconciliations after quote carry-over for ${serviceUserId}: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
    return {
      message: result.status === 'APPLIED' ? 'Accepted quote carried into billing' : 'Billing already matches this quote',
      data: result,
    };
  }

  /* ─── "Billing matches quote" ───────────────────────────────────────── */

  async check(actor: RequestUser, serviceUserId: string) {
    await this.orgScope.assertServiceUserInScope(this.orgScope.fromRequestUser(actor), serviceUserId);
    const enquiryId = await this.enquiryForServiceUser(serviceUserId);
    if (!enquiryId) return { data: { status: 'NO_ACCEPTED_QUOTE' as const } };
    const carried = await this.prisma.quoteBillingCarryOver.findFirst({
      where: { serviceUserId },
      orderBy: { createdAt: 'desc' },
    });
    const version = carried
      ? await this.prisma.enquiryQuotationVersion.findUnique({
          where: { id: carried.quotationVersionId },
          include: versionInclude,
        })
      : await this.acceptedVersion(this.prisma, enquiryId);
    if (!version) return { data: { status: 'NO_ACCEPTED_QUOTE' as const } };

    const timeZone = await this.orgSettings.getOperationalTimezone();
    const frozen = frozenQuoteRates(version);
    const patterns = quotePatternInputs(version.patterns);
    const snapshot = (version.pricingSnapshot ?? null) as QuoteSnapshotLike | null;
    const todayIso = operationalTodayIso(new Date(), timeZone);
    const startIso = isoDay(version.proposedStartDate) ?? todayIso;
    const referenceWeekStart = snapshot?.referenceWeekStart ?? mondayOnOrAfter(startIso > todayIso ? startIso : todayIso);
    const holidays = await this.prisma.bankHoliday.findMany({
      where: { isActive: true, region: 'UK', holidayDate: { gte: toDay(referenceWeekStart) } },
      orderBy: { holidayDate: 'asc' },
      take: 40,
      select: { holidayDate: true },
    });
    const bankHolidays = new Set(holidays.map((h) => isoDay(h.holidayDate)!));
    const oneOffHolidays = await this.prisma.bankHoliday.findMany({
      where: {
        isActive: true,
        region: 'UK',
        holidayDate: { in: patterns.flatMap((p) => p.oneOffDates ?? []).map(toDay) },
      },
      select: { holidayDate: true },
    });
    for (const h of oneOffHolidays) bankHolidays.add(isoDay(h.holidayDate)!);
    const settings = await this.prisma.organisationGeneralSettings.findFirst({
      select: { multiCarerFunderChargeMode: true },
    });
    const multiCarerMode = settings?.multiCarerFunderChargeMode === 'FIXED' ? 'FIXED' : 'COMBINED';

    /* which card(s) billing would use — the same choice visit reconciliation makes */
    const fundingRows = await this.prisma.serviceUserFunding.findMany({
      where: { serviceUserId, deletedAt: null },
      include: { funder: { select: { id: true, name: true, defaultChargeCardId: true } } },
    });
    const splits = buildFundingSplits(fundingRows);
    const cardRefs: Array<{ chargeCardId: string | null; source: string; payer: string | null }> = [];
    if (shouldUsePerFunderChargeCards(splits)) {
      for (const s of splits.filter((x) => x.splitPercent != null && x.splitPercent > 0)) {
        const row = fundingRows.find((r) => r.id === s.id)!;
        cardRefs.push({
          chargeCardId: row.defaultChargeCardId ?? row.funder?.defaultChargeCardId ?? null,
          source: 'FUNDING_SPLIT',
          payer: row.funder?.name ?? null,
        });
      }
    } else {
      const resolved = await this.chargeCards.resolveForServiceUser(serviceUserId);
      cardRefs.push({ chargeCardId: resolved.data.chargeCard?.id ?? null, source: resolved.data.source, payer: null });
    }
    const bankHolidayProbe = [...bankHolidays].sort().find((d) => d >= referenceWeekStart) ?? null;
    const cards = [];
    for (const ref of cardRefs) {
      if (!ref.chargeCardId) {
        cards.push({ ...ref, name: null, code: null, fromThisQuote: false, matches: false, rows: [] as ParityRow[] });
        continue;
      }
      const card = await this.prisma.chargeCard.findUnique({
        where: { id: ref.chargeCardId },
        include: { rules: true },
      });
      const rows = card
        ? compareQuoteWithChargeCard({
            patterns,
            frozen,
            timeZone,
            referenceWeekStart,
            bankHolidays,
            bankHolidayProbe,
            card: { rules: card.rules, defaultChargeMethod: card.defaultChargeMethod },
            multiCarerMode,
          })
        : [];
      cards.push({
        ...ref,
        name: card?.name ?? null,
        code: card?.code ?? null,
        fromThisQuote: card?.sourceQuotationVersionId === version.id,
        matches: rows.length > 0 && rows.every((r) => r.matches),
        rows,
      });
    }

    /* payers: the quote's against the person's lines */
    const plan = planQuoteFundingLines({
      fundings: version.fundings,
      fundingCategory: version.fundingCategory,
      weeklyTotal: snapshot?.pricing?.weeklyTotal ?? version.weeklyTotal,
      clientWeeklyLiability: snapshot?.pricing?.clientWeeklyLiability ?? version.clientWeeklyLiability,
    });
    const payers = plan.lines.map((l) => {
      const line = fundingRows.find(
        (r) => r.sourceQuotationVersionId === version.id && r.sourceQuotationPayerKey === l.payerKey,
      );
      const quoted = l.splitPercent?.toFixed(2) ?? null;
      const actual = line?.splitPercent?.toFixed(2) ?? null;
      return {
        payerKey: l.payerKey,
        payer: l.payerName || (l.payerType === 'PRIVATE_CLIENT' ? 'Client' : l.payerType),
        quotedSplitPercent: quoted,
        fundingId: line?.id ?? null,
        fundingStatus: line?.status ?? null,
        splitPercent: actual,
        matches: !!line && quoted === actual,
      };
    });

    const agreedCharges = await this.prisma.serviceUserAgreedCharge.findMany({
      where: { serviceUserId, deletedAt: null },
      orderBy: { createdAt: 'asc' },
    });
    const splitViolations = findFundingSplitCoverageViolations(await loadSplitCoverageLines(this.prisma, serviceUserId));
    const summary = (carried?.summary ?? null) as QuoteBillingCarryOverSummary | null;

    const ratesMatch = cards.length > 0 && cards.every((c) => c.matches);
    const payersMatch = payers.every((p) => p.matches);
    const status = !carried ? 'NOT_CARRIED' : ratesMatch && payersMatch ? 'MATCHES' : 'DIFFERS';
    return {
      data: {
        status,
        quotation: {
          enquiryId,
          quotationId: version.quotationId,
          versionId: version.id,
          quotationNumber: version.quotation.quotationNumber,
          versionNumber: version.versionNumber,
          acceptedAt: version.acceptedAt,
          weeklyTotal: (snapshot?.pricing?.weeklyTotal ?? Number(version.weeklyTotal)).toFixed(2),
        },
        carriedOver: carried
          ? { id: carried.id, at: carried.createdAt, invoiceBillingFrequency: carried.invoiceBillingFrequency, summary }
          : null,
        multiCarerMode,
        ratesMatch,
        payersMatch,
        cards,
        payers,
        agreedCharges: agreedCharges.map((c) => ({
          id: c.id,
          kind: c.kind,
          description: c.description,
          frequency: c.frequency,
          amount: c.amount?.toFixed(2) ?? null,
          percent: c.percent?.toString() ?? null,
          status: c.status,
          effectiveFrom: isoDay(c.effectiveFrom),
          effectiveTo: c.effectiveTo ? isoDay(c.effectiveTo) : null,
          /** RP-19: invoice runs bill ACTIVE charges; a one-off becomes INVOICED when its run is approved. */
          invoicedAt: c.invoicedAt?.toISOString() ?? null,
        })),
        splitViolations,
        readiness: carried ? null : await this.readinessFor(this.prisma, version, (await this.prisma.enquiry.findUnique({ where: { id: enquiryId }, select: { fundingTypeId: true } }))?.fundingTypeId ?? null),
        issues: summary?.issues ?? [],
      },
    };
  }
}
