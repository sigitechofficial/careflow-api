import { Injectable, Optional } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { JobHandler } from '../jobs/job-handler.registry';
import { JobRunner, runCronTick } from '../jobs/job-runner.service';
import { jobSuccess, type JobOutcome } from '../jobs/job-run.types';
import { ServiceUserArchiveService } from './service-user-archive.service';

/** SET-2: nightly archiving and review reminders for people who have left care (does nothing until switched on). */
@Injectable()
export class ServiceUserArchiveJob {
  constructor(
    private readonly archive: ServiceUserArchiveService,
    @Optional() private readonly jobRunner?: JobRunner,
  ) {}

  @Cron('15 1 * * *', { timeZone: 'UTC' })
  async handle(): Promise<void> {
    await runCronTick(this.jobRunner, 'service-user-archive', () => this.run());
  }

  @JobHandler('service-user-archive')
  async run(now = new Date()): Promise<JobOutcome> {
    return jobSuccess({ ...(await this.archive.run(now)) });
  }
}
