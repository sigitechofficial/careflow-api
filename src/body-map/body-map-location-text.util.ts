import { isBodyMapRegionId } from './body-map-location-label.util';

const COORDS = /\(\s*\d+(?:\.\d+)?%\s*,\s*\d+(?:\.\d+)?%\s*\)/;
const KEBAB_ID = /^[a-z0-9]+(?:-[a-z0-9]+)+$/;
const GENERIC = new Set(['left', 'right', 'centre', 'center', 'front', 'back']);

/**
 * BM-R6 (run 19): the stored location text is only the carer's own words. The app's generated
 * summary ("Back · Sacrum · Centre · Back (48.2%, 51.2%) · sacrum-back") repeats the body part, side
 * and view (kept in their own columns) and adds coordinates and the region id, which screen readers
 * then read out. Null when nothing of the carer's own is left.
 */
export function cleanBodyMapLocationText(
  text: string | null | undefined,
  known: {
    bodyPart?: string | null;
    side?: string | null;
    bodyView?: string | null;
  },
): string | null {
  if (!text?.trim()) return null;
  const skip = new Set(
    [known.bodyPart, known.side, known.bodyView]
      .filter(Boolean)
      .map((v) => String(v).trim().toLowerCase()),
  );
  const kept: string[] = [];
  for (const raw of text.split('·')) {
    const t = raw.trim();
    if (!t || COORDS.test(t) || KEBAB_ID.test(t) || isBodyMapRegionId(t))
      continue;
    const lower = t.toLowerCase();
    if (
      skip.has(lower) ||
      GENERIC.has(lower) ||
      kept.some((k) => k.toLowerCase() === lower)
    )
      continue;
    kept.push(t);
  }
  return kept.length ? kept.join(' · ') : null;
}
