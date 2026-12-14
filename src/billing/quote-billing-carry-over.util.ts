import {
  BillingChargeMethod,
  BillingDayType,
  BillingFrequency,
  BillingRateType,
  Prisma,
} from '@prisma/client';
import {
  addDaysToOperationalIso,
  combineOperationalDateAndHm,
  dayKeyInTimeZone,
} from '../common/utils/operational-day.util';
import { wallClockVisitEnd } from '../service-user-visit-plans/visit-plan-slot-window.util';
import {
  normaliseQuoteRates,
  priceOccurrence,
  validatePattern,
  type QuoteDayRate,
  type QuotePatternInput,
  type QuotePricingContext,
  type QuoteRates,
} from '../crm/quotations/quote-pricing.util';
import { calculateBillableAmount, type ChargeCardRuleLike } from './visit-reconciliation.util';

/**
 * RP-19: an accepted quotation's price, payers and extras carried into billing.
 *
 * Pure planning and comparison only (no database). The quote prices each visit by hand —
 * hourly rate × length, short-visit prices, weekend / bank holiday rates, night rates, or a
 * visit's own price — and billing prices visits from charge-card rules. This file turns the
 * frozen quote rates into charge-card rules that the existing billing engine
 * (`calculateBillableAmount`, used by visit reconciliation) prices to the same amount, and
 * checks that claim visit by visit with that same engine.
 */

const D = (v: Prisma.Decimal.Value) => new Prisma.Decimal(v);
const ZERO = D(0);
const HUNDRED = D(100);
const pennies = (v: Prisma.Decimal) => v.toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP);

/* ─── the quote's frozen rates ─────────────────────────────────────────── */

/** Frozen when the version left DRAFT (see QuotationsService `PricingSnapshot`). */
export type QuoteSnapshotLike = {
  hourlyRate?: number | null;
  rates?: unknown;
  manualWeeklyTotal?: number | null;
  card?: { id: string; name: string } | null;
  referenceWeekStart?: string;
  calendarMonth?: string;
  pricing?: {
    manual?: boolean;
    weeklyTotal?: number;
    clientWeeklyLiability?: number;
    weeklyCarerMinutes?: number;
    weeklyCoverageMinutes?: number;
    fundings?: Array<{ weeklyAmount?: number }>;
    extras?: Array<{ total?: number }>;
  };
};

export type FrozenQuoteRates = {
  hourlyRate: Prisma.Decimal | null;
  rates: QuoteRates | null;
  /** A "total amount" (SUMMARY) quote: visits are priced as one weekly figure, not one by one. */
  manualWeeklyTotal: Prisma.Decimal | null;
  isTotalAmountQuote: boolean;
  /** Quotes issued before hand pricing were priced from this charge card. */
  legacyCardId: string | null;
};

/**
 * The rates the client agreed to: the issued snapshot when there is one (it is what the client
 * received), else the version's own columns (an accepted version is no longer editable).
 */
export function frozenQuoteRates(version: {
  pricingSnapshot: unknown;
  hourlyRate: Prisma.Decimal | number | null;
  rates: unknown;
  clientLayout: string;
  manualWeeklyTotal: Prisma.Decimal | number | null;
}): FrozenQuoteRates {
  const snap = (version.pricingSnapshot ?? null) as QuoteSnapshotLike | null;
  const hourly = snap && 'hourlyRate' in snap ? snap.hourlyRate : version.hourlyRate;
  const rates = normaliseQuoteRates(snap && 'rates' in snap ? snap.rates : version.rates);
  const isTotal = snap?.pricing?.manual === true || version.clientLayout === 'SUMMARY';
  const manual = snap && 'manualWeeklyTotal' in snap ? snap.manualWeeklyTotal : version.manualWeeklyTotal;
  return {
    hourlyRate: hourly == null ? null : D(hourly.toString()),
    rates,
    manualWeeklyTotal: isTotal && manual != null ? D(manual.toString()) : null,
    isTotalAmountQuote: isTotal,
    legacyCardId: hourly == null && snap?.card?.id ? snap.card.id : null,
  };
}

/* ─── quote rates → charge-card rules ─────────────────────────────────── */

