import { MedicationRecordStatus } from '@prisma/client';
import {
  checkPrnDoseLimits,
  doseTimeProblem,
  type DoseRuleMedication,
} from './medication-dose-rules.util';

/** M-6: the rules every given dose follows, from the carer app or the office. */
describe('doseTimeProblem', () => {
  const now = new Date('2026-12-14T12:00:00Z');
  const med: DoseRuleMedication = {
    id: 'med-1',
    medicationName: 'Paracetamol',
    status: MedicationRecordStatus.ACTIVE,
    startDate: new Date('2026-12-01T00:00:00Z'),
    endDate: new Date('2026-12-31T00:00:00Z'),
  };
  const at = (iso: string, m: Partial<DoseRuleMedication> = {}) =>
    doseTimeProblem({
      medication: { ...med, ...m },
      at: new Date(iso),
      now,
      timeZone: 'Europe/London',
    });

  it('a time now or earlier inside the dates is fine (5 minutes of clock skew allowed)', () => {
    expect(at('2026-12-14T09:00:00Z')).toBeNull();
    expect(at('2026-12-14T12:04:00Z')).toBeNull();
  });

  it('refuses a time later than now', () => {
    expect(at('2026-12-14T13:00:00Z')?.code).toBe('DOSE_TIME_IN_FUTURE');
  });

  it('refuses a day before the start date or after the end date (both inclusive)', () => {
    expect(at('2026-11-30T23:00:00Z')?.code).toBe('DOSE_BEFORE_MEDICINE_START');
    expect(at('2026-12-01T00:30:00Z')).toBeNull();
    expect(
      at('2026-12-14T09:00:00Z', { endDate: new Date('2026-12-13T00:00:00Z') }),
    ).toMatchObject({
      code: 'DOSE_AFTER_MEDICINE_END',
      message:
        'Paracetamol ended on 13 Dec 2026. A dose can’t be recorded after its end date.',
    });
  });

  it('a stopped medicine: a dose before it was stopped can be recorded, none after', () => {
    const stopped = {
      status: MedicationRecordStatus.ENDED,
      statusEndedAt: new Date('2026-12-14T10:00:00Z'),
    };
    expect(at('2026-12-14T09:00:00Z', stopped)).toBeNull();
    expect(at('2026-12-14T11:00:00Z', stopped)?.code).toBe(
      'MEDICATION_NOT_ACTIVE',
    );
    expect(
      at('2026-12-14T09:00:00Z', { status: MedicationRecordStatus.PAUSED })
        ?.code,
    ).toBe('MEDICATION_NOT_ACTIVE');
  });
});

describe('checkPrnDoseLimits (PRN_LIMIT_RULE)', () => {
  const med: DoseRuleMedication = {
    id: 'med-1',
    medicationName: 'Paracetamol',
    status: MedicationRecordStatus.ACTIVE,
    prnMinGapHours: 4,
    prnMaxDosesIn24Hours: 2,
  };
  const at = new Date('2026-12-14T12:00:00Z');
  const db = (given: string[]) => ({
    medicationAdministrationEvent: {
      findMany: jest
        .fn()
        .mockResolvedValue(
          given.map((iso) => ({ actualDateTime: new Date(iso) })),
        ),
    },
  });
  const run = (
    given: string[],
    rule: string,
    overrideReason?: string,
    excludeEventId?: string,
  ) => {
    const client = db(given);
    return {
      client,
      result: checkPrnDoseLimits(client as never, {
        serviceUserId: 'su-1',
        medication: med,
        at,
        rule,
        overrideReason,
        excludeEventId,
        timeZone: 'Europe/London',
      }),
    };
  };

  it('within the limits: nothing to mark', async () => {
    await expect(
      run(['2026-12-14T06:00:00Z'], 'BLOCK').result,
    ).resolves.toEqual({
      prnOverLimit: false,
      prnOverLimitDetail: null,
      prnOverrideReason: null,
    });
  });

  it('"Block": over the 24-hour maximum or inside the gap is refused', async () => {
    await expect(
      run(['2026-12-14T02:00:00Z', '2026-12-14T07:00:00Z'], 'BLOCK').result,
    ).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'PRN_MAX_REACHED' }),
    });
    await expect(
      run(['2026-12-14T10:00:00Z'], 'BLOCK').result,
    ).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'PRN_TOO_SOON' }),
    });
  });

  it('"Allow with a reason": needs a reason, then is marked for review with the reason', async () => {
    const over = ['2026-12-14T02:00:00Z', '2026-12-14T07:00:00Z'];
    await expect(run(over, 'ALLOW_WITH_REASON').result).rejects.toMatchObject({
      response: expect.objectContaining({
        code: 'PRN_OVERRIDE_REASON_REQUIRED',
      }),
    });
    await expect(
      run(over, 'ALLOW_WITH_REASON', 'Abeeha in severe pain, GP advised')
        .result,
    ).resolves.toEqual({
      prnOverLimit: true,
      prnOverLimitDetail: 'Dose 3 in 24 hours (maximum 2)',
      prnOverrideReason: 'Abeeha in severe pain, GP advised',
    });
  });

  it('a correction: the record it replaces is not counted', async () => {
    const { client, result } = run([], 'BLOCK', undefined, 'event-old');
    await result;
    expect(
      client.medicationAdministrationEvent.findMany.mock.calls[0][0].where.id,
    ).toEqual({ not: 'event-old' });
  });

  it('no limits set on the medicine: no lookup', async () => {
    const client = db([]);
    await checkPrnDoseLimits(client as never, {
      serviceUserId: 'su-1',
      medication: { ...med, prnMinGapHours: null, prnMaxDosesIn24Hours: null },
      at,
      rule: 'BLOCK',
      timeZone: 'Europe/London',
    });
    expect(
      client.medicationAdministrationEvent.findMany,
    ).not.toHaveBeenCalled();
  });
});
