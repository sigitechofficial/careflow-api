import { Injectable, Logger, Optional } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { AllocationStatus, ScheduledJobStatus } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { MailService } from '../mail/mail.service';
import { JobHandler } from '../jobs/job-handler.registry';
import { JobRunner, runCronTick } from '../jobs/job-runner.service';
import { jobSkipped, jobSuccess, type JobOutcome } from '../jobs/job-run.types';
import { resolveAllocationWindow } from '../job-allocations/allocation-window.util';
import { formatUkWeekdayDate } from '../common/utils/uk-date-label.util';
import { parseScheduleDate } from '../schedules/schedules-date.util';
import {
  addDaysToOperationalIso,
  formatHmInTimeZone,
  getOperationalTimeZone,
  hourInTimeZone,
  operationalDayBounds,
  operationalTodayIso,
} from '../common/utils/operational-day.util';

/** The hour (organisation time) tomorrow's visits are emailed. */
export const TOMORROW_SCHEDULE_HOUR = 18;

export type TomorrowVisit = { start: string; end: string; person: string };

/** Times and "Sarah T." only: the address, notes and full name stay in the Care app, behind the carer's login. */
export function tomorrowScheduleEmail(firstName: string, dayLabel: string, visits: TomorrowVisit[]) {
  const count = `${visits.length} ${visits.length === 1 ? 'visit' : 'visits'}`;
  return {
    subject: `Your visits for ${dayLabel}: ${count}`,
    text: [
      `Hello ${firstName},`,
      '',
      `You have ${count} on ${dayLabel}:`,
      '',
      ...visits.map((v) => `${v.start} to ${v.end}  ${v.person}`),
      '',
      'Your visits may still change. The Care app always shows the latest times, addresses and notes.',
    ].join('\n'),
  };
}

/**
 * SET-2 "Email carers tomorrow's visits". Hourly; sends in the 18:00 hour (organisation time), and the job run's
 * hourly period means it sends once. Only to carers with a visit tomorrow and an email on their staff record.
 */
@Injectable()
export class TomorrowScheduleEmailJob {
  private readonly logger = new Logger(TomorrowScheduleEmailJob.name);

  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly mail?: MailService,
    @Optional() private readonly jobRunner?: JobRunner,
  ) {}

  @Cron('55 * * * *', { timeZone: 'UTC' })
  async handle(): Promise<void> {
    await runCronTick(this.jobRunner, 'tomorrow-schedule-email', () => this.run());
  }

  @JobHandler('tomorrow-schedule-email')
  async run(now = new Date()): Promise<JobOutcome> {
    const org = await this.prisma.organisationGeneralSettings.findFirst({
      select: { domEmailTomorrowsSchedule: true, timezone: true },
    });
    if (!org?.domEmailTomorrowsSchedule) return jobSkipped('Emailing tomorrow’s visits is turned off (Settings → General → Dom Care)');
    const timeZone = getOperationalTimeZone(org.timezone);
    if (hourInTimeZone(now, timeZone) !== TOMORROW_SCHEDULE_HOUR) return jobSkipped('Not the hour tomorrow’s visits are emailed');
    if (!this.mail) return jobSkipped('Email is not available');

    const tomorrow = addDaysToOperationalIso(operationalTodayIso(now, timeZone), 1);
    const day = operationalDayBounds(tomorrow, timeZone);
    const rows = await this.prisma.jobAllocation.findMany({
      where: {
        deletedAt: null,
        isActive: true,
        status: { in: [AllocationStatus.PENDING_CONFIRMATION, AllocationStatus.ALLOCATED, AllocationStatus.CONFIRMED] },
        employee: { deletedAt: null, isActive: true },
        scheduledJob: {
          deletedAt: null,
          isActive: true,
          scheduledStartDateTime: { gte: day.start, lte: day.end },
          status: { notIn: [ScheduledJobStatus.CANCELLED, ScheduledJobStatus.CALLED_OFF, ScheduledJobStatus.DRAFT] },
        },
      },
      select: {
        employeeId: true,
        scheduledStartDateTime: true,
        scheduledEndDateTime: true,
        durationMinutes: true,
        employee: { select: { personalDetail: { select: { firstName: true, email: true } } } },
        scheduledJob: {
          select: {
            scheduledStartDateTime: true,
            scheduledEndDateTime: true,
            estimatedDurationMinutes: true,
            serviceUser: { select: { firstName: true, lastName: true, preferredName: true } },
          },
        },
      },
    });

    const byCarer = new Map<string, typeof rows>();
    for (const r of rows) byCarer.set(r.employeeId, [...(byCarer.get(r.employeeId) ?? []), r]);
    const dayLabel = formatUkWeekdayDate(parseScheduleDate(tomorrow));
    const totals = { carers: byCarer.size, emailed: 0, noEmail: 0, failed: 0 };
    for (const [employeeId, theirs] of byCarer) {
      const person = theirs[0].employee.personalDetail;
      const to = person?.email?.trim();
      if (!to) {
        totals.noEmail += 1;
        continue;
      }
      const visits = theirs
        .map((r) => ({ window: resolveAllocationWindow(r, r.scheduledJob), su: r.scheduledJob.serviceUser }))
        .sort((a, b) => a.window.start.getTime() - b.window.start.getTime())
        .map(({ window, su }) => ({
          start: formatHmInTimeZone(window.start, timeZone),
          end: formatHmInTimeZone(window.end, timeZone),
          person: [su.preferredName?.trim() || su.firstName, su.lastName ? `${su.lastName.trim()[0]}.` : ''].filter(Boolean).join(' '),
        }));
      try {
        await this.mail.send({ to, ...tomorrowScheduleEmail(person?.firstName ?? 'there', dayLabel, visits), kind: 'rota' });
        totals.emailed += 1;
      } catch (err) {
        totals.failed += 1;
        this.logger.warn(`Tomorrow's visits not emailed to carer ${employeeId}: ${(err as Error).message}`);
      }
    }
    return jobSuccess(totals);
  }
}