export type QuoteChargeRuleSpec = {
  label: string;
  dayType: BillingDayType;
  chargeMethod: BillingChargeMethod;
  rateType: BillingRateType;
  amount: Prisma.Decimal;
  minimumMinutes: number | null;
  priority: number;
  sortOrder: number;
};

export type QuoteChargeRulesPlan = {
  rules: QuoteChargeRuleSpec[];
  /** Quoted prices the card cannot reproduce exactly, in words (shown on the Funding tab). */
  issues: string[];
};

type DayVariant = 'ANY' | 'SATURDAY' | 'SUNDAY' | 'BANK_HOLIDAY';
/** Billing picks the highest priority among the rules that apply to the day (bank holiday > weekend > any day). */
const VARIANT_PRIORITY: Record<DayVariant, number> = { ANY: 0, SATURDAY: 10, SUNDAY: 10, BANK_HOLIDAY: 20 };
const VARIANT_LABEL: Record<DayVariant, string> = {
  ANY: 'Any day',
  SATURDAY: 'Saturday',
  SUNDAY: 'Sunday',
  BANK_HOLIDAY: 'Bank holiday',
};
/** Billing uses fixed visit prices only for visits up to an hour (MAX_FIXED_VISIT_MINUTES). */
const MAX_FIXED_MINUTES = 60;
/** ChargeCardRule.amount is Decimal(12,4). */
const RULE_DP = 4;

function dayRateFor(rates: QuoteRates | null, v: DayVariant): QuoteDayRate | null {
  if (!rates) return null;
  if (v === 'BANK_HOLIDAY') return rates.bankHoliday ?? null;
  if (v === 'SATURDAY' || v === 'SUNDAY') return rates.weekend ?? null;
  return null;
}

const upliftFactor = (r: QuoteDayRate | null) =>
  r?.mode === 'PERCENT' ? D(1).plus(D(r.value).div(100)) : D(1);

/** Minutes the quote prices a visit at: the clock span for a fixed visit, else its duration. */
export function quotedVisitMinutes(p: QuotePatternInput, dayIso: string, timeZone: string): number {
  const start = combineOperationalDateAndHm(dayIso, p.startTime, timeZone);
  const end =
    p.endTime && !p.windowEndTime
      ? wallClockVisitEnd(dayIso, p.startTime, p.endTime, timeZone)
      : new Date(start.getTime() + p.durationMinutes * 60_000);
  return Math.max(1, Math.round((end.getTime() - start.getTime()) / 60_000));
}

/**
 * Charge-card rules that make billing price each quoted visit as the quote did. Rules are written
 * for every day variant the quote prices differently (any day, Saturday, Sunday, bank holiday),
 * with priorities so the billing engine picks the same one the quote would.
 */
