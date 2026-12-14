import { BadRequestException } from '@nestjs/common';

/** Clinicians who carry out a medication review (JRY-146). */
export const MEDICATION_REVIEWER_ROLES = ['GP', 'PHARMACIST', 'NURSE_PRESCRIBER', 'OTHER_PRESCRIBER'] as const;
export type MedicationReviewerRole = (typeof MEDICATION_REVIEWER_ROLES)[number];

const DAY_MS = 86_400_000;
const dayStart = (d: Date) => Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());

/**
 * The review and next-review dates of a medication review: the review is not in the future, and
 * the next review is after it and after today. With no next date, it is the review date plus the
 * organisation's interval (Settings › Reviews & reminders).
 */
export function resolveReviewDates(
  reviewDateIso: string,
  nextReviewIso: string | null | undefined,
  intervalDays: number,
  now = new Date(),
): { reviewDate: Date; nextReviewDate: Date } {
  const reviewDate = new Date(reviewDateIso);
  if (Number.isNaN(reviewDate.getTime())) throw new BadRequestException('reviewDate is not a valid date');
  if (dayStart(reviewDate) > dayStart(now)) throw new BadRequestException('A medication review cannot be dated in the future');
  const nextReviewDate = nextReviewIso
    ? new Date(nextReviewIso)
    : new Date(dayStart(reviewDate) + intervalDays * DAY_MS);
  if (Number.isNaN(nextReviewDate.getTime())) throw new BadRequestException('nextReviewDate is not a valid date');
  if (dayStart(nextReviewDate) <= dayStart(reviewDate)) {
    throw new BadRequestException('The next review must be after the review date');
  }
  if (dayStart(nextReviewDate) <= dayStart(now)) {
    throw new BadRequestException('The next review must be in the future');
  }
  return { reviewDate, nextReviewDate };
}

/** Status of a next-review date for reminders and the dashboard. */
export function medicationReviewStatus(nextReviewDate: Date | null, dueSoonDays: number, now = new Date()): 'ok' | 'due_soon' | 'overdue' | 'none' {
  if (!nextReviewDate) return 'none';
  const days = Math.round((dayStart(nextReviewDate) - dayStart(now)) / DAY_MS);
  if (days < 0) return 'overdue';
  return days <= dueSoonDays ? 'due_soon' : 'ok';
}
