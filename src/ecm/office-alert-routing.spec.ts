import { officeAlertTier } from './office-alert-tier.util';
import { OfficeAlertDeliveryService } from './office-alert-delivery.service';
import { SosEscalationJob, sosEscalationStep } from './sos-escalation.job';
import { buildAlertDigest } from './office-alert-digest.job';
import { resolveManagerUserIds } from '../notifications/resolve-manager-recipients';

const at = (min: number) => new Date(Date.UTC(2026, 11, 10, 9, min));

describe('D6 tiers (A6 / A12)', () => {
  it('urgent: SOS, a worrying arrival, "no answer" at the door, a care alert routed Urgent', () => {
    expect(officeAlertTier('CARER_SOS', {})).toBe('URGENT');
    expect(officeAlertTier('WELFARE_ON_ARRIVAL', { personSeen: false })).toBe(
      'URGENT',
    );
    expect(officeAlertTier('WELFARE_ON_ARRIVAL', { welfareTone: 'ok' })).toBe(
      'OPERATIONAL',
    );
    expect(
      officeAlertTier('UNABLE_TO_START', { reasonCode: 'NO_ANSWER' }),
    ).toBe('URGENT');
    expect(
      officeAlertTier('UNABLE_TO_START', { reasonCode: 'CARER_ILL' }),
    ).toBe('OPERATIONAL');
    expect(officeAlertTier('OBSERVATION_CRITICAL', {}, true)).toBe('URGENT');
    // A blocked carer pops up in the office, but nobody off duty is texted for it.
    expect(officeAlertTier('OUTSIDE_AREA_CHECK_IN_REQUEST', {})).toBe(
      'OPERATIONAL',
    );
    expect(officeAlertTier('LATE_ARRIVAL', {})).toBe('OPERATIONAL');
  });
});

describe('branch recipients without admins (ALERT_ORG_WIDE_ROLES)', () => {
  const prisma = (withBranchUser: boolean) => ({
    role: {
      findMany: jest.fn().mockResolvedValue([
        { id: 'r-admin', systemKey: 'ADMIN' },
        { id: 'r-mgr', systemKey: 'BRANCH_MANAGER' },
      ]),
    },
    userRole: {
      findMany: jest
        .fn()
        .mockResolvedValue([
          { userId: 'admin', roleId: 'r-admin' },
          ...(withBranchUser ? [{ userId: 'mgr', roleId: 'r-mgr' }] : []),
        ]),
    },
    userLocation: {
      findMany: jest
        .fn()
        .mockResolvedValue([{ userId: 'mgr', locationId: 'loc-1' }]),
    },
  });

  it('leaves admins out of routine alerts, but never leaves nobody', async () => {
    const opts = {
      locationId: 'loc-1',
      roleKeys: ['ADMIN', 'BRANCH_MANAGER'],
      excludeOrgWide: true,
    };
    expect(await resolveManagerUserIds(prisma(true) as never, opts)).toEqual([
      'mgr',
    ]);
    expect(await resolveManagerUserIds(prisma(false) as never, opts)).toEqual([
      'admin',
    ]);
  });
});

describe('email and on-call texts', () => {
  function build(textMode = 'log') {
    const prisma = {
      user: {
        findMany: jest
          .fn()
          .mockResolvedValue([{ email: 'a@x.test' }, { email: 'a@x.test' }]),
      },
      onCallShift: {
        findMany: jest.fn().mockResolvedValue([
          { employeeId: 'org-wide', locationId: null, tier: 'FIRST' },
          { employeeId: 'branch', locationId: 'loc-1', tier: 'FIRST' },
        ]),
      },
      employeePersonalDetail: {
        findMany: jest
          .fn()
          .mockResolvedValue([{ mobileTelephone: '07700900123' }]),
      },
    };
    const mail = {
      send: jest.fn().mockResolvedValue({}),
      isConfigured: () => true,
    };
    const text = {
      send: jest.fn().mockResolvedValue({ sent: true, messageId: 'm' }),
      mode: textMode,
    };
    const config = {
      get: jest.fn((k: string, d?: string) =>
        k === 'mail.mode'
          ? 'log'
          : k === 'app.adminAppUrl'
            ? 'https://admin.test/'
            : d,
      ),
    };
    const svc = new OfficeAlertDeliveryService(
      prisma as never,
      mail as never,
      text as never,
      config as never,
    );
    return { svc, prisma, mail, text };
  }

  it('emails each address once, as a Message delivery kind', async () => {
    const { svc, mail } = build();
    expect(
      await svc.emailUsers(['u1', 'u1'], {
        subject: 'S',
        text: 'T',
        kind: 'visit-alerts',
      }),
    ).toEqual({ sent: 1, skipped: null });
    expect(mail.send).toHaveBeenCalledWith(
      expect.objectContaining({ to: ['a@x.test'], kind: 'visit-alerts' }),
    );
  });

  it("texts the branch's on-call person first", async () => {
    const { svc, text } = build();
    expect(await svc.onCallEmployeeIds('loc-1')).toEqual([
      'branch',
      'org-wide',
    ]);
    await svc.textOnCall('loc-1', 'SOS');
    expect(text.send).toHaveBeenCalledWith({
      to: '07700900123',
      body: 'SOS',
      kind: 'on-call-alerts',
    });
  });

  it('says plainly when email or texts are not set up (never pretends to send)', () => {
    const status = build('log').svc.channelStatus();
    expect(status.email.configured).toBe(false);
    expect(status.email.warning).toMatch(/not set up/);
    expect(status.text.warning).toMatch(/No text provider/);
    expect(build('log').svc.adminLink('/ecm/live')).toBe(
      'https://admin.test/ecm/live',
    );
  });
});

