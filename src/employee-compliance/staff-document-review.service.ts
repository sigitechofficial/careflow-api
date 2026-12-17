import { Injectable, Logger, Optional } from '@nestjs/common';
import { NotificationModule, NotificationSeverity, NotificationType, Prisma } from '@prisma/client';
import { CarePolicyService } from '../care-policies/care-policy.service';
import {
  DEFAULT_STAFF_DOCUMENT_REVIEW_DAYS,
  DEFAULT_STAFF_DOCUMENT_REVIEW_TASKS,
  STAFF_DOCUMENT_REVIEW_DAYS_KEY,
  STAFF_DOCUMENT_REVIEW_TASKS_KEY,
} from '../care-policies/care-policy.catalog';
import { SYSTEM_ROLE, isSuperAdmin } from '../common/auth/system-roles';
import type { RequestUser } from '../common/decorators/current-user.decorator';
import { OrgScopeService } from '../common/org-scope/org-scope.service';
import { addDaysToOperationalIso, operationalTodayIso } from '../common/utils/operational-day.util';
import { FcmPushService } from '../notifications/fcm-push.service';
import { STAFF_DOCUMENT_REVIEW_KIND } from '../notifications/notification-kinds';
import { NotificationsService } from '../notifications/notifications.service';
import { ORGANISATION_GENERAL_SETTINGS_ID } from '../organisation-general-settings/organisation-general-settings.constants';
import { OrganisationGeneralSettingsService } from '../organisation-general-settings/organisation-general-settings.service';
import { PrismaService } from '../prisma/prisma.service';
import { UsersService } from '../users/users.service';
import {
  isUnderNewEmployeeRule,
  mayApproveNewEmployeeItem,
  NEW_EMPLOYEE_COMPLIANCE_SELECT,
  parseNewEmployeeComplianceRule,
  type NewEmployeeComplianceRule,
} from './new-employee-compliance';
import {
  awaitsApproval,
  closeTasksWith,
  hasUncheckedCarerFile,
  STAFF_DOCUMENT_APPROVE_PERMISSION,
  STAFF_DOCUMENT_REVIEW_TASK_SOURCE,
} from './staff-document-review.util';

const SUBJECT = 'EmployeeCompliance';
/** Administration › Message delivery switch for the carer's result. */
export const DOCUMENT_DECISION_PUSH_KIND = 'document-decisions';

const reviewInclude = {
  complianceType: true,
  requirement: true,
  documents: { where: { deletedAt: null } },
  employee: {
    select: {
      createdAt: true,
      deletedAt: true,
      isActive: true,
      personalDetail: { select: { firstName: true, lastName: true } },
      employment: {
        select: {
          locationId: true,
          baseLocationId: true,
          accessAllZones: true,
          floorLocations: { select: { locationId: true } },
        },
      },
    },
  },
} satisfies Prisma.EmployeeComplianceInclude;

type ReviewRow = Prisma.EmployeeComplianceGetPayload<{ include: typeof reviewInclude }>;
type OpenTask = {
  id: string;
  roleId: string;
  locationId: string | null;
  title: string;
  description: string | null;
  createdAt: Date;
};
type ApproverRole = { id: string; systemKey: string | null };
type Context = { tasksOn: boolean; dueDate: Date; roles: ApproverRole[]; rule: NewEmployeeComplianceRule };

const openTaskWhere: Prisma.RoleTaskWhereInput = {
  sourceType: STAFF_DOCUMENT_REVIEW_TASK_SOURCE,
  status: { in: ['OPEN', 'IN_PROGRESS'] },
};
const openTaskSelect = {
  id: true,
  sourceId: true,
  roleId: true,
  locationId: true,
  title: true,
  description: true,
  createdAt: true,
} as const;
const noticeKey = (complianceId: string) => `staff-document-review:${complianceId}`;
const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Still waiting, on the record of someone who works here? */
function isWaiting(row: ReviewRow | null): row is ReviewRow {
  return Boolean(row && !row.deletedAt && !row.employee.deletedAt && row.employee.isActive && awaitsApproval(row));
}

/**
 * Staff documents waiting for approval: who is told, whose task it is, and when both go away.
 *
 * Everything is worked out from the compliance item itself, so one call after any change puts notices and tasks right,
 * and the catch-up in the office reminders job repairs anything missed (a role given the permission, a carer moved to
 * another branch, documents already waiting when this was switched on). The catch-up never sends notices.
 */
