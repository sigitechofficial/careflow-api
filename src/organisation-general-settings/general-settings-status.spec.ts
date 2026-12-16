import { readdirSync, readFileSync } from 'fs';
import { join, relative, sep } from 'path';
import { Prisma } from '@prisma/client';
import {
  COMING_SOON_GENERAL_SETTINGS,
  GENERAL_SETTINGS_META_COLUMNS,
  GENERAL_SETTINGS_READ_THROUGH,
  GENERAL_SETTINGS_USED_BY_OFFICE_SCREENS,
  GENERAL_SETTINGS_WAITING_FOR_CARE_APP,
  REPLACED_GENERAL_SETTINGS,
  generalSettingsFieldStatus,
} from './general-settings-status';

/**
 * SET-2 guard: a General setting can't be saved without anything using it, unless it is marked "Coming soon".
 * "Used" means named in API code outside the settings folder (not in tests), read through a helper that such
 * code calls, or listed as used by the office screens.
 */
const SRC = join(__dirname, '..');
const SETTINGS_DIR = __dirname;

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) sourceFiles(path, out);
    else if (entry.name.endsWith('.ts') && !entry.name.endsWith('.spec.ts')) out.push(path);
  }
  return out;
}

const outside = sourceFiles(SRC)
  .filter((p) => !p.startsWith(SETTINGS_DIR + sep))
  .map((p) => ({ path: relative(SRC, p), text: readFileSync(p, 'utf8') }));

const namedOutside = (name: string) =>
  outside.filter((f) => new RegExp(`\\b${name}\\b`).test(f.text)).map((f) => f.path);

const columns = Object.keys(Prisma.OrganisationGeneralSettingsScalarFieldEnum).filter(
  (c) => !(GENERAL_SETTINGS_META_COLUMNS as readonly string[]).includes(c),
);
const comingSoon = new Set<string>(COMING_SOON_GENERAL_SETTINGS);

describe('General settings status (SET-2 guard)', () => {
  it('every setting is used somewhere, or marked Coming soon', () => {
    const unused = columns.filter(
      (c) =>
        !comingSoon.has(c) &&
        !(c in REPLACED_GENERAL_SETTINGS) &&
        !GENERAL_SETTINGS_READ_THROUGH[c] &&
        !GENERAL_SETTINGS_USED_BY_OFFICE_SCREENS[c] &&
        namedOutside(c).length === 0,
    );
    // Make it work, or add it to COMING_SOON_GENERAL_SETTINGS so the office sees "Coming soon".
    expect(unused).toEqual([]);
  });

  it('a Coming soon setting is not used yet (take it off the list when you build it)', () => {
    const waiting = new Set<string>(GENERAL_SETTINGS_WAITING_FOR_CARE_APP);
    const used = COMING_SOON_GENERAL_SETTINGS.filter((c) => !waiting.has(c)).map((c) => ({ column: c, files: namedOutside(c) })).filter(
      (u) => u.files.length > 0,
    );
    expect(used).toEqual([]);
  });

  it('a replaced setting is not used', () => {
    expect(Object.keys(REPLACED_GENERAL_SETTINGS).filter((c) => namedOutside(c).length > 0)).toEqual([]);
  });

  it('each read-through helper is called from outside the settings folder', () => {
    const notCalled = Object.entries(GENERAL_SETTINGS_READ_THROUGH)
      .filter(([, helper]) => namedOutside(helper!).length === 0)
      .map(([column, helper]) => `${column} via ${helper}`);
    expect(notCalled).toEqual([]);
  });

  it('lists name real columns only, and a column is on one list at most', () => {
    const listed = [
      ...COMING_SOON_GENERAL_SETTINGS,
      ...Object.keys(REPLACED_GENERAL_SETTINGS),
      ...Object.keys(GENERAL_SETTINGS_READ_THROUGH),
      ...Object.keys(GENERAL_SETTINGS_USED_BY_OFFICE_SCREENS),
    ];
    expect(listed.filter((c) => !columns.includes(c))).toEqual([]);
    expect(listed.filter((c, i) => listed.indexOf(c) !== i)).toEqual([]);
  });

  it('serves a status for every setting column', () => {
    const status = generalSettingsFieldStatus();
    expect(Object.keys(status).sort()).toEqual([...columns].sort());
    expect(Object.values(status).filter((s) => s === 'COMING_SOON')).toHaveLength(comingSoon.size);
    expect(status.domWorkPatternCycles).toBe('COMING_SOON');
    expect(status.alertBeepOnNewAlert).toBe('REPLACED');
    expect(status.timezone).toBe('LIVE');
  });
});
