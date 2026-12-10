import { BadRequestException, ConflictException, Injectable, OnModuleInit } from '@nestjs/common';
import { ApprovalKind, Prisma, type QuoteStandardRate } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { ApprovalsService } from '../../approvals/approvals.service';
import type { RequestUser } from '../../common/decorators/current-user.decorator';
import { normaliseQuoteRates, type QuoteRates } from './quote-pricing.util';

type Db = Prisma.TransactionClient | PrismaService;

export type StandardRateChange = {
  locationId: string | null;
  /** null or 0 removes the branch's (or the all-branches) standard rates. */
  hourlyRate: number | null;
  rates?: unknown;
  notes?: string | null;
  /** YYYY-MM-DD, today or later (default today). */
  effectiveFrom?: string | null;
};

type RateSnapshot = {
  action: 'SET' | 'WITHDRAW';
  rowId: string;
  locationId: string | null;
  version: number;
  hourlyRate: string | null;
  rates: unknown;
  effectiveFrom: string;
  previousRowId: string | null;
};

const today = () => new Date().toISOString().slice(0, 10);
const day = (d: Date) => d.toISOString().slice(0, 10);

/** The numbers in a QuoteRates object, by name (for the size of a change). */
function rateNumbers(hourly: Prisma.Decimal | number | null, rates: unknown): Map<string, number> {
  const out = new Map<string, number>();
  if (hourly != null) out.set('hourly', Number(hourly));
  const r = (rates ?? {}) as QuoteRates;
  for (const [k, v] of Object.entries(r)) {
    if (typeof v === 'number') out.set(k, v);
    else if (v && typeof v === 'object' && !Array.isArray(v) && typeof (v as { value?: unknown }).value === 'number') {
      out.set(`${k}:${(v as { mode?: string }).mode ?? ''}`, (v as { value: number }).value);
    } else if (Array.isArray(v)) {
      for (const band of v as Array<{ upToMinutes?: number; pricePerVisit?: number }>) {
        if (typeof band?.pricePerVisit === 'number') out.set(`${k}:${band.upToMinutes ?? ''}`, band.pricePerVisit);
      }
    }
  }
  return out;
}

/** RP-07: the largest change of any standard rate in percent (new or removed rate = 100%). */
export function standardRateChangePercent(
  before: { hourlyRate: Prisma.Decimal | number | null; rates: unknown } | null,
  after: { hourlyRate: Prisma.Decimal | number | null; rates: unknown } | null,
): Prisma.Decimal {
  if (!before || !after) return new Prisma.Decimal(100);
  const a = rateNumbers(before.hourlyRate, before.rates);
  const b = rateNumbers(after.hourlyRate, after.rates);
  let max = 0;
  for (const k of new Set([...a.keys(), ...b.keys()])) {
    const x = a.get(k);
    const y = b.get(k);
    if (x === undefined || y === undefined) max = Math.max(max, 100);
    else if (x !== y) max = Math.max(max, x === 0 ? 100 : (Math.abs(y - x) / Math.abs(x)) * 100);
  }
  return new Prisma.Decimal(max.toFixed(4));
}

/**
 * RP-07: standard private quote rates (per branch, or for all branches) are versions with an effective
 * date. A change is a new version that takes effect only after approval through RP-37 (RATE_CHANGE),
 * and an existing version is never edited (database trigger). Readers take the version in force on the
 * day: the branch's, else the all-branches one.
 */
@Injectable()
export class QuoteStandardRatesService implements OnModuleInit {
  constructor(
    private readonly prisma: PrismaService,
    private readonly approvals: ApprovalsService,
  ) {}

