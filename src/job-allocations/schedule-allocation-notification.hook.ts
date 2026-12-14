import { Injectable, Logger, OnModuleDestroy, Optional } from '@nestjs/common';
import {
  AllocationStatus,
  CarerVisitPushKind,
  NotificationModule,
  NotificationSeverity,
  NotificationType,
} from '@prisma/client';
import { resolveLeadEmployeeId } from '../employee-app/employee-app-multi-carer.util';
import { planLeadChangePushes } from './lead-carer.util';
import { PrismaService } from '../prisma/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';
import { CarerVisitPushHook } from '../notifications/carer-visit-push.hook';
import { VisitAlertsService } from '../notifications/visit-alerts.service';
import { clientDisplayName } from '../notifications/visit-alert-text.util';
import { SCHEDULE_ALLOCATION_CONFIRMATION_KIND } from '../notifications/notification-kinds';
import {
  formatNotificationDateTime,
  loadNotificationDisplay,
} from '../common/utils/notification-display.util';
import { SYSTEM_ROLE } from '../common/auth/system-roles';

/** Wait for multi-step admin edits (e.g. remove lead, then add replacement) to settle. */
const LEAD_CHANGE_PUSH_DELAY_MS = 3000;

const ACTIVE_ALLOCATION_STATUSES: AllocationStatus[] = [
  AllocationStatus.PENDING_CONFIRMATION,
  AllocationStatus.ALLOCATED,
  AllocationStatus.CONFIRMED,
];

