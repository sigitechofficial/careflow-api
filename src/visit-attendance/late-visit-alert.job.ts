import { CarePolicyService } from '../care-policies/care-policy.service';
import { Injectable, Logger, Optional } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import {
  AllocationStatus,
  CarerVisitPushKind,
  LateVisitAlertKind,
  NotificationModule,
  NotificationSeverity,
  NotificationType,
  Prisma,
  ScheduledJobStatus,
  ScheduledVisitStatus,
} from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';
import { CarerVisitPushHook } from '../notifications/carer-visit-push.hook';
import { resolveAllocationWindow } from '../job-allocations/allocation-window.util';
import {
  formatHmInTimeZone,
  getOperationalTimeZone,
} from '../common/utils/operational-day.util';
import { VisitAlertsService, VISIT_SUBJECT } from '../notifications/visit-alerts.service';
import { lateStartBody, noCarerBody, visitAlertHref, visitAlertTitle, visitWhen } from '../notifications/visit-alert-text.util';
import { VISIT_LATE_START_KIND } from '../notifications/notification-kinds';
import { JobHandler } from '../jobs/job-handler.registry';
import { JobRunner, runCronTick } from '../jobs/job-runner.service';
import { jobSkipped, jobSuccess, type JobOutcome } from '../jobs/job-run.types';
import { chosenLateVisitPeople } from './late-visit-people';

const CLOSED_JOB: ScheduledJobStatus[] = [
  ScheduledJobStatus.COMPLETED,
  ScheduledJobStatus.NOT_DELIVERED,
  ScheduledJobStatus.CANCELLED,
  ScheduledJobStatus.CALLED_OFF,
  ScheduledJobStatus.MISSED,
  ScheduledJobStatus.DRAFT,
];

const STARTED_VISIT: ScheduledVisitStatus[] = [
  ScheduledVisitStatus.STARTED,
  ScheduledVisitStatus.COMPLETED,
  ScheduledVisitStatus.NOT_DELIVERED,
  ScheduledVisitStatus.PARTIALLY_COMPLETED,
  ScheduledVisitStatus.MISSED,
  ScheduledVisitStatus.CANCELLED,
  ScheduledVisitStatus.CALLED_OFF,
];

/**
 * ECM late-visit monitor — uses org Dom Care late-alert settings.
 * Runs every 5 minutes; dedupes via LateVisitAlertLog.
 */
