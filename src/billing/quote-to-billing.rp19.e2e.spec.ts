/**
 * RP-19 end to end: an accepted quote is converted to a service user (the real CrmService
 * conversion), its payers / rates / extras land in billing in the same transaction, and a visit
 * matching a quoted pattern is priced by the existing billing engine — the charge card visit
 * reconciliation resolves (ChargeCardsService.resolveForServiceUser), `calculateBillableAmount`,
 * and `loadPerFunderChargeCalculation` for split funding — to the quoted amount, to the penny.
 *
 * Runs on an in-memory Prisma stand-in so several real services share rows without a database.
 */
import { Prisma } from '@prisma/client';
import { InMemoryPrisma } from './testing/in-memory-prisma';
import { CrmService } from '../crm/crm.service';
import { OrgScopeService } from '../common/org-scope/org-scope.service';
import { ChargeCardsService } from './billing-cards.service';
import { QuoteBillingCarryOverService } from './quote-billing-carry-over.service';
import { calculateBillableAmount } from './visit-reconciliation.util';
import { loadPerFunderChargeCalculation } from './multi-funder-charge.util';
import { quotedVisitMinutes } from './quote-billing-carry-over.util';
import {
  priceOccurrence,
  priceQuote,
  type QuoteExtraInput,
  type QuoteFundingInput,
  type QuotePatternInput,
  type QuoteRates,
} from '../crm/quotations/quote-pricing.util';
import { combineOperationalDateAndHm, dayKeyInTimeZone } from '../common/utils/operational-day.util';

const TZ = 'Europe/London';
const admin: any = { id: '00000000-0000-4000-8000-000000000001', roles: ['Super Admin'], roleKeys: ['SUPER_ADMIN'], permissions: [], assignedLocationIds: null };
const day = (iso: string) => new Date(`${iso}T00:00:00.000Z`);
const BANK_HOLIDAY = '2027-05-03'; // Early May bank holiday (Monday)

function setup() {
  const db = new InMemoryPrisma();
  const audit = { logAudit: jest.fn() };
  const orgScope = new OrgScopeService(db as never);
  const orgSettings = { getOperationalTimezone: async () => TZ };
  const chargeCards = new ChargeCardsService(db as never, orgScope);
  const recon = { reEvaluateForServiceUser: jest.fn() };
  // RP-20 / RP-37: a third-party line confirmed on the quote is asked for approval (default policy: waits).
  const approvals = { request: jest.fn(async () => ({ outcome: 'PENDING', request: { id: 'req-1' } })) };
  const carryOver = new QuoteBillingCarryOverService(
    db as never,
    audit as never,
    orgScope,
    orgSettings as never,
    chargeCards,
    recon as never,
    approvals as never,
  );
  // Care-start readiness (RP-12) has its own specs; here it lets the conversion through so billing is tested.
  const careStart = {
    lockServiceUser: async (_tx: unknown, id: string) => {
      const su = (await db.serviceUser.findFirst({ where: { id }, include: { status: true } })) as { status?: { code: string } | null } | null;
      return { id, statusCode: su?.status?.code ?? null };
    },
    assertCanStartCare: async () => ({ ready: true }),
    evaluate: async () => null,
  };
  const crm = new CrmService(db as never, audit as never, orgScope, {} as never, carryOver, careStart as never);

  const t = (model: string, row: Record<string, unknown>) => db.table(model).set(row.id as string, row);
  t('fundingType', { id: 'ft-private', code: 'PRIVATE', name: 'Private', isActive: true, deletedAt: null });
  t('fundingType', { id: 'ft-la', code: 'LOCAL_AUTHORITY', name: 'Local Authority', isActive: true, deletedAt: null });
  t('serviceUserStatus', { id: 'st-active', code: 'ACTIVE', isActive: true });
  t('fundingType', { id: 'ft-self', code: 'SELF_FUNDED', name: 'Self-Funded', isActive: true, deletedAt: null });
  t('serviceUserFundingType', { id: 'route-la', code: 'LA_SPOT_PURCHASE', name: 'Local authority — spot purchase', billingFundingTypeId: 'ft-la' });
  t('serviceUserFundingType', { id: 'route-self', code: 'SELF_FULL', name: 'Self-funded — full cost', billingFundingTypeId: 'ft-self' });
  t('bankHoliday', { id: 'bh1', holidayDate: day(BANK_HOLIDAY), region: 'UK', isActive: true });
  // The branch card a new person would otherwise be billed on (the RP-19 bug: £28.50/h, monthly).
  t('chargeCard', {
    id: 'card-org',
    name: 'Organisation standard',
    code: 'ORG-STD',
    assignmentLevel: 'ORGANISATION_DEFAULT',
    assignmentTargetId: null,
    assignmentTargetKey: null,
    status: 'ACTIVE',
    effectiveFrom: day('2020-01-01'),
    effectiveTo: null,
    billingFrequency: 'MONTHLY',
    defaultChargeMethod: 'HOURLY_PRO_RATA',
    deletedAt: null,
    updatedAt: new Date(),
  });
  t('chargeCardRule', { id: 'r-org', chargeCardId: 'card-org', dayType: 'ANY', chargeMethod: 'HOURLY_PRO_RATA', rateType: 'HOURLY', amount: new Prisma.Decimal('28.50'), priority: 0, sortOrder: 0 });
  t('invoiceTemplate', { id: 'tpl-kcc', billingFrequency: 'FOUR_WEEKLY', deletedAt: null });
  t('funder', {
    id: 'funder-kcc',
    name: 'Kent County Council',
    fundingTypeId: 'ft-la',
    contactName: 'Adult Social Care Finance',
    defaultInvoiceTemplateId: 'tpl-kcc',
    defaultChargeCardId: null,
    isActive: true,
    deletedAt: null,
  });
  return { db, audit, crm, carryOver, chargeCards, recon, approvals };
}