@Injectable()
export class StaffDocumentReviewService {
  private readonly logger = new Logger(StaffDocumentReviewService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly orgSettings: OrganisationGeneralSettingsService,
    private readonly users: UsersService,
    private readonly orgScope: OrgScopeService,
    @Optional() private readonly carePolicies?: CarePolicyService,
    @Optional() private readonly notifications?: NotificationsService,
    @Optional() private readonly push?: FcmPushService,
  ) {}

  /**
   * After a change to a compliance item. `notify` when a file arrived or the item started waiting. Never fails the
   * caller: the upload or decision is already saved, and the catch-up puts the tasks right.
   */
  async sync(complianceId: string, opts: { notify?: boolean; actorId?: string | null } = {}): Promise<void> {
    try {
      const context = await this.context();
      const row = await this.syncTasks(complianceId, context);
      if (!isWaiting(row)) await this.clearNotice(complianceId, row);
      else if (opts.notify) await this.notifyApprovers(row, context, opts.actorId ?? null);
    } catch (e) {
      this.logger.warn(`Staff document approval ${complianceId} not updated: ${messageOf(e)}`);
    }
  }

  /** Who already has an open "needs your approval" notice for this carer's document of this type. */
  async approversTold(employeeId: string, complianceTypeId: string): Promise<string[]> {
    const items = await this.prisma.employeeCompliance.findMany({
      where: { employeeId, complianceTypeId, deletedAt: null },
      select: { id: true },
    });
    if (!items.length) return [];
    const notices = await this.prisma.notification.findMany({
      where: { dedupeKey: { in: items.map((i) => noticeKey(i.id)) }, resolvedAt: null },
      select: { recipients: { select: { userId: true } } },
    });
    return [...new Set(notices.flatMap((n) => n.recipients.map((r) => r.userId)))];
  }

  /** Every waiting document has its tasks, and nothing else does. No notices: people are told when a file arrives. */
  async catchUp(): Promise<{ waiting: number; updated: number }> {
    const [context, candidates, open, notices] = await Promise.all([
      this.context(),
      this.prisma.employeeCompliance.findMany({
        where: {
          deletedAt: null,
          isNoLongerRequired: false,
          employee: { deletedAt: null, isActive: true },
          OR: [
            { submittedAt: { not: null }, verifiedAt: null, rejectedAt: null },
            { documents: { some: { deletedAt: null, uploadedById: null } } },
          ],
        },
        include: reviewInclude,
      }),
      this.prisma.roleTask.findMany({ where: openTaskWhere, select: openTaskSelect }),
      // A notice can outlive its item too (the carer left, say), also where tasks are switched off.
      this.prisma.notification.findMany({
        where: { kind: STAFF_DOCUMENT_REVIEW_KIND, subjectType: SUBJECT, resolvedAt: null },
        select: { subjectId: true },
      }),
    ]);
    const told = notices.map((n) => n.subjectId).filter((id): id is string => !!id);
    const waiting = new Map(candidates.filter(isWaiting).map((r) => [r.id, r]));
    const openBySource = new Map<string, OpenTask[]>();
    for (const t of open) {
      if (t.sourceId) openBySource.set(t.sourceId, [...(openBySource.get(t.sourceId) ?? []), t]);
    }
    const toSync = [...new Set([...waiting.keys(), ...openBySource.keys(), ...told])].filter((id) => {
      const row = waiting.get(id);
      if (!row) return true;
      const { create, update, cancel } = this.changes(row, openBySource.get(id) ?? [], context);
      return create.length + update.length + cancel.length > 0;
    });
    let updated = 0;
    for (const id of toSync) {
      try {
        const row = await this.syncTasks(id, context);
        if (!isWaiting(row)) await this.clearNotice(id, row);
        updated++;
      } catch (e) {
        this.logger.warn(`Staff document approval ${id} not caught up: ${messageOf(e)}`);
      }
    }
    return { waiting: waiting.size, updated };
  }

  /** Tell the carer what was decided about a file they sent from the app. Never fails the caller. */
  async tellCarer(
    item: { id: string; employeeId: string; complianceType: { name: string } | null },
    decision: { approved: true } | { approved: false; reason: string },
  ): Promise<void> {
    if (!this.push) return;
    const name = item.complianceType?.name ?? 'document';
    const reason = decision.approved ? '' : decision.reason.trim().replace(/[.\s]+$/, '');
    try {
      await this.push.sendToEmployees(
        [item.employeeId],
        {
          title: decision.approved ? `${name} approved` : `${name} not accepted`,
          body: decision.approved
            ? `The office checked and approved the ${name} you sent.`
            : `The office could not accept the ${name} you sent${reason ? `: ${reason}` : ''}. Please send a new one from Documents.`,
          data: {
            type: decision.approved ? 'COMPLIANCE_APPROVED' : 'COMPLIANCE_REJECTED',
            employeeComplianceId: item.id,
          },
        },
        DOCUMENT_DECISION_PUSH_KIND,
      );
    } catch (e) {
      this.logger.warn(`Document decision for ${item.id} not sent to the Care app: ${messageOf(e)}`);
    }
  }

