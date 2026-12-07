/**
 * The notification kind catalogue: one entry per event the office can be alerted about.
 *
 * Every alert names its kind, and the kind decides the wording of the event ("Potential missed
 * visit"), whether the organisation has it switched on (Settings › Notifications), and how it is
 * grouped. The same label is used by the bell, the ECM audit trail and the test alerts, so one
 * event is never called two different things.
 *
 * Safety-critical kinds can only be switched off by a Manager or above, with a reason.
 */
import { ECM_REASON_CODES } from '../ecm/ecm-reason-codes';

const REASON_LABEL_BY_CODE = new Map(ECM_REASON_CODES.map((r) => [r.code.toUpperCase(), r.label]));

export type NotificationKindGroup = 'Visits' | 'Urgent' | 'Safeguarding' | 'Approvals';

export type NotificationKindDef = {
  key: string;
  label: string;
  group: NotificationKindGroup;
  description: string;
  /** Switching it off needs a Manager+ user and a reason. */
  safetyCritical: boolean;
  /** On unless the organisation turns it off. */
  defaultEnabled: boolean;
};

/** ECM exception kinds → office label. The one place these words live. */
export const ECM_KIND_LABEL: Readonly<Record<string, string>> = {
  LATE_ARRIVAL: 'Late arrival',
  VERY_LATE_ARRIVAL: 'Very late arrival',
  EARLY_ARRIVAL: 'Early arrival',
  EARLY_DEPARTURE: 'Early departure',
  SHORT_VISIT: 'Short visit',
  LONG_VISIT: 'Long visit',
  EXCESSIVE_OVERRUN: 'Excessive overrun',
  POTENTIAL_MISSED: 'Potential missed visit',
  CONFIRMED_MISSED: 'Confirmed missed visit',
  MISSING_CHECKOUT: 'Missing check-out',
  OUTSIDE_GEOFENCE: 'Checked in outside the visit area',
  LEFT_VISIT_AREA: 'Carer left the visit area',
  MANUAL_ATTENDANCE: 'Attendance recorded by the office',
  MOCK_LOCATION: 'Mock location flagged',
  CARER_SOS: 'Carer SOS',
  OUTSIDE_AREA_CHECK_IN_REQUEST: 'Manual check-in needs approval',
  UNABLE_TO_START: 'Unable to start visit',
  NFC_TAG_MISMATCH: 'Wrong NFC tag scanned',
  WELFARE_ON_ARRIVAL: 'Welfare concern on arrival',
  OTHER: 'Visit exception',
};

/** Label for an ECM exception kind, never the raw code. */
export function ecmKindLabel(kind: string | null | undefined): string {
  if (!kind) return 'Visit exception';
  return ECM_KIND_LABEL[kind] ?? kind.toLowerCase().replace(/_/g, ' ').replace(/^\w/, (c) => c.toUpperCase());
}

/** "SOS_UNABLE_TO_CONTACT" -> "SOS unable to contact": a stored reason/outcome code as words. */
export function humaniseCode(code: string | null | undefined): string {
  const raw = (code ?? '').trim();
  if (!raw) return '';
  // A configured reason code has a label staff already know: use it.
  const known = REASON_LABEL_BY_CODE.get(raw.toUpperCase());
  if (known) return known;
  if (!/^[A-Z0-9_]+$/.test(raw)) return raw;
  const words = raw.toLowerCase().split('_').filter(Boolean);
  const keepUpper = new Set(['sos', 'nfc', 'gp', 'su', 'ecm', 'gps']);
  return words
    .map((w, i) => (keepUpper.has(w) ? w.toUpperCase() : i === 0 ? w.charAt(0).toUpperCase() + w.slice(1) : w))
    .join(' ');
}

export function ecmNotificationKind(kind: string): string {
  return `ecm.${kind.toLowerCase()}`;
}

export const VISIT_LATE_START_KIND = 'visit.late_start';
export const VISIT_RESET_KIND = 'visit.reset';
export const SAFEGUARDING_MISSED_VISIT_KIND = 'safeguarding.missed_visit';

const SAFETY_CRITICAL_ECM = new Set([
  'POTENTIAL_MISSED',
  'CONFIRMED_MISSED',
  'VERY_LATE_ARRIVAL',
  'LEFT_VISIT_AREA',
  'CARER_SOS',
  'OUTSIDE_AREA_CHECK_IN_REQUEST',
  'UNABLE_TO_START',
  'WELFARE_ON_ARRIVAL',
  'NFC_TAG_MISMATCH',
]);

