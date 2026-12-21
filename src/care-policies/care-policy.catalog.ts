import { ECM_SLA_BY_CRITICALITY } from '../ecm/ecm-sla.util';
import { DEFAULT_TIME_TRUST_TOLERANCE_MINUTES } from '../visit-attendance/visit-time-trust.util';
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
import {
  CARER_EVENTS_DAYS_AHEAD_KEY,
  DEFAULT_CARER_EVENTS_DAYS_AHEAD,
} from '../service-user-calendar/carer-calendar-events';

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

export type CarePolicyGroup =
  | 'ALERTS'
  | 'INCIDENTS'
  | 'CARER_APP'
  | 'BODY_MAP'
  | 'CARE_RECORDS'
  | 'MEDICINES'
  | 'PAY'
  | 'ROTA'
  | 'STAFF'
  | 'SERVICE_USERS'
  | 'ON_CALL'
  | 'RECRUITMENT';

export const CARE_POLICY_GROUP_LABELS: Record<CarePolicyGroup, string> = {
  ALERTS: 'Alerts to the office',
  INCIDENTS: 'Incidents',
  ROTA: 'Rota and visits',
  CARER_APP: 'Carer app',
  BODY_MAP: 'Body map',
  CARE_RECORDS: 'Tasks and observations',
  MEDICINES: 'Medicines',
  PAY: 'Pay and charges',
  STAFF: 'Staff records',
  SERVICE_USERS: 'Service user records',
  ON_CALL: 'On-call cover',
  RECRUITMENT: 'Recruitment',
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

/** Any number of a fixed list of values, e.g. what must be filled in (HR-2). */
export type MultiChoiceRule = RuleBase<string[]> & {
  kind: 'multiChoice';
  options: CarePolicyOption[];
};

/** TK7: one reason a task was partial or declined. */
export type TaskOutcomeReason = {
  /** Stored on the task (outcomeReasonCode); never changes once used. */
  code: string;
  label: string;
  /** The carer must add a note when choosing it (e.g. "Other"). */
  needsNote: boolean;
  /** Retired reasons stay readable on old records but are not offered. */
  active: boolean;
};

/** An office-managed list of reasons. */
export type ReasonListRule = RuleBase<TaskOutcomeReason[]> & {
  kind: 'reasonList';
  maxItems: number;
};

export type CarePolicyRule =
  | AlertRouteRule
  | NumberRule
  | IncidentLookbackRule
  | ChoiceRule
  | MultiChoiceRule
  | ReasonListRule;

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
  BODY_MAP_PRESSURE_DAMAGE: {
    label: 'Body map: new pressure damage',
    description:
      'A pressure area at or above the level set in "New pressure damage starts at" (Body map).',
  },
  BOWEL_LOOSE_STOOLS: {
    label: 'Bowels: loose stools',
    description:
      'Loose stools (Bristol type 6–7) reached the number set in "Loose stools before the office is alerted" within 24 hours.',
  },
  BOWEL_BLOOD: {
    label: 'Bowels: blood or black stool',
    description: 'A bowel record with fresh or dark blood, or a black or red stool.',
  },
  BOWEL_NOT_OPENED: {
    label: 'Bowels: not opened',
    description: 'No bowel movement recorded for the number of days set in "Bowels not opened for".',
  },
  FLUID_BELOW_TARGET: {
    label: 'Fluids: below the daily target',
    description: "By the check time, the day's recorded intake is below the client's daily fluid target.",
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

/** CAL-2: "Notify key worker / named nurse" on a service user's event also reaches them in the Care app. */
export const CALENDAR_CARE_APP_NOTICES_KEY = 'CALENDAR_CARE_APP_NOTICES';
export const DEFAULT_CALENDAR_CARE_APP_NOTICES = 'ON';

const calendarCareAppNotices = choiceRule(
  {
    key: CALENDAR_CARE_APP_NOTICES_KEY,
    group: 'CARER_APP',
    label: 'Tell key workers and named nurses about events in the Care app',
    description:
      'When "Notify" is ticked on a service user\'s event, the key worker or named nurse is also told in the Care app: when it is added, moved or cancelled, and at its reminder time. Off tells them on the website only.',
    levels: ['ORGANISATION'],
    default: DEFAULT_CALENDAR_CARE_APP_NOTICES,
    decision: 'CAL-2 (16 Dec 2026)',
    options: [
      { value: 'ON', label: 'On: Care app and website' },
      { value: 'OFF', label: 'Off: website only' },
    ],
  },
  'Choose on or off.',
);

/** SU events (decision 15 Dec 2026): carers see events up to 2 days after the visit day. */
const carerEventsDaysAhead: NumberRule = {
  kind: 'number',
  key: CARER_EVENTS_DAYS_AHEAD_KEY,
  group: 'CARER_APP',
  label: 'Events shown to carers: days ahead',
  description:
    'How many days after the visit day carers see the person\'s calendar events, under "Coming up" on the visit and in the schedule badge. Events on the visit day are always shown. 0 shows only that day.',
  levels: ['ORGANISATION', 'BRANCH', 'SERVICE_USER'],
  default: DEFAULT_CARER_EVENTS_DAYS_AHEAD,
  decision: 'SU events plan, decision 2 (15 Dec 2026)',
  appliesWhen:
    'Shown in the carer app once its events update (SU events step 3) is released.',
  min: 0,
  max: 7,
  unit: 'days',
  allowOff: false,
  parse(raw) {
    if (typeof raw !== 'number' || !Number.isFinite(raw)) {
      throw new CarePolicyValueError('Enter a number of days from 0 to 7.');
    }
    const v = Math.floor(raw);
    if (v < 0 || v > 7)
      throw new CarePolicyValueError('Days must be between 0 and 7.');
    return v;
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

function multiChoiceRule(
  base: Omit<MultiChoiceRule, 'kind' | 'parse'>,
  invalid: string,
): MultiChoiceRule {
  return {
    ...base,
    kind: 'multiChoice',
    parse(raw) {
      if (
        !Array.isArray(raw) ||
        raw.some((v) => typeof v !== 'string' || !base.options.some((o) => o.value === v))
      ) {
        throw new CarePolicyValueError(invalid);
      }
      // Kept in the list's own order, each once.
      return base.options.filter((o) => raw.includes(o.value)).map((o) => o.value);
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
export const DEFAULT_BODY_MAP_REVIEW_HOURS: Record<BodyMapRecordType, number> =
  {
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
      throw new CarePolicyValueError(
        'Enter a number of hours, or switch it off.',
      );
    }
    const v = Math.floor(raw);
    if (v < 1 || v > 2160)
      throw new CarePolicyValueError(
        'Hours must be between 1 and 2160 (90 days).',
      );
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

// ---------------------------------------------------------------------------
// TK3 / TK7 / TK8 (D22): tasks and observations
// ---------------------------------------------------------------------------

/** TK3: per-entry readings the office can put an "are you sure?" maximum on. */
export const OBS_ENTRY_MAX_FIELDS: ReadonlyArray<{
  ruleKey: string;
  observationTypeCode: string;
  payloadPath: string;
  label: string;
  unit: string;
  default: number | null;
}> = [
  {
    ruleKey: 'OBS_ENTRY_MAX_FLUID_IN_ML',
    observationTypeCode: 'FLUID_MONITOR',
    payloadPath: 'fluidInMl',
    label: 'Fluid in',
    unit: 'ml',
    default: 1000,
  },
  {
    ruleKey: 'OBS_ENTRY_MAX_FLUID_OUT_ML',
    observationTypeCode: 'FLUID_MONITOR',
    payloadPath: 'fluidOutMl',
    label: 'Fluid out',
    unit: 'ml',
    default: null,
  },
];

const obsEntryMaxRules: NumberRule[] = OBS_ENTRY_MAX_FIELDS.map((f) => ({
  kind: 'number',
  key: f.ruleKey,
  group: 'CARE_RECORDS',
  label: `Ask the carer to confirm a single entry above: ${f.label.toLowerCase()}`,
  description:
    'Above this amount in one entry the carer is asked "are you sure?". The reading is kept and marked as confirmed; no office alert is raised for this alone. The daily fluid target is separate.',
  levels: ['ORGANISATION', 'SERVICE_USER'],
  default: f.default,
  decision: 'D22 (TK3)',
  min: 10,
  max: 10000,
  unit: f.unit,
  allowOff: true,
  parse(raw) {
    if (raw === null) return null;
    if (typeof raw !== 'number' || !Number.isFinite(raw)) {
      throw new CarePolicyValueError(
        `Enter an amount in ${f.unit}, or switch it off.`,
      );
    }
    const v = Math.round(raw);
    if (v < 10 || v > 10000) {
      throw new CarePolicyValueError(
        `The amount must be between 10 and 10000 ${f.unit}.`,
      );
    }
    return v;
  },
}));

export const OBS_ENTRY_ABOVE_MAX_UNCONFIRMED_OPTIONS: CarePolicyOption[] = [
  {
    value: 'ACCEPT_AND_MARK',
    label: 'Save it and mark it "not confirmed" for the office',
  },
  { value: 'REJECT', label: 'Refuse it until the carer confirms' },
];

const obsEntryAboveMaxUnconfirmed = choiceRule(
  {
    key: 'OBS_ENTRY_ABOVE_MAX_UNCONFIRMED',
    group: 'CARE_RECORDS',
    label: 'An entry above the maximum that the carer did not confirm',
    description:
      'For phones that do not ask "are you sure?" yet. "Refuse" only works once every carer has the app update; until then it stops those carers saving the reading.',
    levels: ['ORGANISATION'],
    default: 'ACCEPT_AND_MARK',
    decision: 'D22 / D29 (TK3)',
    appliesWhen:
      'The carer app asks for the confirmation once its update (TK3 proposal) is released.',
    options: OBS_ENTRY_ABOVE_MAX_UNCONFIRMED_OPTIONS,
  },
  'Choose what happens to an unconfirmed entry.',
);

/** D22: the seeded reason list (the office can edit it). */
export const DEFAULT_TASK_OUTCOME_REASONS: TaskOutcomeReason[] = [
  {
    code: 'REFUSED',
    label: 'Refused by the person',
    needsNote: false,
    active: true,
  },
  {
    code: 'ASLEEP_UNWELL',
    label: 'Asleep / unwell',
    needsNote: false,
    active: true,
  },
  {
    code: 'OUT_OF_TIME',
    label: 'Ran out of time',
    needsNote: false,
    active: true,
  },
  {
    code: 'EQUIPMENT_MISSING',
    label: 'Equipment or supplies missing',
    needsNote: false,
    active: true,
  },
  {
    code: 'NOT_NEEDED',
    label: 'Not needed today',
    needsNote: false,
    active: true,
  },
  { code: 'OTHER', label: 'Other', needsNote: true, active: true },
];

export const TASK_OUTCOME_REASONS_MAX = 30;

/** A stable code from a label: "Ran out of time" -> RAN_OUT_OF_TIME. */
export function reasonCodeFromLabel(label: string): string {
  return (
    label
      .toUpperCase()
      .replace(/[^A-Z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 64) || 'REASON'
  );
}

const taskOutcomeReasons: ReasonListRule = {
  kind: 'reasonList',
  key: 'TASK_OUTCOME_REASONS',
  group: 'CARE_RECORDS',
  label: 'Reasons a task was partial or declined',
  description:
    'The carer picks one when a task is partial or declined, so it can be reported on. Retire a reason instead of deleting it: old records keep its name.',
  levels: ['ORGANISATION'],
  default: DEFAULT_TASK_OUTCOME_REASONS,
  decision: 'D22 (TK7)',
  appliesWhen:
    'The carer app offers the list once its update (TK7 proposal) is released.',
  maxItems: TASK_OUTCOME_REASONS_MAX,
  parse: (raw) => parseReasonList(raw, TASK_OUTCOME_REASONS_MAX),
};

/** An office-managed list: 1..max items, unique codes, at least one in use. */
function parseReasonList(raw: unknown, max: number): TaskOutcomeReason[] {
  if (!Array.isArray(raw))
    throw new CarePolicyValueError('The reasons must be a list.');
  if (raw.length === 0 || raw.length > max) {
    throw new CarePolicyValueError(`Keep between 1 and ${max} reasons.`);
  }
  const seen = new Set<string>();
  const out = raw.map((item: unknown) => {
    const r = asRecord(item);
    const label = typeof r.label === 'string' ? r.label.trim() : '';
    if (!label || label.length > 80) {
      throw new CarePolicyValueError(
        'Each reason needs a name of up to 80 characters.',
      );
    }
    const given = typeof r.code === 'string' ? r.code.trim().toUpperCase() : '';
    const code = /^[A-Z0-9_]{1,64}$/.test(given)
      ? given
      : reasonCodeFromLabel(label);
    if (seen.has(code))
      throw new CarePolicyValueError(
        `Two reasons have the same code (${code}).`,
      );
    seen.add(code);
    return {
      code,
      label,
      needsNote: r.needsNote === true,
      active: r.active !== false,
    };
  });
  if (!out.some((r) => r.active)) {
    throw new CarePolicyValueError('Keep at least one reason in use.');
  }
  return out;
}

/**
 * RC1 / D2: "Unable to start" before clock-in. Allowed by default, so a carer is never made to clock
 * in at an empty house (X11). "At the address" needs the phone's location inside the visit area.
 */
export const UNABLE_TO_START_BEFORE_CLOCK_IN_OPTIONS: CarePolicyOption[] = [
  { value: 'ALLOW', label: 'Allow' },
  {
    value: 'AT_ADDRESS',
    label: 'Allow only at the address (location in the visit area)',
  },
  { value: 'CLOCK_IN_FIRST', label: 'Carer must clock in first' },
];

const unableToStartBeforeClockIn = choiceRule(
  {
    key: 'UNABLE_TO_START_BEFORE_CLOCK_IN',
    group: 'CARER_APP',
    label: 'Report "Unable to start" before clocking in',
    description:
      'Without clocking in, the report is saved as an arrival attempt (with location if the phone has it), never as a clock-in. "Carer must clock in first" makes a carer at an empty house record that care started.',
    levels: ['ORGANISATION', 'BRANCH'],
    default: 'ALLOW',
    decision: 'D2 (X11)',
    appliesWhen:
      'The carer app offers it next to Clock in once its update (RC1 proposal) is released; until then carers report after clocking in.',
    options: UNABLE_TO_START_BEFORE_CLOCK_IN_OPTIONS,
  },
  'Choose when "Unable to start" can be reported.',
);

/** D2: the standard no-reply steps, in order. */
export const DEFAULT_UNABLE_TO_START_FOLLOW_UP_ACTIONS: TaskOutcomeReason[] = [
  {
    code: 'ON_SITE_CHECKS',
    label: 'On-site checks (knock, windows, letterbox, key safe)',
    needsNote: false,
    active: true,
  },
  {
    code: 'PHONED_PERSON',
    label: 'Phoned the person',
    needsNote: false,
    active: true,
  },
  {
    code: 'NEIGHBOURS_WARDEN',
    label: 'Neighbours or warden',
    needsNote: false,
    active: true,
  },
  {
    code: 'NEXT_OF_KIN',
    label: 'Next of kin or emergency contact',
    needsNote: false,
    active: true,
  },
  {
    code: 'OTHER_AGENCIES',
    label: 'Other agencies (GP, district nurse, day centre)',
    needsNote: false,
    active: true,
  },
  { code: 'HOSPITALS', label: 'Hospitals', needsNote: false, active: true },
  {
    code: 'POLICE_WELFARE_CHECK',
    label: 'Police welfare check',
    needsNote: false,
    active: true,
  },
  {
    code: 'PERSON_FOUND_SAFE',
    label: 'Person found / safe',
    needsNote: false,
    active: true,
  },
  { code: 'OTHER', label: 'Other', needsNote: true, active: true },
];

export const UNABLE_TO_START_FOLLOW_UP_ACTIONS_MAX = 30;

const unableToStartFollowUpActions: ReasonListRule = {
  kind: 'reasonList',
  key: 'UNABLE_TO_START_FOLLOW_UP_ACTIONS',
  group: 'ALERTS',
  label: '"Unable to start" follow-up steps',
  description:
    'The office logs each step it takes after a carer could not start a visit (who was called, what was checked). Retire a step instead of deleting it: old logs keep its name.',
  levels: ['ORGANISATION'],
  default: DEFAULT_UNABLE_TO_START_FOLLOW_UP_ACTIONS,
  decision: 'D2 (X14, A9)',
  maxItems: UNABLE_TO_START_FOLLOW_UP_ACTIONS_MAX,
  parse: (raw) => parseReasonList(raw, UNABLE_TO_START_FOLLOW_UP_ACTIONS_MAX),
};

/** BM-R3 (run 19): which pressure areas count as new pressure damage. */
export const BODY_MAP_PRESSURE_DAMAGE_FROM_OPTIONS: CarePolicyOption[] = [
  { value: 'ANY_REDNESS', label: 'Any redness or pressure concern' },
  { value: 'NON_BLANCHING', label: 'Non-blanching redness and worse' },
  { value: 'DAMAGE_ONLY', label: 'Suspected pressure damage or ulcer only' },
];

const bodyMapPressureDamageFrom = choiceRule(
  {
    key: 'BODY_MAP_PRESSURE_DAMAGE_FROM',
    group: 'BODY_MAP',
    label: 'New pressure damage starts at',
    description:
      'Judged from the sub-type the carer chose and their answers (blanching, skin broken); an answer that contradicts the sub-type never lowers it.',
    levels: ['ORGANISATION', 'SERVICE_USER'],
    default: 'NON_BLANCHING',
    decision: 'D39 (BM-R3)',
    options: BODY_MAP_PRESSURE_DAMAGE_FROM_OPTIONS,
  },
  'Choose where new pressure damage starts.',
);

export const BODY_MAP_PRESSURE_DAMAGE_ACTION_OPTIONS: CarePolicyOption[] = [
  { value: 'REVIEW_AND_NOTIFY', label: 'Manager review and tell the office' },
  { value: 'REVIEW_ONLY', label: 'Manager review only' },
  { value: 'NOTIFY_ONLY', label: 'Tell the office only' },
];

const bodyMapPressureDamageAction = choiceRule(
  {
    key: 'BODY_MAP_PRESSURE_DAMAGE_ACTION',
    group: 'BODY_MAP',
    label: 'When new pressure damage is recorded',
    description:
      'How the office is told is set under Alerts › "Body map: new pressure damage". High and urgent risk entries are also alerted as high-risk marks.',
    levels: ['ORGANISATION', 'SERVICE_USER'],
    default: 'REVIEW_AND_NOTIFY',
    decision: 'D39 (BM-R3)',
    options: BODY_MAP_PRESSURE_DAMAGE_ACTION_OPTIONS,
  },
  'Choose what happens.',
);

/** BM-R1 (run 19): which body map records a carer can add an update (better / same / worse) to. */
export const BODY_MAP_CARER_UPDATES_OPTIONS: CarePolicyOption[] = [
  { value: 'ALL', label: 'All records' },
  { value: 'ALL_EXCEPT_SAFEGUARDING', label: 'All except safeguarding records' },
  { value: 'WOUND_AND_PRESSURE', label: 'Wounds and pressure areas only' },
];

const bodyMapCarerUpdates = choiceRule(
  {
    key: 'BODY_MAP_CARER_UPDATES',
    group: 'BODY_MAP',
    label: 'Carers can update',
    description:
      'A bruise or injury needs following up as much as a wound. Each update keeps the date, the carer and how it has changed.',
    levels: ['ORGANISATION', 'SERVICE_USER'],
    default: 'ALL',
    decision: 'D39 (BM-R1)',
    options: BODY_MAP_CARER_UPDATES_OPTIONS,
  },
  'Choose which records carers can update.',
);

/** OB-V4 (run 20): whether a blood sugar reading must say when it was taken. */
export const OBS_GLUCOSE_TIMING_OPTIONS: CarePolicyOption[] = [
  { value: 'REQUIRED', label: 'Required' },
  { value: 'OPTIONAL', label: 'Optional' },
];

const obsGlucoseTiming = choiceRule(
  {
    key: 'OBS_GLUCOSE_TIMING',
    group: 'CARE_RECORDS',
    label: 'Blood sugar timing (before food, after food, fasting, random)',
    description:
      'A blood sugar reading means little without knowing when it was taken relative to food.',
    levels: ['ORGANISATION', 'SERVICE_USER'],
    default: 'REQUIRED',
    decision: 'D40 (OB-V4)',
    options: OBS_GLUCOSE_TIMING_OPTIONS,
  },
  'Choose whether timing is required.',
);

/** OB-C1 (21 Dec 2026): a carer changing a reading they already saved says why. */
export const OBS_CORRECTION_REASON_KEY = 'OBS_CORRECTION_REASON';
export const OBS_CORRECTION_REASON_OPTIONS: CarePolicyOption[] = [
  { value: 'REQUIRED', label: 'Required' },
  { value: 'OPTIONAL', label: 'Optional' },
];

const obsCorrectionReason = choiceRule(
  {
    key: OBS_CORRECTION_REASON_KEY,
    group: 'CARE_RECORDS',
    label: 'Require a reason when a carer changes an observation',
    description:
      'When a carer changes a reading they already saved in the Care app, they say why (at least 10 characters, the same as a medicine correction). The reading keeps its original time, and the office sees the change and the reason on the visit. Carers need the current app version to change a reading when this is Required.',
    levels: ['ORGANISATION'],
    default: 'REQUIRED',
    decision: 'Observation corrections (21 Dec 2026)',
    options: OBS_CORRECTION_REASON_OPTIONS,
  },
  'Choose whether a reason is required.',
);

// ---------------------------------------------------------------------------
// FL3 / BW1 (D41): fluid target and bowel alerts
// ---------------------------------------------------------------------------

function wholeNumberRule(
  base: Omit<NumberRule, 'kind' | 'parse'>,
  what: string,
): NumberRule {
  return {
    ...base,
    kind: 'number',
    parse(raw) {
      if (raw === null && base.allowOff) return null;
      if (typeof raw !== 'number' || !Number.isFinite(raw)) {
        throw new CarePolicyValueError(`Enter ${what}${base.allowOff ? ', or switch it off' : ''}.`);
      }
      const v = Math.floor(raw);
      if (v < base.min || v > base.max) {
        throw new CarePolicyValueError(`Must be between ${base.min} and ${base.max} ${base.unit}.`);
      }
      return v;
    },
  };
}

const fluidDailyTargetMl = wholeNumberRule(
  {
    key: 'FLUID_DAILY_TARGET_ML',
    group: 'CARE_RECORDS',
    label: 'Daily fluid target',
    description:
      'Shown to carers with the running total for the day, and used for the "below target" check. Usually set per client from their care plan.',
    levels: ['ORGANISATION', 'SERVICE_USER'],
    default: null,
    decision: 'D41 (FL3)',
    unit: 'ml',
    min: 100,
    max: 5000,
    allowOff: true,
  },
  'a number of ml',
);

const fluidBelowTargetCheckHour = wholeNumberRule(
  {
    key: 'FLUID_BELOW_TARGET_CHECK_HOUR',
    group: 'CARE_RECORDS',
    label: 'Check the fluid target at (hour of the day)',
    description:
      'At this hour (organisation time), clients with a daily target whose recorded intake is below it raise "Fluids: below the daily target". Off: no check.',
    levels: ['ORGANISATION', 'SERVICE_USER'],
    default: 18,
    decision: 'D41 (FL3)',
    unit: "o'clock (24-hour)",
    min: 6,
    max: 23,
    allowOff: true,
  },
  'an hour from 6 to 23',
);

const bowelLooseStoolAlertCount = wholeNumberRule(
  {
    key: 'BOWEL_LOOSE_STOOL_ALERT_COUNT',
    group: 'CARE_RECORDS',
    label: 'Loose stools before the office is alerted',
    description:
      'Loose stools (Bristol type 6–7) within 24 hours that raise "Bowels: loose stools". 1 alerts on every loose stool. Each one is marked abnormal on the record either way.',
    levels: ['ORGANISATION', 'SERVICE_USER'],
    default: 2,
    decision: 'D41 (BW1)',
    unit: 'in 24 hours',
    min: 1,
    max: 10,
    allowOff: true,
  },
  'a number from 1 to 10',
);

const bowelNotOpenedDays = wholeNumberRule(
  {
    key: 'BOWEL_NOT_OPENED_DAYS',
    group: 'CARE_RECORDS',
    label: 'Bowels not opened for',
    description:
      'Raises "Bowels: not opened" once when no bowel movement has been recorded for this many days (checked daily, for clients with bowel records in the last 14 days). Off: no check.',
    levels: ['ORGANISATION', 'SERVICE_USER'],
    default: null,
    decision: 'D41 (BW1)',
    unit: 'days',
    min: 1,
    max: 14,
    allowOff: true,
  },
  'a number of days',
);

// ---------------------------------------------------------------------------
// PAY1 / PAY2 (D42): pay and charges
// ---------------------------------------------------------------------------

export const DEFAULT_PAY_SHORT_VISIT_TOLERANCE = { minutes: 10, percent: 25 } as const;
export const DEFAULT_CHARGE_SHORT_VISIT_TOLERANCE = { minutes: 5, percent: 10 } as const;

const shortVisitRules: NumberRule[] = (
  [
    ['PAY', 'carer pay', 'paid', DEFAULT_PAY_SHORT_VISIT_TOLERANCE],
    ['CHARGE', 'client charge', 'charged', DEFAULT_CHARGE_SHORT_VISIT_TOLERANCE],
  ] as const
).flatMap(([side, who, verb, defaults]) => [
  wholeNumberRule(
    {
      key: `${side}_SHORT_VISIT_TOLERANCE_MINUTES`,
      group: 'PAY',
      label: `Short visit still ${verb} in full: up to (minutes short), ${who}`,
      description: `A visit that ends early by no more than this (and no more than the % below) is ${verb} its planned length; otherwise the time on site. Off: always the time on site.`,
      levels: ['ORGANISATION', 'SERVICE_USER'],
      default: defaults.minutes,
      decision: 'D42 (PAY2)',
      unit: 'minutes',
      min: 1,
      max: 120,
      allowOff: true,
    },
    'a number of minutes',
  ),
  wholeNumberRule(
    {
      key: `${side}_SHORT_VISIT_TOLERANCE_PERCENT`,
      group: 'PAY',
      label: `Short visit still ${verb} in full: up to (% of the visit), ${who}`,
      description: `Caps the minutes above as a share of the planned length, so a short visit can't be ${verb} in full after a few minutes on site. Off: no cap.`,
      levels: ['ORGANISATION', 'SERVICE_USER'],
      default: defaults.percent,
      decision: 'D42 (PAY2)',
      unit: '%',
      min: 1,
      max: 100,
      allowOff: true,
    },
    'a percentage',
  ),
]);

export const PAY_RATE_MIN_WAGE_CHECK_OPTIONS: CarePolicyOption[] = [
  { value: 'WARN', label: 'Warn' },
  { value: 'BLOCK', label: 'Block' },
  { value: 'OFF', label: 'Off' },
];

/**
 * VW-02 / RT10: a clock-out whose finish the carer entered long before it reached the server (a visit
 * left open and closed later, or an offline phone) keeps the carer's time but is held for office
 * review before pay is approved.
 */
export const VISIT_FINISH_REVIEW_GAP_KEY = 'VISIT_FINISH_REVIEW_GAP_MINUTES';
const visitFinishReviewGap = wholeNumberRule(
  {
    key: VISIT_FINISH_REVIEW_GAP_KEY,
    group: 'PAY',
    label: 'Hold a clock-out for review when its finish is older than (minutes)',
    description:
      "The carer's finish time is kept, but the visit waits in the review queue before pay is approved when the finish is more than this many minutes before the clock-out reached the server (a visit closed later with \"When did you leave?\", or a phone that was offline). Also used when the carer's finish differs from one the office entered. Off: never held for this.",
    levels: ['ORGANISATION'],
    default: DEFAULT_TIME_TRUST_TOLERANCE_MINUTES,
    decision: 'D50 (RT10)',
    unit: 'minutes',
    min: 1,
    max: 10080,
    allowOff: true,
  },
  'a number of minutes',
);

const payRateMinWageCheck = choiceRule(
  {
    key: 'PAY_RATE_MIN_WAGE_CHECK',
    group: 'PAY',
    label: 'Pay rate below the minimum wage',
    description:
      "Checks hourly pay card rates against the statutory minimum wage (Settings › Minimum wage rates) for the carer's age band, or the 21-and-over rate for cards not tied to one carer. Warn: saved with a warning. Block: not saved. The payroll run still checks each pay period and adds any top-up.",
    levels: ['ORGANISATION'],
    default: 'WARN',
    decision: 'D42 (PAY1)',
    options: PAY_RATE_MIN_WAGE_CHECK_OPTIONS,
  },
  'Choose warn, block or off.',
);

export const CARER_EMERGENCY_CONTACTS_OPTIONS: CarePolicyOption[] = [
  { value: 'YES', label: 'Yes: carers add and correct their own' },
  { value: 'NO', label: 'No: only the office changes them' },
];

/** ME-P2 (D42): before, the carer app could only show emergency contacts, so a carer with none could not add one. */
const carerEditsEmergencyContacts = choiceRule(
  {
    key: 'CARER_EDITS_EMERGENCY_CONTACTS',
    group: 'CARER_APP',
    label: 'Carers can change their own emergency contacts in the app',
    description:
      'Every change is recorded in the audit log under the carer, and the office still sees and changes the contacts on the employee record.',
    levels: ['ORGANISATION'],
    default: 'YES',
    decision: 'D42 (ME-P2)',
    options: CARER_EMERGENCY_CONTACTS_OPTIONS,
  },
  'Choose yes or no.',
);

export const CARER_DOCUMENT_TYPE_REQUIRED_OPTIONS: CarePolicyOption[] = [
  { value: 'YES', label: 'Yes: the upload is refused without a type' },
  { value: 'NO', label: 'No: carers may leave the type as "Not set"' },
];

/**
 * 21 Dec 2026: a carer could upload a document with no type, so it never reached the people who
 * check that type. Not required while the organisation has no active document types, or carers
 * could not upload at all.
 */
const carerDocumentTypeRequired = choiceRule(
  {
    key: 'CARER_DOCUMENT_TYPE_REQUIRED',
    group: 'CARER_APP',
    label: 'Carers must choose a document type when uploading',
    description:
      'With a type, the document counts as evidence for that compliance check and goes to the people who approve it. Not required while there are no active compliance types.',
    levels: ['ORGANISATION'],
    default: 'YES',
    decision: 'Carer app documents (21 Dec 2026)',
    options: CARER_DOCUMENT_TYPE_REQUIRED_OPTIONS,
  },
  'Choose yes or no.',
);

export const UNABLE_TO_START_FOLLOW_UP_REQUIRED_OPTIONS: CarePolicyOption[] = [
  { value: 'ALL', label: 'For every reason' },
  {
    value: 'URGENT_REASONS',
    label: 'Only for urgent reasons (no answer, unsafe, deceased)',
  },
  { value: 'NEVER', label: 'Never' },
];

const unableToStartFollowUpRequired = choiceRule(
  {
    key: 'UNABLE_TO_START_FOLLOW_UP_REQUIRED',
    group: 'ALERTS',
    label:
      'A follow-up step is logged before "Unable to start" can be resolved',
    description:
      'The office must log at least one follow-up step (and a resolution reason) before resolving the alert, so a person nobody has seen is never closed off without a check.',
    levels: ['ORGANISATION'],
    default: 'ALL',
    decision: 'D2 (X14, A9)',
    options: UNABLE_TO_START_FOLLOW_UP_REQUIRED_OPTIONS,
  },
  'Choose when a follow-up step is needed.',
);

export const TASK_PARTIAL_DECLINED_REQUIRES_OPTIONS: CarePolicyOption[] = [
  { value: 'REASON_AND_NOTE', label: 'A reason and a note' },
  { value: 'REASON_OR_NOTE', label: 'A reason or a note' },
  { value: 'REASON_ONLY', label: 'A reason (a note is optional)' },
];

const taskPartialDeclinedRequires = choiceRule(
  {
    key: 'TASK_PARTIAL_DECLINED_REQUIRES',
    group: 'CARE_RECORDS',
    label: 'What the carer must give for a partial or declined task',
    description:
      'A reason marked "needs a note" always needs a note. Options that require a reason only work once every carer has the app update (TK7); until then those carers can only write a note.',
    levels: ['ORGANISATION'],
    default: 'REASON_OR_NOTE',
    decision: 'D22 (TK7)',
    options: TASK_PARTIAL_DECLINED_REQUIRES_OPTIONS,
  },
  'Choose what a partial or declined task needs.',
);

export const TASK_CONSENT_MODE_OPTIONS: CarePolicyOption[] = [
  { value: 'VISIT_LEVEL', label: 'Visit-level consent covers all tasks' },
  { value: 'PER_TASK', label: 'Ask again for consent-flagged tasks' },
];

const taskConsentMode = choiceRule(
  {
    key: 'TASK_CONSENT_MODE',
    group: 'CARE_RECORDS',
    label: 'Consent for tasks marked "needs consent"',
    description:
      '"Ask again" asks the carer for consent on each consent-flagged task and keeps the answer on the task. Consent refused means the task is recorded as declined.',
    levels: ['ORGANISATION', 'SERVICE_USER'],
    default: 'VISIT_LEVEL',
    decision: 'D22 (TK8)',
    appliesWhen:
      'The carer app asks per task once its update (TK8 proposal) is released.',
    options: TASK_CONSENT_MODE_OPTIONS,
  },
  'Choose how consent is asked.',
);

/** A10 / D19: today's response targets become the defaults (were ECM_SLA_BY_CRITICALITY). */
export const ALERT_CRITICALITIES = [
  'STANDARD',
  'PRIORITY',
  'TIME_CRITICAL',
] as const;
const CRITICALITY_LABEL: Record<(typeof ALERT_CRITICALITIES)[number], string> =
  {
    STANDARD: 'standard',
    PRIORITY: 'priority',
    TIME_CRITICAL: 'time-critical',
  };

function alertMinutesRule(
  criticality: (typeof ALERT_CRITICALITIES)[number],
  which: 'RESPONSE' | 'ESCALATION',
): NumberRule {
  const base = ECM_SLA_BY_CRITICALITY[criticality];
  const label = CRITICALITY_LABEL[criticality];
  return {
    kind: 'number',
    key: `ALERT_${which}_MINUTES_${criticality}`,
    group: 'ALERTS',
    label:
      which === 'RESPONSE'
        ? `Response target for ${label} alerts`
        : `Escalation time for ${label} alerts`,
    description:
      which === 'RESPONSE'
        ? `How soon the office should respond to a ${label} alert. Shown on the alert card.`
        : `After this long with nobody acknowledging or acting, a ${label} alert is marked "Response overdue" and sorts to the top of the queue. Never shorter than the response target.`,
    levels: ['ORGANISATION', 'BRANCH'],
    default:
      which === 'RESPONSE'
        ? base.responseTargetMinutes
        : base.escalationMinutes,
    decision: 'D19 (A10)',
    min: 0,
    max: 1440,
    unit: 'minutes',
    allowOff: false,
    parse(raw) {
      if (typeof raw !== 'number' || !Number.isFinite(raw)) {
        throw new CarePolicyValueError('Enter a number of minutes.');
      }
      const v = Math.floor(raw);
      if (v < 0 || v > 1440)
        throw new CarePolicyValueError(
          'Minutes must be between 0 and 1440 (24 hours).',
        );
      return v;
    },
  };
}

const alertMinutesRules: NumberRule[] = ALERT_CRITICALITIES.flatMap((c) => [
  alertMinutesRule(c, 'RESPONSE'),
  alertMinutesRule(c, 'ESCALATION'),
]);

/* A6 / A12 (D6): how office alerts leave CareFlow. */
const urgentAlertEmail = choiceRule(
  {
    key: 'URGENT_ALERT_EMAIL',
    group: 'ALERTS',
    label: 'Email urgent alerts',
    description:
      'Urgent alerts (SOS, a welfare concern on arrival, "no answer" or unsafe at the door, and care alerts routed Urgent) are emailed at once to the branch office team who get the bell.',
    levels: ['ORGANISATION', 'BRANCH'],
    default: 'SEND',
    decision: 'D6 (A6)',
    options: [
      { value: 'SEND', label: 'Email the branch office team at once' },
      { value: 'OFF', label: 'Off: bell and pop-up only' },
    ],
  },
  'Choose whether urgent alerts are emailed.',
);

const urgentAlertText = choiceRule(
  {
    key: 'URGENT_ALERT_TEXT',
    group: 'ALERTS',
    label: 'Text urgent alerts to on-call',
    description:
      'Urgent alerts are texted to whoever is on call for the branch now (Scheduling › On call). Needs a text provider; until one is set up the text is written to the API log and ECM health says so.',
    levels: ['ORGANISATION', 'BRANCH'],
    default: 'ON_CALL',
    decision: 'D6 (A12)',
    options: [
      { value: 'ON_CALL', label: 'Text the on-call person' },
      { value: 'OFF', label: 'Off' },
    ],
  },
  'Choose whether urgent alerts are texted.',
);

export const DEFAULT_SOS_ESCALATION_MINUTES = 2;

const sosEscalationMinutes: NumberRule = {
  kind: 'number',
  key: 'SOS_ESCALATION_MINUTES',
  group: 'ALERTS',
  label: 'Re-alert an SOS nobody has acknowledged',
  description:
    'If nobody acknowledges a carer SOS within this time, every office user for the branch is alerted again and the on-call person is texted again. What happens each time it passes again is the next setting. Every escalation is in the visit audit.',
  levels: ['ORGANISATION', 'BRANCH'],
  default: DEFAULT_SOS_ESCALATION_MINUTES,
  decision: 'D6 (A12)',
  min: 1,
  max: 60,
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
    if (v < 1 || v > 60)
      throw new CarePolicyValueError('Minutes must be between 1 and 60.');
    return v;
  },
};

const sosRepeatEscalation = choiceRule(
  {
    key: 'SOS_REPEAT_ESCALATION',
    group: 'ALERTS',
    label: 'After the first SOS re-alert',
    description:
      'If the SOS is still not acknowledged after the first re-alert: log each further interval in the visit audit (D6), or alert the branch and text on-call again each time.',
    levels: ['ORGANISATION', 'BRANCH'],
    default: 'LOG_ONLY',
    decision: 'D6 (A12)',
    options: [
      { value: 'LOG_ONLY', label: 'Log it in the visit audit' },
      { value: 'REALERT', label: 'Alert and text again each time' },
    ],
  },
  'Choose what happens after the first re-alert.',
);

const alertDigest = choiceRule(
  {
    key: 'ALERT_DIGEST',
    group: 'ALERTS',
    label: 'Daily alert digest email',
    description:
      "One email a day per branch to the branch office team: yesterday's operational alerts (late, early, short, check-in requests and the like) and everything still open.",
    levels: ['ORGANISATION', 'BRANCH'],
    default: 'DAILY',
    decision: 'D6 (A6)',
    options: [
      { value: 'DAILY', label: 'Send it every day' },
      { value: 'OFF', label: 'Off' },
    ],
  },
  'Choose whether the digest is sent.',
);

export const DEFAULT_ALERT_DIGEST_HOUR = 8;

const alertDigestHour: NumberRule = {
  kind: 'number',
  key: 'ALERT_DIGEST_HOUR',
  group: 'ALERTS',
  label: 'Digest send time (hour)',
  description:
    "The hour of the day (organisation's time zone, 0–23) the daily digest goes out.",
  levels: ['ORGANISATION'],
  default: DEFAULT_ALERT_DIGEST_HOUR,
  decision: 'D6 / D19 (A6)',
  min: 0,
  max: 23,
  unit: 'hour',
  allowOff: false,
  parse(raw) {
    if (typeof raw !== 'number' || !Number.isFinite(raw)) {
      throw new CarePolicyValueError('Enter an hour from 0 to 23.');
    }
    const v = Math.floor(raw);
    if (v < 0 || v > 23)
      throw new CarePolicyValueError('The hour must be from 0 to 23.');
    return v;
  },
};

const alertOrgWideRoles = choiceRule(
  {
    key: 'ALERT_ORG_WIDE_ROLES',
    group: 'ALERTS',
    label: 'Alerts for organisation-wide admins',
    description:
      'Admins and super admins cover every branch. "Urgent only" keeps routine alerts with the branch team. If a branch has nobody else to tell, the admins get the alert anyway.',
    levels: ['ORGANISATION'],
    default: 'URGENT_ONLY',
    decision: 'D6 (A6)',
    options: [
      { value: 'URGENT_ONLY', label: 'Urgent alerts only' },
      { value: 'ALL', label: 'All alerts' },
    ],
  },
  'Choose which alerts admins get.',
);

export const HANDLED_ALERT_IN_BELL_OPTIONS: CarePolicyOption[] = [
  { value: 'KEEP', label: 'Keep it, greyed, as "Handled by …"' },
  { value: 'REMOVE_FOR_OTHERS', label: "Remove it from everyone else's bell" },
];

const handledAlertInBell = choiceRule(
  {
    key: 'HANDLED_ALERT_IN_BELL',
    group: 'ALERTS',
    label: 'When someone handles an office alert',
    description:
      'What the other people who got the alert see once a colleague acknowledges, resolves or closes it. "Keep" leaves it greyed with who handled it and when, and it no longer counts as unread. "Remove" takes it out of their bell. The person who handled it always keeps it.',
    levels: ['ORGANISATION'],
    default: 'KEEP',
    decision: 'D5 / D19 (A1)',
    options: HANDLED_ALERT_IN_BELL_OPTIONS,
  },
  'Choose what happens to a handled alert.',
);

/**
 * MD4 (run 18): which given times a carer may record. A time in the future (over 5 minutes) is never
 * accepted, and a change never overwrites the original record (record-keeping floor, not a setting).
 */
export const MED_DOSE_TIME_RULE_OPTIONS: CarePolicyOption[] = [
  { value: 'WITHIN_VISIT', label: 'Between clock-in and now' },
  {
    value: 'EARLIER_WITH_NOTE',
    label: 'Earlier than clock-in with a note (office reviews it)',
  },
];

const medDoseTimeRule = choiceRule(
  {
    key: 'MED_DOSE_TIME_RULE',
    group: 'MEDICINES',
    label: 'Time a carer can give for a dose',
    description:
      'A dose time before the carer arrived would also hide a PRN "too soon" warning. "Earlier than clock-in" is for a dose given just before clocking in; it needs a note and goes to the medicines review queue.',
    levels: ['ORGANISATION', 'SERVICE_USER'],
    default: 'WITHIN_VISIT',
    decision: 'D38 (MD4)',
    options: MED_DOSE_TIME_RULE_OPTIONS,
  },
  'Choose which dose times are accepted.',
);

export const DEFAULT_MED_MAX_MINUTES_BEFORE_CLOCK_IN = 120;

const medDoseMaxMinutesBeforeClockIn: NumberRule = {
  kind: 'number',
  key: 'MED_DOSE_MAX_MINUTES_BEFORE_CLOCK_IN',
  group: 'MEDICINES',
  label: 'Furthest a dose time can be before clock-in',
  description:
    'Used only when "Earlier than clock-in with a note" is chosen above.',
  levels: ['ORGANISATION'],
  default: DEFAULT_MED_MAX_MINUTES_BEFORE_CLOCK_IN,
  decision: 'D38 (MD4)',
  unit: 'minutes',
  min: 5,
  max: 1440,
  allowOff: false,
  parse(raw) {
    if (typeof raw !== 'number' || !Number.isFinite(raw)) {
      throw new CarePolicyValueError('Enter a number of minutes.');
    }
    const v = Math.floor(raw);
    if (v < 5 || v > 1440)
      throw new CarePolicyValueError('Minutes must be between 5 and 1440.');
    return v;
  },
};

/** MD5 / D15: a dose given outside due time ± the medicine's tolerance is always saved and flagged. */

/** MD2 (run 18): a PRN dose given must say why it was needed. */
export const DEFAULT_PRN_REASON_MIN_LENGTH = 3;

const prnReasonMinLength: NumberRule = {
  kind: 'number',
  key: 'PRN_REASON_MIN_LENGTH',
  group: 'MEDICINES',
  label: 'Shortest PRN reason',
  description:
    'A PRN ("as needed") dose given must say why it was needed. A one-letter reason tells the office nothing.',
  levels: ['ORGANISATION'],
  default: DEFAULT_PRN_REASON_MIN_LENGTH,
  decision: 'D38 (MD2)',
  unit: 'characters',
  min: 1,
  max: 200,
  allowOff: false,
  parse(raw) {
    if (typeof raw !== 'number' || !Number.isFinite(raw)) {
      throw new CarePolicyValueError('Enter a number of characters.');
    }
    const v = Math.floor(raw);
    if (v < 1 || v > 200)
      throw new CarePolicyValueError('Characters must be between 1 and 200.');
    return v;
  },
};

/**
 * MD5 (run 18), on JRY-79: the dose window itself (off / reason / refuse) and its width are
 * Settings › Dom Care › Medication recording (marDoseWindowMode, marDoseWindowMinutes). This only
 * decides whether the doses that need a second look go to the medicines review queue.
 */
export const MED_TIMING_REVIEW_OPTIONS: CarePolicyOption[] = [
  { value: 'REVIEW', label: 'Put them in the medicines review queue' },
  { value: 'RECORD', label: 'Record only (the office alert still goes)' },
];

const medTimingReview = choiceRule(
  {
    key: 'MED_TIMING_REVIEW',
    group: 'MEDICINES',
    label: 'Doses outside their time, before clock-in, or corrected',
    description:
      'A dose given outside its window (with the carer’s reason), a dose time before the carer clocked in, and a carer’s correction of a dose already recorded. "Review" puts each in the medicines review queue until a manager signs it off.',
    levels: ['ORGANISATION', 'SERVICE_USER'],
    default: 'REVIEW',
    decision: 'D38 (MD4 / MD5), on JRY-78 / JRY-79',
    options: MED_TIMING_REVIEW_OPTIONS,
  },
  'Choose whether these doses are reviewed.',
);

/**
 * RT1 (run 23): an office check-out on a visit that is still open. "Finish" closes this carer's part
 * the same way their own clock-out does (times, visit status, pay, audit), so the carer is free
 * for their next visit. "Record only" keeps the earlier behaviour: the time waits for the carer.
 */
/** RT6 (run 27): what "Fully met" needs from the doses due on the visit. */
export const MED_FULLY_MET_DOSES_OPTIONS: CarePolicyOption[] = [
  { value: 'GIVEN', label: 'Every dose due on the visit given' },
  { value: 'RECORDED', label: 'Every dose due on the visit recorded (a recorded refusal counts)' },
];

const medFullyMetDoses = choiceRule(
  {
    key: 'MED_FULLY_MET_DOSES',
    group: 'MEDICINES',
    label: 'Doses needed to close a visit as Fully met',
    description:
      'A dose that is refused, held or not given is always recorded with its reason. This decides whether the carer can still close the visit as Fully met, or must choose Partially met.',
    levels: ['ORGANISATION', 'SERVICE_USER'],
    default: 'GIVEN',
    decision: 'D47 (RT6)',
    options: MED_FULLY_MET_DOSES_OPTIONS,
  },
  'Choose what Fully met needs from the doses due on the visit.',
);

/** M-2: how often the stock of each controlled drug is counted. Off until the office chooses, as before. */
export const CONTROLLED_DRUG_COUNT_DAYS_KEY = 'CONTROLLED_DRUG_COUNT_DAYS';

const controlledDrugCountDays = wholeNumberRule(
  {
    key: CONTROLLED_DRUG_COUNT_DAYS_KEY,
    group: 'MEDICINES',
    label: 'Count controlled drugs every',
    description:
      'Each controlled drug not counted within this many days is listed as due a count on the Medication dashboard. It does not stop a dose being given. Off: counts are kept but none are shown as due.',
    levels: ['ORGANISATION', 'BRANCH', 'SERVICE_USER'],
    default: null,
    decision: 'M-2 (admin findings, 16 Dec 2026)',
    unit: 'days',
    min: 1,
    max: 90,
    allowOff: true,
  },
  'a number of days',
);

/** NT1: how long a carer's notification inbox keeps each notification. */
export const CARER_NOTIFICATION_RETENTION_DAYS_KEY = 'CARER_NOTIFICATION_RETENTION_DAYS';
export const DEFAULT_CARER_NOTIFICATION_RETENTION_DAYS = 90;

const carerNotificationRetentionDays = wholeNumberRule(
  {
    key: CARER_NOTIFICATION_RETENTION_DAYS_KEY,
    group: 'CARER_APP',
    label: 'Keep carer notifications for',
    description:
      'Every notification sent to a carer is kept in their app inbox (the bell) for this many days, read or not, then removed.',
    levels: ['ORGANISATION'],
    default: DEFAULT_CARER_NOTIFICATION_RETENTION_DAYS,
    decision: 'D58 (NT1)',
    unit: 'days',
    allowOff: false,
    min: 7,
    max: 730,
  },
  'a number of days',
);

/** X22: the visit's "Medication prompt" task when the MAR already records the round. */
export const MEDICATION_PROMPT_TASK_KEY = 'MEDICATION_PROMPT_TASK';
export const MEDICATION_PROMPT_TASK_OPTIONS: CarePolicyOption[] = [
  { value: 'AUTO_FROM_MAR', label: 'Auto-complete from MAR' },
  { value: 'SEPARATE_SIGN_OFF', label: 'Require separate sign-off' },
];

const medicationPromptTask = choiceRule(
  {
    key: MEDICATION_PROMPT_TASK_KEY,
    group: 'MEDICINES',
    label: 'Medication prompt task',
    description:
      'When every dose due on the visit is recorded on the MAR, the "Medication prompt" task can complete itself (Partial, with the MAR outcomes as its note, if any dose was not given), or the carer can sign it off separately.',
    levels: ['ORGANISATION', 'SERVICE_USER'],
    default: 'AUTO_FROM_MAR',
    decision: 'D57 (X22)',
    options: MEDICATION_PROMPT_TASK_OPTIONS,
  },
  'Choose how the Medication prompt task is completed.',
);

/** MD9 (run 24): a PRN dose inside its minimum gap or over its 24-hour maximum. */
export const PRN_LIMIT_RULE_OPTIONS: CarePolicyOption[] = [
  { value: 'BLOCK', label: 'Block the dose' },
  { value: 'ALLOW_WITH_REASON', label: 'Allow it with a reason; the office is alerted' },
];
export { PRN_OVERRIDE_REASON_MIN_LENGTH } from '../medications/medication-prn-limits.util';

const prnLimitRule = choiceRule(
  {
    key: 'PRN_LIMIT_RULE',
    group: 'MEDICINES',
    label: 'PRN minimum gap and daily maximum',
    description:
      'Uses the minimum gap and the most doses in 24 hours set on each PRN medicine. With "Allow", the carer must give a reason, the dose is marked for review, the office is alerted and the MAR shows the reason.',
    levels: ['ORGANISATION', 'SERVICE_USER'],
    default: 'BLOCK',
    decision: 'D45 (MD9)',
    options: PRN_LIMIT_RULE_OPTIONS,
  },
  'Choose what happens when a PRN dose is too soon or over the daily maximum.',
);

export const OFFICE_CHECK_OUT_OPEN_VISIT_OPTIONS: CarePolicyOption[] = [
  { value: 'FINISH', label: 'Finish the carer’s visit, as their own clock-out would' },
  { value: 'RECORD_ONLY', label: 'Record the time only; the carer finishes in the app' },
];

const officeCheckOutOpenVisit = choiceRule(
  {
    key: 'OFFICE_CHECK_OUT_OPEN_VISIT',
    group: 'CARER_APP',
    label: 'Office check-out on a visit that is still open',
    description:
      'With "Record the time only", a carer who forgot to clock out stays clocked in to the visit, and it stays on the missing clock-out list, until they clock out themselves.',
    levels: ['ORGANISATION', 'BRANCH'],
    default: 'FINISH',
    decision: 'D44 (RT1)',
    options: OFFICE_CHECK_OUT_OPEN_VISIT_OPTIONS,
  },
  'Choose what an office check-out does.',
);

/** SG-1: an incident that is a safeguarding concern and the Safeguarding register. */
export const INCIDENT_SAFEGUARDING_CASE_OPTIONS: CarePolicyOption[] = [
  { value: 'AUTO', label: 'Open a safeguarding case automatically' },
  { value: 'ASK', label: 'Ask the manager on the incident' },
  { value: 'NONE', label: 'Do nothing' },
];

const incidentSafeguardingCase = choiceRule(
  {
    key: 'INCIDENT_SAFEGUARDING_CASE',
    group: 'INCIDENTS',
    label: 'When an incident is a safeguarding concern',
    description:
      'An incident is a safeguarding concern when its type is "Safeguarding Concern" or its review marks it as one. "Automatically" opens a case on the Safeguarding register, linked to the incident; "Ask" shows the manager a button on the incident to open one or link it to an open case.',
    levels: ['ORGANISATION'],
    default: 'AUTO',
    decision: 'SG-1 (admin findings, 14 Dec 2026)',
    options: INCIDENT_SAFEGUARDING_CASE_OPTIONS,
  },
  'Choose what happens to a safeguarding incident.',
);

/** I-7: the privacy level an incident about staff starts with. */
export const INCIDENT_STAFF_PRIVACY_OPTIONS: CarePolicyOption[] = [
  { value: 'RESTRICTED', label: 'Restricted' },
  { value: 'HIGHLY_CONFIDENTIAL', label: 'Highly confidential' },
];

/** Safeguarding incidents that only involve staff may also stay Normal; an allegation never may. */
export const INCIDENT_SAFEGUARDING_STAFF_PRIVACY_OPTIONS: CarePolicyOption[] = [
  { value: 'NORMAL', label: 'Normal (no automatic restriction)' },
  ...INCIDENT_STAFF_PRIVACY_OPTIONS,
];

const INCIDENT_PRIVACY_NOTE =
  'Who can open each level is set by role in Roles & permissions (highly confidential: the Registered Manager and admins by default). Applies to new incidents; existing ones keep their level.';

const incidentPrivacyStaffAllegation = choiceRule(
  {
    key: 'INCIDENT_PRIVACY_STAFF_ALLEGATION',
    group: 'INCIDENTS',
    label: 'Allegations against staff are',
    description: `An incident that names a staff member as the person alleged to have caused harm (or, from the carer app, when the carer is not sure who). ${INCIDENT_PRIVACY_NOTE}`,
    levels: ['ORGANISATION'],
    default: 'RESTRICTED',
    decision: 'I-7 (admin findings, 15 Dec 2026)',
    options: INCIDENT_STAFF_PRIVACY_OPTIONS,
  },
  'Choose a privacy level.',
);

const incidentPrivacySafeguardingStaff = choiceRule(
  {
    key: 'INCIDENT_PRIVACY_SAFEGUARDING_STAFF',
    group: 'INCIDENTS',
    label: 'Safeguarding incidents involving staff are',
    description: `A "Safeguarding Concern" incident where a staff member is affected or involved (the person reporting it does not count). Restricted: Care Coordinators, senior carers and anyone else whose role cannot view confidential incidents will not see it. Highly confidential: managers and branch admins whose role cannot view highly confidential incidents will not see it either. Normal: everyone who can see incidents in the branch sees it. If a staff member is the person alleged to have caused harm, it is never lower than "Allegations against staff are". ${INCIDENT_PRIVACY_NOTE}`,
    levels: ['ORGANISATION'],
    default: 'RESTRICTED',
    decision: 'I-7 (admin findings, 15 Dec 2026)',
    options: INCIDENT_SAFEGUARDING_STAFF_PRIVACY_OPTIONS,
  },
  'Choose a privacy level.',
);

/** SG-2: what must be filled in to raise a safeguarding concern (register form and missed visits). */
export const SAFEGUARDING_RAISE_REQUIRED_OPTIONS: CarePolicyOption[] = [
  {
    value: 'PERSON_CATEGORY_RISK',
    label:
      'The person (name, initials or service user), category and risk level',
  },
  { value: 'CATEGORY_RISK', label: 'Category and risk level' },
  {
    value: 'DESCRIPTION_ONLY',
    label:
      'Only what the concern is (category Other and Medium risk if left empty)',
  },
];

const safeguardingRaiseRequired = choiceRule(
  {
    key: 'SAFEGUARDING_RAISE_REQUIRED',
    group: 'INCIDENTS',
    label: 'Required fields when raising a safeguarding concern',
    description:
      'Applies to "Raise concern" on the Safeguarding register and from "Missed visits to review". Category and risk start empty, so a concern can’t be raised with values nobody chose. What the concern is is always required.',
    levels: ['ORGANISATION'],
    default: 'PERSON_CATEGORY_RISK',
    decision: 'SG-2 (admin findings, 14 Dec 2026)',
    options: SAFEGUARDING_RAISE_REQUIRED_OPTIONS,
  },
  'Choose what must be filled in.',
);

/** SU-1: what happens to the rota when a person stops receiving care. */
export const SERVICE_USER_LEFT_CARE_VISITS_OPTIONS: CarePolicyOption[] = [
  {
    value: 'AUTO',
    label: 'Cancel future visits and end visit plans automatically',
  },
  {
    value: 'ASK',
    label: 'Ask the office (the profile shows what would be cancelled)',
  },
  { value: 'LEAVE', label: 'Leave the rota as it is' },
];

const serviceUserLeftCareVisits = choiceRule(
  {
    key: 'SERVICE_USER_LEFT_CARE_VISITS',
    group: 'ROTA',
    label: 'When a person stops receiving care',
    description:
      'When someone becomes Deceased, Discharged or Inactive: their future visits are cancelled (carers are told) and visit plans end, from the date of death or from today. Visits already started or done are never changed.',
    levels: ['ORGANISATION'],
    default: 'ASK',
    decision: 'SU-1 (admin findings, 14 Dec 2026)',
    options: SERVICE_USER_LEFT_CARE_VISITS_OPTIONS,
  },
  'Choose what happens to future visits.',
);

/** W-3: a National Insurance number already on another staff record. */
export const EMPLOYEE_DUPLICATE_NI_OPTIONS: CarePolicyOption[] = [
  {
    value: 'WARN',
    label:
      'Warn, and let the office save it (for example, the same person re-hired)',
  },
  { value: 'REFUSE', label: 'Refuse: one staff record per NI number' },
];

const employeeDuplicateNi = choiceRule(
  {
    key: 'EMPLOYEE_DUPLICATE_NI',
    group: 'STAFF',
    label: 'Duplicate National Insurance numbers',
    description:
      'Checked when an NI number is saved on Employment and when a Care app sign-up is approved. NI numbers are stored in capitals without spaces, so "qq 12 34 56 c" and "QQ123456C" count as the same number. Payroll and HMRC submissions use it.',
    levels: ['ORGANISATION'],
    default: 'WARN',
    decision: 'W-3 (admin findings, 14 Dec 2026)',
    options: EMPLOYEE_DUPLICATE_NI_OPTIONS,
  },
  'Choose warn or refuse.',
);

/** W-2: the youngest a member of staff can be. 16 is the school-leaving age; many providers need 18 for personal care. */
export const DEFAULT_EMPLOYEE_MIN_AGE = 16;

const employeeMinAge: NumberRule = {
  kind: 'number',
  key: 'EMPLOYEE_MIN_AGE',
  group: 'STAFF',
  label: 'Minimum employee age',
  description:
    'Checked when a date of birth is entered or changed on a staff record, and on a Care app sign-up. Many providers need 18 for personal care. Records already saved stay editable.',
  levels: ['ORGANISATION'],
  default: DEFAULT_EMPLOYEE_MIN_AGE,
  decision: 'W-2 (admin findings, 16 Dec 2026)',
  min: 16,
  max: 30,
  unit: 'years',
  allowOff: false,
  parse(raw) {
    if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < 16 || raw > 30) {
      throw new CarePolicyValueError('Enter an age from 16 to 30.');
    }
    return raw;
  },
};

/** A staff document that needs checking becomes a task for everyone who can approve it. */
export const STAFF_DOCUMENT_REVIEW_TASKS_KEY = 'STAFF_DOCUMENT_REVIEW_TASKS';
export const DEFAULT_STAFF_DOCUMENT_REVIEW_TASKS = 'ON';
export const STAFF_DOCUMENT_REVIEW_DAYS_KEY = 'STAFF_DOCUMENT_REVIEW_DAYS';
export const DEFAULT_STAFF_DOCUMENT_REVIEW_DAYS = 3;

const staffDocumentReviewTasks = choiceRule(
  {
    key: STAFF_DOCUMENT_REVIEW_TASKS_KEY,
    group: 'STAFF',
    label: 'Create a task when a staff document needs approval',
    description:
      'For document types that need checking. The task appears in My tasks for everyone whose role can approve staff documents, for the carer\'s branch, and closes for all of them once one person approves or rejects it. When this is off, open tasks are removed within 15 minutes and approvers still get the notice, which has its own switch in Settings › Alerts.',
    levels: ['ORGANISATION'],
    default: DEFAULT_STAFF_DOCUMENT_REVIEW_TASKS,
    decision: 'Staff document approvals (17 Dec 2026)',
    options: [
      { value: 'ON', label: 'On' },
      { value: 'OFF', label: 'Off: notice only' },
    ],
  },
  'Choose on or off.',
);

const staffDocumentReviewDays: NumberRule = {
  kind: 'number',
  key: STAFF_DOCUMENT_REVIEW_DAYS_KEY,
  group: 'STAFF',
  label: 'Days to approve a staff document',
  description:
    'Counted from the day the task is created. After that the task shows as overdue. 0 means the same day. A change applies to new tasks; open ones keep their due date.',
  levels: ['ORGANISATION'],
  default: DEFAULT_STAFF_DOCUMENT_REVIEW_DAYS,
  decision: 'Staff document approvals (17 Dec 2026)',
  min: 0,
  max: 60,
  unit: 'days',
  allowOff: false,
  parse(raw) {
    if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < 0 || raw > 60) {
      throw new CarePolicyValueError('Enter a whole number of days from 0 to 60.');
    }
    return raw;
  },
};

/** U-2: an office user saved with no role, or with a branch role and no branch. */
export const OFFICE_USER_NO_ACCESS_OPTIONS: CarePolicyOption[] = [
  {
    value: 'WARN',
    label: 'Warn, and let the office save it (for example, to finish later)',
  },
  {
    value: 'REFUSE',
    label: 'Refuse: every office user needs a role, and a branch when the role works by branch',
  },
];

const officeUserNoAccess = choiceRule(
  {
    key: 'OFFICE_USER_NO_ACCESS',
    group: 'STAFF',
    label: 'Office users with no access',
    description:
      'Checked when an office user is added and when their roles or branches are changed. A person with no role, or with a role that works by branch and no branch, can sign in but sees nothing. With "Refuse", only someone who can manage roles can add an office user.',
    levels: ['ORGANISATION'],
    default: 'WARN',
    decision: 'U-2 (admin findings, 16 Dec 2026)',
    options: OFFICE_USER_NO_ACCESS_OPTIONS,
  },
  'Choose warn or refuse.',
);

/** SU-2: an NHS number already on another person's record. */
export const SERVICE_USER_DUPLICATE_NHS_OPTIONS: CarePolicyOption[] = [
  {
    value: 'WARN',
    label: 'Warn, and let the office confirm it is a different person',
  },
  { value: 'REFUSE', label: 'Refuse: one person per NHS number' },
];

const serviceUserDuplicateNhs = choiceRule(
  {
    key: 'SERVICE_USER_DUPLICATE_NHS',
    group: 'SERVICE_USERS',
    label: 'Duplicate NHS numbers',
    description:
      'Checked when a person is added (including from an enquiry) and when an NHS number is changed on their record. An NHS number must also be valid (10 digits with a correct check digit). It is the main identifier for GP, hospital and local authority contact.',
    levels: ['ORGANISATION'],
    default: 'WARN',
    decision: 'SU-2 (admin findings, 14 Dec 2026)',
    options: SERVICE_USER_DUPLICATE_NHS_OPTIONS,
  },
  'Choose warn or refuse.',
);

/** AB-1: two absence records for the same person over the same time. */
export const ABSENCE_OVERLAP_OPTIONS: CarePolicyOption[] = [
  { value: 'WARN', label: 'Warn, and let the office save anyway or replace the overlapping part' },
  { value: 'REFUSE', label: 'Refuse: the office must replace the overlapping part or change the dates' },
  { value: 'ALLOW', label: 'Allow overlaps without asking' },
];

const absenceOverlap = choiceRule(
  {
    key: 'ABSENCE_OVERLAP',
    group: 'STAFF',
    label: 'Overlapping absences',
    description:
      'Checked when an absence is recorded or its dates are changed. Overlapping records are counted twice in totals, holiday balance, pay items and the UKVI continuous-days count. "Replace the overlapping part" shortens or splits the earlier record (for example sickness during a holiday, which staff can take back as holiday). A record made from a holiday booking is changed on the holiday instead.',
    levels: ['ORGANISATION'],
    default: 'WARN',
    decision: 'AB-1 (admin findings, 14 Dec 2026)',
    options: ABSENCE_OVERLAP_OPTIONS,
  },
  'Choose warn, refuse or allow.',
);

/** AB-2: visits the person is booked on during a new absence. */
export const ABSENCE_BOOKED_VISITS_OPTIONS: CarePolicyOption[] = [
  { value: 'ASK', label: 'Ask the office whether to take them off their visits' },
  { value: 'UNASSIGN', label: 'Take them off their visits automatically' },
  { value: 'LEAVE', label: 'Leave their visits as they are' },
];

const absenceBookedVisits = choiceRule(
  {
    key: 'ABSENCE_BOOKED_VISITS',
    group: 'STAFF',
    label: 'When an absence is recorded',
    description:
      'What happens to visits the person is booked on during the absence (the exact times recorded). Visits they are taken off show as needing a carer on the rota, and the carer is told in the app. Visits already started, finished or cancelled are never changed.',
    levels: ['ORGANISATION'],
    default: 'ASK',
    decision: 'AB-2 (admin findings, 14 Dec 2026)',
    options: ABSENCE_BOOKED_VISITS_OPTIONS,
  },
  'Choose ask, take off automatically or leave.',
);

export const ASSIGN_WHILE_CLOCKED_IN_OPTIONS: CarePolicyOption[] = [
  { value: 'ALLOW', label: 'Assign without a warning' },
  { value: 'WARN', label: 'Show a warning, then let the office assign' },
  { value: 'BLOCK', label: 'Don’t allow until the clock-out is recorded' },
];

const assignWhileClockedIn = choiceRule(
  {
    key: 'ASSIGN_WHILE_CLOCKED_IN',
    group: 'ROTA',
    label: 'Assigning a carer who is still clocked in to another visit',
    description:
      'When the office picks a carer for a visit, and that carer’s earlier visit should have ended but has no clock-out yet. A missing clock-out never takes a carer off visits they already have.',
    levels: ['ORGANISATION', 'BRANCH'],
    default: 'WARN',
    decision: 'Open clock-in (17 Dec 2026)',
    options: ASSIGN_WHILE_CLOCKED_IN_OPTIONS,
  },
  'Choose assign, warn or don’t allow.',
);

export const CLOCK_IN_WITH_EARLIER_OPEN_VISIT_OPTIONS: CarePolicyOption[] = [
  { value: 'ALLOW', label: 'Let them clock in, and remind them to finish the earlier visit' },
  { value: 'BLOCK', label: 'Don’t allow until the earlier visit is clocked out' },
];

const clockInWithEarlierOpenVisit = choiceRule(
  {
    key: 'CLOCK_IN_WITH_EARLIER_OPEN_VISIT',
    group: 'CARER_APP',
    label: 'Clocking in when a visit from an earlier day has no clock-out',
    description:
      'The earlier visit stays on the carer’s Home screen until it is clocked out. A visit still open from the same day always has to be clocked out first.',
    levels: ['ORGANISATION'],
    default: 'ALLOW',
    decision: 'Open clock-in (17 Dec 2026)',
    options: CLOCK_IN_WITH_EARLIER_OPEN_VISIT_OPTIONS,
  },
  'Choose let them clock in or don’t allow.',
);

/** HR-2: what a vacancy must have before it goes on the careers page. */
export const VACANCY_PUBLISH_REQUIREMENT_OPTIONS: CarePolicyOption[] = [
  { value: 'DESCRIPTION', label: 'A description of the job' },
  { value: 'PAY', label: 'The pay' },
  { value: 'LOCATION', label: 'The branch' },
  { value: 'HIRING_MANAGER', label: 'The hiring manager' },
];

const vacancyPublishRequired = multiChoiceRule(
  {
    key: 'VACANCY_PUBLISH_REQUIRED',
    group: 'RECRUITMENT',
    label: 'Required before publishing a vacancy',
    description:
      'A vacancy cannot go on the careers page (or be saved as open) without these, and an open vacancy cannot have them removed. Untick all to allow publishing with only a title.',
    levels: ['ORGANISATION'],
    default: VACANCY_PUBLISH_REQUIREMENT_OPTIONS.map((o) => o.value),
    decision: 'HR-2 (admin findings, 14 Dec 2026)',
    options: VACANCY_PUBLISH_REQUIREMENT_OPTIONS,
  },
  'Choose from the list.',
);

/** I-1: what happens when an incident appears to need a CQC statutory notification. */
export const CQC_INCIDENT_DRAFT_OPTIONS: CarePolicyOption[] = [
  { value: 'DRAFT', label: 'Start a draft notification straight away' },
  { value: 'PROMPT', label: 'Only suggest it (under Possible notifications)' },
];

const cqcIncidentDraft = choiceRule(
  {
    key: 'CQC_INCIDENT_DRAFT',
    group: 'INCIDENTS',
    label: 'When an incident needs a CQC notification',
    description:
      'A death, serious injury, abuse allegation, police involvement or an event stopping the service must be notified to CQC without delay. A draft is due 24 hours after the incident was reported and shows as due and overdue on Home until it is sent or marked not required. The person reporting the incident in the office is told either way.',
    levels: ['ORGANISATION', 'BRANCH'],
    default: 'DRAFT',
    decision: 'I-1 (admin findings, 14 Dec 2026)',
    options: CQC_INCIDENT_DRAFT_OPTIONS,
  },
  'Choose what happens.',
);

/** OC-1: who is texted an office alert (SOS, safety) when nobody is on call for the branch. */
export const ON_CALL_FALLBACK_OPTIONS: CarePolicyOption[] = [
  { value: 'REGISTERED_MANAGER', label: 'The Registered Manager' },
  { value: 'MANAGERS', label: 'The Registered Manager and managers of the branch' },
  { value: 'NOBODY', label: 'Nobody (the alert is only on screen and by email)' },
];

const onCallFallbackText = choiceRule(
  {
    key: 'ON_CALL_FALLBACK_TEXT',
    group: 'ON_CALL',
    label: 'If nobody is on call, text',
    description:
      "Office alert texts (for example a carer's SOS) go to whoever is on call for the branch. When nobody is, they go to these people instead, at the mobile number on their staff record (their office account must be linked to a staff record through the Care app).",
    levels: ['ORGANISATION', 'BRANCH'],
    default: 'REGISTERED_MANAGER',
    decision: 'OC-1 (admin findings, 14 Dec 2026)',
    options: ON_CALL_FALLBACK_OPTIONS,
  },
  'Choose who is texted.',
);

const onCallGapWarningDays = wholeNumberRule(
  {
    key: 'ON_CALL_GAP_WARNING_DAYS',
    group: 'ON_CALL',
    label: 'Warn when on-call cover is missing',
    description:
      'Out-of-office hours with no first-line on-call shift in the coming days are shown on the On-call rota and on Home, and the Registered Manager and managers are told once for each gap. Switch off if the office covers its own phones.',
    levels: ['ORGANISATION'],
    default: 7,
    min: 1,
    max: 28,
    unit: 'days ahead',
    allowOff: true,
    decision: 'OC-1 (admin findings, 14 Dec 2026)',
  },
  'a number of days',
);

const onCallOfficeOpens = wholeNumberRule(
  {
    key: 'ON_CALL_OFFICE_OPENS',
    group: 'ON_CALL',
    label: 'Office opens at (hour)',
    description:
      "With the closing hour, sets the out-of-office hours that need on-call cover, in the organisation's time zone. 9 means 09:00.",
    levels: ['ORGANISATION', 'BRANCH'],
    default: 9,
    min: 0,
    max: 23,
    unit: "o'clock",
    allowOff: false,
    decision: 'OC-1 (admin findings, 14 Dec 2026)',
  },
  'an hour from 0 to 23',
);

const onCallOfficeCloses = wholeNumberRule(
  {
    key: 'ON_CALL_OFFICE_CLOSES',
    group: 'ON_CALL',
    label: 'Office closes at (hour)',
    description: 'The office is out of hours from this hour until it opens the next day. 17 means 17:00.',
    levels: ['ORGANISATION', 'BRANCH'],
    default: 17,
    min: 1,
    max: 24,
    unit: "o'clock",
    allowOff: false,
    decision: 'OC-1 (admin findings, 14 Dec 2026)',
  },
  'an hour from 1 to 24',
);

export const ON_CALL_WEEKEND_OPTIONS: CarePolicyOption[] = [
  { value: 'CLOSED', label: 'Closed: weekends need on-call cover all day' },
  { value: 'OPEN', label: 'Open the same hours as weekdays' },
];

const onCallWeekendOffice = choiceRule(
  {
    key: 'ON_CALL_WEEKEND_OFFICE',
    group: 'ON_CALL',
    label: 'Office at weekends',
    description: 'Whether Saturdays and Sundays count as out of hours all day.',
    levels: ['ORGANISATION', 'BRANCH'],
    default: 'CLOSED',
    decision: 'OC-1 (admin findings, 14 Dec 2026)',
    options: ON_CALL_WEEKEND_OPTIONS,
  },
  'Choose open or closed.',
);

export const CARE_POLICY_RULES: readonly CarePolicyRule[] = [
  ...CARE_ALERT_KINDS.map(alertRouteRule),
  incidentLookback,
  incidentSafeguardingCase,
  incidentPrivacyStaffAllegation,
  incidentPrivacySafeguardingStaff,
  safeguardingRaiseRequired,
  serviceUserLeftCareVisits,
  unsyncedReminder,
  carerEventsDaysAhead,
  calendarCareAppNotices,
  ...leavingCheckRules,
  missingLeavingChecks,
  ...bodyMapReviewRules,
  bodyMapReviewHighRisk,
  bodyMapSafeguardingIncident,
  ...obsEntryMaxRules,
  obsEntryAboveMaxUnconfirmed,
  taskOutcomeReasons,
  taskPartialDeclinedRequires,
  taskConsentMode,
  unableToStartBeforeClockIn,
  unableToStartFollowUpActions,
  unableToStartFollowUpRequired,
  bodyMapPressureDamageFrom,
  bodyMapPressureDamageAction,
  bodyMapCarerUpdates,
  obsGlucoseTiming,
  obsCorrectionReason,
  fluidDailyTargetMl,
  fluidBelowTargetCheckHour,
  bowelLooseStoolAlertCount,
  bowelNotOpenedDays,
  ...shortVisitRules,
  visitFinishReviewGap,
  payRateMinWageCheck,
  carerEditsEmergencyContacts,
  carerDocumentTypeRequired,
  handledAlertInBell,
  ...alertMinutesRules,
  urgentAlertEmail,
  urgentAlertText,
  sosEscalationMinutes,
  sosRepeatEscalation,
  alertDigest,
  alertDigestHour,
  alertOrgWideRoles,
  medDoseTimeRule,
  medDoseMaxMinutesBeforeClockIn,
  medTimingReview,
  prnReasonMinLength,
  officeCheckOutOpenVisit,
  assignWhileClockedIn,
  clockInWithEarlierOpenVisit,
  prnLimitRule,
  medFullyMetDoses,
  medicationPromptTask,
  carerNotificationRetentionDays,
  employeeDuplicateNi,
  employeeMinAge,
  staffDocumentReviewTasks,
  staffDocumentReviewDays,
  controlledDrugCountDays,
  officeUserNoAccess,
  serviceUserDuplicateNhs,
  absenceOverlap,
  absenceBookedVisits,
  cqcIncidentDraft,
  vacancyPublishRequired,
  onCallFallbackText,
  onCallGapWarningDays,
  onCallOfficeOpens,
  onCallOfficeCloses,
  onCallWeekendOffice,
];

const BY_KEY = new Map(CARE_POLICY_RULES.map((r) => [r.key, r]));

export function carePolicyRule(key: string): CarePolicyRule | undefined {
  return BY_KEY.get(key);
}

export function alertRoutingKey(kind: CareAlertKind): string {
  return `ALERT_ROUTING_${kind}`;
}
