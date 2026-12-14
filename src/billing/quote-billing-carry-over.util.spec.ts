import { Prisma } from '@prisma/client';
import {
  buildQuoteChargeRules,
  compareQuoteWithChargeCard,
  frozenQuoteRates,
  planAgreedCharges,
  planQuoteFundingLines,
  resolveInvoiceBillingFrequency,
  type FrozenQuoteRates,
  type QuoteFundingRowLike,
} from './quote-billing-carry-over.util';
import type { QuotePatternInput, QuoteRates } from '../crm/quotations/quote-pricing.util';

const TZ = 'Europe/London';
const D = (v: number | string) => new Prisma.Decimal(v);
const frozen = (hourly: number | null, rates: QuoteRates | null = null): FrozenQuoteRates => ({
  hourlyRate: hourly == null ? null : D(hourly),
  rates,
  manualWeeklyTotal: null,
  isTotalAmountQuote: false,
  legacyCardId: null,
});
const pattern = (over: Partial<QuotePatternInput>): QuotePatternInput => ({
  label: 'Visit',
  startTime: '09:00',
  endTime: '10:00',
  durationMinutes: 60,
  daysOfWeek: [1, 2, 3, 4, 5, 6, 0],
  frequency: 'WEEKLY',
  carersPerVisit: 1,
  nightDuty: 'NONE',
  ...over,
});
/** Every generated rule, priced by billing, against the quote, for a week plus a bank holiday. */
function parity(f: FrozenQuoteRates, patterns: QuotePatternInput[], mode: 'COMBINED' | 'FIXED' = 'COMBINED') {
  const plan = buildQuoteChargeRules({ frozen: f, patterns });
  const rows = compareQuoteWithChargeCard({
    patterns,
    frozen: f,
    timeZone: TZ,
    referenceWeekStart: '2027-04-05',
    bankHolidays: new Set(['2027-05-03']),
    bankHolidayProbe: '2027-05-03',
    card: {
      rules: plan.rules.map((r) => ({ ...r, startTime: null, endTime: null })),
      defaultChargeMethod: 'HOURLY_PRO_RATA',
    },
    multiCarerMode: mode,
  });
  return { plan, rows };
}

describe('RP-19 frozen quote rates', () => {
  it('uses the issued snapshot (what the client received) over the version columns', () => {
    const f = frozenQuoteRates({
      pricingSnapshot: { hourlyRate: 24, rates: { weekend: { mode: 'PERCENT', value: 10 } }, pricing: {} },
      hourlyRate: D(30),
      rates: null,
      clientLayout: 'DETAILED',
      manualWeeklyTotal: null,
    });
    expect(f.hourlyRate?.toString()).toBe('24');
    expect(f.rates?.weekend).toEqual({ mode: 'PERCENT', value: 10 });
    expect(f.isTotalAmountQuote).toBe(false);
  });

  it('recognises a total-amount quote and a quote priced from a shared card before hand pricing', () => {
    expect(
      frozenQuoteRates({ pricingSnapshot: { pricing: { manual: true }, manualWeeklyTotal: 400 }, hourlyRate: null, rates: null, clientLayout: 'SUMMARY', manualWeeklyTotal: D(400) }),
    ).toMatchObject({ isTotalAmountQuote: true });
    expect(
      frozenQuoteRates({ pricingSnapshot: { hourlyRate: null, card: { id: 'c1', name: 'Std' } }, hourlyRate: null, rates: null, clientLayout: 'DETAILED', manualWeeklyTotal: null }).legacyCardId,
    ).toBe('c1');
  });
});

