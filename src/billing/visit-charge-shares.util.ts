import { Prisma } from '@prisma/client';
import { allocateFundingSplits, allocateLargestRemainder, type SplitLine } from './funding-split-allocation.util';

/**
 * RP-28: a visit's charge shares — one per payer (funding line in force on the visit's day) with its
 * funder, exact amount and charge card — worked out when the visit is priced and stored as
 * VisitChargeShare rows. Invoicing copies them as they are.
 *
 * - Priced per funder (each funder on its own charge card): each share is that funder's card price ×
 *   its split %, to the penny; the visit's charge is their sum. If the stored charge differs (frozen at
 *   completion, or a manual amount), it is shared in proportion to those per-funder amounts.
 * - Priced on one card (or a manual amount with no per-funder pricing): the charge is split between the
 *   lines in force by their split % (largest remainder, RP-21), or wholly to the sole / primary line.
 * - Splits that are not complete for the day (RP-21) give an issue and no shares: the visit cannot be
 *   billed until the funding is fixed.
 * The shares always sum exactly to the charge.
 */
export type PlannedChargeShare = {
  serviceUserFundingId: string;
  funderId: string | null;
  amount: Prisma.Decimal;
  chargeCardId: string | null;
  splitPercent: Prisma.Decimal | null;
};

export type PerFunderPricedLine = {
  fundingId: string;
  funderId: string | null;
  chargeCardId: string | null;
  splitPercent: number | null;
  amount: number;
  included: boolean;
};

export function planVisitChargeShares(input: {
  total: Prisma.Decimal.Value | null;
  inForce: SplitLine[];
  dayKey: string;
  /** Per-funder pricing of this visit, when it was priced that way. */
  perFunder: PerFunderPricedLine[] | null;
  /** The card the visit was priced on (single-card pricing). */
  chargeCardId: string | null;
}): { shares: PlannedChargeShare[]; issue: string | null } {
  if (input.total == null) return { shares: [], issue: null };
  const total = new Prisma.Decimal(input.total).toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP);
  if (total.isZero()) return { shares: [], issue: null };

  const inForceIds = new Set(input.inForce.map((l) => l.id));
  const priced = (input.perFunder ?? []).filter((l) => l.included && l.amount > 0 && inForceIds.has(l.fundingId));
  if (priced.length) {
    const amounts = priced.map((l) => new Prisma.Decimal(l.amount).toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP));
    const sum = amounts.reduce((s, a) => s.plus(a), new Prisma.Decimal(0));
    const shared = sum.eq(total) ? amounts : allocateLargestRemainder(total, amounts);
    return {
      shares: priced.map((l, i) => ({
        serviceUserFundingId: l.fundingId,
        funderId: l.funderId,
        amount: shared[i]!,
        chargeCardId: l.chargeCardId,
        splitPercent: l.splitPercent == null ? null : new Prisma.Decimal(l.splitPercent),
      })),
      issue: null,
    };
  }

  const split = allocateFundingSplits(total, input.inForce, input.dayKey);
  if (split.issue) return { shares: [], issue: split.issue };
  return {
    shares: split.shares.map((s) => ({
      serviceUserFundingId: s.line.id,
      funderId: s.line.funderId,
      amount: s.amount,
      chargeCardId: input.chargeCardId,
      splitPercent: s.splitPercent,
    })),
    issue: null,
  };
}

/** Exact sum of stored shares. */
export function sumShares(shares: Array<{ amount: Prisma.Decimal.Value }>): Prisma.Decimal {
  return shares.reduce<Prisma.Decimal>((s, x) => s.plus(new Prisma.Decimal(x.amount)), new Prisma.Decimal(0));
}