type QuoteSpec = {
  hourlyRate: number | null;
  rates: QuoteRates | null;
  patterns: Array<QuotePatternInput & { manualChargePerVisit?: number | null }>;
  fundings: Array<QuoteFundingInput & { funderId?: string | null; reference?: string | null }>;
  extras: QuoteExtraInput[];
  fundingCategory: 'PRIVATE' | 'MIXED';
  start: string;
  /** Who pays the client share, as recorded on the quote; null = not recorded. */
  payer?: Partial<typeof DEFAULT_PAYER> | null;
  enquiryKind?: 'ENQUIRY' | 'REFERRAL';
  /** ServiceUserFundingType id on the enquiry (see setup(): route-la, route-self). */
  fundingRouteId?: string | null;
  clientPaysReason?: string | null;
};

/** The paying son — deliberately not the enquiry contact (Susan), so the spec proves where billing details come from. */
const DEFAULT_PAYER = {
  name: 'David Hughes',
  relationship: 'Son',
  email: 'david.hughes@example.test',
  phone: null as string | null,
  addressLine1: '5 Oak Road',
  addressLine2: null as string | null,
  town: 'Ashford',
  postcode: 'TN23 1AB',
};

/** An enquiry with an ACCEPTED quotation version, priced and frozen the way QuotationsService issues it. */
function payerColumns(p: Partial<typeof DEFAULT_PAYER> | null) {
  return {
    clientPayerName: p?.name ?? null,
    clientPayerRelationship: p?.relationship ?? null,
    clientPayerEmail: p?.email ?? null,
    clientPayerPhone: p?.phone ?? null,
    clientPayerAddressLine1: p?.addressLine1 ?? null,
    clientPayerAddressLine2: p?.addressLine2 ?? null,
    clientPayerTown: p?.town ?? null,
    clientPayerPostcode: p?.postcode ?? null,
  };
}

