import { MedicationAdministrationStatus, MedicationKind, MedicationRecordStatus, MedicationSchedulePattern } from '@prisma/client';
import { addDaysToOperationalIso, combineOperationalDateAndHm, dayKeyInTimeZone } from '../common/utils/operational-day.util';
import { marDoseWindowForMedicine, type MarSettings } from '../organisation-general-settings/mar-settings.util';
import { dueTimeFallsInHmWindow } from '../service-user-visit-plans/visit-medication-window.util';
import { marDue, type MarDueSource } from './mar-due-time.util';
import { doseBeforeFirstDose, medicationActiveOnDayKey, resolveDoseDayKey, type VisitDueMedication } from './medication-visit-due.util';
import { scheduleAppliesOnDay } from './medication-schedule-applies.util';

/**
 * M-2: MAR completion. Of the doses carers were due to give, how many have an outcome on the MAR.
 *
 * Only what was true at the time is counted, so an old day is never guessed:
 * - a time slot counts from when it was added until it was replaced or removed;
 * - a paused or stopped medicine counts up to when that took effect (and a pause whose date is not on
 *   record leaves the medicine out, and says so);
 * - a dose counts only if a visit that was not cancelled covered it, and only once its window has passed.
 *
 * A dose with nothing recorded, and one recorded as missed, both count against completion. Refused, held and
 * not given are outcomes with a reason, so the record is complete.
 */
export type CompletionSlot = {
  scheduleId: string | null;
  dueTime: string | null;
  daysOfWeek: string[];
  /** Set on a replaced slot: the start date it was saved with. */
  startDate?: Date | null;
  from: Date;
  until: Date | null;
};

export type CompletionMedicine = VisitDueMedication & {
  id: string;
  serviceUserId: string;
  medicationKind: MedicationKind;
  status: MedicationRecordStatus;
  statusEndedAt: Date | null;
  doseCoverageResolution: string | null;
  timeCritical: boolean;
  timeToleranceMinutes: number;
  medicationPack: { adminRules: unknown } | null;
  createdAt: Date;
  deletedAt: Date | null;
  statusChanges: Array<{
    fromStatus: MedicationRecordStatus;
    toStatus: MedicationRecordStatus;
    reasonCode: string | null;
    effectiveAt: Date;
    createdAt: Date;
  }>;
  slots: CompletionSlot[];
};

export type CompletionEvent = MarDueSource & {
  serviceUserMedicationId: string;
  medicationScheduleId: string | null;
  actualDateTime: Date | null;
  status: MedicationAdministrationStatus;
};

export type VisitWindow = { startHm: string; endHm: string };

export type MarCompletionCounts = {
  /** Doses a visit covered whose window has passed. */
  due: number;
  given: number;
  /** Refused, held or not given, with the reason on the MAR. */
  notGiven: number;
  /** Recorded as missed. */
  missed: number;
  /** Nothing on the MAR at all. */
  noRecord: number;
  /** Doses no visit covered, so no carer could record them. */
  notOnVisit: number;
  /** The same, where the office recorded that family or the person gives them. */
  familyOrSelf: number;
};

export type MarCompletionResult = MarCompletionCounts & {
  byPerson: Map<string, MarCompletionCounts>;
  /** Regular medicines with no set time: there is no due dose to count. */
  noSetTime: Set<string>;
  /** Medicines left out because when they were paused or stopped is not on record. */
  unclearStatus: Set<string>;
};

const OUTCOMES = new Set<MedicationAdministrationStatus>([
  MedicationAdministrationStatus.GIVEN,
  MedicationAdministrationStatus.NOT_GIVEN,
  MedicationAdministrationStatus.REFUSED,
  MedicationAdministrationStatus.HELD,
  MedicationAdministrationStatus.MISSED,
]);

export const blankCompletion = (): MarCompletionCounts => ({
  due: 0,
  given: 0,
  notGiven: 0,
  missed: 0,
  noRecord: 0,
  notOnVisit: 0,
  familyOrSelf: 0,
});

/** Share of due doses with an outcome, rounded down so one gap never shows as 100%. */
export function completionPercent(c: Pick<MarCompletionCounts, 'due' | 'given' | 'notGiven'>): number | null {
  return c.due ? Math.floor(((c.given + c.notGiven) / c.due) * 1000) / 10 : null;
}

/** Whether the medicine was being given at `at`; null when the record does not say. */
export function medicineActiveAt(
  med: Pick<CompletionMedicine, 'status' | 'statusEndedAt' | 'statusChanges' | 'createdAt' | 'deletedAt' | 'endDate'>,
  at: Date,
): boolean | null {
  if (at < med.createdAt) return false;
  if (med.deletedAt && at >= med.deletedAt) return false;
  const changes = [...med.statusChanges].sort(
    (a, b) => a.effectiveAt.getTime() - b.effectiveAt.getTime() || a.createdAt.getTime() - b.createdAt.getTime(),
  );
  const upTo = changes.filter((c) => c.effectiveAt <= at);
  if (changes.length && upTo.length < changes.length) {
    const status = upTo.length ? upTo[upTo.length - 1].toStatus : changes[0].fromStatus;
    return status === MedicationRecordStatus.ACTIVE;
  }
  const last = upTo[upTo.length - 1]?.toStatus ?? null;
  if (med.status === MedicationRecordStatus.ACTIVE) return last === null || last === med.status ? true : null;
  if (last === med.status) return false;
  // The status was set without a dated change: the end date or end time settles it, or nothing does.
  const ended = med.statusEndedAt ?? null;
  if (ended) return at < ended ? last === null || last === MedicationRecordStatus.ACTIVE : false;
  if (med.status === MedicationRecordStatus.ENDED && med.endDate) return true; // the day check applies the end date
  return null;
}

