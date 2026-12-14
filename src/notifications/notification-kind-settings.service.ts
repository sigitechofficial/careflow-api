import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { AuditLogsService } from '../audit-logs/audit-logs.service';
import { AuditAction } from '../audit-logs/enums/audit-action.enum';
import { AuditModule } from '../audit-logs/enums/audit-module.enum';
import type { RequestUser } from '../common/decorators/current-user.decorator';
import { SYSTEM_ROLE_RANK, maxSystemRoleRank } from '../common/auth/system-roles';
import { NOTIFICATION_KINDS, notificationKindDef } from './notification-kinds';

/** Lowest built-in rank that may switch off a safety-critical alert. */
const MANAGER_RANK = SYSTEM_ROLE_RANK.MANAGER ?? 40;
const MIN_REASON = 10;

export type NotificationKindSettingView = {
  kind: string;
  label: string;
  group: string;
  description: string;
  safetyCritical: boolean;
  enabled: boolean;
  /** True when no organisation choice is stored and the kind's default applies. */
  isDefault: boolean;
  reason: string | null;
  updatedAt: string | null;
  updatedByName: string | null;
  /** Numbers this kind takes, with the organisation's values (or the defaults). */
  params: Array<{ key: string; label: string; min: number; max: number; value: number }>;
};

/**
 * Settings › Notifications: which alert kinds the organisation receives in-app.
 * Turning a safety-critical kind off is a Manager+ decision with a written reason; every change is audited.
 */
@Injectable()
export class NotificationKindSettingsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditLogs: AuditLogsService,
  ) {}

  async list(): Promise<NotificationKindSettingView[]> {
    const rows = await this.prisma.notificationKindSetting.findMany();
    const byKind = new Map(rows.map((r) => [r.kind, r]));
    const userIds = [...new Set(rows.map((r) => r.updatedById).filter((x): x is string => Boolean(x)))];
    const users = userIds.length
      ? await this.prisma.user.findMany({ where: { id: { in: userIds } }, select: { id: true, firstName: true, lastName: true, email: true } })
      : [];
    const nameOf = new Map(
      users.map((u) => [u.id, [u.firstName, u.lastName].filter(Boolean).join(' ').trim() || u.email]),
    );
    return NOTIFICATION_KINDS.map((k) => {
      const row = byKind.get(k.key);
      return {
        kind: k.key,
        label: k.label,
        group: k.group,
        description: k.description,
        safetyCritical: k.safetyCritical,
        enabled: row ? row.enabled : k.defaultEnabled,
        isDefault: !row,
        reason: row?.reason ?? null,
        updatedAt: row?.updatedAt.toISOString() ?? null,
        updatedByName: row?.updatedById ? nameOf.get(row.updatedById) ?? null : null,
        params: (k.params ?? []).map((p) => {
          const raw = row?.config && typeof row.config === 'object' ? (row.config as Record<string, unknown>)[p.key] : undefined;
          return { key: p.key, label: p.label, min: p.min, max: p.max, value: typeof raw === 'number' ? raw : p.default };
        }),
      };
    });
  }

  async update(
    user: RequestUser,
    kind: string,
    enabled: boolean,
    reason?: string | null,
    config?: Record<string, number> | null,
  ) {
    const def = notificationKindDef(kind);
    if (!def) throw new NotFoundException('Unknown notification kind');
    let cleanConfig: Record<string, number> | undefined;
    if (config) {
      cleanConfig = {};
      for (const [key, value] of Object.entries(config)) {
        const p = def.params?.find((x) => x.key === key);
        if (!p) throw new BadRequestException(`"${def.label}" has no setting "${key}"`);
        if (typeof value !== 'number' || !Number.isFinite(value) || value < p.min || value > p.max) {
          throw new BadRequestException(`${p.label} must be between ${p.min} and ${p.max}`);
        }
        cleanConfig[key] = Math.round(value);
      }
    }
    const trimmed = reason?.trim() || null;
    if (!enabled && def.safetyCritical) {
      if (maxSystemRoleRank(user.roleKeys) < MANAGER_RANK) {
        throw new ForbiddenException(
          `"${def.label}" is a safety alert. Only a Manager or above can turn it off.`,
        );
      }
      if (!trimmed || trimmed.length < MIN_REASON) {
        throw new BadRequestException(
          `Give a reason (at least ${MIN_REASON} characters) for turning off "${def.label}".`,
        );
      }
    }
    const before = await this.prisma.notificationKindSetting.findUnique({ where: { kind } });
    const previous = before ? before.enabled : def.defaultEnabled;
    const configData = cleanConfig ? { config: { ...((before?.config as Record<string, number> | null) ?? {}), ...cleanConfig } } : {};
    const row = await this.prisma.notificationKindSetting.upsert({
      where: { kind },
      create: { kind, enabled, reason: trimmed, updatedById: user.id, ...configData },
      update: { enabled, reason: trimmed, updatedById: user.id, ...configData },
    });
    await this.auditLogs.logAudit({
      userId: user.id,
      module: AuditModule.NOTIFICATION,
      action: AuditAction.NOTIFICATION_KIND_SETTING_UPDATED,
      recordType: 'NotificationKindSetting',
      description: `${enabled ? 'Turned on' : 'Turned off'} the "${def.label}" alert${cleanConfig ? ` (${Object.entries(cleanConfig).map(([k, v]) => `${def.params?.find((p) => p.key === k)?.label ?? k}: ${v}`).join(', ')})` : ''}${trimmed ? `: ${trimmed}` : ''}`,
      oldValues: { kind, enabled: previous, config: before?.config ?? null },
      newValues: { kind, enabled, reason: trimmed, ...(cleanConfig ? { config: cleanConfig } : {}) },
    });
    return { kind: row.kind, enabled: row.enabled };
  }
}
