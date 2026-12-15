import { readFileSync } from 'fs';
import { join } from 'path';
import {
  ACCOUNTANT_KEYS,
  MANAGEMENT_OVERSIGHT_KEYS,
  REGISTERED_MANAGER_ONLY_KEYS,
  isRegisteredManagerOnly,
  ensureAdditionalRoles,
  isExcludedFromRegisteredManager,
  registeredManagerKeys,
} from '../../prisma/seeds/additional-roles.seed';
import { EXPLICIT_GRANT_PERMISSIONS } from '../../prisma/seed-lib/explicit-grant-permissions';

describe('Registered Manager permissions (R-1)', () => {
  it('has everything a Manager has: CQC evidence, approvals, payroll read and deletes', () => {
    const manager = [
      'service_users.read',
      'cqc_evidence.manage',
      'service_users.care_plan.approve',
      'billing.invoice_runs.approve',
      'billing.rates.approve',
      'payroll.runs.read',
      'service_users.medications.delete',
      'settings.company.update',
    ];
    expect(registeredManagerKeys(manager)).toEqual(expect.arrayContaining(manager));
  });

  it('leaves out only the powers given on purpose (pay authorisation, settling, closing payroll)', () => {
    for (const key of EXPLICIT_GRANT_PERMISSIONS) expect(isExcludedFromRegisteredManager(key)).toBe(true);
    expect(registeredManagerKeys(['billing.payroll_runs.approve', 'roles.manage'])).not.toContain(
      'billing.payroll_runs.approve',
    );
  });

  it('adds training, policy approval, compliance verification and safeguarding', () => {
    expect(registeredManagerKeys([])).toEqual(
      expect.arrayContaining([
        'learning.assignments.manage',
        'policies.approve',
        'employees.compliance.verify',
        'incidents.view_highly_confidential',
      ]),
    );
  });
});

describe('Registered Manager only keys (R-1 split, 15 Dec 2026)', () => {
  it('are highly confidential incidents, sending CQC notifications, the evidence pack and policy approval', () => {
    expect([...REGISTERED_MANAGER_ONLY_KEYS].sort()).toEqual(
      [
        'cqc_evidence.export',
        'cqc_notifications.submit',
        'incidents.view_highly_confidential',
        'policies.approve',
        'policies.publish',
      ].sort(),
    );
  });

  it('Manager oversight holds none of them; the Registered Manager gets all of them on top of Manager', () => {
    expect(MANAGEMENT_OVERSIGHT_KEYS.filter(isRegisteredManagerOnly)).toEqual([]);
    expect(registeredManagerKeys(['service_users.read'])).toEqual(
      expect.arrayContaining([...REGISTERED_MANAGER_ONLY_KEYS, ...MANAGEMENT_OVERSIGHT_KEYS, 'service_users.read']),
    );
  });

  it('the seed never gives Manager a Registered Manager only key', () => {
    const seed = readFileSync(join(__dirname, '../../prisma/seed.ts'), 'utf8');
    expect(seed).toMatch(/roleName === 'Manager' \? keys\.filter\(\(k\) => !isRegisteredManagerOnly\(k\)\)/);
  });
});

