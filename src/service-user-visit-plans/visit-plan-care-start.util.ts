import { formatUkDateLabelFromYmd } from '../common/utils/uk-date-label.util';

/**
 * When care under a visit plan (care package) starts.
 *
 * A plan never puts a visit on the rota, or on its calendar, before the later of:
 *  - the package's own start (`effectiveFrom`), and
 *  - the person's Service Start Date on their profile (`ServiceUser.serviceStartDate`).
 *
 * Both are calendar days. They are stored as UTC midnight of that day, so the UTC date is the day.
 */

export function utcDay(d: Date): Date {
  return new Date(
    Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()),
  );
}

export function utcDayIso(d: Date): string {
  return utcDay(d).toISOString().slice(0, 10);
}

/** The first day care is given under this plan: the later of the package start and the service start date. */
export function visitPlanCareStartsOn(
  planEffectiveFrom: Date,
  serviceStartDate: Date | null | undefined,
): Date {
  const planDay = utcDay(planEffectiveFrom);
  if (!serviceStartDate) return planDay;
  const serviceDay = utcDay(serviceStartDate);
  return serviceDay.getTime() > planDay.getTime() ? serviceDay : planDay;
}

/** True when `day` is before care starts (no visit may be made or drawn for it). */
export function isBeforeCareStart(
  day: Date,
  careStartsOn: Date | null | undefined,
): boolean {
  if (!careStartsOn) return false;
  return utcDay(day).getTime() < utcDay(careStartsOn).getTime();
}

/**
 * The start date a DRAFT package gets when it is activated.
 *  - Staff chose a date in the activate dialog: that date. It may not be in the past, and it may
 *    not be before the person's Service Start Date (change the profile first; care can't start
 *    before the service does).
 *  - Otherwise the later of the draft's planned start (e.g. the quote's start date), the person's
 *    Service Start Date and today. A draft saved weeks ago with a start that has passed starts today.
 */
export function visitPlanActivationStart(params: {
  draftEffectiveFrom: Date;
  serviceStartDate: Date | null | undefined;
  today: Date;
  chosen?: Date | null;
}): { start: Date; error?: string } {
  const today = utcDay(params.today);
  const serviceDay = params.serviceStartDate
    ? utcDay(params.serviceStartDate)
    : null;
  if (params.chosen) {
    const chosen = utcDay(params.chosen);
    if (chosen.getTime() < today.getTime()) {
      return {
        start: chosen,
        error:
          'Care cannot start on a day that has passed. Choose today or a later date.',
      };
    }
    if (serviceDay && chosen.getTime() < serviceDay.getTime()) {
      return {
        start: chosen,
        error: `The person's Service Start Date is ${formatUkDateLabelFromYmd(utcDayIso(serviceDay)) ?? utcDayIso(serviceDay)}. Care cannot start before it: change the Service Start Date on their profile first.`,
      };
    }
    return { start: chosen };
  }
  let start = utcDay(params.draftEffectiveFrom);
  if (serviceDay && serviceDay.getTime() > start.getTime()) start = serviceDay;
  if (today.getTime() > start.getTime()) start = today;
  return { start };
}

/** The earliest day a rota run may make visits for: the requested day, moved up to the care start. */
export function clampToCareStart(from: Date, careStartsOn: Date): Date {
  return utcDay(from).getTime() < utcDay(careStartsOn).getTime()
    ? utcDay(careStartsOn)
    : utcDay(from);
}
