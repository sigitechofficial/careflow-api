import { OfficeRemindersJob } from './office-reminders.job';
import { NotificationKindSettingsService } from './notification-kind-settings.service';
import { AuditLogsService } from '../audit-logs/audit-logs.service';

/** NTF-037 (visit with no carer), NTF-038 (CQC deadlines), kind settings with numbers, NTF-035 (views). */
describe('office reminders', () => {
  const now = new Date('2026-12-09T09:00:00Z');
  function make(prismaOver: Record<string, unknown> = {}) {
    const prisma: any = {
      notificationKindSetting: { findUnique: jest.fn().mockResolvedValue({ config: { hoursBefore: 12 } }) },
      organisationGeneralSettings: { findFirst: jest.fn().mockResolvedValue({ domLateVisitAlertEmail: true, domLateVisitAlertText: false }) },
      scheduledJob: { findMany: jest.fn().mockResolvedValue([{ id: 'job-1', scheduledStartDateTime: new Date('2026-12-09T17:00:00Z') }]) },
      notification: { findMany: jest.fn().mockResolvedValue([]) },
      cqcNotification: { findMany: jest.fn().mockResolvedValue([]), findUnique: jest.fn() },
      role: { findMany: jest.fn().mockResolvedValue([{ id: 'r', name: 'Manager' }]) },
      userRole: { findMany: jest.fn().mockResolvedValue([{ userId: 'mgr', roleId: 'r' }]) },
      userLocation: { findMany: jest.fn().mockResolvedValue([]) },
      ...prismaOver,
    };
    const notifications: any = {
      isKindEnabled: jest.fn().mockResolvedValue(true),
      notifyUsers: jest.fn().mockResolvedValue({ id: 'n1', recipientCount: 1 }),
      resolve: jest.fn().mockResolvedValue(1),
    };
    const visitAlerts: any = {
      display: jest.fn().mockResolvedValue({ timeZone: 'Europe/London', dateFormat: 'DD_MM_YYYY' }),
      loadVisit: jest.fn().mockResolvedValue({
        scheduledJobId: 'job-1', clientName: 'Margaret Okafor-Test', plannedStart: new Date('2026-12-09T17:00:00Z'),
        plannedEnd: new Date('2026-12-09T18:00:00Z'), carerNames: [], visitRef: null, locationId: 'loc',
      }),
      officeRecipients: jest.fn().mockResolvedValue(['office-1']),
      sendChannels: jest.fn().mockResolvedValue({ emailed: 1, texted: 0 }),
    };
    return { prisma, notifications, visitAlerts, job: new OfficeRemindersJob(prisma, notifications, visitAlerts) };
  }

  it('warns the visit’s branch office about a visit with no carer, within the configured hours, once per start time', async () => {
    const t = make();
    await t.job.unallocatedVisits(now);
    const where = t.prisma.scheduledJob.findMany.mock.calls[0][0].where;
    expect(where.scheduledStartDateTime.lte).toEqual(new Date('2026-12-09T21:00:00Z')); // 12 hours, from Settings › Alerts
    expect(t.notifications.notifyUsers).toHaveBeenCalledWith(
      expect.objectContaining({
        recipientUserIds: ['office-1'],
        kind: 'visit.unallocated',
        title: 'Visit has no carer — Margaret Okafor-Test',
        message: 'Planned 09/12/2026, 17:00–18:00. Allocate a carer in the rota.',
        dedupeKey: 'visit-unallocated:job-1:2026-12-09T17:00:00.000Z',
      }),
    );
    // Email follows the Dom Care setting, like the other visit alerts.
    expect(t.visitAlerts.sendChannels).toHaveBeenCalledWith(expect.objectContaining({ kind: 'visit.unallocated', email: true, text: false }));
  });

  it('CQC: "due" before the target, "overdue" after it (replacing "due"), resolved once submitted', async () => {
    const t = make({
      cqcNotification: {
        findMany: jest.fn().mockResolvedValue([
          { id: 'c-due', type: 'DEATH', dueAt: new Date('2026-12-09T12:00:00Z'), locationId: 'loc' },
          { id: 'c-late', type: 'DEATH', dueAt: new Date('2026-12-09T08:00:00Z'), locationId: 'loc' },
        ]),
        findUnique: jest.fn().mockResolvedValue({ status: 'SUBMITTED' }),
      },
    });
    t.prisma.notification.findMany
      .mockResolvedValueOnce([{ id: 'old', subjectId: 'c-sent' }]) // open ones to check
      .mockResolvedValue([{ id: 'due-notice' }]); // earlier "due" for the overdue one
    const out = await t.job.cqcDeadlines(now);
    expect(t.notifications.resolve).toHaveBeenCalledWith({ ids: ['old'], reason: 'Now submitted' });
    const calls = t.notifications.notifyUsers.mock.calls.map((c: any) => c[0]);
    expect(calls[0]).toMatchObject({ title: expect.stringMatching(/^CQC notification due: /), severity: 'WARNING', dedupeKey: 'cqc-deadline:c-due:due' });
    expect(calls[1]).toMatchObject({ title: expect.stringMatching(/^CQC notification overdue: /), severity: 'CRITICAL', dedupeKey: 'cqc-deadline:c-late:overdue' });
    expect(t.notifications.resolve).toHaveBeenCalledWith({ ids: ['due-notice'], reason: 'Now overdue' });
    expect(out).toMatchObject({ due: 1, overdue: 1, resolved: 1 });
  });
});

