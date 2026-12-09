import type { BodyMapRecordType } from '@prisma/client';
import {
  CARE_ALERT_KINDS,
  DEFAULT_CARE_ALERT_ROUTES,
  type CareAlertKind,
  type CareAlertRoute,
  type CareAlertTier,
  type CarerAction,
} from '../care-alerts/care-alert-policy';
import {
  DEFAULT_INCIDENT_VISIT_LOOKBACK,
  type IncidentVisitLookback,
} from '../employee-app/incident-visit-lookback.policy';
import {
  DEFAULT_LEAVING_CHECK_REQUIREMENT,
  DEFAULT_MISSING_LEAVING_CHECKS_POLICY,
  LEAVING_CHECK_ITEMS,
} from '../employee-app/leaving-checks.policy';

/**
 * RC14 care-policy catalogue: every admin-configurable care rule, its options, default and the
 * levels it can be set at (D18, D19, D21, D22).
 *
 * A rule is added here only when something reads it (no setting that is saved but ignored, S1).
 * Values set by the office are stored in `CarePolicySetting`; the most specific level wins.
 */
export type CarePolicyLevelCode = 'ORGANISATION' | 'BRANCH' | 'SERVICE_USER';

export const CARE_POLICY_LEVEL_ORDER: readonly CarePolicyLevelCode[] = [
  'ORGANISATION',
  'BRANCH',
  'SERVICE_USER',
];

export type CarePolicyGroup = 'ALERTS' | 'INCIDENTS' | 'CARER_APP' | 'BODY_MAP';

export const CARE_POLICY_GROUP_LABELS: Record<CarePolicyGroup, string> = {
  ALERTS: 'Alerts to the office',
  INCIDENTS: 'Incidents',
  CARER_APP: 'Carer app',
  BODY_MAP: 'Body map',
};

export type CarePolicyOption = { value: string; label: string };

type RuleBase<T> = {
  key: string;
  group: CarePolicyGroup;
  label: string;
  description: string;
  /** Levels the office may set it at (organisation is always first). */
  levels: readonly CarePolicyLevelCode[];
  default: T;
  /** Where the decision came from (shown to the office as the reason for the default). */
  decision: string;
  /** Set when the value is read by something not yet released (e.g. a carer-app update). */
  appliesWhen?: string;
  /** Throws a plain-words message when the value is not allowed. */
  parse(raw: unknown): T;
};

export type AlertRouteRule = RuleBase<CareAlertRoute> & {
  kind: 'alertRoute';
  alertKind: CareAlertKind;
  /** Safety floor: the tier can't be set lower than this. */
  minTier: CareAlertTier;
  tierOptions: CarePolicyOption[];
  carerActionOptions: CarePolicyOption[];
};

export type NumberRule = RuleBase<number | null> & {
  kind: 'number';
  min: number;
  max: number;
  unit: string;
  /** null = off is allowed. */
  allowOff: boolean;
};

export type IncidentLookbackRule = RuleBase<IncidentVisitLookback> & {
  kind: 'incidentLookback';
  modeOptions: CarePolicyOption[];
};

/** One of a fixed list of values. */
export type ChoiceRule = RuleBase<string> & {
  kind: 'choice';
  options: CarePolicyOption[];
};

export type CarePolicyRule =
  | AlertRouteRule
  | NumberRule
  | IncidentLookbackRule
  | ChoiceRule;

export class CarePolicyValueError extends Error {}

const TIERS: readonly CareAlertTier[] = ['NONE', 'DIGEST', 'BELL', 'URGENT'];
export const CARE_ALERT_TIER_OPTIONS: CarePolicyOption[] = [
  { value: 'URGENT', label: 'Urgent: bell, office pop-up and sound' },
  { value: 'BELL', label: 'Bell notification' },
  { value: 'DIGEST', label: 'Board and digest only' },
  { value: 'NONE', label: 'Not raised' },
];
const CARER_ACTIONS: readonly CarerAction[] = [
  'NONE',
  'CALL_OFFICE',
  'CALL_111',
  'CALL_999',
];
export const CARER_ACTION_OPTIONS: CarePolicyOption[] = [
  { value: 'NONE', label: 'Nothing extra' },
  { value: 'CALL_OFFICE', label: 'Call the office' },
  {
    value: 'CALL_111',
    label: 'Call the office and get an urgent review (GP / 111)',
  },
  { value: 'CALL_999', label: 'Call 999, then the office' },
];
export const INCIDENT_LOOKBACK_OPTIONS: CarePolicyOption[] = [
  { value: 'IN_PROGRESS', label: 'Only visits still in progress' },
  { value: 'TODAY', label: "Today's visits (finished or not)" },
  { value: 'LAST_DAYS', label: 'Visits from the last N days' },
];

