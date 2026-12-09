import { MedicationNotificationHook } from './medication-notification.hook';

/** NTF-034 / JRY-229: medication alert words, kinds, severity, and corrections. */
function make() {
  const prisma: any = {
    serviceUser: {
      findFirst: jest.fn().mockResolvedValue({
        firstName: 'Doris', lastName: 'Clarke', preferredName: null, keyWorkerId: null, namedNurseId: null, locationId: 'loc',
      }),
    },
    role: { findMany: jest.fn().mockResolvedValue([{ id: 'r', name: 'Manager' }]) },
    userRole: { findMany: jest.fn().mockResolvedValue([{ userId: 'mgr', roleId: 'r' }]) },
    userLocation: { findMany: jest.fn().mockResolvedValue([]) },
    organisationGeneralSettings: { findFirst: jest.fn().mockResolvedValue({ timezone: 'Europe/London', dateDisplayFormat: null, alertRequiredMedicationNotGiven: true }) },
    notification: { findMany: jest.fn().mockResolvedValue([]) },
    medicationAdministrationEvent: { findMany: jest.fn().mockResolvedValue([]) },
  };
  const notifications: any = { notifyUsers: jest.fn().mockResolvedValue({ id: 'n', recipientCount: 1 }), resolve: jest.fn() };
  return { prisma, notifications, hook: new MedicationNotificationHook(prisma, notifications) };
}

const at = new Date('2026-12-09T10:05:00Z');

describe('medication alerts', () => {
  it('three controlled PRN doses in one visit: one alert each, every title says controlled drug (JRY-229)', async () => {
    const t = make();
    await t.hook.notifyAdministrationEvent({ eventId: 'e1', serviceUserId: 'su', medicationName: 'Codeine 30mg', status: 'GIVEN' as never, controlled: true, isPrn: true, occurredAt: at });
    await t.hook.notifyAdministrationEvent({ eventId: 'e2', serviceUserId: 'su', medicationName: 'Codeine 30mg', status: 'GIVEN' as never, controlled: true, isPrn: true, occurredAt: at, prnOverLimitDetail: 'Given 1 h after the last dose (minimum gap 4 h)' });
    await t.hook.notifyAdministrationEvent({ eventId: 'e3', serviceUserId: 'su', medicationName: 'Codeine 30mg', status: 'GIVEN' as never, controlled: true, isPrn: true, occurredAt: at, prnOverLimitDetail: 'Over the 24 h maximum' });
    const calls = t.notifications.notifyUsers.mock.calls.map((c: any) => c[0]);
    expect(calls).toHaveLength(3);
    expect(calls.map((c: any) => c.dedupeKey)).toEqual(['mar-event:e1', 'mar-event:e2', 'mar-event:e3']);
    expect(calls[0]).toMatchObject({ kind: 'medication.controlled_given', title: 'Controlled drug given — Doris Clarke', severity: 'INFO' });
    expect(calls[1]).toMatchObject({ kind: 'medication.prn_over_limit', title: 'PRN given over its limit (controlled drug) — Doris Clarke', severity: 'CRITICAL' });
    // The client is named once (title); the body is what, when and why.
    expect(calls[1].message).toBe('Codeine 30mg given at 10:05 on 09/12/2026. Given 1 h after the last dose (minimum gap 4 h).');
    expect(calls[1].message).not.toContain('Doris');
  });

  it('a time-critical dose given late is critical and says why', async () => {
    const t = make();
    await t.hook.notifyAdministrationEvent({ eventId: 'e4', serviceUserId: 'su', medicationName: 'Levodopa', status: 'GIVEN' as never, controlled: false, timeCritical: true, outsideWindowMinutes: 45, timingExceptionReason: 'Carer delayed', occurredAt: at });
    expect(t.notifications.notifyUsers.mock.calls[0][0]).toMatchObject({
      kind: 'medication.off_window',
      title: 'Time-critical medication given 45 min late — Doris Clarke',
      message: 'Levodopa given at 10:05 on 09/12/2026. Reason: Carer delayed.',
      severity: 'CRITICAL',
    });
  });

  it('a correction resolves the alert about the record it replaced', async () => {
    const t = make();
    t.prisma.notification.findMany.mockResolvedValue([{ id: 'n-old', recordId: 'e-missed' }]);
    t.prisma.medicationAdministrationEvent.findMany.mockResolvedValue([{ id: 'e-missed' }]);
    await t.hook.notifyAdministrationEvent({ eventId: 'e-fix', serviceUserId: 'su', medicationName: 'Paracetamol', status: 'GIVEN' as never, controlled: false, occurredAt: at });
    expect(t.notifications.resolve).toHaveBeenCalledWith({ ids: ['n-old'], reason: 'The record was corrected' });
    // A routine non-controlled "given" raises nothing.
    expect(t.notifications.notifyUsers).not.toHaveBeenCalled();
  });

  it('a stock discrepancy keeps one open alert per medication, updated in place', async () => {
    const t = make();
    await t.hook.notifyStockDiscrepancy({ serviceUserId: 'su', medicationId: 'm1', medicationName: 'Codeine 30mg', balance: -2 });
    expect(t.notifications.notifyUsers.mock.calls[0][0]).toMatchObject({
      kind: 'medication.stock_discrepancy', dedupeKey: 'cd-stock:m1', refreshOpen: true, severity: 'CRITICAL',
      title: 'Controlled drug stock discrepancy — Doris Clarke',
    });
  });
});