function seedAcceptedQuote(db: InMemoryPrisma, spec: QuoteSpec, n = 1) {
  const enquiryId = `enq-${n}`;
  const quotationId = `quo-${n}`;
  const versionId = `ver-${n}`;
  const pricing = priceQuote(
    spec.patterns,
    spec.extras,
    spec.fundings,
    spec.fundingCategory,
    {
      hourlyRate: spec.hourlyRate,
      rates: spec.rates,
      timeZone: TZ,
      bankHolidays: new Set([BANK_HOLIDAY]),
      referenceWeekStart: spec.start,
      calendarMonth: spec.start.slice(0, 7),
      vat: { rate: null, label: 'VAT not added' },
    },
    null,
  );
  expect(pricing.issues).toEqual([]);
  db.table('enquiry').set(enquiryId, {
    id: enquiryId,
    referenceNumber: `ENQ-2027-000${n}`,
    acceptedQuotationVersionId: versionId,
    kind: spec.enquiryKind ?? 'ENQUIRY',
    stage: 'QUOTE_SENT',
    firstName: 'Margaret',
    lastName: `Hughes${n}`,
    dateOfBirth: null,
    locationId: 'loc-1',
    fundingTypeId: spec.fundingRouteId ?? null,
    contactName: 'Susan Hughes',
    contactRelationship: 'Daughter',
    contactEmail: 'susan@example.test',
    contactPhone: '07700 900123',
    addressLine: '1 High Street, Canterbury',
    postcode: 'CT1 1AA',
    latitude: null,
    longitude: null,
    requestedStartDate: null,
    convertedServiceUserId: null,
    recordedById: admin.id,
    deletedAt: null,
  });
  db.table('enquiryQuotation').set(quotationId, {
    id: quotationId,
    enquiryId,
    quotationNumber: `EQ-2027-000${n}`,
    isCurrent: true,
    deletedAt: null,
  });
  db.table('enquiryQuotationVersion').set(versionId, {
    id: versionId,
    quotationId,
    versionNumber: 2,
    ...payerColumns(spec.payer === undefined ? DEFAULT_PAYER : spec.payer),
    clientPaysReason: spec.clientPaysReason ?? null,
    status: 'ACCEPTED',
    clientLayout: 'DETAILED',
    manualWeeklyTotal: null,
    proposedStartDate: day(spec.start),
    proposedEndDate: null,
    currency: 'GBP',
    fundingCategory: spec.fundingCategory,
    chargeCardId: null,
    hourlyRate: spec.hourlyRate == null ? null : new Prisma.Decimal(spec.hourlyRate),
    rates: spec.rates,
    weeklyTotal: new Prisma.Decimal(pricing.weeklyTotal),
    clientWeeklyLiability: new Prisma.Decimal(pricing.clientWeeklyLiability),
    weeklyCarerMinutes: pricing.weeklyCarerMinutes,
    acceptedAt: new Date('2027-03-20T10:00:00Z'),
    updatedAt: new Date(),
    pricingSnapshot: {
      calculatedAt: new Date().toISOString(),
      hourlyRate: spec.hourlyRate,
      rates: spec.rates,
      manualWeeklyTotal: null,
      referenceWeekStart: spec.start,
      calendarMonth: spec.start.slice(0, 7),
      pricing,
    },
  });
  spec.patterns.forEach((p, i) =>
    db.table('enquiryQuotationVisitPattern').set(`pat-${n}-${i}`, {
      id: `pat-${n}-${i}`,
      versionId,
      sortOrder: i,
      label: p.label,
      startTime: p.startTime,
      endTime: p.endTime ?? null,
      windowEndTime: null,
      durationMinutes: p.durationMinutes,
      daysOfWeek: p.daysOfWeek,
      frequency: p.frequency,
      effectiveFrom: null,
      effectiveTo: null,
      oneOffDates: [],
      carersPerVisit: p.carersPerVisit,
      nightDuty: p.nightDuty ?? 'NONE',
      manualChargePerVisit: p.manualChargePerVisit == null ? null : new Prisma.Decimal(p.manualChargePerVisit),
      overrideReason: null,
    }),
  );
  spec.fundings.forEach((f, i) =>
    db.table('enquiryQuotationFunding').set(`fund-${n}-${i}`, {
      id: `fund-${n}-${i}`,
      versionId,
      sortOrder: i,
      payerType: f.payerType,
      payerName: f.payerName ?? null,
      funderId: f.funderId ?? null,
      reference: f.reference ?? null,
      method: f.method,
      amount: new Prisma.Decimal(f.amount),
      status: f.status,
      weeklyAmount: new Prisma.Decimal(pricing.fundings[i]!.weeklyAmount),
    }),
  );
  spec.extras.forEach((e, i) =>
    db.table('enquiryQuotationExtra').set(`extra-${n}-${i}`, {
      id: `extra-${n}-${i}`,
      versionId,
      sortOrder: i,
      kind: e.kind,
      description: e.description,
      frequency: e.frequency,
      amount: e.amount == null ? null : new Prisma.Decimal(e.amount),
      quantity: e.quantity == null ? null : new Prisma.Decimal(e.quantity),
      isPercentage: Boolean(e.isPercentage),
      total: new Prisma.Decimal(pricing.extras[i]!.total),
    }),
  );
  return { enquiryId, quotationId, versionId, pricing };
}

/** Price one planned visit exactly as visit reconciliation does for a single-card person. */
async function billVisit(
  db: InMemoryPrisma,
  chargeCards: ChargeCardsService,
  serviceUserId: string,
  p: QuotePatternInput,
  dayIso: string,
) {
  const resolved = await chargeCards.resolveForServiceUser(serviceUserId);
  const card = resolved.data.chargeCard!;
  const rules = await db.chargeCardRule.findMany({ where: { chargeCardId: card.id } });
  const minutes = quotedVisitMinutes(p, dayIso, TZ);
  const start = combineOperationalDateAndHm(dayIso, p.startTime, TZ);
  const end = new Date(start.getTime() + minutes * 60_000);
  const bh = dayIso === BANK_HOLIDAY;
  const perCarer = calculateBillableAmount(
    rules,
    start,
    minutes,
    card.defaultChargeMethod,
    bh,
    { start, end, timeZone: TZ, isBankHolidayFn: (d) => bh && dayKeyInTimeZone(d, TZ) === dayIso },
    p.nightDuty ?? 'NONE',
    minutes,
  );
  // One reconciliation row per carer (COMBINED), each stored to the penny.
  return {
    source: resolved.data.source,
    cardId: card.id,
    amount: perCarer ? new Prisma.Decimal(perCarer.amount).toDecimalPlaces(2).times(Math.max(1, p.carersPerVisit)).toFixed(2) : null,
  };
}

