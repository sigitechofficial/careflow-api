import { CqcNotificationStatus, CqcNotificationType } from '@prisma/client';
import { CqcNotificationsService } from './cqc-notifications.service';

/** I-1: a notifiable incident starts (or suggests) its CQC notification. */
describe('CQC notifications for an incident', () => {
  const reportedAt = new Date('2026-12-14T10:00:00Z');
  const incident = (over: Record<string, unknown> = {}) => ({
    id: 'inc-1',
    referenceNumber: 'INC-2026-000099',
    locationId: 'loc-1',
    primaryServiceUserId: 'su-1',
    admittedToHospital: false,
    takenToAe: false,
    severity: 'HIGH',
    categoryDetails: null,
    whoInformedKeys: [],
    carerSafeguardingConcern: false,
    category: { key: 'DEATH' },
    subtype: null,
    externalBodies: [],
    occurredAt: new Date('2026-12-14T09:00:00Z'),
    reportedAt,
    description: 'Abeeha test: found unresponsive',
    immediateActions: 'Called 999',
    ...over,
  });

  function build(opts: { mode?: string; linked?: unknown[]; inc?: Record<string, unknown> } = {}) {
    const created: unknown[] = [];
    const prisma = {
      incident: { findFirst: jest.fn().mockResolvedValue(incident(opts.inc)) },
      cqcNotification: {
        findMany: jest.fn().mockResolvedValue(opts.linked ?? []),
      },
      organisationGeneralSettings: { findFirst: jest.fn().mockResolvedValue(null) },
      $transaction: jest.fn(async (fn: (tx: unknown) => unknown) =>
        fn({
          $queryRaw: jest.fn().mockResolvedValue([{ lastValue: 7 }]),
          cqcNotification: {
            create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
              const row = { id: `n-${created.length + 1}`, ...data };
              created.push(row);
              return row;
            }),
          },
        }),
      ),
    };
    const audit = { logAudit: jest.fn().mockResolvedValue(undefined) };
    const carePolicies = { value: jest.fn().mockResolvedValue(opts.mode ?? 'DRAFT') };
    const svc = new CqcNotificationsService(prisma as never, {} as never, audit as never, carePolicies as never);
    return { svc, created, audit, carePolicies };
  }

  it('starts a death notification draft, due 24 hours after the incident was reported', async () => {
    const { svc, created, audit } = build();
    const out = await svc.forIncident('inc-1', 'user-1');
    expect(out.suggested).toEqual([]);
    expect(out.drafted).toEqual([
      expect.objectContaining({ type: CqcNotificationType.DEATH, reason: 'Death recorded', dueAt: '2026-12-15T10:00:00.000Z' }),
    ]);
    expect(created[0]).toEqual(
      expect.objectContaining({
        incidentId: 'inc-1',
        locationId: 'loc-1',
        serviceUserId: 'su-1',
        becameAwareAt: reportedAt,
        summary: 'Abeeha test: found unresponsive',
        createdById: 'user-1',
      }),
    );
    expect(audit.logAudit).toHaveBeenCalledWith(expect.objectContaining({ metadata: expect.objectContaining({ automatic: true }) }));
  });

  it('only suggests it when the setting says so', async () => {
    const { svc, created } = build({ mode: 'PROMPT' });
    const out = await svc.forIncident('inc-1', 'user-1');
    expect(out.drafted).toEqual([]);
    expect(out.suggested).toEqual([expect.objectContaining({ type: CqcNotificationType.DEATH })]);
    expect(created).toEqual([]);
  });

  it('does not start a second one (safe to run again), but a cancelled one does not count', async () => {
    const linked = (status: CqcNotificationStatus) => [
      { incidentId: 'inc-1', safeguardingCaseId: null, serviceUserId: 'su-1', type: CqcNotificationType.DEATH, status },
    ];
    expect((await build({ linked: linked(CqcNotificationStatus.DRAFT) }).svc.forIncident('inc-1', null)).drafted).toEqual([]);
    expect((await build({ linked: linked(CqcNotificationStatus.NOT_REQUIRED) }).svc.forIncident('inc-1', null)).drafted).toEqual([]);
    expect((await build({ linked: linked(CqcNotificationStatus.CANCELLED) }).svc.forIncident('inc-1', null)).drafted).toHaveLength(1);
  });

  it('skips a death already notified from the person record', async () => {
    const fromRecord = [
      { incidentId: null, safeguardingCaseId: null, serviceUserId: 'su-1', type: CqcNotificationType.DEATH, status: CqcNotificationStatus.SUBMITTED },
    ];
    expect(await build({ linked: fromRecord }).svc.forIncident('inc-1', null)).toEqual({ drafted: [], suggested: [] });
  });

  it('does not start a serious injury draft for a critical death', async () => {
    const out = await build({ inc: { severity: 'CRITICAL' } }).svc.forIncident('inc-1', null);
    expect(out.drafted.map((d) => d.type)).toEqual([CqcNotificationType.DEATH]);
    expect(out.suggested).toEqual([]);
  });

  it('only offers a serious injury when severity alone hints at it', async () => {
    const out = await build({ inc: { category: { key: 'FALL' }, severity: 'CRITICAL' } }).svc.forIncident('inc-1', null);
    expect(out.drafted).toEqual([]);
    expect(out.suggested).toEqual([expect.objectContaining({ type: CqcNotificationType.SERIOUS_INJURY, reason: 'Critical severity' })]);
  });

  it('starts one draft per type needed (police and hospital)', async () => {
    const { svc } = build({
      inc: { category: { key: 'FALL' }, admittedToHospital: true, externalBodies: [{ bodyType: 'POLICE' }] },
    });
    const out = await svc.forIncident('inc-1', null);
    expect(out.drafted.map((d) => d.type).sort()).toEqual(
      [CqcNotificationType.POLICE_INCIDENT, CqcNotificationType.SERIOUS_INJURY].sort(),
    );
  });

  it('leaves it as a suggestion when there is no branch to file it under', async () => {
    const { svc } = build({ inc: { locationId: null, primaryServiceUserId: null } });
    const out = await svc.forIncident('inc-1', null);
    expect(out.drafted).toEqual([]);
    expect(out.suggested).toHaveLength(1);
  });

  it('does nothing for an incident that is not notifiable', async () => {
    expect(await build({ inc: { category: { key: 'MEDICATION' }, severity: 'LOW' } }).svc.forIncident('inc-1', null)).toEqual({
      drafted: [],
      suggested: [],
    });
  });
});
