import { BadRequestException } from '@nestjs/common';
import { FundingStatus, Prisma } from '@prisma/client';
import {
  assertFundingSplitCoverage,
  assertSplitPercentValue,
  findFundingSplitCoverageViolations,
  type SplitCoverageLine,
} from './funding-contract.util';
import { FundingSplitsService } from './funding-splits.service';
import { ServiceUserFundingService } from '../service-user-funding/service-user-funding.service';

const d = (iso: string) => new Date(`${iso}T00:00:00.000Z`);
const line = (
  id: string,
  splitPercent: number | string | null,
  startDate: string | null,
  endDate: string | null = null,
): SplitCoverageLine => ({
  id,
  label: id,
  startDate: startDate ? d(startDate) : null,
  endDate: endDate ? d(endDate) : null,
  splitPercent,
});

describe('RP-21 funding split coverage', () => {
  it('allows council to 31 Mar and private from 1 Apr, each at 100% (sequential lines)', () => {
    expect(
      findFundingSplitCoverageViolations([
        line('council', 100, '2027-01-01', '2027-03-31'),
        line('private', 100, '2027-04-01'),
      ]),
    ).toEqual([]);
  });

  it('refuses council 50% + client 30% where they overlap', () => {
    const v = findFundingSplitCoverageViolations([
      line('council', 50, '2027-01-01'),
      line('client', 30, '2027-01-01'),
    ]);
    expect(v).toHaveLength(1);
    expect(v[0]).toMatchObject({ from: '2027-01-01', to: null, totalPercent: '80.00', fundingIds: ['client', 'council'] });
    expect(v[0]!.message).toContain('= 80%');
  });

  it('refuses splits over 100% where they overlap', () => {
    const v = findFundingSplitCoverageViolations([line('a', 60, '2027-01-01'), line('b', 50, '2027-02-01')]);
    expect(v).toEqual([expect.objectContaining({ from: '2027-02-01', totalPercent: '110.00' })]);
  });

  it('accepts overlapping lines that total exactly 100%, in Decimal (33.33 + 33.33 + 33.34)', () => {
    expect(
      findFundingSplitCoverageViolations([
        line('a', '33.33', '2027-01-01'),
        line('b', '33.33', '2027-01-01'),
        line('c', '33.34', '2027-01-01'),
      ]),
    ).toEqual([]);
  });

  it('has no tolerance: 33.33 × 3 = 99.99 is refused', () => {
    const v = findFundingSplitCoverageViolations([
      line('a', '33.33', '2027-01-01'),
      line('b', '33.33', '2027-01-01'),
      line('c', '33.33', '2027-01-01'),
    ]);
    expect(v[0]!.totalPercent).toBe('99.99');
  });

  it('needs a split on every overlapping line once any of them has one', () => {
    const v = findFundingSplitCoverageViolations([line('council', 100, '2027-01-01'), line('private', null, '2027-01-01')]);
    expect(v).toEqual([expect.objectContaining({ linesWithoutSplit: ['private'] })]);
    expect(v[0]!.message).toContain('every line needs a split');
  });

  it('leaves overlapping lines with no splits at all alone (the primary line is billed)', () => {
    expect(findFundingSplitCoverageViolations([line('a', null, '2027-01-01'), line('b', null, null)])).toEqual([]);
  });

  it('does not constrain a range covered by one line (a share saved before its partner)', () => {
    expect(findFundingSplitCoverageViolations([line('council', 60, '2027-01-01')])).toEqual([]);
  });

  it('checks each overlapping range on its own (A Jan–Jun 50, B from Apr 50, C from Jul 50)', () => {
    expect(
      findFundingSplitCoverageViolations([
        line('a', 50, '2027-01-01', '2027-06-30'),
        line('b', 50, '2027-04-01'),
        line('c', 50, '2027-07-01'),
      ]),
    ).toEqual([]);
  });

  it('reports one merged range per set of lines, with inclusive last day', () => {
    const v = findFundingSplitCoverageViolations([line('a', 70, '2027-01-01', '2027-03-31'), line('b', 20, null)]);
    expect(v).toEqual([expect.objectContaining({ from: '2027-01-01', to: '2027-03-31', totalPercent: '90.00' })]);
  });

  it('ignores problems outside the changed line’s dates when a scope is given', () => {
    const lines = [
      line('old-a', 50, '2026-01-01', '2026-06-30'),
      line('old-b', 30, '2026-01-01', '2026-06-30'),
      line('new', 100, '2027-01-01'),
    ];
    expect(findFundingSplitCoverageViolations(lines, [{ startDate: d('2027-01-01'), endDate: null }])).toEqual([]);
    expect(findFundingSplitCoverageViolations(lines)).toHaveLength(1);
  });

  it('validates a split on its own: 0–100, two decimals', () => {
    expect(() => assertSplitPercentValue(101)).toThrow(BadRequestException);
    expect(() => assertSplitPercentValue(-1)).toThrow(BadRequestException);
    expect(() => assertSplitPercentValue('12.345')).toThrow(/two decimal places/);
    expect(() => assertSplitPercentValue(0)).not.toThrow();
    expect(() => assertSplitPercentValue(null)).not.toThrow();
  });

  it('assertFundingSplitCoverage reads only billable lines and throws a structured 400', async () => {
    const tx: any = {
      serviceUserFunding: {
        findMany: jest.fn().mockResolvedValue([
          { id: 'x', startDate: d('2027-01-01'), endDate: null, splitPercent: new Prisma.Decimal(50), funder: { name: 'Council' }, fundingType: null },
          { id: 'y', startDate: d('2027-01-01'), endDate: null, splitPercent: new Prisma.Decimal(30), funder: { name: 'Client' }, fundingType: null },
        ]),
      },
    };
    const err = await assertFundingSplitCoverage(tx, 'su1').catch((e) => e);
    expect(err).toBeInstanceOf(BadRequestException);
    expect(err.getResponse()).toMatchObject({ code: 'FUNDING_SPLIT_COVERAGE' });
    expect(err.getResponse().message).toContain('Council 50% + Client 30% = 80%');
    expect(tx.serviceUserFunding.findMany.mock.calls[0][0].where).toMatchObject({
      serviceUserId: 'su1',
      deletedAt: null,
      isActive: true,
      status: { notIn: [FundingStatus.ENDED, FundingStatus.REJECTED, FundingStatus.SUSPENDED] },
    });
  });
});

