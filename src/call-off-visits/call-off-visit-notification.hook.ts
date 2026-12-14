import { Injectable, Logger, Optional } from '@nestjs/common';
import { CarerVisitPushKind, NotificationModule, NotificationSeverity, NotificationType } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';
import { CarerVisitPushHook } from '../notifications/carer-visit-push.hook';
import { SYSTEM_ROLE } from '../common/auth/system-roles';
import { formatNotificationDateTime, loadNotificationDisplay } from '../common/utils/notification-display.util';
import { clientDisplayName } from '../notifications/visit-alert-text.util';

/** A call-off waiting for a manager's decision (resolved when decided or withdrawn). */
const CALL_OFF_REQUEST_KIND = 'calloff.request';

@Injectable()
export class CallOffVisitNotificationHook {
  private readonly logger = new Logger(CallOffVisitNotificationHook.name);

  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly notifications?: NotificationsService,
    @Optional() private readonly carerPush?: CarerVisitPushHook,
  ) {}

  private async managerUserIds(): Promise<string[]> {
    const roles = await this.prisma.role.findMany({
      where: { systemKey: { in: [SYSTEM_ROLE.ADMIN, SYSTEM_ROLE.MANAGER, SYSTEM_ROLE.STAFF_ALLOCATION] }, deletedAt: null },
      select: { id: true },
    });
    if (!roles.length) return [];
    const links = await this.prisma.userRole.findMany({
      where: { roleId: { in: roles.map((r) => r.id) }, user: { deletedAt: null, isActive: true } },
      select: { userId: true },
    });
    return [...new Set(links.map((l) => l.userId))];
  }

  private async userIdForEmployee(employeeId: string): Promise<string | null> {
    const pd = await this.prisma.employeePersonalDetail.findFirst({
      where: { employeeId, deletedAt: null, email: { not: null } },
    });
    if (!pd?.email) return null;
    const user = await this.prisma.user.findFirst({
      // U-1: the office login matches the employee email in any case.
      where: {
        email: { equals: pd.email.trim(), mode: 'insensitive' },
        deletedAt: null,
        isActive: true,
      },
      select: { id: true },
    });
    return user?.id ?? null;
  }

  async notifyCallOffCreated(params: {
    callOffVisitId: string;
    serviceUserId: string;
    reason: string;
    jobName?: string | null;
    clientName?: string | null;
    visitStart?: Date | null;
    requestedById?: string | null;
  }): Promise<void> {
    if (!this.notifications) return;
    try {
      // The person who asked is not told about their own request.
      const managers = (await this.managerUserIds()).filter((id) => id !== params.requestedById);
      if (!managers.length) return;
      const display = await loadNotificationDisplay(this.prisma);
      const when = params.visitStart ? `Visit planned ${formatNotificationDateTime(params.visitStart, display)}. ` : '';
      await this.notifications.notifyUsers({
        recipientUserIds: managers,
        type: NotificationType.SYSTEM_MESSAGE,
        title: `Call-off requested${params.clientName ? ` — ${params.clientName}` : ''}`,
        message: `${when}Reason: ${params.reason.trim()}. Approve or reject it in Call-off visits.`,
        module: NotificationModule.SCHEDULING,
        severity: NotificationSeverity.WARNING,
        recordType: 'CallOffVisit',
        recordId: params.callOffVisitId,
        kind: CALL_OFF_REQUEST_KIND,
        subject: { type: 'CallOffVisit', id: params.callOffVisitId },
        createdById: params.requestedById ?? undefined,
        metadata: { serviceUserId: params.serviceUserId, href: '/call-off-visits' },
      });
    } catch (err) {
      this.logger.warn(`Call-off created notify failed: ${(err as Error).message}`);
    }
  }

  /** The request was approved, rejected or deleted: every manager's "requested" notice is resolved. */
  async resolveCallOffRequest(callOffVisitId: string, reason: string, resolvedById: string): Promise<void> {
    if (!this.notifications) return;
    try {
      await this.notifications.resolve({ recordType: 'CallOffVisit', recordIds: [callOffVisitId], reason, resolvedById });
    } catch (err) {
      this.logger.warn(`Call-off notice resolve failed: ${(err as Error).message}`);
    }
  }

  async notifyJobCalledOff(params: {
    scheduledJobId: string;
    jobName: string;
    employeeIds: string[];
  }): Promise<void> {
    // One channel per carer: the Care app push. The bell copy goes only to carers the push could
    // not reach (no device, push switched off), so nobody gets the same news twice in two wordings.
    const reached = new Set<string>();
    for (const employeeId of params.employeeIds) {
      const report = await this.carerPush?.notifySafe({
        employeeIds: [employeeId],
        kind: CarerVisitPushKind.VISIT_CALLED_OFF,
        template: 'CALLED_OFF',
        scheduledJobId: params.scheduledJobId,
      });
      if (report && report.sent > 0) reached.add(employeeId);
    }
    if (!this.notifications) return;
    try {
      const userIds: string[] = [];
      for (const employeeId of params.employeeIds.filter((id) => !reached.has(id))) {
        const uid = await this.userIdForEmployee(employeeId);
        if (uid) userIds.push(uid);
      }
      if (!userIds.length) return;
      const display = await loadNotificationDisplay(this.prisma);
      const job = await this.prisma.scheduledJob.findUnique({
        where: { id: params.scheduledJobId },
        select: { scheduledStartDateTime: true, serviceUser: { select: { firstName: true, lastName: true, preferredName: true } } },
      });
      await this.notifications.notifyUsers({
        recipientUserIds: [...new Set(userIds)],
        type: NotificationType.SYSTEM_MESSAGE,
        title: `Visit called off${job ? ` — ${clientDisplayName(job.serviceUser)}` : ''}`,
        message: job
          ? `Your visit on ${formatNotificationDateTime(job.scheduledStartDateTime, display)} has been called off. You no longer need to go.`
          : 'One of your visits has been called off.',
        module: NotificationModule.SCHEDULING,
        severity: NotificationSeverity.INFO,
        recordType: 'ScheduledJob',
        recordId: params.scheduledJobId,
        metadata: { employeeIds: params.employeeIds },
      });
    } catch (err) {
      this.logger.warn(`Call-off carer notify failed: ${(err as Error).message}`);
    }
  }
}
