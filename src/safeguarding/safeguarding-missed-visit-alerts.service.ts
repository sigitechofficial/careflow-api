import { Injectable, Logger, Optional } from '@nestjs/common';
import { NotificationModule, NotificationSeverity, NotificationType, Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';
import { VisitAlertsService, VISIT_SUBJECT } from '../notifications/visit-alerts.service';
import { safeguardingMissedBody, safeguardingMissedTitle } from '../notifications/visit-alert-text.util';
import { SAFEGUARDING_MISSED_VISIT_KIND } from '../notifications/notification-kinds';
import { UsersService } from '../users/users.service';
import { HOLDS_VISIT_WHERE, jobMeta, missedVisitReviewWhere, missedVisitSource } from './safeguarding.service';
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
/** The time passed and nobody has marked or confirmed the visit as missed. */
const isUnconfirmed = (source: unknown) => source === 'NOT_CHECKED_IN' || source === 'NOT_ALLOCATED';

@Injectable()
export class SafeguardingMissedVisitAlertsService {
  private readonly logger = new Logger(SafeguardingMissedVisitAlertsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly notifications: NotificationsService,
    private readonly users: UsersService,
    @Optional() private readonly visitAlerts?: VisitAlertsService,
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
        _count: { select: { allocations: { where: HOLDS_VISIT_WHERE } } },
        scheduleArea: { select: { locationId: true } },
        serviceUser: { select: { firstName: true, lastName: true, preferredName: true, locationId: true } },
      },
    });
    // New on the list, or upgraded from "no check-in" to missed (the earlier alert is then replaced).
    const pending = jobs
      .filter(j => {
        const m = jobMeta(j.metadata);
        if (m.safeguardingDecision) return false;
        if (!m.safeguardingAlertedAt) return true;
        const source = missedVisitSource(j.status, j.ecmEvaluation?.missedClassification, j._count.allocations);
        return isUnconfirmed(m.safeguardingAlertedSource) && !isUnconfirmed(source);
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

      const source = missedVisitSource(job.status, job.ecmEvaluation?.missedClassification, job._count.allocations);
      if (recipients.length > 0 && this.visitAlerts) {
        const visit = await this.visitAlerts.loadVisit(job.id);
        const display = await this.visitAlerts.display();
        if (visit) {
          try {
            const sent = await this.notifications.notifyUsers({
              recipientUserIds: recipients,
              type: NotificationType.SCHEDULE_UNALLOCATED_VISIT,
              module: NotificationModule.SCHEDULING,
              severity: isUnconfirmed(source) ? NotificationSeverity.WARNING : NotificationSeverity.CRITICAL,
              title: safeguardingMissedTitle(visit, source),
              message: safeguardingMissedBody(visit, display, source),
              recordType: 'ScheduledJob',
              recordId: job.id,
              kind: SAFEGUARDING_MISSED_VISIT_KIND,
              subject: { type: VISIT_SUBJECT, id: job.id },
              dedupeKey: `safeguarding-missed:${job.id}:${source}`,
              metadata: {
                kind: 'SAFEGUARDING_MISSED_VISIT',
                scheduledJobId: job.id,
                source,
                // The safeguarding page opens on the missed-visit review list (no per-visit deep link there yet).
                href: '/safeguarding',
              },
            });
            if (sent.id && !sent.deduped) {
              alerted++;
              // "No check-in" became "missed": the earlier alert is replaced, not left beside it.
              await this.notifications.resolve({
                subjectType: VISIT_SUBJECT,
                subjectId: job.id,
                kinds: [SAFEGUARDING_MISSED_VISIT_KIND],
                createdBefore: new Date(now.getTime() - 1),
                reason: source === 'ECM_CONFIRMED' ? 'Updated: the visit was confirmed missed' : 'Updated: the visit was marked missed',
              });
            }
          } catch (err) {
            this.logger.debug(`Safeguarding missed-visit alert not sent for job=${job.id}: ${String(err)}`);
          }
        }
      }

      // Mark it even with no recipients, so it is not looked at again every run.
      await this.markAlerted(job.id, now, source);
    }
    return { alerted, candidates: pending.length };
  }

  /** Re-read the metadata just before writing so a concurrent outcome save is not lost. */
  private async markAlerted(jobId: string, now: Date, source: string) {
    const fresh = await this.prisma.scheduledJob.findUnique({ where: { id: jobId }, select: { metadata: true } });
    await this.prisma.scheduledJob.update({
      where: { id: jobId },
      data: { metadata: { ...jobMeta(fresh?.metadata ?? null), safeguardingAlertedAt: now.toISOString(), safeguardingAlertedSource: source } as Prisma.InputJsonValue },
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
