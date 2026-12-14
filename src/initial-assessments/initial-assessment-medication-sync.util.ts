import { Prisma } from '@prisma/client';
import { aboutMeAnswerText } from './initial-assessment-about-me-sync.util';
import { fieldKeyOf } from './initial-assessment-lpa-contact-sync.util';

/** IA §9 questions linked to the Meds tab "medication support" profile. */
export const MED_LEVEL_FIELD_KEY = 'medicationSupportLevel';
export const MED_ADMINISTERED_BY_FIELD_KEY = 'medicationAdministeredBy';
const MED_STORAGE_FIELD_KEY = 'medicationStorageDetails';
const MED_NOTES_FIELD_KEY = 'medicationSafetyNotes';

export type MedicationSupportFlags = {
  selfAdministersMedication: boolean;
  requiresPrompting: boolean;
  requiresSupervision: boolean;
  requiresCarerAdministration: boolean;
  familyMemberOrCarerSupportsMedication: boolean;
};

export type MedicationSupportChanges = {
  storageLocation?: string | null;
  notes?: string | null;
  /** Set when the support level or "administered by" changed (all flags, from both answers). */
  flags?: MedicationSupportFlags;
};

/**
 * Meds tab support ticks from the IA support level (level_0 … provided_by_others) and who gives the
 * medicines. An unknown or empty level clears the level ticks.
 */
export function medicationSupportFlags(level: string | null, administeredBy: string | null): MedicationSupportFlags {
  const l = level?.trim().toLowerCase() ?? '';
  const by = administeredBy?.trim().toLowerCase() ?? '';
  return {
    selfAdministersMedication: l === 'level_0',
    requiresPrompting: l === 'level_1a',
    // "Assist" levels: carers help, the person stays in control.
    requiresSupervision: l === 'level_1b' || l === 'level_2a',
    requiresCarerAdministration: l === 'level_2b',
    familyMemberOrCarerSupportsMedication: l === 'provided_by_others' || by === 'family',
  };
}

type QuestionRow = { metadata: Prisma.JsonValue | null };
type AnswerInput = { questionId: string; textValue?: string | null; selectedOptions?: unknown };
type StoredAnswer = { textValue: string | null; selectedOptions: Prisma.JsonValue | null };

export function firstOption(value: unknown): string | null {
  const list = Array.isArray(value) ? value : value != null ? [value] : [];
  const v = list.find((x): x is string => typeof x === 'string' && x.trim() !== '');
  return v ?? null;
}

/**
 * Meds tab changes from an answers save — only answers whose value changed. `currentOption` gives the
 * saved value of a select answer not in this save (the flags need both level and "administered by").
 */
export function medicationSupportChangesFromAnswers(
  questions: Map<string, QuestionRow>,
  answers: AnswerInput[],
  stored: Map<string, StoredAnswer>,
  currentOption: (fieldKey: string) => string | null,
): MedicationSupportChanges {
  const out: MedicationSupportChanges = {};
  const options: Record<string, string | null> = {};
  let flagsChanged = false;
  for (const a of answers) {
    const q = questions.get(a.questionId);
    const key = q ? fieldKeyOf(q.metadata) : undefined;
    if (!key) continue;
    const prev = stored.get(a.questionId);
    if (key === MED_STORAGE_FIELD_KEY || key === MED_NOTES_FIELD_KEY) {
      if (a.textValue === undefined) continue;
      const text = aboutMeAnswerText(a.textValue);
      if (text === aboutMeAnswerText(prev?.textValue)) continue;
      if (key === MED_STORAGE_FIELD_KEY) out.storageLocation = text || null;
      else out.notes = text || null;
    } else if (key === MED_LEVEL_FIELD_KEY || key === MED_ADMINISTERED_BY_FIELD_KEY) {
      if (a.selectedOptions === undefined) continue;
      const next = firstOption(a.selectedOptions);
      options[key] = next;
      if (next !== firstOption(prev?.selectedOptions)) flagsChanged = true;
    }
  }
  if (flagsChanged) {
    const value = (k: string) => (k in options ? options[k]! : currentOption(k));
    out.flags = medicationSupportFlags(value(MED_LEVEL_FIELD_KEY), value(MED_ADMINISTERED_BY_FIELD_KEY));
  }
  return out;
}
