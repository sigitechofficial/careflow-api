import { CarePolicyService } from '../care-policies/care-policy.service';
import { Injectable, Logger, Optional } from '@nestjs/common';
import {
  AllocationStatus,
  EcmAuditEventType,
  EcmCriticality,
  EcmExceptionLifecycle,
  NotificationModule,
  NotificationSeverity,
  NotificationType,
  Prisma,
} from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';
import { EcmAuditService } from './ecm-audit.service';
import { resolveSlaTargets } from './ecm-sla.util';
import { isUrgentOfficeAlertKind, isUrgentOfficeDialogKind } from './ecm-urgent-alert.util';
import { VisitAlertsService, VISIT_SUBJECT, OFFICE_ALERT_ROLE_KEYS } from '../notifications/visit-alerts.service';
import { ecmAlertBody, ecmAlertTitle, visitAlertHref, visitAlertTitle } from '../notifications/visit-alert-text.util';
import { ECM_KIND_LABEL, ecmKindLabel, ecmNotificationKind } from '../notifications/notification-kinds';
import { OfficeAlertDeliveryService } from './office-alert-delivery.service';
import { officeAlertTier } from './office-alert-tier.util';

/** Built-in office roles alerted about ECM exceptions (by system key). Shared with late-visit alerts. */
export { OFFICE_ALERT_ROLE_KEYS };

/**
 * Exceptions an office user causes by recording attendance for a carer (a manual entry, a geofence
 * override). The person who recorded it is never alerted about their own entry.
 */
const OFFICE_CAUSED_KINDS = new Set(['MANUAL_ATTENDANCE', 'OUTSIDE_GEOFENCE']);

/**
 * Severity by what the office has to do: a person may be at risk or a visit is not happening
 * (critical); something needs checking (warning); a record to review (info).
 */
export function ecmAlertSeverity(kind: string): NotificationSeverity {
  if (isUrgentOfficeAlertKind(kind) || kind === 'POTENTIAL_MISSED' || kind === 'CONFIRMED_MISSED' || kind === 'VERY_LATE_ARRIVAL') {
    return NotificationSeverity.CRITICAL;
  }
  if (kind === 'MANUAL_ATTENDANCE' || kind === 'EARLY_ARRIVAL' || kind === 'LONG_VISIT') return NotificationSeverity.INFO;
  return NotificationSeverity.WARNING;
}

const ACTIVE_ALLOCATION: AllocationStatus[] = [
  AllocationStatus.PENDING_CONFIRMATION,
  AllocationStatus.ALLOCATED,
  AllocationStatus.CONFIRMED,
];

type AlertExceptionRow = {
  id: string;
  kind: string;
  title: string;
  detail: string | null;
  scheduledJobId: string;
  context: Prisma.JsonValue | null;
  scheduledJob: {
    jobName: string;
    serviceUserId?: string | null;
    serviceUser: {
      firstName: string | null;
      lastName: string | null;
      preferredName: string | null;
      locationId?: string | null;
    };
    allocations?: {
      employeeId: string;
      isLeadCarer: boolean;
      actualStartDateTime: Date | null;
    }[];
  };
  ecmVisitEvaluation?: {
    startVarianceMinutes: number | null;
    actualDurationMinutes: number | null;
    plannedDurationMinutes: number | null;
  } | null;
  visitAreaLock?: { employeeId: string } | null;
  checkInMethodGrant?: { employeeId: string } | null;
};

export type EcmAlertChannels = {
  notification: boolean;
  email: boolean;
  text: boolean;
};

/**
 * Generate ECM operational alerts from exceptions (BE1.12 / GAP2 foundation).
 * Ownership + SLA timers live on EcmException; channels honour org Dom Care flags.
 */
@Injectable()
export class EcmAlertService {
  private readonly logger = new Logger(EcmAlertService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: EcmAuditService,
    @Optional() private readonly notifications?: NotificationsService,
    @Optional() private readonly visitAlerts?: VisitAlertsService,
    /** A10 / D19: response targets from the organisation's alert settings. */
    @Optional() private readonly slaSource?: CarePolicyService,
    /** A6 / A12: email and on-call texts (D6). */
    @Optional() private readonly delivery?: OfficeAlertDeliveryService,
  ) {}

  /** A care policy value; its catalogue default when settings aren't available. */
  private async policy<T>(key: string, scope: { serviceUserId?: string | null }, fallback: T): Promise<T> {
    if (!this.slaSource) return fallback;
    try {
      return await this.slaSource.value<T>(key, scope);
    } catch {
      return fallback;
    }
  }

