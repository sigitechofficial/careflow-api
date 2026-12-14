import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { randomUUID } from 'crypto';
import {
  NotificationModule,
  NotificationSeverity,
  NotificationType,
  Prisma,
  ScheduledJobStatus,
  VisitReconciliationStatus,
} from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { AuditLogsService } from '../audit-logs/audit-logs.service';
import { AuditModule } from '../audit-logs/enums/audit-module.enum';
import { AuditAction } from '../audit-logs/enums/audit-action.enum';
import type { RequestUser } from '../common/decorators/current-user.decorator';
import type { RequestAuditMeta } from '../common/utils/request-audit-meta.util';
import { isSuperAdmin } from '../common/auth/system-roles';
import { OrganisationGeneralSettingsService } from '../organisation-general-settings/organisation-general-settings.service';
import {
  VISIT_RESET_OVERRIDE_PERMISSION,
  VISIT_RESET_REASON_MIN_LENGTH,
  visitCorrectionBlocks,
  type VisitResetPolicy,
} from '../organisation-general-settings/visit-reset-settings.util';
import { NotificationsService } from '../notifications/notifications.service';
import { resolveManagerUserIds } from '../notifications/resolve-manager-recipients';
import { VisitTimelineService } from '../employee-app/visit-timeline.service';
import { isEmarMedicationPromptTask } from '../visit-tasks/visit-task-emar-prompt.sync';
import { catalogueFeedsBodyMap, resolveTaskObsLink } from '../employee-app/visit-task-obs-link.util';
import {
  applyVisitTaskResetMetadata,
  parseVisitTaskAssignmentKey,
  taskCompletionHasDeliveryToReset,
} from './visit-task-reset.util';

type Db = Prisma.TransactionClient | PrismaService;

/** Never overridable: the task is closed, has nothing to reset, or a clinical record hangs on it. */
export type TaskResetHoldCode =
  | 'CANCELLED'
  | 'NOTHING_TO_RESET'
  | 'RECONCILIATION_LOCKED'
  | 'MEDICATION_RECORDED'
  | 'OBSERVATION_RECORDED'
  | 'BODY_MAP_RECORDED';

const HOLD_LABEL: Record<TaskResetHoldCode, string> = {
  CANCELLED: 'The visit is cancelled or called off. Reinstate it first.',
  NOTHING_TO_RESET: 'This task has nothing recorded to reset.',
  RECONCILIATION_LOCKED: 'The visit’s pay and charge record is locked. Its tasks cannot be reset.',
  MEDICATION_RECORDED:
    'Medicine given on this visit is recorded on the MAR. A task reset never removes a MAR record (that could lead to a second dose). ' +
    'Correct the MAR entry in Medication › MAR first (the correction is kept with the original), then reset the task.',
  OBSERVATION_RECORDED:
    'An observation recorded from this task is on the person’s record. Correct or remove it in Observations first (that is audited there), then reset the task.',
  BODY_MAP_RECORDED:
    'A body map entry recorded from this task is on the person’s record. Correct it in Body map first, then reset the task.',
};

function hasPermission(user: Pick<RequestUser, 'roleKeys' | 'permissions'>, key: string): boolean {
  return Boolean(isSuperAdmin(user) || user.permissions?.includes(key));
}

