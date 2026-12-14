import { BadRequestException } from '@nestjs/common';
import { MedicationRecordStatus } from '@prisma/client';

/**
 * Pausing, stopping, cancelling or restarting a medicine is a clinical action (JRY-145, NICE SC1):
 * it needs a reason, who authorised it and when it takes effect. Kept in code, like the drug
 * classes (D13), until the reason list is managed with dm+d / clinical terminology.
 */
export const MEDICATION_STATUS_CHANGE_REASONS = [
  'COURSE_COMPLETED',
  'PRESCRIBER_STOPPED',
  'ADVERSE_REACTION',
  'HOSPITAL_CHANGE',
  'MEDICATION_REVIEW',
  'REPLACED',
  'PERSON_DECLINED',
  'ENTERED_IN_ERROR',
  'OTHER',
] as const;
export type MedicationStatusChangeReason = (typeof MEDICATION_STATUS_CHANGE_REASONS)[number];

export const MEDICATION_STATUS_CHANGE_REASON_LABELS: Record<MedicationStatusChangeReason, string> = {
  COURSE_COMPLETED: 'Course completed',
  PRESCRIBER_STOPPED: 'Stopped by the prescriber',
  ADVERSE_REACTION: 'Side effect or reaction',
  HOSPITAL_CHANGE: 'Changed on hospital admission or discharge',
  MEDICATION_REVIEW: 'Medication review',
  REPLACED: 'Replaced by another medicine',
  PERSON_DECLINED: 'The person declined it (capacity confirmed)',
  ENTERED_IN_ERROR: 'Entered in error',
  OTHER: 'Other',
};

export const MEDICATION_CHANGE_AUTHORISERS = ['GP', 'PHARMACIST', 'HOSPITAL', 'NURSE_PRESCRIBER', 'OTHER_PRESCRIBER'] as const;
export type MedicationChangeAuthoriser = (typeof MEDICATION_CHANGE_AUTHORISERS)[number];

/** Reasons that are not a prescribing decision, so no prescriber is named. */
const NO_AUTHORISER_NEEDED: ReadonlySet<MedicationStatusChangeReason> = new Set(['ENTERED_IN_ERROR', 'PERSON_DECLINED']);

/** How far back a change may be dated (e.g. "the GP stopped it on Monday"). */
export const STATUS_CHANGE_MAX_BACKDATE_DAYS = 7;

export type StatusChangeDetails = {
  reasonCode?: string | null;
  reasonNotes?: string | null;
  authorisedByRole?: string | null;
  authorisedByName?: string | null;
  sourceReference?: string | null;
  effectiveAt?: string | null;
};

export type ValidStatusChange = {
  reasonCode: MedicationStatusChangeReason | null;
  reasonNotes: string | null;
  authorisedByRole: MedicationChangeAuthoriser | null;
  authorisedByName: string | null;
  sourceReference: string | null;
  effectiveAt: Date;
};

const trimOrNull = (v?: string | null) => (v?.trim() ? v.trim() : null);

/**
 * Checks the details of a status change. With `required` (setting marStatusChangeDetailsRequired),
 * a reason is needed, and a named prescriber unless the reason is not a prescribing decision.
 * The effective time may be now or up to 7 days back; a future stop is set with the end date.
 */
export function validateStatusChange(
  toStatus: MedicationRecordStatus,
  d: StatusChangeDetails,
  required: boolean,
  now = new Date(),
): ValidStatusChange {
  const reasonCode = trimOrNull(d.reasonCode) as MedicationStatusChangeReason | null;
  if (reasonCode && !MEDICATION_STATUS_CHANGE_REASONS.includes(reasonCode)) {
    throw new BadRequestException(`reasonCode must be one of: ${MEDICATION_STATUS_CHANGE_REASONS.join(', ')}`);
  }
  const role = trimOrNull(d.authorisedByRole) as MedicationChangeAuthoriser | null;
  if (role && !MEDICATION_CHANGE_AUTHORISERS.includes(role)) {
    throw new BadRequestException(`authorisedByRole must be one of: ${MEDICATION_CHANGE_AUTHORISERS.join(', ')}`);
  }
  const out: ValidStatusChange = {
    reasonCode,
    reasonNotes: trimOrNull(d.reasonNotes),
    authorisedByRole: role,
    authorisedByName: trimOrNull(d.authorisedByName),
    sourceReference: trimOrNull(d.sourceReference),
    effectiveAt: d.effectiveAt ? new Date(d.effectiveAt) : now,
  };
  if (Number.isNaN(out.effectiveAt.getTime())) throw new BadRequestException('effectiveAt is not a valid date-time');
  if (out.effectiveAt.getTime() > now.getTime() + 60_000) {
    throw new BadRequestException('effectiveAt cannot be in the future. To stop a medicine later, set its end date.');
  }
  if (now.getTime() - out.effectiveAt.getTime() > STATUS_CHANGE_MAX_BACKDATE_DAYS * 86_400_000) {
    throw new BadRequestException(`effectiveAt can be at most ${STATUS_CHANGE_MAX_BACKDATE_DAYS} days ago`);
  }
  if (!required) return out;

  const missing: string[] = [];
  if (!out.reasonCode) missing.push('a reason');
  if (out.reasonCode === 'OTHER' && (out.reasonNotes?.length ?? 0) < 10) missing.push('notes of at least 10 characters for "Other"');
  const needsPrescriber = !out.reasonCode || !NO_AUTHORISER_NEEDED.has(out.reasonCode);
  if (needsPrescriber && (!out.authorisedByRole || !out.authorisedByName)) {
    missing.push('who authorised it (role and name)');
  }
  if (missing.length) {
    const verb =
      toStatus === MedicationRecordStatus.ACTIVE
        ? 'Restarting'
        : toStatus === MedicationRecordStatus.PAUSED
          ? 'Pausing'
          : toStatus === MedicationRecordStatus.CANCELLED
            ? 'Cancelling'
            : 'Stopping';
    throw new BadRequestException(`${verb} a medicine needs ${missing.join(', ')}.`);
  }
  return out;
}
