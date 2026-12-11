/**
 * D6: which office alerts are "urgent" for delivery outside CareFlow (immediate email, a text to the
 * on-call person, SOS escalation). Everything else is "operational": the bell, plus the daily digest.
 *
 * This is narrower than the in-app popup kinds (ecm-urgent-alert.util.ts): a carer waiting for a
 * manual check-in needs the office's screen at once, but not an email or a text to someone off duty.
 */
export const URGENT_UNABLE_TO_START_REASONS = [
  'NO_ANSWER',
  'UNSAFE_SITUATION',
  'CLIENT_DECEASED',
] as const;

export type OfficeAlertTier = 'URGENT' | 'OPERATIONAL';

export function officeAlertTier(
  kind: string,
  context: Record<string, unknown>,
  /** A care alert routed "Urgent" by its ALERT_ROUTING_<kind> policy (refusals, leaving checks, observations). */
  careRouteUrgent?: boolean,
): OfficeAlertTier {
  if (careRouteUrgent) return 'URGENT';
  if (kind === 'CARER_SOS') return 'URGENT';
  if (kind === 'WELFARE_ON_ARRIVAL') {
    return context.welfareTone === 'bad' || context.personSeen === false
      ? 'URGENT'
      : 'OPERATIONAL';
  }
  if (kind === 'UNABLE_TO_START') {
    return (URGENT_UNABLE_TO_START_REASONS as readonly string[]).includes(
      typeof context.reasonCode === 'string' ? context.reasonCode : '',
    )
      ? 'URGENT'
      : 'OPERATIONAL';
  }
  return 'OPERATIONAL';
}
