import { OfficeAlertDeliveryService } from '../ecm/office-alert-delivery.service';
import { outOfHoursPeriods, uncoveredPeriods } from './on-call-cover.util';
import { OnCallCoverService } from './on-call-cover.service';

const LONDON = 'Europe/London';
const iso = (p: { from: Date; to: Date }) => [p.from.toISOString(), p.to.toISOString()];
const weekday = { opens: 9, closes: 17, weekendOpen: false };

describe('OC-1 out-of-hours periods', () => {
  it('joins each evening to the next morning, in winter time', () => {
    // Tue 15 Dec 2026 12:00 to Thu 17 Dec 12:00 (GMT = UTC).
    const periods = outOfHoursPeriods(new Date('2026-12-15T12:00:00Z'), new Date('2026-12-17T12:00:00Z'), weekday, LONDON);
    expect(periods.map(iso)).toEqual([
      ['2026-12-15T17:00:00.000Z', '2026-12-16T09:00:00.000Z'],
      ['2026-12-16T17:00:00.000Z', '2026-12-17T09:00:00.000Z'],
    ]);
  });

  it('treats a closed weekend as out of hours from Friday evening to Monday morning', () => {
    const periods = outOfHoursPeriods(new Date('2026-12-18T12:00:00Z'), new Date('2026-12-21T12:00:00Z'), weekday, LONDON);
    expect(periods.map(iso)).toEqual([['2026-12-18T17:00:00.000Z', '2026-12-21T09:00:00.000Z']]);
  });

  it('keeps office hours on weekends when the office opens then', () => {
    const periods = outOfHoursPeriods(
      new Date('2026-12-19T12:00:00Z'),
      new Date('2026-12-20T12:00:00Z'),
      { ...weekday, weekendOpen: true },
      LONDON,
    );
    expect(periods.map(iso)).toEqual([['2026-12-19T17:00:00.000Z', '2026-12-20T09:00:00.000Z']]);
  });

  it('follows British Summer Time (office 09:00 local = 08:00 UTC)', () => {
    const periods = outOfHoursPeriods(new Date('2026-06-16T12:00:00Z'), new Date('2026-06-17T12:00:00Z'), weekday, LONDON);
    expect(periods.map(iso)).toEqual([['2026-06-16T16:00:00.000Z', '2026-06-17T08:00:00.000Z']]);
  });
});

describe('OC-1 uncovered periods', () => {
  const needed = [{ from: new Date('2026-12-15T17:00:00Z'), to: new Date('2026-12-16T09:00:00Z') }];

  it('reports the parts no shift covers', () => {
    const gaps = uncoveredPeriods(needed, [
      { startsAt: new Date('2026-12-15T17:00:00Z'), endsAt: new Date('2026-12-15T23:00:00Z') },
      { startsAt: new Date('2026-12-16T02:00:00Z'), endsAt: new Date('2026-12-16T10:00:00Z') },
    ]);
    expect(gaps.map(iso)).toEqual([['2026-12-15T23:00:00.000Z', '2026-12-16T02:00:00.000Z']]);
  });

  it('ignores overlapping shifts and short handovers', () => {
    const gaps = uncoveredPeriods(needed, [
      { startsAt: new Date('2026-12-15T16:00:00Z'), endsAt: new Date('2026-12-16T01:00:00Z') },
      { startsAt: new Date('2026-12-15T20:00:00Z'), endsAt: new Date('2026-12-16T00:00:00Z') },
      { startsAt: new Date('2026-12-16T01:10:00Z'), endsAt: new Date('2026-12-16T09:00:00Z') },
    ]);
    expect(gaps).toEqual([]);
  });

  it('reports the whole period when nobody is on call', () => {
    expect(uncoveredPeriods(needed, []).map(iso)).toEqual([['2026-12-15T17:00:00.000Z', '2026-12-16T09:00:00.000Z']]);
  });
});