function asRecord(raw: unknown): Record<string, unknown> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new CarePolicyValueError('The value must be an object.');
  }
  return raw as Record<string, unknown>;
}

const ALERT_LABELS: Record<
  CareAlertKind,
  { label: string; description: string }
> = {
  OBSERVATION_WARNING: {
    label: 'Observation outside the usual range',
    description: 'A reading outside the warning band (not critical).',
  },
  OBSERVATION_CRITICAL: {
    label: 'Critical observation',
    description: 'A reading outside the critical band.',
  },
  NEWS2_URGENT: {
    label: 'NEWS2 urgent (5–6, or a single parameter scoring 3)',
    description: 'Urgent clinical review needed (RCP NEWS2).',
  },
  NEWS2_EMERGENCY: {
    label: 'NEWS2 emergency (7 or more)',
    description: 'Emergency response needed (RCP NEWS2).',
  },
  BODY_MAP_SAFEGUARDING: {
    label: 'Body map: safeguarding concern',
    description: 'A body-map record flagged as a possible safeguarding matter.',
  },
  BODY_MAP_HIGH_RISK: {
    label: 'Body map: high-risk mark',
    description:
      'A body-map record with a high-risk mark (for example a pressure area).',
  },
  HANDOVER_URGENT: {
    label: 'Urgent handover',
    description: 'A handover the carer marked Urgent or High.',
  },
  LEAVING_SAFETY_CONCERN: {
    label: 'Leaving check answered No',
    description:
      'The carer answered No to "Person safe & comfortable" or "Home secure" when clocking out.',
  },
  LEAVING_CHECKS_MISSING: {
    label: 'Clock-out without leaving checks',
    description:
      'The app sent no leaving checks (an older app). Only raised when "Clock-out without leaving checks" is set to flag, and Settings › Alerts › "Required check not ticked" is on.',
  },
};

/** Kinds that can never be switched below a bell (safety floor, D17). */
const SAFETY_FLOOR_KINDS: readonly CareAlertKind[] = [
  'OBSERVATION_CRITICAL',
  'NEWS2_URGENT',
  'NEWS2_EMERGENCY',
  'BODY_MAP_SAFEGUARDING',
  'LEAVING_SAFETY_CONCERN',
];

function alertRouteRule(kind: CareAlertKind): AlertRouteRule {
  const minTier: CareAlertTier = SAFETY_FLOOR_KINDS.includes(kind)
    ? 'BELL'
    : 'NONE';
  return {
    kind: 'alertRoute',
    key: `ALERT_ROUTING_${kind}`,
    alertKind: kind,
    group: 'ALERTS',
    label: ALERT_LABELS[kind].label,
    description: ALERT_LABELS[kind].description,
    levels: CARE_POLICY_LEVEL_ORDER,
    default: DEFAULT_CARE_ALERT_ROUTES[kind],
    decision: 'D21 (RC4 routing matrix)',
    minTier,
    tierOptions: CARE_ALERT_TIER_OPTIONS,
    carerActionOptions: CARER_ACTION_OPTIONS,
    parse(raw) {
      const r = asRecord(raw);
      const tier = r.tier as CareAlertTier;
      const carerAction = r.carerAction as CarerAction;
      if (!TIERS.includes(tier))
        throw new CarePolicyValueError('Choose how the office is told.');
      if (TIERS.indexOf(tier) < TIERS.indexOf(minTier)) {
        throw new CarePolicyValueError(
          'This alert is a safety alert: it must reach the office at least as a bell.',
        );
      }
      if (!CARER_ACTIONS.includes(carerAction)) {
        throw new CarePolicyValueError('Choose what the carer is told to do.');
      }
      if (typeof r.dialog !== 'boolean') {
        throw new CarePolicyValueError('Say whether the office gets a pop-up.');
      }
      return { tier, carerAction, dialog: r.dialog };
    },
  };
}

