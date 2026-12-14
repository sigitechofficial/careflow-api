import { Injectable, Logger, Optional } from '@nestjs/common';
import {
  LearningAssignmentStatus,
  LearningCertificateStatus,
  LearningNotificationEventType,
  NotificationModule,
  NotificationSeverity,
  NotificationType,
} from '@prisma/client';
import { NotificationsService, type NotifyUsersParams } from '../notifications/notifications.service';
import { learningKind } from '../notifications/notification-kinds';

/** A later learning notice answers these earlier ones for the same record. */
const LEARNING_SUPERSEDES: Record<string, string[]> = {
  OVERDUE: ['DUE_SOON'],
  CERTIFICATE_EXPIRED: ['CERTIFICATE_EXPIRING'],
  CERTIFICATE_EXPIRED_MANAGER: ['CERTIFICATE_EXPIRING_MANAGER'],
  COMPLETED_LATE: ['DUE_SOON', 'OVERDUE', 'OVERDUE_MANAGER', 'CARER_LATE_REASON'],
};
const LEARNING_SUPERSEDE_REASON: Record<string, string> = {
  OVERDUE: 'Now overdue',
  CERTIFICATE_EXPIRED: 'Now expired',
  CERTIFICATE_EXPIRED_MANAGER: 'Now expired',
  COMPLETED_LATE: 'Course completed (late)',
};
import { PrismaService } from '../prisma/prisma.service';
import {
  formatNotificationDate,
  loadNotificationDisplay,
} from '../common/utils/notification-display.util';

/** Manager copy of the expiry warning (kept apart from the carer's CERTIFICATE_EXPIRING). */
const MANAGER_EXPIRING_EVENT = 'CERTIFICATE_EXPIRING_MANAGER';
const MANAGER_EXPIRED_EVENT = 'CERTIFICATE_EXPIRED_MANAGER';

