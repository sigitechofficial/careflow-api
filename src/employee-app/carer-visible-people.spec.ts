import {
  BOOKED_ONLY_CODE,
  BOOKED_ONLY_MESSAGE,
  CarerPeopleService,
  bookedServiceUserIds,
  isCarerEmployee,
  loadCarerPeopleRule,
} from './carer-visible-people';
import { EmployeeAppClientsService } from './employee-app-clients.service';
import { OrgScopeService } from '../common/org-scope/org-scope.service';
import { serviceUserIdOfRequest } from '../temporary-inspectors/inspector-access';

/** SET-2: General settings › Restrict carer to allocated service users, with "the next N days" (default 14). */

type Alloc = { serviceUserId: string; start: Date; started?: boolean };
const NOW = new Date('2026-12-15T10:00:00Z');
const day = (n: number) => new Date(NOW.getTime() + n * 86_400_000);

function fakeDb(opts: {
  settings?: Record<string, unknown> | null;
  allocations?: Alloc[];
  roster?: string[];
  linkedUserId?: string | null;
  userRoleKeys?: Array<string | null>;
  rbacLevel?: string | null;
  employeeIdForUser?: string | null;
}) {
  const allocations = opts.allocations ?? [];
  return {
    organisationGeneralSettings: {
      findFirst: jest
        .fn()
        .mockResolvedValue(opts.settings === undefined ? null : opts.settings),
    },
    jobAllocation: {
      findMany: jest.fn(
        ({
          where,
        }: {
          where: {
            actualStartDateTime?: unknown;
            scheduledJob: { scheduledStartDateTime?: { gte: Date; lte: Date } };
          };
        }) => {
          const window = where.scheduledJob.scheduledStartDateTime;
          const rows = allocations.filter((a) =>
            where.actualStartDateTime
              ? a.started
              : window
                ? a.start >= window.gte && a.start <= window.lte
                : true,
          );
          return Promise.resolve(
            rows.map((a) => ({
              scheduledJob: { serviceUserId: a.serviceUserId },
            })),
          );
        },
      ),
    },
    visitPlanSlotCarerAssignment: {
      findMany: jest.fn().mockResolvedValue(
        (opts.roster ?? []).map((id) => ({
          visitPlanSlot: { visitPlan: { serviceUserId: id } },
        })),
      ),
    },
    visitPlanSlot: { findMany: jest.fn().mockResolvedValue([]) },
    employeePortalAccount: {
      findFirst: jest.fn(({ where }: { where: { userId?: string } }) =>
        Promise.resolve(
          where.userId
            ? opts.employeeIdForUser
              ? { employeeId: opts.employeeIdForUser }
              : null
            : { userId: opts.linkedUserId ?? null },
        ),
      ),
    },
    userRole: {
      findMany: jest
        .fn()
        .mockResolvedValue(
          (opts.userRoleKeys ?? []).map((k) => ({ role: { systemKey: k } })),
        ),
    },
    employee: {
      findFirst: jest.fn().mockResolvedValue({
        employment:
          opts.rbacLevel === undefined || opts.rbacLevel === null
            ? null
            : { rbacLevel: { name: opts.rbacLevel } },
      }),
    },
  };
}

