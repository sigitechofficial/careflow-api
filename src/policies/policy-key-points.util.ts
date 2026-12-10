import { BadRequestException } from '@nestjs/common';

/**
 * Key points for staff (10 Dec 2026): a short summary the carer app shows first, before the
 * complete policy. Stored on PolicyVersion.keyPoints.
 *
 * - DB null: never set. Ready-made (library) policies then fall back to the "Key points for staff"
 *   heading their HTML starts with, so policies adopted before this field existed still show them.
 * - { intro: null, points: [] }: the office cleared them on purpose; no fallback.
 */
export type PolicyKeyPoints = { intro: string | null; points: string[] };

export const KEY_POINTS_HEADING = 'Key points for staff';

/** Technical limits only (not a business rule): keep a stored value to a sane size. */
const MAX_POINTS = 50;
const MAX_TEXT = 1000;

const ENTITIES: Record<string, string> = {
  '&amp;': '&',
  '&lt;': '<',
  '&gt;': '>',
  '&quot;': '"',
  '&#39;': "'",
  '&#x27;': "'",
  '&apos;': "'",
  '&nbsp;': ' ',
};

/** Plain text from a fragment of HTML (tags removed, common entities decoded, spaces collapsed). */
function plainText(html: string): string {
  return html
    .replace(/<(br|\/p|\/li|\/div|\/h\d)[^>]*>/gi, ' ')
    .replace(/<[^>]*>/g, '')
    .replace(/&(amp|lt|gt|quot|apos|nbsp|#39|#x27);/gi, (m) => ENTITIES[m.toLowerCase()] ?? m)
    .replace(/\s+/g, ' ')
    .trim();
}

/** Plain text a person typed: no markup kept, spaces collapsed. */
function cleanText(value: unknown): string {
  if (typeof value !== 'string') return '';
  return plainText(value);
}

/**
 * Validate and tidy key points sent by the admin form. Returns the value to store: empty points
 * and an empty intro store { intro: null, points: [] } (cleared on purpose).
 */
export function normaliseKeyPointsInput(input: unknown): PolicyKeyPoints {
  if (input === null) return { intro: null, points: [] };
  if (typeof input !== 'object' || Array.isArray(input)) {
    throw new BadRequestException('Key points must be an object with intro and points');
  }
  const raw = input as { intro?: unknown; points?: unknown };
  if (raw.points !== undefined && !Array.isArray(raw.points)) {
    throw new BadRequestException('Key points must be a list');
  }
  const intro = cleanText(raw.intro);
  const points = ((raw.points as unknown[] | undefined) ?? []).map(cleanText).filter(Boolean);
  if (points.length > MAX_POINTS) throw new BadRequestException(`A policy can have at most ${MAX_POINTS} key points`);
  if (intro.length > MAX_TEXT || points.some((p) => p.length > MAX_TEXT)) {
    throw new BadRequestException(`Each key point can be at most ${MAX_TEXT} characters`);
  }
  return { intro: intro || null, points };
}

/** The "Key points for staff" section at the start of a ready-made policy's HTML, if there is one. */
export function extractKeyPointsFromHtml(html: string | null | undefined): PolicyKeyPoints | null {
  if (!html) return null;
  const match = /^\s*<h2[^>]*>\s*Key points for staff\s*<\/h2>([\s\S]*?)(?=<h2[\s>]|$)/i.exec(html);
  if (!match) return null;
  const section = match[1];
  const introMatch = /<p[^>]*>([\s\S]*?)<\/p>/i.exec(section);
  const points = [...section.matchAll(/<li[^>]*>([\s\S]*?)<\/li>/gi)].map((m) => plainText(m[1])).filter(Boolean);
  const intro = introMatch ? plainText(introMatch[1]) : '';
  if (!points.length && !intro) return null;
  return { intro: intro || null, points };
}

/** Stored key points as a typed value, or null when the column is null or malformed. */
function storedKeyPoints(stored: unknown): PolicyKeyPoints | null {
  if (stored === null || stored === undefined || typeof stored !== 'object' || Array.isArray(stored)) return null;
  const raw = stored as { intro?: unknown; points?: unknown };
  const points = Array.isArray(raw.points)
    ? raw.points.filter((p): p is string => typeof p === 'string' && p.trim().length > 0)
    : [];
  const intro = typeof raw.intro === 'string' && raw.intro.trim() ? raw.intro : null;
  return { intro, points };
}

/**
 * Key points to show: the stored value when set (even if cleared), otherwise the ready-made
 * heading from the HTML. Null when there are none: show the complete policy.
 */
export function resolveKeyPoints(stored: unknown, contentHtml: string | null | undefined): PolicyKeyPoints | null {
  const own = storedKeyPoints(stored);
  const value = own ?? extractKeyPointsFromHtml(contentHtml);
  if (!value || (!value.points.length && !value.intro)) return null;
  return value;
}