export function buildQuoteChargeRules(input: {
  frozen: FrozenQuoteRates;
  patterns: QuotePatternInput[];
}): QuoteChargeRulesPlan {
  const { frozen } = input;
  const issues: string[] = [];
  if (frozen.isTotalAmountQuote) {
    return {
      rules: [],
      issues: [
        `This is a total-amount quote (£${frozen.manualWeeklyTotal?.toFixed(2) ?? '—'} a week), so there are no per-visit rates to carry. Set the charge card rates by hand.`,
      ],
    };
  }
  const rates = frozen.rates;
  const variants: DayVariant[] = [
    'ANY',
    ...(rates?.weekend ? (['SATURDAY', 'SUNDAY'] as const) : []),
    ...(rates?.bankHoliday ? (['BANK_HOLIDAY'] as const) : []),
  ];

  /** key → rule; the first writer wins and a different amount for the same key is reported. */
  const byKey = new Map<string, QuoteChargeRuleSpec & { owner: string }>();
  const put = (key: string, rule: Omit<QuoteChargeRuleSpec, 'sortOrder' | 'priority'> & { variant: DayVariant }, owner: string) => {
    let amount = rule.amount;
    if (amount.decimalPlaces() > RULE_DP) {
      issues.push(
        `${owner}: ${VARIANT_LABEL[rule.variant]} rate £${amount.toString()} has more than ${RULE_DP} decimal places; billing will use £${amount.toDecimalPlaces(RULE_DP).toString()}.`,
      );
      amount = amount.toDecimalPlaces(RULE_DP, Prisma.Decimal.ROUND_HALF_UP);
    }
    const existing = byKey.get(key);
    if (existing) {
      if (!existing.amount.eq(amount)) {
        issues.push(
          `${owner} and ${existing.owner} need different prices (£${amount.toFixed(2)} and £${existing.amount.toFixed(2)}) for the same visit length and day; the card keeps £${existing.amount.toFixed(2)}.`,
        );
      }
      return;
    }
    const { variant, ...rest } = rule;
    byKey.set(key, {
      ...rest,
      amount,
      priority: VARIANT_PRIORITY[variant],
      sortOrder: 0,
      owner,
    });
  };

  const patterns = input.patterns.filter((p) => validatePattern(p).length === 0);

  // 1. A visit's own price (per visit, all carers): ignores day rates, so the same on every day.
  for (const p of patterns) {
    if (p.manualChargePerVisit == null) continue;
    const owner = `"${p.label}"`;
    const carers = Math.max(1, p.carersPerVisit);
    const perCarer = D(p.manualChargePerVisit).div(carers);
    if (perCarer.decimalPlaces() > 2) {
      issues.push(
        `${owner}: its own price £${D(p.manualChargePerVisit).toFixed(2)} does not split into whole pence across ${carers} carers; each carer's visit is billed separately.`,
      );
    }
    if (p.nightDuty === 'SLEEPING_NIGHT') {
      for (const v of variants) {
        put(`sleep:${v}`, { label: `${p.label} (sleeping night, own price)`, dayType: v, chargeMethod: 'SLEEP_IN', rateType: 'SLEEP_IN', amount: perCarer, minimumMinutes: null, variant: v }, owner);
      }
      continue;
    }
    if (p.nightDuty === 'WAKING_NIGHT') {
      issues.push(`${owner}: a waking night with its own visit price cannot be held on a charge card (waking nights are billed per hour). Agree an hourly waking-night rate.`);
      continue;
    }
    if (p.durationMinutes > MAX_FIXED_MINUTES) {
      issues.push(`${owner}: billing uses a fixed visit price only for visits up to ${MAX_FIXED_MINUTES} minutes, so its own price (£${D(p.manualChargePerVisit).toFixed(2)} for ${p.durationMinutes} min) cannot be carried. Agree an hourly rate or set the card by hand.`);
      continue;
    }
    for (const v of variants) {
      put(`fixed:${v}:${p.durationMinutes}`, { label: `${p.label} (own price, ${p.durationMinutes} min)`, dayType: v, chargeMethod: 'FIXED_VISIT', rateType: 'FIXED', amount: perCarer, minimumMinutes: p.durationMinutes, variant: v }, owner);
    }
  }

  // 2. Short-visit prices ("up to N minutes"): billing holds exact-length fixed prices, so one is written
  //    for each quoted visit length a band covers, and for each band's own limit.
  const bands = rates?.shortVisits ?? [];
  if (bands.length) {
    const lengths = new Set<number>();
    for (const b of bands) if (b.upToMinutes <= MAX_FIXED_MINUTES) lengths.add(b.upToMinutes);
    for (const p of patterns) {
      if (p.manualChargePerVisit != null || p.nightDuty !== 'NONE') continue;
      const band = bands.find((b) => p.durationMinutes <= b.upToMinutes);
      if (!band) continue;
      if (p.durationMinutes > MAX_FIXED_MINUTES) {
        issues.push(`"${p.label}": the short-visit price (up to ${band.upToMinutes} min) covers a ${p.durationMinutes}-minute visit, but billing uses fixed visit prices only up to ${MAX_FIXED_MINUTES} minutes; it will be billed by the hour.`);
        continue;
      }
      lengths.add(p.durationMinutes);
    }
    for (const m of [...lengths].sort((a, b) => a - b)) {
      const band = bands.find((b) => m <= b.upToMinutes)!;
      for (const v of variants) {
        const dr = dayRateFor(rates, v);
        const amount = D(band.pricePerVisit).times(upliftFactor(dr));
        if (amount.decimalPlaces() > 2) {
          issues.push(`Short visits of ${m} min on ${VARIANT_LABEL[v].toLowerCase()}s: £${band.pricePerVisit.toFixed(2)} + ${dr?.value ?? 0}% is not a whole number of pence (£${amount.toString()}).`);
        }
        put(`fixed:${v}:${m}`, { label: `Short visit up to ${band.upToMinutes} min (${m} min)`, dayType: v, chargeMethod: 'FIXED_VISIT', rateType: 'FIXED', amount, minimumMinutes: m, variant: v }, `Short visits of ${m} min`);
      }
    }
  }

  // 3. Hourly rate (a day's hourly rate replaces it; a day's % is added on top).
  for (const v of variants) {
    const dr = dayRateFor(rates, v);
    const amount =
      dr?.mode === 'HOURLY'
        ? D(dr.value)
        : frozen.hourlyRate
          ? frozen.hourlyRate.times(upliftFactor(dr))
          : null;
    if (!amount) continue;
    put(`hourly:${v}`, { label: `Hourly — ${VARIANT_LABEL[v].toLowerCase()}`, dayType: v, chargeMethod: 'HOURLY_PRO_RATA', rateType: 'HOURLY', amount, minimumMinutes: null, variant: v }, 'Hourly rate');
  }

  // 4. Nights. A night rate on the quote; otherwise a night pattern priced like a day visit.
  const nightPatterns = patterns.filter((p) => p.manualChargePerVisit == null && p.nightDuty && p.nightDuty !== 'NONE');
  if (rates?.sleepingNightPrice != null) {
    for (const v of variants) {
      const amount = D(rates.sleepingNightPrice).times(upliftFactor(dayRateFor(rates, v)));
      put(`sleep:${v}`, { label: `Sleeping night — ${VARIANT_LABEL[v].toLowerCase()}`, dayType: v, chargeMethod: 'SLEEP_IN', rateType: 'SLEEP_IN', amount, minimumMinutes: null, variant: v }, 'Sleeping night rate');
    }
  } else {
    for (const p of nightPatterns.filter((n) => n.nightDuty === 'SLEEPING_NIGHT')) {
      // The quote priced this night by its length; billing holds one price per night.
      for (const v of variants) {
        const perCarer = dayVisitPerCarer(p.durationMinutes, v, frozen);
        if (perCarer == null) continue;
        put(`sleep:${v}`, { label: `${p.label} (sleeping night)`, dayType: v, chargeMethod: 'SLEEP_IN', rateType: 'SLEEP_IN', amount: perCarer, minimumMinutes: null, variant: v }, `"${p.label}"`);
      }
    }
  }
  if (rates?.wakingNightHourly != null) {
    for (const v of variants) {
      const amount = D(rates.wakingNightHourly).times(upliftFactor(dayRateFor(rates, v)));
      put(`waking:${v}`, { label: `Waking night — ${VARIANT_LABEL[v].toLowerCase()}`, dayType: v, chargeMethod: 'WAKING_NIGHT', rateType: 'WAKING_NIGHT', amount, minimumMinutes: null, variant: v }, 'Waking night rate');
    }
  } else {
    for (const p of nightPatterns.filter((n) => n.nightDuty === 'WAKING_NIGHT')) {
      if (bands.some((b) => p.durationMinutes <= b.upToMinutes)) {
        issues.push(`"${p.label}": a waking night priced as a short visit cannot be held on a charge card (waking nights are billed per hour).`);
        continue;
      }
      for (const v of variants) {
        const dr = dayRateFor(rates, v);
        const hourly = dr?.mode === 'HOURLY' ? D(dr.value) : frozen.hourlyRate?.times(upliftFactor(dr));
        if (!hourly) continue;
        put(`waking:${v}`, { label: `${p.label} (waking night)`, dayType: v, chargeMethod: 'WAKING_NIGHT', rateType: 'WAKING_NIGHT', amount: hourly, minimumMinutes: null, variant: v }, `"${p.label}"`);
      }
    }
  }

  const rules = [...byKey.values()].map(({ owner: _owner, ...r }, i) => ({ ...r, sortOrder: i }));
  return { rules, issues: [...new Set(issues)] };
}