describe('RP-19 quote rates → charge card rules (priced back by the billing engine)', () => {
  it('a plain hourly quote is one any-day hourly rule and prices every day the same', () => {
    const { plan, rows } = parity(frozen(24), [pattern({})]);
    expect(plan.rules).toEqual([
      expect.objectContaining({ dayType: 'ANY', rateType: 'HOURLY', chargeMethod: 'HOURLY_PRO_RATA', priority: 0 }),
    ]);
    expect(plan.rules[0]!.amount.toString()).toBe('24');
    expect(rows.every((r) => r.matches && r.quoteAmount === '24.00')).toBe(true);
    expect(rows).toHaveLength(8); // 7 days + bank holiday
  });

  it('weekend % and bank holiday hourly rates get their own rules with higher priority', () => {
    const rates: QuoteRates = { weekend: { mode: 'PERCENT', value: 12.5 }, bankHoliday: { mode: 'HOURLY', value: 40 } };
    const { rows } = parity(frozen(24), [pattern({ startTime: '10:00', endTime: '11:15', durationMinutes: 75 })]);
    const withDays = parity(frozen(24, rates), [pattern({ startTime: '10:00', endTime: '11:15', durationMinutes: 75 })]);
    expect(withDays.plan.rules.map((r) => [r.dayType, r.amount.toString(), r.priority])).toEqual([
      ['ANY', '24', 0],
      ['SATURDAY', '27', 10],
      ['SUNDAY', '27', 10],
      ['BANK_HOLIDAY', '40', 20],
    ]);
    expect(withDays.rows.filter((r) => !r.matches)).toEqual([]);
    expect(withDays.rows.find((r) => r.weekday === 'Saturday')!.quoteAmount).toBe('33.75');
    expect(withDays.rows.find((r) => r.isBankHoliday)!.quoteAmount).toBe('50.00');
    expect(rows.every((r) => r.matches)).toBe(true);
  });

  it('short-visit prices become exact-length fixed prices, uplifted on weekends', () => {
    const rates: QuoteRates = { shortVisits: [{ upToMinutes: 20, pricePerVisit: 11 }, { upToMinutes: 45, pricePerVisit: 19.5 }], weekend: { mode: 'PERCENT', value: 10 } };
    const patterns = [
      pattern({ label: 'Quick', startTime: '07:00', endTime: '07:15', durationMinutes: 15 }),
      pattern({ label: 'Medication', startTime: '13:00', endTime: '13:30', durationMinutes: 30 }),
    ];
    const { plan, rows } = parity(frozen(24, rates), patterns);
    const fixed = plan.rules.filter((r) => r.rateType === 'FIXED').map((r) => [r.dayType, r.minimumMinutes, r.amount.toString()]);
    expect(fixed).toEqual(
      expect.arrayContaining([
        ['ANY', 15, '11'],
        ['ANY', 20, '11'],
        ['ANY', 30, '19.5'],
        ['ANY', 45, '19.5'],
        ['SATURDAY', 30, '21.45'],
      ]),
    );
    expect(rows.filter((r) => !r.matches)).toEqual([]);
  });

  it('a visit with its own price is billed at that price on every day, split across carers', () => {
    const p = pattern({ label: 'Double-up', startTime: '18:00', endTime: '18:45', durationMinutes: 45, carersPerVisit: 2, manualChargePerVisit: 40 });
    const { plan, rows } = parity(frozen(24, { weekend: { mode: 'PERCENT', value: 10 } }), [p]);
    expect(plan.rules.filter((r) => r.rateType === 'FIXED').map((r) => [r.dayType, r.minimumMinutes, r.amount.toString()])).toEqual([
      ['ANY', 45, '20'],
      ['SATURDAY', 45, '20'],
      ['SUNDAY', 45, '20'],
    ]);
    expect(rows.every((r) => r.matches && r.quoteAmount === '40.00')).toBe(true);
  });

  it('says what it cannot hold: own price over an hour, a band over an hour, two prices for one length', () => {
    const { plan } = parity(frozen(24, { shortVisits: [{ upToMinutes: 90, pricePerVisit: 30 }] }), [
      pattern({ label: 'Long own price', startTime: '09:00', endTime: '11:00', durationMinutes: 120, manualChargePerVisit: 70 }),
      pattern({ label: 'Long band', startTime: '12:00', endTime: '13:15', durationMinutes: 75 }),
      pattern({ label: 'Own 30', startTime: '15:00', endTime: '15:30', durationMinutes: 30, manualChargePerVisit: 20 }),
      pattern({ label: 'Band 30', startTime: '16:00', endTime: '16:30', durationMinutes: 30 }),
    ]);
    const text = plan.issues.join('\n');
    expect(text).toContain('"Long own price": billing uses a fixed visit price only for visits up to 60 minutes');
    expect(text).toContain('"Long band": the short-visit price (up to 90 min) covers a 75-minute visit');
    expect(text).toContain('need different prices (£30.00 and £20.00)');
  });

  it('nights: a sleeping night price, a waking night hourly rate, and a night priced like a visit', () => {
    const rates: QuoteRates = { sleepingNightPrice: 90, wakingNightHourly: 20, weekend: { mode: 'PERCENT', value: 10 } };
    const nights = [
      pattern({ label: 'Sleep-in', startTime: '22:00', endTime: '07:00', durationMinutes: 540, nightDuty: 'SLEEPING_NIGHT' }),
      pattern({ label: 'Waking', startTime: '22:00', endTime: '06:00', durationMinutes: 480, nightDuty: 'WAKING_NIGHT' }),
    ];
    const { plan, rows } = parity(frozen(24, rates), nights);
    expect(plan.rules.filter((r) => r.chargeMethod === 'SLEEP_IN').map((r) => [r.dayType, r.amount.toString()])).toEqual([
      ['ANY', '90'],
      ['SATURDAY', '99'],
      ['SUNDAY', '99'],
    ]);
    expect(rows.filter((r) => !r.matches)).toEqual([]);

    const noNightRate = parity(frozen(24), [nights[0]!]);
    expect(noNightRate.plan.rules.find((r) => r.chargeMethod === 'SLEEP_IN')!.amount.toString()).toBe('216');
    expect(noNightRate.rows.every((r) => r.matches)).toBe(true);
  });

  it('a total-amount quote has no per-visit rules and says so', () => {
    const plan = buildQuoteChargeRules({
      frozen: { ...frozen(null), isTotalAmountQuote: true, manualWeeklyTotal: D(400) },
      patterns: [pattern({})],
    });
    expect(plan.rules).toEqual([]);
    expect(plan.issues[0]).toContain('total-amount quote (£400.00 a week)');
  });

  it('the comparison catches a card that differs from the quote, and FIXED multi-carer mode', () => {
    const p = pattern({ carersPerVisit: 2 });
    const plan = buildQuoteChargeRules({ frozen: frozen(24), patterns: [p] });
    const changed = plan.rules.map((r) => ({ ...r, amount: D('24.50') }));
    const rows = compareQuoteWithChargeCard({
      patterns: [p],
      frozen: frozen(24),
      timeZone: TZ,
      referenceWeekStart: '2027-04-05',
      bankHolidays: new Set(),
      bankHolidayProbe: null,
      card: { rules: changed, defaultChargeMethod: 'HOURLY_PRO_RATA' },
      multiCarerMode: 'COMBINED',
    });
    expect(rows[0]).toMatchObject({ quoteAmount: '48.00', billedAmount: '49.00', difference: '1.00', matches: false });
    expect(parity(frozen(24), [p], 'FIXED').rows[0]).toMatchObject({ quoteAmount: '48.00', billedAmount: '24.00', matches: false });
  });
});

