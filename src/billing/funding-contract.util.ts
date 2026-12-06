import { BadRequestException } from '@nestjs/common';
import { FundingStatus, Prisma } from '@prisma/client';

type Tx = Prisma.TransactionClient;

export function isBillableFundingStatus(status: FundingStatus): boolean {
  return (
    status !== FundingStatus.ENDED &&
    status !== FundingStatus.REJECTED &&
    status !== FundingStatus.SUSPENDED
  );
}

/** One advisory-lock key per person: every change to their funding lines (and quote carry-over) queues on it. */
export function serviceUserFundingLockKey(serviceUserId: string): string {
  return `service-user-funding:${serviceUserId}`;
}

/**
 * Serialise funding changes for one person until the transaction ends, so two saves cannot each
 * pass the split check against the other's old state.
 */
export async function lockServiceUserFunding(tx: Tx, serviceUserId: string): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${serviceUserFundingLockKey(serviceUserId)}))`;
}

/** A split percentage on its own: 0–100 with at most two decimal places (the column is Decimal(5,2)). */
export function assertSplitPercentValue(value: number | string | Prisma.Decimal | null | undefined): void {
  if (value == null) return;
  const d = new Prisma.Decimal(value);
  if (d.isNaN() || d.lt(0) || d.gt(100)) {
    throw new BadRequestException('Split percentage must be between 0 and 100');
  }
  if (d.decimalPlaces() > 2) {
    throw new BadRequestException('Split percentage can have at most two decimal places');
  }
}

/** A funding line as the split rule sees it (dates are calendar days; null = open-ended). */
export type SplitCoverageLine = {
  id: string;
  label: string;
  startDate: Date | null;
  endDate: Date | null;
  splitPercent: Prisma.Decimal | number | string | null;
};

export type SplitCoverageViolation = {
  /** First day of the overlapping range (YYYY-MM-DD); null = from the beginning. */
  from: string | null;
  /** Last day of the overlapping range (YYYY-MM-DD); null = open-ended. */
  to: string | null;
  fundingIds: string[];
  /** Sum of the splits that are set, as a 2dp string. */
  totalPercent: string;
  /** Lines in the range that have no split at all. */
  linesWithoutSplit: string[];
  message: string;
};

const DAY_MS = 86_400_000;
const NEG_INF = Number.NEGATIVE_INFINITY;
const POS_INF = Number.POSITIVE_INFINITY;

/** UTC calendar day number of a stored date (funding dates are kept as UTC midnight). */
function dayNumber(d: Date): number {
  return Math.floor(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) / DAY_MS);
}

function dayIso(n: number): string | null {
  if (!Number.isFinite(n)) return null;
  return new Date(n * DAY_MS).toISOString().slice(0, 10);
}

function formatRangeDay(n: number, open: string): string {
  if (!Number.isFinite(n)) return open;
  return new Intl.DateTimeFormat('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(new Date(n * DAY_MS));
}

const pctLabel = (d: Prisma.Decimal) => d.toFixed(2).replace(/\.00$/, '');

/**
 * RP-21: splits must total exactly 100% wherever billable funding lines overlap.
 *
 * The person's lines are cut into date ranges with the same set of lines in force. In any range
 * where two or more lines are in force and at least one has a split, every line must have a split
 * and the splits must add up to exactly 100.00 (Decimal arithmetic, no tolerance). Ranges covered by
 * a single line are not constrained: a sole payer is billed the whole charge whatever its split, and
 * a line saved on its own first (before its partner) must be allowed. Lines one after another (council
 * to 31 Mar, private from 1 Apr, each 100%) never overlap, so they pass.
 *
 * `scope` limits the result to ranges that touch the given date ranges (the line being changed), so a
 * problem already stored elsewhere on the record does not block an unrelated edit; pass nothing to
 * report every range (the Funding tab check).
 */
export function findFundingSplitCoverageViolations(
  lines: SplitCoverageLine[],
  scope?: Array<{ startDate: Date | null; endDate: Date | null }>,
): SplitCoverageViolation[] {
  const spans = lines.map((line) => ({
    line,
    from: line.startDate ? dayNumber(line.startDate) : NEG_INF,
    // Exclusive end: the day after the last day.
    toExcl: line.endDate ? dayNumber(line.endDate) + 1 : POS_INF,
  }));
  const bounds = [...new Set(spans.flatMap((s) => [s.from, s.toExcl]))].sort((a, b) => a - b);
  const scopeSpans = scope?.map((r) => ({
    from: r.startDate ? dayNumber(r.startDate) : NEG_INF,
    toExcl: r.endDate ? dayNumber(r.endDate) + 1 : POS_INF,
  }));

  type Segment = { from: number; toExcl: number; ids: string[] };
  const bad: Segment[] = [];
  for (let i = 0; i < bounds.length - 1; i++) {
    const from = bounds[i]!;
    const toExcl = bounds[i + 1]!;
    if (from >= toExcl) continue;
    const members = spans.filter((s) => s.from <= from && s.toExcl >= toExcl);
    if (members.length < 2) continue;
    if (!members.some((m) => m.line.splitPercent != null)) continue;
    const total = members.reduce(
      (sum, m) => (m.line.splitPercent != null ? sum.plus(new Prisma.Decimal(m.line.splitPercent)) : sum),
      new Prisma.Decimal(0),
    );
    const missing = members.some((m) => m.line.splitPercent == null);
    if (!missing && total.eq(100)) continue;
    if (scopeSpans && !scopeSpans.some((r) => r.from < toExcl && from < r.toExcl)) continue;
    const ids = members.map((m) => m.line.id).sort();
    const prev = bad[bad.length - 1];
    if (prev && prev.toExcl === from && prev.ids.join() === ids.join()) {
      prev.toExcl = toExcl;
    } else {
      bad.push({ from, toExcl, ids });
    }
  }

  return bad.map((seg) => {
    // Listed in the order the lines were given (oldest first from the loader), not by id.
    const members = lines.filter((l) => seg.ids.includes(l.id));
    const total = members.reduce(
      (sum, m) => (m.splitPercent != null ? sum.plus(new Prisma.Decimal(m.splitPercent)) : sum),
      new Prisma.Decimal(0),
    );
    const without = members.filter((m) => m.splitPercent == null);
    const lastDay = Number.isFinite(seg.toExcl) ? seg.toExcl - 1 : POS_INF;
    const parts = members
      .map((m) =>
        m.splitPercent != null
          ? `${m.label} ${pctLabel(new Prisma.Decimal(m.splitPercent))}%`
          : `${m.label} (no split)`,
      )
      .join(' + ');
    const range = `${formatRangeDay(seg.from, 'the start')} – ${formatRangeDay(lastDay, 'open-ended')}`;
    const message = without.length
      ? `${range}: ${parts}. Where funding lines overlap, every line needs a split and the splits must total exactly 100%.`
      : `${range}: ${parts} = ${pctLabel(total)}%. Where funding lines overlap, the splits must total exactly 100%.`;
    return {
      from: dayIso(seg.from),
      to: dayIso(lastDay),
      fundingIds: seg.ids,
      totalPercent: total.toFixed(2),
      linesWithoutSplit: without.map((m) => m.id),
      message,
    };
  });
}

/** The person's lines that bill (not deleted, switched on, not ended / rejected / suspended). */
export async function loadSplitCoverageLines(tx: Tx, serviceUserId: string): Promise<SplitCoverageLine[]> {
  const rows = await tx.serviceUserFunding.findMany({
    where: {
      serviceUserId,
      deletedAt: null,
      isActive: true,
      status: { notIn: [FundingStatus.ENDED, FundingStatus.REJECTED, FundingStatus.SUSPENDED] },
    },
    orderBy: [{ splitPriority: 'asc' }, { createdAt: 'asc' }],
    select: {
      id: true,
      startDate: true,
      endDate: true,
      splitPercent: true,
      funder: { select: { name: true } },
      fundingType: { select: { name: true } },
    },
  });
  return rows.map((r) => ({
    id: r.id,
    label: r.funder?.name ?? r.fundingType?.name ?? 'Funding line',
    startDate: r.startDate,
    endDate: r.endDate,
    splitPercent: r.splitPercent,
  }));
}

/**
 * Refuse the change when, after it, overlapping lines do not split exactly 100%. Call it inside the
 * transaction that changed the lines, after `lockServiceUserFunding`, so it sees the final state.
 */
export async function assertFundingSplitCoverage(
  tx: Tx,
  serviceUserId: string,
  scope?: Array<{ startDate: Date | null; endDate: Date | null }>,
): Promise<void> {
  const violations = findFundingSplitCoverageViolations(await loadSplitCoverageLines(tx, serviceUserId), scope);
  if (violations.length) {
    throw new BadRequestException({
      message: `Funding splits do not add up. ${violations.map((v) => v.message).join(' ')}`,
      code: 'FUNDING_SPLIT_COVERAGE',
      violations,
    });
  }
}

export type FundingBillingReadiness = {
  isReady: boolean;
  issues: string[];
};

export function assessFundingBillingReadiness(input: {
  status: FundingStatus;
  isActive: boolean;
  funderId: string | null;
  defaultChargeCardId: string | null;
  funderDefaultChargeCardId?: string | null;
  purchaseOrderNumber?: string | null;
  purchaseOrderExpiresAt?: Date | null;
  billingContactName?: string | null;
  /** The funder's billing contact or email (Settings → Funders); used when the line has none of its own. */
  funderBillingContact?: string | null;
}): FundingBillingReadiness {
  const issues: string[] = [];
  if (!input.isActive || !isBillableFundingStatus(input.status)) {
    issues.push('Funding is not active');
  }
  if (!input.funderId) {
    issues.push('Funder not assigned');
  }
  if (!input.defaultChargeCardId && !input.funderDefaultChargeCardId) {
    issues.push('No charge card on contract or funder');
  }
  if (input.purchaseOrderExpiresAt) {
    const today = new Date();
    today.setUTCHours(0, 0, 0, 0);
    if (input.purchaseOrderExpiresAt < today) {
      issues.push('Purchase order expired');
    }
  }
  if (!input.billingContactName?.trim() && !input.funderBillingContact?.trim()) {
    issues.push('Billing contact missing — add one to the funder in Settings → Funders');
  }
  return { isReady: issues.length === 0, issues };
}

export function formatAuthorisedHours(hours: number | null | undefined): string | null {
  if (hours == null || Number.isNaN(hours)) return null;
  return `${hours} hrs/week`;
}

export function formatFundersSplit(
  fundings: Array<{
    funder?: { name: string } | null;
    splitPercent: Prisma.Decimal | number | null;
    contributionAmount: Prisma.Decimal | number | null;
    isPrimary: boolean;
  }>,
): string {
  if (!fundings.length) return '—';
  return fundings
    .map((f) => {
      const name = f.funder?.name ?? 'Unassigned funder';
      if (f.splitPercent != null) {
        const pct = Number(f.splitPercent);
        return `${name} (${pct % 1 === 0 ? pct.toFixed(0) : pct.toFixed(1)}%)`;
      }
      if (f.contributionAmount != null) {
        return `${name} (£${Number(f.contributionAmount).toFixed(0)} contribution)`;
      }
      if (f.isPrimary) return `${name} (primary)`;
      return name;
    })
    .join(', ');
}
