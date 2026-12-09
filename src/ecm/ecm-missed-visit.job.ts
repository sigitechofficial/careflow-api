import { Injectable, Logger, Optional } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import {
  EcmMissedClassification,
  ScheduledJobStatus,
} from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { EcmEvaluationService } from './ecm-evaluation.service';
import { JobHandler } from '../jobs/job-handler.registry';
import { JobRunner, runCronTick } from '../jobs/job-runner.service';
import { jobSuccess, type JobOutcome } from '../jobs/job-run.types';
import { SafeguardingMissedVisitAlertsService } from '../safeguarding/safeguarding-missed-visit-alerts.service';
import { VisitAlertsService } from '../notifications/visit-alerts.service';

const CLOSED: ScheduledJobStatus[] = [
  ScheduledJobStatus.COMPLETED,
  ScheduledJobStatus.NOT_DELIVERED,
  ScheduledJobStatus.CANCELLED,
  ScheduledJobStatus.CALLED_OFF,
  ScheduledJobStatus.MISSED,
  ScheduledJobStatus.DRAFT,
];

/**
 * Missed-visit triage scanner (BE1.19 / GAP4).
 * Marks POTENTIAL_MISSED via re-evaluation; does not auto-confirm.
 */
@Injectable()
export class EcmMissedVisitDetectionJob {
  private readonly logger = new Logger(EcmMissedVisitDetectionJob.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly evaluation: EcmEvaluationService,
    @Optional() private readonly jobRunner?: JobRunner,
    @Optional() private readonly safeguardingAlerts?: SafeguardingMissedVisitAlertsService,
    @Optional() private readonly visitAlerts?: VisitAlertsService,
  ) {}

  @Cron('*/5 * * * *', { timeZone: 'UTC' })
  async handle(): Promise<void> {
    await runCronTick(this.jobRunner, 'ecm-missed-visit', () =>
      this.runMissedVisitScan(),
    );
  }

  @JobHandler('ecm-missed-visit')
  async runMissedVisitScan(): Promise<JobOutcome> {
    const now = new Date();
    const lookback = new Date(now.getTime() - 12 * 60 * 60_000);
    const cutoff = new Date(now.getTime() - 30 * 60_000);

    const candidates = await this.prisma.scheduledJob.findMany({
      where: {
        deletedAt: null,
        isActive: true,
        status: { notIn: CLOSED },
        scheduledStartDateTime: { gte: lookback, lte: cutoff },
        OR: [
          { ecmEvaluation: null },
          {
            ecmEvaluation: {
              actualCheckInAt: null,
              missedClassification: {
                in: [EcmMissedClassification.NONE, EcmMissedClassification.POTENTIAL_MISSED],
              },
            },
          },
        ],
      },
      take: 80,
      orderBy: { scheduledStartDateTime: 'asc' },
      select: { id: true },
    });

    if (candidates.length === 0) {
      return jobSuccess({ candidates: 0, evaluated: 0, ...(await this.alertSafeguarding()), ...(await this.sweepAlerts()) });
    }

    let evaluated = 0;
    for (const job of candidates) {
      const result = await this.evaluation.evaluateJobSafe(job.id);
      if (result) evaluated += 1;
    }

    this.logger.log(
      `ECM missed-visit scan: evaluated ${evaluated}/${candidates.length} candidate job(s)`,
    );
    return jobSuccess({ candidates: candidates.length, evaluated, ...(await this.alertSafeguarding()), ...(await this.sweepAlerts()) });
  }

  /**
   * Safety net: resolve open visit alerts that stopped being true through a path that did not
   * reconcile them itself (cancelled, called off, removed, checked in on another device).
   */
  private async sweepAlerts(): Promise<{ alertsResolved?: number }> {
    if (!this.visitAlerts) return {};
    try {
      const { resolved } = await this.visitAlerts.sweepOpen();
      return { alertsResolved: resolved };
    } catch (err) {
      this.logger.warn(`Visit alert sweep failed: ${String(err)}`);
      return {};
    }
  }

  /** Tell safeguarding managers about visits newly on the missed-visit review list (never fails the scan). */
  private async alertSafeguarding(): Promise<{ safeguardingAlerted?: number }> {
    if (!this.safeguardingAlerts) return {};
    try {
      const { alerted } = await this.safeguardingAlerts.alertNewMissedVisits();
      return { safeguardingAlerted: alerted };
    } catch (err) {
      this.logger.warn(`Safeguarding missed-visit alerts failed: ${String(err)}`);
      return {};
    }
  }
}
