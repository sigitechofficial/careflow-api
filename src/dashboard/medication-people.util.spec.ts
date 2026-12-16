import {
  latestByServiceUser,
  resolveSupportLevels,
  reviewState,
  type SupportProfileTicks,
} from './medication-people.util';

const ticks = (
  serviceUserId: string,
  over: Partial<SupportProfileTicks> = {},
): SupportProfileTicks => ({
  serviceUserId,
  selfAdministersMedication: false,
  requiresPrompting: false,
  requiresSupervision: false,
  requiresCarerAdministration: false,
  familyMemberOrCarerSupportsMedication: false,
  ...over,
});
const answer = (serviceUserId: string, value: string) => ({
  textValue: null,
  selectedOptions: [value],
  submission: { serviceUserId },
});

describe('resolveSupportLevels (M-4)', () => {
  it('uses the assessment before the support profile, and the newest answer', () => {
    const r = resolveSupportLevels(
      new Set(['a', 'b']),
      [answer('a', 'level_2b'), answer('a', 'level_0')],
      [
        ticks('a', { requiresPrompting: true }),
        ticks('b', { requiresPrompting: true }),
      ],
    );
    expect(r.get('a')).toEqual({
      bucket: 'carerAdministers',
      source: 'assessment',
    });
    expect(r.get('b')).toEqual({ bucket: 'prompt', source: 'profile' });
  });

  it('never invents a level: an empty profile or an unknown answer leaves the gap', () => {
    const r = resolveSupportLevels(
      new Set(['a', 'b']),
      [answer('b', 'something_else')],
      [ticks('a')],
    );
    expect(r.size).toBe(0);
  });

  it('ignores people who are not on medication', () => {
    expect(
      resolveSupportLevels(new Set(), [answer('a', 'level_0')], []).size,
    ).toBe(0);
  });
});

describe('reviewState (M-2)', () => {
  const today = new Date('2026-12-16T00:00:00Z');
  const soon = new Date('2027-01-15T00:00:00Z');
  it.each([
    [undefined, 'NEVER_REVIEWED'],
    [null, 'NO_NEXT_DATE'],
    ['2026-12-15', 'OVERDUE'],
    ['2026-12-16', 'DUE_SOON'],
    ['2027-06-01', 'UP_TO_DATE'],
  ])('%s -> %s', (next, expected) => {
    const latest =
      next === undefined
        ? undefined
        : { nextReviewDate: next ? new Date(next) : null };
    expect(reviewState(latest, today, soon)).toBe(expected);
  });

  it('takes the first (newest) review per person', () => {
    const rows = [
      { serviceUserId: 'a', n: 1 },
      { serviceUserId: 'a', n: 2 },
    ];
    expect(latestByServiceUser(rows).get('a')?.n).toBe(1);
  });
});
