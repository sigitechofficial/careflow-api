import {
  CareAlertService,
  type RaiseCareAlertInput,
} from './care-alert.service';
import type { CareAlertRouteResolver } from './care-alert-policy';

jest.mock('../notifications/resolve-manager-recipients', () => ({
  resolveManagerUserIds: jest.fn(),
}));
import { resolveManagerUserIds } from '../notifications/resolve-manager-recipients';

const SU = {
  locationId: 'loc-1',
  firstName: 'Joan',
  lastName: 'Smith',
  preferredName: null,
};

function build(
  opts: {
    existing?: { id: string } | null;
    notified?: number;
    recipients?: string[];
  } = {},
) {
  const prisma = {
    serviceUser: { findFirst: jest.fn().mockResolvedValue(SU) },
    ecmException: {
      findFirst: jest.fn().mockResolvedValue(opts.existing ?? null),
      create: jest.fn().mockResolvedValue({ id: 'exc-1' }),
    },
    scheduledJob: {
      findFirst: jest
        .fn()
        .mockResolvedValue({ ecmEvaluation: { id: 'eval-1' } }),
    },
  };
  const ecmAlerts = {
    applySlaAndAlert: jest.fn().mockResolvedValue({
      id: 'exc-1',
      notifiedRecipientCount: opts.notified ?? 2,
    }),
  };
  const ecmAudit = { append: jest.fn().mockResolvedValue(undefined) };
  const notifications = {
    notifyUsers: jest.fn().mockResolvedValue({ id: 'n-1', recipientCount: 2 }),
  };
  (resolveManagerUserIds as jest.Mock).mockResolvedValue(
    opts.recipients ?? ['u-1', 'u-2'],
  );
  const service = new CareAlertService(
    prisma as never,
    ecmAlerts as never,
    ecmAudit as never,
    notifications as never,
  );
  return { service, prisma, ecmAlerts, ecmAudit, notifications };
}

const CRITICAL_OBS: RaiseCareAlertInput = {
  kind: 'OBSERVATION_CRITICAL',
  serviceUserId: 'su-1',
  scheduledJobId: 'job-1',
  sourceType: 'ServiceUserObservation',
  sourceId: 'obs-1',
  title: 'Critical reading: Oxygen saturation 88 % (≤ 91)',
  detail: 'Oxygen saturation 88 %.',
};

describe('CareAlertService (RC4)', () => {
  it('visit-bound critical reading becomes an urgent ECM exception and rings the office', async () => {
    const { service, prisma, ecmAlerts } = build();
    const r = await service.raise(CRITICAL_OBS);
    expect(prisma.ecmException.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          kind: 'OBSERVATION_CRITICAL',
          scheduledJobId: 'job-1',
        }) as unknown,
      }),
    );
    expect(ecmAlerts.applySlaAndAlert).toHaveBeenCalledWith(
      expect.objectContaining({
        criticality: 'TIME_CRITICAL',
        notify: true,
        route: { urgent: true, dialog: true },
      }),
    );
    expect(r).toEqual({
      officeAlerted: true,
      alertId: 'exc-1',
      tier: 'URGENT',
      channels: ['board', 'bell'],
      carerAction: 'CALL_OFFICE',
    });
  });

  it('never says the office was alerted when nobody was notified', async () => {
    const { service } = build({ notified: 0 });
    const r = await service.raise(CRITICAL_OBS);
    expect(r.officeAlerted).toBe(false);
    expect(r.channels).toEqual(['board']);
  });

  it('a re-save does not raise a second alert for the same record', async () => {
    const { service, prisma, ecmAlerts } = build({ existing: { id: 'exc-0' } });
    const r = await service.raise(CRITICAL_OBS);
    expect(prisma.ecmException.create).not.toHaveBeenCalled();
    expect(ecmAlerts.applySlaAndAlert).not.toHaveBeenCalled();
    expect(r).toMatchObject({ officeAlerted: true, alertId: 'exc-0' });
  });

  it('warning readings go to the board without a bell (digest)', async () => {
    const { service, ecmAlerts } = build();
    const r = await service.raise({
      ...CRITICAL_OBS,
      kind: 'OBSERVATION_WARNING',
    });
    expect(ecmAlerts.applySlaAndAlert).toHaveBeenCalledWith(
      expect.objectContaining({ notify: false, criticality: 'STANDARD' }),
    );
    expect(r).toMatchObject({
      officeAlerted: true,
      channels: ['board'],
      carerAction: 'NONE',
    });
  });

  it('NEWS2 emergency tells the carer to call 999', async () => {
    const { service } = build();
    const r = await service.raise({ ...CRITICAL_OBS, kind: 'NEWS2_EMERGENCY' });
    expect(r.carerAction).toBe('CALL_999');
  });

  it('alerts outside a visit go to the branch office users as a notification', async () => {
    const { service, notifications } = build();
    const r = await service.raise({
      ...CRITICAL_OBS,
      scheduledJobId: null,
      kind: 'BODY_MAP_SAFEGUARDING',
    });
    expect(resolveManagerUserIds).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ locationId: 'loc-1' }),
    );
    expect(notifications.notifyUsers).toHaveBeenCalledWith(
      expect.objectContaining({
        severity: 'CRITICAL',
        metadata: expect.objectContaining({
          urgent: true,
          dialog: true,
        }) as unknown,
      }),
    );
    expect(r).toMatchObject({
      officeAlerted: true,
      alertId: 'n-1',
      channels: ['bell'],
    });
  });

  it('no office users for the branch: not alerted', async () => {
    const { service } = build({ recipients: [] });
    const r = await service.raise({ ...CRITICAL_OBS, scheduledJobId: null });
    expect(r.officeAlerted).toBe(false);
  });

  it('a route of NONE raises nothing (the organisation turned it off)', async () => {
    const off: CareAlertRouteResolver = {
      resolve: () =>
        Promise.resolve({ tier: 'NONE', carerAction: 'NONE', dialog: false }),
    };
    const { prisma, ecmAlerts, ecmAudit, notifications } = build();
    const service = new CareAlertService(
      prisma as never,
      ecmAlerts as never,
      ecmAudit as never,
      notifications as never,
      off,
    );
    const r = await service.raise(CRITICAL_OBS);
    expect(prisma.ecmException.create).not.toHaveBeenCalled();
    expect(r.officeAlerted).toBe(false);
  });

  it('a failure is reported as not alerted, never thrown at the carer', async () => {
    const { service, prisma } = build();
    prisma.ecmException.create.mockRejectedValue(new Error('db down'));
    const r = await service.raise(CRITICAL_OBS);
    expect(r).toMatchObject({
      officeAlerted: false,
      alertId: null,
      carerAction: 'CALL_OFFICE',
    });
  });
});
