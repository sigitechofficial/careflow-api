import { lastVisibleVisitDay } from './future-visits-limit';

const db = (days: number | null) => ({
  organisationGeneralSettings: { findFirst: async () => (days === null ? null : { domFutureVisitsDays: days }) },
});

describe('future visits in the Care app (SET-2)', () => {
  it('has no limit at 0 or with no settings', async () => {
    expect(await lastVisibleVisitDay(db(0), '2026-12-16')).toBeNull();
    expect(await lastVisibleVisitDay(db(null), '2026-12-16')).toBeNull();
  });
  it('shows today and the next N days', async () => {
    expect(await lastVisibleVisitDay(db(14), '2026-12-25')).toBe('2027-01-08');
  });
});
