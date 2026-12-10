import { EcmExceptionKind } from '@prisma/client';
import { applyTimingReasonToMetadata } from './scheduled-jobs-housekeeping.service';
import { buildEcmCarerReasons } from '../ecm/ecm-carer-reasons.util';

/** LS1-N (run 32): a notes-only "Shorter visit" answer is kept, not thrown away. */
describe('timing reason notes only (LS1-N)', () => {
  it('keeps the notes when there is no code (no office end-reason list)', () => {
    const patch: Record<string, unknown> = {};
    expect(
      applyTimingReasonToMetadata(patch, {
        code: null,
        notes: 'Abeeha OB retest short test visit',
        clearWhenEmpty: true,
      }),
    ).toBe(true);
    expect(patch).toEqual({
      timingExceptionNotes: 'Abeeha OB retest short test visit',
    });
  });

  it('a notes-only answer replaces an older code', () => {
    const patch: Record<string, unknown> = {
      timingExceptionReasonCode: 'OLD',
      timingExceptionNotes: 'old',
    };
    applyTimingReasonToMetadata(patch, {
      code: null,
      notes: 'new note',
      clearWhenEmpty: true,
    });
    expect(patch).toEqual({ timingExceptionNotes: 'new note' });
  });

  it('stores a code with its notes, and clears both only when neither was given', () => {
    const patch: Record<string, unknown> = {};
    applyTimingReasonToMetadata(patch, {
      code: 'Client asked to finish',
      notes: null,
      clearWhenEmpty: true,
    });
    expect(patch).toEqual({
      timingExceptionReasonCode: 'Client asked to finish',
    });
    expect(
      applyTimingReasonToMetadata(patch, {
        code: null,
        notes: null,
        clearWhenEmpty: true,
      }),
    ).toBe(true);
    expect(patch).toEqual({});
    expect(
      applyTimingReasonToMetadata(
        { a: 1 },
        { code: null, notes: null, clearWhenEmpty: false },
      ),
    ).toBe(false);
  });

  it('ECM shows the notes-only clock-out reason', () => {
    const rows = buildEcmCarerReasons({
      kind: EcmExceptionKind.EARLY_DEPARTURE,
      metadata: { timingExceptionNotes: 'Abeeha OB retest short test visit' },
      carers: [],
    });
    expect(rows).toEqual([
      expect.objectContaining({
        kind: 'clock_out',
        label: null,
        notes: 'Abeeha OB retest short test visit',
      }),
    ]);
  });
});