describe('Restrict carer to allocated service users: the rule', () => {
  it('defaults: switch off, 14 days; the days are kept within 0 to 28', async () => {
    expect(await loadCarerPeopleRule(fakeDb({}))).toEqual({
      restricted: false,
      lookaheadDays: 14,
    });
    expect(
      await loadCarerPeopleRule(
        fakeDb({
          settings: {
            restrictCarerToAllocatedServiceUsers: true,
            carerPeopleLookaheadDays: 40,
          },
        }),
      ),
    ).toEqual({ restricted: true, lookaheadDays: 28 });
  });

  it('booked: visits today through the next N days, plus a started visit; each person once', async () => {
    const db = fakeDb({
      allocations: [
        { serviceUserId: 'su-today', start: day(0) },
        { serviceUserId: 'su-day3', start: day(3) },
        { serviceUserId: 'su-day3', start: day(3.1) },
        { serviceUserId: 'su-day20', start: day(20) },
        { serviceUserId: 'su-overnight', start: day(-1), started: true },
      ],
    });
    const input = {
      employeeId: 'emp',
      now: NOW,
      timeZone: 'Europe/London',
      lookaheadDays: 5,
    };
    expect(
      (
        await bookedServiceUserIds(db, { ...input, includeStarted: true })
      ).sort(),
    ).toEqual(['su-day3', 'su-overnight', 'su-today']);
    expect(
      (
        await bookedServiceUserIds(db, { ...input, includeStarted: false })
      ).sort(),
    ).toEqual(['su-day3', 'su-today']);
    expect(
      await bookedServiceUserIds(db, {
        ...input,
        lookaheadDays: 0,
        includeStarted: false,
      }),
    ).toEqual(['su-today']);
  });

  it('who counts as a carer in the Care app', async () => {
    expect(
      await isCarerEmployee(
        fakeDb({ linkedUserId: 'u', userRoleKeys: ['CARER_DOMESTIC'] }),
        'e',
      ),
    ).toBe(true);
    expect(
      await isCarerEmployee(
        fakeDb({
          linkedUserId: 'u',
          userRoleKeys: ['CARER_DOMESTIC', 'MANAGER'],
        }),
        'e',
      ),
    ).toBe(false);
    expect(
      await isCarerEmployee(
        fakeDb({ linkedUserId: 'u', userRoleKeys: ['CARER_DOMESTIC', null] }),
        'e',
      ),
    ).toBe(false);
    expect(
      await isCarerEmployee(fakeDb({ rbacLevel: 'Senior Carer/Nurse' }), 'e'),
    ).toBe(true);
    expect(await isCarerEmployee(fakeDb({ rbacLevel: 'Manager' }), 'e')).toBe(
      false,
    );
    expect(await isCarerEmployee(fakeDb({ rbacLevel: null }), 'e')).toBe(true);
  });
});

describe('Restrict carer to allocated service users: the Care app', () => {
  const app = (db: ReturnType<typeof fakeDb>) =>
    new EmployeeAppClientsService(
      db as never,
      {
        getOperationalTimezone: () => Promise.resolve('Europe/London'),
      } as never,
    );
  const allocations: Alloc[] = [
    { serviceUserId: 'su-booked', start: new Date() },
  ];

  it('switch No: the round as before (standing visit plans plus booked visits), the old refusal', async () => {
    const svc = app(
      fakeDb({
        allocations,
        roster: ['su-roster'],
        rbacLevel: 'Carer/Domestic',
      }),
    );
    expect((await svc.resolveRoundClientIds('emp')).sort()).toEqual([
      'su-booked',
      'su-roster',
    ]);
    await expect(svc.assertClientOnRound('emp', 'su-other')).rejects.toThrow(
      'Client is not on your round',
    );
  });

  it('switch Yes, a carer: booked people only; the standing roster alone does not count; refusal says why', async () => {
    const svc = app(
      fakeDb({
        settings: {
          restrictCarerToAllocatedServiceUsers: true,
          carerPeopleLookaheadDays: 14,
        },
        allocations,
        roster: ['su-roster'],
        rbacLevel: 'Carer/Domestic',
      }),
    );
    expect(await svc.resolveRoundClientIds('emp')).toEqual(['su-booked']);
    await expect(
      svc.assertClientOnRound('emp', 'su-roster'),
    ).rejects.toMatchObject({
      response: {
        statusCode: 403,
        code: BOOKED_ONLY_CODE,
        message: BOOKED_ONLY_MESSAGE,
      },
    });
    await expect(
      svc.assertClientOnRound('emp', 'su-booked'),
    ).resolves.toBeUndefined();
  });

  it('switch Yes, office staff with the app: not affected', async () => {
    const svc = app(
      fakeDb({
        settings: { restrictCarerToAllocatedServiceUsers: true },
        allocations,
        roster: ['su-roster'],
        rbacLevel: 'Manager',
      }),
    );
    expect((await svc.resolveRoundClientIds('emp')).sort()).toEqual([
      'su-booked',
      'su-roster',
    ]);
  });
});