describe('alert settings with a number', () => {
  it('saves a number within its limits, refuses one outside, and audits the change', async () => {
    const prisma: any = {
      notificationKindSetting: { findUnique: jest.fn().mockResolvedValue(null), upsert: jest.fn().mockImplementation(({ create }) => create) },
    };
    const audit: any = { logAudit: jest.fn() };
    const svc = new NotificationKindSettingsService(prisma, audit);
    const user: any = { id: 'u1', roleKeys: ['MANAGER'] };
    await expect(svc.update(user, 'visit.unallocated', true, null, { hoursBefore: 500 })).rejects.toThrow(/between 1 and 168/);
    await svc.update(user, 'visit.unallocated', true, null, { hoursBefore: 12 });
    expect(prisma.notificationKindSetting.upsert.mock.calls[0][0].create).toMatchObject({ config: { hoursBefore: 12 } });
    expect(audit.logAudit.mock.calls[0][0].description).toBe('Turned on the "Visit has no carer" alert (Hours before the visit: 12)');
  });
});

describe('audit log views (NTF-035)', () => {
  it('writes the first view and not the identical repeats within a minute', async () => {
    const create = jest.fn().mockResolvedValue({ id: 'a' });
    const svc = new AuditLogsService({ auditLog: { create } } as never);
    const view = { userId: 'u1', module: 'SCHEDULING', action: 'schedule_timeline_viewed', eventType: 'VIEW' as never, recordType: 'ScheduledJob', recordId: 'j1' };
    await svc.logAudit(view);
    await svc.logAudit(view);
    await svc.logAudit(view);
    await svc.logAudit({ ...view, recordId: 'j2' });
    await svc.logAudit({ ...view, action: 'schedule_timeline_updated', eventType: 'UPDATE' as never });
    await svc.logAudit({ ...view, action: 'schedule_timeline_updated', eventType: 'UPDATE' as never });
    expect(create).toHaveBeenCalledTimes(4); // j1 once, j2 once, both updates
  });
});

describe('medication doses no visit covers (JRY-144 / D20)', () => {
  function make(meds: unknown[], open: Array<{ id: string; subjectId: string }> = [], medAfter: Record<string, unknown> | null = null) {
    const prisma: any = {
      serviceUserMedication: { findMany: jest.fn().mockResolvedValue(meds), findUnique: jest.fn().mockResolvedValue(medAfter) },
      notification: { findMany: jest.fn().mockResolvedValue(open) },
      serviceUser: { findFirst: jest.fn().mockResolvedValue({ firstName: 'Doris', lastName: 'Clarke', preferredName: null, locationId: 'loc' }) },
      serviceUserVisitPlan: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'plan',
          slots: [{ slotCode: 'AM', daysOfWeek: [0, 1, 2, 3, 4, 5, 6], plannedStartTime: '08:00', plannedEndTime: '09:00', scheduleFrequency: 'WEEKLY', isEnabled: true }],
        }),
      },
      role: { findMany: jest.fn().mockResolvedValue([{ id: 'r', name: 'Manager' }]) },
      userRole: { findMany: jest.fn().mockResolvedValue([{ userId: 'mgr', roleId: 'r' }]) },
      userLocation: { findMany: jest.fn().mockResolvedValue([]) },
    };
    const notifications: any = {
      isKindEnabled: jest.fn().mockResolvedValue(true),
      notifyUsers: jest.fn().mockResolvedValue({ id: 'n1', recipientCount: 1 }),
      resolve: jest.fn().mockResolvedValue(1),
    };
    return { prisma, notifications, job: new OfficeRemindersJob(prisma, notifications) };
  }
  const med = (over: Record<string, unknown> = {}) => ({
    id: 'm1', serviceUserId: 'su1', medicationName: 'Metformin 500mg', doseCoverageResolution: 'VISIT_TO_BE_ADDED',
    doseCoverageNote: 'Lunch visit being arranged', schedules: [{ dueTime: '08:30', daysOfWeek: [] }, { dueTime: '13:00', daysOfWeek: [] }], ...over,
  });

  it('alerts the branch managers once per medicine, naming the uncovered time and the arrangement', async () => {
    const t = make([med()]);
    await expect(t.job.medicationDosesWithoutVisit()).resolves.toMatchObject({ alerted: 1 });
    expect(t.notifications.notifyUsers).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'medication.dose_no_visit',
        title: 'Medication dose has no visit — Doris Clarke',
        message: 'Metformin 500mg at 13:00 (every day). A visit is to be added: Lunch visit being arranged. Add a visit at that time or move the dose time.',
        dedupeKey: 'dose-no-visit:m1',
        refreshOpen: true,
      }),
    );
  });

  it('family or self is an arrangement, not a gap: no alert', async () => {
    const t = make([med({ doseCoverageResolution: 'FAMILY_OR_SELF' })]);
    await t.job.medicationDosesWithoutVisit();
    expect(t.notifications.notifyUsers).not.toHaveBeenCalled();
  });

  it('resolves the open alert once every time falls in a visit', async () => {
    const t = make([med({ schedules: [{ dueTime: '08:30', daysOfWeek: [] }] })], [{ id: 'open-1', subjectId: 'm1' }], {
      status: 'ACTIVE', deletedAt: null, isActive: true, doseCoverageResolution: 'VISIT_TO_BE_ADDED',
    });
    await t.job.medicationDosesWithoutVisit();
    expect(t.notifications.notifyUsers).not.toHaveBeenCalled();
    expect(t.notifications.resolve).toHaveBeenCalledWith({ ids: ['open-1'], reason: 'Every dose time now falls in a visit' });
  });
});
