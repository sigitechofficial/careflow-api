import { summariseMockActions, ukDayKey } from './cqc-mock-action-summary.util';

describe('summariseMockActions', () => {
  // 10:00 UK time on 9 Dec 2026 (GMT, so UTC is the same).
  const now = new Date('2026-12-09T10:00:00Z');

  it('counts overdue, due soon and undated open actions by UK day', () => {
    const s = summariseMockActions(
      [
        { dueAt: new Date('2026-12-08T12:00:00Z') }, // yesterday: overdue
        { dueAt: new Date('2026-12-09T00:00:00Z') }, // today: due soon, not overdue
        { dueAt: new Date('2026-12-23T12:00:00Z') }, // in 14 days: due soon
        { dueAt: new Date('2026-12-24T12:00:00Z') }, // in 15 days: neither
        { dueAt: null },
      ],
      now,
    );
    expect(s).toEqual({ open: 5, overdue: 1, dueSoon: 2, noDueDate: 1 });
  });

  it('uses the UK day in summer time, not the UTC day', () => {
    // 23:30 UTC on 30 Jun is 00:30 on 1 Jul in the UK (BST).
    expect(ukDayKey(new Date('2026-06-30T23:30:00Z'))).toBe('2026-07-01');
    const s = summariseMockActions(
      [{ dueAt: new Date('2026-06-30T23:30:00Z') }], // due 1 Jul (UK)
      new Date('2026-07-01T09:00:00Z'),
    );
    expect(s.overdue).toBe(0);
    expect(s.dueSoon).toBe(1);
  });

  it('is all zeros with nothing open', () => {
    expect(summariseMockActions([], now)).toEqual({ open: 0, overdue: 0, dueSoon: 0, noDueDate: 0 });
  });
});