describe('RP-19 payers → funding lines', () => {
  const row = (over: Partial<QuoteFundingRowLike>): QuoteFundingRowLike => ({
    id: 'f1',
    payerType: 'LOCAL_AUTHORITY',
    payerName: 'Council',
    funderId: 'kcc',
    reference: null,
    method: 'PERCENTAGE',
    amount: 60,
    status: 'CONFIRMED',
    weeklyAmount: 0,
    sortOrder: 0,
    ...over,
  });

  it('a private quote is one client line with no split', () => {
    const { lines, issues } = planQuoteFundingLines({ fundings: [], fundingCategory: 'PRIVATE', weeklyTotal: 300, clientWeeklyLiability: 300 });
    expect(issues).toEqual([]);
    expect(lines).toEqual([expect.objectContaining({ payerKey: 'client-remainder', payerType: 'PRIVATE_CLIENT', splitPercent: null, isPrimary: true, agreed: true })]);
  });

  it('council 60% (confirmed) + the client for the rest: exact Decimal split totalling 100', () => {
    const { lines } = planQuoteFundingLines({ fundings: [row({ weeklyAmount: 180 })], fundingCategory: 'MIXED', weeklyTotal: 300, clientWeeklyLiability: 120 });
    expect(lines.map((l) => [l.payerKey, l.splitPercent?.toFixed(2), l.isPrimary, l.splitPriority, l.agreed])).toEqual([
      ['funding:f1', '60.00', true, 1, true],
      ['client-remainder', '40.00', false, 2, true],
    ]);
  });

  it('the client’s own row on the quote is the client: it takes the remainder instead of a second client line', () => {
    const { lines } = planQuoteFundingLines({
      fundings: [row({ method: 'PERCENTAGE', amount: 50 }), row({ id: 'f2', payerType: 'PRIVATE_CLIENT', payerName: 'Son', funderId: null, method: 'PERCENTAGE', amount: 20, sortOrder: 1 })],
      fundingCategory: 'MIXED',
      weeklyTotal: 300,
      clientWeeklyLiability: 150,
    });
    expect(lines.map((l) => [l.payerKey, l.splitPercent?.toFixed(2)])).toEqual([
      ['funding:f1', '50.00'],
      ['funding:f2', '50.00'],
    ]);
  });

  it('a £ a week contribution becomes its share of the quoted week, flagged when it does not divide exactly', () => {
    const { lines, issues } = planQuoteFundingLines({
      fundings: [row({ method: 'FIXED', amount: 100, weeklyAmount: 100, status: 'PENDING_APPROVAL' })],
      fundingCategory: 'MIXED',
      weeklyTotal: 300,
      clientWeeklyLiability: 200,
    });
    expect(lines.map((l) => [l.splitPercent?.toFixed(2), l.contributionAmount?.toFixed(2) ?? null, l.approximateSplit, l.agreed])).toEqual([
      ['33.33', '100.00', true, false],
      ['66.67', null, true, true],
    ]);
    expect(lines.reduce((s, l) => s.plus(l.splitPercent!), D(0)).toFixed(2)).toBe('100.00');
    expect(issues[0]).toContain('£100.00 a week is held as 33.33% of each visit');
  });

  it('payers over 100% are reported and no splits are guessed', () => {
    const { lines, issues } = planQuoteFundingLines({
      fundings: [row({ method: 'FIXED', amount: 400, weeklyAmount: 400 })],
      fundingCategory: 'MIXED',
      weeklyTotal: 300,
      clientWeeklyLiability: 0,
    });
    expect(lines.every((l) => l.splitPercent === null)).toBe(true);
    expect(issues.join(' ')).toContain('over 100%');
  });
});

