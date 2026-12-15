import { ForbiddenException } from '@nestjs/common';
import {
  birthdayEvents,
  isDuringVisit,
  isVisibleToCarers,
  splitTodayAndComingUp,
  toCarerEvent,
  type CarerCalendarEvent,
  type CarerEventRow,
} from './carer-calendar-events';
import { CarerCalendarEventsService } from '../employee-app/carer-calendar-events.service';
import { EmployeeAppClientsService } from '../employee-app/employee-app-clients.service';
import { carePolicyRule } from '../care-policies/care-policy.catalog';

/** SU events for carers (P-E7): the visibility rule, today / coming up in organisation time, during the visit, access. */
const TZ = 'Europe/London';

const row = (over: Partial<CarerEventRow> = {}): CarerEventRow => ({
  id: 'ev-1',
  serviceUserId: 'su-1',
  title: 'Abeeha GP appointment',
  description: 'Fasting from midnight',
  startDateTime: new Date('2026-07-16T13:00:00.000Z'),
  endDateTime: new Date('2026-07-16T14:00:00.000Z'),
  allDay: false,
  location: 'Riverside Surgery',
  status: 'SCHEDULED',
  isActive: true,
  deletedAt: null,
  carerVisibility: 'INHERIT',
  eventType: {
    code: 'GP_APPOINTMENT',
    name: 'GP Appointment',
    color: '#2563EB',
    showToCarers: true,
  },
  ...over,
});

const ev = (
  startIso: string,
  endIso: string | null,
  over: Partial<CarerCalendarEvent> = {},
): CarerCalendarEvent => ({
  ...toCarerEvent(
    row({
      startDateTime: new Date(startIso),
      endDateTime: endIso ? new Date(endIso) : null,
    }),
    TZ,
  ),
  ...over,
});

describe('isVisibleToCarers (P-E2)', () => {
  const shown = { showToCarers: true };
  const hidden = { showToCarers: false };

  it('follows the type when the event uses the type setting', () => {
    expect(isVisibleToCarers(row(), shown)).toBe(true);
    expect(isVisibleToCarers(row(), hidden)).toBe(false);
  });

  it('lets the event override the type either way', () => {
    expect(isVisibleToCarers(row({ carerVisibility: 'SHOW' }), hidden)).toBe(
      true,
    );
    expect(isVisibleToCarers(row({ carerVisibility: 'HIDE' }), shown)).toBe(
      false,
    );
  });

  it('never shows cancelled, inactive or deleted events, even when set to show', () => {
    expect(
      isVisibleToCarers(
        row({ status: 'CANCELLED', carerVisibility: 'SHOW' }),
        shown,
      ),
    ).toBe(false);
    expect(
      isVisibleToCarers(
        row({ isActive: false, carerVisibility: 'SHOW' }),
        shown,
      ),
    ).toBe(false);
    expect(
      isVisibleToCarers(
        row({ deletedAt: new Date(), carerVisibility: 'SHOW' }),
        shown,
      ),
    ).toBe(false);
  });

  it('shows completed events (greyed out in the app) and hides an untyped event unless set to show', () => {
    expect(isVisibleToCarers(row({ status: 'COMPLETED' }), shown)).toBe(true);
    expect(isVisibleToCarers(row(), null)).toBe(false);
    expect(isVisibleToCarers(row({ carerVisibility: 'SHOW' }), null)).toBe(
      true,
    );
  });
});

describe('toCarerEvent', () => {
  it('gives organisation-time day and clock (BST: 13:00Z is 14:00)', () => {
    const e = toCarerEvent(row(), TZ);
    expect(e).toMatchObject({
      date: '2026-07-16',
      startTime: '14:00',
      endDate: '2026-07-16',
      endTime: '15:00',
      typeName: 'GP Appointment',
      notes: 'Fasting from midnight',
      source: 'CALENDAR',
    });
  });
});

