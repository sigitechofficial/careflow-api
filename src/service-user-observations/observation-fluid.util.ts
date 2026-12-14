/**
 * FL1 (D41): one fluid contract for every writer and reader.
 *
 * A fluid entry is `payload.fluidInMl` and/or `payload.fluidOutMl` (ml, ≥ 0) plus an optional
 * `payload.drinkType`. The carer app sends a single amount as `value` ("200 ml") /
 * `numericValue`; older records used `intakeMl`, `totalMl` or `outputMl`. Every write path
 * normalises to the contract, and the D41 migration rewrote older rows, so charts and daily
 * totals read one shape.
 */

export const FLUID_TYPE_CODES = new Set(['FLUID_MONITOR', 'FLUID', 'FLUID_INTAKE']);

export const FLUID_DRINK_TYPES = [
  { value: 'WATER', label: 'Water' },
  { value: 'TEA_COFFEE', label: 'Tea / coffee' },
  { value: 'JUICE_SQUASH', label: 'Juice / squash' },
  { value: 'MILK', label: 'Milk' },
  { value: 'SUPPLEMENT', label: 'Supplement drink' },
  { value: 'SOUP_JELLY', label: 'Soup / jelly / ice lolly' },
  { value: 'THICKENED', label: 'Thickened drink' },
  { value: 'OTHER', label: 'Other' },
] as const;

export function isFluidType(typeCode: string | null | undefined): boolean {
  return FLUID_TYPE_CODES.has(String(typeCode ?? '').toUpperCase());
}

/** Leading number of "200 ml", "20099999 ml", "37.5 °C"; null if there is none. */
export function readingNumber(raw: unknown): number | null {
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null;
  if (typeof raw !== 'string') return null;
  const t = raw.trim().replace(/,/g, '');
  if (!t) return null;
  if (!Number.isNaN(Number(t))) return Number(t);
  const m = t.match(/-?\d+(?:\.\d+)?/);
  return m ? Number(m[0]) : null;
}

function ml(raw: unknown): number | null {
  const n = readingNumber(raw);
  return n == null ? null : n;
}

export type FluidAmounts = { inMl: number | null; outMl: number | null };

/** In / out of one fluid record, from the contract or the older shapes. */
export function fluidAmounts(
  payload: Record<string, unknown> | null | undefined,
  numericValue?: number | null,
): FluidAmounts {
  const p = payload ?? {};
  const inMl = ml(p.fluidInMl) ?? ml(p.intakeMl) ?? ml(p.totalMl);
  const outMl = ml(p.fluidOutMl) ?? ml(p.outputMl);
  if (inMl == null && outMl == null) {
    // A single amount (carer app): "in" unless the entry says it is output.
    const single = numericValue ?? ml(p.value);
    if (single != null) {
      const out = typeof p.direction === 'string' && p.direction.toUpperCase() === 'OUT';
      return out ? { inMl: null, outMl: single } : { inMl: single, outMl: null };
    }
  }
  return { inMl, outMl };
}

/**
 * The payload written for a fluid record: contract fields set, the single amount mirrored as
 * `numericValue` (in, else out) so lists and charts that read the number agree.
 */
export function normaliseFluidRecord(
  payload: Record<string, unknown>,
  numericValue: number | null | undefined,
): { payload: Record<string, unknown>; numericValue: number | null } {
  const { inMl, outMl } = fluidAmounts(payload, numericValue ?? null);
  const next: Record<string, unknown> = { ...payload };
  if (inMl != null) next.fluidInMl = inMl;
  if (outMl != null) next.fluidOutMl = outMl;
  return { payload: next, numericValue: inMl ?? outMl ?? numericValue ?? null };
}