/** Per-carer price of a day-style visit of `minutes` on a day variant (band, else hourly), as the quote does it. */
function dayVisitPerCarer(
  minutes: number,
  v: DayVariant,
  frozen: FrozenQuoteRates,
): Prisma.Decimal | null {
  const rates = frozen.rates;
  const dr = dayRateFor(rates, v);
  const band = rates?.shortVisits?.find((b) => minutes <= b.upToMinutes);
  if (band) return D(band.pricePerVisit).times(upliftFactor(dr));
  const hourly = dr?.mode === 'HOURLY' ? D(dr.value) : frozen.hourlyRate;
  if (!hourly) return null;
  const base = hourly.times(minutes).div(60);
  return dr?.mode === 'PERCENT' ? base.times(upliftFactor(dr)) : base;
}

/* ─── payers on the quote → funding lines ─────────────────────────────── */

export type QuoteFundingRowLike = {
  id: string;
  payerType: 'PRIVATE_CLIENT' | 'LOCAL_AUTHORITY' | 'NHS' | 'OTHER';
  payerName: string | null;
  funderId: string | null;
  reference: string | null;
  method: 'FIXED' | 'PERCENTAGE' | 'PER_VISIT';
  amount: Prisma.Decimal | number | string;
  status: 'CONFIRMED' | 'PENDING_APPROVAL';
  weeklyAmount: Prisma.Decimal | number | string;
  sortOrder: number;
};

