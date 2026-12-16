import { Injectable } from '@nestjs/common';
import { IncidentActionStatus, IncidentPrivacyLevel, NotificationModule, NotificationSeverity, NotificationType } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';
import { INCIDENT_ACTION_OVERDUE_KIND } from '../notifications/notification-kinds';
import { dayKeyInTimeZone } from '../common/utils/operational-day.util';
import {
  formatNotificationCalendarDay,
  formatNotificationDateTime,
  loadNotificationDisplay,
} from '../common/utils/notification-display.util';
import { OPEN_INCIDENT_STATUSES } from './incident-workflow.util';
import { IncidentsService } from './incidents.service';

const DONE: IncidentActionStatus[] = [IncidentActionStatus.COMPLETED, IncidentActionStatus.CANCELLED];

/** A due date picked as a day (saved at midnight UTC) has no time of its own. */
const isWholeDay = (due: Date) => due.getTime() % 86_400_000 === 0;

/**
 * Whether a measure has been overdue for the organisation's number of minutes. A measure due on a day is
 * overdue when that day ends where the organisation is, not when it starts.
 */
export function overdueByMinutes(due: Date, now: Date, minutes: number, timeZone: string): boolean {
  const at = new Date(now.getTime() - minutes * 60_000);
  return isWholeDay(due) ? dayKeyInTimeZone(at, timeZone) > due.toISOString().slice(0, 10) : at > due;
}

/**
 * SET-2: General settings › Alerts › "Alert when incident actions are overdue". One alert per measure and due
 * date to the managers who may open the incident; resolved when the measure is done, moved or removed.
 * Run by the office reminders job every five minutes.
 */
@Injectable()
export class IncidentActionOverdueService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly notifications: NotificationsService,
    private readonly incidents: IncidentsService,
  ) {}

  async run(now = new Date()): Promise<{ alerted: number; resolved: number }> {
    const out = { alerted: 0, resolved: 0 };
    const settings = await this.prisma.organisationGeneralSettings.findFirst({
      select: { alertActionsOverdueEnabled: true, alertActionsOverdueMinutes: true },
    });
    const minutes = settings?.alertActionsOverdueMinutes ?? 30;
    const display = await loadNotificationDisplay(this.prisma);
    out.resolved = await this.resolveDone(now, minutes, display.timeZone);
    if (!settings?.alertActionsOverdueEnabled) return out;
    if (!(await this.notifications.isKindEnabled(INCIDENT_ACTION_OVERDUE_KIND))) return out;

    const late = await this.prisma.incidentAction.findMany({
      where: {
        deletedAt: null,
        status: { notIn: DONE },
        dueDate: { lt: new Date(now.getTime() - minutes * 60_000) },
        // A closed incident can't be worked on.
        incident: { deletedAt: null, status: { in: OPEN_INCIDENT_STATUSES } },
      },
      select: {
        id: true,
        title: true,
        dueDate: true,
        assignedEmployeeId: true,
        incident: { select: { id: true, referenceNumber: true, privacyLevel: true } },
      },
      orderBy: { dueDate: 'asc' },
    });
    const due = late.filter((a) => overdueByMinutes(a.dueDate!, now, minutes, display.timeZone));
    if (!due.length) return out;

    const keyOf = (a: { id: string; dueDate: Date | null }) => `incident-action-overdue:${a.id}:${a.dueDate!.toISOString()}`;
    const sentKeys = new Set(
      (
        await this.prisma.notification.findMany({
          where: { kind: INCIDENT_ACTION_OVERDUE_KIND, dedupeKey: { in: due.map(keyOf) } },
          select: { dedupeKey: true },
        })
      ).map((n) => n.dedupeKey),
    );
    for (const action of due) {
      if (sentKeys.has(keyOf(action))) continue;
      const recipients = await this.incidents.notifiableManagerIds(action.incident, null);
      if (!recipients.length) continue;
      const when = isWholeDay(action.dueDate!)
        ? formatNotificationCalendarDay(action.dueDate!, display)
        : formatNotificationDateTime(action.dueDate!, display);
      // Confidential details stay inside the permission-checked incident record.
      const normal = action.incident.privacyLevel === IncidentPrivacyLevel.NORMAL;
      const responsible = normal ? await this.employeeName(action.assignedEmployeeId) : null;
      const sent = await this.notifications.notifyUsers({
        recipientUserIds: recipients,
        type: NotificationType.INCIDENT_REPORTED,
        title: `Incident action overdue — ${action.incident.referenceNumber}`,
        message: normal
          ? `${action.title.trim()}. Due ${when}.${responsible ? ` Responsible: ${responsible}.` : ' Nobody is responsible for it yet.'}`.slice(0, 1000)
          : `An action on a confidential incident was due ${when}. Open the incident for details.`,
        module: NotificationModule.SERVICE_CARE,
        severity: NotificationSeverity.WARNING,
        recordType: 'Incident',
        recordId: action.incident.id,
        kind: INCIDENT_ACTION_OVERDUE_KIND,
        subject: { type: 'IncidentAction', id: action.id },
        dedupeKey: keyOf(action),
        metadata: {
          href: `/incidents/${action.incident.id}`,
          eventType: 'INCIDENT_ACTION_OVERDUE',
          referenceNumber: action.incident.referenceNumber,
        },
      });
      if (sent.id && !sent.deduped) out.alerted += 1;
    }
    return out;
  }

  /** Open alerts whose measure was finished, removed or given a later date (closing the incident resolves its own). */
  private async resolveDone(now: Date, minutes: number, timeZone: string): Promise<number> {
    const open = await this.prisma.notification.findMany({
      where: { kind: INCIDENT_ACTION_OVERDUE_KIND, resolvedAt: null, subjectId: { not: null } },
      select: { id: true, subjectId: true, dedupeKey: true },
    });
    if (!open.length) return 0;
    const actions = new Map(
      (
        await this.prisma.incidentAction.findMany({
          where: { id: { in: open.map((n) => n.subjectId!) } },
          select: { id: true, status: true, dueDate: true, deletedAt: true },
        })
      ).map((a) => [a.id, a]),
    );
    const byReason = new Map<string, string[]>();
    for (const n of open) {
      const a = actions.get(n.subjectId!);
      const reason =
        !a || a.deletedAt
          ? 'Action removed'
          : a.status === IncidentActionStatus.COMPLETED
            ? 'Action completed'
            : a.status === IncidentActionStatus.CANCELLED
              ? 'Action cancelled'
              : !a.dueDate ||
                  !overdueByMinutes(a.dueDate, now, minutes, timeZone) ||
                  !n.dedupeKey?.endsWith(a.dueDate.toISOString())
                ? 'Due date changed'
                : null;
      if (reason) byReason.set(reason, [...(byReason.get(reason) ?? []), n.id]);
    }
    let resolved = 0;
    for (const [reason, ids] of byReason) resolved += await this.notifications.resolve({ ids, reason });
    return resolved;
  }

  private async employeeName(employeeId: string | null): Promise<string | null> {
    if (!employeeId) return null;
    const p = await this.prisma.employeePersonalDetail.findFirst({
      where: { employeeId },
      select: { firstName: true, lastName: true },
    });
    return p ? `${p.firstName} ${p.lastName}`.trim() || null : null;
  }
}