function slotAppliesOnDay(med: CompletionMedicine, slot: CompletionSlot, day: string): boolean {
  if (!medicationActiveOnDayKey(med, day)) return false;
  // A replaced slot keeps its own days and start date; the medicine's pattern may have changed since.
  const replaced = slot.until !== null;
  const weekly = slot.daysOfWeek.length > 0 && slot.daysOfWeek.length < 7;
  const pattern =
    replaced && weekly
      ? MedicationSchedulePattern.WEEKLY
      : replaced && med.schedulePattern === MedicationSchedulePattern.WEEKLY
        ? MedicationSchedulePattern.DAILY
        : (med.schedulePattern ?? null);
  const start = (replaced && slot.startDate) || med.startDate;
  return scheduleAppliesOnDay({
    dayDate: new Date(`${day}T00:00:00.000Z`),
    medicationStartDate: start ? new Date(start) : null,
    schedulePattern: pattern,
    frequencyIntervalDays: Math.max(1, med.frequencyIntervalDays ?? 1),
    daysOfWeek: slot.daysOfWeek,
    monthlyDayOfMonth: med.monthlyDayOfMonth ?? null,
    monthlyAnchorToStartDate: med.monthlyAnchorToStartDate ?? true,
  });
}

/** A visit on the day, or an overnight visit that started the day before, covers the due time. */
function visitCovers(windows: Map<string, VisitWindow[]> | undefined, day: string, hm: string): boolean {
  if (!windows) return false;
  return [day, addDaysToOperationalIso(day, -1)].some((visitDay) =>
    (windows.get(visitDay) ?? []).some(
      (w) => dueTimeFallsInHmWindow(hm, w.startHm, w.endHm) && resolveDoseDayKey(visitDay, hm, w) === day,
    ),
  );
}

export function countMarCompletion(input: {
  medicines: CompletionMedicine[];
  events: CompletionEvent[];
  /** Service user id → day → windows of that day's visits (cancelled ones left out). */
  visits: Map<string, Map<string, VisitWindow[]>>;
  fromDay: string;
  toDay: string;
  now: Date;
  timeZone: string;
  settings: MarSettings;
}): MarCompletionResult {
  const { timeZone, now } = input;
  const result: MarCompletionResult = {
    ...blankCompletion(),
    byPerson: new Map(),
    noSetTime: new Set(),
    unclearStatus: new Set(),
  };

  const recorded = new Map<string, MedicationAdministrationStatus>();
  const put = (key: string, status: MedicationAdministrationStatus) => {
    const had = recorded.get(key);
    if (!had || had === MedicationAdministrationStatus.MISSED) recorded.set(key, status);
  };
  for (const e of input.events) {
    if (!OUTCOMES.has(e.status)) continue;
    const due = marDue(e, timeZone);
    const day = due?.date ?? (e.actualDateTime ? dayKeyInTimeZone(e.actualDateTime, timeZone) : null);
    if (!day) continue;
    if (e.medicationScheduleId) put(`s:${e.medicationScheduleId}:${day}`, e.status);
    const hm = e.schedule?.dueTime?.trim() || due?.hm;
    if (hm) put(`m:${e.serviceUserMedicationId}:${hm}:${day}`, e.status);
  }

  for (const med of input.medicines) {
    if (med.statusChanges.some((c) => c.reasonCode === 'ENTERED_IN_ERROR')) continue;
    const person = result.byPerson.get(med.serviceUserId) ?? blankCompletion();
    result.byPerson.set(med.serviceUserId, person);
    const add = (k: keyof MarCompletionCounts) => {
      result[k] += 1;
      person[k] += 1;
    };
    // A medicine now given as needed has no due doses, but the times it had before still count.
    const slots = med.slots.filter((s) => s.dueTime && (med.medicationKind !== MedicationKind.PRN || s.until));
    if (
      !slots.length &&
      med.medicationKind !== MedicationKind.PRN &&
      !med.deletedAt &&
      med.status === MedicationRecordStatus.ACTIVE
    ) {
      result.noSetTime.add(med.id);
    }
    const seen = new Set<string>();
    for (let day = input.fromDay; day <= input.toDay; day = addDaysToOperationalIso(day, 1)) {
      for (const slot of slots) {
        const hm = slot.dueTime as string;
        if (seen.has(`${day}:${hm}`) || !slotAppliesOnDay(med, slot, day)) continue;
        const at = combineOperationalDateAndHm(day, hm, timeZone);
        if (at < slot.from || (slot.until && at >= slot.until)) continue;
        if (doseBeforeFirstDose(med, day, hm)) continue;
        const { toleranceMinutes } = marDoseWindowForMedicine(med, 0, input.settings);
        if (at.getTime() + toleranceMinutes * 60_000 > now.getTime()) continue;
        const active = medicineActiveAt(med, at);
        if (active === null) result.unclearStatus.add(med.id);
        if (!active) continue;
        seen.add(`${day}:${hm}`);

        const outcome =
          (slot.scheduleId ? recorded.get(`s:${slot.scheduleId}:${day}`) : undefined) ?? recorded.get(`m:${med.id}:${hm}:${day}`);
        if (!outcome && !visitCovers(input.visits.get(med.serviceUserId), day, hm)) {
          add(med.doseCoverageResolution === 'FAMILY_OR_SELF' ? 'familyOrSelf' : 'notOnVisit');
          continue;
        }
        add('due');
        if (!outcome) add('noRecord');
        else if (outcome === MedicationAdministrationStatus.GIVEN) add('given');
        else if (outcome === MedicationAdministrationStatus.MISSED) add('missed');
        else add('notGiven');
      }
    }
  }
  return result;
}