export type PlannedFundingLine = {
  /** `funding:<quote funding id>` or `client-remainder`; with the version id it identifies the line for good. */
  payerKey: string;
  quoteFundingId: string | null;
  payerType: QuoteFundingRowLike['payerType'];
  payerName: string | null;
  funderId: string | null;
  reference: string | null;
  /** Split of each visit charge; null when this is the only payer. */
  splitPercent: Prisma.Decimal | null;
  /** The share as worked out, even for a sole payer (100). */
  sharePercent: Prisma.Decimal;
  /** £ a week the quote expects from this payer. */
  weeklyAmount: Prisma.Decimal | null;
  /** FIXED: the agreed £ a week. */
  contributionAmount: Prisma.Decimal | null;
  /** True when a £ a week (or £ per visit) amount was turned into a percentage of the quoted week. */
  approximateSplit: boolean;
  /** Third party confirmed on the quote, or the client (who accepted it). */
  agreed: boolean;
  isPrimary: boolean;
  splitPriority: number;
};

export type FundingLinesPlan = { lines: PlannedFundingLine[]; issues: string[] };

/**
 * One funding line per payer on the accepted version, plus the client for whatever third parties
 * do not cover ("the client pays the rest"). Percentages carry over exactly; a £ amount becomes its
 * share of the quoted weekly total (to 2 dp, flagged). Splits total exactly 100 (RP-21).
 */
