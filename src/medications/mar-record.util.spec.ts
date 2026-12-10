import { ConflictException } from '@nestjs/common';
import {
  CURRENT_MAR_EVENT,
  MAR_CORRECTION_REASON_MIN_LENGTH,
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
