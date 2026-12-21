import { doseDueAt } from './medication-dose-timing.util';
import { formatHm } from '../medication-charts/medication-chart-rounds.util';
import {
  marDoseWindowForMedicine,
  type MarSettings,
} from '../organisation-general-settings/mar-settings.util';
import { MAR_DUE_SELECT, marDue } from './mar-due-time.util';

/** Columns a given dose needs so its timing can be worked out (one select for every reader). */
export const GIVEN_DOSE_TIMING_SELECT = {
  ...MAR_DUE_SELECT,
  isPrn: true,
  actualDateTime: true,
  minutesFromDue: true,
  medication: {
    select: {
      timeCritical: true,
      timeToleranceMinutes: true,
      medicationPack: { select: { adminRules: true } },
    },
  },
} as const;

export type GivenDoseForTiming = {
  isPrn: boolean;
  scheduledDateTime: Date | null;
  actualDateTime: Date | null;
  minutesFromDue: number | null;
  dueDate?: Date | null;
  dueTime?: string | null;
  schedule: { dueTime: string | null } | null;
  medication: {
    timeCritical: boolean;
    timeToleranceMinutes: number;
    medicationPack: { adminRules: unknown } | null;
  };
};

/** Every given dose falls in exactly one of these, so the dashboard's counts add up. */
export type GivenDoseTiming =
  | 'ON_TIME'
  | 'LATE'
  | 'EARLY'
  /** As-needed medicine: it has no due time. */
  | 'PRN'
  /** A regular medicine with no due time on its schedule (or no time given recorded). */
  | 'NO_DUE_TIME';

/**
 * Minutes between a dose's due time and the time it was given (negative = early), or null when it
 * has no due time. The due time is the medicine's own slot ("08:00"), never the visit start that a
 * record without a slot keeps in `scheduledDateTime`.
 */
export function givenDoseMinutesFromDue(
  dose: GivenDoseForTiming,
  timeZone: string,
): number | null {
  if (dose.isPrn || !dose.actualDateTime) return null;
  if (dose.minutesFromDue != null) return dose.minutesFromDue;
  if (dose.dueDate && dose.dueTime) {
    const at = marDue(dose, timeZone)?.at;
    return at
      ? Math.round((dose.actualDateTime.getTime() - at.getTime()) / 60_000)
      : null;
  }
  const dueHm = dose.schedule?.dueTime ? formatHm(dose.schedule.dueTime) : null;
  if (!dueHm || !dose.scheduledDateTime) return null;
  const dueAt = doseDueAt(dose.scheduledDateTime, dueHm, timeZone);
  if (!dueAt) return null;
  return Math.round((dose.actualDateTime.getTime() - dueAt.getTime()) / 60_000);
}

/**
 * M-1: the one rule for "on time", shared by the medication dashboard and the Late doses report.
 * The window is the one carers are held to: Settings › General › Dom Care › Medication recording
 * ("may be given within N minutes of its due time"), or the medicine's own tolerance when it is
 * time-critical.
 */
export function classifyGivenDose(
  dose: GivenDoseForTiming,
  settings: MarSettings,
  timeZone: string,
): {
  timing: GivenDoseTiming;
  minutesFromDue: number | null;
  toleranceMinutes: number | null;
} {
  if (dose.isPrn)
    return { timing: 'PRN', minutesFromDue: null, toleranceMinutes: null };
  const minutesFromDue = givenDoseMinutesFromDue(dose, timeZone);
  if (minutesFromDue == null) {
    return {
      timing: 'NO_DUE_TIME',
      minutesFromDue: null,
      toleranceMinutes: null,
    };
  }
  const { outside, toleranceMinutes } = marDoseWindowForMedicine(
    dose.medication,
    minutesFromDue,
    settings,
  );
  const timing = !outside ? 'ON_TIME' : minutesFromDue > 0 ? 'LATE' : 'EARLY';
  return { timing, minutesFromDue, toleranceMinutes };
}