describe('today and coming up (organisation time)', () => {
  it('summer: an event at 00:30 BST belongs to that London day, not the UTC day', () => {
    const lateUtc = ev('2026-07-16T23:30:00.000Z', null); // 17 Jul 00:30 BST
    const earlyUtc = ev('2026-07-15T23:30:00.000Z', null); // 16 Jul 00:30 BST
    const { today, comingUp } = splitTodayAndComingUp(
      [lateUtc, earlyUtc],
      '2026-07-16',
      2,
      TZ,
    );
    expect(today.map((e) => e.startDateTime)).toEqual([
      '2026-07-15T23:30:00.000Z',
    ]);
    expect(comingUp.map((e) => e.startDateTime)).toEqual([
      '2026-07-16T23:30:00.000Z',
    ]);
  });

  it('winter: London is UTC, so 23:30Z is still the visit day', () => {
    const e = ev('2026-01-15T23:30:00.000Z', null);
    const { today, comingUp } = splitTodayAndComingUp([e], '2026-01-15', 2, TZ);
    expect(today).toHaveLength(1);
    expect(comingUp).toHaveLength(0);
  });

  it('coming up covers exactly the days ahead the care policy allows; 0 shows only the visit day', () => {
    const plus2 = ev('2026-07-18T09:00:00.000Z', null);
    const plus3 = ev('2026-07-19T09:00:00.000Z', null);
    expect(
      splitTodayAndComingUp([plus2, plus3], '2026-07-16', 2, TZ).comingUp,
    ).toEqual([plus2]);
    expect(
      splitTodayAndComingUp([plus2, plus3], '2026-07-16', 0, TZ).comingUp,
    ).toEqual([]);
  });

  it('an event running into the visit day from the day before is today, and listed once', () => {
    const overnight = ev(
      '2026-07-15T20:00:00.000Z',
      '2026-07-16T08:00:00.000Z',
    );
    const { today, comingUp } = splitTodayAndComingUp(
      [overnight],
      '2026-07-16',
      2,
      TZ,
    );
    expect(today).toHaveLength(1);
    expect(comingUp).toHaveLength(0);
  });

  it('lists all-day events first, then by time', () => {
    const timed = ev('2026-07-16T08:00:00.000Z', null, { id: 't' });
    const allDay = ev('2026-07-15T23:00:00.000Z', '2026-07-16T22:59:59.999Z', {
      id: 'a',
      allDay: true,
    });
    expect(
      splitTodayAndComingUp([timed, allDay], '2026-07-16', 0, TZ).today.map(
        (e) => e.id,
      ),
    ).toEqual(['a', 't']);
  });
});

describe('during this visit', () => {
  const vs = new Date('2026-07-16T12:30:00.000Z');
  const ve = new Date('2026-07-16T13:30:00.000Z');

  it('marks a timed event overlapping the planned visit time', () => {
    expect(
      isDuringVisit(
        ev('2026-07-16T13:00:00.000Z', '2026-07-16T14:00:00.000Z'),
        vs,
        ve,
      ),
    ).toBe(true);
    expect(
      isDuringVisit(
        ev('2026-07-16T12:00:00.000Z', '2026-07-16T15:00:00.000Z'),
        vs,
        ve,
      ),
    ).toBe(true);
  });

  it('does not mark an event that only touches the edges, or a moment outside the visit', () => {
    expect(
      isDuringVisit(
        ev('2026-07-16T11:30:00.000Z', '2026-07-16T12:30:00.000Z'),
        vs,
        ve,
      ),
    ).toBe(false);
    expect(isDuringVisit(ev('2026-07-16T13:30:00.000Z', null), vs, ve)).toBe(
      false,
    );
    expect(isDuringVisit(ev('2026-07-16T12:45:00.000Z', null), vs, ve)).toBe(
      true,
    );
  });

  it('does not mark all-day events', () => {
    expect(
      isDuringVisit(
        ev('2026-07-15T23:00:00.000Z', '2026-07-16T22:59:59.999Z', {
          allDay: true,
        }),
        vs,
        ve,
      ),
    ).toBe(false);
  });
});

