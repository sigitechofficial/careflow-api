import type { Prisma } from '@prisma/client';

/** SET-2: General settings › Optional › "Care plan read required" and "Request read cycle (months)". */
export type CarePlanReadRule = { required: boolean; everyMonths: number };

type Db = Pick<Prisma.TransactionClient, 'organisationGeneralSettings'>;

export async function loadCarePlanReadRule(db: Db): Promise<CarePlanReadRule> {
  const row = await db.organisationGeneralSettings.findFirst({
    select: { optionalCarePlanReadRequired: true, optionalCarePlanReadCycleMonths: true },
  });
  return {
    required: row?.optionalCarePlanReadRequired === true,
    everyMonths: Math.max(1, row?.optionalCarePlanReadCycleMonths ?? 1),
  };
}

/** When the carer must confirm this version again; null when never (rule off, or not confirmed yet). */
export function carePlanReadAgainFrom(confirmedAt: Date | null, rule: CarePlanReadRule): Date | null {
  if (!rule.required || !confirmedAt) return null;
  const due = new Date(confirmedAt);
  const dayOfMonth = due.getUTCDate();
  due.setUTCMonth(due.getUTCMonth() + rule.everyMonths);
  // 31 January + 1 month is the end of February, not 3 March.
  if (due.getUTCDate() !== dayOfMonth) due.setUTCDate(0);
  return due;
}

/** Whether the carer has to confirm they have read this version: never confirmed, or the cycle has passed. */
export function carePlanReadDue(confirmedAt: Date | null, rule: CarePlanReadRule, now = new Date()): boolean {
  if (!confirmedAt) return true;
  const again = carePlanReadAgainFrom(confirmedAt, rule);
  return again != null && again.getTime() <= now.getTime();
}
