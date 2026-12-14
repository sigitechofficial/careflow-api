import { Prisma } from '@prisma/client';
import { aboutMeAnswerText } from './initial-assessment-about-me-sync.util';

/** Service user DOM Care / Home & access fields an IA answer is linked to. */
export type DomCareTarget =
  | 'careInstructions'
  | 'numberOfCarers'
  | 'staffGenderPreference'
  | 'accommodationType'
  | 'accessInstructions';

type QuestionRow = { metadata: Prisma.JsonValue | null; questionText?: string | null };

type AnswerInput = {
  questionId: string;
  textValue?: string | null;
  numberValue?: number | null;
  selectedOptions?: unknown;
};

type StoredAnswer = {
  textValue: string | null;
  numberValue: Prisma.Decimal | number | null;
  selectedOptions: Prisma.JsonValue | null;
};

export type DomCareChanges = {
  domCare: {
    careInstructions?: string;
    numberOfCarers?: number;
    staffGenderPreference?: string | null;
    accommodationType?: string[] | null;
  };
  /** Home & access "how to enter" — the master the DOM Care tab and carers' app show. */
  accessInstructions?: string;
};

function meta(q: QuestionRow, key: string): string | undefined {
  if (!q.metadata || typeof q.metadata !== 'object' || Array.isArray(q.metadata)) return undefined;
  const v = (q.metadata as Record<string, unknown>)[key];
  return typeof v === 'string' ? v : undefined;
}

/** Which DOM Care field an IA question fills (the same questions the admin prefills from DOM Care). */
export function domCareTargetForQuestion(q: QuestionRow): DomCareTarget | null {
  const prefillKey = meta(q, 'prefillKey');
  const fieldKey = meta(q, 'fieldKey');
  const text = q.questionText?.toLowerCase() ?? '';
  if (prefillKey === 'careInstructions' || fieldKey === 'careInstructions') return 'careInstructions';
  if (prefillKey === 'plannedCarers') return 'numberOfCarers';
  if (prefillKey === 'accessInstruction' || meta(q, 'syncKey') === 'accessInstructions') return 'accessInstructions';
  if (fieldKey === 'accommodationType' || text.includes('living accommodation')) return 'accommodationType';
  if (text.includes('gender preference')) return 'staffGenderPreference';
  return null;
}

function optionList(value: unknown): string[] {
  if (Array.isArray(value)) return value.filter((v): v is string => typeof v === 'string' && v.trim() !== '');
  return typeof value === 'string' && value.trim() ? [value] : [];
}

function numberOf(value: unknown): number | null {
  if (value == null) return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

/**
 * DOM Care changes from an answers save. Only answers whose value changed from the stored answer are
 * used, so answers re-sent unchanged with the rest of a tab do not undo an edit made on the DOM Care tab.
 */
export function domCareChangesFromAnswers(
  questions: Map<string, QuestionRow>,
  answers: AnswerInput[],
  stored: Map<string, StoredAnswer>,
): DomCareChanges {
  const out: DomCareChanges = { domCare: {} };
  for (const a of answers) {
    const q = questions.get(a.questionId);
    const target = q ? domCareTargetForQuestion(q) : null;
    if (!target) continue;
    const prev = stored.get(a.questionId);

    if (target === 'careInstructions' || target === 'accessInstructions') {
      if (a.textValue === undefined) continue;
      const text = aboutMeAnswerText(a.textValue);
      if (text === aboutMeAnswerText(prev?.textValue)) continue;
      if (target === 'careInstructions') out.domCare.careInstructions = text;
      else out.accessInstructions = text;
    } else if (target === 'numberOfCarers') {
      const n = numberOf(a.numberValue);
      if (n == null || n < 1 || n === numberOf(prev?.numberValue)) continue;
      out.domCare.numberOfCarers = Math.round(n);
    } else {
      if (a.selectedOptions === undefined) continue;
      const next = optionList(a.selectedOptions);
      if (JSON.stringify(next) === JSON.stringify(optionList(prev?.selectedOptions))) continue;
      if (target === 'staffGenderPreference') {
        // "No preference" is an empty preference on the DOM Care tab.
        const value = next[0] ?? null;
        out.domCare.staffGenderPreference = value && value !== 'no_preference' ? value : null;
      } else {
        out.domCare.accommodationType = next.length ? next : null;
      }
    }
  }
  return out;
}