describe('OC-1 texts when nobody is on call', () => {
  function build(fallback: string, linked = true, mobile = true) {
    const prisma = {
      onCallShift: { findMany: jest.fn().mockResolvedValue([]) },
      role: { findMany: jest.fn().mockResolvedValue([{ id: 'r-rm', systemKey: 'REGISTERED_MANAGER' }]) },
      userRole: { findMany: jest.fn().mockResolvedValue([{ userId: 'u-rm', roleId: 'r-rm' }]) },
      userLocation: { findMany: jest.fn().mockResolvedValue([]) },
      user: { findMany: jest.fn().mockResolvedValue([{ id: 'u-rm' }]) },
      employeePortalAccount: {
        findMany: jest.fn().mockResolvedValue(linked ? [{ employeeId: 'emp-rm' }] : []),
      },
      employeePersonalDetail: {
        findMany: jest.fn().mockResolvedValue(mobile ? [{ mobileTelephone: '07700900999' }] : [{ mobileTelephone: null }]),
      },
    };
    const text = { send: jest.fn().mockResolvedValue({ sent: true, messageId: 'm' }), mode: 'log' };
    const carePolicies = { value: jest.fn().mockResolvedValue(fallback) };
    const svc = new OfficeAlertDeliveryService(prisma as never, undefined, text as never, undefined, carePolicies as never);
    return { svc, text, prisma, carePolicies };
  }

  it('texts the Registered Manager, saying nobody is on call', async () => {
    const { svc, text, carePolicies } = build('REGISTERED_MANAGER');
    expect(await svc.textOnCall('loc-1', 'SOS from Abeeha')).toEqual({ sent: 1, skipped: null });
    expect(carePolicies.value).toHaveBeenCalledWith('ON_CALL_FALLBACK_TEXT', { locationId: 'loc-1' });
    expect(text.send).toHaveBeenCalledWith({
      to: '07700900999',
      body: 'Nobody is on call. SOS from Abeeha',
      kind: 'on-call-alerts',
    });
  });

  it('texts nobody when the setting says so', async () => {
    const { svc, text } = build('NOBODY');
    expect(await svc.textOnCall('loc-1', 'SOS')).toEqual({ sent: 0, skipped: 'Nobody is on call for this branch now' });
    expect(text.send).not.toHaveBeenCalled();
  });

  it('says why when the Registered Manager cannot be texted', async () => {
    expect((await build('REGISTERED_MANAGER', false).svc.textOnCall('loc-1', 'SOS')).skipped).toMatch(
      /Registered Manager could not be texted/,
    );
    expect((await build('REGISTERED_MANAGER', true, false).svc.textOnCall('loc-1', 'SOS')).skipped).toMatch(
      /Registered Manager has no mobile number/,
    );
  });
});

describe('OC-1 cover report', () => {
  function build(shifts: Array<{ locationId: string | null; startsAt: Date; endsAt: Date }>, daysAhead: number | null = 7) {
    const prisma = {
      location: { findMany: jest.fn().mockResolvedValue([{ id: 'l1', name: 'Greenwich' }]) },
      onCallShift: { findMany: jest.fn().mockResolvedValue(shifts) },
    };
    const values: Record<string, unknown> = {
      ON_CALL_GAP_WARNING_DAYS: daysAhead,
      ON_CALL_OFFICE_OPENS: 9,
      ON_CALL_OFFICE_CLOSES: 17,
      ON_CALL_WEEKEND_OFFICE: 'CLOSED',
    };
    const carePolicies = { value: jest.fn((k: string) => Promise.resolve(values[k])) };
    const orgSettings = { getOperationalTimezone: jest.fn().mockResolvedValue(LONDON) };
    return new OnCallCoverService(prisma as never, carePolicies as never, orgSettings as never);
  }

  it('reports each gap whole, the same an hour later (one notice per gap)', async () => {
    const svc = build([]);
    const a = await svc.gaps(null, new Date('2026-12-15T20:00:00Z'));
    const b = await svc.gaps(null, new Date('2026-12-15T21:00:00Z'));
    expect(a.gaps.map(iso)).toEqual(b.gaps.map(iso));
    // Tonight's gap keeps its real start; the last one (starting before the window ends at 20:00) keeps its real end.
    expect(iso(a.gaps[0]!)).toEqual(['2026-12-15T17:00:00.000Z', '2026-12-16T09:00:00.000Z']);
    expect(iso(a.gaps[a.gaps.length - 1]!)).toEqual(['2026-12-22T17:00:00.000Z', '2026-12-23T09:00:00.000Z']);
  });

  it('counts organisation-wide shifts for every branch', async () => {
    const svc = build([{ locationId: null, startsAt: new Date('2026-12-15T17:00:00Z'), endsAt: new Date('2026-12-16T09:00:00Z') }]);
    const report = await svc.gaps(null, new Date('2026-12-15T12:00:00Z'));
    expect(report.gaps[0]!.from.toISOString()).toBe('2026-12-16T17:00:00.000Z');
  });

  it('reports nothing when the warning is switched off', async () => {
    expect(await build([], null).gaps(null, new Date('2026-12-15T12:00:00Z'))).toEqual(
      expect.objectContaining({ daysAhead: null, gaps: [] }),
    );
  });
});
