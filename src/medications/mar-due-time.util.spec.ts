import { chartEventDueHm } from '../medication-charts/medication-chart-rounds.util';
import {
  isOfficeUtcDue,
  marDue,
  marDueAt,
  marDueColumns,
} from './mar-due-time.util';

const TZ = 'Europe/London';
const office = (iso: string, slot?: string) => ({
  scheduledDateTime: new Date(iso),
  createdById: 'u1',
  timeGiven: null,
  schedule: slot ? { dueTime: slot } : null,
});

describe('M-7: when a MAR dose was due', () => {
  it.each([
    ['summer', '2026-07-14', '08:00', '2026-07-14T07:00:00.000Z'],
    ['winter', '2026-12-14', '08:00', '2026-12-14T08:00:00.000Z'],
    [
      'just after midnight in summer',
      '2026-07-14',
      '00:30',
      '2026-07-13T23:30:00.000Z',
    ],
    [
      'day the clocks go forward',
      '2026-03-29',
      '08:00',
      '2026-03-29T07:00:00.000Z',
    ],
    [
      'day the clocks go back',
      '2026-10-25',
      '08:00',
      '2026-10-25T08:00:00.000Z',
    ],
    [
      'before the change, clocks forward',
      '2026-03-29',
      '00:30',
      '2026-03-29T00:30:00.000Z',
    ],
    [
      'before the change, clocks back',
      '2026-10-25',
      '00:30',
      '2026-10-24T23:30:00.000Z',
    ],
  ])(
    'a new record in %s keeps its day, clock time and real instant',
    (_n, date, hm, iso) => {
      const saved = marDueColumns(date, hm, TZ);
      expect(saved.scheduledDateTime?.toISOString()).toBe(iso);
      expect(marDue(saved, TZ)).toEqual({ date, hm, at: new Date(iso) });
    },
  );

  it.each([
    ['2026-03-29', '01:30'],
    ['2026-10-25', '01:30'],
  ])(
    'a time that is skipped or happens twice (%s %s) still belongs to its own slot',
    (date, hm) => {
      const saved = marDueColumns(date, hm, TZ);
      expect(Number.isNaN(saved.scheduledDateTime!.getTime())).toBe(false);
      expect(marDue(saved, TZ)).toMatchObject({ date, hm });
    },
  );

  it('reads an old office record as the clock time it was saved with', () => {
    expect(marDue(office('2026-07-14T08:00:00.000Z', '08:00'), TZ)).toEqual({
      date: '2026-07-14',
      hm: '08:00',
      at: new Date('2026-07-14T07:00:00.000Z'),
    });
    // Blister pack: no slot, so who wrote it decides. 23:30 stays on its own day.
    expect(marDue(office('2026-07-14T23:30:00.000Z'), TZ)).toMatchObject({
      date: '2026-07-14',
      hm: '23:30',
    });
  });

  it('reads an old carer-app record as the real time, even after an office correction', () => {
    const carer = {
      scheduledDateTime: new Date('2026-07-14T07:00:00.000Z'),
      createdById: null,
      timeGiven: '08:05',
    };
    expect(marDue(carer, TZ)).toMatchObject({
      date: '2026-07-14',
      hm: '08:00',
    });
    expect(isOfficeUtcDue({ ...carer, createdById: 'u1' }, TZ)).toBe(false);
    expect(
      isOfficeUtcDue(office('2026-07-14T07:00:00.000Z', '08:00'), TZ),
    ).toBe(false);
  });

  it('changes nothing in winter', () => {
    const at = new Date('2026-12-14T08:00:00.000Z');
    expect(isOfficeUtcDue(office(at.toISOString(), '08:00'), TZ)).toBe(false);
    expect(marDueAt(office(at.toISOString()), TZ)).toEqual(at);
  });

  it('puts office and carer records of one dose in the same chart slot', () => {
    const day = '2026-07-14';
    const records = [
      office('2026-07-14T08:00:00.000Z'),
      {
        scheduledDateTime: new Date('2026-07-14T07:00:00.000Z'),
        timeGiven: '08:02',
      },
      marDueColumns(day, '08:00', TZ),
    ];
    expect(
      records.map((r) => [marDue(r, TZ)?.date, chartEventDueHm(r, TZ)]),
    ).toEqual(records.map(() => [day, '08:00']));
  });

  it('a dose with a day but no due time has none', () => {
    const saved = marDueColumns('2026-07-14', undefined, TZ);
    expect(saved.scheduledDateTime).toBeNull();
    expect(marDue(saved, TZ)).toEqual({
      date: '2026-07-14',
      hm: null,
      at: null,
    });
  });
});