@Injectable()
export class LateVisitAlertJob {
  private readonly logger = new Logger(LateVisitAlertJob.name);

  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly notifications?: NotificationsService,
    @Optional() private readonly carerPush?: CarerVisitPushHook,
    @Optional() private readonly jobRunner?: JobRunner,
    @Optional() private readonly visitAlerts?: VisitAlertsService,
    @Optional() private readonly carePolicy?: CarePolicyService,
  ) {}

  @Cron('*/5 * * * *', { timeZone: 'UTC' })
  async handleLateVisits(): Promise<void> {
    await runCronTick(this.jobRunner, 'late-visit-alert', () =>
      this.runLateVisitAlert(),
    );
  }

  @JobHandler('late-visit-alert')
  async runLateVisitAlert(): Promise<JobOutcome> {
    const settings = await this.prisma.organisationGeneralSettings.findFirst({
      select: {
        domLateVisitAlertRequired: true,
        domLateVisitAlertMinutes: true,
        domLateVisitAlertEmail: true,
        domLateVisitAlertText: true,
        domLateVisitAlertNotification: true,
        domLateVisitZoneAlertsEnabled: true,
        domLateVisitZoneAlerts: true,
        timezone: true,
      },
    });

    if (!settings?.domLateVisitAlertRequired) {
      return jobSkipped(
        'Late visit alerts are turned off in organisation settings',
      );
    }
    const timeZone = getOperationalTimeZone(settings.timezone);

    const thresholdMinutes = Math.max(
      1,
      settings.domLateVisitAlertMinutes ?? 15,
    );
    const cutoff = new Date(Date.now() - thresholdMinutes * 60_000);

    const candidates = await this.prisma.scheduledJob.findMany({
      where: {
        deletedAt: null,
        isActive: true,
        status: { notIn: CLOSED_JOB },
        scheduledStartDateTime: { lte: cutoff },
        visits: {
          some: {
            deletedAt: null,
            isActive: true,
            actualStartDateTime: null,
            status: { notIn: STARTED_VISIT },
          },
        },
        lateVisitAlerts: {
          // A late alert sent for a delivery that was reset (JRY-183) does not stop one for the new delivery.
          none: {
            alertKind: LateVisitAlertKind.LATE_START,
            supersededByResetId: null,
          },
        },
      },
      take: 100,
      orderBy: { scheduledStartDateTime: 'asc' },
      select: {
        id: true,
        jobName: true,
        serviceUserId: true,
        scheduleAreaId: true,
        scheduledStartDateTime: true,
        scheduledEndDateTime: true,
        estimatedDurationMinutes: true,
        serviceUser: {
          select: {
            firstName: true,
            lastName: true,
            preferredName: true,
            locationId: true,
          },
        },
        allocations: {
          where: {
            deletedAt: null,
            isActive: true,
            status: {
              in: [
                AllocationStatus.PENDING_CONFIRMATION,
                AllocationStatus.ALLOCATED,
                AllocationStatus.CONFIRMED,
              ],
            },
          },
          select: {
            employeeId: true,
            scheduledStartDateTime: true,
            scheduledEndDateTime: true,
            durationMinutes: true,
          },
        },
      },
    });

    if (candidates.length === 0) {
      return jobSuccess({ thresholdMinutes, candidates: 0, alerted: 0 });
    }

    const display = this.visitAlerts ? await this.visitAlerts.display() : null;
    // A6: the branch's office team; company-wide roles only when ALERT_ORG_WIDE_ROLES is ALL.
    const orgWideAll =
      (await this.carePolicy?.value<string>('ALERT_ORG_WIDE_ROLES').catch(() => 'URGENT_ONLY')) === 'ALL';
    const chosen = settings.domLateVisitZoneAlertsEnabled
      ? await chosenLateVisitPeople(this.prisma, settings.domLateVisitZoneAlerts)
      : null;
    let alerted = 0;
    for (const job of candidates) {
      const plannedStarts = job.allocations.length
        ? job.allocations.map(
            (a) =>
              resolveAllocationWindow(a, {
                scheduledStartDateTime: job.scheduledStartDateTime,
                scheduledEndDateTime: job.scheduledEndDateTime,
                estimatedDurationMinutes: job.estimatedDurationMinutes,
              }).start,
          )
        : [job.scheduledStartDateTime];
      const effectiveStart = new Date(
        Math.min(...plannedStarts.map((d) => d.getTime())),
      );
      if (effectiveStart.getTime() > cutoff.getTime()) continue;

      const visit = this.visitAlerts ? await this.visitAlerts.loadVisit(job.id) : null;
      const alertAt = new Date(effectiveStart.getTime() + thresholdMinutes * 60_000);
      // OB-V5 (run 20): with nobody on the visit it isn't a carer running late; say so.
      const noCarer = job.allocations.length === 0;
      const headline = noCarer ? 'Visit has no carer' : 'Late visit not started';
      const title = visit ? visitAlertTitle(headline, visit) : headline;
      const message =
        visit && display
          ? noCarer
            ? noCarerBody({ ...visit, plannedStart: effectiveStart }, display)
            : lateStartBody({ ...visit, plannedStart: effectiveStart }, display, alertAt)
          : noCarer
            ? `No carer is allocated. It was due to start at ${formatHmInTimeZone(effectiveStart, timeZone)}. Allocate a carer or cancel the visit.`
            : `No check-in by ${formatHmInTimeZone(alertAt, timeZone)}.`;

      let recipientCount = 0;
      if (settings.domLateVisitAlertNotification && this.notifications && this.visitAlerts && visit && display) {
        try {
          const office = await this.visitAlerts.officeRecipients({
            locationId: visit.locationId,
            excludeCompanyWide: !orgWideAll,
          });
          const forBranch = job.scheduleAreaId ? chosen?.get(job.scheduleAreaId) : undefined;
          const recipients = [...new Set([...office, ...(forBranch?.notify ?? [])])];
          const emailOnly = (forBranch?.email ?? []).filter((id) => !recipients.includes(id));
          const sent = await this.notifications.notifyUsers({
            recipientUserIds: recipients,
            type: NotificationType.SCHEDULE_UNALLOCATED_VISIT,
            title,
            message,
            module: NotificationModule.SCHEDULING,
            severity: NotificationSeverity.WARNING,
            recordType: 'ScheduledJob',
            recordId: job.id,
            kind: VISIT_LATE_START_KIND,
            subject: { type: VISIT_SUBJECT, id: job.id },
            // One open late-start alert per visit and planned start (a reset or re-time is a new start).
            dedupeKey: `visit-late-start:${job.id}:${effectiveStart.toISOString()}`,
            metadata: {
              kind: 'LATE_START',
              scheduledJobId: job.id,
              href: visitAlertHref(visit, display),
              noCarer,
              thresholdMinutes,
              scheduledStart: effectiveStart.toISOString(),
            },
          });
          recipientCount = sent.recipientCount;
          if (sent.id && !sent.deduped && (settings.domLateVisitAlertEmail || settings.domLateVisitAlertText)) {
            await this.visitAlerts.sendChannels({
              kind: VISIT_LATE_START_KIND,
              title,
              message,
              href: visitAlertHref(visit, display),
              recipientUserIds: recipients,
              email: Boolean(settings.domLateVisitAlertEmail),
              text: Boolean(settings.domLateVisitAlertText),
            });
            if (settings.domLateVisitAlertEmail && emailOnly.length) {
              await this.visitAlerts.sendChannels({
                kind: VISIT_LATE_START_KIND,
                title,
                message,
                href: visitAlertHref(visit, display),
                recipientUserIds: emailOnly,
                email: true,
                text: false,
              });
            }
          }
        } catch (err) {
          this.logger.warn(
            `Failed to notify for late job ${job.id}: ${String(err)}`,
          );
        }
      }

      const carerIds = [
        ...new Set(job.allocations.map((a) => a.employeeId).filter(Boolean)),
      ];
      this.carerPush?.notify({
        employeeIds: carerIds,
        kind: CarerVisitPushKind.VISIT_LATE,
        title: 'Visit not started',
        body: visit && display
          ? `Nobody has checked in to your visit with ${visit.clientName} (planned ${visitWhen({ plannedStart: effectiveStart, plannedEnd: visit.plannedEnd }, display)}).`
          : 'Nobody has checked in to your visit yet.',
        scheduledJobId: job.id,
        serviceUserId: job.serviceUserId,
        once: true,
      });

      try {
        await this.prisma.lateVisitAlertLog.create({
          data: {
            scheduledJobId: job.id,
            alertKind: LateVisitAlertKind.LATE_START,
            thresholdMinutes,
            scheduledStart: effectiveStart,
            channels: {
              notification: Boolean(settings.domLateVisitAlertNotification),
              email: Boolean(settings.domLateVisitAlertEmail),
              text: Boolean(settings.domLateVisitAlertText),
            } as Prisma.InputJsonValue,
            recipientCount,
            message,
          },
        });
        alerted += 1;
      } catch (err) {
        if (
          err instanceof Prisma.PrismaClientKnownRequestError &&
          err.code === 'P2002'
        ) {
          continue;
        }
        this.logger.error(
          `Failed to log late alert for ${job.id}: ${String(err)}`,
        );
      }
    }

    if (alerted > 0) {
      this.logger.log(`ECM late-visit monitor: alerted on ${alerted} job(s)`);
    }
    return jobSuccess({
      thresholdMinutes,
      candidates: candidates.length,
      alerted,
    });
  }
}
