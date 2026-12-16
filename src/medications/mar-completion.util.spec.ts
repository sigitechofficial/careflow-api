import { completionPercent, countMarCompletion, medicineActiveAt, type CompletionEvent, type CompletionMedicine } from './mar-completion.util';

const settings = { requireCheckIn: true, windowMode: 'REASON' as const, windowMinutes: 60 };
const d = (s: string) => new Date(s);
const slot = (over: object = {}) => ({
  scheduleId: 'sch-1',
  dueTime: '08:00',
  daysOfWeek: [] as string[],
  from: d('2026-06-01T00:00:00Z'),
  until: null as Date | null,
  ...over,
});
const med = (over: object = {}) =>
  ({
    id: 'med-1',
    serviceUserId: 'su-1',
    medicationKind: 'REGULAR',
    status: 'ACTIVE',
    statusEndedAt: null,
    doseCoverageResolution: null,
    timeCritical: false,
    timeToleranceMinutes: 30,
    medicationPack: null,
    createdAt: d('2026-06-01T00:00:00Z'),
    deletedAt: null,
    startDate: d('2026-06-01T00:00:00Z'),
    endDate: null,
    schedulePattern: 'DAILY',
    frequencyIntervalDays: 1,
    statusChanges: [],
    slots: [slot()],
    ...over,
  }) as unknown as CompletionMedicine;
const event = (day: string, status: string, over: object = {}) =>
  ({
    serviceUserMedicationId: 'med-1',
    medicationScheduleId: 'sch-1',
    dueDate: d(`${day}T00:00:00Z`),
    dueTime: '08:00',
    schedule: { dueTime: '08:00' },
    scheduledDateTime: null,
    actualDateTime: null,
    status,
    ...over,
  }) as unknown as CompletionEvent;
const change = (from: string, to: string, at: string, reasonCode: string | null = null) => ({
  fromStatus: from,
  toStatus: to,
  reasonCode,
  effectiveAt: d(at),
  createdAt: d(at),
});
const DAYS = ['2026-07-01', '2026-07-02', '2026-07-03', '2026-07-04'];
const visits = (days = DAYS, startHm = '07:30', endHm = '08:30') =>
  new Map([['su-1', new Map(days.map((x) => [x, [{ startHm, endHm }]]))]]);
const run = (medicines: CompletionMedicine[], events: CompletionEvent[] = [], over: object = {}) =>
  countMarCompletion({
    medicines,
    events,
    visits: visits(),
    fromDay: DAYS[0],
    toDay: DAYS[3],
    now: d('2026-07-05T12:00:00Z'),
    timeZone: 'Europe/London',
    settings,
    ...over,
  });

describe('MAR completion (M-2)', () => {
  it('counts unrecorded and missed doses against completion; a refusal is a complete record', () => {
    const r = run([med()], [event(DAYS[0], 'GIVEN'), event(DAYS[1], 'REFUSED'), event(DAYS[2], 'MISSED')]);
    expect(r).toMatchObject({ due: 4, given: 1, notGiven: 1, missed: 1, noRecord: 1 });
    expect(completionPercent(r)).toBe(50);
  });

  it('never rounds a gap up to 100%, and has no figure with nothing due', () => {
    expect(completionPercent({ due: 10_000, given: 9_999, notGiven: 0 })).toBe(99.9);
    expect(completionPercent({ due: 0, given: 0, notGiven: 0 })).toBeNull();
  });

  it('waits until the dose window has passed, in the organisation’s time', () => {
    // 08:00 in July is 07:00 UTC; the 60 minute window ends 08:00 UTC.
    expect(run([med()], [], { now: d('2026-07-04T07:59:00Z') }).due).toBe(3);
    expect(run([med()], [], { now: d('2026-07-04T08:00:00Z') }).due).toBe(4);
  });

  it('leaves out doses no visit covered and shows them apart from family doses', () => {
    const some = { visits: visits([DAYS[0]]) };
    expect(run([med()], [], some)).toMatchObject({ due: 1, notOnVisit: 3, familyOrSelf: 0 });
    expect(run([med({ doseCoverageResolution: 'FAMILY_OR_SELF' })], [], some)).toMatchObject({ due: 1, notOnVisit: 0, familyOrSelf: 3 });
  });

  it('puts an overnight visit’s early dose on the next day', () => {
    const r = run([med({ slots: [slot({ dueTime: '02:00' })] })], [], { visits: visits([DAYS[0]], '22:00', '06:00') });
    expect(r).toMatchObject({ due: 1, notOnVisit: 3 });
  });

  it('counts a slot only while it existed, and reads a record made on the slot it replaced', () => {
    const changed = d('2026-07-03T00:00:00Z');
    const m = med({ slots: [slot({ scheduleId: 'old', until: changed }), slot({ scheduleId: 'new', from: changed })] });
    const r = run([m], [event(DAYS[0], 'GIVEN', { medicationScheduleId: 'old' }), event(DAYS[2], 'GIVEN', { medicationScheduleId: 'new' })]);
    expect(r).toMatchObject({ due: 4, given: 2, noRecord: 2 });
    expect(run([med({ slots: [slot({ from: changed })] })]).due).toBe(2);
  });

  it('stops at a pause and starts again after it', () => {
    const statusChanges = [change('ACTIVE', 'PAUSED', '2026-07-02T00:00:00Z'), change('PAUSED', 'ACTIVE', '2026-07-04T00:00:00Z')];
    expect(run([med({ statusChanges })]).due).toBe(2);
  });

  it('leaves out a medicine whose pause date is not on record, and one entered in error', () => {
    const paused = run([med({ status: 'PAUSED' })]);
    expect(paused.due).toBe(0);
    expect([...paused.unclearStatus]).toEqual(['med-1']);
    const wrong = run([med({ status: 'CANCELLED', statusChanges: [change('ACTIVE', 'CANCELLED', '2026-07-04T12:00:00Z', 'ENTERED_IN_ERROR')] })]);
    expect(wrong.due).toBe(0);
  });

  it('ends at the end time when a medicine was stopped without a dated change', () => {
    const m = med({ status: 'ENDED', statusEndedAt: d('2026-07-03T00:00:00Z') });
    expect(medicineActiveAt(m, d('2026-07-02T07:00:00Z'))).toBe(true);
    expect(medicineActiveAt(m, d('2026-07-03T07:00:00Z'))).toBe(false);
  });

  it('counts medicines with no set time instead of inventing a dose, and ignores as-needed ones', () => {
    const r = run([med({ slots: [slot({ dueTime: null })] }), med({ id: 'med-2', medicationKind: 'PRN', slots: [] })]);
    expect(r.due).toBe(0);
    expect([...r.noSetTime]).toEqual(['med-1']);
  });
});
