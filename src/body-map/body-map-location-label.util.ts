import type { BodyMapBodyView, BodyMapSide } from '@prisma/client';

/**
 * RC16 / BM2 / BM9: one plain-words label for where a body-map mark is, e.g.
 * "Right forearm (front)". Worked out from the stored body part, side and view, so it never goes
 * stale and needs no copy of the app's anatomy list. Raw region ids are never shown.
 */
const VIEW_LABEL: Record<BodyMapBodyView, string> = {
  FRONT: 'front',
  BACK: 'back',
  LEFT: 'left side',
  RIGHT: 'right side',
  FACE: 'face',
  HAND: 'hand',
  FOOT: 'foot',
};

const REGION_ID = /^[a-z0-9]+(-[a-z0-9]+)+$/;

/** True for an app anatomy id such as `right-arm-lower-front` (not carer-written text). */
export function isBodyMapRegionId(value: string | null | undefined): boolean {
  return Boolean(value && REGION_ID.test(value.trim()));
}

export function bodyMapLocationLabel(input: {
  bodyPart: string;
  side?: BodyMapSide | null;
  bodyView?: BodyMapBodyView | null;
}): string {
  // Older records may hold an id-like part ('arm-lower-front'): read it as words.
  const raw = input.bodyPart.trim();
  const part = isBodyMapRegionId(raw) ? raw.replace(/-/g, ' ') : raw;
  const sideWord =
    input.side === 'LEFT' ? 'Left' : input.side === 'RIGHT' ? 'Right' : null;
  const alreadySided = /^(left|right)\b/i.test(part);
  const core =
    sideWord && !alreadySided
      ? `${sideWord} ${part.charAt(0).toLowerCase()}${part.slice(1)}`
      : part;
  const view = input.bodyView ? VIEW_LABEL[input.bodyView] : null;
  // The face, hand and foot views are close-ups of that part; repeating it reads oddly.
  const showView = view && !new RegExp(`\\b${view}\\b`, 'i').test(core);
  return showView ? `${core} (${view})` : core;
}

/** What the office and carer see for a mark: the label, then the carer's own detail if any. */
export function bodyMapMarkerDisplay(m: {
  bodyPart: string;
  side?: BodyMapSide | null;
  bodyView?: BodyMapBodyView | null;
  specificLocation?: string | null;
}): string {
  const label = bodyMapLocationLabel(m);
  const detail = m.specificLocation?.trim();
  if (
    !detail ||
    isBodyMapRegionId(detail) ||
    detail.toLowerCase() === m.bodyPart.trim().toLowerCase()
  ) {
    return label;
  }
  return `${label}: ${detail}`;
}
