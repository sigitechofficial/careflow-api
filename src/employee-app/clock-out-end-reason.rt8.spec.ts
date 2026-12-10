import { EmployeeAppVisitsService } from './employee-app-visits.service';

/** RT8 (run 28): the carer clock-out asks for an end reason exactly when the shared assessment does. */
type Check = (
  dto: Record<string, unknown>,
  timing: { requiresReason: boolean; durationExceptions: string[] } | null,
) => Promise<{
  endReasonNeeded: boolean;
  code: string | null;
  notes: string | null;
  notesOnly: boolean;
}>;

function build(catalogue: Array<{ label: string; requiresNotes: boolean }>) {
  const findMany = jest.fn().mockResolvedValue(catalogue);
  const findFirst = jest.fn().mockResolvedValue(null);
  const svc = Object.create(
    EmployeeAppVisitsService.prototype,
  ) as EmployeeAppVisitsService & Record<string, unknown>;
  Object.assign(svc, {
    prisma: { visitClockOutEndReasonCatalog: { findMany, findFirst } },
  });
  const check = (
    svc as unknown as { assertClockOutEndReason: Check }
  ).assertClockOutEndReason.bind(svc);
  return { check, findMany };
}

describe('clock-out end reason (RT8)', () => {
  it('no reason is needed when the assessment needs none (8 minutes over, within tolerance)', async () => {
    const { check, findMany } = build([
      { label: 'Client needed extra help', requiresNotes: false },
    ]);
    await expect(
      check({}, { requiresReason: false, durationExceptions: [] }),
    ).resolves.toMatchObject({ endReasonNeeded: false, code: null });
    expect(findMany).not.toHaveBeenCalled();
  });

  it('an overrun asks for a late clock-out reason from the catalogue', async () => {
    const { check, findMany } = build([
      { label: 'Client needed extra help', requiresNotes: false },
    ]);
    await expect(
      check({}, { requiresReason: true, durationExceptions: ['OVERRUN'] }),
    ).rejects.toMatchObject({
      response: { code: 'TIMING_REASON_REQUIRED' },
    });
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { isActive: true, kind: 'LATE' } }),
    );
    await expect(
      check(
        { timingExceptionReasonCode: 'Client needed extra help' },
        { requiresReason: true, durationExceptions: ['OVERRUN'] },
      ),
    ).resolves.toMatchObject({
      endReasonNeeded: true,
      code: 'Client needed extra help',
      notesOnly: false,
    });
  });

  it('a reason needed only for the start is left to the check-in reason', async () => {
    const { check, findMany } = build([]);
    await expect(
      check({}, { requiresReason: true, durationExceptions: [] }),
    ).resolves.toMatchObject({ endReasonNeeded: false, code: null });
    expect(findMany).not.toHaveBeenCalled();
  });

  // LS1-D (run 32): a code is kept only when it is one of the office's end reasons.
  it('with no office list for that side the answer is notes only and a sent code is dropped', async () => {
    const { check } = build([]);
    await expect(
      check(
        {
          timingExceptionReasonCode: 'Abeeha client asked to finish early',
          timingExceptionNotes: 'Abeeha client asked to finish early',
        },
        { requiresReason: true, durationExceptions: ['ACTUAL_SHORT_VISIT'] },
      ),
    ).resolves.toEqual({
      endReasonNeeded: true,
      code: null,
      notes: 'Abeeha client asked to finish early',
      notesOnly: true,
    });
  });

  it('a code that is not an office end reason is refused when a list exists', async () => {
    const { check } = build([
      { label: 'Client asked to finish', requiresNotes: false },
    ]);
    await expect(
      check(
        { timingExceptionReasonCode: 'something typed' },
        { requiresReason: true, durationExceptions: ['EARLY_END'] },
      ),
    ).rejects.toMatchObject({ response: { code: 'INVALID_TIMING_REASON' } });
  });

  it('a reason sent when none is needed is kept only if it is an office end reason', async () => {
    const { check } = build([]);
    await expect(
      check(
        { timingExceptionReasonCode: 'free text' },
        { requiresReason: false, durationExceptions: [] },
      ),
    ).resolves.toMatchObject({ code: null });
  });
});