describe('Restrict carer to allocated service users: the website', () => {
  const carer = {
    id: 'u-carer',
    roles: ['Carer/Domestic'],
    roleKeys: ['CARER_DOMESTIC'],
  };
  const on = {
    restrictCarerToAllocatedServiceUsers: true,
    carerPeopleLookaheadDays: 14,
    timezone: 'Europe/London',
  };

  it('only a carer-only login with the switch on is narrowed; with no Care app record they see nobody', async () => {
    const allocations: Alloc[] = [
      { serviceUserId: 'su-booked', start: new Date() },
    ];
    expect(
      await new CarerPeopleService(
        fakeDb({
          settings: on,
          allocations,
          employeeIdForUser: 'emp',
        }) as never,
      ).forWebUser(carer),
    ).toEqual(['su-booked']);
    expect(
      await new CarerPeopleService(
        fakeDb({ settings: on, employeeIdForUser: 'emp' }) as never,
      ).forWebUser({
        id: 'u-mgr',
        roles: ['Manager'],
        roleKeys: ['MANAGER'],
      }),
    ).toBeNull();
    expect(
      await new CarerPeopleService(
        fakeDb({
          settings: { ...on, restrictCarerToAllocatedServiceUsers: false },
        }) as never,
      ).forWebUser(carer),
    ).toBeNull();
    expect(
      await new CarerPeopleService(
        fakeDb({ settings: on, employeeIdForUser: null }) as never,
      ).forWebUser(carer),
    ).toEqual([]);
  });

  it('a route about one person is recognised (record, sub-record, calendar)', () => {
    expect(serviceUserIdOfRequest('/service-users/:id', { id: 'su-1' })).toBe(
      'su-1',
    );
    expect(
      serviceUserIdOfRequest('/service-users/:id/allergies', { id: 'su-1' }),
    ).toBe('su-1');
    expect(
      serviceUserIdOfRequest('/medications/:serviceUserId/chart', {
        serviceUserId: 'su-2',
      }),
    ).toBe('su-2');
    expect(
      serviceUserIdOfRequest(
        '/service-users/calendar/events',
        {},
        { serviceUserId: 'su-3' },
      ),
    ).toBe('su-3');
    expect(serviceUserIdOfRequest('/service-users', {})).toBeNull();
  });

  it('lists and search: OrgScope narrows to the booked people, on top of the branch', async () => {
    const orgScope = new OrgScopeService({} as never);
    const scope = orgScope.fromRequestUser({
      ...carer,
      email: 'abeeha@example.test',
      permissions: [],
      accountKind: 'user',
      assignedLocationIds: ['loc-a'],
      bookedServiceUserIds: ['su-booked'],
    });
    expect(orgScope.serviceUserScopeWhere(scope)).toEqual({
      AND: [
        {
          OR: [
            { locationId: { in: ['loc-a'] } },
            {
              assignments: {
                some: { deletedAt: null, locationId: { in: ['loc-a'] } },
              },
            },
          ],
        },
        { id: { in: ['su-booked'] } },
      ],
    });
    await expect(
      orgScope.assertServiceUserInScope(scope, 'su-other'),
    ).rejects.toThrow(BOOKED_ONLY_MESSAGE);
    // Not narrowed: as before.
    const manager = orgScope.fromRequestUser({
      ...carer,
      email: 'x',
      permissions: [],
      accountKind: 'user',
      assignedLocationIds: null,
    });
    expect(orgScope.serviceUserScopeWhere(manager)).toBeUndefined();
  });
});