const incidentLookback: IncidentLookbackRule = {
  kind: 'incidentLookback',
  key: 'INCIDENT_VISIT_LOOKBACK',
  group: 'INCIDENTS',
  label: 'Which visits a carer can link an incident to',
  description:
    'Visits still in progress can always be chosen, and "not during a visit" is always offered.',
  levels: ['ORGANISATION'],
  default: DEFAULT_INCIDENT_VISIT_LOOKBACK,
  decision: 'D21 (IN1)',
  modeOptions: INCIDENT_LOOKBACK_OPTIONS,
  parse(raw) {
    const r = asRecord(raw);
    const mode = r.mode;
    if (mode !== 'IN_PROGRESS' && mode !== 'TODAY' && mode !== 'LAST_DAYS') {
      throw new CarePolicyValueError('Choose which visits can be linked.');
    }
    const days =
      typeof r.days === 'number'
        ? Math.floor(r.days)
        : DEFAULT_INCIDENT_VISIT_LOOKBACK.days;
    if (days < 1 || days > 31)
      throw new CarePolicyValueError('Days must be between 1 and 31.');
    return { mode, days };
  },
};

/** D22: remind after 15 minutes unsent (the carer app's built-in default too). */
export const DEFAULT_CARER_UNSYNCED_REMINDER_MINUTES = 15;

const unsyncedReminder: NumberRule = {
  kind: 'number',
  key: 'CARER_UNSYNCED_REMINDER_MINUTES',
  group: 'CARER_APP',
  label: 'Remind carers about records not yet sent',
  description:
    'While records stay on the phone longer than this, the carer app turns its banner amber and sends one reminder.',
  levels: ['ORGANISATION'],
  default: DEFAULT_CARER_UNSYNCED_REMINDER_MINUTES,
  decision: 'D22 (OF1)',
  appliesWhen:
    'Read by the carer app once its update (OF1 proposal) is released.',
  min: 5,
  max: 240,
  unit: 'minutes',
  allowOff: true,
  parse(raw) {
    if (raw === null) return null;
    if (typeof raw !== 'number' || !Number.isFinite(raw)) {
      throw new CarePolicyValueError(
        'Enter a number of minutes, or switch it off.',
      );
    }
    const v = Math.floor(raw);
    if (v < 5 || v > 240)
      throw new CarePolicyValueError('Minutes must be between 5 and 240.');
    return v;
  },
};

function choiceRule(
  base: Omit<ChoiceRule, 'kind' | 'parse'>,
  invalid: string,
): ChoiceRule {
  return {
    ...base,
    kind: 'choice',
    parse(raw) {
      if (
        typeof raw !== 'string' ||
        !base.options.some((o) => o.value === raw)
      ) {
        throw new CarePolicyValueError(invalid);
      }
      return raw;
    },
  };
}

export const LEAVING_CHECK_REQUIREMENT_OPTIONS: CarePolicyOption[] = [
  { value: 'OFF', label: 'Off: not asked' },
  { value: 'OPTIONAL', label: 'Optional: the carer may skip it' },
  {
    value: 'REQUIRED',
    label: 'Required: must be confirmed (No only when care was not delivered)',
  },
  {
    value: 'REQUIRED_NO_WITH_NOTE',
    label: 'Required: Yes, or No with a note',
  },
];

const leavingCheckRules: ChoiceRule[] = LEAVING_CHECK_ITEMS.map((item) =>
  choiceRule(
    {
      key: item.ruleKey,
      group: 'CARER_APP',
      label: `Leaving check: ${item.label}`,
      description:
        'Asked when the carer clocks out. A No alerts the office (see Alerts: "Leaving check answered No"). It is never ticked in advance.',
      levels: CARE_POLICY_LEVEL_ORDER,
      default: DEFAULT_LEAVING_CHECK_REQUIREMENT,
      decision: 'D13 / D18 / D23 (X18)',
      options: LEAVING_CHECK_REQUIREMENT_OPTIONS,
    },
    'Choose how this check is asked.',
  ),
);

export const MISSING_LEAVING_CHECKS_OPTIONS: CarePolicyOption[] = [
  { value: 'ACCEPT', label: 'Accept the clock-out' },
  {
    value: 'ACCEPT_AND_FLAG',
    label: 'Accept and flag it for the office',
  },
  {
    value: 'REJECT',
    label: 'Refuse: the carer must update the app (can strand carers)',
  },
];

const missingLeavingChecks = choiceRule(
  {
    key: 'CLOCK_OUT_WITHOUT_LEAVING_CHECKS',
    group: 'CARER_APP',
    label: 'Clock-out without leaving checks (older app)',
    description:
      'What happens when the app sends no leaving checks while some are required. The current app does not send them yet.',
    levels: ['ORGANISATION'],
    default: DEFAULT_MISSING_LEAVING_CHECKS_POLICY,
    decision: 'D13 / D18 (X18)',
    options: MISSING_LEAVING_CHECKS_OPTIONS,
  },
  'Choose what happens.',
);

