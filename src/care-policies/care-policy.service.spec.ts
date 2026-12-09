import { BadRequestException } from '@nestjs/common';
import {
  CarePolicyAlertRouteResolver,
  CarePolicyService,
  ORGANISATION_SCOPE,
  resolveFromRows,
  type CarePolicyStoredRow,
} from './care-policy.service';
import { CARE_POLICY_RULES, carePolicyRule } from './care-policy.catalog';
import { DEFAULT_CARE_ALERT_ROUTES } from '../care-alerts/care-alert-policy';
import { DEFAULT_INCIDENT_VISIT_LOOKBACK } from '../employee-app/incident-visit-lookback.policy';

const BRANCH = '11111111-1111-4111-8111-111111111111';
const SU = '22222222-2222-4222-8222-222222222222';
const route = (tier: string, carerAction = 'NONE', dialog = false) => ({
  tier,
  carerAction,
  dialog,
});

describe('care policy precedence (RC14)', () => {
  const rule = carePolicyRule('ALERT_ROUTING_HANDOVER_URGENT')!;
  const rows: CarePolicyStoredRow[] = [
    {
      ruleKey: rule.key,
      level: 'ORGANISATION',
      scopeKey: ORGANISATION_SCOPE,
      value: route('BELL'),
    },
    {
      ruleKey: rule.key,
      level: 'BRANCH',
      scopeKey: BRANCH,
      value: route('DIGEST'),
    },
    {
      ruleKey: rule.key,
      level: 'SERVICE_USER',
      scopeKey: SU,
      value: route('NONE'),
    },
  ];

  it('the most specific level wins and says where it came from', () => {
    expect(
      resolveFromRows(rule, rows, { locationId: BRANCH, serviceUserId: SU }),
    ).toMatchObject({
      value: route('NONE'),
      source: 'SERVICE_USER',
    });
    expect(resolveFromRows(rule, rows, { locationId: BRANCH })).toMatchObject({
      source: 'BRANCH',
    });
    expect(resolveFromRows(rule, rows, {})).toMatchObject({
      source: 'ORGANISATION',
    });
    expect(resolveFromRows(rule, [], {})).toEqual({
      key: rule.key,
      value: DEFAULT_CARE_ALERT_ROUTES.HANDOVER_URGENT,
      source: 'DEFAULT',
    });
  });

  it('ignores levels the rule does not allow', () => {
    const lookback = carePolicyRule('INCIDENT_VISIT_LOOKBACK')!;
    const r = resolveFromRows(
      lookback,
      [
        {
          ruleKey: lookback.key,
          level: 'SERVICE_USER',
          scopeKey: SU,
          value: { mode: 'LAST_DAYS', days: 3 },
        },
      ],
      { serviceUserId: SU },
    );
    expect(r).toMatchObject({
      source: 'DEFAULT',
      value: DEFAULT_INCIDENT_VISIT_LOOKBACK,
    });
  });

  it('skips a stored value that no longer parses instead of failing', () => {
    const r = resolveFromRows(
      rule,
      [
        {
          ruleKey: rule.key,
          level: 'ORGANISATION',
          scopeKey: ORGANISATION_SCOPE,
          value: route('BELL'),
        },
        {
          ruleKey: rule.key,
          level: 'BRANCH',
          scopeKey: BRANCH,
          value: { tier: 'LOUD' },
        },
      ],
      { locationId: BRANCH },
    );
    expect(r.source).toBe('ORGANISATION');
  });
});

