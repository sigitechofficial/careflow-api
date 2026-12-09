import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  forwardRef,
  Inject,
} from '@nestjs/common';
import {
  NotificationModule,
  NotificationSeverity,
  NotificationType,
  Prisma,
} from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { AuditLogsService } from '../audit-logs/audit-logs.service';
import { AuditAction } from '../audit-logs/enums/audit-action.enum';
import { AuditModule } from '../audit-logs/enums/audit-module.enum';
import { buildPaginationMeta } from '../common/utils/pagination.util';
import type { RequestUser } from '../common/decorators/current-user.decorator';
import { CreateNotificationDto } from './dto/create-notification.dto';
import { NotificationQueryDto } from './dto/notification-query.dto';
import { UpdateNotificationPreferencesDto } from './dto/update-notification-preferences.dto';
import { NotificationsGateway } from './notifications.gateway';
import type { NotificationNewSocketPayload } from './types/notification-event.type';
import { NOTIFICATION_KINDS, notificationKindDef } from './notification-kinds';

/** Every type a user can switch on or off for themselves (the enum, in display order). */
const ALL_NOTIFICATION_TYPES: NotificationType[] = [
  NotificationType.COMPLIANCE_EXPIRING,
  NotificationType.COMPLIANCE_EXPIRED,
  NotificationType.EMPLOYEE_DOCUMENT_UPLOADED,
  NotificationType.EMPLOYEE_STATUS_CHANGED,
  NotificationType.SERVICE_USER_UPDATED,
  NotificationType.CARE_PLAN_REVIEW_DUE,
  NotificationType.MEDICATION_ALERT,
  NotificationType.INCIDENT_REPORTED,
  NotificationType.SCHEDULE_UNALLOCATED_VISIT,
  NotificationType.REPORT_READY,
  NotificationType.SECURITY_ALERT,
  NotificationType.SYSTEM_MESSAGE,
  NotificationType.APPOINTMENT_REMINDER,
  NotificationType.GP_APPOINTMENT_REMINDER,
  NotificationType.HOSPITAL_APPOINTMENT_REMINDER,
  NotificationType.CARE_REVIEW_REMINDER,
  NotificationType.MEDICATION_REVIEW_REMINDER,
  NotificationType.ASSESSMENT_DUE_REMINDER,
  NotificationType.BIRTHDAY_REMINDER,
  NotificationType.HR_APPLICATION_RECEIVED,
  NotificationType.HR_CANDIDATE_SHORTLISTED,
  NotificationType.HR_INTERVIEW_SCHEDULED,
  NotificationType.HR_OFFER_ACCEPTED,
  NotificationType.SUPERVISION_DUE,
  NotificationType.POLICY_ACKNOWLEDGEMENT_DUE,
  NotificationType.POLICY_ACKNOWLEDGEMENT_SUMMARY,
];

export type NotifyUsersParams = {
  recipientUserIds: string[];
  type: NotificationType;
  title: string;
  message: string;
  module: NotificationModule;
  severity?: NotificationSeverity;
  recordType?: string;
  recordId?: string;
  metadata?: unknown;
  createdById?: string;
  expiresAt?: Date;
  /** Kind from the notification kind catalogue; the organisation can switch a kind off. */
  kind?: string;
  /** What the alert is about, shared by every alert on it (the bell groups by it). */
  subject?: { type: string; id: string };
  /** At most one open notification per key: a re-run, retry or second scan sends nothing new. */
  dedupeKey?: string;
  /**
   * With a dedupe key: when an open notification already has it, update its words and show it as new
   * again instead of sending a second one (a running count, e.g. "12 of 40 have answered today").
   */
  refreshOpen?: boolean;
  /**
   * Manual sends (POST /notifications) are strict: an unknown or inactive recipient is an error.
   * System alerts leave out inactive and opted-out users instead of losing the alert for everyone.
   */
  strictRecipients?: boolean;
};

export type NotifyUsersResult = {
  id: string | null;
  recipientCount: number;
  /** An open notification with the same dedupe key already exists: nothing new was sent. */
  deduped?: boolean;
  /** Why nothing was sent. */
  skipped?: 'KIND_DISABLED' | 'NO_RECIPIENTS';
};

