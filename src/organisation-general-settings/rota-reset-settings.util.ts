/**
 * RP-90: organisation settings that govern "Reset this person's rota" (Settings > General > Dom Care).
 * Kept apart from the reset itself so the settings service and the reset share one reading.
 */

/** Permission that lets a person reset one person's rota while the organisation setting allows it. */
export const ROTA_RESET_PERMISSION = 'scheduling.rota.reset';
/** The manager override: reset with an override reason while the setting is off. */
export const ROTA_RESET_OVERRIDE_PERMISSION = 'scheduling.rota.reset.override';
/** Only people who can edit General settings may change the rota reset settings. */
export const ROTA_RESET_SETTINGS_PERMISSION = 'settings.general.update';

/** Minimum length of the reset reason and of the override reason. */
export const ROTA_RESET_REASON_MIN_LENGTH = 20;

export const ROTA_RESET_NOTICE_HOURS_DEFAULT = 24;
export const ROTA_RESET_NOTICE_HOURS_MAX = 168;

export type RotaResetPolicy = {
  /** Settings > Dom Care "Allow rota reset". Off by default. */
  enabled: boolean;
  /** Visits starting within this many hours from now are always kept. */
  noticeHours: number;
};

export function clampRotaResetNoticeHours(value: number | null | undefined): number {
  if (value == null || !Number.isFinite(value)) return ROTA_RESET_NOTICE_HOURS_DEFAULT;
  return Math.min(ROTA_RESET_NOTICE_HOURS_MAX, Math.max(0, Math.trunc(value)));
}

export function rotaResetPolicyFromRow(
  row: { domRotaResetEnabled?: boolean | null; domRotaResetNoticeHours?: number | null } | null | undefined,
): RotaResetPolicy {
  return {
    enabled: row?.domRotaResetEnabled === true,
    noticeHours: clampRotaResetNoticeHours(row?.domRotaResetNoticeHours),
  };
}
