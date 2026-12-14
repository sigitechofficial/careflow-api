import { ConflictException } from '@nestjs/common';
import { InvoiceRunClaimKind, InvoiceRunLineType, Prisma } from '@prisma/client';
import { claimConflictMessage } from './invoice-lock-messages.util';
import { agreedChargeClaimKey } from './invoice-agreed-charges.util';

/**
 * RP-22: what an invoice run bills is owned by exactly one run.
 *
 * A claim names one billable source: a visit reconciliation (VISIT:<id>), a charged late
 * cancellation (CANCELLATION:<id>), or the nth settlement of a service user's timebank week
 * (TIMEBANK_WEEK:<service user>:<Monday>:<n>, n = CHARGED rows already recorded for the week + 1, so
 * a locked week can be credited by a later run but two unlocked runs can never settle the same week).
 * `InvoiceRunClaim.claimKey` is unique, so the database refuses a second claim whichever run or
 * request writes it. Claims are written in the transaction that writes the run's lines, after a
 * transaction-scoped advisory lock, and removed with the lines when the run is recalculated.
 */

/** Serialises claim writers so a conflict is reported with names rather than as a raw P2002. */
export const INVOICE_RUN_CLAIM_LOCK = 'invoice-run-claims';

export const visitClaimKey = (reconciliationId: string) => `VISIT:${reconciliationId}`;
export const cancellationClaimKey = (cancellationId: string) => `CANCELLATION:${cancellationId}`;
export const timebankWeekClaimKey = (serviceUserId: string, weekStartIso: string, settlement: number) =>
  `TIMEBANK_WEEK:${serviceUserId}:${weekStartIso}:${settlement}`;
export const timebankWeekRef = (serviceUserId: string, weekStartIso: string) =>
  `${serviceUserId}|${weekStartIso}`;
export { agreedChargeClaimKey } from './invoice-agreed-charges.util';

export type InvoiceRunClaimInput = {
  kind: InvoiceRunClaimKind;
  claimKey: string;
  serviceUserId: string;
  visitReconciliationId: string | null;
  scheduledJobCancellationId: string | null;
  timebankWeekStart: Date | null;
  /** AGREED_CHARGE: the agreed charge whose occurrence is claimed. */
  agreedChargeId?: string | null;
  /** How the claim is named to a person (visit ref, cancellation, week). */
  label: string;
};

export type ClaimableRunLine = {
  lineType?: InvoiceRunLineType | null;
  visitReconciliationId?: string | null;
  scheduledJobCancellationId?: string | null;
  serviceUserId: string;
  timebankWeekStart?: Date | string | null;
  visitRef?: string | null;
  exceptionMessage?: string | null;
  agreedChargeId?: string | null;
  agreedChargeOccurrence?: Date | string | null;
  description?: string | null;
};

const isoDay = (d: Date | string) => (typeof d === 'string' ? d.slice(0, 10) : d.toISOString().slice(0, 10));

/**
 * The claims a run's lines need: one per visit, cancellation and timebank week (lines of several
 * funders share one claim). `chargedWeekCounts` gives, per `timebankWeekRef`, how many CHARGED
 * timebank rows the week already has.
 *
 * `claimsExceptions`: whether a line with an exception message still claims its source.
 * Timebank week lines with an exception never claim (they charge nothing and are never recorded).
 */