describe('birthdays from the date of birth', () => {
  const type = {
    name: 'Birthday',
    color: '#F59E0B',
    showToCarers: true,
    isActive: true,
    deletedAt: null,
  };
  const person = {
    id: 'su-1',
    firstName: 'Abeeha',
    preferredName: null,
    dateOfBirth: new Date('1940-07-16T00:00:00.000Z'),
  };

  it('adds a read-only all-day birthday on the London day, with the age', () => {
    const [b] = birthdayEvents(person, type, '2026-07-16', '2026-07-18', TZ);
    expect(b).toMatchObject({
      id: 'birthday:su-1:2026-07-16',
      source: 'DATE_OF_BIRTH',
      title: "Abeeha's 86th birthday",
      date: '2026-07-16',
      allDay: true,
      startDateTime: '2026-07-15T23:00:00.000Z',
      typeCode: 'BIRTHDAY',
    });
  });

  it('puts a 29 February birthday on 28 February in other years', () => {
    const leap = {
      ...person,
      dateOfBirth: new Date('1944-02-29T00:00:00.000Z'),
    };
    expect(
      birthdayEvents(leap, type, '2027-02-27', '2027-03-01', TZ).map(
        (b) => b.date,
      ),
    ).toEqual(['2027-02-28']);
    expect(
      birthdayEvents(leap, type, '2028-02-27', '2028-03-01', TZ).map(
        (b) => b.date,
      ),
    ).toEqual(['2028-02-29']);
  });

  it('follows the Birthday type: none when it is hidden from carers or switched off', () => {
    expect(
      birthdayEvents(
        person,
        { ...type, showToCarers: false },
        '2026-07-16',
        '2026-07-16',
        TZ,
      ),
    ).toEqual([]);
    expect(
      birthdayEvents(
        person,
        { ...type, isActive: false },
        '2026-07-16',
        '2026-07-16',
        TZ,
      ),
    ).toEqual([]);
  });
});

describe('CarerCalendarEventsService', () => {
  const people = [
    {
      id: 'su-1',
      firstName: 'Abeeha',
      preferredName: null,
      dateOfBirth: new Date('1940-07-16T00:00:00.000Z'),
    },
  ];
  const birthdayType = {
    name: 'Birthday',
    color: '#F59E0B',
    showToCarers: true,
    isActive: true,
    deletedAt: null,
  };
  const make = (rows: CarerEventRow[], daysAhead = 2) => {
    const prisma = {
      serviceUserCalendarEvent: { findMany: jest.fn().mockResolvedValue(rows) },
      serviceUser: { findMany: jest.fn().mockResolvedValue(people) },
      calendarEventType: {
        findUnique: jest.fn().mockResolvedValue(birthdayType),
      },
    };
    const policies = { value: jest.fn().mockResolvedValue(daysAhead) };
    return {
      svc: new CarerCalendarEventsService(prisma as never, policies as never),
      prisma,
      policies,
    };
  };

  it('a Birthday added by hand that day replaces the one from the date of birth (not shown twice)', async () => {
    const manual = row({
      id: 'manual-bday',
      title: 'Abeeha birthday tea',
      startDateTime: new Date('2026-07-16T14:00:00.000Z'),
      endDateTime: null,
      eventType: {
        code: 'BIRTHDAY',
        name: 'Birthday',
        color: '#F59E0B',
        showToCarers: true,
      },
    });
    const { svc } = make([manual]);
    const events = await svc.visibleEvents(
      ['su-1'],
      '2026-07-16',
      '2026-07-16',
      TZ,
    );
    expect(events.map((e) => e.id)).toEqual(['manual-bday']);
  });

  it('even a hand-added Birthday hidden from carers stops the generated one', async () => {
    const hiddenManual = row({
      id: 'hidden-bday',
      carerVisibility: 'HIDE',
      eventType: {
        code: 'BIRTHDAY',
        name: 'Birthday',
        color: null,
        showToCarers: true,
      },
    });
    const { svc } = make([hiddenManual]);
    expect(
      await svc.visibleEvents(['su-1'], '2026-07-16', '2026-07-16', TZ),
    ).toEqual([]);
  });

  it('builds the visit snapshot: today with "during this visit", coming up per care policy, hidden types left out', async () => {
    const gp = row({ id: 'gp' });
    const review = row({
      id: 'assessment',
      eventType: {
        code: 'ASSESSMENT',
        name: 'Assessment',
        color: null,
        showToCarers: false,
      },
    });
    const later = row({
      id: 'family',
      startDateTime: new Date('2026-07-17T15:00:00.000Z'),
      endDateTime: null,
      eventType: {
        code: 'FAMILY_VISIT',
        name: 'Family Visit',
        color: null,
        showToCarers: true,
      },
    });
    const { svc, policies } = make([gp, review, later], 1);
    const out = await svc.forVisit({
      serviceUserId: 'su-1',
      visitDay: '2026-07-16',
      visitStart: new Date('2026-07-16T12:30:00.000Z'),
      visitEnd: new Date('2026-07-16T13:30:00.000Z'),
      timeZone: TZ,
    });
    expect(policies.value).toHaveBeenCalledWith('CARER_EVENTS_DAYS_AHEAD', {
      serviceUserId: 'su-1',
    });
    expect(out.daysAhead).toBe(1);
    expect(out.today.map((e) => [e.id, e.duringVisit])).toEqual([
      ['birthday:su-1:2026-07-16', false],
      ['gp', true],
    ]);
    expect(out.comingUp.map((e) => e.id)).toEqual(['family']);
  });

  it('counts the schedule badge per person', async () => {
    const { svc } = make([row({ id: 'gp' })], 2);
    const counts = await svc.countsForDay(['su-1', 'su-1'], '2026-07-16', TZ);
    expect(counts.get('su-1')).toEqual({ today: 2, comingUp: 0 });
  });
});

