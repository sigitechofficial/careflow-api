import { ConflictException } from '@nestjs/common';
import { Prisma } from '@prisma/client';

/**
 * MAR administration events are append-only (JRY-78). A correction creates a new event and
 * stamps the one it replaces with supersededAt / supersededByEventId; the replaced event stays
 * on file. Every read that shows the current MAR (carer tab, charts, dashboards, reports, PRN
 * limits, stock) must filter with this; history and audit views read all events.
 */
export const CURRENT_MAR_EVENT = {
  deletedAt: null,
  supersededAt: null,
} as const satisfies Prisma.MedicationAdministrationEventWhereInput;

export const MAR_CORRECTION_REASON_MIN_LENGTH = 10;

/** Fields that make up what was recorded for a dose; a change to any of them is a correction. */
type RecordedDose = {
  status: string;
  statusCode: string | null;
  reason: string | null;
  notes: string | null;
  supportLevel: string | null;
  doseGiven?: string | null;
  witnessPresent?: boolean | null;
  witnessAbsentReasonCode?: string | null;
};

export function sameRecordedDose(a: RecordedDose, b: RecordedDose): boolean {
  const norm = (v: string | boolean | null | undefined) => (v === undefined || v === '' ? null : v);
  return (
    a.status === b.status &&
    norm(a.statusCode) === norm(b.statusCode) &&
    norm(a.reason) === norm(b.reason) &&
    norm(a.notes) === norm(b.notes) &&
    norm(a.supportLevel) === norm(b.supportLevel) &&
    norm(a.doseGiven) === norm(b.doseGiven) &&
    norm(a.witnessPresent) === norm(b.witnessPresent) &&
    norm(a.witnessAbsentReasonCode) === norm(b.witnessAbsentReasonCode)
  );
}

/** A correction to a recorded dose needs a reason; refuse with a code the app can act on. */
export function requireMarCorrectionReason(reason: string | null | undefined): string {
  const r = reason?.trim() ?? '';
  if (r.length < MAR_CORRECTION_REASON_MIN_LENGTH) {
    throw new ConflictException({
      code: 'MAR_CORRECTION_REASON_REQUIRED',
      message: `This dose is already recorded. To change it, give a correction reason of at least ${MAR_CORRECTION_REASON_MIN_LENGTH} characters; the original record is kept.`,
    });
  }
  return r;
}

/** The fewest characters a carer's reason for changing an observation needs (same as a dose). */
export const OBS_CORRECTION_REASON_MIN_LENGTH = MAR_CORRECTION_REASON_MIN_LENGTH;

/**
 * OB-C1: a change to a saved reading needs a reason when OBS_CORRECTION_REASON is Required.
 * Returns the trimmed reason (null when optional and none given).
 */
export function observationCorrectionReason(reason: string | null | undefined, required: boolean): string | null {
  const r = reason?.trim() ?? '';
  if (required && r.length < OBS_CORRECTION_REASON_MIN_LENGTH) {
    throw new ConflictException({
      code: 'OBS_CORRECTION_REASON_REQUIRED',
      message: `Say why you are changing this reading, in at least ${OBS_CORRECTION_REASON_MIN_LENGTH} characters. The original time is kept. If the app does not ask, update the Care app.`,
    });
  }
  return r || null;
}

/** Stamp the replaced event; the DB trigger then keeps its recorded content read-only. */
export async function supersedeMarEvent(
  tx: Prisma.TransactionClient,
  previousId: string,
  replacementId: string,
  at: Date,
  userId: string | null,
): Promise<void> {
  await tx.medicationAdministrationEvent.update({
    where: { id: previousId },
    data: { supersededAt: at, supersededByEventId: replacementId, ...(userId ? { updatedById: userId } : {}) },
  });
}
