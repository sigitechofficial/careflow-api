/**
 * Which funding was in force for a client's care on the local day of a visit.
 *
 * PC-10 (carer pay): a carer can have a different pay card for work funded by a particular funder.
 * The funder used to be read from the client's funding as it is today, so a visit worked before a
 * change of funder was priced on the new funder's override when it was evaluated later.
 *
 * RP-18 (invoicing): an invoice run billed every funding line that is active today, so a March visit
 * approved late was billed to the funder that started in April (or priced at £0). Invoicing now uses
 * `invoiceFundingOn` for the visit's local day: the lines whose dates contain that day.
 *
 * Both read a line's dates as local days (organisation timezone), with the same evidence rules
 * (`lineCoversDay`), so pay and invoicing agree on who was funding a day.
 */

type DatedLine = {
  startDate: Date | null;
  endDate: Date | null;
  createdAt: Date;
};

/**
 * Where a line stands on a local day, from its dates alone: outside its dates, inside a dated line,
 * or an undated line (no start date) that already existed on the day.
 */
export function lineCoversDay(
  line: DatedLine,
  dayKey: string,
  dayOf: (instant: Date) => string,
): { inRange: boolean; dated: boolean; hasEnd: boolean; existedOnDay: boolean } {
  const startKey = line.startDate ? dayOf(line.startDate) : null;
  const endKey = line.endDate ? dayOf(line.endDate) : null;
  const inRange = !(startKey && startKey > dayKey) && !(endKey && endKey < dayKey);
  return {
    inRange,
    dated: Boolean(startKey),
    hasEnd: Boolean(endKey),
    existedOnDay: dayOf(line.createdAt) <= dayKey,
  };
}

export type FundingLineForPay = {
  id: string;
  funderId: string | null;
  startDate: Date | null;
  endDate: Date | null;
  isPrimary: boolean;
  isActive: boolean;
  splitPriority: number;
  createdAt: Date;
};

export type PayFunderBasis =
  /** A funding line with a start or end date covers the day. */
  | 'DATED'
  /** An undated funding line that already existed on the day and is still active. */
  | 'IN_PLACE'
  /** The records show no funder for the day. */
  | 'NONE'
  /** The records cannot say: a line may or may not have applied on the day. */
  | 'UNCLEAR';

export type PayFunderAtDate = {
  funderId: string | null;
  basis: PayFunderBasis;
  /** For UNCLEAR: the funders that may have been funding on the day. */
  uncertainFunderIds: string[];
};

/**
 * @param lines the client's funding lines that are not deleted
 * @param currentFundingId the line marked as the client's current funding, if any
 * @param dayKey the local day of the visit (YYYY-MM-DD)
 * @param dayOf local day of an instant, in the organisation's timezone
 */
export function payFunderOn(
  lines: FundingLineForPay[],
  currentFundingId: string | null,
  dayKey: string,
  dayOf: (instant: Date) => string,
): PayFunderAtDate {
  const withFunder = lines.filter((line) => !!line.funderId);
  const covering: FundingLineForPay[] = [];
  const uncertain: FundingLineForPay[] = [];

  for (const line of withFunder) {
    const day = lineCoversDay(line, dayKey, dayOf);
    if (!day.inRange) continue; // starts after, or ended before, the visit
    if (day.dated) {
      // Dated from on or before the day. An inactive line with no end date stopped on a day
      // nobody recorded.
      if (!line.isActive && !day.hasEnd) uncertain.push(line);
      else covering.push(line);
      continue;
    }
    // No start date: the record itself is the only evidence of when it began.
    if (day.existedOnDay && (line.isActive || day.hasEnd)) covering.push(line);
    else uncertain.push(line);
  }

  if (covering.length) {
    // One funder per visit for pay, as before: the line marked current, then the primary line,
    // then the split order.
    const [first] = [...covering].sort(
      (a, b) =>
        Number(b.id === currentFundingId) - Number(a.id === currentFundingId) ||
        Number(b.isPrimary) - Number(a.isPrimary) ||
        a.splitPriority - b.splitPriority,
    );
    return {
      funderId: first.funderId,
      basis: first.startDate || first.endDate ? 'DATED' : 'IN_PLACE',
      uncertainFunderIds: [],
    };
  }
  if (uncertain.length) {
    return {
      funderId: null,
      basis: 'UNCLEAR',
      uncertainFunderIds: [...new Set(uncertain.map((line) => line.funderId!))],
    };
  }
  return { funderId: null, basis: 'NONE', uncertainFunderIds: [] };
}


