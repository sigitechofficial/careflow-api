import { Injectable, Logger } from '@nestjs/common';
import { NotificationModule, NotificationSeverity, NotificationType, Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';
import { UsersService } from '../users/users.service';
import { jobMeta, missedVisitReviewWhere, missedVisitSource } from './safeguarding.service';
import { SYSTEM_ROLE, isSuperAdmin } from '../common/auth/system-roles';

const MANAGE_PERMISSION = 'safeguarding.manage';
/** Only visits from the last day are alerted, so older ones (and a first run) do not flood the bell. */
const ALERT_LOOKBACK_MS = 24 * 60 * 60_000;
/** Most visits alerted in one run; the rest are picked up by the next run. */
const BATCH = 50;

type Manager = { userId: string; assignedLocationIds: string[] | null };

/**
 * Tells safeguarding managers when a visit lands on the missed-visit review list (marked missed,
 * confirmed missed in ECM, or its time passed with no check-in), once per visit, in-app.
 * Runs at the end of the ECM missed-visit scan (every 5 minutes).
 */
@Injectable()
export class SafeguardingMissedVisitAlertsService {
  private readonly logger = new Logger(SafeguardingMissedVisitAlertsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly notifications: NotificationsService,
    private readonly users: UsersService,
  ) {}

  async alertNewMissedVisits(now = new Date()): Promise<{ alerted: number; candidates: number }> {
    const where = missedVisitReviewWhere(now);
    where.AND = [{ scheduledStartDateTime: { gte: new Date(now.getTime() - ALERT_LOOKBACK_MS) } }];
    const jobs = await this.prisma.scheduledJob.findMany({
      where,
      orderBy: { scheduledStartDateTime: 'asc' },
      take: 200,
      select: {
        id: true,
        status: true,
        jobName: true,
        scheduledStartDateTime: true,
        metadata: true,
        ecmEvaluation: { select: { missedClassification: true } },
        scheduleArea: { select: { locationId: true } },
        serviceUser: { select: { firstName: true, lastName: true, preferredName: true, locationId: true } },
      },
    });
    const pending = jobs
      .filter(j => {
        const m = jobMeta(j.metadata);
        return !m.safeguardingDecision && !m.safeguardingAlertedAt;
      })
      .slice(0, BATCH);
    if (pending.length === 0) return { alerted: 0, candidates: 0 };

    const managers = await this.managers();
    let alerted = 0;
    for (const job of pending) {
      const branch = job.scheduleArea?.locationId ?? job.serviceUser?.locationId ?? null;
      const recipients = managers
        .filter(m => m.assignedLocationIds === null || (branch !== null && m.assignedLocationIds.includes(branch)))
        .map(m => m.userId);

      if (recipients.length > 0) {
        const source = missedVisitSource(job.status, job.ecmEvaluation?.missedClassification);
        const su = job.serviceUser;
        const name = su ? [su.preferredName || su.firstName, su.lastName].filter(Boolean).join(' ') : 'A service user';
        const when = job.scheduledStartDateTime.toLocaleString('en-GB', {
          timeZone: 'Europe/London',
          dateStyle: 'medium',
          timeStyle: 'short',
        });
        const what =
          source === 'NOT_CHECKED_IN'
            ? 'has passed with no check-in'
            : source === 'ECM_CONFIRMED'
              ? 'was confirmed missed'
              : 'was marked missed';
        try {
          await this.notifications.notifyUsers({
            recipientUserIds: recipients,
            type: NotificationType.SCHEDULE_UNALLOCATED_VISIT,
            module: NotificationModule.SCHEDULING,
            severity: source === 'NOT_CHECKED_IN' ? NotificationSeverity.WARNING : NotificationSeverity.CRITICAL,
            title: 'Missed visit: safeguarding decision needed',
            message: `${name}'s visit${job.jobName ? ` (${job.jobName})` : ''} on ${when} ${what}. Decide whether to raise a safeguarding concern.`,
            recordType: 'ScheduledJob',
            recordId: job.id,
            metadata: { kind: 'SAFEGUARDING_MISSED_VISIT', scheduledJobId: job.id, source, href: '/safeguarding' },
          });
          alerted++;
        } catch (err) {
          // e.g. everyone has these alerts switched off; still marked below so it is not retried every run.
          this.logger.debug(`Safeguarding missed-visit alert not sent for job=${job.id}: ${String(err)}`);
        }
      }

      // Mark it even with no recipients, so it is not looked at again every run.
      await this.markAlerted(job.id, now);
    }
    return { alerted, candidates: pending.length };
  }

  /** Re-read the metadata just before writing so a concurrent outcome save is not lost. */
  private async markAlerted(jobId: string, now: Date) {
    const fresh = await this.prisma.scheduledJob.findUnique({ where: { id: jobId }, select: { metadata: true } });
    await this.prisma.scheduledJob.update({
      where: { id: jobId },
      data: { metadata: { ...jobMeta(fresh?.metadata ?? null), safeguardingAlertedAt: now.toISOString() } as Prisma.InputJsonValue },
    });
  }

  /** Users who can decide on safeguarding (safeguarding.manage, or Super Admin), with their branches. */
  private async managers(): Promise<Manager[]> {
    const candidates = await this.prisma.user.findMany({
      where: {
        deletedAt: null,
        isActive: true,
        userRoles: {
          some: {
            role: {
              deletedAt: null,
              OR: [
                { systemKey: SYSTEM_ROLE.SUPER_ADMIN },
                { rolePermissions: { some: { permission: { key: MANAGE_PERMISSION } } } },
              ],
            },
          },
        },
      },
      select: { id: true },
    });
    const out: Manager[] = [];
    for (const c of candidates) {
      const ctx = await this.users.getAuthContext(c.id);
      if (!ctx) continue;
      if (!ctx.permissions.includes(MANAGE_PERMISSION) && !isSuperAdmin(ctx)) continue;
      out.push({ userId: ctx.id, assignedLocationIds: ctx.assignedLocationIds ?? null });
    }
    return out;
  }
}
