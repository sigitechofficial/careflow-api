import { BadRequestException } from '@nestjs/common';
import {
  DEFAULT_TASK_OUTCOME_REASONS,
  carePolicyRule,
  reasonCodeFromLabel,
} from '../care-policies/care-policy.catalog';
import {
  evaluateObservationEntryMax,
  evaluateTaskConsent,
  evaluateTaskOutcomeReason,
  normalizeTaskConsent,
  taskOutcomeReasonLabel,
} from './care-record-rules.policy';
import { EmployeeAppVisitsService } from './employee-app-visits.service';

const limits = {
  OBS_ENTRY_MAX_FLUID_IN_ML: 1000,
  OBS_ENTRY_MAX_FLUID_OUT_ML: null,
};

describe('per-entry maximum for observations (TK3)', () => {
  const base = {
    observationTypeCode: 'FLUID_MONITOR',
    limits,
    confirmed: false,
    unconfirmed: 'ACCEPT_AND_MARK',
  };

  it('5000 ml in one drink is over the 1000 ml default; it is kept and marked unconfirmed', () => {
    const r = evaluateObservationEntryMax({
      ...base,
      payload: { fluidInMl: 5000 },
      numericValue: null,
    });
    expect(r.reject).toBe(false);
    expect(r.mark).toEqual({
      entryAboveMax: [
        {
          field: 'fluidInMl',
          label: 'Fluid in',
          value: 5000,
          max: 1000,
          unit: 'ml',
        },
      ],
      confirmedOutOfRange: false,
    });
  });

  it('reads a task-linked fluid entry (plain value) as fluid in', () => {
    const r = evaluateObservationEntryMax({
      ...base,
      payload: {},
      numericValue: 1500,
    });
    expect(r.over[0]).toMatchObject({ field: 'fluidInMl', value: 1500 });
  });

  it('"Refuse" stops an unconfirmed entry; a confirmed one is kept as confirmed', () => {
    const refuse = {
      ...base,
      unconfirmed: 'REJECT',
      payload: { fluidInMl: 1200 },
      numericValue: null,
    };
    expect(evaluateObservationEntryMax(refuse).reject).toBe(true);
    const ok = evaluateObservationEntryMax({ ...refuse, confirmed: true });
    expect(ok.reject).toBe(false);
    expect(ok.mark?.confirmedOutOfRange).toBe(true);
  });

  it('within the maximum, switched off, or another type: nothing to do', () => {
    expect(
      evaluateObservationEntryMax({
        ...base,
        payload: { fluidInMl: 300 },
        numericValue: null,
      }).mark,
    ).toBeNull();
    expect(
      evaluateObservationEntryMax({
        ...base,
        payload: { fluidOutMl: 5000 },
        numericValue: null,
      }).mark,
    ).toBeNull();
    expect(
      evaluateObservationEntryMax({
        ...base,
        observationTypeCode: 'BLOOD_GLUCOSE',
        payload: {},
        numericValue: 5000,
      }).mark,
    ).toBeNull();
  });
});

describe('reason and note for a partial or declined task (TK7)', () => {
  const reasons = DEFAULT_TASK_OUTCOME_REASONS;
  const check = (
    requires: string,
    reasonCode: string | null,
    notes: string | null,
    outcome = 'PARTIAL',
  ) =>
    evaluateTaskOutcomeReason({
      outcome,
      reasonCode,
      notes,
      reasons,
      requires,
    });

  it('"reason or note" (default) keeps today\'s rule', () => {
    expect(check('REASON_OR_NOTE', null, 'Asleep').error).toBeNull();
    expect(check('REASON_OR_NOTE', 'out_of_time', null)).toEqual({
      reasonCode: 'OUT_OF_TIME',
      error: null,
    });
    expect(check('REASON_OR_NOTE', null, null).error).toMatch(
      /reason or add a note/,
    );
  });

  it('"reason and note" and "reason only"', () => {
    expect(check('REASON_AND_NOTE', 'REFUSED', null).error).toMatch(
      /reason and add a note/,
    );
    expect(check('REASON_AND_NOTE', 'REFUSED', 'Said no').error).toBeNull();
    expect(check('REASON_ONLY', null, 'note').error).toMatch(/Choose a reason/);
    expect(check('REASON_ONLY', 'REFUSED', null, 'DECLINED').error).toBeNull();
  });

  it('"Other" always needs a note; an unknown reason is refused; completed needs nothing', () => {
    expect(check('REASON_ONLY', 'OTHER', null).error).toBe(
      'Add a note for "Other".',
    );
    expect(check('REASON_OR_NOTE', 'MADE_UP', 'x').error).toMatch(
      /not on the office's list/,
    );
    expect(check('REASON_AND_NOTE', null, null, 'COMPLETED')).toEqual({
      reasonCode: null,
      error: null,
    });
  });

  it('shows the reason name, and the code for one no longer on the list', () => {
    expect(taskOutcomeReasonLabel('OUT_OF_TIME', reasons)).toBe(
      'Ran out of time',
    );
    expect(taskOutcomeReasonLabel('OLD_CODE', reasons)).toBe('OLD_CODE');
  });
});

