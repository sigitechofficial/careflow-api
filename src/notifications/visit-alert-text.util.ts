/**
 * The words of every office alert about a visit (bell, toast, and the email/SMS channel lines).
 *
 * One rule for all of them:
 * - Title: the event and the client, once: "Potential missed visit — Margaret Okafor-Test".
 * - Body: what the title does not say: who (carers), when (date and planned window, in the
 *   organisation's timezone and date format) and the visit reference staff see in the carer app.
 *   The body never repeats the event or the client's name, and never shows the internal slot name
 *   ("Q2 — Margaret"), enum codes or ids.
 * - Times are absolute ("no check-in by 13:20"), so the text never goes stale.
 */
import type { NotificationDisplay } from '../common/utils/notification-display.util';
import { formatNotificationDate, formatNotificationTime } from '../common/utils/notification-display.util';
import { dayKeyInTimeZone } from '../common/utils/operational-day.util';
import { ecmKindLabel } from './notification-kinds';

export type VisitAlertVisit = {
  scheduledJobId: string;
  /** "Margaret Okafor-Test", or "Winifred AgentD-Test (Winnie)" when the preferred name differs. */
  clientName: string;
  plannedStart: Date;
  plannedEnd: Date | null;
  /** Allocated carers (lead first). Empty = nobody allocated. */
  carerNames: string[];
  /** VIS-L00-20261207-0005, the same reference the carer app shows. */
  visitRef: string | null;
};

/** "Margaret Okafor-Test"; "Winifred AgentD-Test (Winnie)" when the preferred name differs from the first name. */
export function clientDisplayName(su: {
  firstName: string | null;
  lastName: string | null;
  preferredName: string | null;
} | null | undefined): string {
  if (!su) return 'Unknown client';
  const full = [su.firstName, su.lastName].filter(Boolean).join(' ').trim();
  const preferred = su.preferredName?.trim();
  if (!full) return preferred || 'Unknown client';
  if (preferred && preferred.toLowerCase() !== (su.firstName ?? '').trim().toLowerCase()) {
    return `${full} (${preferred})`;
  }
  return full;
}

/** "07/12/2026, 13:00–14:00" (org timezone and date format). */
export function visitWhen(visit: Pick<VisitAlertVisit, 'plannedStart' | 'plannedEnd'>, display: NotificationDisplay): string {
  const day = formatNotificationDate(visit.plannedStart, display);
  const start = formatNotificationTime(visit.plannedStart, display);
  const end = visit.plannedEnd ? formatNotificationTime(visit.plannedEnd, display) : null;
  return `${day}, ${end ? `${start}–${end}` : start}`;
}

/** "Carer: Amina Yusuf" / "Carers: Amina Yusuf & Liam Walsh" / "No carer allocated". */
export function carersText(names: string[]): string {
  const list = [...new Set(names.map((n) => n.trim()).filter(Boolean))];
  if (!list.length) return 'No carer allocated';
  return `${list.length === 1 ? 'Carer' : 'Carers'}: ${list.join(' & ')}`;
}

/** Opens the visit in Live monitoring › Exceptions on the visit's own day (not "today"). */
export function visitAlertHref(visit: Pick<VisitAlertVisit, 'scheduledJobId' | 'plannedStart'>, display: NotificationDisplay): string {
  const day = dayKeyInTimeZone(visit.plannedStart, display.timeZone);
  const params = new URLSearchParams({ tab: 'exceptions', period: 'custom', from: day, to: day, jobId: visit.scheduledJobId });
  return `/ecm/live?${params.toString()}`;
}

function withRef(text: string, visit: VisitAlertVisit): string {
  return visit.visitRef ? `${text} Visit ${visit.visitRef}.` : text;
}

/** "Potential missed visit — Margaret Okafor-Test" */
export function visitAlertTitle(eventLabel: string, visit: Pick<VisitAlertVisit, 'clientName'>, test = false): string {
  return `${test ? '[TEST] ' : ''}${eventLabel} — ${visit.clientName}`;
}

/** Late start: nobody has checked in by the threshold. */
export function lateStartBody(visit: VisitAlertVisit, display: NotificationDisplay, alertAt: Date): string {
  return withRef(
    `No check-in by ${formatNotificationTime(alertAt, display)}. Planned ${visitWhen(visit, display)}. ${carersText(visit.carerNames)}.`,
    visit,
  );
}

/** OB-V5 (run 20): the visit is due and nobody is allocated, so no carer is "late". */
export function noCarerBody(visit: VisitAlertVisit, display: NotificationDisplay): string {
  return withRef(`No carer is allocated. Planned ${visitWhen(visit, display)}. Allocate a carer or cancel the visit.`, visit);
}

/** Safeguarding: the visit is on the missed-visit review list and needs a decision. */
export function safeguardingMissedBody(
  visit: VisitAlertVisit,
  display: NotificationDisplay,
  source: 'NOT_ALLOCATED' | 'NOT_CHECKED_IN' | 'ECM_CONFIRMED' | 'MARKED_MISSED' | string,
): string {
  if (source === 'NOT_ALLOCATED') {
    return withRef(
      `No carer was allocated, so the visit was not covered. Planned ${visitWhen(visit, display)}. Check the person is safe and decide whether to raise a safeguarding concern.`,
      visit,
    );
  }
  const what =
    source === 'NOT_CHECKED_IN'
      ? 'The planned time has passed with no check-in.'
      : source === 'ECM_CONFIRMED'
        ? 'The visit was confirmed missed.'
        : 'The visit was marked missed.';
  return withRef(
    `${what} Planned ${visitWhen(visit, display)}. ${carersText(visit.carerNames)}. Decide whether to raise a safeguarding concern.`,
    visit,
  );
}