/**
 * BM8 (D18): how long until a new body-map record is due for review, when nobody set a date.
 * Off = no automatic review date for that type.
 */
export const DEFAULT_BODY_MAP_REVIEW_HOURS: Record<BodyMapRecordType, number> = {
  INJURY: 48,
  SAFEGUARDING: 48,
  PRESSURE: 24,
  WOUND: 72,
  MEDICATION: 168,
  PAIN: 168,
  SKIN: 168,
  DEVICE: 168,
};

const BODY_MAP_TYPE_LABEL: Record<BodyMapRecordType, string> = {
  INJURY: 'Injury or bruise',
  SAFEGUARDING: 'Safeguarding',
  PRESSURE: 'Pressure area',
  WOUND: 'Wound',
  MEDICATION: 'Medication site',
  PAIN: 'Pain',
  SKIN: 'Skin condition',
  DEVICE: 'Device',
};

export function bodyMapReviewKey(type: BodyMapRecordType): string {
  return `BODY_MAP_REVIEW_INTERVAL_${type}`;
}

const bodyMapReviewRules: NumberRule[] = (
  Object.keys(DEFAULT_BODY_MAP_REVIEW_HOURS) as BodyMapRecordType[]
).map((type) => ({
  kind: 'number',
  key: bodyMapReviewKey(type),
  group: 'BODY_MAP',
  label: `Review due after: ${BODY_MAP_TYPE_LABEL[type]}`,
  description:
    'Used when a new record needs review and nobody chose a date. A date the carer or office sets always wins.',
  levels: ['ORGANISATION', 'SERVICE_USER'],
  default: DEFAULT_BODY_MAP_REVIEW_HOURS[type],
  decision: 'D18 (BM8)',
  min: 1,
  max: 2160,
  unit: 'hours',
  allowOff: true,
  parse(raw) {
    if (raw === null) return null;
    if (typeof raw !== 'number' || !Number.isFinite(raw)) {
      throw new CarePolicyValueError('Enter a number of hours, or switch it off.');
    }
    const v = Math.floor(raw);
    if (v < 1 || v > 2160) throw new CarePolicyValueError('Hours must be between 1 and 2160 (90 days).');
    return v;
  },
}));

const bodyMapReviewHighRisk = choiceRule(
  {
    key: 'BODY_MAP_REVIEW_HIGH_RISK',
    group: 'BODY_MAP',
    label: 'Review sooner for high and urgent risk',
    description: 'Applies to the automatic review date only.',
    levels: ['ORGANISATION'],
    default: 'HALVE',
    decision: 'D18 (BM8)',
    options: [
      { value: 'HALVE', label: 'Yes: half the time' },
      { value: 'SAME', label: 'No: the same time' },
    ],
  },
  'Choose whether high risk is reviewed sooner.',
);

export const BODY_MAP_SAFEGUARDING_INCIDENT_OPTIONS: CarePolicyOption[] = [
  { value: 'OFF', label: 'Do nothing' },
  { value: 'OFFER', label: 'Offer to report an incident' },
  {
    value: 'REQUIRE_BEFORE_CLOCK_OUT',
    label: 'Require an incident report before the carer clocks out',
  },
];

const bodyMapSafeguardingIncident = choiceRule(
  {
    key: 'BODY_MAP_SAFEGUARDING_INCIDENT',
    group: 'BODY_MAP',
    label: 'Incident report for a safeguarding body-map entry',
    description:
      'What the carer is asked after saving a body-map entry that triggers safeguarding. "Require" stops the clock-out until an incident linked to the entry is reported.',
    levels: ['ORGANISATION'],
    default: 'OFFER',
    decision: 'D18 / D21 (BM5)',
    options: BODY_MAP_SAFEGUARDING_INCIDENT_OPTIONS,
  },
  'Choose what the carer is asked.',
);

export const CARE_POLICY_RULES: readonly CarePolicyRule[] = [
  ...CARE_ALERT_KINDS.map(alertRouteRule),
  incidentLookback,
  unsyncedReminder,
  ...leavingCheckRules,
  missingLeavingChecks,
  ...bodyMapReviewRules,
  bodyMapReviewHighRisk,
  bodyMapSafeguardingIncident,
];

const BY_KEY = new Map(CARE_POLICY_RULES.map((r) => [r.key, r]));

export function carePolicyRule(key: string): CarePolicyRule | undefined {
  return BY_KEY.get(key);
}

export function alertRoutingKey(kind: CareAlertKind): string {
  return `ALERT_ROUTING_${kind}`;
}
