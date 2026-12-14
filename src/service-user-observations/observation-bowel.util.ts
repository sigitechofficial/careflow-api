/**
 * BW1 / BW2 (D41): what a bowel record means.
 *
 * - `opened`: YES (default when a Bristol type is given) or NO ("no bowel movement this visit").
 * - `bristol` TYPE_1..TYPE_7 (required when opened), `continence`, `amount`, `blood`, `colour`.
 * Loose stools (Type 6–7) and blood are graded WARNING on the record; whether the office is
 * alerted follows the "Bowel alerts" settings (count in 24 hours, blood), and "not opened for
 * N days" is checked daily.
 */
import type { ObservationSeverity } from '@prisma/client';

export const BOWEL_OPENED = ['YES', 'NO'] as const;
export const BOWEL_AMOUNT = [
  { value: 'SMALL', label: 'Small' },
  { value: 'MEDIUM', label: 'Medium' },
  { value: 'LARGE', label: 'Large' },
] as const;
export const BOWEL_BLOOD = [
  { value: 'NONE', label: 'No blood' },
  { value: 'FRESH', label: 'Fresh (red) blood' },
  { value: 'DARK', label: 'Dark / black (tarry)' },
] as const;
export const BOWEL_COLOUR = [
  { value: 'BROWN', label: 'Brown' },
  { value: 'YELLOW', label: 'Yellow / pale' },
  { value: 'GREEN', label: 'Green' },
  { value: 'BLACK', label: 'Black' },
  { value: 'RED', label: 'Red' },
  { value: 'OTHER', label: 'Other' },
] as const;

function code(raw: unknown): string {
  return typeof raw === 'string' ? raw.trim().toUpperCase() : '';
}

/** 1–7 from "TYPE_7", "7" or 7; null if not a Bristol type. */
export function bristolNumber(payload: Record<string, unknown> | null | undefined): number | null {
  const raw = payload?.bristol ?? payload?.bowelType;
  const n =
    typeof raw === 'number'
      ? raw
      : typeof raw === 'string'
        ? Number(raw.replace(/^TYPE_?/i, '').trim())
        : NaN;
  return Number.isInteger(n) && n >= 1 && n <= 7 ? n : null;
}

/** False only for an explicit "no bowel movement" record. */
export function bowelOpened(payload: Record<string, unknown> | null | undefined): boolean {
  const opened = code(payload?.opened);
  if (opened === 'NO') return false;
  return opened === 'YES' || bristolNumber(payload) != null;
}

export function isLooseStool(payload: Record<string, unknown> | null | undefined): boolean {
  const n = bristolNumber(payload);
  return bowelOpened(payload) && n != null && n >= 6;
}

export function hasBlood(payload: Record<string, unknown> | null | undefined): boolean {
  const b = code(payload?.blood);
  const colour = code(payload?.colour);
  return b === 'FRESH' || b === 'DARK' || colour === 'BLACK' || colour === 'RED';
}

export type BowelGrade = {
  severity: ObservationSeverity;
  loose: boolean;
  blood: boolean;
  /** "Type 7 (liquid) stool", "Blood: fresh (red) blood" … for the record and alert. */
  reasons: string[];
};

export function gradeBowel(payload: Record<string, unknown> | null | undefined): BowelGrade {
  const loose = isLooseStool(payload);
  const blood = bowelOpened(payload) && hasBlood(payload);
  const reasons: string[] = [];
  if (loose) {
    const n = bristolNumber(payload);
    reasons.push(`Type ${n} (${n === 7 ? 'liquid' : 'mushy'}) stool`);
  }
  if (blood) {
    const b = BOWEL_BLOOD.find((o) => o.value === code(payload?.blood));
    reasons.push(b && b.value !== 'NONE' ? `Blood: ${b.label.toLowerCase()}` : 'Blood or black stool');
  }
  return { severity: loose || blood ? 'WARNING' : 'NORMAL', loose, blood, reasons };
}

/** BW2: a record is valid when it says no movement, or gives a Bristol type. */
export function bowelPayloadProblem(payload: Record<string, unknown>): string | null {
  const opened = code(payload.opened);
  if (opened && !BOWEL_OPENED.includes(opened as (typeof BOWEL_OPENED)[number])) {
    return 'opened must be YES or NO';
  }
  if (opened !== 'NO' && bristolNumber(payload) == null) return 'bristol is required';
  const checks: Array<[string, ReadonlyArray<{ value: string }>]> = [
    ['amount', BOWEL_AMOUNT],
    ['blood', BOWEL_BLOOD],
    ['colour', BOWEL_COLOUR],
  ];
  for (const [key, options] of checks) {
    const v = code(payload[key]);
    if (v && !options.some((o) => o.value === v)) return `${key} is not a valid option`;
  }
  return null;
}