  async applySlaAndAlert(params: {
    exceptionId: string;
    criticality?: EcmCriticality | string | null;
    notify?: boolean;
    /** Only these office users get the alert (test alerts: the person who asked for them). Default: the managers. */
    recipientUserIds?: string[];
    /**
     * Routing decided by policy (care alerts, RC4). When given it overrides the kind-based
     * defaults: `urgent` rings the office, `dialog` opens the interruptive popup.
     */
    route?: { urgent: boolean; dialog: boolean };
  }) {
    const row = await this.prisma.ecmException.findUnique({
      where: { id: params.exceptionId },
      include: {
        scheduledJob: {
          select: {
            id: true,
            jobName: true,
            serviceUserId: true,
            serviceUser: {
              select: {
                firstName: true,
                lastName: true,
                preferredName: true,
                locationId: true,
              },
            },
            allocations: {
              where: {
                deletedAt: null,
                isActive: true,
                status: { in: ACTIVE_ALLOCATION },
              },
              select: {
                employeeId: true,
                isLeadCarer: true,
                actualStartDateTime: true,
              },
            },
          },
        },
        ecmVisitEvaluation: {
          select: {
            startVarianceMinutes: true,
            actualDurationMinutes: true,
            plannedDurationMinutes: true,
          },
        },
        visitAreaLock: { select: { employeeId: true } },
        checkInMethodGrant: { select: { employeeId: true } },
      },
    });
    if (!row) return null;

    const sla = await resolveSlaTargets(this.slaSource, params.criticality, {
      scheduledJobId: row.scheduledJobId,
    });
    const now = new Date();
    const escalationDeadlineAt =
      sla.escalationMinutes > 0
        ? new Date(now.getTime() + sla.escalationMinutes * 60_000)
        : now;

    const updated = await this.prisma.ecmException.update({
      where: { id: row.id },
      data: {
        lifecycle:
          row.lifecycle === EcmExceptionLifecycle.DETECTED
            ? EcmExceptionLifecycle.ALERT_GENERATED
            : row.lifecycle,
        responseTargetMinutes:
          row.responseTargetMinutes ?? sla.responseTargetMinutes,
        escalationDeadlineAt: row.escalationDeadlineAt ?? escalationDeadlineAt,
        overdue:
          escalationDeadlineAt.getTime() < Date.now() && !row.acknowledgedAt,
      },
    });

    await this.audit.append({
      eventType: EcmAuditEventType.ALERT_GENERATED,
      scheduledJobId: row.scheduledJobId,
      ecmExceptionId: row.id,
      summary: `Office alerted: ${ecmKindLabel(row.kind)}`,
      detail: {
        kind: row.kind,
        criticality: params.criticality ?? null,
        responseTargetMinutes: sla.responseTargetMinutes,
        escalationMinutes: sla.escalationMinutes,
      },
    });

    let recipientCount = 0;
    if (params.notify !== false) {
      recipientCount = await this.routeChannels(
        updated.id,
        row,
        params.recipientUserIds,
        params.route,
      );
    }

    return Object.assign(updated, { notifiedRecipientCount: recipientCount });
  }

  /**
   * The office has answered the alert (allowed the carer to continue, approved or declined a manual
   * check-in): the bell entry is resolved for everyone with that answer as the reason.
   */
  async resolveAlert(exceptionId: string, reason: string, resolvedById?: string | null): Promise<void> {
    if (!this.notifications) return;
    try {
      await this.notifications.resolve({ recordType: 'EcmException', recordIds: [exceptionId], reason, resolvedById });
    } catch (err) {
      this.logger.warn(`ECM alert resolve failed for ${exceptionId}: ${String(err)}`);
    }
  }

  async refreshOverdueFlags(limit = 200) {
    const now = new Date();
    const open = await this.prisma.ecmException.findMany({
      where: {
        lifecycle: {
          in: [
            EcmExceptionLifecycle.DETECTED,
            EcmExceptionLifecycle.ALERT_GENERATED,
            EcmExceptionLifecycle.ASSIGNED,
            EcmExceptionLifecycle.ACKNOWLEDGED,
            EcmExceptionLifecycle.INVESTIGATING,
            EcmExceptionLifecycle.ACTION_TAKEN,
          ],
        },
        // A10: the response clock stops at the first acknowledgement or action.
        acknowledgedAt: null,
        firstActionAt: null,
        escalationDeadlineAt: { lt: now },
        overdue: false,
      },
      take: limit,
      select: { id: true },
    });
    if (open.length === 0) return 0;
    await this.prisma.ecmException.updateMany({
      where: { id: { in: open.map((r) => r.id) } },
      data: { overdue: true },
    });
    return open.length;
  }