describe('management role baseline migration (R-1, R-2)', () => {
  const sql = readFileSync(
    join(__dirname, '../../prisma/migrations/20270415000400_management_role_baseline/migration.sql'),
    'utf8',
  );
  const quoted = (block: string) => [...block.matchAll(/'([a-z_.]+)'/g)].map((m) => m[1]);

  const valuesBlocks = () => {
    const blocks: string[] = [];
    let at = 0;
    while (sql.indexOf('(VALUES', at) >= 0) {
      const start = sql.indexOf('(VALUES', at);
      const end = sql.indexOf(') AS v(k)', start);
      blocks.push(sql.slice(start, end));
      at = end;
    }
    return blocks;
  };

  it('gives Manager exactly the oversight keys the seed gives, and the Registered Manager those plus its own', () => {
    const [manager, registeredManager] = valuesBlocks();
    expect(quoted(manager).sort()).toEqual([...MANAGEMENT_OVERSIGHT_KEYS].sort());
    expect(quoted(registeredManager).sort()).toEqual(
      [...MANAGEMENT_OVERSIGHT_KEYS, ...REGISTERED_MANAGER_ONLY_KEYS].sort(),
    );
  });

  it('keeps "Record submission" for every role that can manage notifications today (Manager included)', () => {
    const step2 = sql.slice(sql.indexOf('-- 2.'), sql.indexOf('-- 3.'));
    expect(step2).toContain("'cqc_notifications.submit'");
    expect(step2).toContain("r.\"systemKey\" IN ('SUPER_ADMIN', 'ADMIN')");
    expect(step2).toMatch(/OR EXISTS \([\s\S]*xp\."key" = 'cqc_notifications\.manage'/);
    expect(step2).not.toContain('"systemKey" IS NULL');
  });

  it('keeps the explicit-grant powers out of the Registered Manager, as the seed does', () => {
    const block = sql.slice(sql.indexOf('NOT IN ('), sql.indexOf('AND NOT EXISTS', sql.indexOf('NOT IN (')));
    expect(quoted(block).sort()).toEqual([...EXPLICIT_GRANT_PERMISSIONS].sort());
  });

  it('only adds, by system key', () => {
    expect(sql).not.toMatch(/\bDELETE\b|\bUPDATE\b/);
    expect(sql).not.toMatch(/r\."name"|rm\."name"/);
  });
});

describe('Accountant permissions', () => {
  it('is read-only finance with no clinical or management keys', () => {
    expect(ACCOUNTANT_KEYS.some((k) => k.endsWith('.manage'))).toBe(false);
    expect(
      ACCOUNTANT_KEYS.some((k) => /medic|care_plan|incidents|body_map/.test(k)),
    ).toBe(false);
    expect(ACCOUNTANT_KEYS).toEqual(
      expect.arrayContaining([
        'billing.invoice_runs.read',
        'payroll.runs.read',
      ]),
    );
  });
});

describe('ensureAdditionalRoles', () => {
  const makePrisma = (existingRoles: string[]) => {
    const created: { name: string; perms: number }[] = [];
    const prisma = {
      rolePermission: {
        findMany: jest
          .fn()
          .mockResolvedValue([{ permission: { key: 'service_users.read' } }]),
      },
      role: {
        findFirst: jest.fn(({ where }: { where: { name: string } }) =>
          Promise.resolve(
            existingRoles.includes(where.name) ? { id: 'x' } : null,
          ),
        ),
      },
      permission: {
        findMany: jest.fn(({ where }: { where: { key: { in: string[] } } }) =>
          Promise.resolve(where.key.in.map((key, i) => ({ id: `p${i}`, key }))),
        ),
      },
      $transaction: jest.fn(async (fn: (tx: unknown) => Promise<void>) => {
        let name = '';
        await fn({
          role: {
            create: jest.fn(({ data }: { data: { name: string } }) => {
              name = data.name;
              return Promise.resolve({ id: 'r1' });
            }),
          },
          rolePermission: {
            createMany: jest.fn(({ data }: { data: unknown[] }) => {
              created.push({ name, perms: data.length });
              return Promise.resolve({ count: data.length });
            }),
          },
        });
      }),
    };
    return { prisma, created };
  };

  beforeEach(() =>
    jest.spyOn(console, 'log').mockImplementation(() => undefined),
  );
  afterEach(() => jest.restoreAllMocks());

  it('creates both roles with their permissions when missing', async () => {
    const { prisma, created } = makePrisma([]);
    await ensureAdditionalRoles(prisma as never);
    expect(created.map((c) => c.name)).toEqual([
      'Registered Manager',
      'Accountant',
    ]);
    expect(created[1].perms).toBe(ACCOUNTANT_KEYS.length);
  });

  it('never touches a role that already exists (office edits are kept)', async () => {
    const { prisma, created } = makePrisma([
      'Registered Manager',
      'Accountant',
    ]);
    await ensureAdditionalRoles(prisma as never);
    expect(created).toEqual([]);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });
});