describe('RP-21 FundingSplitsService (change several splits in one transaction)', () => {
  const rows = new Map<string, any>();
  const tx: any = {
    $executeRaw: jest.fn(),
    serviceUserFunding: {
      findMany: jest.fn(async (args: any) => {
        if (args.select?.funder) {
          return [...rows.values()].map((r) => ({ ...r, funder: { name: r.id }, fundingType: null }));
        }
        return args.where.id.in.map((id: string) => rows.get(id)).filter(Boolean);
      }),
      update: jest.fn(async ({ where, data }: any) => {
        const r = rows.get(where.id);
        Object.assign(r, data);
        return r;
      }),
    },
  };
  const prisma: any = { $transaction: jest.fn((cb: any) => cb(tx)) };
  const audit = { logAudit: jest.fn() };
  const orgScope = { fromRequestUser: jest.fn(() => ({ locationIds: null })), assertServiceUserInScope: jest.fn() };
  const recon = { reEvaluateForServiceUser: jest.fn() };
  const service = new FundingSplitsService(prisma, audit as any, orgScope as any, recon as any);
  const actor: any = { id: 'u1' };

  beforeEach(() => {
    jest.clearAllMocks();
    rows.clear();
    rows.set('a', { id: 'a', splitPercent: new Prisma.Decimal(60), splitPriority: 1, startDate: d('2027-01-01'), endDate: null });
    rows.set('b', { id: 'b', splitPercent: new Prisma.Decimal(40), splitPriority: 2, startDate: d('2027-01-01'), endDate: null });
  });

  it('turns 60/40 into 70/30 in one step, under the person lock, and re-prices visits', async () => {
    const out = await service.updateSplits(actor, 'su1', {
      lines: [
        { fundingId: 'a', splitPercent: 70 },
        { fundingId: 'b', splitPercent: 30 },
      ],
    });
    expect(out.message).toBe('Funding splits updated');
    expect(tx.$executeRaw).toHaveBeenCalledTimes(1);
    expect(String(tx.$executeRaw.mock.calls[0][0].join('?'))).toContain('pg_advisory_xact_lock');
    expect(tx.$executeRaw.mock.calls[0][1]).toBe('service-user-funding:su1');
    expect(rows.get('a').splitPercent.toFixed(2)).toBe('70.00');
    expect(audit.logAudit).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'service_user_funding_splits_updated', recordId: 'su1' }),
    );
    expect(recon.reEvaluateForServiceUser).toHaveBeenCalledWith('su1');
  });

  it('refuses 70/40 (110%) and does not re-price', async () => {
    await expect(
      service.updateSplits(actor, 'su1', {
        lines: [
          { fundingId: 'a', splitPercent: 70 },
          { fundingId: 'b', splitPercent: 40 },
        ],
      }),
    ).rejects.toThrow(/= 110%/);
    expect(recon.reEvaluateForServiceUser).not.toHaveBeenCalled();
  });

  it('checks the person’s branch scope first and refuses lines from another person', async () => {
    orgScope.assertServiceUserInScope.mockRejectedValueOnce(new Error('Service user not found'));
    await expect(service.updateSplits(actor, 'su1', { lines: [{ fundingId: 'a', splitPercent: 100 }] })).rejects.toThrow(
      'Service user not found',
    );
    await expect(service.updateSplits(actor, 'su1', { lines: [{ fundingId: 'zzz', splitPercent: 100 }] })).rejects.toThrow(
      'Funding record not found',
    );
  });
});

