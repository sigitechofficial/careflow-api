import {
  currentlyExpiredCertificates,
  lowestCompletion,
  rankAttentionCarers,
} from './learning-dashboard.util';

const now = new Date('2026-12-01T12:00:00Z');
const d = (s: string) => new Date(s);

describe('currentlyExpiredCertificates', () => {
  it('counts expired by status and by date', () => {
    const out = currentlyExpiredCertificates(
      [
        {
          id: 'a',
          employeeId: 'e1',
          courseId: 'c1',
          status: 'EXPIRED',
          expiresAt: d('2026-11-01'),
        },
        {
          id: 'b',
          employeeId: 'e2',
          courseId: 'c1',
          status: 'ACTIVE',
          expiresAt: d('2026-11-30'),
        },
        {
          id: 'c',
          employeeId: 'e3',
          courseId: 'c1',
          status: 'ACTIVE',
          expiresAt: d('2027-01-01'),
        },
        {
          id: 'n',
          employeeId: 'e4',
          courseId: 'c1',
          status: 'ACTIVE',
          expiresAt: null,
        },
      ],
      now,
    );
    expect(out.map((c) => c.id).sort()).toEqual(['a', 'b']);
  });

  it('ignores an expired certificate once a valid one exists for the same course', () => {
    const out = currentlyExpiredCertificates(
      [
        {
          id: 'old',
          employeeId: 'e1',
          courseId: 'c1',
          status: 'EXPIRED',
          expiresAt: d('2026-01-01'),
        },
        {
          id: 'new',
          employeeId: 'e1',
          courseId: 'c1',
          status: 'ACTIVE',
          expiresAt: d('2027-06-01'),
        },
      ],
      now,
    );
    expect(out).toEqual([]);
  });

  it('counts one per carer and course, the latest expiry', () => {
    const out = currentlyExpiredCertificates(
      [
        {
          id: 'y1',
          employeeId: 'e1',
          courseId: 'c1',
          status: 'EXPIRED',
          expiresAt: d('2025-01-01'),
        },
        {
          id: 'y2',
          employeeId: 'e1',
          courseId: 'c1',
          status: 'EXPIRED',
          expiresAt: d('2026-01-01'),
        },
        {
          id: 'z',
          employeeId: 'e1',
          courseId: 'c2',
          status: 'EXPIRED',
          expiresAt: d('2026-02-01'),
        },
      ],
      now,
    );
    expect(out.map((c) => c.id).sort()).toEqual(['y2', 'z']);
  });
});

describe('lowestCompletion', () => {
  it('drops empty and fully done groups and sorts lowest first, bigger gap on ties', () => {
    const out = lowestCompletion([
      { id: '1', title: 'A', assigned: 10, completed: 5 },
      { id: '2', title: 'B', assigned: 4, completed: 2 },
      { id: '3', title: 'C', assigned: 3, completed: 3 },
      { id: '4', title: 'D', assigned: 0, completed: 0 },
      { id: '5', title: 'E', assigned: 4, completed: 1 },
    ]);
    expect(out.map((g) => g.id)).toEqual(['5', '1', '2']);
    expect(out[0]).toMatchObject({ outstanding: 3, percent: 25 });
  });

  it('keeps only the limit', () => {
    const groups = Array.from({ length: 8 }, (_, i) => ({
      id: `${i}`,
      title: `T${i}`,
      assigned: 10,
      completed: i,
    }));
    expect(lowestCompletion(groups)).toHaveLength(5);
  });
});

describe('rankAttentionCarers', () => {
  const carers = [
    { name: 'Bea', overdue: 1, expired: 1 },
    { name: 'Ann', overdue: 0, expired: 2 },
    { name: 'Cal', overdue: 3, expired: 0 },
    { name: 'Dee', overdue: 0, expired: 0 },
  ];

  it('ranks by total issues then name', () => {
    expect(rankAttentionCarers(carers, 'ALL').map((c) => c.name)).toEqual([
      'Cal',
      'Ann',
      'Bea',
    ]);
  });

  it('filters by issue type', () => {
    expect(rankAttentionCarers(carers, 'OVERDUE').map((c) => c.name)).toEqual([
      'Cal',
      'Bea',
    ]);
    expect(rankAttentionCarers(carers, 'EXPIRED').map((c) => c.name)).toEqual([
      'Ann',
      'Bea',
    ]);
  });
});
