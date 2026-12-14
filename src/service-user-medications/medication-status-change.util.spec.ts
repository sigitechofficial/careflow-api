import { MedicationRecordStatus as S } from '@prisma/client';
import { validateStatusChange } from './medication-status-change.util';

const now = new Date('2026-12-09T15:00:00Z');

describe('validateStatusChange (JRY-145)', () => {
  it('refuses a stop with no reason or authoriser when details are required', () => {
    expect(() => validateStatusChange(S.ENDED, {}, true, now)).toThrow(
      'Stopping a medicine needs a reason, who authorised it (role and name).',
    );
  });

  it('accepts a stop with a reason, a named prescriber and a source', () => {
    const v = validateStatusChange(
      S.ENDED,
      { reasonCode: 'PRESCRIBER_STOPPED', authorisedByRole: 'GP', authorisedByName: ' Dr Patel ', sourceReference: 'GP letter 8 Dec' },
      true,
      now,
    );
    expect(v).toMatchObject({ reasonCode: 'PRESCRIBER_STOPPED', authorisedByRole: 'GP', authorisedByName: 'Dr Patel', effectiveAt: now });
  });

  it('needs no prescriber when the medicine was entered in error or declined', () => {
    expect(validateStatusChange(S.CANCELLED, { reasonCode: 'ENTERED_IN_ERROR' }, true, now).authorisedByRole).toBeNull();
    expect(() => validateStatusChange(S.ENDED, { reasonCode: 'PERSON_DECLINED' }, true, now)).not.toThrow();
  });

  it('needs notes for "Other", and names the action', () => {
    expect(() =>
      validateStatusChange(S.PAUSED, { reasonCode: 'OTHER', authorisedByRole: 'GP', authorisedByName: 'Dr Patel' }, true, now),
    ).toThrow('Pausing a medicine needs notes of at least 10 characters for "Other".');
  });

  it('allows a change dated up to 7 days back, never in the future', () => {
    const ok = { reasonCode: 'ENTERED_IN_ERROR' };
    expect(() => validateStatusChange(S.ENDED, { ...ok, effectiveAt: '2026-12-03T09:00:00Z' }, true, now)).not.toThrow();
    expect(() => validateStatusChange(S.ENDED, { ...ok, effectiveAt: '2026-12-01T09:00:00Z' }, true, now)).toThrow('at most 7 days ago');
    expect(() => validateStatusChange(S.ENDED, { ...ok, effectiveAt: '2026-12-10T09:00:00Z' }, true, now)).toThrow('cannot be in the future');
  });

  it('rejects unknown codes even when details are optional', () => {
    expect(() => validateStatusChange(S.ENDED, { reasonCode: 'BORED' }, false, now)).toThrow('reasonCode must be one of');
    expect(validateStatusChange(S.ENDED, {}, false, now).reasonCode).toBeNull();
  });
});
