import { readdirSync, readFileSync, statSync } from 'fs';
import { join, relative, sep } from 'path';
import { SYSTEM_ROLE_NAME } from './system-roles';

/**
 * QA-V4-001 guard: privilege must never again be decided by a role's editable display NAME.
 *
 * Scans every non-test TypeScript file under src/ for the patterns that caused the defect: comparing a
 * user's role names, querying roles by a built-in role's name, or naming a built-in role in a constant.
 * Use the system key instead (`isSuperAdmin(user)`, `holdsSystemRole(user, SYSTEM_ROLE.X)`,
 * `role: { systemKey: SYSTEM_ROLE.X }`, `systemKeysOf(roles)`).
 *
 * If a new match is not a privilege decision, prefer rewriting it with the key anyway; only add an
 * allowance below with a reason a reviewer can check.
 */
const SRC = join(__dirname, '..', '..');

/** file (posix, relative to src) → why its match is not a privilege decision. */
const ALLOWED: Record<string, string> = {
  'common/auth/system-roles.ts': 'defines the canonical names, used for messages and the seed',
  // Survey alert / reminder owners are matched to roles by their usual names to route a task; reserved
  // built-in names (case-insensitive unique) mean only the real built-in role can match.
  'surveys/survey-alert-rules.util.ts': 'task routing by owner name, not privilege',
  'dev-tools/ia-autofill-build.util.ts': 'QA form-filler text (a job title typed into an assessment), not a role',
};

/** Lines about employment RBAC *levels* (lookup values that share some role names), not identity roles. */
const LINE_ALLOWED = /RBAC_LEVEL/

const NAMES = Object.values(SYSTEM_ROLE_NAME).map((n) => n.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&'));
const NAME_ALT = `(?:${NAMES.join('|')})`;

const RULES: Array<{ id: string; re: RegExp; hint: string }> = [
  {
    id: 'IDENTITY_ROLE',
    re: /\bIDENTITY_ROLE\b|\bCOMPANY_WIDE_IDENTITY_ROLES\b|\bBRANCH_SCOPED_IDENTITY_ROLES\b/,
    hint: 'removed name constants: use SYSTEM_ROLE keys',
  },
  {
    id: 'user-roles-compare',
    re: /\.roles\??\.(?:includes|indexOf)\(/,
    hint: 'compares role display names: use isSuperAdmin()/holdsSystemRole() on roleKeys',
  },
  {
    id: 'role-name-equality',
    re: /\brole\??\.name\s*[!=]==|[!=]==\s*\w+(?:\??\.\w+)*\.role\??\.name\b|\br\.name\s*[!=]==\s*'/,
    hint: 'compares a role name: compare role.systemKey',
  },
  {
    id: 'query-by-system-name',
    re: new RegExp(`\\bname:\\s*(?:\\{\\s*(?:in|equals):\\s*\\[?[^\\]}]*)?'${NAME_ALT}'`),
    hint: 'queries roles by a built-in name: filter on systemKey',
  },
  {
    id: 'name-constant',
    re: new RegExp(`^\\s*(?:export\\s+)?const\\s+\\w+\\s*(?::[^=]+)?=\\s*(?:new Set\\(\\s*)?\\[?\\s*'${NAME_ALT}'`),
    hint: 'a constant holding a built-in role name: use SYSTEM_ROLE',
  },
];

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const p = join(dir, entry);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (p.endsWith('.ts') && !p.endsWith('.spec.ts') && !p.endsWith('.e2e-spec.ts') && !/\.(fake|test-harness)\.ts$/.test(p)) out.push(p);
  }
  return out;
}

describe('QA-V4-001: no role-name privilege checks', () => {
  const files = walk(SRC);

  it('scans the application source', () => {
    expect(files.length).toBeGreaterThan(200);
  });

  it('decides privilege by system key, never by a role display name', () => {
    const offences: string[] = [];
    for (const file of files) {
      const rel = relative(SRC, file).split(sep).join('/');
      if (ALLOWED[rel]) continue;
      const lines = readFileSync(file, 'utf8').split(/\r?\n/);
      lines.forEach((line, i) => {
        if (/^\s*(?:\/\/|\*|\/\*)/.test(line) || LINE_ALLOWED.test(line)) return;
        for (const rule of RULES) {
          if (rule.re.test(line)) offences.push(`${rel}:${i + 1} [${rule.id}] ${rule.hint}\n    ${line.trim()}`);
        }
      });
    }
    expect(offences).toEqual([]);
  });

  it('catches the patterns it is meant to catch', () => {
    const hit = (line: string) => RULES.some((r) => r.re.test(line));
    expect(hit(`if (user.roles?.includes('Super Admin')) return true;`)).toBe(true);
    expect(hit(`params.roles.includes(IDENTITY_ROLE.ADMIN)`)).toBe(true);
    expect(hit(`where: { role: { name: 'Super Admin' } }`)).toBe(true);
    expect(hit(`where: { name: { in: ['Admin', 'Manager'] }, deletedAt: null }`)).toBe(true);
    expect(hit(`if (role.name === INDEPENDENT_REVIEWER_ROLE) {`)).toBe(true);
    expect(hit(`const SUPER_ADMIN_ROLE = 'Super Admin';`)).toBe(true);
    expect(hit(`roles.filter((r) => r.name === 'Admin')`)).toBe(true);
    expect(hit(`if (isSuperAdmin(user)) return true;`)).toBe(false);
    expect(hit(`where: { role: { systemKey: SYSTEM_ROLE.SUPER_ADMIN } }`)).toBe(false);
  });
});