describe('RP-19 extras → agreed charges', () => {
  it('prices set-up fee, mileage and discounts as the quote did', () => {
    const out = planAgreedCharges([
      { id: 'a', kind: 'SETUP_FEE', description: 'Set-up', frequency: 'ONE_OFF', amount: 50, quantity: null, isPercentage: false, total: 50 },
      { id: 'b', kind: 'MILEAGE', description: 'Mileage', frequency: 'WEEKLY', amount: '0.45', quantity: 12, isPercentage: false, total: '5.40' },
      { id: 'c', kind: 'DISCOUNT', description: '10% off', frequency: 'WEEKLY', amount: 10, quantity: null, isPercentage: true, total: 0 },
      { id: 'd', kind: 'DISCOUNT', description: '£5 off', frequency: 'MONTHLY', amount: 5, quantity: null, isPercentage: false, total: -5 },
    ]);
    expect(out.map((c) => [c.kind, c.amount?.toFixed(2) ?? null, c.percent?.toString() ?? null, c.quantity?.toString() ?? null])).toEqual([
      ['SETUP_FEE', '50.00', null, null],
      ['MILEAGE', '5.40', null, '12'],
      ['DISCOUNT', null, '10', null],
      ['DISCOUNT', '-5.00', null, null],
    ]);
  });
});

describe('RP-29 invoice frequency at conversion', () => {
  it('takes the main payer’s template, then its card, then the quote’s card, then the branch card, else weekly', () => {
    expect(resolveInvoiceBillingFrequency({ primaryFunderTemplateFrequency: 'FOUR_WEEKLY', primaryFunderCardFrequency: 'MONTHLY' })).toEqual({ frequency: 'FOUR_WEEKLY', source: 'FUNDER_INVOICE_TEMPLATE' });
    expect(resolveInvoiceBillingFrequency({ primaryFunderCardFrequency: 'MONTHLY', quoteCardFrequency: 'WEEKLY' })).toEqual({ frequency: 'MONTHLY', source: 'FUNDER_CHARGE_CARD' });
    expect(resolveInvoiceBillingFrequency({ quoteCardFrequency: 'FOUR_WEEKLY', fallbackCardFrequency: 'MONTHLY' })).toEqual({ frequency: 'FOUR_WEEKLY', source: 'QUOTE_CHARGE_CARD' });
    expect(resolveInvoiceBillingFrequency({ fallbackCardFrequency: 'MONTHLY' })).toEqual({ frequency: 'MONTHLY', source: 'BRANCH_OR_ORGANISATION_CHARGE_CARD' });
    expect(resolveInvoiceBillingFrequency({})).toEqual({ frequency: 'WEEKLY', source: 'DEFAULT' });
  });
});