/** Which notifications stopped being current, and why. Shown in the bell as "Resolved · reason". */
export type ResolveNotificationsParams = {
  /** Exactly these notifications… */
  ids?: string[];
  /** Match by what the alert is about (e.g. ScheduledJob + id)… */
  subjectType?: string;
  subjectId?: string;
  /** …and/or by the record it was raised for (e.g. EcmException + ids). */
  recordType?: string;
  recordIds?: string[];
  /** Only these kinds (default: every kind that matches). */
  kinds?: string[];
  /** Only notifications created at or before this instant. */
  createdBefore?: Date;
  reason: string;
  resolvedById?: string | null;
};

type NotificationRow = {
  id: string;
  title: string;
  message: string;
  type: NotificationType;
  module: NotificationModule;
  severity: NotificationSeverity;
  recordType: string | null;
  recordId: string | null;
  metadata: Prisma.JsonValue | null;
  createdAt: Date;
  kind: string | null;
  subjectType: string | null;
  subjectId: string | null;
  resolvedAt: Date | null;
  resolvedReason: string | null;
  handledAt: Date | null;
  handledByName: string | null;
  handledAction: string | null;
};

/** SURVEY_RESPONSE_SUBMITTED -> survey.response_submitted (the caller's event type as a kind). */
export function kindFromEventType(eventType: string): string {
  const lower = eventType.toLowerCase();
  const at = lower.indexOf('_');
  return at > 0 ? `${lower.slice(0, at)}.${lower.slice(at + 1)}` : lower;
}

/** Expired notifications are neither listed nor counted. */
function notExpired(): Prisma.NotificationWhereInput {
  return { OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }] };
}

/** A1 / D5: "Handled by …" on a notification, when what it is about was handled. */
function handledFields(n: { handledAt: Date | null; handledByName: string | null; handledAction: string | null }) {
  return {
    handledAt: n.handledAt?.toISOString() ?? null,
    handledByName: n.handledByName ?? null,
    handledAction: n.handledAction ?? null,
  };
}

