import { nmwHourlyRate, type NmwWorkerCategory } from './pay-compliance.util';

/**
 * PAY1 (D42): statutory minimum wage rates, dated, from billing.MinimumWageRate (Settings > Minimum
 * wage rates). Before, the rates were fixed in code, and nothing checked pay card rates against them,
 * so a card paying £12.60 an hour stayed in use after the National Living Wage went to £12.71.
 */

export const MINIMUM_WAGE_CATEGORIES: readonly NmwWorkerCategory[] = [
  'AGE_21_AND_OVER',
  'AGE_18_TO_20',
  'UNDER_18',
  'APPRENTICE',
];

export const MINIMUM_WAGE_CATEGORY_LABELS: Record<NmwWorkerCategory, string> = {
  AGE_21_AND_OVER: '21 and over (National Living Wage)',
  AGE_18_TO_20: '18 to 20',
  UNDER_18: 'Under 18',
  APPRENTICE: 'Apprentice',
};

export type MinimumWageRateRow = { category: string; effectiveFrom: Date; hourlyRate: number };

type Db = {
  minimumWageRate: {
    findMany(args: {
      where: { deletedAt: null };
      select: { category: true; effectiveFrom: true; hourlyRate: true };
    }): Promise<Array<{ category: string; effectiveFrom: Date; hourlyRate: unknown }>>;
  };
};

export async function loadMinimumWageRates(db: Partial<Db>): Promise<MinimumWageRateRow[]> {
  // A client without the table (a test double) falls back to the rates fixed in code.
  if (!db.minimumWageRate?.findMany) return [];
  const rows = await db.minimumWageRate.findMany({
    where: { deletedAt: null },
    select: { category: true, effectiveFrom: true, hourlyRate: true },
  });
  return rows.map((r) => ({ category: r.category, effectiveFrom: r.effectiveFrom, hourlyRate: Number(r.hourlyRate) }));
}

/**
 * The rate in force for the band on the date: the latest row starting on or before it. With no row
 * for the band yet (an empty table), the rates fixed in code are the fallback.
 */
export function minimumWageRateOn(rates: MinimumWageRateRow[], category: NmwWorkerCategory, asOf: Date): number {
  let best: MinimumWageRateRow | null = null;
  for (const r of rates) {
    if (r.category !== category || r.effectiveFrom.getTime() > asOf.getTime()) continue;
    if (!best || r.effectiveFrom.getTime() > best.effectiveFrom.getTime()) best = r;
  }
  return best ? best.hourlyRate : nmwHourlyRate(category, asOf);
}

/** Rates published but not started yet, for the band (earliest first). */
export function upcomingMinimumWageRates(
  rates: MinimumWageRateRow[],
  category: NmwWorkerCategory,
  after: Date,
): MinimumWageRateRow[] {
  return rates
    .filter((r) => r.category === category && r.effectiveFrom.getTime() > after.getTime())
    .sort((a, b) => a.effectiveFrom.getTime() - b.effectiveFrom.getTime());
}

export type PayRuleForCheck = {
  label?: string | null;
  rateType?: string | null;
  amount: unknown;
  appliesToVisit?: boolean | null;
  appliesToTravel?: boolean | null;
  appliesToWaiting?: boolean | null;
  appliesToTraining?: boolean | null;
};

export type MinimumWageFinding = {
  label: string;
  hourlyRate: number;
  requiredHourly: number;
  /** The date the required rate starts (today's rate, or a published later one). */
  from: string;
  category: NmwWorkerCategory;
};

const ymd = (d: Date) => d.toISOString().slice(0, 10);

/**
 * Hourly working-time rates below the minimum wage for the band, on the date the rates apply and on
 * any published later rate. Fixed per-visit rates and enhancements (multipliers, uplifts) are not
 * hourly rates, so the payroll run's period assessment checks those.
 */
export function payRulesBelowMinimumWage(
  rules: PayRuleForCheck[],
  rates: MinimumWageRateRow[],
  category: NmwWorkerCategory,
  appliesFrom: Date,
): MinimumWageFinding[] {
  const checkpoints = [
    { at: appliesFrom, rate: minimumWageRateOn(rates, category, appliesFrom) },
    ...upcomingMinimumWageRates(rates, category, appliesFrom).map((r) => ({ at: r.effectiveFrom, rate: r.hourlyRate })),
  ];
  const findings: MinimumWageFinding[] = [];
  rules.forEach((rule, i) => {
    if ((rule.rateType ?? 'HOURLY') !== 'HOURLY') return;
    const working = rule.appliesToVisit !== false || rule.appliesToTravel || rule.appliesToWaiting || rule.appliesToTraining;
    if (!working) return;
    const amount = Number(rule.amount);
    if (!Number.isFinite(amount) || amount <= 0) return;
    const breach = checkpoints.find((c) => amount + 1e-9 < c.rate);
    if (!breach) return;
    findings.push({
      label: rule.label?.trim() || `Rate ${i + 1}`,
      hourlyRate: amount,
      requiredHourly: breach.rate,
      from: ymd(breach.at),
      category,
    });
  });
  return findings;
}

export function minimumWageFindingText(f: MinimumWageFinding): string {
  return `${f.label}: £${f.hourlyRate.toFixed(2)}/h is below the minimum wage for ${MINIMUM_WAGE_CATEGORY_LABELS[f.category].toLowerCase()} (£${f.requiredHourly.toFixed(2)}/h from ${f.from}).`;
}