describe('RP-19 accepted quote → service user → billing at the quoted price', () => {
  const privateQuote: QuoteSpec = {
    hourlyRate: 24,
    rates: {
      shortVisits: [{ upToMinutes: 30, pricePerVisit: 15 }],
      weekend: { mode: 'PERCENT', value: 10 },
      bankHoliday: { mode: 'HOURLY', value: 36 },
      sleepingNightPrice: null,
      wakingNightHourly: null,
    },
    patterns: [
      { label: 'Morning personal care', startTime: '08:00', endTime: '08:45', durationMinutes: 45, daysOfWeek: [1, 2, 3, 4, 5], frequency: 'WEEKLY', carersPerVisit: 1, nightDuty: 'NONE' },
      { label: 'Lunch call', startTime: '12:00', endTime: '12:30', durationMinutes: 30, daysOfWeek: [0, 1, 2, 3, 4, 5, 6], frequency: 'WEEKLY', carersPerVisit: 1, nightDuty: 'NONE' },
      { label: 'Evening double-up', startTime: '18:00', endTime: '19:00', durationMinutes: 60, daysOfWeek: [0, 6], frequency: 'WEEKLY', carersPerVisit: 2, nightDuty: 'NONE' },
    ],
    fundings: [],
    extras: [
      { kind: 'SETUP_FEE', description: 'Set-up fee', frequency: 'ONE_OFF', amount: 50 },
      { kind: 'DISCOUNT', description: 'Family discount', frequency: 'WEEKLY', amount: 10, isPercentage: true },
    ],
    fundingCategory: 'PRIVATE',
    start: '2027-04-05',
  };

  it('creates the private payer, funding line, quoted-rates card and extras in the conversion, and bills each quoted visit at the quoted amount', async () => {
    const { db, crm, chargeCards, carryOver } = setup();
    const { enquiryId, versionId } = seedAcceptedQuote(db, privateQuote);

    const result = await crm.activateServiceUser(admin, enquiryId, { serviceStartDate: day('2027-04-05'), quotationVersionId: versionId });
    expect(result.created).toBe(true);
    expect(result.billing.status).toBe('APPLIED');
    const suId = result.serviceUserId;

    // Payer: a person / family funder with the enquiry contact as billing contact.
    const funders = db.rows('funder').filter((f) => f.privateClientServiceUserId === suId);
    expect(funders).toHaveLength(1);
    // The payer named on the quote (the son), not the enquiry contact (Susan).
    expect(funders[0]).toMatchObject({
      name: 'David Hughes (paying for Margaret Hughes1)',
      contactName: 'David Hughes',
      email: 'david.hughes@example.test',
      addressLine1: '5 Oak Road',
      town: 'Ashford',
      postcode: 'TN23 1AB',
      fundingTypeId: 'ft-private',
    });

    // One funding line, sole payer, approved (start is in the future), linked to the version.
    const lines = db.rows('serviceUserFunding').filter((l) => l.serviceUserId === suId);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({
      funderId: funders[0]!.id,
      splitPercent: null,
      status: 'APPROVED',
      isPrimary: true,
      sourceQuotationVersionId: versionId,
      sourceQuotationPayerKey: 'client-remainder',
      billingContactName: 'David Hughes',
      billingContactEmail: 'david.hughes@example.test',
      billingAddressLine1: '5 Oak Road',
      billingPostcode: 'TN23 1AB',
      startDate: day('2027-04-05'),
    });
    expect(lines[0]!.approvedById).toBe(admin.id);

    // A service-user card from the frozen rates, used by the line and the person.
    const card = db.rows('chargeCard').find((c) => c.sourceQuotationVersionId === versionId)!;
    expect(card).toMatchObject({ assignmentLevel: 'SERVICE_USER', assignmentTargetId: suId, status: 'ACTIVE', code: 'Q-EQ-2027-0001-V2' });
    expect(lines[0]!.defaultChargeCardId).toBe(card.id);
    const su = db.table('serviceUser').get(suId)!;
    expect(su.defaultChargeCardId).toBe(card.id);
    expect(su.currentFundingId).toBe(lines[0]!.id);

    // RP-29: invoice frequency set at conversion (no funder template → the organisation card's MONTHLY).
    expect(su.invoiceBillingFrequency).toBe('MONTHLY');
    expect(result.billing.status === 'APPLIED' && result.billing.summary.invoiceBillingFrequency).toEqual({
      value: 'MONTHLY',
      source: 'BRANCH_OR_ORGANISATION_CHARGE_CARD',
    });

    // Extras: the £50 set-up fee and the 10% discount, linked to their quote rows.
    const charges = db.rows('serviceUserAgreedCharge').filter((c) => c.serviceUserId === suId);
    expect(charges.map((c) => [c.kind, c.frequency, c.amount?.toFixed(2) ?? null, c.percent?.toString() ?? null])).toEqual([
      ['SETUP_FEE', 'ONE_OFF', '50.00', null],
      ['DISCOUNT', 'WEEKLY', null, '10'],
    ]);
    expect(charges.every((c) => c.sourceQuotationVersionId === versionId && c.serviceUserFundingId === lines[0]!.id)).toBe(true);

    // Every quoted visit, priced by billing, equals the quote — weekday, weekend, double-up, bank holiday.
    const quoteCtx = {
      hourlyRate: 24,
      rates: privateQuote.rates,
      timeZone: TZ,
      bankHolidays: new Set([BANK_HOLIDAY]),
      referenceWeekStart: '2027-04-05',
      calendarMonth: '2027-04',
      vat: { rate: null, label: '' },
    };
    const cases: Array<[number, string, string]> = [
      [0, '2027-04-05', '18.00'], // Mon 45 min × £24
      [0, BANK_HOLIDAY, '27.00'], // bank holiday £36/h × 45 min
      [1, '2027-04-06', '15.00'], // short visit
      [1, '2027-04-10', '16.50'], // Saturday short visit +10%
      [1, BANK_HOLIDAY, '15.00'], // bank holiday hourly rate does not change a short-visit price
      [2, '2027-04-10', '52.80'], // Saturday 60 min £26.40 × 2 carers
      [2, '2027-04-11', '52.80'], // Sunday
    ];
    for (const [i, d, expected] of cases) {
      const p = privateQuote.patterns[i]!;
      const quoted = priceOccurrence(p, d, quoteCtx, d === BANK_HOLIDAY).amount!.toFixed(2);
      const billed = await billVisit(db, chargeCards, suId, p, d);
      expect({ visit: `${p.label} ${d}`, quoted, billed: billed.amount }).toEqual({ visit: `${p.label} ${d}`, quoted: expected, billed: expected });
      expect(billed.source).toBe('EXPLICIT_FUNDING');
      expect(billed.cardId).toBe(card.id);
    }

    // "Billing matches quote" agrees.
    const check = await carryOver.check(admin, suId);
    expect(check.data.status).toBe('MATCHES');
    if (check.data.status === 'MATCHES') {
      expect(check.data.cards).toHaveLength(1);
      expect(check.data.cards[0]!.fromThisQuote).toBe(true);
      expect(check.data.cards[0]!.rows.length).toBeGreaterThanOrEqual(15);
      expect(check.data.cards[0]!.rows.every((r) => r.matches)).toBe(true);
    }
  });

  it('is idempotent: converting again (or Apply accepted quote) creates nothing new', async () => {
    const { db, crm, carryOver } = setup();
    const { enquiryId, versionId } = seedAcceptedQuote(db, privateQuote);
    const first = await crm.activateServiceUser(admin, enquiryId, { serviceStartDate: null, quotationVersionId: versionId });
    const counts = () =>
      ['serviceUser', 'funder', 'serviceUserFunding', 'chargeCard', 'chargeCardRule', 'serviceUserAgreedCharge', 'quoteBillingCarryOver'].map(
        (m) => db.rows(m).length,
      );
    const before = counts();
    const again = await crm.activateServiceUser(admin, enquiryId, { serviceStartDate: null, quotationVersionId: versionId });
    expect(again.serviceUserId).toBe(first.serviceUserId);
    expect(again.billing.status).toBe('ALREADY_APPLIED');
    const applied = await carryOver.apply(admin, first.serviceUserId, {});
    expect(applied.data.status).toBe('ALREADY_APPLIED');
    expect(counts()).toEqual(before);
  });

  it('is wrong before the fix: without the carry-over the same visit would bill at the branch £28.50/h', async () => {
    const { db, chargeCards } = setup();
    db.table('serviceUser').set('su-x', { id: 'su-x', firstName: 'A', lastName: 'B', locationId: 'loc-1', deletedAt: null, defaultChargeCardId: null, currentFundingId: null, careLevel: null });
    const billed = await billVisit(db, chargeCards, 'su-x', privateQuote.patterns[0]!, '2027-04-05');
    expect(billed).toMatchObject({ source: 'MATCHED', amount: '21.38' }); // £28.50 × 45 min, not the quoted £18.00
  });

  it('mixed council + client quote: two lines with the quoted split, council invoice frequency, and split billing that adds up to the quoted visit', async () => {
    const { db, crm, carryOver, approvals } = setup();
    const mixed: QuoteSpec = {
      hourlyRate: 25,
      rates: null,
      patterns: [
        { label: 'Morning call', startTime: '09:00', endTime: '10:00', durationMinutes: 60, daysOfWeek: [1, 3, 5], frequency: 'WEEKLY', carersPerVisit: 1, nightDuty: 'NONE' },
      ],
      fundings: [
        { payerType: 'LOCAL_AUTHORITY', payerName: 'Kent County Council', funderId: 'funder-kcc', reference: 'KCC-123', method: 'PERCENTAGE', amount: 60, status: 'CONFIRMED' },
      ],
      extras: [],
      fundingCategory: 'MIXED',
      start: '2027-04-05',
    };
    const { enquiryId, versionId } = seedAcceptedQuote(db, mixed, 2);
    const res = await crm.activateServiceUser(admin, enquiryId, { serviceStartDate: null, quotationVersionId: versionId });
    const suId = res.serviceUserId;
    const lines = db.rows('serviceUserFunding').filter((l) => l.serviceUserId === suId);
    expect(
      lines
        .sort((a, b) => a.splitPriority - b.splitPriority)
        .map((l) => [l.funderId === 'funder-kcc' ? 'KCC' : 'Client', l.splitPercent?.toFixed(2), l.status, l.isPrimary, l.fundingReference]),
    ).toEqual([
      // RP-20 / RP-37: the council's share waits for a second person's approval; the client's share was
      // approved with the quote.
      ['KCC', '60.00', 'PENDING', true, 'KCC-123'],
      ['Client', '40.00', 'APPROVED', false, null],
    ]);
    const kcc = lines.find((l) => l.funderId === 'funder-kcc')!;
    expect(kcc.approvedById ?? null).toBeNull();
    expect(approvals.request).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ kind: 'FUNDING', subjectId: kcc.id, actorApproves: false, preparedByIds: [admin.id] }),
    );
    expect(db.table('serviceUser').get(suId)!.invoiceBillingFrequency).toBe('FOUR_WEEKLY');

    // Visit reconciliation's per-funder pricing (2+ lines with a split) uses each line's card.
    const start = combineOperationalDateAndHm('2027-04-05', '09:00', TZ);
    const end = new Date(start.getTime() + 60 * 60_000);
    const perFunder = await loadPerFunderChargeCalculation(db as never, {
      serviceUserId: suId,
      billMinutes: 60,
      rateBasisMinutes: 60,
      billRateAnchor: start,
      approvedBillStart: start,
      approvedBillEnd: end,
      isBankHoliday: false,
      isBankHolidayFn: () => false,
      nightDuty: 'NONE',
      timeZone: TZ,
    });
    expect(perFunder!.totalAmount).toBe(25);
    expect(perFunder!.lines.map((l) => l.amount)).toEqual([15, 10]);

    const check = await carryOver.check(admin, suId);
    expect(check.data.status).toBe('MATCHES');
  });

  it('RP-29: a council with no invoice template takes the frequency of the card attached to it, and a re-run keeps the recorded source', async () => {
    const { db, crm } = setup();
    db.table('funder').get('funder-kcc')!.defaultInvoiceTemplateId = null;
    db.table('chargeCard').set('card-kcc', {
      id: 'card-kcc', name: 'KCC framework', code: 'KCC-2027', assignmentLevel: 'FUNDER', assignmentTargetId: 'funder-kcc',
      assignmentTargetKey: null, status: 'ACTIVE', effectiveFrom: day('2020-01-01'), effectiveTo: null, billingFrequency: 'FOUR_WEEKLY',
      defaultChargeMethod: 'HOURLY_PRO_RATA', deletedAt: null, updatedAt: new Date(),
    });
    const { enquiryId, versionId } = seedAcceptedQuote(
      db,
      {
        hourlyRate: 25,
        rates: null,
        patterns: [{ label: 'Visit', startTime: '09:00', endTime: '10:00', durationMinutes: 60, daysOfWeek: [2], frequency: 'WEEKLY', carersPerVisit: 1, nightDuty: 'NONE' }],
        fundings: [{ payerType: 'LOCAL_AUTHORITY', payerName: 'Kent County Council', funderId: 'funder-kcc', method: 'PERCENTAGE', amount: 100, status: 'CONFIRMED' }],
        extras: [],
        fundingCategory: 'MIXED',
        start: '2027-04-06',
      },
      7,
    );
    const first = await crm.activateServiceUser(admin, enquiryId, { serviceStartDate: null, quotationVersionId: versionId });
    expect(db.table('serviceUser').get(first.serviceUserId)!.invoiceBillingFrequency).toBe('FOUR_WEEKLY');
    const again = await crm.activateServiceUser(admin, enquiryId, { serviceStartDate: null, quotationVersionId: versionId });
    expect(again.billing.status === 'ALREADY_APPLIED' && again.billing.summary.invoiceBillingFrequency).toEqual({
      value: 'FOUR_WEEKLY',
      source: 'FUNDER_CHARGE_CARD',
    });
  });

  it('pending council funding stays PENDING for approval; an unknown council is flagged, not guessed', async () => {
    const { db, crm } = setup();
    const { enquiryId, versionId } = seedAcceptedQuote(
      db,
      {
        hourlyRate: 25,
        rates: null,
        patterns: [{ label: 'Visit', startTime: '09:00', endTime: '10:00', durationMinutes: 60, daysOfWeek: [2], frequency: 'WEEKLY', carersPerVisit: 1, nightDuty: 'NONE' }],
        fundings: [{ payerType: 'LOCAL_AUTHORITY', payerName: 'Some Other Council', method: 'PERCENTAGE', amount: 100, status: 'PENDING_APPROVAL' }],
        extras: [],
        fundingCategory: 'MIXED',
        start: '2027-04-06',
      },
      3,
    );
    const res = await crm.activateServiceUser(admin, enquiryId, { serviceStartDate: null, quotationVersionId: versionId });
    const lines = db.rows('serviceUserFunding').filter((l) => l.serviceUserId === res.serviceUserId);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ status: 'PENDING', funderId: null, splitPercent: null, approvedById: null });
    expect(res.billing.status === 'APPLIED' && res.billing.summary.issues.join(' ')).toContain('no funder record on the quote');
  });

  it('does not overwrite funding already recorded for a pre-admission person; the card and extras still carry and the reason is kept', async () => {
    const { db, crm, carryOver } = setup();
    const { enquiryId, versionId } = seedAcceptedQuote(db, privateQuote, 4);
    db.table('serviceUser').set('su-pre', {
      id: 'su-pre', firstName: 'Margaret', lastName: 'Hughes4', statusId: null, locationId: 'loc-1', deletedAt: null,
      dateOfBirth: null, fundingTypeId: null, serviceStartDate: null, defaultChargeCardId: null, currentFundingId: null,
      invoiceBillingFrequency: 'WEEKLY', isActive: true, careLevel: null,
    });
    db.table('enquiry').get(enquiryId)!.convertedServiceUserId = 'su-pre';
    db.table('serviceUserFunding').set('manual', {
      id: 'manual', serviceUserId: 'su-pre', fundingTypeId: 'ft-la', funderId: 'funder-kcc', status: 'ACTIVE', isActive: true,
      deletedAt: null, startDate: day('2027-01-01'), endDate: null, splitPercent: new Prisma.Decimal(100), splitPriority: 1, isPrimary: true,
    });
    const res = await crm.activateServiceUser(admin, enquiryId, { serviceStartDate: null, quotationVersionId: versionId });
    expect(res.billing.status).toBe('APPLIED');
    if (res.billing.status !== 'APPLIED') return;
    expect(res.billing.summary.fundingNotCarried).toContain('overlaps the quote');
    expect(db.rows('serviceUserFunding').filter((l) => l.serviceUserId === 'su-pre')).toHaveLength(1);
    expect(res.billing.summary.chargeCard?.created).toBe(true);
    expect(res.billing.summary.agreedCharges).toHaveLength(2);

    // Once the old line is ended, "Apply accepted quote" adds the missing funding line.
    db.table('serviceUserFunding').get('manual')!.endDate = day('2027-04-04');
    const applied = await carryOver.apply(admin, 'su-pre', {});
    expect(applied.data.status).toBe('APPLIED');
    expect(db.rows('serviceUserFunding').filter((l) => l.serviceUserId === 'su-pre' && l.sourceQuotationVersionId === versionId)).toHaveLength(1);
  });

  it('a total-amount quote carries payers and extras but no per-visit card, and says why', async () => {
    const { db, crm, carryOver } = setup();
    const { enquiryId, versionId } = seedAcceptedQuote(db, privateQuote, 5);
    const v = db.table('enquiryQuotationVersion').get(versionId)!;
    v.clientLayout = 'SUMMARY';
    v.manualWeeklyTotal = new Prisma.Decimal(400);
    v.pricingSnapshot = { ...v.pricingSnapshot, manualWeeklyTotal: 400, pricing: { ...v.pricingSnapshot.pricing, manual: true } };
    const res = await crm.activateServiceUser(admin, enquiryId, { serviceStartDate: null, quotationVersionId: versionId });
    expect(db.rows('chargeCard').some((c) => c.sourceQuotationVersionId === versionId)).toBe(false);
    expect(res.billing.status === 'APPLIED' && res.billing.summary.issues[0]).toContain('total-amount quote');
    const check = await carryOver.check(admin, res.serviceUserId);
    expect(check.data.status).toBe('DIFFERS');
  });

  it('refuses to carry a second, different version onto a person already billed from the first', async () => {
    const { db, crm, carryOver } = setup();
    const { enquiryId, versionId, quotationId } = seedAcceptedQuote(db, privateQuote, 6);
    const res = await crm.activateServiceUser(admin, enquiryId, { serviceStartDate: null, quotationVersionId: versionId });
    db.table('enquiryQuotationVersion').set('ver-6b', { ...db.table('enquiryQuotationVersion').get(versionId)!, id: 'ver-6b', versionNumber: 3, quotationId });
    await expect(carryOver.apply(admin, res.serviceUserId, { quotationVersionId: 'ver-6b' })).rejects.toThrow(/different version/);
  });
});

