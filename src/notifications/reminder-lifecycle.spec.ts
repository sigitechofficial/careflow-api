import { LearningNotificationHook } from '../learning/learning-notification.hook';
import { ComplianceExpiryRemindersService } from '../employee-compliance/compliance-expiry-reminders.service';

/** NTF-028 / NTF-029: reminders are sent once per stage, replaced by the next stage, and resolved when done. */
describe('learning notices', () => {
  function make() {
    const prisma: any = {
      employeePortalAccount: { findMany: jest.fn().mockResolvedValue([{ email: 'c@x.test' }]) },
      user: { findMany: jest.fn().mockResolvedValue([{ id: 'carer-user' }]) },
      organisationGeneralSettings: { findFirst: jest.fn().mockResolvedValue({ timezone: 'Europe/London', dateDisplayFormat: null }) },
      notification: { findMany: jest.fn().mockResolvedValue([]) },
      learningAssignment: { findUnique: jest.fn() },
      learningCertificate: { findUnique: jest.fn(), findFirst: jest.fn() },
    };
    const notifications: any = {
      notifyUsers: jest.fn().mockResolvedValue({ id: 'n1', recipientCount: 1 }),
      resolve: jest.fn().mockResolvedValue(1),
    };
    return { prisma, notifications, hook: new LearningNotificationHook(prisma, notifications) };
  }

  it('"due soon" is keyed per course and stage, so the nightly job cannot repeat it', async () => {
    const t = make();
    await t.hook.notifyDueOrOverdue({ employeeId: 'e1', courseTitle: 'Moving and handling', assignmentId: 'a1', eventType: 'DUE_SOON', dueAt: new Date('2026-12-20T00:00:00Z') });
    expect(t.notifications.notifyUsers).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'learning.due_soon',
        dedupeKey: 'learning:a1:DUE_SOON',
        subject: { type: 'LearningAssignment', id: 'a1' },
        title: 'Training due soon: Moving and handling',
        metadata: expect.objectContaining({ href: '/learning' }),
      }),
    );
  });

  it('"overdue" replaces "due soon" for the same course', async () => {
    const t = make();
    await t.hook.notifyDueOrOverdue({ employeeId: 'e1', courseTitle: 'Moving and handling', assignmentId: 'a1', eventType: 'OVERDUE' });
    expect(t.notifications.resolve).toHaveBeenCalledWith({
      subjectType: 'LearningAssignment',
      subjectId: 'a1',
      kinds: ['learning.due_soon'],
      reason: 'Now overdue',
    });
  });

  it('nightly: a completed course resolves its open notices; a renewed certificate resolves the old one', async () => {
    const t = make();
    t.prisma.notification.findMany.mockResolvedValue([
      { id: 'n-a', subjectType: 'LearningAssignment', subjectId: 'a1' },
      { id: 'n-c', subjectType: 'LearningCertificate', subjectId: 'c1' },
    ]);
    t.prisma.learningAssignment.findUnique.mockResolvedValue({ status: 'COMPLETED' });
    t.prisma.learningCertificate.findUnique.mockResolvedValue({ employeeId: 'e1', courseId: 'k1', issuedAt: new Date('2025-01-01') });
    t.prisma.learningCertificate.findFirst.mockResolvedValue({ id: 'c2' });
    await t.hook.reconcileOpen();
    expect(t.notifications.resolve).toHaveBeenCalledWith({ ids: ['n-a'], reason: 'Course completed' });
    expect(t.notifications.resolve).toHaveBeenCalledWith({ ids: ['n-c'], reason: 'Renewed: a new certificate was issued' });
  });
});

describe('compliance reminders', () => {
  it('a renewed document (later expiry date) resolves its open reminder', async () => {
    const prisma: any = {
      notification: { findMany: jest.fn().mockResolvedValue([{ id: 'n1', subjectId: 'r1', metadata: { expiryDate: '2026-12-01T00:00:00.000Z' } }]) },
      employeeCompliance: { findUnique: jest.fn().mockResolvedValue({ expiryDate: new Date('2029-12-01'), deletedAt: null, isActive: true }) },
    };
    const notifications: any = { resolve: jest.fn().mockResolvedValue(1) };
    const svc = new ComplianceExpiryRemindersService(prisma, {} as never, {} as never, notifications, {} as never, {} as never, {} as never);
    await expect(svc.reconcileOpenReminders()).resolves.toBe(1);
    expect(notifications.resolve).toHaveBeenCalledWith({ ids: ['n1'], reason: 'Renewed: a new expiry date was recorded' });
  });
});