describe('RP-21 single-line saves on the Funding tab', () => {
  const existing = { id: 'council', splitPercent: new Prisma.Decimal(50), startDate: d('2027-01-01'), endDate: null };
  const calls: string[] = [];
  const tx: any = {
    $executeRaw: jest.fn(async () => calls.push('lock')),
    serviceUserFunding: {
      updateMany: jest.fn(),
      create: jest.fn(async ({ data }: any) => {
        calls.push('create');
        return { id: 'client', ...data };
      }),
      findUnique: jest.fn(async () => null),
      findMany: jest.fn(async (args: any) => {
        if (args.select?.funder) {
          calls.push('check');
          return [
            { ...existing, funder: { name: 'Council' }, fundingType: null },
            { id: 'client', splitPercent: new Prisma.Decimal(30), startDate: d('2027-01-01'), endDate: null, funder: { name: 'Client' }, fundingType: null },
          ];
        }
        return [];
      }),
    },
  };
  const prisma: any = {
    serviceUser: { findFirst: jest.fn().mockResolvedValue({ id: 'su1' }) },
    fundingType: { findFirst: jest.fn().mockResolvedValue({ id: 'ft' }) },
    $transaction: jest.fn((cb: any) => cb(tx)),
  };
  // Company-wide actor: branch scope (RP-39) passes; this block tests the RP-21 split rule.
  const orgScope = { fromRequestUser: () => ({ locationIds: null }), assertServiceUserInScope: jest.fn() };
  const actor = { id: 'u1', permissions: [], roles: [] } as any;
  const service = new ServiceUserFundingService(prisma, { logAudit: jest.fn() } as any, { reEvaluateForServiceUser: jest.fn() } as any, orgScope as any, {} as any);

  it('locks the person, saves, then refuses a 30% line that overlaps a 50% line', async () => {
    await expect(
      service.createForServiceUser(actor, 'su1', { fundingTypeId: 'ft', splitPercent: 30, startDate: '2027-01-01' } as any),
    ).rejects.toThrow(/Council 50% \+ Client 30% = 80%/);
    expect(calls).toEqual(['lock', 'create', 'check']);
  });
});
