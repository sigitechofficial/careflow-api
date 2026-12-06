import { Prisma } from '@prisma/client';
import { allocateFundingSplits, allocateLargestRemainder } from './funding-split-allocation.util';
import { calculatePerFunderChargeAmounts } from './multi-funder-charge.util';
import { splitAmount } from './billing-run.util';

/**
 * RP-21 (remainder): shares of a charge are allocated by largest remainder in Decimal, so they always sum
 * to the total to the penny, and a charge whose splits on its day do not total 100% is not billed.
 */
const D = (v: string) => new Prisma.Decimal(v);
const money = (xs: Prisma.Decimal[]) => xs.map((x) => x.toFixed(2));
const line = (id: string, splitPercent: string | null, over: Record<string, any> = {}) => ({
  id,
  funderId: `f-${id}`,
  funderName: id === 'council' ? 'Kent Council' : 'Grace Hughes',
  splitPercent: splitPercent == null ? null : D(splitPercent),
  splitPriority: id === 'council' ? 1 : 2,
  isPrimary: id === 'council',
  ...over,
});

describe('RP-21 largest-remainder allocation', () => {
  it('always sums to the total to the penny; the spare pennies go to the largest remainders (ties: split order)', () => {
    expect(money(allocateLargestRemainder(D('100.00'), [D('1'), D('1'), D('1')]))).toEqual(['33.34', '33.33', '33.33']);
    expect(money(allocateLargestRemainder(D('10.00'), [D('33.33'), D('33.33'), D('33.34')]))).toEqual(['3.33', '3.33', '3.34']);
    expect(money(allocateLargestRemainder(D('0.05'), [D('60'), D('40')]))).toEqual(['0.03', '0.02']);
    expect(money(allocateLargestRemainder(D('-20.01'), [D('50'), D('50')]))).toEqual(['-10.01', '-10.00']);
    const parts = allocateLargestRemainder(D('123.45'), [D('12.5'), D('37.5'), D('50')]);
    expect(parts.reduce((s, x) => s.plus(x), D('0')).toFixed(2)).toBe('123.45');
  });

  it('a complete split (exactly 100%) is shared exactly; the old "last funder absorbs it" rule is gone', () => {
    const r = allocateFundingSplits(D('25.01'), [line('council', '60'), line('client', '40')], '2027-04-05');
    expect(r.issue).toBeNull();
    expect(r.shares.map((s) => [s.line.id, s.amount.toFixed(2)])).toEqual([
      ['council', '15.01'],
      ['client', '10.00'],
    ]);
  });

  it('splits that do not total 100% on the day are refused (the visit becomes an exception), naming the gap', () => {
    const r = allocateFundingSplits(D('100'), [line('council', '50'), line('client', '30')], '2027-04-05');
    expect(r.shares).toEqual([]);
    expect(r.issue).toBe(
      'Funding splits in force on 2027-04-05 total 80.00% (Kent Council 50.00%, Grace Hughes 30.00%). They must total exactly 100% before the charge can be billed (Funding tab)',
    );
    expect(allocateFundingSplits(D('100'), [line('council', '60'), line('client', null)], '2027-04-05').issue).toMatch(/total 60.00%/);
  });

  it('one line in force pays it all; several without a split % go to the single primary, else an issue', () => {
    expect(allocateFundingSplits(D('20'), [line('client', '40')]).shares[0]!.amount.toFixed(2)).toBe('20.00');
    expect(allocateFundingSplits(D('20'), [line('council', null), line('client', null)]).shares[0]!.line.id).toBe('council');
    expect(
      allocateFundingSplits(D('20'), [line('council', null, { isPrimary: false }), line('client', null)], '2027-04-05').issue,
    ).toMatch(/none has a split % or is primary/);
  });

  it('per-funder pricing is exact: card price × split %, rounded once, summed exactly', () => {
    const res = calculatePerFunderChargeAmounts([
      { fundingId: 'council', funderId: 'f-c', funderName: 'Kent', splitPercent: 60, splitPriority: 1, isPrimary: true, isActive: true, status: 'ACTIVE', chargeCardId: 'card-la', cardGrossAmount: 20.05 },
      { fundingId: 'client', funderId: 'f-g', funderName: 'Grace', splitPercent: 40, splitPriority: 2, isPrimary: false, isActive: true, status: 'ACTIVE', chargeCardId: 'card-q', cardGrossAmount: 18.35 },
    ] as any)!;
    // 20.05 × 60% = 12.03; 18.35 × 40% = 7.34 (float maths gave 7.339999… → 7.34 / 12.03 by luck only)
    expect(res.lines.map((l) => l.amount)).toEqual([12.03, 7.34]);
    expect(res.totalAmount).toBe(19.37);
  });

  it('the funder split preview no longer lets the last funder absorb a difference', () => {
    const preview = splitAmount(100, [
      { id: 'council', funderId: 'f-c', funderName: 'Kent', splitPercent: 33.33, splitPriority: 1, isPrimary: true },
      { id: 'a', funderId: 'f-a', funderName: 'A', splitPercent: 33.33, splitPriority: 2, isPrimary: false },
      { id: 'b', funderId: 'f-b', funderName: 'B', splitPercent: 33.34, splitPriority: 3, isPrimary: false },
    ]);
    expect(preview.map((p) => p.amount)).toEqual([33.33, 33.33, 33.34]);
  });
});
