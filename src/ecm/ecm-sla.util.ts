import { EcmCriticality } from '@prisma/client';

/**
 * SLA defaults by criticality (BE1.29). These are the defaults of the
 * ALERT_RESPONSE_MINUTES_* / ALERT_ESCALATION_MINUTES_* care policies (A10 / D19).
 */
export type EcmSlaTargets = {
  /** Minutes to first acknowledge / action. */
  responseTargetMinutes: number;
  /** Minutes until escalation deadline from detection. */
  escalationMinutes: number;
};

export const ECM_SLA_BY_CRITICALITY: Record<EcmCriticality, EcmSlaTargets> &
  Record<string, EcmSlaTargets | undefined> = {
  STANDARD: { responseTargetMinutes: 10, escalationMinutes: 20 },
  PRIORITY: { responseTargetMinutes: 5, escalationMinutes: 10 },
  TIME_CRITICAL: { responseTargetMinutes: 0, escalationMinutes: 0 },
};

/** What resolveSlaTargets needs (CarePolicyService); kept structural to avoid a module cycle. */
export type EcmSlaTargetSource = {
  alertSlaTargets(
    criticality: string | null | undefined,
    scope?: { scheduledJobId?: string | null; serviceUserId?: string | null },
  ): Promise<EcmSlaTargets>;
};

/**
 * A10 / D19: the organisation's (or branch's) response targets for a new alert. Falls back to the
 * catalogue defaults when settings are not available (unit tests, settings unreadable).
 */
export async function resolveSlaTargets(
  source: EcmSlaTargetSource | null | undefined,
  criticality: string | null | undefined,
  scope: { scheduledJobId?: string | null; serviceUserId?: string | null } = {},
): Promise<EcmSlaTargets> {
  if (!source) return slaTargetsForCriticality(criticality);
  try {
    return await source.alertSlaTargets(criticality, scope);
  } catch {
    return slaTargetsForCriticality(criticality);
  }
}

/** The catalogue defaults (also the HANDLED fallback). New alerts use resolveSlaTargets. */
export function slaTargetsForCriticality(
  criticality: string | null | undefined,
): EcmSlaTargets {
  return (
    ECM_SLA_BY_CRITICALITY[criticality ?? 'STANDARD'] ??
    ECM_SLA_BY_CRITICALITY.STANDARD
  );
}