const URGENT_ECM = new Set([
  'CARER_SOS',
  'WELFARE_ON_ARRIVAL',
  'LEFT_VISIT_AREA',
  'UNABLE_TO_START',
  'OUTSIDE_AREA_CHECK_IN_REQUEST',
  'NFC_TAG_MISMATCH',
]);

const ECM_DESCRIPTION: Readonly<Record<string, string>> = {
  LATE_ARRIVAL: 'The carer checked in after the planned start.',
  VERY_LATE_ARRIVAL: 'The carer checked in well after the planned start.',
  EARLY_ARRIVAL: 'The carer checked in well before the planned start.',
  EARLY_DEPARTURE: 'The carer checked out before the planned end.',
  SHORT_VISIT: 'The visit was much shorter than planned.',
  LONG_VISIT: 'The visit was much longer than planned.',
  EXCESSIVE_OVERRUN: 'The visit ran far beyond its planned length.',
  POTENTIAL_MISSED: 'Nobody has checked in and the visit window is closing.',
  CONFIRMED_MISSED: 'The visit was confirmed as missed.',
  MISSING_CHECKOUT: 'The carer checked in but never checked out.',
  OUTSIDE_GEOFENCE: 'The carer checked in or out away from the client’s home.',
  LEFT_VISIT_AREA: 'The carer moved away from the client’s home during a visit.',
  MANUAL_ATTENDANCE: 'Someone in the office recorded the check-in or check-out for the carer. The person who recorded it is not alerted.',
  MOCK_LOCATION: 'The carer’s phone reported a faked location.',
  CARER_SOS: 'A carer pressed SOS in the app.',
  OUTSIDE_AREA_CHECK_IN_REQUEST: 'The carer asks to check in from outside the visit area.',
  UNABLE_TO_START: 'The carer can’t start the visit.',
  NFC_TAG_MISMATCH: 'The carer scanned a tag that isn’t this client’s.',
  WELFARE_ON_ARRIVAL: 'The carer reported a welfare concern on arrival.',
  OTHER: 'Any other visit exception.',
};

export const NOTIFICATION_KINDS: readonly NotificationKindDef[] = [
  {
    key: VISIT_LATE_START_KIND,
    label: 'Late visit not started',
    group: 'Visits',
    description: 'A visit is past its start time and nobody has checked in. Resolved when someone checks in.',
    safetyCritical: true,
    defaultEnabled: true,
  },
  ...Object.keys(ECM_KIND_LABEL).map<NotificationKindDef>((k) => ({
    key: ecmNotificationKind(k),
    label: ECM_KIND_LABEL[k],
    group: URGENT_ECM.has(k) ? 'Urgent' : 'Visits',
    description: ECM_DESCRIPTION[k] ?? '',
    safetyCritical: SAFETY_CRITICAL_ECM.has(k),
    defaultEnabled: true,
  })),
  {
    key: SAFEGUARDING_MISSED_VISIT_KIND,
    label: 'Safeguarding decision needed for a missed visit',
    group: 'Safeguarding',
    description: 'A visit landed on the missed-visit review list. Resolved when the decision is recorded or the visit turns out to have happened.',
    safetyCritical: true,
    defaultEnabled: true,
  },
  {
    key: 'calloff.request',
    label: 'Call-off requested',
    group: 'Approvals',
    description: 'Someone asked to call off a visit. Resolved for every manager when it is approved, rejected or deleted.',
    safetyCritical: false,
    defaultEnabled: true,
  },
  {
    key: 'carer.signup_review',
    label: 'New carer sign-up to approve',
    group: 'Approvals',
    description: 'A carer signed up in the Care app. Resolved for every reviewer once one of them decides.',
    safetyCritical: false,
    defaultEnabled: true,
  },
  {
    key: 'carer.deletion_review',
    label: 'Carer account delete request',
    group: 'Approvals',
    description: 'A carer asked to delete their Care app account. Resolved once it is decided.',
    safetyCritical: false,
    defaultEnabled: true,
  },
  {
    key: 'ia.review',
    label: 'Initial assessment needs manager review',
    group: 'Approvals',
    description: 'A submitted initial assessment needs a manager. Resolved when it is reviewed. The person who submitted it is not alerted.',
    safetyCritical: false,
    defaultEnabled: true,
  },
  {
    key: VISIT_RESET_KIND,
    label: 'Visit reset to planned',
    group: 'Visits',
    description: 'Someone reset a delivered visit to planned. The person who reset it is not alerted.',
    safetyCritical: false,
    defaultEnabled: true,
  },
];

const BY_KEY = new Map(NOTIFICATION_KINDS.map((k) => [k.key, k]));

export function notificationKindDef(key: string | null | undefined): NotificationKindDef | null {
  return key ? BY_KEY.get(key) ?? null : null;
}