export function claimsForRunLines(
  lines: ClaimableRunLine[],
  chargedWeekCounts: Map<string, number>,
  options: { claimsExceptions: boolean },
): InvoiceRunClaimInput[] {
  const out = new Map<string, InvoiceRunClaimInput>();
  for (const line of lines) {
    const hasException = Boolean(line.exceptionMessage);
    if (line.lineType === InvoiceRunLineType.TIMEBANK_HOURS) {
      if (hasException || !line.timebankWeekStart) continue;
      const week = isoDay(line.timebankWeekStart);
      const settlement = (chargedWeekCounts.get(timebankWeekRef(line.serviceUserId, week)) ?? 0) + 1;
      const claimKey = timebankWeekClaimKey(line.serviceUserId, week, settlement);
      if (!out.has(claimKey)) {
        out.set(claimKey, {
          kind: InvoiceRunClaimKind.TIMEBANK_WEEK,
          claimKey,
          serviceUserId: line.serviceUserId,
          visitReconciliationId: null,
          scheduledJobCancellationId: null,
          timebankWeekStart: new Date(`${week}T00:00:00.000Z`),
          label: `timebank week of ${week}`,
        });
      }
      continue;
    }
    if (line.lineType === InvoiceRunLineType.AGREED_CHARGE) {
      // RP-19: one claim per occurrence of an agreed charge; an exception line never claims.
      if (hasException || !line.agreedChargeId || !line.agreedChargeOccurrence) continue;
      const claimKey = agreedChargeClaimKey(line.agreedChargeId, isoDay(line.agreedChargeOccurrence));
      if (!out.has(claimKey)) {
        out.set(claimKey, {
          kind: InvoiceRunClaimKind.AGREED_CHARGE,
          claimKey,
          serviceUserId: line.serviceUserId,
          visitReconciliationId: null,
          scheduledJobCancellationId: null,
          timebankWeekStart: null,
          agreedChargeId: line.agreedChargeId,
          label: line.description ? `agreed charge "${line.description}"` : `agreed charge ${line.agreedChargeId}`,
        });
      }
      continue;
    }
    if (hasException && !options.claimsExceptions) continue;
    if (line.visitReconciliationId) {
      const claimKey = visitClaimKey(line.visitReconciliationId);
      if (!out.has(claimKey)) {
        out.set(claimKey, {
          kind: InvoiceRunClaimKind.VISIT,
          claimKey,
          serviceUserId: line.serviceUserId,
          visitReconciliationId: line.visitReconciliationId,
          scheduledJobCancellationId: null,
          timebankWeekStart: null,
          label: line.visitRef ? `visit ${line.visitRef}` : `visit ${line.visitReconciliationId}`,
        });
      }
    } else if (line.scheduledJobCancellationId) {
      const claimKey = cancellationClaimKey(line.scheduledJobCancellationId);
      if (!out.has(claimKey)) {
        out.set(claimKey, {
          kind: InvoiceRunClaimKind.LATE_CANCELLATION,
          claimKey,
          serviceUserId: line.serviceUserId,
          visitReconciliationId: null,
          scheduledJobCancellationId: line.scheduledJobCancellationId,
          timebankWeekStart: null,
          label: line.visitRef ? `cancelled visit ${line.visitRef}` : `cancellation ${line.scheduledJobCancellationId}`,
        });
      }
    }
  }
  return [...out.values()];
}

export type ClaimConflict = {
  claimKey: string;
  label: string;
  invoiceRunId: string | null;
  /** The other run's invoice number, to name it. */
  invoiceNumber: string | null;
};

/** 409 naming what another run already owns, with the next step for where it happened. */
export class InvoiceRunClaimConflictException extends ConflictException {
  constructor(
    readonly conflicts: ClaimConflict[],
    readonly context: 'calculate' | 'lock' = 'calculate',
  ) {
    super({
      statusCode: 409,
      error: 'Conflict',
      message: claimConflictMessage(conflicts, context),
      conflicts,
    });
  }
}

/** Adds the other runs' invoice numbers to conflicts (for the message). */
export async function nameConflictingRuns(
  tx: Pick<Prisma.TransactionClient, 'invoiceRun'>,
  conflicts: Array<Omit<ClaimConflict, 'invoiceNumber'>>,
): Promise<ClaimConflict[]> {
  const ids = [...new Set(conflicts.map((c) => c.invoiceRunId).filter((v): v is string => Boolean(v)))];
  const runs = ids.length
    ? await tx.invoiceRun.findMany({ where: { id: { in: ids } }, select: { id: true, invoiceNumber: true } })
    : [];
  const numberById = new Map(runs.map((r) => [r.id, r.invoiceNumber]));
  return conflicts.map((c) => ({ ...c, invoiceNumber: c.invoiceRunId ? (numberById.get(c.invoiceRunId) ?? null) : null }));
}