@Injectable()
export class ScheduleAllocationNotificationHook implements OnModuleDestroy {
  private readonly logger = new Logger(ScheduleAllocationNotificationHook.name);
  private readonly pendingLeadPushes = new Map<
    string,
    {
      timer: ReturnType<typeof setTimeout>;
      previousLeadEmployeeId: string | null;
      newlyAssignedEmployeeIds: Set<string>;
    }
  >();

  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly notifications?: NotificationsService,
    @Optional() private readonly carerPush?: CarerVisitPushHook,
    @Optional() private readonly visitAlerts?: VisitAlertsService,
  ) {}

  onModuleDestroy() {
    for (const pending of this.pendingLeadPushes.values()) clearTimeout(pending.timer);
    this.pendingLeadPushes.clear();
  }

  /**
   * Multi-carer visits: after the lead may have changed, tell the carers on the visit
   * (existing VISIT_CHANGE carer push — tap opens the visit; the app reads the new
   * role on its next load). Debounced per job and compared against the lead *before*
   * the first change, so a replace (remove lead → add new lead) sends one final set
   * of pushes instead of a promote-then-demote pair. Carers assigned in the same
   * change (`newlyAssignedEmployeeIds`) only get their "New visit assigned — you are
   * Lead/Support" push. See planLeadChangePushes.
   */
  scheduleLeadChangePush(params: {
    scheduledJobId: string;
    previousLeadEmployeeId: string | null;
    newlyAssignedEmployeeIds?: string[];
  }): void {
    if (!this.carerPush) return;
    const existing = this.pendingLeadPushes.get(params.scheduledJobId);
    if (existing) clearTimeout(existing.timer);
    const previousLeadEmployeeId = existing
      ? existing.previousLeadEmployeeId
      : params.previousLeadEmployeeId;
    const newlyAssignedEmployeeIds = new Set([
      ...(existing?.newlyAssignedEmployeeIds ?? []),
      ...(params.newlyAssignedEmployeeIds ?? []),
    ]);
    const timer = setTimeout(() => {
      this.pendingLeadPushes.delete(params.scheduledJobId);
      void this.sendLeadChangePush(
        params.scheduledJobId,
        previousLeadEmployeeId,
        newlyAssignedEmployeeIds,
      );
    }, LEAD_CHANGE_PUSH_DELAY_MS);
    timer.unref?.();
    this.pendingLeadPushes.set(params.scheduledJobId, {
      timer,
      previousLeadEmployeeId,
      newlyAssignedEmployeeIds,
    });
  }

  /** Remember carers assigned while a lead-change push is pending (they already got VISIT_ASSIGN). */
  noteAssignedDuringLeadChange(scheduledJobId: string, employeeId: string): void {
    this.pendingLeadPushes.get(scheduledJobId)?.newlyAssignedEmployeeIds.add(employeeId);
  }

  private async sendLeadChangePush(
    scheduledJobId: string,
    previousLeadEmployeeId: string | null,
    newlyAssignedEmployeeIds: Set<string>,
  ): Promise<void> {
    if (!this.carerPush || !previousLeadEmployeeId) return;
    try {
      const job = await this.prisma.scheduledJob.findFirst({
        where: { id: scheduledJobId, deletedAt: null },
        select: {
          jobName: true,
          serviceUserId: true,
          requiredCarers: true,
          allocations: {
            where: {
              deletedAt: null,
              isActive: true,
              status: { in: ACTIVE_ALLOCATION_STATUSES },
            },
            select: {
              id: true,
              employeeId: true,
              status: true,
              isLeadCarer: true,
              allocatedAt: true,
            },
          },
        },
      });
      if (!job) return;
      const currentLead = resolveLeadEmployeeId(job.requiredCarers, job.allocations);
      const plan = planLeadChangePushes({
        previousLeadEmployeeId,
        currentLeadEmployeeId: currentLead,
        activeEmployeeIds: job.allocations.map((a) => a.employeeId),
        newlyAssignedEmployeeIds,
      });
      this.logger.debug(
        `Lead change push job=${scheduledJobId} previousLead=${previousLeadEmployeeId} currentLead=${currentLead ?? '-'} newLeadPush=${plan.newLeadEmployeeId ?? '-'} inform=[${plan.informEmployeeIds.join(',')}]`,
      );

      if (plan.newLeadEmployeeId) {
        this.carerPush.notify({
          employeeIds: [plan.newLeadEmployeeId],
          kind: CarerVisitPushKind.VISIT_CHANGE,
          template: 'LEAD_NOW',
          scheduledJobId,
          serviceUserId: job.serviceUserId,
        });
      }
      if (plan.informEmployeeIds.length && currentLead) {
        const leadName = await this.employeeName(currentLead);
        this.carerPush.notify({
          employeeIds: plan.informEmployeeIds,
          kind: CarerVisitPushKind.VISIT_CHANGE,
          template: 'LEAD_CHANGED',
          leadName,
          scheduledJobId,
          serviceUserId: job.serviceUserId,
        });
      }
    } catch (err) {
      this.logger.warn(`Lead change push failed for job ${scheduledJobId}: ${(err as Error).message}`);
    }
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

  private async managerUserIds(): Promise<string[]> {
    const roles = await this.prisma.role.findMany({
      where: { systemKey: { in: [SYSTEM_ROLE.ADMIN, SYSTEM_ROLE.MANAGER, SYSTEM_ROLE.STAFF_ALLOCATION] }, deletedAt: null },
      select: { id: true },
    });
    if (!roles.length) return [];
    const links = await this.prisma.userRole.findMany({
      where: { roleId: { in: roles.map((r) => r.id) } },
      select: { userId: true },
    });
    return [...new Set(links.map((l) => l.userId))];
  }

  async notifyAllocated(params: {
    employeeId: string;
    scheduledJobId: string;
    jobName: string;
    serviceUserId: string;
    scheduledStartDateTime?: Date;
    scheduledEndDateTime?: Date;
    /** Multi-carer visits only: the carer's role, added to the push text. */
    role?: 'lead' | 'support' | null;
  }): Promise<void> {
    // One channel per carer: the Care app push; the bell copy only when the push could not reach them.
    const report = await this.carerPush?.notifySafe({
      employeeIds: [params.employeeId],
      kind: CarerVisitPushKind.VISIT_ASSIGN,
      template: 'ASSIGNED',
      role: params.role ?? null,
      scheduledJobId: params.scheduledJobId,
      serviceUserId: params.serviceUserId,
    });
    if (report && report.sent > 0) return;
    if (!this.notifications) return;
    try {
      const userId = await this.userIdForEmployee(params.employeeId);
      if (userId) {
        const label = await this.visitLabel(params.serviceUserId, params.scheduledStartDateTime);
        await this.notifications.notifyUsers({
          recipientUserIds: [userId],
          type: NotificationType.SYSTEM_MESSAGE,
          title: 'New visit',
          message: `You have been put on the visit to ${label}.`,
          module: NotificationModule.SCHEDULING,
          recordType: 'ScheduledJob',
          recordId: params.scheduledJobId,
          metadata: {
            serviceUserId: params.serviceUserId,
            employeeId: params.employeeId,
            scheduledStartDateTime: params.scheduledStartDateTime?.toISOString() ?? null,
            scheduledEndDateTime: params.scheduledEndDateTime?.toISOString() ?? null,
          },
        });
      }
    } catch (err) {
      this.logger.warn(`Allocation notify employee failed: ${(err as Error).message}`);
    }
  }

  /** "Harry Max on 28/09/2026 at 07:00": client and time, never the internal slot name. */
  private async visitLabel(serviceUserId?: string | null, start?: Date | null): Promise<string> {
    const su = serviceUserId
      ? await this.prisma.serviceUser.findFirst({
          where: { id: serviceUserId },
          select: { firstName: true, lastName: true, preferredName: true },
        })
      : null;
    const name = su ? clientDisplayName(su) : 'the client';
    if (!start) return name;
    const display = await loadNotificationDisplay(this.prisma);
    return `${name} on ${formatNotificationDateTime(start, display)}`;
  }

  private async employeeName(employeeId: string): Promise<string> {
    const pd = await this.prisma.employeePersonalDetail.findFirst({
      where: { employeeId },
      select: { firstName: true, lastName: true },
    });
    return pd ? `${pd.firstName} ${pd.lastName}`.trim() : 'A carer';
  }

  /**
   * The allocation was confirmed, changed or the carer taken off: the managers' "needs confirmation"
   * alert for that carer on that visit is resolved. Never throws.
   */
  async allocationSettled(scheduledJobId: string, employeeId: string, reason: string, byUserId?: string): Promise<void> {
    if (!this.notifications) return;
    try {
      const open = await this.prisma.notification.findMany({
        where: {
          subjectType: 'ScheduledJob',
          subjectId: scheduledJobId,
          kind: SCHEDULE_ALLOCATION_CONFIRMATION_KIND,
          resolvedAt: null,
          metadata: { path: ['employeeId'], equals: employeeId },
        },
        select: { id: true },
      });
      if (open.length) await this.notifications.resolve({ ids: open.map((n) => n.id), reason, resolvedById: byUserId });
    } catch (err) {
      this.logger.warn(`Allocation confirmation resolve failed: ${(err as Error).message}`);
    }
  }

  /**
   * Single office alert for an allocation that has warnings (Admin / Manager /
   * Staff Allocation). Carries carer, visit time and the warning list.
   */
  async notifyRequiresConfirmation(params: {
    scheduledJobId: string;
    jobName: string;
    employeeId: string;
    serviceUserId?: string;
    scheduledStartDateTime?: Date | null;
    warningMessages?: string[];
    /** The office user who made the allocation (not alerted about their own action). */
    allocatedById?: string | null;
  }): Promise<void> {
    if (!this.notifications) return;
    try {
      const su = params.serviceUserId
        ? await this.prisma.serviceUser.findFirst({
            where: { id: params.serviceUserId },
            select: { firstName: true, lastName: true, preferredName: true, locationId: true },
          })
        : null;
      // Managers of the visit's branch; the person who made the allocation is not alerted about it.
      const managers = this.visitAlerts
        ? await this.visitAlerts.officeRecipients({
            locationId: su?.locationId ?? null,
            roleKeys: [SYSTEM_ROLE.SUPER_ADMIN, SYSTEM_ROLE.ADMIN, SYSTEM_ROLE.BRANCH_ADMIN, SYSTEM_ROLE.MANAGER, SYSTEM_ROLE.STAFF_ALLOCATION, SYSTEM_ROLE.MASTER_STAFF_ALLOCATION],
            excludeUserIds: [params.allocatedById],
          })
        : await this.managerUserIds();
      if (!managers.length) return;
      const display = await loadNotificationDisplay(this.prisma);
      const warnings = (params.warningMessages ?? []).map((w) => w.trim().replace(/\.+$/, '')).filter(Boolean);
      await this.notifications.notifyUsers({
        recipientUserIds: managers,
        type: NotificationType.SCHEDULE_UNALLOCATED_VISIT,
        title: `Allocation needs confirmation${su ? ` — ${clientDisplayName(su)}` : ''}`,
        message: `${await this.employeeName(params.employeeId)} was put on the visit${
          params.scheduledStartDateTime ? ` on ${formatNotificationDateTime(params.scheduledStartDateTime, display)}` : ''
        }. Confirm or change it in the rota.${warnings.length ? ` Warnings: ${warnings.join('; ')}.` : ''}`,
        module: NotificationModule.SCHEDULING,
        severity: NotificationSeverity.WARNING,
        recordType: 'ScheduledJob',
        recordId: params.scheduledJobId,
        kind: SCHEDULE_ALLOCATION_CONFIRMATION_KIND,
        subject: { type: 'ScheduledJob', id: params.scheduledJobId },
        dedupeKey: `allocation-confirmation:${params.scheduledJobId}:${params.employeeId}`,
        createdById: params.allocatedById ?? undefined,
        metadata: { employeeId: params.employeeId, scheduledJobId: params.scheduledJobId, href: `/scheduling/visits/${params.scheduledJobId}` },
      });
    } catch (err) {
      this.logger.warn(`Allocation notify manager failed: ${(err as Error).message}`);
    }
  }
}