export function planQuoteFundingLines(input: {
  fundings: QuoteFundingRowLike[];
  fundingCategory: string;
  /** The quoted weekly total (visits + extras − discounts + VAT). */
  weeklyTotal: Prisma.Decimal | number;
  clientWeeklyLiability: Prisma.Decimal | number;
}): FundingLinesPlan {
  const issues: string[] = [];
  const weeklyTotal = D(input.weeklyTotal);
  const rows = [...input.fundings]
    .filter((f) => D(f.amount).gt(0))
    .sort((a, b) => a.sortOrder - b.sortOrder);

  const shareOf = (f: QuoteFundingRowLike): { pct: Prisma.Decimal; approx: boolean } | null => {
    if (f.method === 'PERCENTAGE') return { pct: D(f.amount).toDecimalPlaces(2), approx: false };
    if (weeklyTotal.lte(0)) return null;
    const exact = D(f.weeklyAmount).div(weeklyTotal).times(100);
    const pct = exact.toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP);
    return { pct, approx: !pct.eq(exact) || f.method === 'PER_VISIT' };
  };

  type Draft = Omit<PlannedFundingLine, 'splitPercent' | 'isPrimary' | 'splitPriority'>;
  const drafts: Draft[] = [];
  for (const f of rows) {
    const share = shareOf(f);
    if (!share) {
      issues.push(`${f.payerName || f.payerType}: the quote's weekly total is £0, so its share cannot be worked out.`);
      continue;
    }
    drafts.push({
      payerKey: `funding:${f.id}`,
      quoteFundingId: f.id,
      payerType: f.payerType,
      payerName: f.payerName,
      funderId: f.funderId,
      reference: f.reference,
      sharePercent: share.pct,
      weeklyAmount: D(f.weeklyAmount),
      contributionAmount: f.method === 'FIXED' ? D(f.amount) : null,
      approximateSplit: share.approx,
      agreed: f.payerType === 'PRIVATE_CLIENT' || f.status === 'CONFIRMED',
    });
    if (share.approx) {
      issues.push(
        `${f.payerName || f.payerType}: £${D(f.weeklyAmount).toFixed(2)} a week is held as ${share.pct.toFixed(2)}% of each visit (billing splits each visit by percentage).`,
      );
    }
  }

  const sum = drafts.reduce((s, d) => s.plus(d.sharePercent), ZERO);
  const remainder = HUNDRED.minus(sum);
  if (remainder.lt(0)) {
    issues.push(`The payers on the quote add up to ${sum.toFixed(2)}% of the week (over 100%); no splits were set. Set them on the Funding tab.`);
  } else if (remainder.gt(0)) {
    const privateRows = drafts.filter((d) => d.payerType === 'PRIVATE_CLIENT');
    if (privateRows.length === 1) {
      // The client's own row is "the client": it also pays whatever third parties do not cover.
      privateRows[0]!.sharePercent = privateRows[0]!.sharePercent.plus(remainder);
    } else {
      drafts.push({
        payerKey: 'client-remainder',
        quoteFundingId: null,
        payerType: 'PRIVATE_CLIENT',
        payerName: null,
        funderId: null,
        reference: null,
        sharePercent: remainder,
        weeklyAmount: D(input.clientWeeklyLiability),
        contributionAmount: null,
        approximateSplit: drafts.some((d) => d.approximateSplit),
        agreed: true,
      });
    }
  }

  const ordered = [
    ...drafts.filter((d) => d.payerType !== 'PRIVATE_CLIENT'),
    ...drafts.filter((d) => d.payerType === 'PRIVATE_CLIENT'),
  ];
  const sole = ordered.length === 1;
  const splitsUsable = !remainder.lt(0);
  let primaryIdx = 0;
  ordered.forEach((d, i) => {
    if (d.sharePercent.gt(ordered[primaryIdx]!.sharePercent)) primaryIdx = i;
  });
  const lines: PlannedFundingLine[] = ordered.map((d, i) => ({
    ...d,
    splitPercent: sole || !splitsUsable ? null : d.sharePercent,
    isPrimary: i === primaryIdx,
    splitPriority: i + 1,
  }));
  return { lines, issues };
}

/* ─── extras → agreed charges ─────────────────────────────────────────── */

export type QuoteExtraRowLike = {
  id: string;
  kind: 'SETUP_FEE' | 'MILEAGE' | 'DISCOUNT' | 'OTHER';
  description: string;
  frequency: 'ONE_OFF' | 'WEEKLY' | 'MONTHLY';
  amount: Prisma.Decimal | number | string | null;
  quantity: Prisma.Decimal | number | string | null;
  isPercentage: boolean;
  total: Prisma.Decimal | number | string;
};

export type PlannedAgreedCharge = {
  quoteExtraId: string;
  kind: QuoteExtraRowLike['kind'];
  description: string;
  frequency: QuoteExtraRowLike['frequency'];
  amount: Prisma.Decimal | null;
  percent: Prisma.Decimal | null;
  quantity: Prisma.Decimal | null;
  unitAmount: Prisma.Decimal | null;
};

/** Set-up fee, mileage, discount and other charges, priced as the quote priced them. */
export function planAgreedCharges(extras: QuoteExtraRowLike[]): PlannedAgreedCharge[] {
  return extras.map((e) => {
    const base = { quoteExtraId: e.id, kind: e.kind, description: e.description.trim() || e.kind, frequency: e.frequency };
    if (e.kind === 'DISCOUNT') {
      return e.isPercentage
        ? { ...base, amount: null, percent: D(e.amount ?? 0), quantity: null, unitAmount: null }
        : { ...base, amount: D(e.amount ?? 0).neg(), percent: null, quantity: null, unitAmount: null };
    }
    if (e.kind === 'MILEAGE') {
      const qty = D(e.quantity ?? 0);
      const rate = e.amount == null ? null : D(e.amount);
      return {
        ...base,
        amount: rate ? pennies(qty.times(rate)) : D(e.total),
        percent: null,
        quantity: qty,
        unitAmount: rate,
      };
    }
    return { ...base, amount: pennies(D(e.amount ?? e.total)), percent: null, quantity: null, unitAmount: null };
  });
}

