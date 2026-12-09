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

export type CarePolicyGroup = 'ALERTS' | 'INCIDENTS' | 'CARER_APP';

export const CARE_POLICY_GROUP_LABELS: Record<CarePolicyGroup, string> = {
  ALERTS: 'Alerts to the office',
  INCIDENTS: 'Incidents',
  CARER_APP: 'Carer app',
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

export type CarePolicyRule = AlertRouteRule | NumberRule | IncidentLookbackRule;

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
};

/** Kinds that can never be switched below a bell (safety floor, D17). */
const SAFETY_FLOOR_KINDS: readonly CareAlertKind[] = [
  'OBSERVATION_CRITICAL',
  'NEWS2_URGENT',
  'NEWS2_EMERGENCY',
  'BODY_MAP_SAFEGUARDING',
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

export const CARE_POLICY_RULES: readonly CarePolicyRule[] = [
  ...CARE_ALERT_KINDS.map(alertRouteRule),
  incidentLookback,
  unsyncedReminder,
];

const BY_KEY = new Map(CARE_POLICY_RULES.map((r) => [r.key, r]));

export function carePolicyRule(key: string): CarePolicyRule | undefined {
  return BY_KEY.get(key);
}

export function alertRoutingKey(kind: CareAlertKind): string {
  return `ALERT_ROUTING_${kind}`;
}
