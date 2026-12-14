import { DEFAULT_MEDICATION_ADMINISTRATION_ROUNDS } from '../../prisma/seed-data/medication-administration-rounds.defaults';
import {
  DEFAULT_SLOT_LINK_FIELDS,
  DEFAULT_SLOT_SCHEDULING_OPTIONS,
  mergeSlotSchedulingOptions,
} from './visit-plan-slot-options.defaults';

export type MedicationRoundCatalogRow = {
  code: string;
  name: string;
  time: string;
  windowStart: string | null;
  windowEnd: string | null;
  sortOrder: number;
};

export const LEGACY_VISIT_SLOT_TO_ROUND: Record<string, string> = {
  LUNCH: 'MIDDAY',
  TEA: 'AFTERNOON',
};

export function normalizeVisitPlanSlotCode(code: string): string {
  const upper = code.trim().toUpperCase();
  return LEGACY_VISIT_SLOT_TO_ROUND[upper] ?? upper;
}

function hm(value: string | null | undefined, fallback: string): string {
  if (!value?.trim()) return fallback;
  const m = /^(\d{1,2}):(\d{2})/.exec(value.trim());
  if (!m?.[1] || !m[2]) return fallback;
  return `${m[1].padStart(2, '0')}:${m[2]}`;
}

export function slotLabel(code: string, roundNameByCode?: Map<string, string>): string {
  const normalized = normalizeVisitPlanSlotCode(code);
  return roundNameByCode?.get(normalized) ?? roundNameByCode?.get(code) ?? code;
}

/**
 * The name a visit is shown and put on the rota with: its own name (e.g. "Morning call" from the
 * accepted quote) or else its time slot's name ("Morning"). `visitName` is not optional so a
 * query that forgets to select it does not compile.
 */
export function visitPlanSlotName(
  slot: { slotCode: string; medicationRoundCode: string | null; visitName: string | null },
  roundNameByCode?: Map<string, string>,
): string {
  return slot.visitName?.trim() || slotLabel(slot.medicationRoundCode ?? slot.slotCode, roundNameByCode);
}

/** A time slot window that ends before it starts runs past midnight (e.g. Night 20:00–07:00). */
function startsInWindow(startHm: string, windowStart: string, windowEnd: string): boolean {
  return windowEnd > windowStart
    ? startHm >= windowStart && startHm < windowEnd
    : startHm >= windowStart || startHm < windowEnd;
}

/**
 * The time slot (Settings → Time slots) whose window holds a visit starting at `startHm`, the same
 * rule the visit plan editor and extra visits use. The last minute of the day belongs to the slot
 * that ends there (Night 20:00–23:59). Null when no window covers it.
 */
export function roundForStartTime<R extends { windowStart: string | null; windowEnd: string | null }>(
  rounds: R[],
  startHm: string,
): R | null {
  const withWindow = rounds.filter((r) => r.windowStart && r.windowEnd);
  return (
    withWindow.find((r) => startsInWindow(startHm, r.windowStart!, r.windowEnd!)) ??
    withWindow.find((r) => r.windowEnd! >= '23:59' && startHm === r.windowEnd) ??
    null
  );
}

/** Code of the visit row group for visits no time slot window covers ("Other visits" in the editor). */
export const OTHER_VISITS_SLOT_CODE = 'OTHER';

/**
 * Row code for one more visit in a time slot: the slot's own code first (`MORNING`), then
 * `MORNING__2`, `MORNING__3`, … (the editor's code style). `taken` holds codes already used.
 */
export function nextVisitSlotCode(roundCode: string, taken: Set<string>): string {
  if (!taken.has(roundCode)) return roundCode;
  for (let n = 2; ; n += 1) {
    const code = `${roundCode}__${n}`;
    if (!taken.has(code)) return code;
  }
}

export function defaultVisitPlanSlotsFromRounds(
  rounds: MedicationRoundCatalogRow[] = DEFAULT_MEDICATION_ADMINISTRATION_ROUNDS,
): Array<{
  slotCode: string;
  daysOfWeek: number[];
  plannedStartTime: string;
  plannedEndTime: string;
  requiredCarers: number;
  isEnabled: boolean;
  medicationRoundCode: string | null;
  notes: string;
  sortOrder: number;
} & typeof DEFAULT_SLOT_SCHEDULING_OPTIONS &
  typeof DEFAULT_SLOT_LINK_FIELDS> {
  const sorted = [...rounds].sort(
    (a, b) => (a.sortOrder ?? 99) - (b.sortOrder ?? 99) || a.name.localeCompare(b.name),
  );

  return sorted.map((round, index) => ({
    slotCode: round.code,
    daysOfWeek: [1, 2, 3, 4, 5, 6, 0],
    plannedStartTime: hm(round.windowStart, round.time),
    plannedEndTime: hm(round.windowEnd, round.time),
    requiredCarers: 1,
    isEnabled: false,
    medicationRoundCode: round.code,
    notes: '',
    sortOrder: round.sortOrder ?? index,
    ...DEFAULT_SLOT_LINK_FIELDS,
    ...mergeSlotSchedulingOptions(null),
  }));
}

export function defaultVisitPlanSlots() {
  return defaultVisitPlanSlotsFromRounds();
}

export const ALL_WEEK_DAYS = [1, 2, 3, 4, 5, 6, 0] as const;