  /** Routes the alert; returns how many office users were notified in-app. */
  private async routeChannels(
    exceptionId: string,
    row: AlertExceptionRow,
    onlyTo?: string[],
    route?: { urgent: boolean; dialog: boolean },
  ): Promise<number> {
    const settings = await this.prisma.organisationGeneralSettings.findFirst({
      select: {
        domLateVisitAlertEmail: true,
        domLateVisitAlertText: true,
        domLateVisitAlertNotification: true,
      },
    });

    const isCarerSos = row.kind === 'CARER_SOS';
    const urgent = route?.urgent ?? isUrgentOfficeAlertKind(row.kind);
    const dialog = route?.dialog ?? isUrgentOfficeDialogKind(row.kind);
    const channels: EcmAlertChannels = {
      notification: urgent || Boolean(settings?.domLateVisitAlertNotification),
      email: Boolean(settings?.domLateVisitAlertEmail),
      text: Boolean(settings?.domLateVisitAlertText),
    };

    const context =
      row.context &&
      typeof row.context === 'object' &&
      !Array.isArray(row.context)
        ? (row.context as Record<string, unknown>)
        : {};
    const contextString = (key: string) =>
      typeof context[key] === 'string' ? (context[key] as string) : null;
    const isTest = context.test === true;

    const visit = this.visitAlerts ? await this.visitAlerts.loadVisit(row.scheduledJobId) : null;
    if (!visit || !this.visitAlerts) {
      this.logger.warn(`ECM alert skipped for ${exceptionId}: visit ${row.scheduledJobId} not found`);
      return 0;
    }
    const display = await this.visitAlerts.display();
    // An office user who recorded the attendance themselves is not alerted about it.
    const recorder = OFFICE_CAUSED_KINDS.has(row.kind) ? await this.manualAttendanceRecorder(row.scheduledJobId) : null;
    const message = ecmAlertBody({
      kind: row.kind,
      visit,
      display,
      carerName: await this.carerNameForAlert(row, context),
      startVarianceMinutes: row.ecmVisitEvaluation?.startVarianceMinutes,
      actualDurationMinutes: row.ecmVisitEvaluation?.actualDurationMinutes,
      plannedDurationMinutes: row.ecmVisitEvaluation?.plannedDurationMinutes,
      reasonLabel: contextString('reasonLabel'),
      carerNote: contextString('message') ?? contextString('note'),
      detail: row.detail,
      recordedByName: recorder?.name ?? null,
    });
    // RC4: care alerts (critical reading, body map, handover…) have no fixed kind label; their exception
    // title already leads with what happened ("Critical reading: SpO2 88 %"), so it is the title.
    // A3: a reason the carer gave goes in the title ("Unable to start visit: Client not home — Joan"),
    // so a cut-off bell preview still shows it.
    const testTitle = isTest && !row.title.startsWith('[TEST]');
    const reasonLabel = contextString('reasonLabel');
    const title = !ECM_KIND_LABEL[row.kind]
      ? visitAlertTitle(row.title, visit, testTitle)
      : reasonLabel
        ? visitAlertTitle(`${ecmKindLabel(row.kind)}: ${reasonLabel}`, visit, testTitle)
        : ecmAlertTitle(row.kind, visit, testTitle);

    // D6: urgent alerts follow their own settings; operational ones the Late visit alert switches.
    const tier = officeAlertTier(row.kind, context, route?.urgent);
    const policyScope = { serviceUserId: row.scheduledJob.serviceUserId };
    if (tier === 'URGENT') {
      channels.email = (await this.policy('URGENT_ALERT_EMAIL', policyScope, 'SEND')) === 'SEND';
      channels.text = (await this.policy('URGENT_ALERT_TEXT', policyScope, 'ON_CALL')) === 'ON_CALL';
    }
    const includeOrgWide =
      urgent ||
      tier === 'URGENT' ||
      (await this.policy('ALERT_ORG_WIDE_ROLES', {}, 'URGENT_ONLY')) === 'ALL';
    const locationId = row.scheduledJob.serviceUser.locationId ?? null;
    // Office users for the client's branch, not everyone (A6); admins per ALERT_ORG_WIDE_ROLES.
    const recipients =
      onlyTo ??
      (channels.notification || channels.email
        ? await this.visitAlerts.officeRecipients({
            locationId,
            excludeUserIds: [recorder?.userId],
            excludeCompanyWide: !includeOrgWide,
          })
        : []);

    let recipientCount = 0;
    if (channels.notification && this.notifications) {
      try {
        if (recipients.length) {
          const sent = await this.notifications.notifyUsers({
            recipientUserIds: recipients,
            type: isCarerSos
              ? NotificationType.SECURITY_ALERT
              : NotificationType.SCHEDULE_UNALLOCATED_VISIT,
            title,
            message,
            module: isCarerSos ? NotificationModule.SECURITY : NotificationModule.SCHEDULING,
            // An urgent kind (routing policy) is always critical in the bell.
            severity: urgent ? NotificationSeverity.CRITICAL : ecmAlertSeverity(row.kind),
            recordType: 'EcmException',
            recordId: exceptionId,
            kind: ecmNotificationKind(row.kind),
            subject: { type: VISIT_SUBJECT, id: row.scheduledJobId },
            dedupeKey: `ecm-exception:${exceptionId}`,
            metadata: {
              kind: row.kind,
              scheduledJobId: row.scheduledJobId,
              href: visitAlertHref(visit, display),
              // The admin rings / opens the popup from these flags, so routing policy
              // lives on the server only (it used to keep its own kind lists).
              urgent,
              dialog,
              ...(isTest ? { test: true } : {}),
            },
          });
          recipientCount = sent.recipientCount;
          if (sent.id && !sent.deduped && !onlyTo && (channels.email || channels.text)) {
            await this.visitAlerts.sendChannels({
              kind: ecmNotificationKind(row.kind),
              title,
              message,
              href: visitAlertHref(visit, display),
              recipientUserIds: recipients,
              email: channels.email,
              text: channels.text,
            });
          }
          // A later stage replaces an earlier one ("not started" then "potential missed" then "confirmed missed").
          await this.visitAlerts.reconcileSafe(row.scheduledJobId);
        } else {
          this.logger.warn(
            `ECM notify skipped for ${exceptionId}: no active office users for the visit branch`,
          );
        }
      } catch (err) {
        this.logger.warn(
          `ECM notify failed for ${exceptionId}: ${String(err)}`,
        );
      }
    }

    if (onlyTo) {
      // Test alerts never go out by email or text.
      this.logger.log(
        `ECM test alert routed exception=${exceptionId} recipients=${recipientCount}`,
      );
      return recipientCount;
    }
    // A6: the on-call manager is texted about urgent alerts (setting URGENT_ALERT_TEXT); email and the
    // texts office users chose in their preferences go out with the bell alert above.
    const outside: Record<string, unknown> = {};
    if (channels.text && tier === 'URGENT' && this.delivery) {
      outside.text = await this.delivery.textOnCall(locationId, `CareFlow urgent: ${title}. ${message}`.slice(0, 450));
    }

    this.logger.log(
      `ECM alert routed exception=${exceptionId} tier=${tier} channels=${JSON.stringify(channels)} recipients=${recipientCount} outside=${JSON.stringify(outside)}`,
    );
    return recipientCount;
  }

