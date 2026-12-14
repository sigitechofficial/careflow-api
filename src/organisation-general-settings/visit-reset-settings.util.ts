/**
 * JRY-183: organisation settings that govern "Reset to planned" on one visit (Settings > General > Dom Care).
 * Kept apart from the reset itself so the settings service and the reset share one reading.
 */

/** Reset one visit to planned (the earlier delivery is kept, marked superseded) while the setting allows it. */
export const VISIT_RESET_PERMISSION = 'scheduling.visit.reset';
/** The manager override: reset with an override reason past the setting, the window or an open SOS / welfare alert. */
export const VISIT_RESET_OVERRIDE_PERMISSION = 'scheduling.visit.reset.override';
/** Only people who can edit General settings may change the visit reset settings. */
export const VISIT_RESET_SETTINGS_PERMISSION = 'settings.general.update';

/** Minimum length of the reset reason and of the override reason (same as rota reset, RP-90). */
export const VISIT_RESET_REASON_MIN_LENGTH = 20;

/**
 * Default window: a visit whose planned start is more than 72 hours ago needs the override. Carer-app
 * mistakes (clocked into the wrong visit, completed by mistake) are found on the day or after a weekend;
 * older visits have usually reached pay review and their correction is a manager's decision.
 */
export const VISIT_RESET_WINDOW_HOURS_DEFAULT = 72;
/** At most 30 days. */
export const VISIT_RESET_WINDOW_HOURS_MAX = 720;

export type VisitResetPolicy = {
  /** Settings > Dom Care "Allow visit reset". On by default. */
  enabled: boolean;
  /** A visit whose planned start is more than this many hours ago needs the manager override. */
  windowHours: number;
};

export function clampVisitResetWindowHours(value: number | null | undefined): number {
  if (value == null || !Number.isFinite(value)) return VISIT_RESET_WINDOW_HOURS_DEFAULT;
  return Math.min(VISIT_RESET_WINDOW_HOURS_MAX, Math.max(1, Math.trunc(value)));
}

export function visitResetPolicyFromRow(
  row: { domVisitResetEnabled?: boolean | null; domVisitResetWindowHours?: number | null } | null | undefined,
): VisitResetPolicy {
  return {
    // A row never saved keeps the column default (on).
    enabled: row?.domVisitResetEnabled !== false,
    windowHours: clampVisitResetWindowHours(row?.domVisitResetWindowHours),
  };
}

/** RP-94: void a visit's consent-to-care record (kept with who, when and why) so consent is recorded again. */
export const VISIT_CONSENT_VOID_PERMISSION = 'scheduling.visit.consent.void';

/** Blocks a manager may pass with an override reason when correcting a visit's delivery (reset, task reset, consent void). */
export type VisitCorrectionBlockCode = 'SETTING_OFF' | 'OUTSIDE_WINDOW';

/**
 * RP-93 / RP-94: the Settings > General > Dom Care switch and window apply to every correction of a visit's
 * delivery, not only the whole-visit reset. `what` names the action for the message ("This task reset").
 */
export function visitCorrectionBlocks(
  policy: VisitResetPolicy,
  plannedStart: Date,
  now: Date,
  what: string,
): Array<{ code: VisitCorrectionBlockCode; label: string }> {
  const blocks: Array<{ code: VisitCorrectionBlockCode; label: string }> = [];
  if (!policy.enabled) {
    blocks.push({ code: 'SETTING_OFF', label: `Visit corrections are turned off in Settings › General › Dom Care (Allow visit reset). ${what} needs a manager override.` });
  }
  const hours = (now.getTime() - plannedStart.getTime()) / 3_600_000;
  if (hours > policy.windowHours) {
    blocks.push({
      code: 'OUTSIDE_WINDOW',
      label: `The visit was planned to start ${Math.floor(hours)} hours ago, more than the ${policy.windowHours} hours allowed in Settings › General › Dom Care. ${what} needs a manager override.`,
    });
  }
  return blocks;
}