/** Safeguarding title: says "missed" only when it is missed. */
export function safeguardingMissedTitle(visit: VisitAlertVisit, source: string): string {
  const event =
    source === 'NOT_ALLOCATED'
      ? 'Visit not covered: safeguarding decision needed'
      : source === 'NOT_CHECKED_IN'
        ? 'Visit not checked in: safeguarding decision needed'
        : 'Missed visit: safeguarding decision needed';
  return visitAlertTitle(event, visit);
}

export type EcmAlertBodyInput = {
  kind: string;
  visit: VisitAlertVisit;
  display: NotificationDisplay;
  /** The carer the event is about (SOS, outside-area, unable to start…); else the allocated carers. */
  carerName?: string | null;
  startVarianceMinutes?: number | null;
  actualDurationMinutes?: number | null;
  plannedDurationMinutes?: number | null;
  /** Unable-to-start / welfare reason label. */
  reasonLabel?: string | null;
  /** Free text from the carer (SOS message, outside-area note). */
  carerNote?: string | null;
  /** Confirmed-missed reason. */
  detail?: string | null;
  /** Who in the office recorded a manual check-in/out. */
  recordedByName?: string | null;
};

/** ECM exception alert title: "<label> — <client>". Never the raw kind. */
export function ecmAlertTitle(kind: string, visit: VisitAlertVisit, test = false): string {
  return visitAlertTitle(ecmKindLabel(kind), visit, test);
}

/**
 * ECM exception alert body: the specifics, then when, then who. Never restates the title.
 * e.g. "Amina Yusuf checked in 25 min late. Planned 07/12/2026, 13:00–14:00. Visit VIS-L00-20261207-0005."
 */
export function ecmAlertBody(input: EcmAlertBodyInput): string {
  const { visit, display } = input;
  const carer = input.carerName?.trim() || null;
  const who = carer ?? 'The carer';
  const planned = `Planned ${visitWhen(visit, display)}.`;
  const carers = `${carersText(carer ? [carer] : visit.carerNames)}.`;
  const note = input.carerNote?.trim() || null;
  const reason = input.reasonLabel?.trim() || null;
  const start = input.startVarianceMinutes;
  const actual = input.actualDurationMinutes;
  const plannedMin = input.plannedDurationMinutes;

  let text: string;
  switch (input.kind) {
    case 'LATE_ARRIVAL':
    case 'VERY_LATE_ARRIVAL':
      text = `${who} checked in ${start != null && start > 0 ? `${start} min ` : ''}late. ${planned}`;
      break;
    case 'EARLY_ARRIVAL':
      text = `${who} checked in ${start != null && start < 0 ? `${Math.abs(start)} min ` : ''}early. ${planned}`;
      break;
    case 'SHORT_VISIT':
    case 'LONG_VISIT':
    case 'EXCESSIVE_OVERRUN':
      text =
        actual != null && plannedMin != null
          ? `${who} stayed ${actual} min of a planned ${plannedMin} min. ${planned}`
          : `${planned} ${carers}`;
      break;
    case 'LEFT_VISIT_AREA':
      text = `${who} left the visit area. Visit actions are locked until the office allows them to continue. ${planned}`;
      break;
    case 'OUTSIDE_AREA_CHECK_IN_REQUEST':
      text = `${who} is outside the visit area and asks to check in manually.${note ? ` Note: "${note}".` : ''} ${planned}`;
      break;
    case 'CARER_SOS':
      text = `Raised by ${who}.${note ? ` Message: "${note}".` : ''} ${planned}`;
      break;
    case 'UNABLE_TO_START':
      text = `${who} could not start the visit${reason ? `: ${reason}` : ''}. ${planned}`;
      break;
    case 'NFC_TAG_MISMATCH':
      text = `${who} scanned an NFC tag that is not registered to this client. ${planned}`;
      break;
    case 'WELFARE_ON_ARRIVAL':
      text = `${who} reported a concern on arrival${reason ? `: ${reason}` : ''}. ${planned}`;
      break;
    case 'POTENTIAL_MISSED':
      text = `No check-in yet. ${planned} ${carers}`;
      break;
    case 'CONFIRMED_MISSED':
      text = `${planned} ${carers}${input.detail?.trim() ? ` Reason: ${input.detail.trim()}.` : ''}`;
      break;
    case 'MISSING_CHECKOUT':
      text = `${who} checked in but has not checked out. ${planned}`;
      break;
    case 'MANUAL_ATTENDANCE':
      text = `${input.recordedByName?.trim() || 'Someone in the office'} recorded the attendance for ${who}. ${planned}`;
      break;
    case 'MOCK_LOCATION':
      text = `${who}'s phone reported a faked location. ${planned}`;
      break;
    case 'OUTSIDE_GEOFENCE':
      text = `${who} checked in or out away from the client's home. ${planned}`;
      break;
    default:
      text = `${planned} ${carers}`;
  }
  return withRef(text.trim(), visit);
}