  /** The office user who recorded the latest manual check-in/out on this visit (from the event approvedBy note). */
  private async manualAttendanceRecorder(scheduledJobId: string): Promise<{ userId: string; name: string } | null> {
    const event = await this.prisma.visitAttendanceEvent.findFirst({
      where: { scheduledJobId, verificationMethod: 'MANUAL_OFFICE', supersededByResetId: null },
      orderBy: { createdAt: 'desc' },
      select: { notes: true },
    });
    const userId = event?.notes?.match(/approvedBy:([0-9a-f-]{36})/i)?.[1];
    if (!userId) return null;
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { firstName: true, lastName: true, email: true },
    });
    if (!user) return { userId, name: 'Someone in the office' };
    return { userId, name: [user.firstName, user.lastName].filter(Boolean).join(' ').trim() || user.email };
  }

  /**
   * Carer the alert is about: the one named on the exception (SOS, outside-area,
   * unable-to-start, area lock), else carers who clocked in, else the allocated
   * carers (lead first).
   */
  private async carerNameForAlert(
    row: AlertExceptionRow,
    context: Record<string, unknown>,
  ): Promise<string | null> {
    if (
      typeof context.employeeName === 'string' &&
      context.employeeName.trim()
    ) {
      return context.employeeName.trim();
    }
    const directId =
      (typeof context.employeeId === 'string' && context.employeeId) ||
      row.visitAreaLock?.employeeId ||
      row.checkInMethodGrant?.employeeId ||
      null;

    let employeeIds: string[];
    if (directId) {
      employeeIds = [directId];
    } else {
      const allocations = row.scheduledJob.allocations ?? [];
      const clockedIn = allocations.filter((a) => a.actualStartDateTime);
      employeeIds = (clockedIn.length ? clockedIn : allocations)
        .slice()
        .sort((a, b) => Number(b.isLeadCarer) - Number(a.isLeadCarer))
        .map((a) => a.employeeId);
    }
    employeeIds = [...new Set(employeeIds)];
    if (!employeeIds.length) return null;

    const details = await this.prisma.employeePersonalDetail.findMany({
      where: { employeeId: { in: employeeIds } },
      select: { employeeId: true, firstName: true, lastName: true },
    });
    const byId = new Map(
      details.map((d) => [d.employeeId, `${d.firstName} ${d.lastName}`.trim()]),
    );
    const names = employeeIds
      .map((id) => byId.get(id))
      .filter(Boolean) as string[];
    return names.length ? names.join(' & ') : null;
  }
}
