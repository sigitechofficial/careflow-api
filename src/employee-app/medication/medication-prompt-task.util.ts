import { MedicationAdministrationStatus } from '@prisma/client';

/** X22: dose outcomes that answer the prompt (PENDING and CANCELLED do not). */
const RECORDED_STATUSES = new Set<MedicationAdministrationStatus>([
  MedicationAdministrationStatus.GIVEN,
  MedicationAdministrationStatus.NOT_GIVEN,
  MedicationAdministrationStatus.REFUSED,
  MedicationAdministrationStatus.MISSED,
  MedicationAdministrationStatus.HELD,
]);

/** X22: how an auto-completed task's note starts, so the app can say "Completed from the MAR". */
export const MAR_AUTO_COMPLETION_NOTE_PREFIX = 'Completed from the MAR';

export function isMarAutoCompletion(notes: string | null | undefined): boolean {
  return (
    typeof notes === 'string' &&
    notes.startsWith(MAR_AUTO_COMPLETION_NOTE_PREFIX)
  );
}

export function isRecordedDoseStatus(
  status: MedicationAdministrationStatus,
): boolean {
  return RECORDED_STATUSES.has(status);
}

const STATUS_WORDS: Partial<Record<MedicationAdministrationStatus, string>> = {
  NOT_GIVEN: 'not given',
  REFUSED: 'refused',
  MISSED: 'missed',
  HELD: 'held',
};

/**
 * X22: the Medication prompt task outcome from the MAR, or null while a due dose is unrecorded.
 * Every due dose given: COMPLETED. Any recorded as not given: PARTIAL, noting which (RT6 / D47:
 * a refusal is recorded, never hidden).
 */
export function medicationPromptOutcomeFromMar(
  due: Array<{ medicationId: string; name: string }>,
  recorded: Map<string, MedicationAdministrationStatus>,
): { outcome: 'COMPLETED' | 'PARTIAL'; notes: string } | null {
  if (due.length === 0) return null;
  const notGiven: string[] = [];
  for (const med of due) {
    const status = recorded.get(med.medicationId);
    if (!status || !isRecordedDoseStatus(status)) return null;
    if (status !== MedicationAdministrationStatus.GIVEN) {
      notGiven.push(
        `${med.name} ${STATUS_WORDS[status] ?? status.toLowerCase()}`,
      );
    }
  }
  if (notGiven.length === 0) {
    return {
      outcome: 'COMPLETED',
      notes: `${MAR_AUTO_COMPLETION_NOTE_PREFIX}: every dose due on this visit was given.`,
    };
  }
  return {
    outcome: 'PARTIAL',
    notes: `${MAR_AUTO_COMPLETION_NOTE_PREFIX}: ${notGiven.join('; ')} (reason on the MAR).`,
  };
}