  onModuleInit() {
    this.approvals.register({
      kind: ApprovalKind.RATE_CHANGE,
      subjectType: 'QuoteStandardRate',
      currentSnapshot: async (tx, request) => {
        const asked = request.snapshot as RateSnapshot;
        const row = await tx.quoteStandardRate.findUnique({ where: { id: asked.rowId } });
        if (!row) return null;
        if (asked.action === 'SET' && row.status !== 'PENDING_APPROVAL') return null;
        if (asked.action === 'WITHDRAW' && row.status !== 'ACTIVE') return null;
        return this.snapshot(row, asked.action, asked.previousRowId);
      },
      apply: async (tx, request, ctx) => {
        const asked = request.snapshot as RateSnapshot;
        const at = ctx.at;
        if (asked.action === 'WITHDRAW') {
          const done = await tx.quoteStandardRate.updateMany({
            where: { id: asked.rowId, status: 'ACTIVE' },
            data: { status: 'WITHDRAWN', isActive: false, supersededAt: at, updatedById: ctx.approverId ?? request.requestedById },
          });
          if (!done.count) throw new ConflictException('These standard rates changed while the removal was waiting. Look again and ask again.');
          return;
        }
        const done = await tx.quoteStandardRate.updateMany({
          where: { id: asked.rowId, status: 'PENDING_APPROVAL' },
          data: {
            status: 'ACTIVE',
            isActive: true,
            approvedById: ctx.approverId,
            approvedAt: at,
            approvalRequestId: request.id,
            updatedById: ctx.approverId ?? request.requestedById,
          },
        });
        if (!done.count) throw new ConflictException('These standard rates changed while waiting for approval. Look again and ask again.');
        // Versions it replaces from its effective day: marked superseded once it is in force.
        if (asked.effectiveFrom <= day(at)) {
          await tx.quoteStandardRate.updateMany({
            where: {
              locationId: asked.locationId,
              status: 'ACTIVE',
              id: { not: asked.rowId },
              effectiveFrom: { lte: new Date(`${asked.effectiveFrom}T00:00:00.000Z`) },
            },
            data: { status: 'SUPERSEDED', supersededAt: at },
          });
        }
      },
      onClosed: async (tx, request, status) => {
        const asked = request.snapshot as RateSnapshot;
        if (asked.action !== 'SET') return;
        await tx.quoteStandardRate.updateMany({
          where: { id: asked.rowId, status: 'PENDING_APPROVAL' },
          data: { status: status === 'REJECTED' ? 'REJECTED' : 'WITHDRAWN', isActive: false },
        });
      },
      link: () => '/crm/referral-inbox?tab=settings',
    });
  }

  private snapshot(row: QuoteStandardRate, action: 'SET' | 'WITHDRAW', previousRowId: string | null): RateSnapshot {
    return {
      action,
      rowId: row.id,
      locationId: row.locationId,
      version: row.version,
      hourlyRate: row.hourlyRate == null ? null : new Prisma.Decimal(row.hourlyRate).toFixed(2),
      rates: row.rates ?? null,
      effectiveFrom: day(row.effectiveFrom),
      previousRowId,
    };
  }

  /** The version in force today for a branch (the branch's own, else all branches); null when none. */
  async inForce(locationId: string | null, at: string = today(), db: Db = this.prisma) {
    const rows = await db.quoteStandardRate.findMany({
      where: {
        status: 'ACTIVE',
        effectiveFrom: { lte: new Date(`${at}T00:00:00.000Z`) },
        OR: [{ locationId: null }, ...(locationId ? [{ locationId }] : [])],
      },
      orderBy: [{ effectiveFrom: 'desc' }, { version: 'desc' }],
    });
    return rows.find((r) => r.locationId && r.locationId === locationId) ?? rows.find((r) => !r.locationId) ?? null;
  }

  /** Every branch's (and the all-branches) version in force today, plus pending and scheduled versions. */
  async overview(db: Db = this.prisma) {
    const rows = await db.quoteStandardRate.findMany({ orderBy: [{ effectiveFrom: 'desc' }, { version: 'desc' }] });
    const t = today();
    const keys = [...new Set(rows.map((r) => r.locationId ?? ''))];
    const inForce: QuoteStandardRate[] = [];
    for (const k of keys) {
      const row = rows.find((r) => (r.locationId ?? '') === k && r.status === 'ACTIVE' && day(r.effectiveFrom) <= t);
      if (row) inForce.push(row);
    }
    return {
      inForce,
      scheduled: rows.filter((r) => r.status === 'ACTIVE' && day(r.effectiveFrom) > t),
      pending: rows.filter((r) => r.status === 'PENDING_APPROVAL'),
      history: rows,
    };
  }

