import { NotFoundException } from '@nestjs/common';
import { FundersService } from './funders.service';
import { fundersVisibleFor, funderUsableFor, ORGANISATION_FUNDERS } from './funder-scope.util';

describe('private payer accounts stay on their own person (RP-19 follow-up)', () => {
  const prisma: any = {
    funder: { count: jest.fn().mockResolvedValue(0), findMany: jest.fn().mockResolvedValue([]) },
    $transaction: jest.fn((ops: Promise<unknown>[]) => Promise.all(ops)),
  };
  const orgScope = { fromRequestUser: jest.fn(() => ({ locationIds: ['loc-a'] })), assertServiceUserInScope: jest.fn() };
  const service = new FundersService(prisma, {} as never, orgScope as never);
  const actor: any = { id: 'u1' };

  beforeEach(() => jest.clearAllMocks());

  it('Settings → Funders and every picker list organisation funders only', async () => {
    await service.list({}, actor);
    expect(prisma.funder.findMany.mock.calls[0][0].where).toMatchObject({ deletedAt: null, AND: [ORGANISATION_FUNDERS] });
    expect(orgScope.assertServiceUserInScope).not.toHaveBeenCalled();
  });

  it("a person's own Funding tab also sees that person's payer account, after a branch-scope check", async () => {
    await service.list({ serviceUserId: 'su-1' }, actor);
    expect(orgScope.assertServiceUserInScope).toHaveBeenCalledWith({ locationIds: ['loc-a'] }, 'su-1');
    expect(prisma.funder.findMany.mock.calls[0][0].where.AND).toEqual([
      { OR: [{ privateClientServiceUserId: null }, { privateClientServiceUserId: 'su-1' }] },
    ]);
  });

  it('refuses another branch’s person', async () => {
    orgScope.assertServiceUserInScope.mockRejectedValueOnce(new NotFoundException('Service user not found'));
    await expect(service.list({ serviceUserId: 'su-x' }, actor)).rejects.toThrow('Service user not found');
  });

  it('a funding line can use an organisation funder or its own person’s payer account, not someone else’s', () => {
    expect(fundersVisibleFor(null)).toBe(ORGANISATION_FUNDERS);
    expect(funderUsableFor({ privateClientServiceUserId: null }, 'su-1')).toBe(true);
    expect(funderUsableFor({ privateClientServiceUserId: 'su-1' }, 'su-1')).toBe(true);
    expect(funderUsableFor({ privateClientServiceUserId: 'su-2' }, 'su-1')).toBe(false);
  });
});
