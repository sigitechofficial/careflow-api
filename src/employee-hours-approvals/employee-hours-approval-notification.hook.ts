import { Injectable, Logger, Optional } from '@nestjs/common';
import { NotificationModule, NotificationSeverity, NotificationType } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';


/** A request waiting for an approver (resolved on every decision path, NTF-010/036). */
const HOURS_REQUEST_KIND = 'hours.request';
@Injectable()
export class EmployeeHoursApprovalNotificationHook {
  private readonly logger = new Logger(EmployeeHoursApprovalNotificationHook.name);

  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly notifications?: NotificationsService,
  ) {}

  private async approverUserIds(): Promise<string[]> {
    const perm = await this.prisma.permission.findFirst({
      where: { key: 'hours_approvals.manage', deletedAt: null, isActive: true },
      select: { id: true },
    });
    if (!perm) return [];
    const roleLinks = await this.prisma.rolePermission.findMany({
      where: { permissionId: perm.id, role: { deletedAt: null } },
      select: { roleId: true },
    });
    if (!roleLinks.length) return [];
    const userRoles = await this.prisma.userRole.findMany({
      where: {
        roleId: { in: roleLinks.map((r) => r.roleId) },
        user: { deletedAt: null, isActive: true },
      },
      select: { userId: true },
    });
    return [...new Set(userRoles.map((ur) => ur.userId))];
  }

  async notifyPendingCreated(params: {
    approvalId: string;
    employeeId: string;
    serviceUserId: string;
    visitPlanId: string;
    extraHours: number;
    projectedWeeklyHours: number;
    contractedWeeklyHours: number;
    requestedById?: string;
  }): Promise<void> {
    if (!this.notifications) return;
    try {
      const recipientUserIds = await this.approverUserIds();
      if (!recipientUserIds.length) return;

      const [employee, serviceUser] = await Promise.all([
        this.prisma.employee.findFirst({
          where: { id: params.employeeId },
          select: { personalDetail: { select: { firstName: true, lastName: true } } },
        }),
        this.prisma.serviceUser.findFirst({
          where: { id: params.serviceUserId },
          select: { firstName: true, lastName: true },
        }),
      ]);
      const employeeName =
        `${employee?.personalDetail?.firstName ?? ''} ${employee?.personalDetail?.lastName ?? ''}`.trim() ||
        'A carer';
      const serviceUserName =
        `${serviceUser?.firstName ?? ''} ${serviceUser?.lastName ?? ''}`.trim() || 'a service user';

      await this.notifications.notifyUsers({
        recipientUserIds,
        type: NotificationType.SYSTEM_MESSAGE,
        title: `Over contract by ${params.extraHours}h a week — ${employeeName}`,
        message: `Would work about ${params.projectedWeeklyHours}h a week with ${serviceUserName}'s visit plan (contracted ${params.contractedWeeklyHours}h). Approve or reject it in Hours approvals.`,
        module: NotificationModule.SERVICE_USER,
        kind: HOURS_REQUEST_KIND,
        severity: NotificationSeverity.WARNING,
        recordType: 'EmployeeHoursApproval',
        recordId: params.approvalId,
        metadata: {
          href: '/hours-approvals',
          approvalId: params.approvalId,
          employeeId: params.employeeId,
          serviceUserId: params.serviceUserId,
          visitPlanId: params.visitPlanId,
          extraHours: params.extraHours,
          projectedWeeklyHours: params.projectedWeeklyHours,
          contractedWeeklyHours: params.contractedWeeklyHours,
        },
        createdById: params.requestedById,
      });
    } catch (err) {
      this.logger.warn(`Hours approval notify failed: ${(err as Error).message}`);
    }
  }

  /** Tell approvers extra weekly hours for a carer are waiting for them (Settings → Dom Rules). */
  async notifyExtraHoursRequested(params: {
    approvalId: string;
    employeeId: string;
    extraHours: number;
    periodLabel: string;
    requestedById?: string;
  }): Promise<void> {
    if (!this.notifications) return;
    try {
      const recipientUserIds = await this.approverUserIds();
      if (!recipientUserIds.length) return;
      const employee = await this.prisma.employee.findFirst({
        where: { id: params.employeeId },
        select: { personalDetail: { select: { firstName: true, lastName: true } } },
      });
      const employeeName =
        `${employee?.personalDetail?.firstName ?? ''} ${employee?.personalDetail?.lastName ?? ''}`.trim() ||
        'A carer';
      await this.notifications.notifyUsers({
        recipientUserIds,
        type: NotificationType.SYSTEM_MESSAGE,
        title: `Extra hours to approve — ${employeeName}`,
        message: `${params.extraHours}h a week extra (${params.periodLabel}). Approve or reject it in Hours approvals.`,
        module: NotificationModule.EMPLOYEE,
        kind: HOURS_REQUEST_KIND,
        severity: NotificationSeverity.WARNING,
        recordType: 'EmployeeHoursApproval',
        recordId: params.approvalId,
        metadata: { href: '/hours-approvals', approvalId: params.approvalId, employeeId: params.employeeId },
        createdById: params.requestedById,
      });
    } catch (err) {
      this.logger.warn(`Extra hours notify failed: ${(err as Error).message}`);
    }
  }

  /** Tell approvers a carer's contracted weekly hours change is waiting for them. */
  async notifyContractedChangeRequested(params: {
    approvalId: string;
    employeeId: string;
    previousContractedWeeklyHours: number | null;
    requestedContractedWeeklyHours: number;
    rotaVisitsToUnassign: number;
    requestedById?: string;
  }): Promise<void> {
    if (!this.notifications) return;
    try {
      const recipientUserIds = await this.approverUserIds();
      if (!recipientUserIds.length) return;
      const employee = await this.prisma.employee.findFirst({
        where: { id: params.employeeId },
        select: { personalDetail: { select: { firstName: true, lastName: true } } },
      });
      const employeeName =
        `${employee?.personalDetail?.firstName ?? ''} ${employee?.personalDetail?.lastName ?? ''}`.trim() ||
        'A carer';
      const from = params.previousContractedWeeklyHours;
      const unassignText =
        params.rotaVisitsToUnassign > 0
          ? ` If approved, ${params.rotaVisitsToUnassign} upcoming visit${params.rotaVisitsToUnassign === 1 ? '' : 's'} over the new limit will be unassigned.`
          : '';
      await this.notifications.notifyUsers({
        recipientUserIds,
        type: NotificationType.SYSTEM_MESSAGE,
        title: `Contracted hours change — ${employeeName}`,
        message: `${from == null ? `Contracted hours to be set to ${params.requestedContractedWeeklyHours}h a week` : `Contracted hours from ${from}h to ${params.requestedContractedWeeklyHours}h a week`}.${unassignText} Approve or reject it in Hours approvals.`,
        module: NotificationModule.EMPLOYEE,
        kind: HOURS_REQUEST_KIND,
        severity: NotificationSeverity.WARNING,
        recordType: 'EmployeeHoursApproval',
        recordId: params.approvalId,
        metadata: {
          href: '/hours-approvals',
          approvalId: params.approvalId,
          employeeId: params.employeeId,
          previousContractedWeeklyHours: params.previousContractedWeeklyHours,
          requestedContractedWeeklyHours: params.requestedContractedWeeklyHours,
        },
        createdById: params.requestedById,
      });
    } catch (err) {
      this.logger.warn(`Contracted hours request notify failed: ${(err as Error).message}`);
    }
  }

  async notifyServiceUserHoursChangeRequested(params: {
    approvalId: string;
    serviceUserId: string;
    previousWeeklyHours: number | null;
    requestedWeeklyHours: number;
    requestedById?: string;
  }): Promise<void> {
    if (!this.notifications) return;
    try {
      const recipientUserIds = await this.approverUserIds();
      if (!recipientUserIds.length) return;
      const su = await this.prisma.serviceUser.findFirst({
        where: { id: params.serviceUserId },
        select: { firstName: true, lastName: true },
      });
      const suName = `${su?.firstName ?? ''} ${su?.lastName ?? ''}`.trim() || 'A service user';
      const from = params.previousWeeklyHours;
      await this.notifications.notifyUsers({
        recipientUserIds,
        type: NotificationType.SYSTEM_MESSAGE,
        title: `Weekly hours change — ${suName}`,
        message: `${from == null ? `Weekly hours to be set to ${params.requestedWeeklyHours}h` : `Weekly hours from ${from}h to ${params.requestedWeeklyHours}h`}. Approve or reject it in Hours approvals.`,
        module: NotificationModule.SERVICE_USER,
        kind: HOURS_REQUEST_KIND,
        severity: NotificationSeverity.WARNING,
        recordType: 'EmployeeHoursApproval',
        recordId: params.approvalId,
        metadata: {
          href: '/hours-approvals',
          approvalId: params.approvalId,
          serviceUserId: params.serviceUserId,
          previousWeeklyHours: params.previousWeeklyHours,
          requestedWeeklyHours: params.requestedWeeklyHours,
        },
        createdById: params.requestedById,
      });
    } catch (err) {
      this.logger.warn(`Service user hours request notify failed: ${(err as Error).message}`);
    }
  }

  async notifyDraftPlanRequested(params: {
    approvalId: string;
    serviceUserId: string;
    /** "week of 30/11/2026 has 42h of 25h", already in the organisation's format. */
    weekHoursLabel: string;
    requestedById?: string;
  }): Promise<void> {
    if (!this.notifications) return;
    try {
      const recipientUserIds = await this.approverUserIds();
      if (!recipientUserIds.length) return;
      const su = await this.prisma.serviceUser.findFirst({
        where: { id: params.serviceUserId },
        select: { firstName: true, lastName: true },
      });
      const suName = `${su?.firstName ?? ''} ${su?.lastName ?? ''}`.trim() || 'A service user';
      await this.notifications.notifyUsers({
        recipientUserIds,
        type: NotificationType.SYSTEM_MESSAGE,
        title: `Draft visit plan over weekly hours — ${suName}`,
        message: `The draft visit plan's ${params.weekHoursLabel}. It can't be activated until approved. Approve or reject it in Hours approvals.`,
        module: NotificationModule.SERVICE_USER,
        kind: HOURS_REQUEST_KIND,
        severity: NotificationSeverity.WARNING,
        recordType: 'EmployeeHoursApproval',
        recordId: params.approvalId,
        metadata: { href: '/hours-approvals', approvalId: params.approvalId, serviceUserId: params.serviceUserId },
        createdById: params.requestedById,
      });
    } catch (err) {
      this.logger.warn(`Draft plan request notify failed: ${(err as Error).message}`);
    }
  }

  async notifyExtraVisitRequested(params: {
    approvalId: string;
    serviceUserId: string;
    /** "Wed 11/11/2026 14:00–16:00", already in the organisation's format. */
    visitLabel: string;
    weekHoursLabel: string;
    requestedById?: string;
    /** What waits: "extra visit" (default), "visit plan visit", "special visit", "longer extra visit"… */
    kindLabel?: string;
  }): Promise<void> {
    if (!this.notifications) return;
    try {
      const recipientUserIds = await this.approverUserIds();
      if (!recipientUserIds.length) return;
      const su = await this.prisma.serviceUser.findFirst({
        where: { id: params.serviceUserId },
        select: { firstName: true, lastName: true },
      });
      const suName = `${su?.firstName ?? ''} ${su?.lastName ?? ''}`.trim() || 'A service user';
      const kind = params.kindLabel ?? 'extra visit';
      await this.notifications.notifyUsers({
        recipientUserIds,
        type: NotificationType.SYSTEM_MESSAGE,
        title: `${kind.charAt(0).toUpperCase()}${kind.slice(1)} over weekly hours — ${suName}`,
        message: `The ${kind} on ${params.visitLabel} takes the week to ${params.weekHoursLabel}. Approve or reject it in Hours approvals.`,
        module: NotificationModule.SERVICE_USER,
        kind: HOURS_REQUEST_KIND,
        severity: NotificationSeverity.WARNING,
        recordType: 'EmployeeHoursApproval',
        recordId: params.approvalId,
        metadata: { href: '/hours-approvals', approvalId: params.approvalId, serviceUserId: params.serviceUserId },
        createdById: params.requestedById,
      });
    } catch (err) {
      this.logger.warn(`Extra visit request notify failed: ${(err as Error).message}`);
    }
  }

  /** Tell approvers a rota visit is waiting: the carer would go over their contracted weekly hours. */
  async notifyRotaVisitRequested(params: {
    approvalId: string;
    employeeId: string;
    serviceUserId: string | null;
    /** "11/11/2026 14:00–16:00", already in the organisation's format. */
    visitLabel: string;
    projectedWeeklyHours: number;
    contractedWeeklyHours: number;
    requestedById?: string;
    /** An edit of a visit the carer may already be on: its current times ("10:00–11:00"). */
    heldEditFrom?: string;
  }): Promise<void> {
    if (!this.notifications) return;
    try {
      const recipientUserIds = await this.approverUserIds();
      if (!recipientUserIds.length) return;
      const [employee, su] = await Promise.all([
        this.prisma.employee.findFirst({
          where: { id: params.employeeId },
          select: { personalDetail: { select: { firstName: true, lastName: true } } },
        }),
        params.serviceUserId
          ? this.prisma.serviceUser.findFirst({
              where: { id: params.serviceUserId },
              select: { firstName: true, lastName: true },
            })
          : Promise.resolve(null),
      ]);
      const employeeName =
        `${employee?.personalDetail?.firstName ?? ''} ${employee?.personalDetail?.lastName ?? ''}`.trim() ||
        'A carer';
      const suName = su ? `${su.firstName ?? ''} ${su.lastName ?? ''}`.trim() : '';
      await this.notifications.notifyUsers({
        recipientUserIds,
        type: NotificationType.SYSTEM_MESSAGE,
        title: `Visit over weekly hours — ${employeeName}`,
        message: params.heldEditFrom
          ? `${employeeName}: extra visit${suName ? ` with ${suName}` : ''} changed from ${params.heldEditFrom} to ${params.visitLabel} takes the week to ${params.projectedWeeklyHours}h (contracted ${params.contractedWeeklyHours}h). The visit keeps its current time and carers until approved. Open Hours Approvals to approve or reject.`
          : `${employeeName}: visit${suName ? ` with ${suName}` : ''} on ${params.visitLabel} takes the week to ${params.projectedWeeklyHours}h (contracted ${params.contractedWeeklyHours}h). The carer is not on it until approved. Open Hours Approvals to approve or reject.`,
        module: NotificationModule.SERVICE_USER,
        kind: HOURS_REQUEST_KIND,
        severity: NotificationSeverity.WARNING,
        recordType: 'EmployeeHoursApproval',
        recordId: params.approvalId,
        metadata: { href: '/hours-approvals', approvalId: params.approvalId, employeeId: params.employeeId },
        createdById: params.requestedById,
      });
    } catch (err) {
      this.logger.warn(`Rota visit request notify failed: ${(err as Error).message}`);
    }
  }

  /** Tell managers which carer requests were approved automatically (back within the weekly hours). */
  async notifyAutoApproved(params: {
    approved: Array<{ approvalId: string; label: string }>;
    requestedById?: string;
  }): Promise<void> {
    if (!this.notifications || !params.approved.length) return;
    // The "waiting for approval" notices for these requests are answered.
    await this.resolveWaiting(
      params.approved.map((a) => a.approvalId),
      'Approved automatically: back within the weekly hours',
    );
    try {
      const recipientUserIds = await this.approverUserIds();
      if (!recipientUserIds.length) return;
      const n = params.approved.length;
      const shown = params.approved.slice(0, 5).map((a) => a.label);
      await this.notifications.notifyUsers({
        recipientUserIds,
        type: NotificationType.SYSTEM_MESSAGE,
        title: n === 1 ? 'Hours request approved automatically' : `${n} hours requests approved automatically`,
        kind: 'hours.auto_approved',
        message:
          `${n === 1 ? 'The carer is' : 'The carers are'} back within their weekly hours, so ${n === 1 ? 'this request was' : 'these requests were'} approved and put on the visit: ` +
          `${shown.join('; ')}${n > shown.length ? ` and ${n - shown.length} more` : ''}. See Hours Approvals → Approved.`,
        module: NotificationModule.SERVICE_USER,
        severity: NotificationSeverity.INFO,
        recordType: 'EmployeeHoursApproval',
        recordId: params.approved[0]!.approvalId,
        metadata: { href: '/hours-approvals', approvalIds: params.approved.map((a) => a.approvalId) },
        createdById: params.requestedById,
      });
    } catch (err) {
      this.logger.warn(`Auto-approved notify failed: ${(err as Error).message}`);
    }
  }

  /**
   * Over care reviews raised by the weekly check (Workforce › Over care reviews): managers who can
   * decide hours approvals are asked to review them. Nothing is cancelled until they do.
   */
  async notifyOverCareReviewsRaised(params: {
    overWeekLabel: string;
    rows: Array<{ label: string }>;
  }): Promise<void> {
    if (!this.notifications || !params.rows.length) return;
    try {
      const recipientUserIds = await this.approverUserIds();
      if (!recipientUserIds.length) return;
      const n = params.rows.length;
      const shown = params.rows.slice(0, 5).map((r) => r.label);
      await this.notifications.notifyUsers({
        recipientUserIds,
        type: NotificationType.SYSTEM_MESSAGE,
        title: `Over care to review (${n} service user${n === 1 ? '' : 's'})`,
        kind: 'hours.over_care',
        message:
          `Care given over the weekly hours in the week of ${params.overWeekLabel}: ` +
          `${shown.join('; ')}${n > shown.length ? ` and ${n - shown.length} more` : ''}. ` +
          'Nothing has been cancelled. Review it in Workforce → Over care reviews.',
        module: NotificationModule.SERVICE_USER,
        severity: NotificationSeverity.WARNING,
        metadata: { href: '/over-care-reviews?tab=pending' },
      });
    } catch (err) {
      this.logger.warn(`Over care review notify failed: ${(err as Error).message}`);
    }
  }

  /** Requests approved by the person who sent them: the "waiting for you" notifications are resolved. */
  async dismissWaiting(approvalIds: string[], sentBefore: Date): Promise<void> {
    await this.resolveWaiting(approvalIds, 'Approved by the person who asked', sentBefore);
  }

  /**
   * A request was decided: every approver's "waiting for approval" notice about it is resolved (not
   * left saying "approve or reject" next to the decision). Never throws.
   */
  private async resolveWaiting(approvalIds: string[], reason: string, sentBefore = new Date(), resolvedById?: string): Promise<void> {
    if (!this.notifications || !approvalIds.length) return;
    try {
      await this.notifications.resolve({
        recordType: 'EmployeeHoursApproval',
        recordIds: approvalIds,
        createdBefore: sentBefore,
        reason,
        resolvedById,
      });
    } catch (err) {
      this.logger.warn(`Hours request notification resolve failed: ${(err as Error).message}`);
    }
  }

  /** Tell the person who sent a request that a manager approved or rejected it. */
  async notifyRequesterDecided(params: {
    approvalId: string;
    requestedById: string | null;
    decidedById: string;
    approved: boolean;
    title: string;
    message: string;
    href?: string;
  }): Promise<void> {
    // Every decision path ends here, so this is where the approvers' "waiting" notices are answered.
    await this.resolveWaiting([params.approvalId], params.approved ? 'Approved' : 'Rejected', new Date(), params.decidedById);
    if (!this.notifications || !params.requestedById || params.requestedById === params.decidedById) return;
    try {
      await this.notifications.notifyUsers({
        recipientUserIds: [params.requestedById],
        type: NotificationType.SYSTEM_MESSAGE,
        title: params.title,
        message: params.message,
        kind: 'hours.decision',
        module: NotificationModule.SERVICE_USER,
        severity: params.approved ? NotificationSeverity.INFO : NotificationSeverity.WARNING,
        recordType: 'EmployeeHoursApproval',
        recordId: params.approvalId,
        metadata: { href: params.href ?? '/hours-approvals', approvalId: params.approvalId },
        createdById: params.decidedById,
      });
    } catch (err) {
      this.logger.warn(`Hours request decision notify failed: ${(err as Error).message}`);
    }
  }
}
