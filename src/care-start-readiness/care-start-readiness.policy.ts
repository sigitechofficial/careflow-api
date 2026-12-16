import type { Prisma } from '@prisma/client';

/**
 * RP-12: what must be true before a person's care starts (they are made Active, a care package is
 * activated, or visits are put on the rota). One policy for the organisation (Settings → Care start
 * readiness), read by every place that starts care.
 *
 * Each gate is BLOCK (a hard gate: refused unless a manager overrides it with a reason), WARN (a
 * soft gate: allowed, the gap is shown) or OFF (not checked). Status rules are not configurable: a
 * Deceased or Discharged person is never made Active (re-admission is its own flow) and a
 * Pre-admission person is never rostered.
 */
export const CARE_START_GATES = ['ASSESSMENT', 'FUNDING', 'CHARGE_CARD', 'CARE_PLAN', 'AGREEMENT'] as const;
/** The gates whose mode is set in the policy. */
export type CareStartPolicyGateCode = (typeof CARE_START_GATES)[number];
/**
 * SET-2: checks on what the person's record holds, each switched on in General settings (Pre-assessment and
 * Optional). Required for a person whose care has not started; for someone already receiving care the gap is
 * shown but never stops their visits. Absent from the result when switched off.
 */
export const CARE_START_RECORD_GATES = ['PRE_ASSESSMENT', 'MEDICINE_LIST', 'MHA_STATUS', 'RESTRAINT'] as const;
export type CareStartRecordGateCode = (typeof CARE_START_RECORD_GATES)[number];
export type CareStartGateCode = CareStartPolicyGateCode | CareStartRecordGateCode;
export type CareStartGateMode = 'BLOCK' | 'WARN' | 'OFF';

export const CARE_START_GATE_LABELS: Record<CareStartGateCode, string> = {
  ASSESSMENT: 'Initial assessment reviewed and care start approved',
  FUNDING: 'Funding line in force and ready to bill',
  CHARGE_CARD: 'Charge card that prices the visits',
  CARE_PLAN: 'Current published care plan',
  AGREEMENT: 'Signed care agreement (private clients)',
  PRE_ASSESSMENT: 'Pre-assessment done',
  MEDICINE_LIST: 'Medicine list recorded',
  MHA_STATUS: 'Mental Health Act status recorded',
  RESTRAINT: 'Restraint and restrictive practice recorded',
};

export type CareStartReadinessPolicy = {
  gates: Record<CareStartPolicyGateCode, CareStartGateMode>;
  /** Minimum length of the reason a manager gives to override a hard gate. */
  overrideReasonMinLength: number;
  /** How many days a manager override stays in force before the gate applies again. */
  overrideValidDays: number;
  /**
   * The day the policy took effect (YYYY-MM-DD). People already Active whose care started before it
   * keep their visits on the rota while their gaps are shown and worked through (stopping care that is
   * already being delivered would put them at risk); every new start, care package activation and
   * status change to Active is checked whatever the date. Null = no grace: the rota is held for everyone.
   */
  enforceFrom: string | null;
};

/**
 * Defaults (also what an organisation that never saved the policy gets): the three gates the review
 * found care starting without (approved assessment, funding, charge card) are hard; care plan and
 * agreement are shown as warnings until the organisation decides to make them hard.
 */
export const DEFAULT_CARE_START_READINESS_POLICY: CareStartReadinessPolicy = {
  gates: {
    ASSESSMENT: 'BLOCK',
    FUNDING: 'BLOCK',
    CHARGE_CARD: 'BLOCK',
    CARE_PLAN: 'WARN',
    AGREEMENT: 'WARN',
  },
  overrideReasonMinLength: 20,
  overrideValidDays: 28,
  enforceFrom: null,
};

export const OVERRIDE_REASON_MIN_LENGTH_FLOOR = 10;
export const OVERRIDE_VALID_DAYS_MAX = 90;

const MODES: ReadonlySet<string> = new Set(['BLOCK', 'WARN', 'OFF']);

function obj(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

/** Reads the saved JSON; unknown or missing values take the defaults. Never throws. */
export function parseCareStartReadinessPolicy(raw: Prisma.JsonValue | unknown): CareStartReadinessPolicy {
  const o = obj(raw);
  const gatesIn = obj(o.gates);
  const gates = { ...DEFAULT_CARE_START_READINESS_POLICY.gates };
  for (const code of CARE_START_GATES) {
    const m = gatesIn[code];
    if (typeof m === 'string' && MODES.has(m)) gates[code] = m as CareStartGateMode;
  }
  const enforceFrom =
    typeof o.enforceFrom === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(o.enforceFrom) && !Number.isNaN(Date.parse(o.enforceFrom))
      ? o.enforceFrom
      : null;
  const minLen = Number(o.overrideReasonMinLength);
  const days = Number(o.overrideValidDays);
  return {
    gates,
    overrideReasonMinLength:
      Number.isInteger(minLen) && minLen >= OVERRIDE_REASON_MIN_LENGTH_FLOOR && minLen <= 500
        ? minLen
        : DEFAULT_CARE_START_READINESS_POLICY.overrideReasonMinLength,
    overrideValidDays:
      Number.isInteger(days) && days >= 1 && days <= OVERRIDE_VALID_DAYS_MAX
        ? days
        : DEFAULT_CARE_START_READINESS_POLICY.overrideValidDays,
    enforceFrom,
  };
}

/** Validates a policy sent by a client; returns the errors (empty when valid). */
export function validateCareStartReadinessPolicyInput(input: unknown): string[] {
  const o = obj(input);
  const errors: string[] = [];
  const gates = obj(o.gates);
  for (const [k, v] of Object.entries(gates)) {
    if (!(CARE_START_GATES as readonly string[]).includes(k)) errors.push(`Unknown gate ${k}`);
    else if (typeof v !== 'string' || !MODES.has(v)) errors.push(`${k} must be BLOCK, WARN or OFF`);
  }
  if (o.overrideReasonMinLength !== undefined) {
    const n = Number(o.overrideReasonMinLength);
    if (!Number.isInteger(n) || n < OVERRIDE_REASON_MIN_LENGTH_FLOOR || n > 500) {
      errors.push(`The override reason must be at least ${OVERRIDE_REASON_MIN_LENGTH_FLOOR} characters (and at most 500)`);
    }
  }
  if (o.enforceFrom !== undefined && o.enforceFrom !== null) {
    if (typeof o.enforceFrom !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(o.enforceFrom) || Number.isNaN(Date.parse(o.enforceFrom))) {
      errors.push('The policy start date must be a date (YYYY-MM-DD)');
    }
  }
  if (o.overrideValidDays !== undefined) {
    const n = Number(o.overrideValidDays);
    if (!Number.isInteger(n) || n < 1 || n > OVERRIDE_VALID_DAYS_MAX) {
      errors.push(`An override lasts between 1 and ${OVERRIDE_VALID_DAYS_MAX} days`);
    }
  }
  return errors;
}
