import { BadRequestException } from '@nestjs/common';
import {
  MedicationAdministrationStatus,
  MedicationRecordStatus,
  Prisma,
} from '@prisma/client';
import { CURRENT_MAR_EVENT } from './mar-record.util';
import { DOSE_TIME_FUTURE_SKEW_MS } from './medication-dose-timing.util';
import { storedDayKey } from './medication-visit-due.util';
import {
  assertPrnLimitAllowed,
  evaluatePrnLimits,
  prnLimitsFromMedication,
  prnOverLimitDetail,
} from './medication-prn-limits.util';
import { dayKeyInTimeZone } from '../common/utils/operational-day.util';

/**
 * M-6: the rules every given dose follows, wherever it is recorded (carer app, office MAR, office
 * on a carer's behalf, corrections), so a dose the carer app would refuse can't be entered by
 * another route.
 */

export type DoseRuleMedication = {
  id: string;
  medicationName: string;
  status: MedicationRecordStatus;
  statusEndedAt?: Date | null;
  startDate?: Date | string | null;
  endDate?: Date | string | null;
  prnMinGapHours?: number | null;
  prnMaxDosesIn24Hours?: number | null;
  prnMaxDosePerTime?: string | null;
};

export type DoseRuleProblem = { code: string; message: string };

function dayLabel(dayKey: string): string {
  const [y, m, d] = dayKey.split('-').map(Number);
  return new Intl.DateTimeFormat('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(new Date(Date.UTC(y, m - 1, d)));
}

/**
 * Why a dose given at `at` can't be recorded; null when it can. Refused: a time later than now,
 * a day before the medicine's start date or after its end date (both inclusive, as on the MAR
 * chart), or a time after the medicine was stopped, paused or cancelled. A dose given before it
 * was stopped can still be recorded.
 */
export function doseTimeProblem(input: {
  medication: DoseRuleMedication;
  at: Date;
  now: Date;
  timeZone: string;
}): DoseRuleProblem | null {
  const { medication: med, at } = input;
  const name = med.medicationName;
  if (at.getTime() > input.now.getTime() + DOSE_TIME_FUTURE_SKEW_MS) {
    return {
      code: 'DOSE_TIME_IN_FUTURE',
      message: 'The time given can’t be later than now.',
    };
  }
  const day = dayKeyInTimeZone(at, input.timeZone);
  const startKey = storedDayKey(med.startDate);
  if (startKey && day < startKey) {
    return {
      code: 'DOSE_BEFORE_MEDICINE_START',
      message: `${name} starts on ${dayLabel(startKey)}. A dose can’t be recorded before its start date.`,
    };
  }
  const endKey = storedDayKey(med.endDate);
  if (endKey && day > endKey) {
    return {
      code: 'DOSE_AFTER_MEDICINE_END',
      message: `${name} ended on ${dayLabel(endKey)}. A dose can’t be recorded after its end date.`,
    };
  }
  if (med.status !== MedicationRecordStatus.ACTIVE) {
    const stoppedAt = med.statusEndedAt ?? null;
    if (!stoppedAt || at.getTime() >= stoppedAt.getTime()) {
      return {
        code: 'MEDICATION_NOT_ACTIVE',
        message: `${name} is ${med.status.toLowerCase()}; no dose after that can be recorded. Record only doses given before it was stopped.`,
      };
    }
  }
  return null;
}

/** What a PRN dose's limits check stores on the record. */
export type PrnDoseCheck = {
  prnOverLimit: boolean;
  prnOverLimitDetail: string | null;
  prnOverrideReason: string | null;
};

const PRN_WITHIN_LIMITS: PrnDoseCheck = {
  prnOverLimit: false,
  prnOverLimitDetail: null,
  prnOverrideReason: null,
};

/**
 * MD9 / M-6: a given PRN dose against the medicine's minimum gap and 24-hour maximum, counting every
 * current given PRN dose of the medicine in the 24 hours before it (not `excludeEventId`, the record
 * a correction replaces). Settings › Care policies › "PRN minimum gap and daily maximum"
 * (PRN_LIMIT_RULE): "Block" refuses it (409); "Allow with a reason" needs a reason and the dose is
 * marked for review (prnOverLimit), so the office is alerted.
 */
export async function checkPrnDoseLimits(
  db: Pick<Prisma.TransactionClient, 'medicationAdministrationEvent'>,
  input: {
    serviceUserId: string;
    medication: DoseRuleMedication;
    at: Date;
    excludeEventId?: string | null;
    rule: string;
    overrideReason?: string | null;
    timeZone: string;
    recordedBy?: 'carer' | 'office';
  },
): Promise<PrnDoseCheck> {
  const limits = prnLimitsFromMedication(input.medication);
  if (limits.minGapHours == null && limits.maxDosesIn24Hours == null)
    return PRN_WITHIN_LIMITS;
  const others = await db.medicationAdministrationEvent.findMany({
    where: {
      ...CURRENT_MAR_EVENT,
      ...(input.excludeEventId ? { id: { not: input.excludeEventId } } : {}),
      serviceUserId: input.serviceUserId,
      serviceUserMedicationId: input.medication.id,
      isPrn: true,
      status: MedicationAdministrationStatus.GIVEN,
      actualDateTime: {
        gte: new Date(input.at.getTime() - 24 * 3_600_000),
        lte: input.at,
      },
    },
    select: { actualDateTime: true },
  });
  const evaluation = evaluatePrnLimits({
    limits,
    givenAt: others
      .map((e) => e.actualDateTime)
      .filter((d): d is Date => d != null),
    at: input.at,
  });
  const detail = prnOverLimitDetail({ limits, evaluation, at: input.at });
  if (detail == null) return PRN_WITHIN_LIMITS;
  const reason = assertPrnLimitAllowed({
    rule: input.rule,
    evaluation,
    detail,
    medicationName: input.medication.medicationName,
    overrideReason: input.overrideReason,
    timeZone: input.timeZone,
    recordedBy: input.recordedBy,
  });
  return {
    prnOverLimit: true,
    prnOverLimitDetail: detail,
    prnOverrideReason: reason,
  };
}

/** Throws the dose-time problem as a 400 with its code (office routes). */
export function assertDoseTimeAllowed(
  input: Parameters<typeof doseTimeProblem>[0],
): void {
  const problem = doseTimeProblem(input);
  if (problem)
    throw new BadRequestException({
      code: problem.code,
      message: problem.message,
    });
}
