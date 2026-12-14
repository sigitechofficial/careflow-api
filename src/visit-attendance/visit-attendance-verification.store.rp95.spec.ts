import { findAttendanceVerification } from './visit-attendance-verification.store';

/**
 * RP-95: a carer's attendance verification from a delivery that "Reset to planned" superseded is kept as
 * history. Reads and writes use the current row only, so the next delivery gets its own row instead of
 * overwriting the earlier one.
 */
describe('attendance verification store (RP-95)', () => {
  it('reads the current row only, never one superseded by a visit reset', async () => {
    const db = { visitAttendanceVerification: { findFirst: jest.fn(async () => null) } };
    const out = await findAttendanceVerification(db as never, 'job-1', 'emp-1', {});
    expect(out).toBeUndefined();
    expect(db.visitAttendanceVerification.findFirst).toHaveBeenCalledWith({
      where: { scheduledJobId: 'job-1', employeeId: 'emp-1', supersededByResetId: null },
    });
  });

  it('does not bring back the earlier delivery from job metadata after a reset (the reset clears employeeApp)', async () => {
    const db = { visitAttendanceVerification: { findFirst: jest.fn(async () => null) } };
    const out = await findAttendanceVerification(db as never, 'job-1', 'emp-1', { employeeApp: {} });
    expect(out).toBeUndefined();
  });
});