function asRecord(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

type Assessment = Awaited<ReturnType<VisitTaskResetService['assess']>>;

/**
 * RP-93: reset one task of a visit so the carer records it again, without destroying evidence.
 *
 * The task's completion and its visit log entries are kept and marked superseded by a VisitDeliveryReset
 * row with scope TASK (who, when, why, any override, what was recorded). Clinical records are never
 * changed by a task reset: while medicine given on the visit is on the MAR, or an observation or body map
 * entry was recorded from the task, the reset is held and staff are sent to that record's own correction
 * flow. Needs scheduling.visit.reset (manager and above) and a reason; the Settings > Dom Care switch and
 * window apply as for a visit reset and can be passed only with scheduling.visit.reset.override and an
 * override reason, audited as a distinct action.
 */
@Injectable()
export class VisitTaskResetService {
  private readonly logger = new Logger(VisitTaskResetService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditLogsService,
    private readonly orgSettings: OrganisationGeneralSettingsService,
    private readonly visitTimeline: VisitTimelineService,
    @Optional() private readonly notifications?: NotificationsService,
  ) {}

  async assess(db: Db, jobId: string, assignmentKey: string, now: Date, policy: VisitResetPolicy) {
    const parsed = parseVisitTaskAssignmentKey(assignmentKey);
    if (!parsed.stampKey || (parsed.kind === 'planned' && !parsed.assignmentId) || (parsed.kind === 'extra' && !parsed.taskCatalogueTaskId)) {
      throw new BadRequestException('Task id is required');
    }
    const job = await db.scheduledJob.findFirst({
      where: { id: jobId, deletedAt: null, isActive: true },
      select: {
        id: true,
        jobName: true,
        status: true,
        serviceUserId: true,
        scheduledStartDateTime: true,
        metadata: true,
        serviceUser: { select: { firstName: true, lastName: true, preferredName: true, locationId: true } },
        visits: { where: { deletedAt: null }, select: { id: true } },
        deliveryResets: {
          where: { scope: 'TASK', taskKey: parsed.stampKey },
          orderBy: { attemptNumber: 'asc' },
          select: { id: true, attemptNumber: true, resetAt: true, reason: true, overrideUsed: true },
        },
      },
    });
    if (!job) throw new NotFoundException('Scheduled job not found');
    const visitIds = job.visits.map((v) => v.id);

    const completion =
      parsed.kind === 'planned'
        ? await db.scheduledVisitTaskCompletion.findFirst({
            where: { supersededByResetId: null, scheduledJobId: jobId, assignmentId: parsed.assignmentId! },
          })
        : await db.scheduledVisitTaskCompletion.findFirst({
            where: { supersededByResetId: null, scheduledJobId: jobId, assignmentId: null, taskCatalogueTaskId: parsed.taskCatalogueTaskId! },
          });

    const catalogueTaskId = completion?.taskCatalogueTaskId ?? parsed.taskCatalogueTaskId;
    const assignment = parsed.assignmentId
      ? await db.serviceUserVisitTaskAssignment.findFirst({
          where: { id: parsed.assignmentId },
          include: { task: { include: { category: { include: { group: true } } } } },
        })
      : null;
    const catalogueTask = assignment
      ? assignment.task
      : catalogueTaskId
        ? await db.taskCatalogueTask.findFirst({ where: { id: catalogueTaskId }, include: { category: { include: { group: true } } } })
        : null;
    if (!catalogueTask) throw new NotFoundException('Visit task not found');

    const flagsJson = asRecord(catalogueTask.flagsJson);
    const taskName = catalogueTask.name;
    const groupCode = catalogueTask.category?.group?.code ?? null;
    const isMarTask = isEmarMedicationPromptTask({ name: taskName, flagsJson });
    const obsLink = resolveTaskObsLink({ name: taskName, groupCode, flagsJson });
    const feedsBodyMap = catalogueFeedsBodyMap(flagsJson) || obsLink?.observationTypeCode === 'BODY_MAP';

    const timelineSourceIds = [parsed.stampKey, parsed.assignmentId, catalogueTaskId].filter((v): v is string => Boolean(v));
    const [timelineEvents, medicationEvents, observations, bodyMaps, lockedReconciliations] = await Promise.all([
      timelineSourceIds.length
        ? db.visitTimelineEvent.findMany({
            where: { supersededByResetId: null, scheduledJobId: jobId, sourceType: 'task', sourceId: { in: timelineSourceIds } },
            select: { id: true },
          })
        : Promise.resolve([] as Array<{ id: string }>),
      isMarTask && visitIds.length
        ? db.medicationAdministrationEvent.findMany({ where: { visitId: { in: visitIds }, deletedAt: null }, select: { id: true } })
        : Promise.resolve([] as Array<{ id: string }>),
      obsLink
        ? db.serviceUserObservation.findMany({
            where: {
              serviceUserId: job.serviceUserId,
              deletedAt: null,
              observationType: { code: obsLink.observationTypeCode },
              payload: { path: ['scheduledJobId'], equals: jobId },
            },
            select: { id: true },
          })
        : Promise.resolve([] as Array<{ id: string }>),
      feedsBodyMap
        ? db.bodyMapRecord.findMany({
            where: { serviceUserId: job.serviceUserId, observationDetails: { path: ['scheduledJobId'], equals: jobId } },
            select: { id: true },
          })
        : Promise.resolve([] as Array<{ id: string }>),
      db.visitReconciliation.count({ where: { scheduledJobId: jobId, supersededByResetId: null, status: VisitReconciliationStatus.LOCKED } }),
    ]);

    const holds = new Set<TaskResetHoldCode>();
    if (job.status === ScheduledJobStatus.CANCELLED || job.status === ScheduledJobStatus.CALLED_OFF) holds.add('CANCELLED');
    if (!completion || !taskCompletionHasDeliveryToReset(completion)) holds.add('NOTHING_TO_RESET');
    if (lockedReconciliations > 0) holds.add('RECONCILIATION_LOCKED');
    if (medicationEvents.length) holds.add('MEDICATION_RECORDED');
    if (observations.length) holds.add('OBSERVATION_RECORDED');
    if (bodyMaps.length) holds.add('BODY_MAP_RECORDED');

    const blocks = visitCorrectionBlocks(policy, job.scheduledStartDateTime, now, 'This task reset');

    return {
      job,
      parsed,
      completion,
      taskName,
      timelineEventIds: timelineEvents.map((r) => r.id),
      holds: [...holds],
      blocks,
      clinical: {
        medicationEventIds: medicationEvents.map((r) => r.id),
        observationIds: observations.map((r) => r.id),
        bodyMapIds: bodyMaps.map((r) => r.id),
      },
    };
  }

  private serviceUserName(a: Assessment): string {
    const su = a.job.serviceUser;
    return su ? su.preferredName?.trim() || `${su.firstName} ${su.lastName}`.trim() : 'this person';
  }

  async preview(user: RequestUser, jobId: string, assignmentKey: string) {
    const policy = await this.orgSettings.getVisitResetPolicy();
    const now = new Date();
    const a = await this.assess(this.prisma, jobId, assignmentKey, now, policy);
    const canOverride = hasPermission(user, VISIT_RESET_OVERRIDE_PERMISSION);
    const requiresOverride = a.blocks.length > 0;
    const supersede = [
      { key: 'taskCompletions', label: 'recorded completion of this task', count: a.completion && a.holds.indexOf('NOTHING_TO_RESET') < 0 ? 1 : 0 },
      { key: 'timelineEvents', label: a.timelineEventIds.length === 1 ? 'visit log entry for this task' : 'visit log entries for this task', count: a.timelineEventIds.length },
    ].filter((r) => r.count > 0);
    return {
      data: {
        scheduledJobId: jobId,
        taskKey: a.parsed.stampKey,
        taskName: a.taskName,
        jobName: a.job.jobName,
        serviceUserName: this.serviceUserName(a),
        plannedStart: a.job.scheduledStartDateTime.toISOString(),
        asOf: now.toISOString(),
        nextAttemptNumber: a.job.deliveryResets.length + 1,
        previousResets: a.job.deliveryResets.map((r) => ({
          id: r.id,
          attemptNumber: r.attemptNumber,
          resetAt: r.resetAt.toISOString(),
          reason: r.reason,
          override: r.overrideUsed,
        })),
        supersede,
        holds: a.holds.map((code) => ({ code, label: HOLD_LABEL[code] })),
        blocks: a.blocks,
        requiresOverride,
        canOverride,
        canReset: a.holds.length === 0 && (!requiresOverride || canOverride),
        reasonMinLength: VISIT_RESET_REASON_MIN_LENGTH,
        setting: policy,
      },
    };
  }

  async reset(
    user: RequestUser,
    jobId: string,
    assignmentKey: string,
    dto: { reason: string; overrideReason?: string },
    meta?: RequestAuditMeta,
  ) {
    const reason = dto.reason?.trim() ?? '';
    if (reason.length < VISIT_RESET_REASON_MIN_LENGTH) {
      throw new BadRequestException(`Give a reason of at least ${VISIT_RESET_REASON_MIN_LENGTH} characters for resetting this task`);
    }
    const overrideReason = dto.overrideReason?.trim() ?? '';
    const policy = await this.orgSettings.getVisitResetPolicy();
    const now = new Date();
    const resetId = randomUUID();

    const result = await this.prisma.$transaction(
      async (tx) => {
        // Hold the visit so a completion or a MAR entry cannot slip in between deciding and resetting.
        await tx.$queryRaw`SELECT "id" FROM "scheduling"."ScheduledJob" WHERE "id" = ${jobId}::uuid FOR UPDATE`;
        const a = await this.assess(tx, jobId, assignmentKey, now, policy);
        if (a.holds.length) {
          throw new BadRequestException({
            code: 'TASK_RESET_NOT_ALLOWED',
            message: a.holds.map((h) => HOLD_LABEL[h]).join(' '),
            holds: a.holds,
          });
        }
        const override = a.blocks.length > 0;
        if (override) {
          const why = a.blocks.map((b) => b.label).join(' ');
          if (!hasPermission(user, VISIT_RESET_OVERRIDE_PERMISSION)) {
            throw new ForbiddenException({
              code: 'TASK_RESET_OVERRIDE_NOT_ALLOWED',
              message: `${why} Only a manager with ${VISIT_RESET_OVERRIDE_PERMISSION} can override.`,
              blocks: a.blocks,
              canOverride: false,
            });
          }
          if (overrideReason.length < VISIT_RESET_REASON_MIN_LENGTH) {
            throw new ForbiddenException({
              code: 'TASK_RESET_OVERRIDE_REASON_REQUIRED',
              message: `${why} As a manager you can still reset it by giving an override reason of at least ${VISIT_RESET_REASON_MIN_LENGTH} characters.`,
              blocks: a.blocks,
              canOverride: true,
            });
          }
        }

        const completion = a.completion!;
        const attemptNumber = a.job.deliveryResets.length + 1;
        const superseded = {
          taskCompletions: { count: 1, ids: [completion.id] },
          timelineEvents: { count: a.timelineEventIds.length, ids: a.timelineEventIds },
        };

        // 1. The reset record (immutable), scope TASK.
        await tx.visitDeliveryReset.create({
          data: {
            id: resetId,
            scheduledJobId: jobId,
            serviceUserId: a.job.serviceUserId,
            scope: 'TASK',
            taskKey: a.parsed.stampKey,
            taskName: a.taskName,
            attemptNumber,
            reason,
            overrideUsed: override,
            overrideReason: override ? overrideReason : null,
            overriddenBlocks: a.blocks.map((b) => b.code),
            priorJobStatus: a.job.status,
            priorSnapshot: { completion } as unknown as Prisma.InputJsonValue,
            superseded: superseded as Prisma.InputJsonValue,
            kept: {} as Prisma.InputJsonValue,
            resetById: user.id,
            resetAt: now,
          },
        });

        // 2. The task's completion and log entries are kept and marked superseded.
        const mark = { supersededByResetId: resetId, supersededAt: now };
        await tx.scheduledVisitTaskCompletion.updateMany({ where: { id: completion.id, supersededByResetId: null }, data: mark });
        if (a.timelineEventIds.length) {
          await tx.visitTimelineEvent.updateMany({ where: { id: { in: a.timelineEventIds }, supersededByResetId: null }, data: mark });
        }

        // 3. The carer app shows the task at its starting state again.
        const metadata = applyVisitTaskResetMetadata(asRecord(a.job.metadata), {
          assignmentId: a.parsed.stampKey,
          resetAt: now.toISOString(),
          reason,
          resetById: user.id,
        });
        await tx.scheduledJob.update({
          where: { id: jobId },
          data: { metadata: metadata as Prisma.InputJsonValue, updatedById: user.id },
        });

        // 4. Audit.
        await this.audit.logAudit({
          tx,
          userId: user.id,
          module: AuditModule.SCHEDULING,
          action: override ? AuditAction.SCHEDULED_JOB_TASK_RESET_BY_OVERRIDE : AuditAction.SCHEDULED_JOB_TASK_RESET,
          recordType: 'ScheduledVisitTaskCompletion',
          recordId: completion.id,
          description: `${override ? 'Visit task reset by override' : 'Visit task reset'}: "${a.taskName}" on "${a.job.jobName}" for ${this.serviceUserName(a)} (attempt ${attemptNumber}); the earlier record is kept and marked superseded`,
          oldValues: { taskKey: a.parsed.stampKey, isCompleted: completion.isCompleted, recordedValue: completion.recordedValue, notes: completion.notes },
          newValues: { superseded: { taskCompletions: 1, timelineEvents: a.timelineEventIds.length } },
          metadata: {
            resetId,
            scheduledJobId: jobId,
            taskKey: a.parsed.stampKey,
            taskName: a.taskName,
            attemptNumber,
            reason,
            override,
            overrideReason: override ? overrideReason : null,
            overriddenBlocks: a.blocks.map((b) => b.code),
            setting: policy,
            supersededIds: { taskCompletions: [completion.id], timelineEvents: a.timelineEventIds },
          },
          ipAddress: meta?.ipAddress,
          userAgent: meta?.userAgent,
        });

        return { a, attemptNumber, override };
      },
      { timeout: 60_000 },
    );

    // Office row in the visit log: the reset, by whom and why.
    await this.visitTimeline.upsertEvent({
      scheduledJobId: jobId,
      scheduledVisitId: result.a.job.visits[0]?.id ?? null,
      eventType: 'task',
      sourceType: 'task',
      sourceId: `office_reset:${result.a.parsed.stampKey}:${now.getTime()}`,
      title: `${result.a.taskName} — reset${result.override ? ' by override' : ''}`,
      detail: `Reason: ${reason}${result.override ? ` · Override: ${overrideReason}` : ''}`,
      tone: 'warning',
      occurredAt: now,
      actorKind: 'office',
      createdByUserId: user.id,
    });
    if (result.override) this.notifyOverride(result.a, resetId, reason, overrideReason, user.id);

    return { resetId, attemptNumber: result.attemptNumber, override: result.override, taskKey: result.a.parsed.stampKey };
  }

  /** A task reset past the setting or the window is a manager decision the branch's managers should see. */
  private notifyOverride(a: Assessment, resetId: string, reason: string, overrideReason: string, actorId: string) {
    if (!this.notifications) return;
    void (async () => {
      try {
        const managers = await resolveManagerUserIds(this.prisma as never, {
          locationId: a.job.serviceUser?.locationId ?? null,
          excludeUserId: actorId,
        });
        if (!managers.length) return;
        await this.notifications!.notifyUsers({
          recipientUserIds: managers,
          type: NotificationType.SYSTEM_MESSAGE,
          title: 'Visit task reset by manager override',
          message: `"${a.taskName}" on "${a.job.jobName}" for ${this.serviceUserName(a)} was reset. The earlier record is kept in the visit history. Reason: ${reason}. Override: ${overrideReason}`.slice(0, 1000),
          module: NotificationModule.SCHEDULING,
          severity: NotificationSeverity.WARNING,
          recordType: 'ScheduledJob',
          recordId: a.job.id,
          metadata: { resetId, taskKey: a.parsed.stampKey, override: true },
        });
      } catch (err) {
        this.logger.warn(`Task reset office notify failed for job ${a.job.id}: ${(err as Error).message}`);
      }
    })();
  }
}
