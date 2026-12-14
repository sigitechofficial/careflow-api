import { Prisma } from '@prisma/client';
import { dayKeyInTimeZone } from '../common/utils/operational-day.util';
import { pickPayCardVersionForDay } from './pay-card-version.util';

type Db = Pick<Prisma.TransactionClient, 'chargeCardRule' | 'chargeCardVersion'>;

type RuleRow = Awaited<ReturnType<Prisma.TransactionClient['chargeCardRule']['findMany']>>[number];

/**
 * RP-07: the rates of a charge card in force on the visit's calendar day (organisation timezone):
 * the version with the latest effectiveFrom on or before that day. A card with no version history,
 * or a call with no day, uses the current rates.
 */
export async function chargeRulesInForce(
  db: Db,
  chargeCardId: string,
  at: Date | null | undefined,
  timeZone?: string,
): Promise<RuleRow[]> {
  const all = await db.chargeCardRule.findMany({ where: { chargeCardId } });
  const current = all.filter((r) => r.supersededAt == null);
  if (!at) return current;
  const versions = await db.chargeCardVersion.findMany({
    where: { chargeCardId },
    select: { version: true, effectiveFrom: true },
  });
  if (versions.length < 2) return current;
  const picked = pickPayCardVersionForDay(versions, dayKeyInTimeZone(at, timeZone));
  if (picked == null) return current;
  const inForce = all.filter((r) => (r.version ?? 1) === picked);
  return inForce.length ? inForce : current;
}

/** The rate-defining fields of a rule (everything but the amount, multiplier and ordering). */
export function chargeRuleKey(rule: {
  serviceType?: string | null;
  dayType?: string | null;
  startTime?: string | null;
  endTime?: string | null;
  chargeMethod?: string | null;
  rateType?: string | null;
  minimumMinutes?: number | null;
  label?: string | null;
}): string {
  return [
    rule.serviceType ?? '',
    rule.dayType ?? 'ANY',
    rule.startTime ?? '',
    rule.endTime ?? '',
    rule.chargeMethod ?? '',
    rule.rateType ?? '',
    rule.minimumMinutes ?? '',
    (rule.label ?? '').trim().toLowerCase(),
  ].join('|');
}

type Ratable = Parameters<typeof chargeRuleKey>[0] & {
  amount: Prisma.Decimal | number | string;
  multiplier?: Prisma.Decimal | number | string | null;
  roundingRule?: string | null;
  chargeableFlag?: boolean | null;
  priority?: number | null;
};

const dec = (v: Prisma.Decimal | number | string | null | undefined) => new Prisma.Decimal(v == null ? 0 : (v as Prisma.Decimal.Value));

/** A rule set in canonical form (sorted, money as fixed strings) for snapshots and comparison. */
export function canonicalChargeRules(rules: Ratable[]) {
  return rules
    .map((r) => ({
      key: chargeRuleKey(r),
      label: r.label ?? null,
      serviceType: r.serviceType ?? null,
      dayType: r.dayType ?? 'ANY',
      startTime: r.startTime ?? null,
      endTime: r.endTime ?? null,
      chargeMethod: r.chargeMethod ?? 'HOURLY_PRO_RATA',
      rateType: r.rateType ?? 'HOURLY',
      amount: dec(r.amount).toFixed(4),
      multiplier: r.multiplier == null ? null : dec(r.multiplier).toFixed(4),
      minimumMinutes: r.minimumMinutes ?? null,
      roundingRule: r.roundingRule ?? null,
      chargeableFlag: r.chargeableFlag ?? true,
      priority: r.priority ?? 0,
    }))
    .sort((a, b) => a.key.localeCompare(b.key) || a.amount.localeCompare(b.amount));
}

/**
 * RP-07: how big a rate change is, for the approval threshold: the largest change of any rate in
 * percent (a rate that is new or removed counts as 100%). Equal rule sets give 0.
 */
export function rateChangePercent(before: Ratable[], after: Ratable[]): Prisma.Decimal {
  const a = canonicalChargeRules(before);
  const b = canonicalChargeRules(after);
  const byKey = (rows: typeof a) => {
    const m = new Map<string, (typeof a)[number][]>();
    for (const r of rows) m.set(r.key, [...(m.get(r.key) ?? []), r]);
    return m;
  };
  const ma = byKey(a);
  const mb = byKey(b);
  let max = new Prisma.Decimal(0);
  const keys = new Set([...ma.keys(), ...mb.keys()]);
  for (const k of keys) {
    const ra = ma.get(k) ?? [];
    const rb = mb.get(k) ?? [];
    if (ra.length !== rb.length) {
      max = Prisma.Decimal.max(max, 100);
      continue;
    }
    ra.forEach((x, i) => {
      const y = rb[i]!;
      for (const [p, q] of [
        [x.amount, y.amount],
        [x.multiplier, y.multiplier],
      ] as const) {
        if (p === q) continue;
        const from = dec(p);
        const to = dec(q);
        if (from.isZero()) {
          max = Prisma.Decimal.max(max, to.isZero() ? 0 : 100);
        } else {
          max = Prisma.Decimal.max(max, to.minus(from).abs().div(from.abs()).times(100));
        }
      }
    });
  }
  return max.toDecimalPlaces(4);
}
