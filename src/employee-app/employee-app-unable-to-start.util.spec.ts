import {
  buildUnableToStartBlock,
  employeeAppUnableToStartReasons,
  isEmployeeAppUnableToStartReasonCode,
} from './employee-app-unable-to-start.util';

describe('employee-app-unable-to-start.util', () => {
  it('exposes the care-not-delivered catalogue with notesRequired', () => {
    const reasons = employeeAppUnableToStartReasons();
    expect(reasons.map((r) => r.code)).toEqual([
      'NO_ANSWER',
      'CLIENT_NOT_HOME',
      'CLIENT_IN_HOSPITAL',
      'CLIENT_DECEASED',
      'CLIENT_REFUSED',
      'UNSAFE_SITUATION',
      'OTHER',
    ]);
    expect(reasons.every((r) => r.notesRequired)).toBe(true);
    expect(reasons.every((r) => r.description.length > 0)).toBe(true);
    expect(isEmployeeAppUnableToStartReasonCode('CLIENT_NOT_HOME')).toBe(true);
    // RC1 / D2: "No answer, person not seen" is offered to the carer.
    expect(isEmployeeAppUnableToStartReasonCode('NO_ANSWER')).toBe(true);
    expect(isEmployeeAppUnableToStartReasonCode('NOPE')).toBe(false);
  });

  it('RC1 / D2: before clock-in it can be reported unless the office asks to clock in first', () => {
    const open = { isCheckedIn: false, visitClosed: false, existing: null };
    expect(buildUnableToStartBlock(open).canReport).toBe(true);
    expect(
      buildUnableToStartBlock({ ...open, beforeClockIn: 'ALLOW' })
        .beforeClockIn,
    ).toEqual({
      allowed: true,
      atAddressOnly: false,
    });
    expect(
      buildUnableToStartBlock({ ...open, beforeClockIn: 'AT_ADDRESS' }),
    ).toMatchObject({
      canReport: true,
      beforeClockIn: { allowed: true, atAddressOnly: true },
    });
    expect(
      buildUnableToStartBlock({ ...open, beforeClockIn: 'CLOCK_IN_FIRST' })
        .canReport,
    ).toBe(false);
    expect(
      buildUnableToStartBlock({
        ...open,
        isCheckedIn: true,
        beforeClockIn: 'CLOCK_IN_FIRST',
      }).canReport,
    ).toBe(true);
  });

  it('allows report only when open and not already reported', () => {
    expect(
      buildUnableToStartBlock({
        isCheckedIn: true,
        visitClosed: false,
        existing: null,
      }).canReport,
    ).toBe(true);

    expect(
      buildUnableToStartBlock({
        isCheckedIn: true,
        visitClosed: true,
        existing: null,
      }).canReport,
    ).toBe(false);

    const reported = buildUnableToStartBlock({
      isCheckedIn: true,
      visitClosed: false,
      existing: {
        reasonCode: 'CLIENT_NOT_HOME',
        reasonLabel: 'Client not at home',
        notes: 'No answer',
        recordedAt: '2026-08-07T06:05:01.000Z',
      },
    });
    expect(reported.canReport).toBe(false);
    expect(reported.alreadyReported).toBe(true);
    expect(reported.summary?.reasonCode).toBe('CLIENT_NOT_HOME');
  });
});