  /**
   * Ask for standard rate changes (in the caller's transaction). An unchanged rate is left alone; a
   * changed one is a new version waiting for approval (or applied at once when the policy allows); an
   * empty rate asks for the current version to be withdrawn.
   */
  async propose(tx: Prisma.TransactionClient, actor: Pick<RequestUser, 'id' | 'roles' | 'permissions'>, changes: StandardRateChange[]) {
    const outcomes: Array<{ locationId: string | null; outcome: 'APPLIED' | 'PENDING' | 'UNCHANGED' }> = [];
    for (const c of changes) {
      const locationId = c.locationId ?? null;
      const current = await this.inForce(locationId, today(), tx).then((r) => (r && r.locationId === locationId ? r : null));
      const withdraw = c.hourlyRate == null || !(c.hourlyRate > 0);
      if (withdraw) {
        if (!current) {
          outcomes.push({ locationId, outcome: 'UNCHANGED' });
          continue;
        }
        const out = await this.approvals.request(tx, {
          kind: ApprovalKind.RATE_CHANGE,
          subjectType: 'QuoteStandardRate',
          subjectId: current.id,
          title: `Remove standard quote rates · ${locationId ? 'branch' : 'all branches'} (version ${current.version})`,
          amount: null,
          measure: new Prisma.Decimal(100),
          snapshot: this.snapshot(current, 'WITHDRAW', null),
          locationId,
          actor,
          preparedByIds: [actor.id],
          reason: c.notes?.trim() || null,
          actorApproves: false,
        });
        outcomes.push({ locationId, outcome: out.outcome });
        continue;
      }
      const hourlyRate = new Prisma.Decimal(Math.round(c.hourlyRate! * 100) / 100);
      const rates = normaliseQuoteRates(c.rates) ?? null;
      if (
        current &&
        new Prisma.Decimal(current.hourlyRate).equals(hourlyRate) &&
        JSON.stringify(current.rates ?? null) === JSON.stringify(rates)
      ) {
        outcomes.push({ locationId, outcome: 'UNCHANGED' });
        continue;
      }
      const effectiveFrom = c.effectiveFrom?.slice(0, 10) || today();
      if (!/^\d{4}-\d{2}-\d{2}$/.test(effectiveFrom) || effectiveFrom < today()) {
        throw new BadRequestException('New standard rates take effect today or later (YYYY-MM-DD).');
      }
      const last = await tx.quoteStandardRate.findFirst({ where: { locationId }, orderBy: { version: 'desc' }, select: { version: true } });
      const row = await tx.quoteStandardRate.create({
        data: {
          locationId,
          hourlyRate,
          rates: (rates ?? Prisma.DbNull) as Prisma.InputJsonValue,
          notes: c.notes?.trim() || null,
          version: (last?.version ?? 0) + 1,
          effectiveFrom: new Date(`${effectiveFrom}T00:00:00.000Z`),
          status: 'PENDING_APPROVAL',
          isActive: false,
          createdById: actor.id,
          updatedById: actor.id,
        },
      });
      const out = await this.approvals.request(tx, {
        kind: ApprovalKind.RATE_CHANGE,
        subjectType: 'QuoteStandardRate',
        subjectId: row.id,
        title: `Standard quote rates · ${locationId ? 'branch' : 'all branches'} · £${hourlyRate.toFixed(2)} an hour from ${effectiveFrom} (version ${row.version})`,
        amount: null,
        measure: standardRateChangePercent(current, { hourlyRate, rates }),
        snapshot: this.snapshot(row, 'SET', current?.id ?? null),
        locationId,
        actor,
        preparedByIds: [actor.id],
        reason: c.notes?.trim() || null,
        actorApproves: false,
      });
      outcomes.push({ locationId, outcome: out.outcome });
    }
    return outcomes;
  }
}