describe('care policy catalogue (RC14)', () => {
  it('has unique keys and defaults that pass their own rules', () => {
    const keys = CARE_POLICY_RULES.map((r) => r.key);
    expect(new Set(keys).size).toBe(keys.length);
    for (const r of CARE_POLICY_RULES) {
      expect(() => r.parse(r.default)).not.toThrow();
      expect(r.levels[0]).toBe('ORGANISATION');
    }
  });

  it('keeps the safety floor: critical alerts reach the office at least as a bell', () => {
    for (const kind of [
      'OBSERVATION_CRITICAL',
      'NEWS2_URGENT',
      'NEWS2_EMERGENCY',
      'BODY_MAP_SAFEGUARDING',
    ]) {
      const r = carePolicyRule(`ALERT_ROUTING_${kind}`)!;
      expect(() => r.parse(route('DIGEST'))).toThrow(/at least as a bell/);
      expect(() => r.parse(route('BELL'))).not.toThrow();
    }
    expect(() =>
      carePolicyRule('ALERT_ROUTING_OBSERVATION_WARNING')!.parse(route('NONE')),
    ).not.toThrow();
  });

  it('matches the decided defaults (D21, D22)', () => {
    expect(carePolicyRule('INCIDENT_VISIT_LOOKBACK')!.default).toEqual({
      mode: 'TODAY',
      days: 7,
    });
    expect(carePolicyRule('CARER_UNSYNCED_REMINDER_MINUTES')!.default).toBe(15);
    expect(
      carePolicyRule('CARER_UNSYNCED_REMINDER_MINUTES')!.parse(null),
    ).toBeNull();
  });
});

