/**
 * The words carers see on their phone for a change to one of their visits (NTF-025).
 *
 * Every sender used to write its own: "Removed from visit" / "Visit removed", "Visit called off" /
 * "Visit cancelled", "Time changed for "Q2 — Margaret"." Now the push hook builds the text from the
 * template and the visit itself, so one change reads the same whoever made it, and names the client
 * and the day and time instead of the internal slot name.
 */
import type { NotificationDisplay } from '../common/utils/notification-display.util';
import { visitWhen } from './visit-alert-text.util';

export type CarerPushTemplate =
  | 'ASSIGNED'
  | 'REMOVED'
  | 'CALLED_OFF'
  | 'CANCELLED'
  | 'TIME_CHANGED'
  | 'DETAILS_CHANGED'
  | 'LEAD_NOW'
  | 'LEAD_CHANGED';

export const CARER_PUSH_TITLE: Record<CarerPushTemplate, string> = {
  ASSIGNED: 'New visit',
  REMOVED: 'Visit removed from your rota',
  CALLED_OFF: 'Visit called off',
  CANCELLED: 'Visit cancelled',
  TIME_CHANGED: 'Visit time changed',
  DETAILS_CHANGED: 'Visit changed',
  LEAD_NOW: 'You are now the lead carer',
  LEAD_CHANGED: 'Lead carer changed',
};

export type CarerPushVisit = {
  clientName: string;
  plannedStart: Date;
  plannedEnd: Date | null;
};

export function carerPushText(
  template: CarerPushTemplate,
  visit: CarerPushVisit,
  display: NotificationDisplay,
  opts: { role?: 'lead' | 'support' | null; leadName?: string | null } = {},
): { title: string; body: string } {
  const when = visitWhen(visit, display);
  switch (template) {
    case 'ASSIGNED': {
      const role = opts.role === 'lead' ? ' You are the lead carer.' : opts.role === 'support' ? ' You are supporting.' : '';
      return { title: 'New visit', body: `${visit.clientName}, ${when}.${role}` };
    }
    case 'REMOVED':
      return { title: 'Visit removed from your rota', body: `${visit.clientName}, ${when}. You no longer need to go.` };
    case 'CALLED_OFF':
      return { title: 'Visit called off', body: `${visit.clientName}, ${when}. You no longer need to go.` };
    case 'CANCELLED':
      return { title: 'Visit cancelled', body: `${visit.clientName}, ${when}. You no longer need to go.` };
    case 'TIME_CHANGED':
      return { title: 'Visit time changed', body: `${visit.clientName} is now ${when}.` };
    case 'DETAILS_CHANGED':
      return { title: 'Visit changed', body: `${visit.clientName}, ${when}: the time or address changed. Open the visit to check.` };
    case 'LEAD_NOW':
      return { title: 'You are now the lead carer', body: `${visit.clientName}, ${when}.` };
    case 'LEAD_CHANGED':
      return {
        title: 'Lead carer changed',
        body: `${opts.leadName?.trim() || 'Another carer'} is now the lead carer for ${visit.clientName}, ${when}.`,
      };
  }
}
