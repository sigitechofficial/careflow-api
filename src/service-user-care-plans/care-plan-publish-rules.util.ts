/**
 * B4: rules checked when a care plan is published.
 * - The next review date must be after today (organisation day): a plan is never published already
 *   "Review overdue".
 * - Optional organisation setting "Minimum fields to publish a care plan" (Settings › General ›
 *   Service management; 0 = off, the default): the plan needs at least that many answered fields.
 */
export const MIN_FIELDS_SETTING =
  'Settings › General › Service management › "Minimum fields to publish a care plan"';

/** A care-plan field counts as filled when it holds an answer (meta keys such as the review date never count). */
export function countFilledCarePlanFields(
  values: Record<string, unknown> | null | undefined,
): number {
  if (!values || typeof values !== 'object') return 0;
  let n = 0;
  for (const [key, value] of Object.entries(values)) {
    if (key.startsWith('__')) continue;
    if (isFilled(value)) n += 1;
  }
  return n;
}

function isFilled(value: unknown): boolean {
  if (value == null) return false;
  if (typeof value === 'string') return value.trim().length > 0;
  if (typeof value === 'number') return Number.isFinite(value);
  if (typeof value === 'boolean') return true;
  if (Array.isArray(value)) return value.some(isFilled);
  if (typeof value === 'object')
    return Object.values(value as Record<string, unknown>).some(isFilled);
  return false;
}

/** Why publishing is refused, or null. `today` is the organisation's YYYY-MM-DD. */
export function carePlanPublishRefusal(params: {
  nextReviewDay: string | null;
  today: string;
  filledFields: number;
  minFields: number;
}): string | null {
  if (params.nextReviewDay && params.nextReviewDay <= params.today) {
    return 'The next review date must be after today. Choose a later review date, then publish.';
  }
  if (params.minFields > 0 && params.filledFields < params.minFields) {
    return `This care plan has ${params.filledFields} of the ${params.minFields} answered fields needed to publish (${MIN_FIELDS_SETTING}).`;
  }
  return null;
}
