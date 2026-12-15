import { Injectable, Logger, Optional } from '@nestjs/common';
import { NotificationModule, NotificationSeverity, NotificationType } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';
import type { ScheduleImpactSource } from './schedule-lifecycle-impact.util';
import { SYSTEM_ROLE } from '../common/auth/system-roles';
import { clientDisplayName } from '../notifications/visit-alert-text.util';
import { SCHEDULE_ROTA_IMPACT_KIND } from '../notifications/notification-kinds';

/** Why the rota changed, in the office notification title. */
const ROTA_IMPACT_CAUSE: Partial<Record<ScheduleImpactSource, string>> = {
  service_user_absence: 'client absence',
  service_user_left_care: 'person no longer receiving care',
  employee_holiday: 'carer unavailable',
  employee_non_core_activity: 'carer unavailable',
  employee_absence: 'carer absent',
  employee_inactive: 'carer no longer working',
  employee_hours_reduced: 'carer hours reduced',
};

@Injectable()
export class ScheduleLifecycleNotificationHook {
  private readonly logger = new Logger(ScheduleLifecycleNotificationHook.name);

  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly notifications?: NotificationsService,
  ) {}

  private async coordinatorUserIds(): Promise<string[]> {
    const roles = await this.prisma.role.findMany({
      where: {
        systemKey: { in: [SYSTEM_ROLE.STAFF_ALLOCATION, SYSTEM_ROLE.MANAGER, SYSTEM_ROLE.ADMIN] },
        deletedAt: null,
      },
      select: { id: true },
    });
    if (!roles.length) return [];
    const links = await this.prisma.userRole.findMany({
      where: { roleId: { in: roles.map((r) => r.id) }, user: { deletedAt: null, isActive: true } },
      select: { userId: true },
    });
    return [...new Set(links.map((l) => l.userId))];
  }

  /** The person (client or carer) the change is about, by name. */
  private async who(params: { serviceUserId?: string; employeeId?: string }): Promise<string | null> {
    if (params.serviceUserId) {
      const su = await this.prisma.serviceUser.findFirst({
        where: { id: params.serviceUserId },
        select: { firstName: true, lastName: true, preferredName: true },
      });
      return su ? clientDisplayName(su) : null;
    }
    if (params.employeeId) {
      const pd = await this.prisma.employeePersonalDetail.findFirst({
        where: { employeeId: params.employeeId },
        select: { firstName: true, lastName: true },
      });
      return pd ? `${pd.firstName} ${pd.lastName}`.trim() : null;
    }
    return null;
  }

  async notifyBulkScheduleImpact(params: {
    source: ScheduleImpactSource;
    reason: string;
    jobsCancelled: number;
    jobsUnallocated: number;
    serviceUserId?: string;
    employeeId?: string;
    planSkipExceptionsAdded?: number;
    actorUserId?: string;
  }): Promise<void> {
    if (!this.notifications) return;
    const total = params.jobsCancelled + params.jobsUnallocated;
    if (total === 0 && !(params.planSkipExceptionsAdded ?? 0)) return;

    try {
      // The person who made the change already knows: they are not told about it.
      const recipientUserIds = (await this.coordinatorUserIds()).filter((id) => id !== params.actorUserId);
      if (!recipientUserIds.length) return;

      const parts: string[] = [];
      if (params.jobsCancelled) {
        parts.push(
          `${params.jobsCancelled} visit${params.jobsCancelled === 1 ? ' was' : 's were'} cancelled or called off`,
        );
      }
      if (params.jobsUnallocated) {
        parts.push(
          `${params.jobsUnallocated} visit${params.jobsUnallocated === 1 ? ' needs' : 's need'} cover (carer removed)`,
        );
      }
      if (params.planSkipExceptionsAdded) {
        parts.push(
          `${params.planSkipExceptionsAdded} visit-plan skip date${params.planSkipExceptionsAdded === 1 ? '' : 's'} added`,
        );
      }

      const cause = ROTA_IMPACT_CAUSE[params.source] ?? 'visit plan change';
      const who = await this.who(params);
      const title = `Rota updated (${cause})${who ? ` — ${who}` : ''}`;
      const reason = params.reason?.trim().replace(/\.+$/, '');
      const message = `${parts.join('; ')}.${reason ? ` Reason: ${reason}.` : ''}${params.jobsUnallocated ? ' Cover the open visits in the rota.' : ''}`;

      await this.notifications.notifyUsers({
        recipientUserIds,
        type: NotificationType.SCHEDULE_UNALLOCATED_VISIT,
        title,
        message: message.charAt(0).toUpperCase() + message.slice(1),
        module: NotificationModule.SCHEDULING,
        severity: params.jobsUnallocated ? NotificationSeverity.WARNING : NotificationSeverity.INFO,
        recordType: 'ScheduleLifecycleImpact',
        recordId: params.serviceUserId ?? params.employeeId ?? undefined,
        kind: SCHEDULE_ROTA_IMPACT_KIND,
        metadata: {
          href: '/scheduling/schedule-jobs',
          source: params.source,
          jobsCancelled: params.jobsCancelled,
          jobsUnallocated: params.jobsUnallocated,
          planSkipExceptionsAdded: params.planSkipExceptionsAdded ?? 0,
          serviceUserId: params.serviceUserId,
          employeeId: params.employeeId,
        },
        createdById: params.actorUserId,
      });
    } catch (err) {
      this.logger.warn(`Bulk schedule impact notify failed: ${(err as Error).message}`);
    }
  }
}
