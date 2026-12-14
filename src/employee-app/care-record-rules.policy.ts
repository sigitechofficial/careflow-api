/**
 * TK3 / TK7 / TK8 (D22, D29): the office's rules for observation entries and task outcomes.
 * Pure functions; the settings come from Care policies.
 */
import {
  OBS_ENTRY_MAX_FIELDS,
  type TaskOutcomeReason,
} from '../care-policies/care-policy.catalog';

// ---------------------------------------------------------------------------
// TK3: per-entry maximum ("are you sure?")
// ---------------------------------------------------------------------------

export type ObservationEntryOverMax = {
  field: string;
  label: string;
  value: number;
  max: number;
  unit: string;
};

export type ObservationEntryMaxResult = {
  over: ObservationEntryOverMax[];
  /** Refuse the save: over the maximum, not confirmed, and the office chose "Refuse". */
  reject: boolean;
  /** Kept on the observation payload when an entry is over the maximum. */
  mark: {
    entryAboveMax: ObservationEntryOverMax[];
    confirmedOutOfRange: boolean;
  } | null;
};

function readNumber(v: unknown): number | null {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v)))
    return Number(v);
  return null;
}

/**
 * Readings in one entry that are over the office's maximum. For fluid, a task-linked entry
 * carries the amount drunk as the plain value, so with no fluid fields that value is "fluid in".
 */
export function evaluateObservationEntryMax(input: {
  observationTypeCode: string;
  payload: Record<string, unknown>;
  numericValue: number | null | undefined;
  limits: Record<string, number | null>;
  confirmed: boolean;
  unconfirmed: string;
}): ObservationEntryMaxResult {
  const fields = OBS_ENTRY_MAX_FIELDS.filter(
    (f) => f.observationTypeCode === input.observationTypeCode,
  );
  const anyFieldGiven = fields.some(
    (f) => readNumber(input.payload[f.payloadPath]) != null,
  );
  const over: ObservationEntryOverMax[] = [];
  fields.forEach((f, i) => {
    const max = input.limits[f.ruleKey];
    if (max == null) return;
    const value =
      readNumber(input.payload[f.payloadPath]) ??
      (!anyFieldGiven && i === 0 ? readNumber(input.numericValue) : null);
    if (value != null && value > max) {
      over.push({
        field: f.payloadPath,
        label: f.label,
        value,
        max,
        unit: f.unit,
      });
    }
  });
  if (!over.length) return { over, reject: false, mark: null };
  return {
    over,
    reject: !input.confirmed && input.unconfirmed === 'REJECT',
    mark: { entryAboveMax: over, confirmedOutOfRange: input.confirmed },
  };
}

export function observationEntryMaxMessage(
  over: ObservationEntryOverMax[],
): string {
  const parts = over.map(
    (o) => `${o.label} ${o.value} ${o.unit} is above ${o.max} ${o.unit}`,
  );
  return `${parts.join('; ')} for one entry. Check the amount, then confirm it if it is right.`;
}

// ---------------------------------------------------------------------------
// TK7: reason and note for a partial or declined task
// ---------------------------------------------------------------------------

export type TaskOutcomeCheck = {
  reasonCode: string | null;
  error: string | null;
};

/**
 * A partial or declined task needs what the office asks for. A given reason must be on the
 * office's list (retired ones too, so an offline save made before a change still syncs).
 */
export function evaluateTaskOutcomeReason(input: {
  outcome: string;
  reasonCode: string | null | undefined;
  notes: string | null | undefined;
  reasons: TaskOutcomeReason[];
  requires: string;
}): TaskOutcomeCheck {
  if (input.outcome !== 'PARTIAL' && input.outcome !== 'DECLINED') {
    return { reasonCode: null, error: null };
  }
  const code = input.reasonCode?.trim().toUpperCase() || null;
  const note = Boolean(input.notes?.trim());
  const reason = code ? input.reasons.find((r) => r.code === code) : undefined;
  if (code && !reason) {
    return {
      reasonCode: null,
      error: `The reason "${input.reasonCode}" is not on the office's list.`,
    };
  }
  if (reason?.needsNote && !note) {
    return { reasonCode: code, error: `Add a note for "${reason.label}".` };
  }
  const what = input.outcome === 'PARTIAL' ? 'partial' : 'declined';
  switch (input.requires) {
    case 'REASON_AND_NOTE':
      if (!code || !note)
        return {
          reasonCode: code,
          error: `Choose a reason and add a note for a ${what} task.`,
        };
      break;
    case 'REASON_ONLY':
      if (!code)
        return {
          reasonCode: null,
          error: `Choose a reason for a ${what} task.`,
        };
      break;
    default:
      if (!code && !note)
        return {
          reasonCode: null,
          error: `Choose a reason or add a note for a ${what} task.`,
        };
  }
  return { reasonCode: code, error: null };
}

/** The reason's name for people (falls back to the code for a reason no longer on the list). */
export function taskOutcomeReasonLabel(
  code: string | null | undefined,
  reasons: TaskOutcomeReason[],
): string | null {
  if (!code) return null;
  return reasons.find((r) => r.code === code)?.label ?? code;
}

// ---------------------------------------------------------------------------
// TK8: consent for consent-flagged tasks
// ---------------------------------------------------------------------------

export type TaskConsentValue = 'GIVEN' | 'DECLINED' | 'NOT_ASKED';

export function normalizeTaskConsent(raw: unknown): TaskConsentValue | null {
  if (typeof raw === 'boolean') return raw ? 'GIVEN' : 'DECLINED';
  if (typeof raw !== 'string') return null;
  const v = raw.trim().toUpperCase();
  return v === 'GIVEN' || v === 'DECLINED' || v === 'NOT_ASKED' ? v : null;
}

/**
 * Under "Ask again for consent-flagged tasks" the task keeps the carer's answer. Consent refused
 * can only be recorded as declined. An older app that does not ask is not blocked: the task is
 * kept as NOT_ASKED so the office can see the gap. Under visit-level consent nothing is required.
 */
export function evaluateTaskConsent(input: {
  consentMode: string;
  consentRequired: boolean;
  outcome: string;
  consent: TaskConsentValue | null;
}): { consent: TaskConsentValue | null; error: string | null } {
  if (input.consent === 'DECLINED' && input.outcome !== 'DECLINED') {
    return {
      consent: input.consent,
      error: 'Consent was refused, so record this task as declined.',
    };
  }
  if (input.consentMode !== 'PER_TASK' || !input.consentRequired) {
    return { consent: input.consent, error: null };
  }
  return { consent: input.consent ?? 'NOT_ASKED', error: null };
}
