import { checkDoseGivenTime, doseDueAt } from './medication-dose-timing.util';

const TZ = 'Europe/London';

describe('dose due time (MD6)', () => {
  it('is the slot time on the visit day, in the organisation zone', () => {
    expect(
      doseDueAt(new Date('2026-12-10T07:45:00Z'), '08:00', TZ)?.toISOString(),
    ).toBe('2026-12-10T08:00:00.000Z');
    // Summer time: 08:00 London is 07:00 UTC.
    expect(
      doseDueAt(new Date('2026-07-10T06:45:00Z'), '08:00', TZ)?.toISOString(),
    ).toBe('2026-07-10T07:00:00.000Z');
  });
  it('a night visit takes the nearest day', () => {
    expect(
      doseDueAt(new Date('2026-12-10T23:30:00Z'), '00:15', TZ)?.toISOString(),
    ).toBe('2026-12-11T00:15:00.000Z');
  });
  it('no slot, no due time', () => {
    expect(doseDueAt(new Date(), null, TZ)).toBeNull();
    expect(doseDueAt(new Date(), 'morning', TZ)).toBeNull();
  });
});

describe('given time (MD4)', () => {
  const base = {
    now: new Date('2026-12-10T08:00:00Z'),
    clockInAt: new Date('2026-12-10T07:24:00Z'),
    rule: 'WITHIN_VISIT',
    maxMinutesBeforeClockIn: 120,
    note: null,
    timeZone: TZ,
  };
  it('03:00 for a 07:24 clock-in is refused, naming the clock-in time', () => {
    const r = checkDoseGivenTime({
      ...base,
      givenAt: new Date('2026-12-10T03:00:00Z'),
    });
    expect(r).toMatchObject({ ok: false, code: 'DOSE_TIME_BEFORE_CLOCK_IN' });
    expect(!r.ok && r.message).toContain('07:24');
  });
  it('between clock-in and now is fine; a few minutes either side too', () => {
    expect(
      checkDoseGivenTime({
        ...base,
        givenAt: new Date('2026-12-10T07:30:00Z'),
      }),
    ).toEqual({ ok: true, beforeClockIn: false });
    expect(
      checkDoseGivenTime({ ...base, givenAt: new Date('2026-12-10T07:21:00Z') })
        .ok,
    ).toBe(true);
    expect(
      checkDoseGivenTime({ ...base, givenAt: new Date('2026-12-10T08:04:00Z') })
        .ok,
    ).toBe(true);
  });
  it('the future is never accepted', () => {
    expect(
      checkDoseGivenTime({
        ...base,
        givenAt: new Date('2026-12-10T09:00:00Z'),
      }),
    ).toMatchObject({ code: 'DOSE_TIME_IN_FUTURE' });
  });
  it('"earlier with a note" needs the note and respects the limit', () => {
    const early = {
      ...base,
      rule: 'EARLIER_WITH_NOTE',
      givenAt: new Date('2026-12-10T06:30:00Z'),
    };
    expect(checkDoseGivenTime(early)).toMatchObject({
      code: 'DOSE_TIME_NOTE_REQUIRED',
    });
    expect(
      checkDoseGivenTime({
        ...early,
        note: 'Given by family before I arrived',
      }),
    ).toEqual({ ok: true, beforeClockIn: true });
    expect(
      checkDoseGivenTime({
        ...early,
        note: 'x',
        givenAt: new Date('2026-12-10T03:00:00Z'),
      }),
    ).toMatchObject({
      code: 'DOSE_TIME_BEFORE_CLOCK_IN',
    });
  });
});

