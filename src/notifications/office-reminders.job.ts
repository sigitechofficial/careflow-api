import { Injectable, Logger, Optional } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import {
  AllocationStatus,
  CqcNotificationStatus,
  MedicationKind,
  MedicationRecordStatus,
  NotificationModule,
  NotificationSeverity,
  NotificationType,
  ScheduledJobStatus,
} from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { NotificationsService } from './notifications.service';
import { VisitAlertsService, VISIT_SUBJECT } from './visit-alerts.service';
import { visitAlertTitle, visitWhen } from './visit-alert-text.util';
import {
  CQC_DEADLINE_KIND,
  MEDICATION_DOSE_NO_VISIT_KIND,
  ON_CALL_COVER_GAP_KIND,
  VISIT_UNALLOCATED_KIND,
  kindConfigNumber,
} from './notification-kinds';
import { OnCallCoverService } from '../on-call/on-call-cover.service';
import { IncidentActionOverdueService } from '../incidents/incident-action-overdue.service';
import { StaffDocumentReviewService } from '../employee-compliance/staff-document-review.service';
import { SYSTEM_ROLE } from '../common/auth/system-roles';
import { clientDisplayName } from './visit-alert-text.util';
import { assessVisitCoverage } from '../medication-schedules/medication-visit-coverage.util';
import { resolveManagerUserIds } from './resolve-manager-recipients';
import { formatNotificationDateTime } from '../common/utils/notification-display.util';
import { ServiceUserCalendarNotificationHook } from '../service-user-calendar/service-user-calendar-notification.hook';
import { typeSpec } from '../cqc-notifications/cqc-notification-types.util';
import { JobHandler } from '../jobs/job-handler.registry';
import { JobRunner, runCronTick } from '../jobs/job-runner.service';
import { jobSuccess, type JobOutcome } from '../jobs/job-run.types';

const ACTIVE_ALLOCATION: AllocationStatus[] = [
  AllocationStatus.PENDING_CONFIRMATION,
  AllocationStatus.ALLOCATED,
  AllocationStatus.CONFIRMED,
];
const NOT_ON_ROTA: ScheduledJobStatus[] = [
  ScheduledJobStatus.CANCELLED,
  ScheduledJobStatus.CALLED_OFF,
  ScheduledJobStatus.COMPLETED,
  ScheduledJobStatus.DRAFT,
];
const OPEN_CQC: CqcNotificationStatus[] = [CqcNotificationStatus.DRAFT, CqcNotificationStatus.READY];
const CQC_SUBJECT = 'CqcNotification';

/**
 * Office reminders, every five minutes (NTF-031, NTF-037, NTF-038):
 * - client calendar reminders at their reminder time;
 * - "Visit has no carer" a set time before an unallocated visit (Settings › Alerts, default 24 hours),
 *   so the problem is seen before it turns into a "potential missed visit";
 * - incident actions past their due date, when the organisation switched that alert on (SET-2);
 * - tasks for staff documents waiting for approval are kept right (a catch-up, without notices);
 * - CQC statutory notifications coming due (default 6 hours before) and overdue, until submitted.
 */
