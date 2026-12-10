import { EmployeeAppVisitsService } from './employee-app-visits.service';

/** RT8 (run 28): the carer clock-out asks for an end reason exactly when the shared assessment does. */
type Check = (
  dto: Record<string, unknown>,
  timing: { requiresReason: boolean; durationExceptions: string[] } | null,
) => Promise<void>;

function build(catalogue: Array<{ label: string; requiresNotes: boolean }>) {
  const findMany = jest.fn().mockResolvedValue(catalogue);
  const svc = Object.create(
    EmployeeAppVisitsService.prototype,
  ) as EmployeeAppVisitsService & Record<string, unknown>;
  Object.assign(svc, {
    prisma: { visitClockOutEndReasonCatalog: { findMany } },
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
    ).resolves.toBeUndefined();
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
    ).resolves.toBeUndefined();
  });

  it('a reason needed only for the start is left to the check-in reason', async () => {
    const { check, findMany } = build([]);
    await expect(
      check({}, { requiresReason: true, durationExceptions: [] }),
    ).resolves.toBeUndefined();
    expect(findMany).not.toHaveBeenCalled();
  });
});