/* ─── invoice frequency (RP-29) ───────────────────────────────────────── */

export type InvoiceFrequencySource =
  | 'FUNDER_INVOICE_TEMPLATE'
  | 'FUNDER_CHARGE_CARD'
  | 'QUOTE_CHARGE_CARD'
  | 'BRANCH_OR_ORGANISATION_CHARGE_CARD'
  | 'DEFAULT';

/**
 * How often the person is invoiced, decided once at conversion: the main payer's invoice template,
 * then the main payer's charge card, then the card the quote was priced from, then the branch /
 * organisation card that would otherwise apply; weekly when none says.
 */
export function resolveInvoiceBillingFrequency(input: {
  primaryFunderTemplateFrequency?: BillingFrequency | null;
  primaryFunderCardFrequency?: BillingFrequency | null;
  quoteCardFrequency?: BillingFrequency | null;
  fallbackCardFrequency?: BillingFrequency | null;
}): { frequency: BillingFrequency; source: InvoiceFrequencySource } {
  if (input.primaryFunderTemplateFrequency)
    return { frequency: input.primaryFunderTemplateFrequency, source: 'FUNDER_INVOICE_TEMPLATE' };
  if (input.primaryFunderCardFrequency)
    return { frequency: input.primaryFunderCardFrequency, source: 'FUNDER_CHARGE_CARD' };
  if (input.quoteCardFrequency) return { frequency: input.quoteCardFrequency, source: 'QUOTE_CHARGE_CARD' };
  if (input.fallbackCardFrequency)
    return { frequency: input.fallbackCardFrequency, source: 'BRANCH_OR_ORGANISATION_CHARGE_CARD' };
  return { frequency: 'WEEKLY', source: 'DEFAULT' };
}

/* ─── "Billing matches quote" ─────────────────────────────────────────── */

export type ParityRow = {
  patternIndex: number;
  label: string;
  date: string;
  weekday: string;
  isBankHoliday: boolean;
  carers: number;
  minutes: number;
  quoteAmount: string;
  quoteRateReference: string;
  /** What billing charges for the visit (all carers), or null when no rule on the card applies. */
  billedAmount: string | null;
  billedRule: string | null;
  difference: string | null;
  matches: boolean;
};

/**
 * Price each quoted visit two ways — as the quote did (`priceOccurrence`) and as billing does
 * (`calculateBillableAmount`, the visit reconciliation engine) with the card's rules — for the
 * days of the quote's reference week the visit runs on, its one-off dates, and one bank holiday.
 *
 * Each carer's visit is billed separately (multi-carer charge mode COMBINED); in FIXED mode a
 * double-up visit is billed once, so the quote's per-carer price × carers cannot match.
 */