@Injectable()
export class OfficeRemindersJob {
  private readonly logger = new Logger(OfficeRemindersJob.name);

  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly notifications?: NotificationsService,
    @Optional() private readonly visitAlerts?: VisitAlertsService,
    @Optional() private readonly calendar?: ServiceUserCalendarNotificationHook,
    @Optional() private readonly jobRunner?: JobRunner,
    @Optional() private readonly onCallCover?: OnCallCoverService,
    @Optional() private readonly incidentActions?: IncidentActionOverdueService,
    @Optional() private readonly staffDocuments?: StaffDocumentReviewService,
  ) {}

  @Cron('*/5 * * * *', { timeZone: 'UTC' })
  async handle(): Promise<void> {
    await runCronTick(this.jobRunner, 'office-reminders', () => this.run());
  }

  @JobHandler('office-reminders')
  async run(now = new Date()): Promise<JobOutcome> {
    const calendar = (await this.calendar?.runReminders(now).catch(() => null)) ?? null;
    const unallocated = await this.unallocatedVisits(now).catch((e) => {
      this.logger.warn(`Unallocated visit alerts failed: ${String(e)}`);
      return null;
    });
    const cqc = await this.cqcDeadlines(now).catch((e) => {
      this.logger.warn(`CQC deadline alerts failed: ${String(e)}`);
      return null;
    });
    // Hourly (the first run of each hour): it reads every regular medicine against the visit plan.
    const doseCoverage =
      now.getUTCMinutes() < 5
        ? await this.medicationDosesWithoutVisit().catch((e) => {
            this.logger.warn(`Medication dose coverage alerts failed: ${String(e)}`);
            return null;
          })
        : null;
    // Hourly too: on-call gaps change only when shifts or the settings change.
    const onCallGaps =
      now.getUTCMinutes() < 5
        ? await this.onCallCoverGaps(now).catch((e) => {
            this.logger.warn(`On-call cover alerts failed: ${String(e)}`);
            return null;
          })
        : null;
    const incidentActions =
      (await this.incidentActions?.run(now).catch((e) => {
        this.logger.warn(`Overdue incident action alerts failed: ${String(e)}`);
        return null;
      })) ?? null;
    // Every quarter of an hour: tasks for staff documents waiting for approval (no notices from here).
    const staffDocuments =
      now.getUTCMinutes() % 15 < 5
        ? ((await this.staffDocuments?.catchUp().catch((e) => {
            this.logger.warn(`Staff document approval tasks failed: ${String(e)}`);
            return null;
          })) ?? null)
        : null;
    return jobSuccess({ calendar, unallocated, cqc, doseCoverage, onCallGaps, incidentActions, staffDocuments });
  }

  /** Visits starting soon with nobody allocated: one alert per visit and start time, to its branch's office. */
  async unallocatedVisits(now = new Date()): Promise<{ alerted: number }> {
    if (!this.notifications || !this.visitAlerts) return { alerted: 0 };
    if (!(await this.notifications.isKindEnabled(VISIT_UNALLOCATED_KIND))) return { alerted: 0 };
    const hours = await kindConfigNumber(this.prisma, VISIT_UNALLOCATED_KIND, 'hoursBefore', 24);
    const jobs = await this.prisma.scheduledJob.findMany({
      where: {
        deletedAt: null,
        isActive: true,
        status: { notIn: NOT_ON_ROTA },
        scheduledStartDateTime: { gt: now, lte: new Date(now.getTime() + hours * 3_600_000) },
        allocations: { none: { deletedAt: null, isActive: true, status: { in: ACTIVE_ALLOCATION } } },
      },
      select: { id: true, scheduledStartDateTime: true },
      orderBy: { scheduledStartDateTime: 'asc' },
      take: 200,
    });
    const display = await this.visitAlerts.display();
    // Same email/text switches as the other visit alerts (Dom Care settings), per person (NTF-024).
    const org = await this.prisma.organisationGeneralSettings.findFirst({
      select: { domLateVisitAlertEmail: true, domLateVisitAlertText: true },
    });
    let alerted = 0;
    for (const job of jobs) {
      const visit = await this.visitAlerts.loadVisit(job.id);
      if (!visit) continue;
      const recipients = await this.visitAlerts.officeRecipients({ locationId: visit.locationId });
      if (!recipients.length) continue;
      const sent = await this.notifications.notifyUsers({
        recipientUserIds: recipients,
        type: NotificationType.SCHEDULE_UNALLOCATED_VISIT,
        title: visitAlertTitle('Visit has no carer', visit),
        message: `Planned ${visitWhen(visit, display)}. Allocate a carer in the rota.${visit.visitRef ? ` Visit ${visit.visitRef}.` : ''}`,
        module: NotificationModule.SCHEDULING,
        severity: NotificationSeverity.WARNING,
        recordType: 'ScheduledJob',
        recordId: job.id,
        kind: VISIT_UNALLOCATED_KIND,
        subject: { type: VISIT_SUBJECT, id: job.id },
        dedupeKey: `visit-unallocated:${job.id}:${job.scheduledStartDateTime.toISOString()}`,
        metadata: { kind: 'UNALLOCATED', scheduledJobId: job.id, href: `/scheduling/visits/${job.id}` },
      });
      if (sent.id && !sent.deduped) {
        alerted += 1;
        if (org?.domLateVisitAlertEmail || org?.domLateVisitAlertText) {
          await this.visitAlerts.sendChannels({
            kind: VISIT_UNALLOCATED_KIND,
            title: visitAlertTitle('Visit has no carer', visit),
            message: `Planned ${visitWhen(visit, display)}. Allocate a carer in the rota.`,
            href: `/scheduling/visits/${job.id}`,
            recipientUserIds: recipients,
            email: Boolean(org.domLateVisitAlertEmail),
            text: Boolean(org.domLateVisitAlertText),
          });
        }
      }
    }
    return { alerted };
  }

  /**
   * Regular medicines with dose times no visit covers (JRY-144 / D20): a carer never sees those doses,
   * so unless the family or the person gives them, nobody does. One alert per medicine to the branch
   * managers, kept up to date with which times are uncovered, resolved when every time falls in a visit,
   * the medicine stops, or the office records that the family or the person gives them.
   */
  async medicationDosesWithoutVisit(limit = 1000): Promise<{ alerted: number; resolved: number }> {
    const out = { alerted: 0, resolved: 0 };
    if (!this.notifications) return out;
    const meds = await this.prisma.serviceUserMedication.findMany({
      where: {
        deletedAt: null,
        isActive: true,
        status: MedicationRecordStatus.ACTIVE,
        medicationKind: { not: MedicationKind.PRN },
        schedules: { some: { deletedAt: null, isActive: true, dueTime: { not: null } } },
      },
      select: {
        id: true,
        serviceUserId: true,
        medicationName: true,
        doseCoverageResolution: true,
        doseCoverageNote: true,
        schedules: { where: { deletedAt: null, isActive: true, dueTime: { not: null } }, select: { dueTime: true, daysOfWeek: true } },
      },
      take: limit,
    });
    const openRows = await this.prisma.notification.findMany({
      where: { kind: MEDICATION_DOSE_NO_VISIT_KIND, resolvedAt: null },
      select: { id: true, subjectId: true },
    });
    const openByMed = new Map(openRows.map((n) => [n.subjectId, n.id]));
    const stillUncovered = new Set<string>();
    const enabled = await this.notifications.isKindEnabled(MEDICATION_DOSE_NO_VISIT_KIND);
    const bySu = new Map<string, typeof meds>();
    for (const m of meds) bySu.set(m.serviceUserId, [...(bySu.get(m.serviceUserId) ?? []), m]);

    for (const [serviceUserId, list] of bySu) {
      const su = await this.prisma.serviceUser.findFirst({
        where: { id: serviceUserId, deletedAt: null },
        select: { firstName: true, lastName: true, preferredName: true, locationId: true },
      });
      if (!su) continue;
      for (const m of list) {
        // The office said the family or the person gives these doses: an arrangement, not a gap.
        if (m.doseCoverageResolution === 'FAMILY_OR_SELF') continue;
        const coverage = await assessVisitCoverage(
          this.prisma,
          serviceUserId,
          m.schedules.map((s) => ({ dueTime: s.dueTime!, daysOfWeek: s.daysOfWeek })),
        );
        // No active visit plan: coverage cannot be judged, so nothing is raised (and nothing resolved).
        if (coverage.planStatus !== 'ACTIVE') {
          if (openByMed.has(m.id)) stillUncovered.add(m.id);
          continue;
        }
        if (!coverage.uncoveredCount) continue;
        stillUncovered.add(m.id);
        if (!enabled) continue;
        const recipients = await resolveManagerUserIds(this.prisma as never, { locationId: su.locationId });
        if (!recipients.length) continue;
        const arrangement =
          m.doseCoverageResolution === 'VISIT_TO_BE_ADDED'
            ? ` A visit is to be added${m.doseCoverageNote ? `: ${m.doseCoverageNote.trim()}` : ''}.`
            : ' No carer will see these doses.';
        const sent = await this.notifications.notifyUsers({
          recipientUserIds: recipients,
          type: NotificationType.MEDICATION_ALERT,
          title: `Medication dose has no visit — ${clientDisplayName(su)}`,
          message: `${m.medicationName} at ${coverage.uncoveredSummary}.${arrangement} Add a visit at that time or move the dose time.`.slice(0, 1000),
          module: NotificationModule.SERVICE_CARE,
          severity: NotificationSeverity.WARNING,
          recordType: 'ServiceUserMedication',
          recordId: m.id,
          kind: MEDICATION_DOSE_NO_VISIT_KIND,
          subject: { type: 'ServiceUserMedication', id: m.id },
          // One per medicine, its words kept current as times or visits change.
          dedupeKey: `dose-no-visit:${m.id}`,
          refreshOpen: true,
          metadata: { serviceUserId, medicationId: m.id, uncovered: coverage.uncoveredSummary, href: `/service-users/${serviceUserId}/view` },
        });
        if (sent.id && !sent.deduped) out.alerted += 1;
      }
    }
    // Open alerts whose medicine is now covered, stopped, removed, or given by the family / person.
    for (const [medId, notificationId] of openByMed) {
      if (!medId || stillUncovered.has(medId)) continue;
      const med = await this.prisma.serviceUserMedication.findUnique({
        where: { id: medId },
        select: { status: true, deletedAt: true, isActive: true, doseCoverageResolution: true },
      });
      const reason = !med || med.deletedAt || !med.isActive || med.status !== MedicationRecordStatus.ACTIVE
        ? 'The medicine was stopped or removed'
        : med.doseCoverageResolution === 'FAMILY_OR_SELF'
          ? 'Recorded as given by the family or the person'
          : 'Every dose time now falls in a visit';
      out.resolved += await this.notifications.resolve({ ids: [notificationId], reason });
    }
    return out;
  }

  /**
   * OC-1: out-of-office hours in the coming days with no first-line on-call cover. One notice per
   * branch and gap to the Registered Manager and managers of the branch; resolved once covered (or
   * passed, or the warning is switched off in Care policies › On-call cover).
   */
  async onCallCoverGaps(now = new Date()): Promise<{ alerted: number; resolved: number }> {
    const out = { alerted: 0, resolved: 0 };
    if (!this.notifications || !this.onCallCover) return out;
    const report = await this.onCallCover.gaps(null, now);
    // Gaps come whole (real start and end), so a gap keeps its key from one check to the next.
    const keyOf = (g: { locationId: string; from: Date; to: Date }) =>
      `on-call-gap:${g.locationId}:${g.from.toISOString()}:${g.to.toISOString()}`;
    const current = new Set(report.gaps.map(keyOf));
    const open = await this.prisma.notification.findMany({
      where: { kind: ON_CALL_COVER_GAP_KIND, resolvedAt: null },
      select: { id: true, dedupeKey: true },
      take: 1000,
    });
    const stale = open.filter((n) => !n.dedupeKey || !current.has(n.dedupeKey)).map((n) => n.id);
    if (stale.length) out.resolved += await this.notifications.resolve({ ids: stale, reason: 'Covered or passed' });

    if (!report.gaps.length || !(await this.notifications.isKindEnabled(ON_CALL_COVER_GAP_KIND))) return out;
    const display = await (this.visitAlerts?.display() ?? Promise.resolve(null));
    const when = (d: Date) => (display ? formatNotificationDateTime(d, display) : d.toISOString());
    for (const gap of report.gaps) {
      const recipients = await resolveManagerUserIds(this.prisma as never, {
        locationId: gap.locationId,
        roleKeys: [SYSTEM_ROLE.REGISTERED_MANAGER, SYSTEM_ROLE.MANAGER],
      });
      if (!recipients.length) continue;
      const sent = await this.notifications.notifyUsers({
        recipientUserIds: recipients,
        type: NotificationType.SYSTEM_MESSAGE,
        title: `No on-call cover: ${gap.locationName}`,
        message: `Nobody is on call from ${when(gap.from)} to ${when(gap.to)}. A carer's SOS would reach nobody. Add an on-call shift.`,
        module: NotificationModule.SYSTEM,
        severity: NotificationSeverity.WARNING,
        recordType: 'Location',
        recordId: gap.locationId,
        kind: ON_CALL_COVER_GAP_KIND,
        subject: { type: 'Location', id: gap.locationId },
        dedupeKey: keyOf(gap),
        metadata: { href: '/on-call/rota', locationId: gap.locationId, from: gap.from.toISOString(), to: gap.to.toISOString() },
      });
      if (sent.id && !sent.deduped) out.alerted += 1;
    }
    return out;
  }

  /** CQC statutory notifications: "due" before the 24-hour target, "overdue" after it, resolved once sent. */
  async cqcDeadlines(now = new Date()): Promise<{ due: number; overdue: number; resolved: number }> {
    const out = { due: 0, overdue: 0, resolved: 0 };
    if (!this.notifications) return out;
    // Resolve what is no longer open.
    const open = await this.prisma.notification.findMany({
      where: { kind: CQC_DEADLINE_KIND, resolvedAt: null, subjectType: CQC_SUBJECT },
      select: { id: true, subjectId: true },
      take: 500,
    });
    for (const n of open) {
      if (!n.subjectId) continue;
      const row = await this.prisma.cqcNotification.findUnique({ where: { id: n.subjectId }, select: { status: true } });
      if (!row || !OPEN_CQC.includes(row.status)) {
        out.resolved += await this.notifications.resolve({
          ids: [n.id],
          reason: !row ? 'Removed' : `Now ${row.status.toLowerCase().replace('_', ' ')}`,
        });
      }
    }
    if (!(await this.notifications.isKindEnabled(CQC_DEADLINE_KIND))) return out;
    const hours = await kindConfigNumber(this.prisma, CQC_DEADLINE_KIND, 'hoursBefore', 6);
    const rows = await this.prisma.cqcNotification.findMany({
      where: { status: { in: OPEN_CQC }, dueAt: { lte: new Date(now.getTime() + hours * 3_600_000) } },
      select: { id: true, type: true, dueAt: true, locationId: true },
      take: 200,
    });
    const display = await (this.visitAlerts?.display() ?? Promise.resolve(null));
    for (const r of rows) {
      const overdue = r.dueAt.getTime() <= now.getTime();
      const label = typeSpec(r.type)?.label ?? 'Statutory notification';
      const recipients = await resolveManagerUserIds(this.prisma as never, { locationId: r.locationId });
      if (!recipients.length) continue;
      const due = display ? formatNotificationDateTime(r.dueAt, display) : r.dueAt.toISOString();
      const sent = await this.notifications.notifyUsers({
        recipientUserIds: recipients,
        type: NotificationType.SYSTEM_MESSAGE,
        title: `${overdue ? 'CQC notification overdue' : 'CQC notification due'}: ${label}`,
        message: overdue
          ? `It was due ${due}. Submit it to CQC now and record it in CQC notifications.`
          : `Due ${due}. Submit it to CQC and record it in CQC notifications.`,
        module: NotificationModule.SYSTEM,
        severity: overdue ? NotificationSeverity.CRITICAL : NotificationSeverity.WARNING,
        recordType: CQC_SUBJECT,
        recordId: r.id,
        kind: CQC_DEADLINE_KIND,
        subject: { type: CQC_SUBJECT, id: r.id },
        dedupeKey: `cqc-deadline:${r.id}:${overdue ? 'overdue' : 'due'}`,
        metadata: { href: '/governance/cqc-notifications', cqcNotificationId: r.id, stage: overdue ? 'OVERDUE' : 'DUE' },
      });
      if (sent.id && !sent.deduped) {
        if (overdue) {
          out.overdue += 1;
          const earlier = await this.prisma.notification.findMany({
            where: { kind: CQC_DEADLINE_KIND, subjectType: CQC_SUBJECT, subjectId: r.id, resolvedAt: null, id: { not: sent.id } },
            select: { id: true },
          });
          if (earlier.length) await this.notifications.resolve({ ids: earlier.map((e) => e.id), reason: 'Now overdue' });
        } else {
          out.due += 1;
        }
      }
    }
    return out;
  }
}