describe('the reason list setting (TK7)', () => {
  const rule = carePolicyRule('TASK_OUTCOME_REASONS')!;

  it('makes codes from names, keeps given codes, and keeps retired reasons', () => {
    expect(reasonCodeFromLabel('Carer off sick / late')).toBe(
      'CARER_OFF_SICK_LATE',
    );
    expect(
      rule.parse([
        { label: 'Carer late' },
        { code: 'REFUSED', label: 'Refused', active: false },
      ]),
    ).toEqual([
      {
        code: 'CARER_LATE',
        label: 'Carer late',
        needsNote: false,
        active: true,
      },
      { code: 'REFUSED', label: 'Refused', needsNote: false, active: false },
    ]);
  });

  it('refuses an empty list, duplicates, or no reason in use', () => {
    expect(() => rule.parse([])).toThrow();
    expect(() => rule.parse([{ label: 'A b' }, { label: 'a-b' }])).toThrow(
      /same code/,
    );
    expect(() => rule.parse([{ label: 'Only', active: false }])).toThrow(
      /at least one/,
    );
  });
});

describe('consent for consent-flagged tasks (TK8)', () => {
  it('visit-level consent (default) needs nothing', () => {
    expect(
      evaluateTaskConsent({
        consentMode: 'VISIT_LEVEL',
        consentRequired: true,
        outcome: 'COMPLETED',
        consent: null,
      }),
    ).toEqual({ consent: null, error: null });
  });

  it('"ask again" keeps the answer, and NOT_ASKED when an older app did not ask', () => {
    expect(
      evaluateTaskConsent({
        consentMode: 'PER_TASK',
        consentRequired: true,
        outcome: 'COMPLETED',
        consent: 'GIVEN',
      }).consent,
    ).toBe('GIVEN');
    expect(
      evaluateTaskConsent({
        consentMode: 'PER_TASK',
        consentRequired: true,
        outcome: 'COMPLETED',
        consent: null,
      }).consent,
    ).toBe('NOT_ASKED');
    expect(
      evaluateTaskConsent({
        consentMode: 'PER_TASK',
        consentRequired: false,
        outcome: 'COMPLETED',
        consent: null,
      }).consent,
    ).toBeNull();
  });

  it('consent refused can only be recorded as declined', () => {
    expect(
      evaluateTaskConsent({
        consentMode: 'PER_TASK',
        consentRequired: true,
        outcome: 'COMPLETED',
        consent: 'DECLINED',
      }).error,
    ).toMatch(/declined/);
    expect(
      evaluateTaskConsent({
        consentMode: 'PER_TASK',
        consentRequired: true,
        outcome: 'DECLINED',
        consent: 'DECLINED',
      }).error,
    ).toBeNull();
    expect(normalizeTaskConsent(true)).toBe('GIVEN');
    expect(normalizeTaskConsent('declined')).toBe('DECLINED');
    expect(normalizeTaskConsent('maybe')).toBeNull();
  });
});

describe('carer-app entry check uses the office setting (TK3)', () => {
  function svc(unconfirmed: string) {
    const s = Object.create(
      EmployeeAppVisitsService.prototype,
    ) as EmployeeAppVisitsService & Record<string, unknown>;
    s.carePolicies = {
      observationEntryMaxPolicy: jest
        .fn()
        .mockResolvedValue({ limits, unconfirmed }),
    };
    const check = (
      s as unknown as {
        checkObservationEntryMax: (
          i: Record<string, unknown>,
        ) => Promise<unknown>;
      }
    ).checkObservationEntryMax.bind(s);
    return check;
  }
  const input = {
    serviceUserId: 'su-1',
    observationTypeCode: 'FLUID_MONITOR',
    payload: { fluidInMl: 5000 },
    numericValue: null,
    confirmed: false,
  };

  it('refuses with OBS_ENTRY_ABOVE_MAX and the amounts, so the app can ask "are you sure?"', async () => {
    const err = (await svc('REJECT')(input).catch(
      (e: unknown) => e,
    )) as BadRequestException;
    expect(err).toBeInstanceOf(BadRequestException);
    expect(err.getResponse()).toMatchObject({
      code: 'OBS_ENTRY_ABOVE_MAX',
      over: [{ field: 'fluidInMl', value: 5000, max: 1000 }],
    });
  });

  it('by default keeps the entry and returns the mark for the payload', async () => {
    await expect(svc('ACCEPT_AND_MARK')(input)).resolves.toMatchObject({
      confirmedOutOfRange: false,
    });
  });
});
