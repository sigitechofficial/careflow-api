import { Injectable, Optional } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { OrganisationGeneralSettingsService } from '../organisation-general-settings/organisation-general-settings.service';
import { hourInTimeZone } from '../common/utils/operational-day.util';
import { JobHandler } from '../jobs/job-handler.registry';
import { JobRunner, runCronTick } from '../jobs/job-runner.service';
import { jobSkipped, jobSuccess, type JobOutcome } from '../jobs/job-run.types';
import { MedicationReviewsService } from './medication-reviews.service';

/**
 * Hourly check (JRY-146). From the reminder hour in Settings → Reviews & reminders (organisation
 * time), tells key workers, named nurses and branch managers about medication reviews due soon or
 * overdue. Each reminder is claimed once in ReviewReminderLog, so later runs only send new ones.
 */
@Injectable()
export class MedicationReviewRemindersJob {
  constructor(
    private readonly reviews: MedicationReviewsService,
    private readonly orgSettings: OrganisationGeneralSettingsService,
    @Optional() private readonly jobRunner?: JobRunner,
  ) {}

  @Cron('30 * * * *')
  async handleMedicationReviewReminders(): Promise<void> {
    await runCronTick(this.jobRunner, 'medication-review-reminders', () => this.runMedicationReviewReminders());
  }

  @JobHandler('medication-review-reminders')
  async runMedicationReviewReminders(): Promise<JobOutcome> {
    const [settings, timeZone] = await Promise.all([
      this.orgSettings.getReviewSettings(),
      this.orgSettings.getOperationalTimezone(),
    ]);
    if (!settings.medicationReviewRemindersEnabled) {
      return jobSkipped('Medication review reminders are turned off (Settings → Reviews & reminders)');
    }
    const hour = hourInTimeZone(new Date(), timeZone);
    if (hour < settings.reminderHour) {
      return jobSkipped(`Before the reminder time (${String(settings.reminderHour).padStart(2, '0')}:00 ${timeZone})`, {
        hour,
      });
    }
    const result = await this.reviews.sendReviewReminders();
    return jobSuccess(result);
  }
}
