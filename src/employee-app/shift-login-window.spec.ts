import { decideShiftLogin, shiftRefusalMetadata } from './shift-login-window';

/** SET-2: General settings › Service management › Restrict login to shift times. */
const TZ = 'Europe/London';
const at = (iso: string) => new Date(iso);

function allocation(
  start: string,
  end: string,
  extra: Partial<Record<string, Date | null>> = {},
) {
  return {
    scheduledStartDateTime: null,
    scheduledEndDateTime: null,
    durationMinutes: null,
    actualStartDateTime: null,
    actualEndDateTime: null,
    ...extra,
    scheduledJob: {
      scheduledStartDateTime: at(start),
      scheduledEndDateTime: at(end),
      estimatedDurationMinutes: null,
    },
  };
}

function db(rows: unknown[]) {
  return { jobAllocation: { findMany: jest.fn().mockResolvedValue(rows) } };
}

const input = (now: string) => ({
  employeeId: 'emp-abeeha',
  now: at(now),
  timeZone: TZ,
  minutesBefore: 60,
  minutesAfter: 30,
});

describe('Shift-time sign-in for the Care app', () => {
  // Abeeha's day: 09:00–10:00 and 16:00–17:00 (December, so London = UTC).
  const day = [
    allocation('2026-12-15T09:00:00Z', '2026-12-15T10:00:00Z'),
    allocation('2026-12-15T16:00:00Z', '2026-12-15T17:00:00Z'),
  ];

  it('no visits today: refused, and told to contact the office', async () => {
    const d = await decideShiftLogin(db([]), input('2026-12-15T12:00:00Z'));
    expect(d).toMatchObject({ allowed: false, reason: 'NO_VISITS_TODAY' });
    expect(!d.allowed && d.message).toContain('no visits today');
  });

  it('from "minutes before" the first visit to "minutes after" the last: allowed (gaps included)', async () => {
    for (const now of [
      '2026-12-15T08:00:00Z',
      '2026-12-15T12:30:00Z',
      '2026-12-15T17:30:00Z',
    ]) {
      expect((await decideShiftLogin(db(day), input(now))).allowed).toBe(true);
    }
  });

  it('too early: refused, with the time the app opens', async () => {
    const d = await decideShiftLogin(db(day), input('2026-12-15T07:59:00Z'));
    expect(d).toMatchObject({ allowed: false, reason: 'BEFORE_SHIFT' });
    expect(!d.allowed && d.message).toContain('opens for you at 08:00');
  });

  it('too late: refused, with the time it closed', async () => {
    const d = await decideShiftLogin(db(day), input('2026-12-15T17:31:00Z'));
    expect(d).toMatchObject({ allowed: false, reason: 'AFTER_SHIFT' });
    expect(!d.allowed && d.message).toContain('closed for you at 17:30');
  });

  it("the carer's own times on a visit count, not the visit's", async () => {
    const own = [
      allocation('2026-12-15T09:00:00Z', '2026-12-15T10:00:00Z', {
        scheduledStartDateTime: at('2026-12-15T11:00:00Z'),
        scheduledEndDateTime: at('2026-12-15T12:00:00Z'),
      }),
    ];
    expect(
      (await decideShiftLogin(db(own), input('2026-12-15T09:30:00Z'))).allowed,
    ).toBe(false);
    expect(
      (await decideShiftLogin(db(own), input('2026-12-15T10:30:00Z'))).allowed,
    ).toBe(true);
  });

  it('a visit started and not finished keeps the carer in after the window', async () => {
    const late = [
      allocation('2026-12-15T16:00:00Z', '2026-12-15T17:00:00Z', {
        actualStartDateTime: at('2026-12-15T16:40:00Z'),
      }),
    ];
    expect(
      (await decideShiftLogin(db(late), input('2026-12-15T18:15:00Z'))).allowed,
    ).toBe(true);
  });

  it("only today's active allocations on live visits are read", async () => {
    const d = db(day);
    await decideShiftLogin(d, input('2026-12-15T12:00:00Z'));
    const [[{ where }]] = d.jobAllocation.findMany.mock.calls as [
      [{ where: Record<string, unknown> }],
    ];
    expect(where).toMatchObject({
      employeeId: 'emp-abeeha',
      deletedAt: null,
      isActive: true,
      status: { in: ['PENDING_CONFIRMATION', 'ALLOCATED', 'CONFIRMED'] },
      scheduledJob: {
        deletedAt: null,
        isActive: true,
        scheduledStartDateTime: {
          gte: at('2026-12-15T00:00:00Z'),
          lte: at('2026-12-15T23:59:59.999Z'),
        },
        status: { notIn: ['CANCELLED', 'CALLED_OFF', 'DRAFT'] },
      },
    });
  });

  it('the audit entry keeps the reason and the message the carer saw', () => {
    expect(
      shiftRefusalMetadata('acct-1', {
        reason: 'NO_VISITS_TODAY',
        message: 'You have no visits today…',
      }),
    ).toEqual({
      portalAccountId: 'acct-1',
      shiftRefusal: 'NO_VISITS_TODAY',
      opensAt: null,
      closesAt: null,
      message: 'You have no visits today…',
    });
  });
});