@Injectable()
export class LearningNotificationHook {
  private readonly logger = new Logger(LearningNotificationHook.name);

  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly notifications?: NotificationsService,
  ) {}

  async resolveUserIdsForEmployees(employeeIds: string[]): Promise<string[]> {
    if (employeeIds.length === 0) return [];
    const accounts = await this.prisma.employeePortalAccount.findMany({
      where: { employeeId: { in: employeeIds }, deletedAt: null, isEnabled: true },
      select: { email: true },
    });
    if (accounts.length === 0) return [];
    const emails = accounts.map((a) => a.email);
    const users = await this.prisma.user.findMany({
      // U-1: the office login matches the app account email in any case.
      where: {
        email: { in: emails, mode: 'insensitive' },
        deletedAt: null,
        isActive: true,
      },
      select: { id: true },
    });
    return users.map((u) => u.id);
  }

  /**
   * Every learning notice goes through here (NTF-028): it gets a kind, the assignment or certificate
   * as its subject, a link, and a de-duplication key per record and event, so a nightly re-run never
   * repeats an open notice ("due soon" used to arrive every day). A later stage resolves the earlier
   * one: overdue replaces due soon, expired replaces expiring, completed late answers overdue.
   */
  private async send(p: Omit<NotifyUsersParams, 'kind' | 'subject' | 'dedupeKey'>) {
    if (!this.notifications) return;
    const meta = (p.metadata ?? {}) as Record<string, unknown>;
    const eventType = typeof meta.eventType === 'string' ? meta.eventType : 'OTHER';
    const forManagers = typeof meta.employeeId === 'string' || /MANAGER|COMPLETED_LATE|LATE_REASON|AWAITING_OUTCOME/.test(eventType);
    const isCertificate = p.recordType === 'LearningCertificate';
    const href = forManagers
      ? isCertificate ? '/learning/certificates' : '/learning/assignments'
      : '/learning';
    const sent = await this.notifications.notifyUsers({
      ...p,
      kind: learningKind(eventType),
      subject: p.recordType && p.recordId ? { type: p.recordType, id: p.recordId } : undefined,
      dedupeKey: p.recordId ? `learning:${p.recordId}:${eventType}` : undefined,
      metadata: { ...meta, href },
    });
    const replaces = LEARNING_SUPERSEDES[eventType];
    if (sent.id && !sent.deduped && replaces?.length && p.recordType && p.recordId) {
      await this.notifications.resolve({
        subjectType: p.recordType,
        subjectId: p.recordId,
        kinds: replaces.map(learningKind),
        reason: LEARNING_SUPERSEDE_REASON[eventType] ?? 'Updated',
      });
    }
  }

  /** The course was completed or passed: its due, overdue and outcome notices are answered. */
  async assignmentSettled(assignmentId: string, reason: string): Promise<void> {
    if (!this.notifications) return;
    await this.notifications
      .resolve({
        subjectType: 'LearningAssignment',
        subjectId: assignmentId,
        kinds: ['DUE_SOON', 'OVERDUE', 'OVERDUE_MANAGER', 'CARER_LATE_REASON', 'AWAITING_OUTCOME'].map(learningKind),
        reason,
      })
      .catch((e) => this.logger.warn(`Learning notice resolve failed for ${assignmentId}: ${String(e)}`));
  }

  /**
   * Nightly safety net: open learning notices whose record moved on through a path that did not
   * resolve them (completed elsewhere, assignment removed, certificate renewed).
   */
  async reconcileOpen(limit = 500): Promise<number> {
    if (!this.notifications) return 0;
    const open = await this.prisma.notification.findMany({
      where: { resolvedAt: null, kind: { startsWith: 'learning.' } },
      select: { id: true, subjectType: true, subjectId: true },
      take: limit,
    });
    let resolved = 0;
    const done = new Set<LearningAssignmentStatus>([LearningAssignmentStatus.COMPLETED, LearningAssignmentStatus.PASSED]);
    for (const n of open) {
      if (!n.subjectId) continue;
      let reason: string | null = null;
      if (n.subjectType === 'LearningAssignment') {
        const a = await this.prisma.learningAssignment.findUnique({ where: { id: n.subjectId }, select: { status: true } });
        if (!a) reason = 'The assignment was removed';
        else if (done.has(a.status)) reason = 'Course completed';
      } else if (n.subjectType === 'LearningCertificate') {
        const c = await this.prisma.learningCertificate.findUnique({
          where: { id: n.subjectId },
          select: { employeeId: true, courseId: true, issuedAt: true },
        });
        if (!c) reason = 'The certificate was removed';
        else {
          const newer = await this.prisma.learningCertificate.findFirst({
            where: {
              employeeId: c.employeeId,
              courseId: c.courseId,
              status: LearningCertificateStatus.ACTIVE,
              issuedAt: { gt: c.issuedAt },
            },
            select: { id: true },
          });
          if (newer) reason = 'Renewed: a new certificate was issued';
        }
      }
      if (reason) resolved += await this.notifications.resolve({ ids: [n.id], reason });
    }
    return resolved;
  }

  async notifyAssignmentCreated(params: {
    employeeIds: string[];
    courseTitle: string;
    assignmentId: string;
    dueAt?: Date | null;
  }) {
    if (!this.notifications) return;
    const recipientUserIds = await this.resolveUserIdsForEmployees(params.employeeIds);
    if (recipientUserIds.length === 0) return;

    const display = params.dueAt ? await loadNotificationDisplay(this.prisma) : null;
    await this.send({
      recipientUserIds,
      type: NotificationType.SYSTEM_MESSAGE,
      module: NotificationModule.SYSTEM,
      severity: NotificationSeverity.INFO,
      title: 'New learning assignment',
      message: `You have been assigned "${params.courseTitle}"${
        params.dueAt && display ? `, due ${formatNotificationDate(params.dueAt, display)}` : ''
      }.`,
      recordType: 'LearningAssignment',
      recordId: params.assignmentId,
      metadata: { eventType: LearningNotificationEventType.ASSIGNMENT_CREATED },
    });
  }

  async notifyDueOrOverdue(params: {
    employeeId: string;
    courseTitle: string;
    assignmentId: string;
    eventType: 'DUE_SOON' | 'OVERDUE';
    dueAt?: Date | null;
  }) {
    if (!this.notifications) return;
    const recipientUserIds = await this.resolveUserIdsForEmployees([params.employeeId]);
    if (recipientUserIds.length === 0) return;

    const overdue = params.eventType === 'OVERDUE';
    await this.send({
      recipientUserIds,
      type: NotificationType.SYSTEM_MESSAGE,
      module: NotificationModule.SYSTEM,
      severity: overdue ? NotificationSeverity.WARNING : NotificationSeverity.INFO,
      title: overdue ? `Training overdue: ${params.courseTitle}` : `Training due soon: ${params.courseTitle}`,
      message: params.dueAt
        ? `${overdue ? 'It was due' : 'It is due'} ${formatNotificationDate(params.dueAt, await loadNotificationDisplay(this.prisma))}. Open Learning to finish it.`
        : `Open Learning to finish it.`,
      recordType: 'LearningAssignment',
      recordId: params.assignmentId,
      metadata: { eventType: params.eventType },
    });
  }

  async notifyCertificateExpiring(params: {
    employeeId: string;
    certificateNumber: string;
    certificateId: string;
    expiresAt: Date;
    courseTitle?: string;
  }) {
    if (!this.notifications) return;
    // Once per certificate (18 Nov 2026): the nightly job used to send this every night.
    if (await this.certificateNotified(params.certificateId, LearningNotificationEventType.CERTIFICATE_EXPIRING)) return;
    const recipientUserIds = await this.resolveUserIdsForEmployees([params.employeeId]);
    if (recipientUserIds.length === 0) return;

    const display = await loadNotificationDisplay(this.prisma);
    await this.send({
      recipientUserIds,
      type: NotificationType.COMPLIANCE_EXPIRING,
      module: NotificationModule.EMPLOYEE_COMPLIANCE,
      severity: NotificationSeverity.WARNING,
      title: `Certificate expiring: ${params.courseTitle ?? 'training'}`,
      message: `Your certificate expires on ${formatNotificationDate(params.expiresAt, display)}. Book or retake the course before then.`,
      recordType: 'LearningCertificate',
      recordId: params.certificateId,
      metadata: { eventType: LearningNotificationEventType.CERTIFICATE_EXPIRING },
    });
  }

  /**
   * Training managers for the carer's branch (trainingManagerUserIds), once per certificate,
   * when it enters the expiry warning window (18 Nov 2026, user decision).
   */
  async notifyManagersCertificateExpiring(params: {
    employeeId: string;
    certificateId: string;
    certificateNumber: string;
    courseTitle: string;
    expiresAt: Date;
  }) {
    if (!this.notifications) return;
    if (await this.certificateNotified(params.certificateId, MANAGER_EXPIRING_EVENT)) return;
    const recipientUserIds = await this.trainingManagerUserIds(params.employeeId);
    if (!recipientUserIds.length) return;
    const display = await loadNotificationDisplay(this.prisma);
    const name = await this.employeeName(params.employeeId);
    await this.send({
      recipientUserIds,
      type: NotificationType.COMPLIANCE_EXPIRING,
      module: NotificationModule.EMPLOYEE_COMPLIANCE,
      severity: NotificationSeverity.WARNING,
      title: 'Carer certificate expiring',
      message: `${name}'s "${params.courseTitle}" certificate expires on ${formatNotificationDate(params.expiresAt, display)}.`,
      recordType: 'LearningCertificate',
      recordId: params.certificateId,
      metadata: { eventType: MANAGER_EXPIRING_EVENT, employeeId: params.employeeId },
    });
  }

  /** A course became overdue (18 Nov 2026, user decision): tell the carer's training managers. */
  async notifyManagersOverdue(params: {
    employeeId: string;
    assignmentId: string;
    courseTitle: string;
    dueAt: Date | null;
  }) {
    if (!this.notifications) return;
    const recipientUserIds = await this.trainingManagerUserIds(params.employeeId);
    if (!recipientUserIds.length) return;
    const display = await loadNotificationDisplay(this.prisma);
    const name = await this.employeeName(params.employeeId);
    const due = params.dueAt ? ` (due ${formatNotificationDate(params.dueAt, display)})` : '';
    await this.send({
      recipientUserIds,
      type: NotificationType.SYSTEM_MESSAGE,
      module: NotificationModule.SYSTEM,
      severity: NotificationSeverity.WARNING,
      title: 'Carer training overdue',
      message: `${name} has not finished "${params.courseTitle}"${due}.`,
      recordType: 'LearningAssignment',
      recordId: params.assignmentId,
      metadata: { eventType: 'OVERDUE_MANAGER', employeeId: params.employeeId },
    });
  }

  /** A certificate has expired (18 Nov 2026, user decision): tell the carer's training managers. */
  async notifyManagersCertificateExpired(params: {
    employeeId: string;
    certificateId: string;
    certificateNumber: string;
    courseTitle: string;
  }) {
    if (!this.notifications) return;
    if (await this.certificateNotified(params.certificateId, MANAGER_EXPIRED_EVENT)) return;
    const recipientUserIds = await this.trainingManagerUserIds(params.employeeId);
    if (!recipientUserIds.length) return;
    const name = await this.employeeName(params.employeeId);
    await this.send({
      recipientUserIds,
      type: NotificationType.COMPLIANCE_EXPIRED,
      module: NotificationModule.EMPLOYEE_COMPLIANCE,
      severity: NotificationSeverity.WARNING,
      title: 'Carer certificate expired',
      message: `${name}'s "${params.courseTitle}" certificate has expired.`,
      recordType: 'LearningCertificate',
      recordId: params.certificateId,
      metadata: { eventType: MANAGER_EXPIRED_EVENT, employeeId: params.employeeId },
    });
  }

  /** A notification of this kind was already sent for this certificate. */
  private async certificateNotified(certificateId: string, eventType: string): Promise<boolean> {
    const row = await this.prisma.notification.findFirst({
      where: {
        recordType: 'LearningCertificate',
        recordId: certificateId,
        metadata: { path: ['eventType'], equals: eventType },
      },
      select: { id: true },
    });
    return !!row;
  }

  async notifyCertificateExpired(params: {
    employeeId: string;
    certificateNumber: string;
    certificateId: string;
    courseTitle?: string;
  }) {
    if (!this.notifications) return;
    const recipientUserIds = await this.resolveUserIdsForEmployees([params.employeeId]);
    if (recipientUserIds.length === 0) return;

    await this.send({
      recipientUserIds,
      type: NotificationType.COMPLIANCE_EXPIRED,
      module: NotificationModule.EMPLOYEE_COMPLIANCE,
      severity: NotificationSeverity.WARNING,
      title: `Certificate expired: ${params.courseTitle ?? 'training'}`,
      message: 'Retake the course to renew it.',
      recordType: 'LearningCertificate',
      recordId: params.certificateId,
      metadata: { eventType: LearningNotificationEventType.CERTIFICATE_EXPIRED },
    });
  }

  /**
   * Users who manage training for this carer: holders of learning.assignments.manage linked to the
   * carer's branch; everyone with the permission when nobody is linked to that branch (16 Nov 2026).
   */
  async trainingManagerUserIds(employeeId: string): Promise<string[]> {
    const perm = await this.prisma.permission.findFirst({
      where: { key: 'learning.assignments.manage', deletedAt: null, isActive: true },
      select: { id: true },
    });
    if (!perm) return [];
    const roleLinks = await this.prisma.rolePermission.findMany({
      where: { permissionId: perm.id, role: { deletedAt: null } },
      select: { roleId: true },
    });
    if (!roleLinks.length) return [];
    const holders = await this.prisma.userRole.findMany({
      where: {
        roleId: { in: roleLinks.map((r) => r.roleId) },
        user: { deletedAt: null, isActive: true },
      },
      select: { userId: true },
    });
    const all = [...new Set(holders.map((h) => h.userId))];
    if (!all.length) return [];
    const jobs = await this.prisma.employeeEmployment.findMany({
      where: { employeeId, isActive: true },
      select: { locationId: true, baseLocationId: true },
    });
    const branches = [
      ...new Set(jobs.flatMap((j) => [j.locationId, j.baseLocationId]).filter((x): x is string => !!x)),
    ];
    if (!branches.length) return all;
    const linked = await this.prisma.userLocation.findMany({
      where: { userId: { in: all }, locationId: { in: branches } },
      select: { userId: true },
    });
    const branchManagers = [...new Set(linked.map((l) => l.userId))];
    return branchManagers.length ? branchManagers : all;
  }

  private async employeeName(employeeId: string): Promise<string> {
    const p = await this.prisma.employeePersonalDetail.findFirst({
      where: { employeeId },
      select: { firstName: true, lastName: true },
    });
    return `${p?.firstName ?? ''} ${p?.lastName ?? ''}`.trim() || 'A carer';
  }

  /** A course was finished after its due date. */
  async notifyCompletedLate(params: {
    assignmentId: string;
    employeeId: string;
    courseTitle: string;
    dueAt: Date;
    completedAt: Date;
  }) {
    if (!this.notifications) return;
    const recipientUserIds = await this.trainingManagerUserIds(params.employeeId);
    if (!recipientUserIds.length) return;
    const display = await loadNotificationDisplay(this.prisma);
    const name = await this.employeeName(params.employeeId);
    await this.send({
      recipientUserIds,
      type: NotificationType.SYSTEM_MESSAGE,
      module: NotificationModule.SYSTEM,
      severity: NotificationSeverity.WARNING,
      title: 'Training completed late',
      message: `${name} completed "${params.courseTitle}" late (due ${formatNotificationDate(params.dueAt, display)}, completed ${formatNotificationDate(params.completedAt, display)}).`,
      recordType: 'LearningAssignment',
      recordId: params.assignmentId,
      metadata: { eventType: 'COMPLETED_LATE' },
    });
  }

  /** The carer said in the app why an overdue course is late. */
  async notifyCarerLateReason(params: {
    assignmentId: string;
    employeeId: string;
    courseTitle: string;
    reason: string;
  }) {
    if (!this.notifications) return;
    const recipientUserIds = await this.trainingManagerUserIds(params.employeeId);
    if (!recipientUserIds.length) return;
    const name = await this.employeeName(params.employeeId);
    await this.send({
      recipientUserIds,
      type: NotificationType.SYSTEM_MESSAGE,
      module: NotificationModule.SYSTEM,
      severity: NotificationSeverity.INFO,
      title: 'Reason for overdue training',
      message: `${name} says "${params.courseTitle}" is late: ${params.reason}`,
      recordType: 'LearningAssignment',
      recordId: params.assignmentId,
      metadata: { eventType: 'CARER_LATE_REASON' },
    });
  }

  /** Face to face / workplace course: the carer has done everything, the manager must decide. */
  async notifyAwaitingOutcome(params: {
    assignmentId: string;
    employeeId: string;
    courseTitle: string;
  }) {
    if (!this.notifications) return;
    const recipientUserIds = await this.trainingManagerUserIds(params.employeeId);
    if (!recipientUserIds.length) return;
    const name = await this.employeeName(params.employeeId);
    await this.send({
      recipientUserIds,
      type: NotificationType.SYSTEM_MESSAGE,
      module: NotificationModule.SYSTEM,
      severity: NotificationSeverity.INFO,
      title: 'Training outcome needed',
      message: `${name} has finished "${params.courseTitle}". Record whether they passed.`,
      recordType: 'LearningAssignment',
      recordId: params.assignmentId,
      metadata: { eventType: 'AWAITING_OUTCOME' },
    });
  }

  async isLearningModuleActive(): Promise<boolean> {
    const profile = await this.prisma.companyProfile.findFirst({
      select: { activeModules: true },
    });
    return profile?.activeModules?.includes('Learning') ?? false;
  }

  logSkipped(reason: string) {
    this.logger.debug(`Learning job skipped: ${reason}`);
  }

  activeAssignmentStatuses(): LearningAssignmentStatus[] {
    return [
      LearningAssignmentStatus.ASSIGNED,
      LearningAssignmentStatus.NOT_STARTED,
      LearningAssignmentStatus.IN_PROGRESS,
      LearningAssignmentStatus.AWAITING_ASSESSMENT,
      LearningAssignmentStatus.AWAITING_APPROVAL,
      LearningAssignmentStatus.OVERDUE,
    ];
  }

  expiredCertificateStatuses(): LearningCertificateStatus[] {
    return [LearningCertificateStatus.ACTIVE];
  }
}