describe('CarePolicyService (RC14)', () => {
  function makePrisma(rows: CarePolicyStoredRow[] = []) {
    const tx = jest.fn().mockResolvedValue([]);
    const prisma = {
      serviceUser: {
        findFirst: jest.fn().mockResolvedValue({ id: SU, locationId: BRANCH }),
      },
      location: { findFirst: jest.fn().mockResolvedValue({ id: BRANCH }) },
      carePolicySetting: {
        findMany: jest.fn().mockResolvedValue(rows),
        findUnique: jest.fn().mockResolvedValue(null),
        upsert: jest.fn().mockReturnValue('upsert-op'),
        delete: jest.fn().mockReturnValue('delete-op'),
      },
      auditLog: { create: jest.fn().mockReturnValue('audit-op') },
      $transaction: tx,
    };
    return prisma;
  }

  it('resolves a client through their branch', async () => {
    const prisma = makePrisma([
      {
        ruleKey: 'ALERT_ROUTING_HANDOVER_URGENT',
        level: 'BRANCH',
        scopeKey: BRANCH,
        value: route('BELL'),
      },
    ]);
    const svc = new CarePolicyService(prisma as never);
    const resolver = new CarePolicyAlertRouteResolver(svc);
    await expect(
      resolver.resolve('HANDOVER_URGENT', { serviceUserId: SU }),
    ).resolves.toEqual(route('BELL'));
  });

  it('falls back to the default when settings cannot be read', async () => {
    const prisma = makePrisma();
    prisma.carePolicySetting.findMany.mockRejectedValue(new Error('db down'));
    const svc = new CarePolicyService(prisma as never);
    await expect(svc.incidentVisitLookback()).resolves.toEqual(
      DEFAULT_INCIDENT_VISIT_LOOKBACK,
    );
  });

  it('writes the value and its audit row in one transaction', async () => {
    const prisma = makePrisma();
    const svc = new CarePolicyService(prisma as never);
    await svc.set(
      'INCIDENT_VISIT_LOOKBACK',
      'ORGANISATION',
      null,
      { mode: 'LAST_DAYS', days: 3 },
      'u1',
    );
    expect(prisma.$transaction).toHaveBeenCalledWith(['upsert-op', 'audit-op']);
    const [[auditArg]] = prisma.auditLog.create.mock.calls as [
      [{ data: unknown }],
    ];
    expect(auditArg.data).toMatchObject({
      module: 'care-policies',
      eventType: 'CREATE',
      userId: 'u1',
      recordId: 'INCIDENT_VISIT_LOOKBACK:ORGANISATION:ORGANISATION',
    });
  });

  it('refuses a value the rule does not allow, or a level it cannot be set at', async () => {
    const svc = new CarePolicyService(makePrisma() as never);
    await expect(
      svc.set(
        'ALERT_ROUTING_NEWS2_EMERGENCY',
        'ORGANISATION',
        null,
        route('NONE'),
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      svc.set('INCIDENT_VISIT_LOOKBACK', 'SERVICE_USER', SU, {
        mode: 'TODAY',
        days: 1,
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      svc.set('ALERT_ROUTING_HANDOVER_URGENT', 'BRANCH', null, route('BELL')),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('resetting removes the value with an audit row; nothing set means nothing written', async () => {
    const prisma = makePrisma();
    const svc = new CarePolicyService(prisma as never);
    await svc.clear(
      'CARER_UNSYNCED_REMINDER_MINUTES',
      'ORGANISATION',
      null,
      'u1',
    );
    expect(prisma.$transaction).not.toHaveBeenCalled();
    prisma.carePolicySetting.findUnique.mockResolvedValue({ value: 30 });
    await svc.clear(
      'CARER_UNSYNCED_REMINDER_MINUTES',
      'ORGANISATION',
      null,
      'u1',
    );
    expect(prisma.$transaction).toHaveBeenCalledWith(['delete-op', 'audit-op']);
  });
});

describe('leaving-check policies (X18)', () => {
  it('resolves each check for the client, most specific level first, in one read', async () => {
    const findMany = jest.fn().mockResolvedValue([
      {
        ruleKey: 'LEAVING_CHECK_HOME_SECURE',
        level: 'ORGANISATION',
        scopeKey: ORGANISATION_SCOPE,
        value: 'OPTIONAL',
      },
      {
        ruleKey: 'LEAVING_CHECK_HOME_SECURE',
        level: 'SERVICE_USER',
        scopeKey: SU,
        value: 'REQUIRED',
      },
      {
        ruleKey: 'CLOCK_OUT_WITHOUT_LEAVING_CHECKS',
        level: 'ORGANISATION',
        scopeKey: ORGANISATION_SCOPE,
        value: 'REJECT',
      },
    ]);
    const prisma = {
      serviceUser: {
        findFirst: jest.fn().mockResolvedValue({ id: SU, locationId: BRANCH }),
      },
      carePolicySetting: { findMany },
    };
    const svc = new CarePolicyService(prisma as never);
    await expect(
      svc.leavingCheckPolicy({ serviceUserId: SU }),
    ).resolves.toEqual({
      requirements: {
        personSafeComfortable: 'REQUIRED_NO_WITH_NOTE',
        homeSecure: 'REQUIRED',
      },
      missingPolicy: 'REJECT',
    });
    expect(findMany).toHaveBeenCalledTimes(1);
  });

  it('uses the defaults when settings cannot be read', async () => {
    const prisma = {
      serviceUser: {
        findFirst: jest.fn().mockRejectedValue(new Error('db down')),
      },
      carePolicySetting: { findMany: jest.fn() },
    };
    const svc = new CarePolicyService(prisma as never);
    await expect(
      svc.leavingCheckPolicy({ serviceUserId: SU }),
    ).resolves.toEqual({
      requirements: {
        personSafeComfortable: 'REQUIRED_NO_WITH_NOTE',
        homeSecure: 'REQUIRED_NO_WITH_NOTE',
      },
      missingPolicy: 'ACCEPT_AND_FLAG',
    });
  });

  it('a "No" on a leaving check is a safety alert: never below a bell', () => {
    expect(() =>
      carePolicyRule('ALERT_ROUTING_LEAVING_SAFETY_CONCERN')!.parse(
        route('DIGEST'),
      ),
    ).toThrow(/at least as a bell/);
    expect(
      carePolicyRule('ALERT_ROUTING_LEAVING_CHECKS_MISSING')!.default,
    ).toEqual(route('DIGEST'));
    expect(() =>
      carePolicyRule('LEAVING_CHECK_PERSON_SAFE')!.parse('SOMETIMES'),
    ).toThrow();
  });
});
