import { URGENT_UNABLE_TO_START_REASONS } from './office-alert-tier.util';

/** RC1 / D2: alert kinds the office logs follow-up steps on. */
export const FOLLOW_UP_ALERT_KINDS = ['UNABLE_TO_START'] as const;

export function takesFollowUps(kind: string): boolean {
  return (FOLLOW_UP_ALERT_KINDS as readonly string[]).includes(kind);
}

/**
 * Whether the UNABLE_TO_START_FOLLOW_UP_REQUIRED policy asks for a logged step before this alert is
 * resolved. ALL (default), URGENT_REASONS (no answer, unsafe, deceased) or NEVER.
 */
export function followUpRequiredBeforeResolve(
  policy: string,
  reasonCode: string | null | undefined,
): boolean {
  if (policy === 'NEVER') return false;
  if (policy === 'URGENT_REASONS') {
    return (URGENT_UNABLE_TO_START_REASONS as readonly string[]).includes(
      reasonCode ?? '',
    );
  }
  return true;
}

export const FOLLOW_UP_REQUIRED_MESSAGE =
  'Log at least one follow-up step (who you called, what you checked) before resolving this alert.';
