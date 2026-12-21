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

export type NotificationKindGroup = 'Visits' | 'Urgent' | 'Safeguarding' | 'Approvals' | 'People' | 'Care records';

export type NotificationKindDef = {
  key: string;
  label: string;
  group: NotificationKindGroup;
  description: string;
  /** Switching it off needs a Manager+ user and a reason. */
  safetyCritical: boolean;
  /** On unless the organisation turns it off. */
  defaultEnabled: boolean;
  /**
   * Channels besides the bell this kind can use. Email follows the organisation's visit-alert email
   * setting (each user can opt out); texts are opt-in per user.
   */
  channels?: Array<'EMAIL' | 'TEXT'>;
  /** Numbers the organisation can set for this kind (Settings › Alerts), e.g. how many hours before. */
  params?: Array<{ key: string; label: string; min: number; max: number; default: number }>;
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

/** learning.<event>, e.g. learning.due_soon. */
export function learningKind(eventType: string): string {
  return `learning.${eventType.toLowerCase()}`;
}

export function ecmNotificationKind(kind: string): string {
  return `ecm.${kind.toLowerCase()}`;
}

export const VISIT_LATE_START_KIND = 'visit.late_start';
export const VISIT_RESET_KIND = 'visit.reset';
export const SAFEGUARDING_MISSED_VISIT_KIND = 'safeguarding.missed_visit';
export const SCHEDULE_ALLOCATION_CONFIRMATION_KIND = 'schedule.allocation_confirmation';
export const SCHEDULE_ROTA_IMPACT_KIND = 'schedule.rota_impact';
export const VISIT_UNALLOCATED_KIND = 'visit.unallocated';
export const INCIDENT_ACTION_OVERDUE_KIND = 'incident.action_overdue';
/** A staff document is waiting for someone to approve it. */
export const STAFF_DOCUMENT_REVIEW_KIND = 'employee.document_review';
export const SERVICE_USERS_ARCHIVED_KIND = 'service_user.archived';
export const SERVICE_USER_RECORD_REVIEW_KIND = 'service_user.record_review';
export const CQC_DEADLINE_KIND = 'cqc.deadline';
/** OC-1: out-of-office hours coming up with no first-line on-call cover. */
export const ON_CALL_COVER_GAP_KIND = 'on_call.cover_gap';
export const MEDICATION_DOSE_NO_VISIT_KIND = 'medication.dose_no_visit';
/** B2: an enquiry's assessment visit was booked (or changed) with this user as the assessor. */
export const ASSESSMENT_BOOKED_KIND = 'crm.assessment_booked';

/**
 * A number the organisation set for a kind (NotificationKindSetting.config), within the kind's
 * limits; the kind's default when not set.
 */
export async function kindConfigNumber(
  prisma: { notificationKindSetting: { findUnique(args: { where: { kind: string } }): Promise<{ config: unknown } | null> } },
  kind: string,
  key: string,
  fallback: number,
): Promise<number> {
  const def = notificationKindDef(kind)?.params?.find((p) => p.key === key);
  const row = await prisma.notificationKindSetting.findUnique({ where: { kind } });
  const raw = row?.config && typeof row.config === 'object' ? (row.config as Record<string, unknown>)[key] : undefined;
  const value = typeof raw === 'number' && Number.isFinite(raw) ? raw : (def?.default ?? fallback);
  return def ? Math.min(def.max, Math.max(def.min, value)) : value;
}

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
    channels: ['EMAIL', 'TEXT'],
  },
  ...Object.keys(ECM_KIND_LABEL).map<NotificationKindDef>((k) => ({
    key: ecmNotificationKind(k),
    label: ECM_KIND_LABEL[k],
    group: URGENT_ECM.has(k) ? 'Urgent' : 'Visits',
    description: ECM_DESCRIPTION[k] ?? '',
    safetyCritical: SAFETY_CRITICAL_ECM.has(k),
    defaultEnabled: true,
    channels: ['EMAIL', 'TEXT'],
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
    key: VISIT_UNALLOCATED_KIND,
    label: 'Visit has no carer',
    group: 'Visits',
    description: 'A visit is coming up with nobody allocated, so it can be covered before it becomes a missed visit. Resolved when a carer is allocated or the visit is cancelled.',
    safetyCritical: true,
    defaultEnabled: true,
    channels: ['EMAIL', 'TEXT'],
    params: [{ key: 'hoursBefore', label: 'Hours before the visit', min: 1, max: 168, default: 24 }],
  },
  {
    key: CQC_DEADLINE_KIND,
    label: 'CQC notification due or overdue',
    group: 'Safeguarding',
    description: 'A statutory notification to CQC is coming up to its 24-hour target, or past it, and has not been submitted. Resolved when it is submitted, not required or cancelled.',
    safetyCritical: true,
    defaultEnabled: true,
    params: [{ key: 'hoursBefore', label: 'Hours before the deadline', min: 1, max: 23, default: 6 }],
  },
  {
    key: ON_CALL_COVER_GAP_KIND,
    label: 'No on-call cover',
    group: 'Safeguarding',
    description:
      'Out-of-office hours in the coming days have no first-line on-call shift, so a carer SOS may reach nobody. Sent once for each gap to the Registered Manager and managers of the branch; resolved when a shift covers it. How far ahead and the office hours are set in Care policies › On-call cover.',
    safetyCritical: true,
    defaultEnabled: true,
  },
  {
    key: SCHEDULE_ALLOCATION_CONFIRMATION_KIND,
    label: 'Allocation needs confirmation',
    group: 'Approvals',
    description: 'A carer was put on a visit with warnings and a manager must confirm it. Resolved when it is confirmed, changed or removed.',
    safetyCritical: false,
    defaultEnabled: true,
  },
  {
    key: SCHEDULE_ROTA_IMPACT_KIND,
    label: 'Rota updated by a change',
    group: 'Visits',
    description: 'An absence, leaving date, hours change or visit plan change cancelled or uncovered visits.',
    safetyCritical: false,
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
    key: STAFF_DOCUMENT_REVIEW_KIND,
    label: 'Staff document to approve',
    group: 'Approvals',
    description:
      'A staff document that needs checking was uploaded. Sent to everyone who can approve it for that branch; resolved for all of them once one approves or rejects it.',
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
    key: ASSESSMENT_BOOKED_KIND,
    label: 'Assessment visit booked for you',
    group: 'People',
    description:
      "You were made the assessor for an enquiry's assessment visit, or its time changed. It is also on My tasks.",
    safetyCritical: false,
    defaultEnabled: true,
    channels: ['EMAIL'],
  },
  {
    key: 'ia.review',
    label: 'Initial assessment needs manager review',
    group: 'Approvals',
    description: 'A submitted initial assessment needs a manager. Resolved when it is reviewed. The person who submitted it is not alerted.',
    safetyCritical: false,
    defaultEnabled: true,
  },
  ...([
    ['ASSIGNMENT_CREATED', 'Training assigned to you', 'A course was given to you.'],
    ['DUE_SOON', 'Your training is due soon', 'Once per course, when it enters the due-soon window (Learning settings). Resolved when you finish it.'],
    ['OVERDUE', 'Your training is overdue', 'Once, when a course passes its due date. Replaces "due soon"; resolved when you finish it.'],
    ['CERTIFICATE_EXPIRING', 'Your certificate is expiring', 'Once per certificate. Resolved when it is renewed.'],
    ['CERTIFICATE_EXPIRED', 'Your certificate has expired', 'Once per certificate. Resolved when it is renewed.'],
    ['OVERDUE_MANAGER', 'A carer’s training is overdue', 'To the carer’s training managers. Resolved when the course is finished.'],
    ['CERTIFICATE_EXPIRING_MANAGER', 'A carer’s certificate is expiring', 'To the carer’s training managers. Resolved when renewed.'],
    ['CERTIFICATE_EXPIRED_MANAGER', 'A carer’s certificate has expired', 'To the carer’s training managers. Resolved when renewed.'],
    ['COMPLETED_LATE', 'Training completed late', 'To the carer’s training managers.'],
    ['CARER_LATE_REASON', 'Reason given for overdue training', 'To the carer’s training managers.'],
    ['AWAITING_OUTCOME', 'Training outcome to record', 'A face-to-face course is finished and needs a pass or fail. Resolved when recorded.'],
  ] as const).map<NotificationKindDef>(([e, label, description]) => ({
    key: learningKind(e),
    label,
    group: 'People',
    description,
    safetyCritical: false,
    defaultEnabled: true,
  })),
  {
    key: 'hours.request',
    label: 'Hours request to approve',
    group: 'Approvals',
    description: 'A carer or visit plan goes over the agreed hours and needs an approver. Resolved for every approver when it is decided.',
    safetyCritical: false,
    defaultEnabled: true,
  },
  {
    key: 'hours.decision',
    label: 'Your hours request was decided',
    group: 'Approvals',
    description: 'To the person who asked, when someone else approves or rejects it.',
    safetyCritical: false,
    defaultEnabled: true,
  },
  {
    key: 'hours.auto_approved',
    label: 'Hours requests approved automatically',
    group: 'Approvals',
    description: 'A carer went back within their hours, so their waiting requests were approved.',
    safetyCritical: false,
    defaultEnabled: true,
  },
  {
    key: 'hours.over_care',
    label: 'Over care to review',
    group: 'Approvals',
    description: 'The weekly check found care given over the weekly hours.',
    safetyCritical: false,
    defaultEnabled: true,
  },
  {
    key: 'compliance.reminder',
    label: 'Staff document expiring or expired',
    group: 'People',
    description: 'One current reminder per staff document: each stage replaces the last; resolved when a new expiry date is recorded.',
    safetyCritical: false,
    defaultEnabled: true,
  },
  {
    key: 'supervision.due',
    label: 'Supervision or appraisal due',
    group: 'People',
    description: 'One current reminder per carer and review type; resolved when a session is booked or done.',
    safetyCritical: false,
    defaultEnabled: true,
  },
  {
    key: 'policy.read',
    label: 'Policy to read and acknowledge',
    group: 'People',
    description: 'Each person gets their own; resolved when they acknowledge it, and replaced by a later reminder.',
    safetyCritical: false,
    defaultEnabled: true,
  },
  ...([
    ['survey.response_submitted', 'Survey answers (daily count)', 'One notice per survey per day that keeps its count up to date, not one per answer.'],
    ['survey.unlinked_answers_day', 'Survey answers not linked to anyone', 'Once a day per survey.'],
    ['survey.alert_raised', 'Survey follow-up to handle', 'An answer matched a follow-up rule. Resolved when its outcome is recorded.'],
    ['survey.action_assigned', 'Survey action given to you', 'Resolved when the action is closed or given to someone else.'],
    ['survey.event_due', 'Survey sends to decide', 'People are due a survey after something in their records. Resolved when the task is done.'],
    ['survey.call_list', 'Survey calls to make', 'Resolved when the call list is finished.'],
    ['survey.collect_asked', 'Asked to collect survey answers', 'Resolved when the survey closes.'],
    ['survey.sent_without_portal', 'Survey sent: some people need a call or a visit', 'To whoever scheduled the survey.'],
    ['survey.distribution_failed', 'Survey not sent', 'To whoever scheduled it. Resolved when a later send goes out or the survey closes.'],
    ['survey.closed_at_end_date', 'Survey closed at its end date', 'To whoever made or scheduled it.'],
    ['surveys.closed_at_end_date', 'Several surveys closed at their end date', 'To whoever made or scheduled them.'],
  ] as const).map<NotificationKindDef>(([key, label, description]) => ({
    key,
    label,
    group: 'Care records',
    description,
    safetyCritical: false,
    defaultEnabled: true,
  })),
  {
    key: 'incident.reported',
    label: 'New incident',
    group: 'Care records',
    description: 'To managers who may open it (clearance and branch); confidential incidents never show details.',
    safetyCritical: true,
    defaultEnabled: true,
  },
  {
    key: 'incident.review_flag',
    label: 'Incident flagged for safeguarding or escalation',
    group: 'Safeguarding',
    description: 'A review flagged a safeguarding concern or an escalation.',
    safetyCritical: true,
    defaultEnabled: true,
  },
  {
    key: INCIDENT_ACTION_OVERDUE_KIND,
    label: 'Incident action overdue',
    group: 'Care records',
    description:
      'An action on an open incident is past its due date. To managers who may open the incident. Sent only when "Alert when incident actions are overdue" is Yes (Alerts, above), after the minutes set there. Resolved when the action is done, moved or removed.',
    safetyCritical: false,
    defaultEnabled: true,
  },
  {
    key: SERVICE_USERS_ARCHIVED_KIND,
    label: 'Service users archived',
    group: 'Care records',
    description:
      'People who left care were archived overnight. To the Privacy Officers of the branch, or its Registered Managers and Admins when there is none. Sent only when "Archive people who have left care" (General) and "Internal system message" (Privacy) are Yes in General settings.',
    safetyCritical: false,
    defaultEnabled: true,
  },
  {
    key: SERVICE_USER_RECORD_REVIEW_KIND,
    label: 'Service user records to review',
    group: 'Care records',
    description:
      'People left care the number of days ago set in General settings › Privacy, and their records are due a review. To the same people as above. Sent only when that reminder and "Internal system message" are Yes.',
    safetyCritical: false,
    defaultEnabled: true,
  },
  {
    key: 'service_user.flash_message',
    label: 'Client flash message',
    group: 'Care records',
    description: 'One current notice per client with the message itself; edits update it, clearing resolves it.',
    safetyCritical: false,
    defaultEnabled: true,
  },
  {
    key: 'calendar.added',
    label: 'Appointment added to a client’s calendar',
    group: 'Care records',
    description: 'Once per event, for the people it names; edits update it; cancelling resolves it.',
    safetyCritical: false,
    defaultEnabled: true,
  },
  {
    key: 'calendar.reminder',
    label: 'Appointment reminder',
    group: 'Care records',
    description: 'Sent at the reminder time set on the event; resolved when it starts or is cancelled.',
    safetyCritical: false,
    defaultEnabled: true,
  },
  {
    key: 'platform.cost_anomaly',
    label: 'Hosting cost spike',
    group: 'Approvals',
    description: 'Daily hosting spend jumped well above the 7-day average (platform team).',
    safetyCritical: false,
    defaultEnabled: true,
  },
  ...([
    ['medication.missed', 'Medication missed', 'A dose was recorded as missed.', true],
    ['medication.refused', 'Medication refused', 'The client refused a dose.', true],
    ['medication.not_given', 'Required medication not given', 'A scheduled dose was recorded as not given, held or cancelled (also needs Settings › Alerts › "Required medication not given").', true],
    ['medication.off_window', 'Medication given outside its time window', 'A scheduled dose was given early or late.', true],
    ['medication.prn_over_limit', 'PRN given over its limit', 'An as-needed dose inside the minimum gap or over the daily maximum.', true],
    ['medication.stock_discrepancy', 'Controlled drug stock discrepancy', 'More recorded as given than received; one open alert per medication, kept up to date.', true],
    ['medication.dose_no_visit', 'Medication dose has no visit', 'A regular medicine has dose times no visit covers, so no carer will see them. Checked hourly against the visit plan; resolved when the times are covered, the medicine stops, or the family or the person is recorded as giving them.', true],
    ['medication.controlled_given', 'Controlled drug given', 'A routine controlled-drug dose (also in the CD register). Information only; can be switched off.', false],
  ] as const).map<NotificationKindDef>(([key, label, description, safety]) => ({
    key,
    label,
    group: 'Care records',
    description,
    safetyCritical: safety,
    defaultEnabled: true,
  })),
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