  // ───────────────────────────── tasks ─────────────────────────────

  private async context(): Promise<Context> {
    const [tasks, days, timeZone, settings, roles] = await Promise.all([
      this.carePolicies?.value<string | null>(STAFF_DOCUMENT_REVIEW_TASKS_KEY),
      this.carePolicies?.value<number | null>(STAFF_DOCUMENT_REVIEW_DAYS_KEY),
      this.orgSettings.getOperationalTimezone(),
      this.prisma.organisationGeneralSettings.findUnique({
        where: { id: ORGANISATION_GENERAL_SETTINGS_ID },
        select: NEW_EMPLOYEE_COMPLIANCE_SELECT,
      }),
      this.prisma.role.findMany({
        where: {
          deletedAt: null,
          isActive: true,
          OR: [
            { systemKey: SYSTEM_ROLE.SUPER_ADMIN },
            { rolePermissions: { some: { permission: { key: STAFF_DOCUMENT_APPROVE_PERMISSION, deletedAt: null } } } },
          ],
        },
        select: { id: true, systemKey: true },
      }),
    ]);
    const due = addDaysToOperationalIso(
      operationalTodayIso(new Date(), timeZone),
      days ?? DEFAULT_STAFF_DOCUMENT_REVIEW_DAYS,
    );
    return {
      tasksOn: (tasks ?? DEFAULT_STAFF_DOCUMENT_REVIEW_TASKS) === 'ON',
      dueDate: new Date(`${due}T00:00:00.000Z`),
      roles,
      rule: parseNewEmployeeComplianceRule(settings),
    };
  }

