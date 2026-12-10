import { Injectable, Logger, Optional } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { PrismaService } from '../prisma/prisma.service';
import { CarePolicyService } from '../care-policies/care-policy.service';
import { CareAlertService } from '../care-alerts/care-alert.service';
import type { CareAlertKind } from '../care-alerts/care-alert-policy';
import { hourInTimeZone } from '../common/utils/operational-day.util';
import { JobHandler } from '../jobs/job-handler.registry';
import { JobRunner, runCronTick } from '../jobs/job-runner.service';
import { jobSuccess, type JobOutcome } from '../jobs/job-run.types';
import { CareChartSummaryService } from './care-chart-summary.service';
import { FLUID_TYPE_CODES } from './observation-fluid.util';

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * FL3 / BW1 (D41): hourly checks on the fluid and bowel charts.
 *
 * - Fluids: from FLUID_BELOW_TARGET_CHECK_HOUR (organisation time), a client with a daily target
 *   (FLUID_DAILY_TARGET_ML) whose intake today is below it raises FLUID_BELOW_TARGET, once a day.
 * - Bowels: a client with bowel records in the last 14 days and nothing opened for
 *   BOWEL_NOT_OPENED_DAYS raises BOWEL_NOT_OPENED, once per run of days.
 *
 * Who is checked: clients with their own setting, or (for an organisation-wide setting) clients
 * whose chart is in use (an entry in the last 7 / 14 days). Routing follows the alert settings.
 */
@Injectable()
export class CareChartChecksJob {
  private readonly logger = new Logger(CareChartChecksJob.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly charts: CareChartSummaryService,
    private readonly policies: CarePolicyService,
    private readonly careAlerts: CareAlertService,
    @Optional() private readonly jobRunner?: JobRunner,
  ) {}

  @Cron('10 * * * *', { timeZone: 'UTC' })
  async handle(): Promise<void> {
    await runCronTick(this.jobRunner, 'care-chart-checks', () => this.run());
  }

  @JobHandler('care-chart-checks')
  async run(now = new Date()): Promise<JobOutcome> {
    const timeZone = await this.charts.timeZone();
    const fluid = await this.checkFluids(now, timeZone);
    const bowel = await this.checkBowels(now);
    return jobSuccess({ fluidAlerts: fluid, bowelAlerts: bowel });
  }

  private async clientsWith(ruleKey: string, chartCodes: string[], sinceDays: number, now: Date) {
    const [own, org, inUse] = await Promise.all([
      this.prisma.carePolicySetting.findMany({
        where: { ruleKey, level: 'SERVICE_USER' },
        select: { scopeKey: true },
      }),
      this.prisma.carePolicySetting.findFirst({
        where: { ruleKey, level: 'ORGANISATION' },
        select: { value: true },
      }),
      this.prisma.serviceUserObservation.findMany({
        where: {
          deletedAt: null,
          recordedAt: { gte: new Date(now.getTime() - sinceDays * DAY_MS) },
          observationType: { code: { in: chartCodes } },
        },
        distinct: ['serviceUserId'],
        select: { serviceUserId: true },
      }),
    ]);
    const ids = new Set(own.map((r) => r.scopeKey));
    if (org && org.value !== null) inUse.forEach((r) => ids.add(r.serviceUserId));
    return [...ids];
  }

  private async alreadyRaised(serviceUserId: string, checkKey: string): Promise<boolean> {
    const n = await this.prisma.notification.count({
      where: {
        recordType: 'CareChartCheck',
        recordId: serviceUserId,
        metadata: { path: ['checkKey'], equals: checkKey },
      },
    });
    return n > 0;
  }

  private async raise(
    kind: CareAlertKind,
    serviceUserId: string,
    checkKey: string,
    title: string,
    detail: string,
    context: Record<string, unknown>,
  ): Promise<boolean> {
    if (await this.alreadyRaised(serviceUserId, checkKey)) return false;
    const r = await this.careAlerts.raise({
      kind,
      serviceUserId,
      sourceType: 'CareChartCheck',
      sourceId: serviceUserId,
      title,
      detail,
      context: { ...context, checkKey },
    });
    return r.officeAlerted;
  }

  private async checkFluids(now: Date, timeZone: string): Promise<number> {
    const hour = hourInTimeZone(now, timeZone);
    const clients = await this.clientsWith('FLUID_DAILY_TARGET_ML', [...FLUID_TYPE_CODES], 7, now);
    let raised = 0;
    for (const serviceUserId of clients) {
      try {
        const checkHour = await this.policies.value<number | null>('FLUID_BELOW_TARGET_CHECK_HOUR', {
          serviceUserId,
        });
        if (checkHour == null || hour < checkHour) continue;
        const day = await this.charts.dailyFluid(serviceUserId, now, timeZone);
        if (day.targetMl == null || day.inMl >= day.targetMl) continue;
        const ok = await this.raise(
          'FLUID_BELOW_TARGET',
          serviceUserId,
          `FLUID_BELOW_TARGET:${day.day}`,
          `Fluids: ${day.inMl} of ${day.targetMl} ml today`,
          `Recorded intake by ${String(checkHour).padStart(2, '0')}:00 is ${day.inMl} ml (${day.entries} drink${day.entries === 1 ? '' : 's'}), below the daily target of ${day.targetMl} ml. Check the client is drinking and the chart is complete.`,
          { day: day.day, inMl: day.inMl, targetMl: day.targetMl },
        );
        if (ok) raised += 1;
      } catch (err) {
        this.logger.warn(`Fluid check for ${serviceUserId} failed: ${String(err)}`);
      }
    }
    return raised;
  }

  private async checkBowels(now: Date): Promise<number> {
    const clients = await this.clientsWith('BOWEL_NOT_OPENED_DAYS', ['BOWEL_MOVEMENT'], 14, now);
    let raised = 0;
    for (const serviceUserId of clients) {
      try {
        const days = await this.policies.value<number | null>('BOWEL_NOT_OPENED_DAYS', { serviceUserId });
        if (days == null) continue;
        const b = await this.charts.bowel(serviceUserId, now);
        // No bowel records at all in 30 days: the chart isn't kept, there is nothing to measure.
        if (b.lastOpenedAt == null && b.recordsLast30d === 0) continue;
        const since = b.lastOpenedAt ? b.lastOpenedAt.slice(0, 10) : null;
        const daysSince = b.daysSinceOpened ?? 30;
        if (daysSince < days) continue;
        const ok = await this.raise(
          'BOWEL_NOT_OPENED',
          serviceUserId,
          `BOWEL_NOT_OPENED:${b.lastOpenedAt ?? 'none-in-30-days'}`,
          since ? `Bowels not opened for ${daysSince} days` : 'Bowels not opened in 30 days',
          `${since ? `No bowel movement recorded since ${since} (${daysSince} days).` : 'No bowel movement recorded in the last 30 days.'} Check for constipation and review with the GP or district nurse if needed.`,
          { lastOpenedAt: b.lastOpenedAt, daysSinceOpened: b.daysSinceOpened },
        );
        if (ok) raised += 1;
      } catch (err) {
        this.logger.warn(`Bowel check for ${serviceUserId} failed: ${String(err)}`);
      }
    }
    return raised;
  }
}
