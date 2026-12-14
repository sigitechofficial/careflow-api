import { findInactiveCarerIds } from './visit-plan-inactive-carers.util';

describe('findInactiveCarerIds', () => {
  const client = (rows: unknown[], inactiveStatus: { id: string } | null = { id: 'st-inactive' }) =>
    ({
      employee: { findMany: jest.fn().mockResolvedValue(rows) },
      employeeStatus: { findFirst: jest.fn().mockResolvedValue(inactiveStatus) },
    }) as never;

  it('returns suspended (inactive), deleted, Inactive-status and unknown carers', async () => {
    const result = await findInactiveCarerIds(
      client([
        { id: 'ok', isActive: true, deletedAt: null, personalDetail: { statusId: 'st-active' } },
        { id: 'suspended', isActive: false, deletedAt: null, personalDetail: { statusId: 'st-inactive' } },
        { id: 'deleted', isActive: true, deletedAt: new Date(), personalDetail: null },
        { id: 'status-off', isActive: true, deletedAt: null, personalDetail: { statusId: 'st-inactive' } },
      ]),
      ['ok', 'suspended', 'deleted', 'status-off', 'missing'],
    );
    expect([...result].sort()).toEqual(['deleted', 'missing', 'status-off', 'suspended']);
  });

  it('keeps active carers when there is no Inactive status', async () => {
    const result = await findInactiveCarerIds(
      client([{ id: 'ok', isActive: true, deletedAt: null, personalDetail: null }], null),
      ['ok'],
    );
    expect(result.size).toBe(0);
  });

  it('does not query for an empty list', async () => {
    const c = client([]);
    expect((await findInactiveCarerIds(c, [])).size).toBe(0);
    expect((c as unknown as { employee: { findMany: jest.Mock } }).employee.findMany).not.toHaveBeenCalled();
  });
});
