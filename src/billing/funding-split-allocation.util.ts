import { Prisma } from '@prisma/client';

/**
 * RP-21: who pays a charge on a day and how much, in exact money.
 *
 * - Amounts are Prisma.Decimal and always sum to the total to the penny (largest remainder: every share
 *   gets its whole pennies, and the pennies left over go to the largest fractional parts, ties to the
 *   earlier line in split order). No line "absorbs the difference".
 * - A charge is billed only when the split is complete for that day: one line in force pays it all; with
 *   several, either exactly one is primary and none has a split %, or their split % total exactly 100.00.
 *   Anything else is an issue (the visit becomes an exception) instead of a guess.
 */
type Dec = Prisma.Decimal;
const D = (v: Prisma.Decimal.Value) => new Prisma.Decimal(v);
const ZERO = D(0);
const HUNDRED = D(100);

export type SplitLine = {
  id: string;
  funderId: string | null;
  funderName?: string | null;
  splitPercent: Prisma.Decimal.Value | null;
  splitPriority: number;
  isPrimary: boolean;
};

export type SplitShare<T extends SplitLine> = {
  line: T;
  amount: Dec;
  /** The line's split %, when it has one (for display on the invoice line). */
  splitPercent: Dec | null;
};

const percentOf = (l: SplitLine): Dec => (l.splitPercent == null ? ZERO : D(l.splitPercent));

/**
 * Splits `total` (to the penny) in proportion to `weights` by largest remainder. The result sums exactly
 * to `total`; a weight of 0 gets 0. Works for negative totals (credits) by sign.
 */
export function allocateLargestRemainder(total: Prisma.Decimal.Value, weights: Prisma.Decimal.Value[]): Dec[] {
  const t = D(total).toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP);
  const ws = weights.map((w) => D(w));
  const sumW = ws.reduce((s, w) => s.plus(w), ZERO);
  if (!ws.length) return [];
  if (sumW.isZero()) throw new Error('allocateLargestRemainder: weights must not all be zero');
  const sign = t.isNegative() ? -1 : 1;
  const pennies = t.abs().times(100);
  const exact = ws.map((w) => pennies.times(w).div(sumW));
  const floors = exact.map((e) => e.floor());
  let left = pennies.minus(floors.reduce((s, f) => s.plus(f), ZERO)).toNumber();
  const order = exact
    .map((e, i) => ({ i, frac: e.minus(floors[i]!) }))
    .sort((a, b) => b.frac.comparedTo(a.frac) || a.i - b.i);
  const extra = new Array<number>(ws.length).fill(0);
  for (const { i } of order) {
    if (left <= 0) break;
    if (ws[i]!.isZero()) continue;
    extra[i] = 1;
    left -= 1;
  }
  return floors.map((f, i) => f.plus(extra[i]!).div(100).times(sign));
}

/**
 * The shares of `total` between the funding lines in force (already chosen for the day, RP-18), or why
 * the charge cannot be split. `dayKey` only words the issue.
 */
export function allocateFundingSplits<T extends SplitLine>(
  total: Prisma.Decimal.Value,
  inForce: T[],
  dayKey?: string,
): { shares: SplitShare<T>[]; issue: string | null } {
  const on = dayKey ? ` on ${dayKey}` : '';
  const lines = [...inForce].sort((a, b) => a.splitPriority - b.splitPriority);
  const amount = D(total).toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP);
  if (!lines.length) return { shares: [], issue: `No funding in force${on}` };
  if (lines.length === 1) {
    const only = lines[0]!;
    return { shares: [{ line: only, amount, splitPercent: only.splitPercent == null ? null : D(only.splitPercent) }], issue: null };
  }
  const weighted = lines.filter((l) => percentOf(l).gt(0));
  if (!weighted.length) {
    const primaries = lines.filter((l) => l.isPrimary);
    if (primaries.length === 1) return { shares: [{ line: primaries[0]!, amount, splitPercent: null }], issue: null };
    return {
      shares: [],
      issue: `${lines.length} funding lines are in force${on} and none has a split %${primaries.length ? ' (more than one is primary)' : ' or is primary'}. Set the split % on the Funding tab so they total 100%`,
    };
  }
  const totalPercent = lines.reduce((s, l) => s.plus(percentOf(l)), ZERO);
  if (!totalPercent.eq(HUNDRED)) {
    return {
      shares: [],
      issue: `Funding splits in force${on} total ${totalPercent.toFixed(2)}% (${lines
        .map((l) => `${l.funderName ?? 'a funding line'} ${percentOf(l).toFixed(2)}%`)
        .join(', ')}). They must total exactly 100% before the charge can be billed (Funding tab)`,
    };
  }
  const amounts = allocateLargestRemainder(amount, weighted.map(percentOf));
  return {
    shares: weighted.map((line, i) => ({ line, amount: amounts[i]!, splitPercent: percentOf(line) })),
    issue: null,
  };
}
