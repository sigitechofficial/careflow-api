import { EcmCriticality } from '@prisma/client';

/**
 * Care events that reach the office through the care-alert pipeline (RC4), and how each
 * is routed by default (D21). The office changes any of these per organisation /
 * branch / client in Settings › Care policies (RC14, `ALERT_ROUTING_<kind>`); these defaults
 * apply wherever nothing is set.
 */
export const CARE_ALERT_KINDS = [
  'OBSERVATION_WARNING',
  'OBSERVATION_CRITICAL',
  'NEWS2_URGENT',
  'NEWS2_EMERGENCY',
  'BODY_MAP_SAFEGUARDING',
  'BODY_MAP_HIGH_RISK',
  'BODY_MAP_PRESSURE_DAMAGE',
  'BOWEL_LOOSE_STOOLS',
  'BOWEL_BLOOD',
  'BOWEL_NOT_OPENED',
  'FLUID_BELOW_TARGET',
  'HANDOVER_URGENT',
  'LEAVING_SAFETY_CONCERN',
  'LEAVING_CHECKS_MISSING',
] as const;

export type CareAlertKind = (typeof CARE_ALERT_KINDS)[number];

/**
 * - URGENT: bell + interruptive office popup + sound; email/SMS when those channels are on.
 * - BELL: bell notification (warning).
 * - DIGEST: recorded on the ECM board / queue, no immediate bell (picked up by the digest).
 * - NONE: not raised.
 */
export type CareAlertTier = 'URGENT' | 'BELL' | 'DIGEST' | 'NONE';

/** What the app tells the carer to do, alongside the office alert. */
export type CarerAction = 'NONE' | 'CALL_OFFICE' | 'CALL_111' | 'CALL_999';

export type CareAlertRoute = {
  tier: CareAlertTier;
  carerAction: CarerAction;
  /** Interruptive popup in the admin (safety, or someone waiting on the office). */
  dialog: boolean;
};

/** D21 defaults. */
export const DEFAULT_CARE_ALERT_ROUTES: Record<CareAlertKind, CareAlertRoute> =
  {
    OBSERVATION_WARNING: { tier: 'DIGEST', carerAction: 'NONE', dialog: false },
    OBSERVATION_CRITICAL: {
      tier: 'URGENT',
      carerAction: 'CALL_OFFICE',
      dialog: true,
    },
    NEWS2_URGENT: { tier: 'URGENT', carerAction: 'CALL_111', dialog: true },
    NEWS2_EMERGENCY: { tier: 'URGENT', carerAction: 'CALL_999', dialog: true },
    BODY_MAP_SAFEGUARDING: {
      tier: 'URGENT',
      carerAction: 'NONE',
      dialog: true,
    },
    BODY_MAP_HIGH_RISK: { tier: 'BELL', carerAction: 'NONE', dialog: false },
    // BM-R3 / D39: new pressure damage is often reportable (Stop the Pressure; may need a referral).
    BODY_MAP_PRESSURE_DAMAGE: { tier: 'URGENT', carerAction: 'NONE', dialog: false },
    // BW1 / FL3 (D41): loose stools, constipation and low intake reach the office's bell; blood is urgent.
    BOWEL_LOOSE_STOOLS: { tier: 'BELL', carerAction: 'NONE', dialog: false },
    BOWEL_BLOOD: { tier: 'URGENT', carerAction: 'CALL_OFFICE', dialog: false },
    BOWEL_NOT_OPENED: { tier: 'BELL', carerAction: 'NONE', dialog: false },
    FLUID_BELOW_TARGET: { tier: 'BELL', carerAction: 'NONE', dialog: false },
    HANDOVER_URGENT: { tier: 'URGENT', carerAction: 'NONE', dialog: false },
    // D13: a "No" on person safe / home secure is urgent.
    LEAVING_SAFETY_CONCERN: {
      tier: 'URGENT',
      carerAction: 'CALL_OFFICE',
      dialog: true,
    },
    // D27: board and digest, not a bell: until the app sends checks, every visit would ring.
    LEAVING_CHECKS_MISSING: {
      tier: 'DIGEST',
      carerAction: 'NONE',
      dialog: false,
    },
  };

/** Response-time target for the office, by tier (feeds the existing ECM SLA timers). */
export function criticalityForTier(tier: CareAlertTier): EcmCriticality {
  if (tier === 'URGENT') return EcmCriticality.TIME_CRITICAL;
  if (tier === 'BELL') return EcmCriticality.PRIORITY;
  return EcmCriticality.STANDARD;
}

export function isCareAlertKind(
  kind: string | null | undefined,
): kind is CareAlertKind {
  return (CARE_ALERT_KINDS as readonly string[]).includes(kind ?? '');
}

/**
 * Where the route for a kind comes from: the care policy service (RC14) in the app,
 * the D21 defaults where that service is not provided (tests).
 */
export interface CareAlertRouteResolver {
  resolve(
    kind: CareAlertKind,
    ctx: { serviceUserId: string; locationId?: string | null },
  ): Promise<CareAlertRoute>;
}

export class DefaultCareAlertRouteResolver implements CareAlertRouteResolver {
  resolve(kind: CareAlertKind): Promise<CareAlertRoute> {
    return Promise.resolve(DEFAULT_CARE_ALERT_ROUTES[kind]);
  }
}