  /** Puts one item's tasks right, one caller at a time, from the item as it is now. Returns it. */
  private async syncTasks(complianceId: string, context: Context): Promise<ReviewRow | null> {
    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${noticeKey(complianceId)}))`;
      const row = await tx.employeeCompliance.findUnique({ where: { id: complianceId }, include: reviewInclude });
      const open = await tx.roleTask.findMany({
        where: { ...openTaskWhere, sourceId: complianceId },
        select: openTaskSelect,
      });
      if (!isWaiting(row)) {
        for (const t of open) {
          await tx.roleTask.update({ where: { id: t.id }, data: closeTasksWith(row, t.createdAt) });
        }
        return row;
      }
      const wanted = this.taskText(row);
      const { create, update, cancel } = this.changes(row, open, context);
      for (const role of create) {
        await tx.roleTask.create({
          data: {
            sourceType: STAFF_DOCUMENT_REVIEW_TASK_SOURCE,
            sourceId: complianceId,
            roleId: role.id,
            dueDate: context.dueDate,
            link: this.href(row),
            ...wanted,
          },
        });
      }
      // The due date stays: a second file does not give more time.
      for (const t of update) await tx.roleTask.update({ where: { id: t.id }, data: wanted });
      if (cancel.length) {
        await tx.roleTask.updateMany({
          where: { id: { in: cancel.map((t) => t.id) } },
          data: { status: 'CANCELLED', note: 'No longer a task for this role' },
        });
      }
      return row;
    });
  }

  /** What a waiting item's open tasks need: roles without one, tasks out of date, tasks of roles that no longer approve. */
  private changes(row: ReviewRow, open: OpenTask[], context: Context) {
    const roles = context.tasksOn ? this.approverRoles(row, context) : [];
    const wanted = this.taskText(row);
    const roleIds = new Set(roles.map((r) => r.id));
    return {
      create: roles.filter((r) => !open.some((t) => t.roleId === r.id)),
      update: open.filter(
        (t) =>
          roleIds.has(t.roleId) &&
          (t.title !== wanted.title || t.description !== wanted.description || t.locationId !== wanted.locationId),
      ),
      cancel: open.filter((t) => !roleIds.has(t.roleId)),
    };
  }

  private taskText(row: ReviewRow) {
    const newFileOnDecidedItem = Boolean(row.verifiedAt || row.rejectedAt) && hasUncheckedCarerFile(row);
    return {
      title: `Approve ${this.typeName(row)} for ${this.carerName(row)}`,
      description: newFileOnDecidedItem
        ? 'The carer sent a new file for an item decided before. Check it, change the dates if needed, then approve or reject it.'
        : 'Check the document, then approve or reject it.',
      locationId: this.branchOf(row),
    };
  }

  private approverRoles(row: ReviewRow, context: Context): ApproverRole[] {
    if (!isUnderNewEmployeeRule(context.rule, row.employee.createdAt)) return context.roles;
    return context.roles.filter((r) =>
      mayApproveNewEmployeeItem(context.rule, { roleKeys: r.systemKey ? [r.systemKey] : [] }),
    );
  }

  // ───────────────────────────── notices ─────────────────────────────

  private async notifyApprovers(row: ReviewRow, context: Context, actorId: string | null): Promise<void> {
    if (!this.notifications) return;
    const recipientUserIds = (await this.approvers(row, context)).filter((id) => id !== actorId);
    if (!recipientUserIds.length) return;
    const name = this.carerName(row);
    const type = this.typeName(row);
    await this.notifications.notifyUsers({
      recipientUserIds,
      type: NotificationType.SYSTEM_MESSAGE,
      module: NotificationModule.EMPLOYEE,
      severity: NotificationSeverity.WARNING,
      kind: STAFF_DOCUMENT_REVIEW_KIND,
      title: hasUncheckedCarerFile(row)
        ? `${name} uploaded ${type}: needs your approval`
        : `${type} for ${name} needs your approval`,
      message: 'Open it to approve or reject the document.',
      recordType: SUBJECT,
      recordId: row.id,
      subject: { type: SUBJECT, id: row.id },
      // One open notice per document: another file before it is decided refreshes it.
      dedupeKey: noticeKey(row.id),
      refreshOpen: true,
      metadata: { employeeId: row.employeeId, href: this.href(row) },
    });
  }

  /** People who may approve this item and can open this carer's record. */
  private async approvers(row: ReviewRow, context: Context): Promise<string[]> {
    const holders = await this.prisma.userRole.findMany({
      where: { roleId: { in: context.roles.map((r) => r.id) }, user: { deletedAt: null, isActive: true } },
      select: { userId: true },
      distinct: ['userId'],
    });
    const underRule = isUnderNewEmployeeRule(context.rule, row.employee.createdAt);
    const branch = this.branchOf(row);
    const out: string[] = [];
    for (const { userId } of holders) {
      const person = (await this.users.getAuthContext(userId)) as RequestUser | null;
      if (!person || !(isSuperAdmin(person) || person.permissions.includes(STAFF_DOCUMENT_APPROVE_PERMISSION))) continue;
      if (underRule && !mayApproveNewEmployeeItem(context.rule, person)) continue;
      const branches = person.assignedLocationIds ?? null;
      if (branches && branch && !branches.includes(branch)) continue;
      const canOpen = await this.orgScope
        .assertEmployeeInScope(this.orgScope.fromRequestUser(person), row.employeeId)
        .then(() => true)
        .catch(() => false);
      if (canOpen) out.push(userId);
    }
    return out;
  }

  private async clearNotice(complianceId: string, row: ReviewRow | null): Promise<void> {
    if (!this.notifications) return;
    const rejected = Boolean(row?.rejectedAt);
    const approved = Boolean(row?.verifiedAt) && !rejected;
    await this.notifications.resolve({
      subjectType: SUBJECT,
      subjectId: complianceId,
      kinds: [STAFF_DOCUMENT_REVIEW_KIND],
      reason: rejected ? 'Rejected' : approved ? 'Approved' : 'No longer needs approval',
      resolvedById: (rejected ? row?.rejectedById : approved ? row?.verifiedById : null) ?? undefined,
    });
  }

  // ───────────────────────────── words ─────────────────────────────

  /** The carer's own branch; none for someone with no branch yet or who works in every zone. */
  private branchOf(row: ReviewRow): string | null {
    const e = row.employee.employment;
    if (!e || e.accessAllZones) return null;
    return e.locationId ?? e.baseLocationId ?? e.floorLocations[0]?.locationId ?? null;
  }

  private carerName(row: ReviewRow): string {
    const p = row.employee.personalDetail;
    return [p?.firstName, p?.lastName].filter(Boolean).join(' ').trim() || 'A carer';
  }

  private typeName(row: ReviewRow): string {
    return row.complianceType?.name ?? 'document';
  }

  private href(row: ReviewRow): string {
    return `/employee/${row.employeeId}/edit?tab=employment-compliance`;
  }
}
