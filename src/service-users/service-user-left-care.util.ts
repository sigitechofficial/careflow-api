import { NOT_ACTIVE_SERVICE_USER_STATUS_CODES } from './service-user-active-flag.util';

/** SU-1: Settings › Care policies › "When a person stops receiving care". */
export type LeftCareVisitsRule = 'AUTO' | 'ASK' | 'LEAVE';

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

/** Deceased, Discharged and Inactive: the person no longer receives care. */
export function hasLeftCare(statusCode: string | null | undefined): boolean {
  return Boolean(
    statusCode && NOT_ACTIVE_SERVICE_USER_STATUS_CODES.has(statusCode),
  );
}

/** Whether a status change moved the person out of care (and so the rota needs looking at). */
export function statusChangeLeftCare(
  codeBefore: string | null | undefined,
  codeAfter: string | null | undefined,
): boolean {
  return hasLeftCare(codeAfter) && codeBefore !== codeAfter;
}

/**
 * The first day whose visits are cancelled. Chosen by the office, else the day of death for
 * someone who has died, else today (all organisation calendar days, YYYY-MM-DD).
 */
export function leftCareFromDay(input: {
  requested?: string | null;
  statusCode: string | null | undefined;
  dateOfDeathDay: string | null;
  todayDay: string;
}): string {
  const requested = input.requested?.trim();
  if (requested) {
    if (
      !ISO_DAY.test(requested) ||
      Number.isNaN(Date.parse(`${requested}T00:00:00Z`))
    ) {
      throw new Error('Choose a valid date to cancel visits from');
    }
    return requested;
  }
  if (input.statusCode === 'DECEASED' && input.dateOfDeathDay)
    return input.dateOfDeathDay;
  return input.todayDay;
}