describe('SOS escalation (A12)', () => {
  it('first re-alert after the set minutes; later ones logged unless set to re-alert', () => {
    const base = { createdAt: at(0), minutes: 2, repeat: 'LOG_ONLY' as const };
    expect(sosEscalationStep({ ...base, now: at(1), escalations: [] })).toBe(
      'WAIT',
    );
    expect(sosEscalationStep({ ...base, now: at(2), escalations: [] })).toBe(
      'REALERT',
    );
    expect(
      sosEscalationStep({ ...base, now: at(3), escalations: [at(2)] }),
    ).toBe('WAIT');
    expect(
      sosEscalationStep({ ...base, now: at(4), escalations: [at(2)] }),
    ).toBe('LOG_ONLY');
    expect(
      sosEscalationStep({
        ...base,
        repeat: 'REALERT',
        now: at(4),
        escalations: [at(2)],
      }),
    ).toBe('REALERT');
    expect(
      sosEscalationStep({
        ...base,
        minutes: null,
        now: at(30),
        escalations: [],
      }),
    ).toBe('WAIT');
  });

  it('re-alerts the branch, texts on-call, records the escalation and audits it', async () => {
    const prisma = {
      ecmException: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: 'sos-1',
            title: 'Carer SOS',
            scheduledJobId: 'job-1',
            createdAt: at(0),
            context: { message: 'help' },
            scheduledJob: {
              jobName: 'Morning',
              serviceUserId: 'su-1',
              serviceUser: {
                firstName: 'Abeeha',
                lastName: 'Client',
                preferredName: null,
                locationId: 'loc-1',
              },
            },
          },
          {
            id: 'sos-test',
            title: 'Carer SOS',
            scheduledJobId: 'job-2',
            createdAt: at(0),
            context: { test: true },
            scheduledJob: {
              jobName: 'T',
              serviceUserId: 'su-2',
              serviceUser: {
                firstName: 'T',
                lastName: '',
                preferredName: null,
                locationId: null,
              },
            },
          },
        ]),
        update: jest.fn().mockResolvedValue({}),
      },
      role: {
        findMany: jest
          .fn()
          .mockResolvedValue([{ id: 'r', systemKey: 'BRANCH_MANAGER' }]),
      },
      userRole: {
        findMany: jest.fn().mockResolvedValue([{ userId: 'mgr', roleId: 'r' }]),
      },
      userLocation: { findMany: jest.fn().mockResolvedValue([]) },
    };
    const notifications = { notifyUsers: jest.fn().mockResolvedValue({}) };
    const delivery = {
      textOnCall: jest.fn().mockResolvedValue({ sent: 1, skipped: null }),
    };
    const audit = { append: jest.fn().mockResolvedValue(undefined) };
    const job = new SosEscalationJob(
      prisma as never,
      notifications as never,
      delivery as never,
      undefined,
      audit as never,
    );
    expect(await job.run(at(3))).toBe(1);
    expect(notifications.notifyUsers).toHaveBeenCalledWith(
      expect.objectContaining({
        recipientUserIds: ['mgr'],
        recordId: 'sos-1',
      }),
    );
    const [[sent]] = notifications.notifyUsers.mock.calls as [[{ title: string }]];
    expect(sent.title).toMatch(/^SOS not acknowledged after 3 min/);
    expect(delivery.textOnCall).toHaveBeenCalledWith(
      'loc-1',
      expect.stringContaining('URGENT'),
    );
    const [[upd]] = prisma.ecmException.update.mock.calls as [
      [{ data: { context: { escalations: string[] } } }],
    ];
    expect(upd.data.context.escalations).toEqual([at(3).toISOString()]);
    expect(audit.append).toHaveBeenCalledTimes(1);
  });
});

describe('daily digest (A6)', () => {
  it("lists yesterday's counts and everything still open", () => {
    const row = {
      kind: 'LATE_ARRIVAL',
      title: 't',
      createdAt: at(5),
      lifecycle: 'ALERT_GENERATED',
      jobName: 'Morning',
      serviceUserName: 'Abeeha',
    };
    const mail = buildAlertDigest({
      branchName: 'North',
      dayLabel: '2026-12-09',
      yesterday: [row, { ...row, kind: 'SHORT_VISIT' }, row],
      stillOpen: [row],
      timeZone: 'Europe/London',
      link: 'https://admin.test/ecm/live?tab=exceptions',
    });
    expect(mail.subject).toBe('Daily alert digest — North — 2026-12-09');
    expect(mail.text).toContain(
      'Yesterday: 3 alerts (Late arrival 2, Short visit 1).',
    );
    expect(mail.text).toContain('Still open (1):');
    expect(mail.text).toContain('Late arrival · Abeeha (Morning)');
  });
});
