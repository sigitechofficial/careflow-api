import { Injectable, Logger, Optional } from '@nestjs/common';
import {
  MedicationAdministrationStatus,
  NotificationModule,
  NotificationSeverity,
  NotificationType,
} from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';
import {
  formatNotificationDate,
  formatNotificationTime,
  loadNotificationDisplay,
} from '../common/utils/notification-display.util';
import { resolveManagerUserIds } from '../notifications/resolve-manager-recipients';
import { clientDisplayName } from '../notifications/visit-alert-text.util';

const STATUS_LABEL: Record<MedicationAdministrationStatus, string> = {
  GIVEN: 'given',
  NOT_GIVEN: 'not given',
  REFUSED: 'refused',
  MISSED: 'missed',
  HELD: 'held',
  CANCELLED: 'cancelled',
  PENDING: 'pending',
};

/**
 * Optional notification fan-out for medication safety events.
 * Recipients: the service user's key worker + named nurse, and managers for the
 * service user's branch (same audience as care plan review reminders), minus
 * whoever recorded the event.
 * Never throws: failures are logged and ignored so MAR writes are not blocked.
 */
@Injectable()
export class MedicationNotificationHook {
  private readonly logger = new Logger(MedicationNotificationHook.name);

  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly notifications?: NotificationsService,
  ) {}

  /**
   * One office alert per MAR event when it is missed/refused, involves a
   * controlled medication, or is a PRN dose given over its limits. Other outcomes
   * are ignored.
   */
  async notifyAdministrationEvent(params: {
    eventId: string;
    serviceUserId: string;
    medicationName: string;
    status: MedicationAdministrationStatus;
    controlled: boolean;
    /** Set when a PRN dose was given inside the minimum gap or over the 24h maximum. */
    prnOverLimitDetail?: string | null;
    occurredAt?: Date | null;
    actorUserId?: string | null;
    actorEmployeeId?: string | null;
    metadata?: Record<string, unknown>;
    /** PRN doses are taken when needed, so not giving one is not a missed required dose. */
    isPrn?: boolean;
    timeCritical?: boolean;
    /** Set when a scheduled dose was given outside its window (minutes from due, negative = early). */
    outsideWindowMinutes?: number | null;
    timingExceptionReason?: string | null;
  }): Promise<void> {
    const missed = params.status === MedicationAdministrationStatus.MISSED;
    const refused = params.status === MedicationAdministrationStatus.REFUSED;
    const overLimit = params.prnOverLimitDetail?.trim() || null;
    // A required (scheduled) dose recorded as not given, held or cancelled alerts the office when
    // Settings › Alerts › "Required medication not given" is on (JRY-80). Missed and refused doses
    // always alert, as before.
    const notGiven =
      !params.isPrn &&
      (params.status === MedicationAdministrationStatus.NOT_GIVEN ||
        params.status === MedicationAdministrationStatus.HELD ||
        params.status === MedicationAdministrationStatus.CANCELLED) &&
      (await this.requiredNotGivenAlertOn());
    const offWindow = params.outsideWindowMinutes != null;
    if (!this.notifications) return;
    // A correction replaces an earlier record: that record's alert is answered (NTF-034).
    await this.resolveCorrected(params.serviceUserId);
    if (!missed && !refused && !notGiven && !offWindow && !params.controlled && !overLimit) return;

    try {
      const su = await this.prisma.serviceUser.findFirst({
        where: { id: params.serviceUserId, deletedAt: null },
        select: {
          firstName: true,
          lastName: true,
          preferredName: true,
          keyWorkerId: true,
          namedNurseId: true,
          locationId: true,
        },
      });
      if (!su) return;

      const recipientIds = new Set<string>(
        await resolveManagerUserIds(this.prisma, { locationId: su.locationId }),
      );
      for (const employeeId of [su.keyWorkerId, su.namedNurseId]) {
        if (!employeeId) continue;
        const uid = await this.userIdForEmployee(employeeId);
        if (uid) recipientIds.add(uid);
      }
      if (params.actorUserId) recipientIds.delete(params.actorUserId);
      if (params.actorEmployeeId) {
        const actorUid = await this.userIdForEmployee(params.actorEmployeeId);
        if (actorUid) recipientIds.delete(actorUid);
      }
      if (!recipientIds.size) return;

      // The client is named once, in the title; the body says what, when and why (NTF-034).
      const client = clientDisplayName(su);
      const statusLabel = STATUS_LABEL[params.status] ?? params.status.toLowerCase();
      const cd = params.controlled ? ' (controlled drug)' : '';
      const critical = params.timeCritical ? 'Time-critical medication' : 'Medication';
      const offBy = offWindow
        ? `${Math.abs(params.outsideWindowMinutes!)} min ${params.outsideWindowMinutes! < 0 ? 'early' : 'late'}`
        : '';
      // One alert per MAR record, titled by its most serious part; a controlled drug says so in
      // every title (one over-limit controlled dose used to read only "PRN given over limit").
      const { kind, event } = missed
        ? { kind: 'medication.missed', event: `${critical} missed` }
        : refused
          ? { kind: 'medication.refused', event: `${critical} refused` }
          : notGiven
            ? { kind: 'medication.not_given', event: `${critical} not given` }
            : offWindow
              ? { kind: 'medication.off_window', event: `${critical} given ${offBy}` }
              : overLimit
                ? { kind: 'medication.prn_over_limit', event: 'PRN given over its limit' }
                : { kind: 'medication.controlled_given', event: 'Controlled drug given' };
      const title = `${event}${kind === 'medication.controlled_given' ? '' : cd} — ${client}`;

      let when = '';
      if (params.occurredAt) {
        const display = await loadNotificationDisplay(this.prisma);
        when = ` at ${formatNotificationTime(params.occurredAt, display)} on ${formatNotificationDate(params.occurredAt, display)}`;
      }
      const reason = offWindow && params.timingExceptionReason ? ` Reason: ${params.timingExceptionReason}.` : '';
      const message = `${params.medicationName} ${statusLabel}${when}.${overLimit ? ` ${overLimit.replace(/\.$/, '')}.` : ''}${reason}`;

      // Severity by what the office must do: a routine controlled "given" is a record to see (it is
      // in the CD register); a dose missed, refused, not given or off time is to act on.
      const severity =
        kind === 'medication.controlled_given'
          ? NotificationSeverity.INFO
          : params.timeCritical && (missed || refused || notGiven || offWindow)
            ? NotificationSeverity.CRITICAL
            : params.controlled && overLimit
              ? NotificationSeverity.CRITICAL
              : NotificationSeverity.WARNING;

      await this.notifications.notifyUsers({
        recipientUserIds: [...recipientIds],
        type: NotificationType.MEDICATION_ALERT,
        title,
        message,
        module: NotificationModule.SERVICE_CARE,
        severity,
        recordType: 'MedicationAdministrationEvent',
        recordId: params.eventId,
        kind,
        subject: { type: 'MedicationAdministrationEvent', id: params.eventId },
        dedupeKey: `mar-event:${params.eventId}`,
        metadata: {
          // Opens Medication › Exceptions (missed, refused and over-limit doses).
          href: '/medication/exceptions',
          serviceUserId: params.serviceUserId,
          status: params.status,
          controlledMedication: params.controlled,
          prnOverLimit: Boolean(overLimit),
          ...(params.metadata ?? {}),
        },
      });
    } catch (err) {
      this.logger.warn(`Medication notification failed: ${(err as Error).message}`);
    }
  }

  /**
   * Controlled-drug register (JRY-81): the ledger balance went below zero, so more was given than
   * the register shows received. Always alerts the branch managers; it is a stock discrepancy.
   */
  async notifyStockDiscrepancy(params: {
    serviceUserId: string;
    medicationId: string;
    medicationName: string;
    balance: number;
  }): Promise<void> {
    if (!this.notifications) return;
    try {
      const su = await this.prisma.serviceUser.findFirst({
        where: { id: params.serviceUserId, deletedAt: null },
        select: { firstName: true, lastName: true, preferredName: true, locationId: true },
      });
      if (!su) return;
      const recipientUserIds = await resolveManagerUserIds(this.prisma, { locationId: su.locationId });
      if (!recipientUserIds.length) return;
      await this.notifications.notifyUsers({
        recipientUserIds,
        type: NotificationType.MEDICATION_ALERT,
        title: `Controlled drug stock discrepancy — ${clientDisplayName(su)}`,
        message: `${params.medicationName}: the register balance is ${params.balance}. More has been recorded as given than received. Count the stock and record a count correction with a witness.`,
        module: NotificationModule.SERVICE_CARE,
        severity: NotificationSeverity.CRITICAL,
        recordType: 'ServiceUserMedication',
        recordId: params.medicationId,
        kind: 'medication.stock_discrepancy',
        subject: { type: 'ServiceUserMedication', id: params.medicationId },
        // One open discrepancy per medication, kept up to date with the latest balance.
        dedupeKey: `cd-stock:${params.medicationId}`,
        refreshOpen: true,
        metadata: { serviceUserId: params.serviceUserId, medicationId: params.medicationId, balance: params.balance, href: '/medication/exceptions' },
      });
    } catch (err) {
      this.logger.warn(`Stock discrepancy notification failed: ${(err as Error).message}`);
    }
  }

  /**
   * Corrected MAR records (append-only: the old record is superseded, JRY-78): an open alert about
   * the replaced record is resolved, so the bell never shows "missed" for a dose that was in fact given.
   */
  private async resolveCorrected(serviceUserId: string): Promise<void> {
    if (!this.notifications) return;
    try {
      const open = await this.prisma.notification.findMany({
        where: {
          resolvedAt: null,
          recordType: 'MedicationAdministrationEvent',
          kind: { startsWith: 'medication.' },
          metadata: { path: ['serviceUserId'], equals: serviceUserId },
        },
        select: { id: true, recordId: true },
        take: 200,
      });
      const ids = open.map((n) => n.recordId).filter((x): x is string => Boolean(x));
      if (!ids.length) return;
      const replaced = await this.prisma.medicationAdministrationEvent.findMany({
        where: { id: { in: ids }, supersededAt: { not: null } },
        select: { id: true },
      });
      const replacedIds = new Set(replaced.map((r) => r.id));
      const toResolve = open.filter((n) => n.recordId && replacedIds.has(n.recordId)).map((n) => n.id);
      if (toResolve.length) await this.notifications.resolve({ ids: toResolve, reason: 'The record was corrected' });
    } catch (err) {
      this.logger.warn(`Medication alert resolve failed: ${(err as Error).message}`);
    }
  }

  /** Settings › Alerts › "Required medication not given" (default on). */
  private async requiredNotGivenAlertOn(): Promise<boolean> {
    const row = await this.prisma.organisationGeneralSettings.findFirst({
      select: { alertRequiredMedicationNotGiven: true },
    });
    return row?.alertRequiredMedicationNotGiven ?? true;
  }

  private async userIdForEmployee(employeeId: string): Promise<string | null> {
    const emp = await this.prisma.employee.findFirst({
      where: { id: employeeId, deletedAt: null },
      include: { personalDetail: { select: { email: true } } },
    });
    const email = emp?.personalDetail?.email?.trim();
    if (!email) return null;
    const user = await this.prisma.user.findFirst({
      where: { email: { equals: email, mode: 'insensitive' }, deletedAt: null, isActive: true },
      select: { id: true },
    });
    return user?.id ?? null;
  }
}
