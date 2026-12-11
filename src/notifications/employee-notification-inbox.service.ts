import {
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { randomUUID } from 'crypto';
import { PrismaService } from '../prisma/prisma.service';
import { CarePolicyService } from '../care-policies/care-policy.service';
import {
  CARER_NOTIFICATION_RETENTION_DAYS_KEY,
  DEFAULT_CARER_NOTIFICATION_RETENTION_DAYS,
} from '../care-policies/care-policy.catalog';
import {
  EMPLOYEE_NOTIFICATION_EXCLUDED_TYPES,
  employeeNotificationOpen,
} from './employee-notification-open.util';

const PAGE_DEFAULT = 30;
const PAGE_MAX = 100;

type Row = {
  id: string;
  pushId: string | null;
  kind: string;
  title: string;
  body: string;
  openScreen: string;
  openId: string | null;
  readAt: Date | null;
  createdAt: Date;
};

function toContract(r: Row) {
  return {
    id: r.id,
    notificationId: r.pushId,
    kind: r.kind,
    title: r.title,
    body: r.body,
    createdAt: r.createdAt.toISOString(),
    readAt: r.readAt?.toISOString() ?? null,
    open: { screen: r.openScreen, id: r.openId },
  };
}

const ROW_SELECT = {
  id: true,
  pushId: true,
  kind: true,
  title: true,
  body: true,
  openScreen: true,
  openId: true,
  readAt: true,
  createdAt: true,
} as const;

/**
 * NT1: the carer's notification inbox. Every push to carers goes through FcmPushService, which
 * records here first, so a push that was missed, dismissed or never delivered is still listed.
 */
@Injectable()
export class EmployeeNotificationInboxService {
  private readonly logger = new Logger(EmployeeNotificationInboxService.name);

  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly carePolicies?: CarePolicyService,
  ) {}

  /**
   * Records one row per carer and returns the push id to send as `notificationId` (null when the
   * push is not an inbox item). Never blocks the push: a failure here is logged.
   */
  async record(
    employeeIds: string[],
    payload: { title: string; body: string; data?: Record<string, string> },
    kind?: string,
  ): Promise<{
    pushId: string;
    open: ReturnType<typeof employeeNotificationOpen>;
  } | null> {
    const type = payload.data?.type ?? kind ?? 'other';
    if (!employeeIds.length || EMPLOYEE_NOTIFICATION_EXCLUDED_TYPES.has(type))
      return null;
    const pushId = randomUUID();
    const open = employeeNotificationOpen(payload.data);
    try {
      await this.prisma.employeeNotification.createMany({
        data: employeeIds.map((employeeId) => ({
          employeeId,
          pushId,
          kind: type.slice(0, 64),
          title: payload.title.slice(0, 200),
          body: payload.body,
          openScreen: open.screen,
          openId: open.id?.slice(0, 64) ?? null,
          data: payload.data ?? undefined,
        })),
      });
      await this.purgeOld(employeeIds);
      return { pushId, open };
    } catch (err) {
      this.logger.warn(
        `Carer inbox: could not record "${type}": ${(err as Error).message}`,
      );
      return null;
    }
  }

  async list(employeeId: string, cursor?: string, limit?: number) {
    await this.purgeOld([employeeId]);
    const take = Math.min(Math.max(1, limit ?? PAGE_DEFAULT), PAGE_MAX);
    const rows = await this.prisma.employeeNotification.findMany({
      where: { employeeId },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: take + 1,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      select: ROW_SELECT,
    });
    const page = rows.slice(0, take);
    // Contract agreed with the carer app (NT1).
    return {
      data: {
        items: page.map(toContract),
        nextCursor: rows.length > take ? page[page.length - 1].id : null,
        unreadCount: await this.unreadCountFor(employeeId),
        retentionDays: await this.retentionDays(),
      },
    };
  }

  async unreadCount(employeeId: string) {
    return { data: { count: await this.unreadCountFor(employeeId) } };
  }

  /** One notification; `id` is the row id or the push's notificationId. */
  async get(employeeId: string, id: string) {
    return { data: toContract(await this.findOwn(employeeId, id)) };
  }

  /** Idempotent: an already-read row keeps its first readAt. Returns the row. */
  async markRead(employeeId: string, id: string) {
    const row = await this.findOwn(employeeId, id);
    if (row.readAt) return { data: toContract(row) };
    const updated = await this.prisma.employeeNotification.update({
      where: { id: row.id },
      data: { readAt: new Date() },
      select: ROW_SELECT,
    });
    return { data: toContract(updated) };
  }

  async markAllRead(employeeId: string) {
    const { count } = await this.prisma.employeeNotification.updateMany({
      where: { employeeId, readAt: null },
      data: { readAt: new Date() },
    });
    return { data: { updated: count } };
  }

  private async findOwn(employeeId: string, id: string): Promise<Row> {
    const isUuid = /^[0-9a-f-]{36}$/i.test(id);
    const row = isUuid
      ? await this.prisma.employeeNotification.findFirst({
          where: { employeeId, OR: [{ id }, { pushId: id }] },
          select: ROW_SELECT,
        })
      : null;
    if (!row)
      throw new NotFoundException({
        code: 'NOTIFICATION_NOT_FOUND',
        message: 'This notification is no longer available.',
      });
    return row;
  }

  private unreadCountFor(employeeId: string) {
    return this.prisma.employeeNotification.count({
      where: { employeeId, readAt: null },
    });
  }

  private async retentionDays(): Promise<number> {
    if (!this.carePolicies) return DEFAULT_CARER_NOTIFICATION_RETENTION_DAYS;
    const v = await this.carePolicies.value<number | null>(
      CARER_NOTIFICATION_RETENTION_DAYS_KEY,
    );
    return v ?? DEFAULT_CARER_NOTIFICATION_RETENTION_DAYS;
  }

  /** Retention: rows older than the setting go when the carer's inbox is written to or read. */
  private async purgeOld(employeeIds: string[]) {
    const days = await this.retentionDays();
    const before = new Date(Date.now() - days * 24 * 60 * 60_000);
    await this.prisma.employeeNotification.deleteMany({
      where: { employeeId: { in: employeeIds }, createdAt: { lt: before } },
    });
  }
}