describe('RP-19 who pays the client share is named on the quote, never taken from the referrer', () => {
  const simple: QuoteSpec = {
    hourlyRate: 24,
    rates: null,
    patterns: [{ label: 'Visit', startTime: '09:00', endTime: '10:00', durationMinutes: 60, daysOfWeek: [1], frequency: 'WEEKLY', carersPerVisit: 1, nightDuty: 'NONE' }],
    fundings: [],
    extras: [],
    fundingCategory: 'PRIVATE',
    start: '2027-04-05',
  };
  const billingRows = (db: InMemoryPrisma) =>
    ['serviceUserFunding', 'chargeCard', 'serviceUserAgreedCharge', 'quoteBillingCarryOver'].map((m) => db.rows(m).filter((r) => r.sourceQuotationVersionId || r.quotationVersionId).length)
      .concat(db.rows('funder').filter((f) => f.privateClientServiceUserId).length);

  it('a referral whose quote names no payer cannot be converted: 409 listing what is missing, and nothing is set up', async () => {
    const { db, crm } = setup();
    // On a referral the enquiry contact (Susan here) is the referring professional.
    const { enquiryId, versionId } = seedAcceptedQuote(db, { ...simple, enquiryKind: 'REFERRAL', payer: null, fundingRouteId: 'route-self' }, 11);
    const err = await crm.activateServiceUser(admin, enquiryId, { serviceStartDate: null, quotationVersionId: versionId }).catch((e) => e);
    expect(err.getStatus()).toBe(409);
    expect(err.getResponse()).toMatchObject({ code: 'QUOTE_BILLING_NOT_READY', blockers: [expect.objectContaining({ code: 'CLIENT_PAYER_MISSING' })] });
    expect(err.getResponse().blockers[0].missing).toEqual([
      'name of the person or family who pays',
      'their relationship to the person (Self if they pay themselves)',
      'an email or phone number',
      'an invoice address with postcode',
    ]);
    expect(billingRows(db)).toEqual([0, 0, 0, 0, 0]);
  });

  it('a family enquiry also needs the payer confirmed on the quote; the enquiry contact is only a suggestion', async () => {
    const { db, crm } = setup();
    const { enquiryId, versionId } = seedAcceptedQuote(db, { ...simple, payer: { name: 'Susan Hughes', relationship: 'Daughter', email: 'susan@example.test' } }, 12);
    const err = await crm.activateServiceUser(admin, enquiryId, { serviceStartDate: null, quotationVersionId: versionId }).catch((e) => e);
    expect(err.getResponse().blockers[0].missing).toEqual(['an invoice address with postcode']);
    expect(billingRows(db)).toEqual([0, 0, 0, 0, 0]);
  });

  it('a person paying for themselves is recorded as Self with their own invoice address', async () => {
    const { db, crm } = setup();
    const { enquiryId, versionId } = seedAcceptedQuote(
      db,
      { ...simple, enquiryKind: 'REFERRAL', payer: { name: 'Margaret Hughes', relationship: 'Self', phone: '01233 000000', addressLine1: '1 High Street', postcode: 'CT1 1AA' } },
      13,
    );
    const res = await crm.activateServiceUser(admin, enquiryId, { serviceStartDate: null, quotationVersionId: versionId });
    const line = db.rows('serviceUserFunding').find((l) => l.serviceUserId === res.serviceUserId)!;
    expect(line).toMatchObject({ billingContactName: 'Margaret Hughes', billingContactPhone: '01233 000000', billingContactEmail: null });
  });

  it('a council-funded referral whose quote has no council payer is not billed 100% to the client', async () => {
    const { db, crm } = setup();
    const { enquiryId, versionId } = seedAcceptedQuote(db, { ...simple, enquiryKind: 'REFERRAL', fundingRouteId: 'route-la' }, 14);
    const err = await crm.activateServiceUser(admin, enquiryId, { serviceStartDate: null, quotationVersionId: versionId }).catch((e) => e);
    expect(err.getStatus()).toBe(409);
    expect(err.getResponse().blockers).toEqual([expect.objectContaining({ code: 'FUNDING_TYPE_MISMATCH' })]);
    expect(err.getResponse().message).toContain('Local authority — spot purchase');
    expect(billingRows(db)).toEqual([0, 0, 0, 0, 0]);
  });

  it('…unless the council is on the quote, or someone who approves funding recorded why the client pays', async () => {
    const { db, crm } = setup();
    const withCouncil = seedAcceptedQuote(
      db,
      {
        ...simple,
        enquiryKind: 'REFERRAL',
        fundingRouteId: 'route-la',
        fundingCategory: 'MIXED',
        fundings: [{ payerType: 'LOCAL_AUTHORITY', payerName: 'Kent County Council', funderId: 'funder-kcc', method: 'PERCENTAGE', amount: 100, status: 'CONFIRMED' }],
        payer: null, // no client share, so no client payer is needed
      },
      15,
    );
    const a = await crm.activateServiceUser(admin, withCouncil.enquiryId, { serviceStartDate: null, quotationVersionId: withCouncil.versionId });
    expect(a.billing.status).toBe('APPLIED');

    const withReason = seedAcceptedQuote(db, { ...simple, enquiryKind: 'REFERRAL', fundingRouteId: 'route-la', clientPaysReason: 'Council assessed her as over the capital threshold; she self-funds until reassessed.' }, 16);
    const b = await crm.activateServiceUser(admin, withReason.enquiryId, { serviceStartDate: null, quotationVersionId: withReason.versionId });
    expect(b.billing.status).toBe('APPLIED');
  });

  it("another person's private payer account is never matched by name for a quote payer", async () => {
    const { db, crm } = setup();
    db.table('funder').set('other-private', {
      id: 'other-private', name: 'Some Other Council', privateClientServiceUserId: 'someone-else', isActive: true, deletedAt: null, fundingTypeId: 'ft-la',
    });
    const { enquiryId, versionId } = seedAcceptedQuote(
      db,
      { ...simple, fundingCategory: 'MIXED', fundings: [{ payerType: 'LOCAL_AUTHORITY', payerName: 'Some Other Council', method: 'PERCENTAGE', amount: 100, status: 'CONFIRMED' }], payer: null },
      17,
    );
    const res = await crm.activateServiceUser(admin, enquiryId, { serviceStartDate: null, quotationVersionId: versionId });
    expect(db.rows('serviceUserFunding').find((l) => l.serviceUserId === res.serviceUserId)!.funderId).toBeNull();
  });
});