describe('client events access (P-E5)', () => {
  it('refuses people who are not on the carer round, before reading any events', async () => {
    const carerEvents = { forClient: jest.fn() };
    const svc = new EmployeeAppClientsService(
      {} as never,
      { getOperationalTimezone: jest.fn() } as never,
      carerEvents as never,
    );
    jest
      .spyOn(svc as never as { roundFor: () => Promise<unknown> }, 'roundFor')
      .mockResolvedValue({ ids: ['su-other'], bookedOnly: false });
    await expect(svc.getEvents('emp-1', 'su-1')).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    expect(carerEvents.forClient).not.toHaveBeenCalled();
  });

  it('returns 28 days from today by default for a person on the round', async () => {
    const carerEvents = {
      forClient: jest
        .fn()
        .mockResolvedValue({ from: 'a', to: 'b', events: [] }),
    };
    const svc = new EmployeeAppClientsService(
      {} as never,
      { getOperationalTimezone: jest.fn().mockResolvedValue(TZ) } as never,
      carerEvents as never,
    );
    jest
      .spyOn(svc as never as { roundFor: () => Promise<unknown> }, 'roundFor')
      .mockResolvedValue({ ids: ['su-1'], bookedOnly: false });
    const res = await svc.getEvents('emp-1', 'su-1');
    expect(carerEvents.forClient).toHaveBeenCalledWith(
      'su-1',
      expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
      28,
      TZ,
    );
    expect(res.data).toMatchObject({
      clientId: 'su-1',
      organisationTimezone: TZ,
      events: [],
    });
  });
});

describe('care policy: Events shown to carers: days ahead', () => {
  const rule = carePolicyRule('CARER_EVENTS_DAYS_AHEAD')!;

  it('defaults to 2 and can be set for the organisation, a branch or a person', () => {
    expect(rule.default).toBe(2);
    expect(rule.levels).toEqual(['ORGANISATION', 'BRANCH', 'SERVICE_USER']);
  });

  it('allows 0 to 7 days only', () => {
    expect(rule.parse(0)).toBe(0);
    expect(rule.parse(7)).toBe(7);
    expect(() => rule.parse(8)).toThrow('Days must be between 0 and 7.');
    expect(() => rule.parse(null)).toThrow(
      'Enter a number of days from 0 to 7.',
    );
  });
});
