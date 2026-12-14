import { Injectable, Optional } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { CarePolicyService } from '../care-policies/care-policy.service';
import {
  getOperationalTimeZone,
  operationalDayBounds,
  operationalTodayIso,
} from '../common/utils/operational-day.util';
import { FLUID_TYPE_CODES, fluidAmounts } from './observation-fluid.util';
import { bowelOpened, isLooseStool } from './observation-bowel.util';

export type DailyFluidSummary = {
  /** YYYY-MM-DD in the organisation's time zone (never the phone's or the browser's). */
  day: string;
  inMl: number;
  outMl: number;
  netMl: number;
  entries: number;
  /** FLUID_DAILY_TARGET_ML for this client; null when none is set. */
  targetMl: number | null;
  /** inMl − target, negative when below; null without a target. */
  againstTargetMl: number | null;
};

export type BowelSummary = {
  lastOpenedAt: string | null;
  /** Whole days since the last recorded movement; null when there is none in the last 30 days. */
  daysSinceOpened: number | null;
  looseLast24h: number;
  /** Bowel records (opened or not) in the last 30 days. */
  recordsLast30d: number;
};

function obj(p: unknown): Record<string, unknown> | null {
  return p && typeof p === 'object' && !Array.isArray(p) ? (p as Record<string, unknown>) : null;
}

/**
 * FL1 / FL3 / BW2 (D41): the day's fluid totals and the bowel record for one client, on the
 * organisation's calendar. One implementation for the carer app (running total, target), the
 * client chart and the daily below-target / not-opened checks.
 */
@Injectable()
export class CareChartSummaryService {
  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly policies?: CarePolicyService,
  ) {}

  async timeZone(): Promise<string> {
    const s = await this.prisma.organisationGeneralSettings.findFirst({ select: { timezone: true } });
    return getOperationalTimeZone(s?.timezone);
  }

  async fluidTargetMl(serviceUserId: string): Promise<number | null> {
    if (!this.policies) return null;
    return this.policies.value<number | null>('FLUID_DAILY_TARGET_ML', { serviceUserId });
  }

  async dailyFluid(serviceUserId: string, now = new Date(), tz?: string): Promise<DailyFluidSummary> {
    const timeZone = tz ?? (await this.timeZone());
    const day = operationalTodayIso(now, timeZone);
    const { start, end } = operationalDayBounds(day, timeZone);
    const [rows, targetMl] = await Promise.all([
      this.prisma.serviceUserObservation.findMany({
        where: {
          serviceUserId,
          deletedAt: null,
          recordedAt: { gte: start, lte: end },
          observationType: { code: { in: [...FLUID_TYPE_CODES] } },
        },
        select: { numericValue: true, payload: true },
      }),
      this.fluidTargetMl(serviceUserId),
    ]);
    let inMl = 0;
    let outMl = 0;
    let entries = 0;
    for (const r of rows) {
      const p = obj(r.payload);
      if (p?.outcome === 'unable') continue;
      const a = fluidAmounts(p, r.numericValue != null ? Number(r.numericValue) : null);
      if (a.inMl == null && a.outMl == null) continue;
      inMl += a.inMl ?? 0;
      outMl += a.outMl ?? 0;
      entries += 1;
    }
    return {
      day,
      inMl,
      outMl,
      netMl: inMl - outMl,
      entries,
      targetMl,
      againstTargetMl: targetMl != null ? inMl - targetMl : null,
    };
  }

  async bowel(serviceUserId: string, now = new Date()): Promise<BowelSummary> {
    const since = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
    const rows = await this.prisma.serviceUserObservation.findMany({
      where: {
        serviceUserId,
        deletedAt: null,
        recordedAt: { gte: since, lte: now },
        observationType: { code: 'BOWEL_MOVEMENT' },
      },
      orderBy: { recordedAt: 'desc' },
      select: { recordedAt: true, payload: true },
    });
    const dayAgo = now.getTime() - 24 * 60 * 60 * 1000;
    const opened = rows.find((r) => bowelOpened(obj(r.payload)));
    return {
      lastOpenedAt: opened?.recordedAt.toISOString() ?? null,
      daysSinceOpened: opened
        ? Math.floor((now.getTime() - opened.recordedAt.getTime()) / (24 * 60 * 60 * 1000))
        : null,
      recordsLast30d: rows.length,
      looseLast24h: rows.filter(
        (r) => r.recordedAt.getTime() >= dayAgo && isLooseStool(obj(r.payload)),
      ).length,
    };
  }
}
