import { AgreedChargeFrequency, AgreedChargeKind, Prisma } from '@prisma/client';

/**
 * RP-19 (remainder): how an invoice run bills the charges agreed with the client
 * (`ServiceUserAgreedCharge`: set-up fee, mileage, other extras, discounts), carried over from the
 * accepted quote.
 *
 * - A £ charge is billed once per occurrence: a one-off on its date; a weekly charge once for every
 *   week (Monday to Sunday) it is in force on any day; a monthly charge once for every calendar month it
 *   is in force on any day. No part weeks or months: the charge was agreed per week / month.
 * - An occurrence is billed by the first run (of the person's invoice cadence) whose period reaches its
 *   first day in force, or later as a late charge, exactly like a visit; it is claimed
 *   (`AGREED_CHARGE:<charge id>:<occurrence>`) so the unique claim key makes a second billing impossible.
 * - A percentage discount is a negative line: that percentage of what the run bills to the discount's
 *   payer line for the person — the visits (and, for a recurring discount, the recurring agreed charges)
 *   dated in the discount's window; for a one-off discount, the one-off agreed charges. This is the base
 *   the quote used ("visits + extras"), applied to the payer the discount was agreed with.
 *
 * All money is Prisma.Decimal, rounded once to the penny (half up).
 */
export type AgreedChargeLike = {
  id: string;
  serviceUserId: string;
  serviceUserFundingId: string | null;
  kind: AgreedChargeKind;
  description: string;
  frequency: AgreedChargeFrequency;
  amount: Prisma.Decimal | null;
  percent: Prisma.Decimal | null;
  quantity: Prisma.Decimal | null;
  unitAmount: Prisma.Decimal | null;
  effectiveFrom: Date;
  effectiveTo: Date | null;
};

export type AgreedChargeOccurrence = {
  /** Identifies the occurrence: the one-off date, the Monday of the week, the 1st of the month. */
  key: string;
  /** The first day of the occurrence on which the charge is in force (billed from that day). */
  dayIso: string;
};

const DAY_MS = 86_400_000;
/** Safety bound on the occurrences one charge can produce in one calculation (10 years of weeks). */
const MAX_OCCURRENCES = 520;

export const agreedChargeClaimKey = (chargeId: string, occurrenceKey: string) =>
  `AGREED_CHARGE:${chargeId}:${occurrenceKey}`;

const isoOf = (d: Date) => d.toISOString().slice(0, 10);
const dateOf = (iso: string) => new Date(`${iso}T00:00:00.000Z`);
const maxIso = (a: string, b: string) => (a > b ? a : b);
const minIso = (a: string, b: string) => (a < b ? a : b);

/** Monday of the week (ISO weeks, Monday first) of a date-only ISO day. */
export function mondayOf(iso: string): string {
  const d = dateOf(iso);
  const back = (d.getUTCDay() + 6) % 7;
  return isoOf(new Date(d.getTime() - back * DAY_MS));
}

/** A percentage discount (no £ amount) — billed from the run's own lines, not per occurrence. */
export function isPercentageDiscount(c: Pick<AgreedChargeLike, 'kind' | 'amount' | 'percent'>): boolean {
  return c.kind === AgreedChargeKind.DISCOUNT && c.amount == null && c.percent != null;
}

/** £ per occurrence to the penny (negative for a £ discount), or null when the charge has none. */
export function agreedChargeAmount(
  c: Pick<AgreedChargeLike, 'amount' | 'quantity' | 'unitAmount'>,
): Prisma.Decimal | null {
  if (c.amount != null) return new Prisma.Decimal(c.amount).toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP);
  if (c.quantity != null && c.unitAmount != null) {
    return new Prisma.Decimal(c.quantity).times(c.unitAmount).toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP);
  }
  return null;
}

/** The occurrences of a £ charge whose first day in force is on or before `untilIso`. */
export function agreedChargeOccurrences(
  c: Pick<AgreedChargeLike, 'frequency' | 'effectiveFrom' | 'effectiveTo'>,
  untilIso: string,
): AgreedChargeOccurrence[] {
  const fromIso = isoOf(c.effectiveFrom);
  if (fromIso > untilIso) return [];
  if (c.frequency === AgreedChargeFrequency.ONE_OFF) return [{ key: fromIso, dayIso: fromIso }];
  const lastIso = c.effectiveTo ? minIso(isoOf(c.effectiveTo), untilIso) : untilIso;
  if (lastIso < fromIso) return [];
  const out: AgreedChargeOccurrence[] = [];
  if (c.frequency === AgreedChargeFrequency.WEEKLY) {
    for (let key = mondayOf(fromIso); key <= lastIso && out.length < MAX_OCCURRENCES; ) {
      out.push({ key, dayIso: maxIso(key, fromIso) });
      key = isoOf(new Date(dateOf(key).getTime() + 7 * DAY_MS));
    }
    return out;
  }
  // MONTHLY
  for (let key = `${fromIso.slice(0, 7)}-01`; key <= lastIso && out.length < MAX_OCCURRENCES; ) {
    out.push({ key, dayIso: maxIso(key, fromIso) });
    const d = dateOf(key);
    key = isoOf(new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1)));
  }
  return out;
}

/** Is the date-only day within the charge's [effectiveFrom, effectiveTo]? */
export function agreedChargeCoversDay(c: Pick<AgreedChargeLike, 'effectiveFrom' | 'effectiveTo'>, dayIso: string): boolean {
  if (dayIso < isoOf(c.effectiveFrom)) return false;
  return !c.effectiveTo || dayIso <= isoOf(c.effectiveTo);
}

/** The negative line for `percent`% of `base`, to the penny (half up). */
export function percentageDiscountAmount(base: Prisma.Decimal, percent: Prisma.Decimal.Value): Prisma.Decimal {
  return base.times(percent).div(100).toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP).neg();
}

/** How the line reads on the invoice. */
export function agreedChargeLineDescription(
  c: Pick<AgreedChargeLike, 'description' | 'frequency'>,
  occurrence: AgreedChargeOccurrence,
  late: boolean,
): string {
  const what = c.description.trim();
  const when =
    c.frequency === AgreedChargeFrequency.WEEKLY
      ? ` (week of ${occurrence.key})`
      : c.frequency === AgreedChargeFrequency.MONTHLY
        ? ` (${occurrence.key.slice(0, 7)})`
        : ` (${occurrence.dayIso})`;
  return `${late ? 'Late charge — ' : ''}${what}${when}`;
}