export type FundingLineForInvoice = {
  id: string;
  funderId: string | null;
  startDate: Date | null;
  endDate: Date | null;
  isActive: boolean;
  status: string;
  createdAt: Date;
};

export type InvoiceFundingOnDay<T> = {
  dayKey: string;
  /** Lines that bill the day (their dates contain it, or an undated line in place on the day). */
  inForce: T[];
  /** Lines that may or may not have applied: undated and added later, or stopped on an unrecorded day. */
  unclear: T[];
  /**
   * RP-20 / L4-M5-013: lines covering the day that were never approved (Pending / Unknown). They do not
   * bill: a visit paid by them is an exception until someone other than the maker approves the line.
   */
  awaitingApproval: T[];
};

/**
 * RP-18: the funding lines that bill a visit on local day `dayKey`.
 *
 * - A rejected line never bills.
 * - A line whose dates do not contain the day does not bill it, whatever its status today: a line
 *   that has ENDED (or is inactive) still bills the days inside its dates.
 * - A dated line that is suspended, or has ended / is inactive with no end date, stopped on a day
 *   nobody recorded: unclear.
 * - An undated line bills the day only if it already existed on the day and is still billable (or
 *   has an end date after the day); otherwise unclear.
 */
export function invoiceFundingOn<T extends FundingLineForInvoice>(
  lines: T[],
  dayKey: string,
  dayOf: (instant: Date) => string,
): InvoiceFundingOnDay<T> {
  const inForce: T[] = [];
  const unclear: T[] = [];
  const awaitingApproval: T[] = [];
  for (const line of lines) {
    if (line.status === 'REJECTED') continue;
    const day = lineCoversDay(line, dayKey, dayOf);
    if (!day.inRange) continue;
    if (line.status === 'PENDING' || line.status === 'UNKNOWN') {
      awaitingApproval.push(line);
      continue;
    }
    const stopped = !line.isActive || line.status === 'ENDED';
    if (day.dated) {
      if (line.status === 'SUSPENDED' || (stopped && !day.hasEnd)) unclear.push(line);
      else inForce.push(line);
      continue;
    }
    const billableNow = line.isActive && line.status !== 'ENDED' && line.status !== 'SUSPENDED';
    if (day.existedOnDay && (billableNow || day.hasEnd)) inForce.push(line);
    else unclear.push(line);
  }
  return { dayKey, inForce, unclear, awaitingApproval };
}

/**
 * Why a day has nothing to bill to, for the invoice exception message; null when it has funding.
 * `nameOf` names a line (its funder) for the message.
 */
export function invoiceFundingIssue<T extends FundingLineForInvoice>(
  onDay: InvoiceFundingOnDay<T>,
  nameOf: (line: T) => string,
): string | null {
  if (onDay.inForce.length) return null;
  if (onDay.awaitingApproval?.length) {
    const names = [...new Set(onDay.awaitingApproval.map(nameOf))].join(', ');
    return `Funding on ${onDay.dayKey} is waiting for approval (${names}). It is billed once someone other than the person who set it up approves it`;
  }
  if (onDay.unclear.length) {
    const names = [...new Set(onDay.unclear.map(nameOf))].join(', ');
    return `Funding on ${onDay.dayKey} is unclear (${names}: no start or end date that covers the day). Add the dates to the funding line`;
  }
  return `No funding in force on ${onDay.dayKey}`;
}