@Injectable()
export class NotificationsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditLogs: AuditLogsService,
    @Inject(forwardRef(() => NotificationsGateway))
    private readonly gateway: NotificationsGateway,
  ) {}

  private async effectivePreference(
    userId: string,
    type: NotificationType,
  ): Promise<{ inAppEnabled: boolean; soundEnabled: boolean }> {
    const row = await this.prisma.notificationPreference.findUnique({
      where: { userId_type: { userId, type } },
    });
    return {
      inAppEnabled: row?.inAppEnabled ?? true,
      soundEnabled: row?.soundEnabled ?? true,
    };
  }

  /**
   * A user's effective choice for one notification. With a kind, their per-kind choice wins over the
   * coarse per-type one, so muting "unallocated visit" no longer mutes late, missed and safeguarding
   * alerts that share that type. Safety-critical kinds always reach the bell; only sound can be off.
   */
  private async effectiveFor(
    userId: string,
    type: NotificationType,
    kind?: string,
  ): Promise<{ inAppEnabled: boolean; soundEnabled: boolean }> {
    const byType = await this.effectivePreference(userId, type);
    if (!kind) return byType;
    const def = notificationKindDef(kind);
    const row = await this.prisma.notificationKindPreference.findUnique({
      where: { userId_kind: { userId, kind } },
    });
    const safety = Boolean(def?.safetyCritical);
    const inAppEnabled = safety ? true : row ? row.inAppEnabled : byType.inAppEnabled;
    const soundEnabled = inAppEnabled && (row ? row.soundEnabled : safety ? true : byType.soundEnabled);
    return { inAppEnabled, soundEnabled };
  }

  /**
   * Who of these users takes this kind by email or text. Email follows the organisation's setting
   * unless the user opted out; texts are opt-in. Returns user ids.
   */
  async channelRecipients(userIds: string[], kind: string, channel: 'EMAIL' | 'TEXT'): Promise<string[]> {
    const def = notificationKindDef(kind);
    if (!def?.channels?.includes(channel) || !userIds.length) return [];
    const rows = await this.prisma.notificationKindPreference.findMany({
      where: { userId: { in: userIds }, kind },
      select: { userId: true, emailEnabled: true, smsEnabled: true },
    });
    const byUser = new Map(rows.map((r) => [r.userId, r]));
    return userIds.filter((id) => {
      const r = byUser.get(id);
      return channel === 'EMAIL' ? r?.emailEnabled !== false : r?.smsEnabled === true;
    });
  }

  /** Every alert kind with this user's choices (Notification preferences › Alerts). */
  async getMyKindPreferences(userId: string) {
    const [rows, org] = await Promise.all([
      this.prisma.notificationKindPreference.findMany({ where: { userId } }),
      this.prisma.notificationKindSetting.findMany(),
    ]);
    const byKind = new Map(rows.map((r) => [r.kind, r]));
    const orgByKind = new Map(org.map((r) => [r.kind, r.enabled]));
    return NOTIFICATION_KINDS.map((k) => {
      const r = byKind.get(k.key);
      const channels = k.channels ?? [];
      return {
        kind: k.key,
        label: k.label,
        group: k.group,
        description: k.description,
        safetyCritical: k.safetyCritical,
        organisationEnabled: orgByKind.get(k.key) ?? k.defaultEnabled,
        channels,
        inAppEnabled: k.safetyCritical ? true : (r?.inAppEnabled ?? true),
        soundEnabled: r?.soundEnabled ?? true,
        emailEnabled: channels.includes('EMAIL') ? r?.emailEnabled !== false : false,
        smsEnabled: channels.includes('TEXT') ? r?.smsEnabled === true : false,
      };
    });
  }

  async updateMyKindPreferences(
    userId: string,
    rows: Array<{ kind: string; inAppEnabled?: boolean; soundEnabled?: boolean; emailEnabled?: boolean; smsEnabled?: boolean }>,
  ) {
    for (const p of rows) {
      const def = notificationKindDef(p.kind);
      if (!def) throw new BadRequestException(`Unknown alert: ${p.kind}`);
      if (def.safetyCritical && p.inAppEnabled === false) {
        throw new BadRequestException(
          `"${def.label}" is a safety alert and always shows in the bell. You can turn its sound, email or text off; a Manager can switch it off for the organisation in Settings › Alerts.`,
        );
      }
      const channels = def.channels ?? [];
      const inAppEnabled = def.safetyCritical ? true : (p.inAppEnabled ?? true);
      const data = {
        inAppEnabled,
        soundEnabled: (p.soundEnabled ?? true) && inAppEnabled,
        emailEnabled: channels.includes('EMAIL') ? (p.emailEnabled ?? null) : null,
        smsEnabled: channels.includes('TEXT') ? (p.smsEnabled ?? null) : null,
      };
      await this.prisma.notificationKindPreference.upsert({
        where: { userId_kind: { userId, kind: p.kind } },
        create: { userId, kind: p.kind, ...data },
        update: data,
      });
    }
    await this.auditLogs.logAudit({
      userId,
      module: AuditModule.NOTIFICATION,
      action: AuditAction.NOTIFICATION_PREFERENCES_UPDATED,
      description: `Changed personal alert choices (${rows.length})`,
      newValues: rows,
    });
    return this.getMyKindPreferences(userId);
  }

  private toItem(n: NotificationRow, recipient: { readAt: Date | null; dismissedAt: Date | null }) {
    return {
      id: n.id,
      title: n.title,
      message: n.message,
      type: n.type,
      module: n.module,
      severity: n.severity,
      recordType: n.recordType,
      recordId: n.recordId,
      metadata: n.metadata ?? {},
      createdAt: n.createdAt.toISOString(),
      readAt: recipient.readAt?.toISOString() ?? null,
      dismissedAt: recipient.dismissedAt?.toISOString() ?? null,
      kind: n.kind,
      subjectType: n.subjectType,
      subjectId: n.subjectId,
      resolvedAt: n.resolvedAt?.toISOString() ?? null,
      resolvedReason: n.resolvedReason,
      ...handledFields(n),
    };
  }

  private buildNewPayload(
    n: NotificationRow,
    recipient: { readAt: Date | null; dismissedAt: Date | null },
    playSound: boolean,
  ): NotificationNewSocketPayload {
    return { ...this.toItem(n, recipient), playSound };
  }

  /** Whether the organisation has this kind switched on (no row = the kind's default). */
  async isKindEnabled(kind: string | null | undefined): Promise<boolean> {
    if (!kind) return true;
    const row = await this.prisma.notificationKindSetting.findUnique({ where: { kind } });
    if (row) return row.enabled;
    return notificationKindDef(kind)?.defaultEnabled ?? true;
  }

  async notifyUsers(params: NotifyUsersParams): Promise<NotifyUsersResult> {
    const {
      recipientUserIds,
      type,
      title,
      message,
      module,
      severity = NotificationSeverity.INFO,
      recordType,
      recordId,
      metadata,
      createdById,
      expiresAt,
      dedupeKey,
      strictRecipients = false,
      refreshOpen = false,
    } = params;
    // Every notification is about something: when the caller gives no kind or subject, they come from
    // its event type and record, so the bell can group it and it can be resolved like any other.
    const eventType =
      metadata && typeof metadata === 'object' && typeof (metadata as Record<string, unknown>).eventType === 'string'
        ? ((metadata as Record<string, unknown>).eventType as string)
        : null;
    const kind = params.kind ?? (eventType ? kindFromEventType(eventType) : undefined);
    const subject = params.subject ?? (recordType && recordId ? { type: recordType, id: recordId } : undefined);

    const uniqueRecipients = [...new Set(recipientUserIds.filter(Boolean))];
    if (!uniqueRecipients.length) {
      if (strictRecipients) throw new BadRequestException('At least one recipient is required');
      return { id: null, recipientCount: 0, skipped: 'NO_RECIPIENTS' };
    }

    if (!(await this.isKindEnabled(kind))) {
      return { id: null, recipientCount: 0, skipped: 'KIND_DISABLED' };
    }

    if (dedupeKey) {
      const open = await this.prisma.notification.findFirst({
        where: { dedupeKey, resolvedAt: null },
        select: { id: true, _count: { select: { recipients: true } } },
      });
      if (open && refreshOpen) {
        await this.refresh(open.id, { title, message, severity, metadata });
        return { id: open.id, recipientCount: open._count.recipients, deduped: true };
      }
      if (open) return { id: open.id, recipientCount: open._count.recipients, deduped: true };
    }

    const users = await this.prisma.user.findMany({
      where: { id: { in: uniqueRecipients }, deletedAt: null, isActive: true },
      select: { id: true },
    });
    if (strictRecipients && users.length !== uniqueRecipients.length) {
      throw new BadRequestException('One or more recipient user ids are invalid');
    }
    // One deactivated manager must not cost every other manager the alert.
    const activeIds = new Set(users.map((u) => u.id));
    const active = uniqueRecipients.filter((id) => activeIds.has(id));

    const eligible: string[] = [];
    for (const uid of active) {
      const pref = await this.effectiveFor(uid, type, kind);
      if (pref.inAppEnabled) eligible.push(uid);
    }
    if (!eligible.length) {
      if (strictRecipients) {
        throw new BadRequestException('No recipients have in-app notifications enabled for this type');
      }
      return { id: null, recipientCount: 0, skipped: 'NO_RECIPIENTS' };
    }

    let notification;
    try {
      notification = await this.prisma.notification.create({
        data: {
          type,
          title,
          message,
          module,
          severity,
          recordType: recordType ?? undefined,
          recordId: recordId ?? undefined,
          metadata: metadata === undefined ? undefined : (metadata as Prisma.InputJsonValue),
          createdById: createdById ?? undefined,
          expiresAt: expiresAt ?? undefined,
          kind: kind ?? undefined,
          subjectType: subject?.type,
          subjectId: subject?.id,
          dedupeKey: dedupeKey ?? undefined,
          recipients: {
            create: eligible.map((userId) => ({ userId })),
          },
        },
        include: { recipients: true },
      });
    } catch (err) {
      // Two scans raced on the same open alert: the partial unique index kept one of them.
      if (dedupeKey && err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        const open = await this.prisma.notification.findFirst({
          where: { dedupeKey, resolvedAt: null },
          select: { id: true },
        });
        return { id: open?.id ?? null, recipientCount: 0, deduped: true };
      }
      throw err;
    }

    for (const recipient of notification.recipients) {
      const pref = await this.effectiveFor(recipient.userId, notification.type, kind);
      const payload = this.buildNewPayload(notification, recipient, pref.soundEnabled);
      await this.prisma.notificationRecipient.update({
        where: { id: recipient.id },
        data: { deliveredAt: new Date() },
      });
      this.gateway.emitNotificationNew(recipient.userId, payload as unknown as Record<string, unknown>);
      const count = await this.getUnreadCount(recipient.userId);
      this.gateway.emitUnreadCount(recipient.userId, count);
    }

    return { id: notification.id, recipientCount: notification.recipients.length };
  }

  /** New words for an open notification; it shows as new (unread) again for everyone who has not dismissed it. */
  private async refresh(
    id: string,
    p: { title: string; message: string; severity: NotificationSeverity; metadata?: unknown },
  ): Promise<void> {
    const updated = await this.prisma.notification.update({
      where: { id },
      data: {
        title: p.title,
        message: p.message,
        severity: p.severity,
        ...(p.metadata === undefined ? {} : { metadata: p.metadata as Prisma.InputJsonValue }),
        createdAt: new Date(),
      },
      include: { recipients: true },
    });
    await this.prisma.notificationRecipient.updateMany({
      where: { notificationId: id, dismissedAt: null },
      data: { readAt: null },
    });
    for (const r of updated.recipients) {
      if (r.dismissedAt) continue;
      // A quiet update: shown as new, without the sound (a running count must not ring on every answer).
      this.gateway.emitNotificationNew(r.userId, this.buildNewPayload(updated, { readAt: null, dismissedAt: null }, false) as unknown as Record<string, unknown>);
      this.gateway.emitUnreadCount(r.userId, await this.getUnreadCount(r.userId));
    }
  }

  /**
   * Mark notifications resolved because the condition behind them no longer holds (the visit was
   * checked in, the request was decided, a later stage superseded it). Resolved notifications stay
   * in the bell as history, marked "Resolved · reason", and no longer count as unread.
   * Returns how many were resolved.
   */
  async resolve(params: ResolveNotificationsParams): Promise<number> {
    const { ids, subjectType, subjectId, recordType, recordIds, kinds, createdBefore, reason, resolvedById } = params;
    const byId = Boolean(ids?.length);
    const bySubject = Boolean(subjectType && subjectId);
    const byRecord = Boolean(recordType && recordIds?.length);
    if (!byId && !bySubject && !byRecord) return 0;
    const where: Prisma.NotificationWhereInput = {
      resolvedAt: null,
      ...(byId ? { id: { in: ids } } : {}),
      ...(bySubject ? { subjectType, subjectId } : {}),
      ...(byRecord ? { recordType, recordId: { in: recordIds } } : {}),
      ...(kinds?.length ? { kind: { in: kinds } } : {}),
      ...(createdBefore ? { createdAt: { lte: createdBefore } } : {}),
    };
    const rows = await this.prisma.notification.findMany({
      where,
      select: { id: true, recipients: { select: { userId: true } } },
    });
    if (!rows.length) return 0;
    const resolvedAt = new Date();
    const resolvedReason = reason.slice(0, 300);
    await this.prisma.notification.updateMany({
      where: { id: { in: rows.map((r) => r.id) }, resolvedAt: null },
      data: { resolvedAt, resolvedReason, resolvedById: resolvedById ?? null },
    });
    const users = new Set<string>();
    for (const r of rows) {
      for (const rec of r.recipients) {
        users.add(rec.userId);
        this.gateway.emitNotificationResolved(rec.userId, {
          id: r.id,
          resolvedAt: resolvedAt.toISOString(),
          resolvedReason,
        });
      }
    }
    for (const userId of users) this.gateway.emitUnreadCount(userId, await this.getUnreadCount(userId));
    return rows.length;
  }

  async createNotification(dto: CreateNotificationDto, currentUser: RequestUser) {
    const result = await this.notifyUsers({
      strictRecipients: true,
      recipientUserIds: dto.recipientUserIds,
      type: dto.type,
      title: dto.title,
      message: dto.message,
      module: dto.module,
      severity: dto.severity,
      recordType: dto.recordType,
      recordId: dto.recordId,
      metadata: dto.metadata,
      createdById: currentUser.id,
      expiresAt: dto.expiresAt,
    });

    await this.auditLogs.logAudit({
      userId: currentUser.id,
      module: AuditModule.NOTIFICATION,
      action: AuditAction.NOTIFICATION_CREATED,
      recordType: 'Notification',
      recordId: result.id ?? undefined,
      newValues: { recipientCount: result.recipientCount, type: dto.type },
    });

    return result;
  }

  async getMyNotifications(userId: string, query: NotificationQueryDto) {
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;
    const sortOrder = query.sortOrder ?? 'desc';
    const includeDismissed = query.includeDismissed === true;
    // Resolved alerts stay visible as history unless the caller asks for current ones only.
    const includeResolved = query.includeResolved !== false && !query.unreadOnly;

    const where: Prisma.NotificationRecipientWhereInput = {
      userId,
      ...(!includeDismissed ? { dismissedAt: null } : {}),
      ...(query.unreadOnly ? { readAt: null } : {}),
      notification: {
        ...notExpired(),
        ...(!includeResolved ? { resolvedAt: null } : {}),
        // A1 / D5: handled by someone = no longer unread.
        ...(query.unreadOnly ? { handledAt: null } : {}),
        ...(query.type ? { type: query.type } : {}),
        ...(query.module ? { module: query.module } : {}),
        ...(query.severity ? { severity: query.severity } : {}),
        ...(query.dateFrom || query.dateTo
          ? {
              createdAt: {
                ...(query.dateFrom ? { gte: query.dateFrom } : {}),
                ...(query.dateTo ? { lte: query.dateTo } : {}),
              },
            }
          : {}),
      },
    };

    const [total, rows] = await this.prisma.$transaction([
      this.prisma.notificationRecipient.count({ where }),
      this.prisma.notificationRecipient.findMany({
        where,
        include: { notification: true },
        orderBy: { notification: { createdAt: sortOrder } },
        skip: (page - 1) * limit,
        take: limit,
      }),
    ]);

    const data = rows.map((r) => this.toItem(r.notification, r));

    return {
      data,
      meta: buildPaginationMeta({ page, limit, total }),
    };
  }

  /** Unread = not read, not dismissed, not resolved, not handled by someone (D5) and not expired: alerts that still need someone. */
  async getUnreadCount(userId: string) {
    return this.prisma.notificationRecipient.count({
      where: {
        userId,
        readAt: null,
        dismissedAt: null,
        notification: { resolvedAt: null, handledAt: null, ...notExpired() },
      },
    });
  }

  /**
   * A1 / D5: what these notifications are about was handled (e.g. an ECM alert acknowledged or
   * resolved). Every recipient keeps the item, greyed, as "Handled by {name} · {time}", without
   * action buttons; it stops counting as unread. The latest handling is shown.
   */
  async markHandledForRecords(
    recordType: string,
    recordIds: string[],
    handled: { action: string; byName: string; at: Date },
    /** HANDLED_ALERT_IN_BELL = REMOVE_FOR_OTHERS: dismiss it for everyone but the person who handled it. */
    opts: { removeForOthers?: boolean; actorUserId?: string | null } = {},
  ): Promise<number> {
    if (!recordIds.length) return 0;
    const notes = await this.prisma.notification.findMany({
      where: { recordType, recordId: { in: recordIds } },
      select: { id: true, recipients: { select: { userId: true } } },
    });
    if (!notes.length) return 0;
    await this.prisma.notification.updateMany({
      where: { id: { in: notes.map((n) => n.id) } },
      data: {
        handledAt: handled.at,
        handledByName: handled.byName.slice(0, 200),
        handledAction: handled.action.slice(0, 32),
      },
    });
    const payload = {
      handledAt: handled.at.toISOString(),
      handledByName: handled.byName,
      handledAction: handled.action,
    };
    const users = new Set<string>();
    for (const n of notes) {
      for (const r of n.recipients) {
        this.gateway.emitNotificationHandled(r.userId, { id: n.id, ...payload });
        users.add(r.userId);
      }
    }
    if (opts.removeForOthers) {
      const others = await this.prisma.notificationRecipient.findMany({
        where: {
          dismissedAt: null,
          notificationId: { in: notes.map((n) => n.id) },
          ...(opts.actorUserId ? { userId: { not: opts.actorUserId } } : {}),
        },
        select: { id: true, userId: true, notificationId: true },
      });
      if (others.length) {
        await this.prisma.notificationRecipient.updateMany({
          where: { id: { in: others.map((r) => r.id) } },
          data: { dismissedAt: handled.at },
        });
        for (const r of others) {
          this.gateway.emitNotificationDismissed(r.userId, {
            id: r.notificationId,
            dismissedAt: handled.at.toISOString(),
          });
        }
      }
    }
    for (const userId of users) {
      this.gateway.emitUnreadCount(userId, await this.getUnreadCount(userId));
    }
    return notes.length;
  }

  async getMyNotificationById(userId: string, notificationId: string) {
    const row = await this.prisma.notificationRecipient.findFirst({
      where: { userId, notificationId },
      include: { notification: true },
    });
    if (!row) throw new NotFoundException('Notification not found');
    return this.toItem(row.notification, row);
  }

  async markAsRead(userId: string, notificationId: string) {
    const row = await this.prisma.notificationRecipient.findFirst({
      where: { userId, notificationId },
    });
    if (!row) throw new NotFoundException('Notification not found');
    if (row.dismissedAt) throw new ForbiddenException('Notification is dismissed');
    const readAt = new Date();
    await this.prisma.notificationRecipient.update({
      where: { id: row.id },
      data: { readAt },
    });
    this.gateway.emitNotificationRead(userId, { id: notificationId, readAt: readAt.toISOString() });
    const count = await this.getUnreadCount(userId);
    this.gateway.emitUnreadCount(userId, count);
    await this.auditLogs.logAudit({
      userId,
      module: AuditModule.NOTIFICATION,
      action: AuditAction.NOTIFICATION_READ,
      recordType: 'Notification',
      recordId: notificationId,
    });
    return { id: notificationId, readAt: readAt.toISOString() };
  }

  async markAllAsRead(userId: string) {
    const readAt = new Date();
    await this.prisma.notificationRecipient.updateMany({
      where: { userId, readAt: null, dismissedAt: null },
      data: { readAt },
    });
    this.gateway.emitNotificationReadAll(userId, { readAt: readAt.toISOString() });
    const count = await this.getUnreadCount(userId);
    this.gateway.emitUnreadCount(userId, count);
    await this.auditLogs.logAudit({
      userId,
      module: AuditModule.NOTIFICATION,
      action: AuditAction.NOTIFICATION_READ_ALL,
    });
    return { readAt: readAt.toISOString(), unreadCount: count };
  }

  async dismiss(userId: string, notificationId: string) {
    const row = await this.prisma.notificationRecipient.findFirst({
      where: { userId, notificationId },
    });
    if (!row) throw new NotFoundException('Notification not found');
    const dismissedAt = new Date();
    await this.prisma.notificationRecipient.update({
      where: { id: row.id },
      data: { dismissedAt },
    });
    this.gateway.emitNotificationDismissed(userId, {
      id: notificationId,
      dismissedAt: dismissedAt.toISOString(),
    });
    const count = await this.getUnreadCount(userId);
    this.gateway.emitUnreadCount(userId, count);
    await this.auditLogs.logAudit({
      userId,
      module: AuditModule.NOTIFICATION,
      action: AuditAction.NOTIFICATION_DISMISSED,
      recordType: 'Notification',
      recordId: notificationId,
    });
    return { id: notificationId, dismissedAt: dismissedAt.toISOString() };
  }

  /**
   * Notifications about these records stopped being current for everyone (e.g. "waiting for a
   * manager" once the request was decided). They are resolved, not hidden: each recipient still
   * sees them as history. Returns how many were resolved.
   */
  async dismissForRecords(
    recordType: string,
    recordIds: string[],
    createdBefore?: Date,
    reason = 'Already dealt with',
  ): Promise<number> {
    return this.resolve({ recordType, recordIds, createdBefore, reason });
  }

  async getMyPreferences(userId: string) {
    const rows = await this.prisma.notificationPreference.findMany({ where: { userId } });
    const byType = new Map(rows.map((r) => [r.type, r]));
    return ALL_NOTIFICATION_TYPES.map((type) => {
      const r = byType.get(type);
      return {
        type,
        inAppEnabled: r?.inAppEnabled ?? true,
        soundEnabled: r?.soundEnabled ?? true,
        emailEnabled: r?.emailEnabled ?? false,
        smsEnabled: r?.smsEnabled ?? false,
        pushEnabled: r?.pushEnabled ?? false,
      };
    });
  }

  async updateMyPreferences(userId: string, dto: UpdateNotificationPreferencesDto) {
    for (const p of dto.preferences) {
      const inAppEnabled = p.inAppEnabled ?? true
      const soundEnabled = (p.soundEnabled ?? true) && inAppEnabled
      await this.prisma.notificationPreference.upsert({
        where: { userId_type: { userId, type: p.type } },
        create: {
          userId,
          type: p.type,
          inAppEnabled,
          soundEnabled,
        },
        update: {
          inAppEnabled,
          soundEnabled,
        },
      });
    }
    await this.auditLogs.logAudit({
      userId,
      module: AuditModule.NOTIFICATION,
      action: AuditAction.NOTIFICATION_PREFERENCES_UPDATED,
      newValues: dto.preferences,
    });
    return this.getMyPreferences(userId);
  }
}