type ClaimDb = Pick<Prisma.TransactionClient, 'invoiceRunClaim' | '$executeRaw' | 'invoiceRun'>;

/** How many CHARGED timebank rows each (service user, week) already has, for the settlement number. */
export async function loadChargedWeekCounts(
  tx: Pick<Prisma.TransactionClient, 'serviceUserTimebankCharge'>,
  lines: ClaimableRunLine[],
): Promise<Map<string, number>> {
  const suIds = [
    ...new Set(
      lines
        .filter((l) => l.lineType === InvoiceRunLineType.TIMEBANK_HOURS && l.timebankWeekStart)
        .map((l) => l.serviceUserId),
    ),
  ];
  const counts = new Map<string, number>();
  if (!suIds.length) return counts;
  const rows = await tx.serviceUserTimebankCharge.groupBy({
    by: ['serviceUserId', 'weekStart'],
    where: { kind: 'CHARGED', serviceUserId: { in: suIds }, weekStart: { not: null } },
    _count: { _all: true },
  });
  for (const row of rows) {
    if (!row.weekStart) continue;
    counts.set(timebankWeekRef(row.serviceUserId, isoDay(row.weekStart)), row._count._all);
  }
  return counts;
}

/**
 * Claims `claims` for `runId` inside the caller's transaction. Claims the run already holds are kept.
 * Throws InvoiceRunClaimConflictException (409) naming every source another run owns; nothing is
 * claimed then. The unique constraint is the backstop: a concurrent writer that got past the check
 * still cannot insert a second claim (P2002 is reported the same way).
 */
export async function claimForRun(
  tx: ClaimDb,
  runId: string,
  claims: InvoiceRunClaimInput[],
  context: 'calculate' | 'lock' = 'calculate',
): Promise<void> {
  if (!claims.length) return;
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${INVOICE_RUN_CLAIM_LOCK}))`;
  const keys = claims.map((c) => c.claimKey);
  const held = await tx.invoiceRunClaim.findMany({
    where: { claimKey: { in: keys } },
    select: { claimKey: true, invoiceRunId: true },
  });
  const labelByKey = new Map(claims.map((c) => [c.claimKey, c.label]));
  const conflicts = held
    .filter((h) => h.invoiceRunId !== runId)
    .map((h) => ({ claimKey: h.claimKey, invoiceRunId: h.invoiceRunId, label: labelByKey.get(h.claimKey) ?? h.claimKey }));
  if (conflicts.length) {
    throw new InvoiceRunClaimConflictException(await nameConflictingRuns(tx, conflicts), context);
  }
  const mine = new Set(held.map((h) => h.claimKey));
  const toCreate = claims.filter((c) => !mine.has(c.claimKey));
  if (!toCreate.length) return;
  try {
    await tx.invoiceRunClaim.createMany({
      data: toCreate.map((c) => ({
        invoiceRunId: runId,
        kind: c.kind,
        claimKey: c.claimKey,
        serviceUserId: c.serviceUserId,
        visitReconciliationId: c.visitReconciliationId,
        scheduledJobCancellationId: c.scheduledJobCancellationId,
        timebankWeekStart: c.timebankWeekStart,
        agreedChargeId: c.agreedChargeId ?? null,
      })),
    });
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
      throw new InvoiceRunClaimConflictException(
        toCreate.map((c) => ({ claimKey: c.claimKey, label: c.label, invoiceRunId: null, invoiceNumber: null })),
        context,
      );
    }
    throw err;
  }
}