export function compareQuoteWithChargeCard(input: {
  patterns: QuotePatternInput[];
  frozen: FrozenQuoteRates;
  timeZone: string;
  referenceWeekStart: string;
  bankHolidays: Set<string>;
  /** A bank holiday to price every recurring visit on (null = none known). */
  bankHolidayProbe: string | null;
  card: { rules: ChargeCardRuleLike[]; defaultChargeMethod: string };
  multiCarerMode: 'COMBINED' | 'FIXED';
}): ParityRow[] {
  const ctx: QuotePricingContext = {
    hourlyRate: input.frozen.hourlyRate ? Number(input.frozen.hourlyRate) : null,
    rates: input.frozen.rates,
    timeZone: input.timeZone,
    bankHolidays: input.bankHolidays,
    referenceWeekStart: input.referenceWeekStart,
    calendarMonth: input.referenceWeekStart.slice(0, 7),
    vat: { rate: null, label: 'VAT not added' },
  };
  const week = Array.from({ length: 7 }, (_, i) => addDaysToOperationalIso(input.referenceWeekStart, i));
  const rows: ParityRow[] = [];
  input.patterns.forEach((p, index) => {
    if (validatePattern(p).length) return;
    const probes: Array<{ day: string; bh: boolean }> =
      p.frequency === 'ONE_OFF'
        ? (p.oneOffDates ?? []).map((day) => ({ day, bh: input.bankHolidays.has(day) }))
        : [
            ...week
              .filter((day) => p.daysOfWeek.includes(new Date(`${day}T00:00:00Z`).getUTCDay()))
              .map((day) => ({ day, bh: false })),
            ...(input.bankHolidayProbe ? [{ day: input.bankHolidayProbe, bh: true }] : []),
          ];
    for (const { day, bh } of probes) {
      const quoted = priceOccurrence(p, day, ctx, bh);
      if (quoted.amount == null) continue;
      const minutes = quotedVisitMinutes(p, day, input.timeZone);
      const start = combineOperationalDateAndHm(day, p.startTime, input.timeZone);
      const end = new Date(start.getTime() + minutes * 60_000);
      const calc = calculateBillableAmount(
        input.card.rules,
        start,
        minutes,
        input.card.defaultChargeMethod,
        bh,
        {
          start,
          end,
          timeZone: input.timeZone,
          isBankHolidayFn: (d) => bh && dayKeyInTimeZone(d, input.timeZone) === day,
        },
        p.nightDuty ?? 'NONE',
        minutes,
      );
      const carers = Math.max(1, p.carersPerVisit);
      const billedRows = input.multiCarerMode === 'FIXED' ? 1 : carers;
      // Each carer's visit is stored to the penny (VisitReconciliation.billableAmount is Decimal(12,2)).
      const billed = calc ? pennies(D(calc.amount)).times(billedRows) : null;
      const quote = pennies(D(quoted.amount));
      rows.push({
        patternIndex: index,
        label: p.label,
        date: day,
        weekday: quoted.weekday,
        isBankHoliday: bh,
        carers,
        minutes,
        quoteAmount: quote.toFixed(2),
        quoteRateReference: quoted.rateReference,
        billedAmount: billed ? billed.toFixed(2) : null,
        billedRule: calc?.label ?? null,
        difference: billed ? billed.minus(quote).toFixed(2) : null,
        matches: billed != null && billed.eq(quote),
      });
    }
  });
  return rows;
}

/* ─── stored quote rows → pricing inputs ──────────────────────────────── */

const dayOf = (d: string | Date) => (typeof d === 'string' ? d.slice(0, 10) : d.toISOString().slice(0, 10));

/** Stored visit patterns as the quote pricing reads them (same mapping as QuotationsService). */
export function quotePatternInputs(
  rows: Array<{
    label: string;
    startTime: string;
    endTime: string | null;
    windowEndTime: string | null;
    durationMinutes: number;
    daysOfWeek: number[];
    frequency: QuotePatternInput['frequency'];
    effectiveFrom: Date | null;
    effectiveTo: Date | null;
    oneOffDates: Date[];
    carersPerVisit: number;
    nightDuty: QuotePatternInput['nightDuty'];
    manualChargePerVisit: Prisma.Decimal | number | null;
    overrideReason: string | null;
  }>,
): QuotePatternInput[] {
  return rows.map((p) => ({
    label: p.label,
    startTime: p.startTime,
    endTime: p.endTime ?? null,
    windowEndTime: p.windowEndTime ?? null,
    durationMinutes: p.durationMinutes,
    daysOfWeek: p.daysOfWeek ?? [],
    frequency: p.frequency,
    effectiveFrom: p.effectiveFrom ? dayOf(p.effectiveFrom) : null,
    effectiveTo: p.effectiveTo ? dayOf(p.effectiveTo) : null,
    oneOffDates: (p.oneOffDates ?? []).map(dayOf),
    carersPerVisit: p.carersPerVisit,
    nightDuty: p.nightDuty ?? 'NONE',
    manualChargePerVisit: p.manualChargePerVisit == null ? null : Number(p.manualChargePerVisit),
    overrideReason: p.overrideReason ?? null,
  }));
}
