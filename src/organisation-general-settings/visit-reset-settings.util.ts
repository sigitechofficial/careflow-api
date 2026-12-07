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
