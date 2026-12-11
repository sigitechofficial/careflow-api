/**
 * X18 / D13 / D18 / D23 / D27: the "Before you leave" checks at clock-out.
 *
 * The office decides, per organisation, branch or client (Settings › Care policies), how each
 * safety check is asked. The API enforces it; the app only shows what the API sends.
 * "Tasks done" and "Medication recorded" are not carer ticks any more (X23): the server works
 * them out from what was recorded, and the full-delivery gates already enforce them.
 */
export type LeavingCheckRequirement =
  | 'OFF'
  | 'OPTIONAL'
  | 'REQUIRED'
  | 'REQUIRED_NO_WITH_NOTE';

export const LEAVING_CHECK_REQUIREMENTS: readonly LeavingCheckRequirement[] = [
  'OFF',
  'OPTIONAL',
  'REQUIRED',
  'REQUIRED_NO_WITH_NOTE',
];

/** D18 default: answered every time; "No" is allowed with a note and alerts the office. */
export const DEFAULT_LEAVING_CHECK_REQUIREMENT: LeavingCheckRequirement =
  'REQUIRED_NO_WITH_NOTE';

/** What happens when an app sends no leaving checks at all (older builds). */
export type MissingLeavingChecksPolicy =
  | 'ACCEPT'
  | 'ACCEPT_AND_FLAG'
  | 'REJECT';

/** D13 / D18: never strand a carer mid-shift; flag the visit so the office sees the gap. */
export const DEFAULT_MISSING_LEAVING_CHECKS_POLICY: MissingLeavingChecksPolicy =
  'ACCEPT_AND_FLAG';

export type LeavingCheckKey = 'personSafeComfortable' | 'homeSecure';

export type LeavingCheckItem = {
  key: LeavingCheckKey;
  ruleKey: string;
  label: string;
};

export const LEAVING_CHECK_ITEMS: readonly LeavingCheckItem[] = [
  {
    key: 'personSafeComfortable',
    ruleKey: 'LEAVING_CHECK_PERSON_SAFE',
    label: 'Person safe & comfortable',
  },
  {
    key: 'homeSecure',
    ruleKey: 'LEAVING_CHECK_HOME_SECURE',
    label: 'Home secure',
  },
];

export type LeavingCheckRequirements = Record<
  LeavingCheckKey,
  LeavingCheckRequirement
>;

export type LeavingCheckConcern = {
  key: LeavingCheckKey;
  label: string;
  note: string;
};

export type LeavingChecksVerdict =
  | { ok: false; code: string; message: string }
  | {
      ok: true;
      /** Safety checks answered "No" (each raises LEAVING_SAFETY_CONCERN). */
      concerns: LeavingCheckConcern[];
      /** The app sent no checks while some are asked, and the office flags that. */
      flagMissing: boolean;
      /** Notes kept for the record, only for checks answered "No". */
      notes: Partial<Record<LeavingCheckKey, string>>;
    };

export function leavingChecksAsked(req: LeavingCheckRequirements): boolean {
  return LEAVING_CHECK_ITEMS.some((i) => req[i.key] !== 'OFF');
}

function leavingChecksRequired(req: LeavingCheckRequirements): boolean {
  return LEAVING_CHECK_ITEMS.some(
    (i) => req[i.key] === 'REQUIRED' || req[i.key] === 'REQUIRED_NO_WITH_NOTE',
  );
}

/**
 * Decide whether a clock-out's leaving checks are acceptable.
 *
 * - `checks` undefined: the app sent none (an older build). `missingPolicy` decides.
 * - OFF: the answer, if any, is stored but never enforced or alerted.
 * - OPTIONAL: may be skipped; a "No" still needs nothing, but alerts the office.
 * - REQUIRED: must be answered "Yes". When care was not delivered (client not home…), a "No"
 *   with a note is allowed so that a carer is never stuck at the door.
 * - REQUIRED_NO_WITH_NOTE: must be answered; a "No" needs a note.
 */
export function evaluateLeavingChecks(input: {
  requirements: LeavingCheckRequirements;
  checks: Partial<Record<string, boolean>> | undefined;
  notes?: Partial<Record<string, string | null | undefined>>;
  missingPolicy: MissingLeavingChecksPolicy;
  careNotDelivered: boolean;
}): LeavingChecksVerdict {
  const { requirements, checks, missingPolicy } = input;

  if (checks === undefined) {
    if (!leavingChecksRequired(requirements) || missingPolicy === 'ACCEPT') {
      return { ok: true, concerns: [], flagMissing: false, notes: {} };
    }
    if (missingPolicy === 'REJECT') {
      return {
        ok: false,
        code: 'LEAVING_CHECKS_MISSING',
        message:
          'The leaving checks were not sent. Update the CareFlow app and clock out again, or call the office.',
      };
    }
    return { ok: true, concerns: [], flagMissing: true, notes: {} };
  }

  const concerns: LeavingCheckConcern[] = [];
  const notes: Partial<Record<LeavingCheckKey, string>> = {};
  for (const item of LEAVING_CHECK_ITEMS) {
    const req = requirements[item.key];
    if (req === 'OFF') continue;
    const answer = checks[item.key];
    const note = input.notes?.[item.key]?.trim() ?? '';

    if (answer === undefined) {
      if (req === 'OPTIONAL') continue;
      return {
        ok: false,
        code: 'LEAVING_CHECK_UNANSWERED',
        message: `Answer "${item.label}" before you clock out.`,
      };
    }
    if (answer) continue;

    const strictYes = req === 'REQUIRED' && !input.careNotDelivered;
    if (strictYes) {
      return {
        ok: false,
        code: 'LEAVING_CHECK_MUST_BE_CONFIRMED',
        message: `"${item.label}" must be confirmed before you leave. If it can't be, call the office now.`,
      };
    }
    if (req !== 'OPTIONAL' && !note) {
      return {
        ok: false,
        code: 'LEAVING_CHECK_NOTE_REQUIRED',
        message: `You answered No to "${item.label}". Say what is wrong and what you did.`,
      };
    }
    concerns.push({ key: item.key, label: item.label, note });
    if (note) notes[item.key] = note;
  }
  return { ok: true, concerns, flagMissing: false, notes };
}
