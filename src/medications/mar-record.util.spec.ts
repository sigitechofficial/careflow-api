import { ConflictException } from '@nestjs/common';
import {
  CURRENT_MAR_EVENT,
  MAR_CORRECTION_REASON_MIN_LENGTH,
  OBS_CORRECTION_REASON_MIN_LENGTH,
  observationCorrectionReason,
  requireMarCorrectionReason,
  sameRecordedDose,
} from './mar-record.util';

const given = {
  status: 'GIVEN',
  statusCode: 'G',
  reason: null,
  notes: null,
  supportLevel: 'Prompted',
  doseGiven: null,
  witnessPresent: null,
  witnessAbsentReasonCode: null,
};

describe('CURRENT_MAR_EVENT', () => {
  it('excludes deleted and superseded records', () => {
    expect(CURRENT_MAR_EVENT).toEqual({ deletedAt: null, supersededAt: null });
  });
});

describe('sameRecordedDose', () => {
  it('treats an identical re-save as the same dose, not a correction', () => {
    expect(sameRecordedDose(given, { ...given })).toBe(true);
  });

  it('treats empty text and missing values as the same', () => {
    expect(sameRecordedDose({ ...given, notes: '' }, { ...given, notes: null })).toBe(true);
    expect(sameRecordedDose({ ...given, doseGiven: undefined }, { ...given, doseGiven: null })).toBe(true);
  });

  it('treats a different outcome as a correction', () => {
    expect(sameRecordedDose(given, { ...given, status: 'NOT_GIVEN', statusCode: 'ZZ' })).toBe(false);
  });

  it('treats a changed note, support level or witness answer as a correction', () => {
    expect(sameRecordedDose(given, { ...given, notes: 'spat out' })).toBe(false);
    expect(sameRecordedDose(given, { ...given, supportLevel: 'Administered' })).toBe(false);
    expect(sameRecordedDose(given, { ...given, witnessPresent: false })).toBe(false);
  });
});

describe('requireMarCorrectionReason', () => {
  it('refuses a missing or short reason with a code the app can act on', () => {
    for (const r of [undefined, null, '', '   ', 'too short']) {
      try {
        requireMarCorrectionReason(r);
        throw new Error('expected a refusal');
      } catch (e) {
        expect(e).toBeInstanceOf(ConflictException);
        expect((e as ConflictException).getResponse()).toMatchObject({ code: 'MAR_CORRECTION_REASON_REQUIRED' });
      }
    }
  });

  it('returns the trimmed reason when it is long enough', () => {
    const reason = '  recorded the wrong outcome by mistake  ';
    expect(reason.trim().length).toBeGreaterThanOrEqual(MAR_CORRECTION_REASON_MIN_LENGTH);
    expect(requireMarCorrectionReason(reason)).toBe('recorded the wrong outcome by mistake');
  });
});

describe('observationCorrectionReason (OB-C1)', () => {
  it('needs the same length as a medicine correction', () => {
    expect(OBS_CORRECTION_REASON_MIN_LENGTH).toBe(MAR_CORRECTION_REASON_MIN_LENGTH);
  });

  it('refuses a missing or short reason when required, with a code the app acts on', () => {
    for (const r of [undefined, null, '', '   ', 'too short']) {
      try {
        observationCorrectionReason(r, true);
        throw new Error('expected a refusal');
      } catch (e) {
        expect(e).toBeInstanceOf(ConflictException);
        expect((e as ConflictException).getResponse()).toEqual(
          expect.objectContaining({ code: 'OBS_CORRECTION_REASON_REQUIRED' }),
        );
      }
    }
  });

  it('keeps a long enough reason, trimmed', () => {
    expect(observationCorrectionReason('  Wrong number typed  ', true)).toBe('Wrong number typed');
  });

  it('lets a change through with no reason when optional', () => {
    expect(observationCorrectionReason(undefined, false)).toBeNull();
    expect(observationCorrectionReason('   ', false)).toBeNull();
    expect(observationCorrectionReason('typo', false)).toBe('typo');
  });
});
