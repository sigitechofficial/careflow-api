import { VisitAlertsService } from './visit-alerts.service';

/**
 * Office alerts about a visit follow the visit (NTF-001/002): the reported case — "Potential missed
 * visit" still unread after the office completed the visit — cannot happen any more.
 */
function make(opts: {
  open: Array<{ id: string; kind: string; recordType?: string; recordId?: string; metadata?: Record<string, unknown> }>;
  job?: Record<string, unknown> | null;
  exceptions?: Array<Record<string, unknown>>;
  openEscalation?: { kind: string } | null;
}) {
  const prisma: any = {
    notification: {
      findMany: jest.fn().mockResolvedValue(
        opts.open.map((n) => ({ recordType: null, recordId: null, metadata: null, createdAt: new Date(), ...n })),
      ),
    },
    scheduledJob: {
      findUnique: jest.fn().mockResolvedValue(
        opts.job === undefined
          ? { status: 'ALLOCATED', deletedAt: null, isActive: true, metadata: {}, visits: [], allocations: [], ecmEvaluation: null }
          : opts.job,
      ),
    },
    ecmException: {
      findMany: jest.fn().mockResolvedValue(opts.exceptions ?? []),
      findFirst: jest.fn().mockResolvedValue(opts.openEscalation ?? null),
    },
    organisationGeneralSettings: { findFirst: jest.fn().mockResolvedValue({ timezone: 'Europe/London', dateDisplayFormat: 'DD_MM_YYYY' }) },
  };
  const notifications: any = { resolve: jest.fn().mockResolvedValue(1) };
  return { prisma, notifications, svc: new VisitAlertsService(prisma, notifications) };
}

const job = (over: Record<string, unknown> = {}) => ({
  status: 'ALLOCATED',
  deletedAt: null,
  isActive: true,
  metadata: {},
  visits: [],
  allocations: [],
  ecmEvaluation: null,
  ...over,
});

describe('VisitAlertsService.reconcile', () => {
  it('the reported case: the missed-visit alert is resolved once the office completed the visit', async () => {
    const t = make({
      open: [{ id: 'n-missed', kind: 'ecm.potential_missed', recordType: 'EcmException', recordId: 'ex-1' }],
      job: job({ status: 'COMPLETED', ecmEvaluation: { actualCheckInAt: new Date('2026-12-06T17:42:00Z') } }),
      exceptions: [{ id: 'ex-1', kind: 'POTENTIAL_MISSED', lifecycle: 'CLOSED', reasonCode: 'CLEARED_BY_REEVALUATION', supersededByResetId: null }],
    });
    await expect(t.svc.reconcile('job-1')).resolves.toBe(1);
    expect(t.notifications.resolve).toHaveBeenCalledWith({ ids: ['n-missed'], reason: 'Checked in at 17:42' });
  });

  it('a late-start alert is superseded when the visit escalates to potential missed', async () => {
    const t = make({ open: [{ id: 'n-late', kind: 'visit.late_start' }], openEscalation: { kind: 'POTENTIAL_MISSED' } });
    await t.svc.reconcile('job-1');
    expect(t.notifications.resolve).toHaveBeenCalledWith({ ids: ['n-late'], reason: 'Escalated to Potential missed visit' });
  });

  it('a late-start alert is resolved at check-in', async () => {
    const t = make({
      open: [{ id: 'n-late', kind: 'visit.late_start' }],
      job: job({ allocations: [{ actualStartDateTime: new Date('2026-12-07T13:25:00Z') }] }),
    });
    await t.svc.reconcile('job-1');
    expect(t.notifications.resolve).toHaveBeenCalledWith({ ids: ['n-late'], reason: 'Checked in at 13:25' });
  });

  it('alerts on a cancelled or called-off visit are resolved', async () => {
    const t = make({ open: [{ id: 'n-late', kind: 'visit.late_start' }], job: job({ status: 'CALLED_OFF' }) });
    await t.svc.reconcile('job-1');
    expect(t.notifications.resolve).toHaveBeenCalledWith({ ids: ['n-late'], reason: 'Visit called off' });
  });

  it('a safeguarding "decision needed" alert is resolved by the decision', async () => {
    const t = make({
      open: [{ id: 'n-sg', kind: 'safeguarding.missed_visit', metadata: { source: 'MARKED_MISSED' } }],
      job: job({ metadata: { safeguardingDecision: 'NOT_REQUIRED' } }),
    });
    await t.svc.reconcile('job-1');
    expect(t.notifications.resolve).toHaveBeenCalledWith({
      ids: ['n-sg'],
      reason: 'Safeguarding decision recorded: not required',
    });
  });

  it('a confirmed-missed safeguarding alert stays open after a late check-in (it still needs a decision)', async () => {
    const t = make({
      open: [{ id: 'n-sg', kind: 'safeguarding.missed_visit', metadata: { source: 'ECM_CONFIRMED' } }],
      job: job({ visits: [{ actualStartDateTime: new Date() }] }),
    });
    await expect(t.svc.reconcile('job-1')).resolves.toBe(0);
  });

  it('an ECM alert handled in the exception queue is resolved', async () => {
    const t = make({
      open: [{ id: 'n-sos', kind: 'ecm.carer_sos', recordType: 'EcmException', recordId: 'ex-sos' }],
      exceptions: [{ id: 'ex-sos', kind: 'CARER_SOS', lifecycle: 'RESOLVED', reasonCode: 'SOS_FALSE_ALARM', supersededByResetId: null }],
    });
    await t.svc.reconcile('job-1');
    expect(t.notifications.resolve).toHaveBeenCalledWith({ ids: ['n-sos'], reason: 'Handled in the exception queue' });
  });

  it('an alert pointing at a deleted exception is resolved, not left dangling', async () => {
    const t = make({
      open: [{ id: 'n-x', kind: 'ecm.carer_sos', recordType: 'EcmException', recordId: 'gone' }],
      exceptions: [],
    });
    await t.svc.reconcile('job-1');
    expect(t.notifications.resolve).toHaveBeenCalledWith({ ids: ['n-x'], reason: 'The exception no longer exists' });
  });

  it('an open, still-true alert is left alone', async () => {
    const t = make({
      open: [{ id: 'n-missed', kind: 'ecm.potential_missed', recordType: 'EcmException', recordId: 'ex-1' }],
      exceptions: [{ id: 'ex-1', kind: 'POTENTIAL_MISSED', lifecycle: 'ALERT_GENERATED', reasonCode: null, supersededByResetId: null }],
    });
    await expect(t.svc.reconcile('job-1')).resolves.toBe(0);
    expect(t.notifications.resolve).not.toHaveBeenCalled();
  });
});
