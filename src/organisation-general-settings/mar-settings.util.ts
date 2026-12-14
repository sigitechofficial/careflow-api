/** eMAR dose-recording rules (Settings › General › Dom Care › Medication recording), JRY-79. */
export const MAR_DOSE_WINDOW_MODES = ['OFF', 'REASON', 'BLOCK'] as const;
export type MarDoseWindowMode = (typeof MAR_DOSE_WINDOW_MODES)[number];

export type MarSettings = {
  /** A carer must be clocked in to the visit before recording a dose. */
  requireCheckIn: boolean;
  /** Outside the dose window: OFF nothing, REASON reason + office alert, BLOCK refused. */
  windowMode: MarDoseWindowMode;
  /** Window either side of the due time for a dose that is not time-critical. */
  windowMinutes: number;
};

export const DEFAULT_MAR_SETTINGS: MarSettings = {
  requireCheckIn: true,
  windowMode: 'REASON',
  windowMinutes: 60,
};

export const MAR_SETTINGS_SELECT = {
  marRequireCheckIn: true,
  marDoseWindowMode: true,
  marDoseWindowMinutes: true,
} as const;

export function parseMarSettings(
  row:
    | { marRequireCheckIn?: boolean | null; marDoseWindowMode?: string | null; marDoseWindowMinutes?: number | null }
    | null
    | undefined,
): MarSettings {
  const mode = (MAR_DOSE_WINDOW_MODES as readonly string[]).includes(row?.marDoseWindowMode ?? '')
    ? (row!.marDoseWindowMode as MarDoseWindowMode)
    : DEFAULT_MAR_SETTINGS.windowMode;
  const minutes = row?.marDoseWindowMinutes;
  return {
    requireCheckIn: row?.marRequireCheckIn ?? DEFAULT_MAR_SETTINGS.requireCheckIn,
    windowMode: mode,
    windowMinutes:
      typeof minutes === 'number' && minutes >= 5 && minutes <= 720 ? minutes : DEFAULT_MAR_SETTINGS.windowMinutes,
  };
}

/**
 * Whether a dose recorded `minutesFromDue` from its due time is outside its window. A
 * time-critical medicine uses its own tolerance (default 30); others use the organisation window.
 * Time-critical is the medicine's flag OR its pack's admin rules (the same rule the MAR row, the
 * timeline and the blister pack use: medicineIsTimeSensitive).
 */
export function marDoseOutsideWindow(input: {
  minutesFromDue: number;
  timeCritical: boolean;
  medicineToleranceMinutes: number | null | undefined;
  /** The medicine pack's admin rules (`timeCritical`, `timeToleranceMinutes`). */
  adminRules?: unknown;
  settings: MarSettings;
}): { outside: boolean; toleranceMinutes: number } {
  const timeCritical = medicineIsTimeSensitive({ timeCritical: input.timeCritical, adminRules: input.adminRules });
  const toleranceMinutes = timeCritical
    ? Math.max(
        1,
        medicineToleranceMinutes({
          timeCritical: input.timeCritical,
          timeToleranceMinutes: input.medicineToleranceMinutes ?? null,
          adminRules: input.adminRules,
        }),
      )
    : input.settings.windowMinutes;
  return { outside: Math.abs(input.minutesFromDue) > toleranceMinutes, toleranceMinutes };
}import { medicineIsTimeSensitive, medicineToleranceMinutes } from '../scheduling/time-sensitive-visit.util';

/**
 * MD11 (run 25): the one way the MAR row (read) and the dose write (save) get a medicine's window.
 * Every field is required on purpose: a medicine query that leaves `timeToleranceMinutes` out no
 * longer compiles, instead of silently falling back to 30 minutes.
 */
export function marDoseWindowForMedicine(
  medicine: {
    timeCritical: boolean | null;
    timeToleranceMinutes: number | null;
    /** Optional: PRN queries skip it (a PRN dose has no window). */
    medicationPack?: { adminRules: unknown } | null;
  },
  minutesFromDue: number,
  settings: MarSettings,
): { outside: boolean; toleranceMinutes: number } {
  return marDoseOutsideWindow({
    minutesFromDue,
    timeCritical: Boolean(medicine.timeCritical),
    medicineToleranceMinutes: medicine.timeToleranceMinutes,
    adminRules: medicine.medicationPack?.adminRules,
    settings,
  });
}
