import { Injectable, Logger, Optional } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { InvoiceRunsService } from './invoice-runs.service';
import { JobHandler } from '../jobs/job-handler.registry';
import { JobRunner, runCronTick } from '../jobs/job-runner.service';
import { jobSkipped, jobSuccess, type JobOutcome } from '../jobs/job-run.types';

/**
 * RP-25: every 5 minutes, puts back any invoice run left in CALCULATING past its calculation lease
 * (the process calculating it stopped: restart, deploy, crash). The run returns to the status it had
 * before the calculation, with the reason recorded on the run and in its audit trail, so it can be
 * calculated again. A calculation that is still working renews its lease and is left alone.
 */
@Injectable()
export class InvoiceRunCalculationRecoveryJob {
  private readonly logger = new Logger(InvoiceRunCalculationRecoveryJob.name);

  constructor(
    private readonly invoiceRuns: InvoiceRunsService,
    @Optional() private readonly jobRunner?: JobRunner,
  ) {}

  @Cron('*/5 * * * *')
  async handleTick(): Promise<void> {
    await runCronTick(this.jobRunner, 'invoice-run-calculation-recovery', () => this.run());
  }

  @JobHandler('invoice-run-calculation-recovery')
  async run(): Promise<JobOutcome> {
    const { released } = await this.invoiceRuns.recoverStaleCalculations();
    if (!released.length) {
      return jobSkipped('No invoice run calculation has passed its lease');
    }
    this.logger.warn(
      `Released ${released.length} invoice run(s) stuck in CALCULATING: ${released.join(', ')}`,
    );
    return jobSuccess({ released: released.length, invoiceRunIds: released });
  }
}
