import { buildFunderSplitPreview, buildFundingSplits, formatPeriodLabel, type FundingSplitLine } from './billing-run.util';
import { FundingStatus } from '@prisma/client';

function fundingLine(overrides: Partial<FundingSplitLine> & { id: string }): FundingSplitLine {
  return {
    funderId: null,
    funderName: 'Funder',
    splitPercent: null,
    splitPriority: 1,
    isPrimary: false,
    ...overrides,
  };
}

describe('formatPeriodLabel (BL-2)', () => {
  const label = (a: string, b: string) => formatPeriodLabel(new Date(`${a}T00:00:00Z`), new Date(`${b}T00:00:00Z`));
  it('names a whole month, a week, and shows both dates for anything else', () => {
    expect(label('2026-11-01', '2026-11-30')).toBe('November 2026');
    expect(label('2028-02-01', '2028-02-29')).toBe('February 2028');
    expect(label('2026-11-24', '2026-11-30')).toBe('Week ending 30 Nov 2026');
    expect(label('2026-11-15', '2026-12-14')).toBe('15 Nov 2026 to 14 Dec 2026');
    expect(label('2026-11-30', '2026-11-30')).toBe('30 Nov 2026');
  });
});

describe('buildFunderSplitPreview', () => {
  it('returns null for a single funder', () => {
    expect(buildFunderSplitPreview(12.5, [fundingLine({ id: 'a', funderName: 'LA' })])).toBeNull();
  });

  it('splits across funders with configured percentages', () => {
    const preview = buildFunderSplitPreview(12.5, [
      fundingLine({ id: 'a', funderName: 'Croydon Council', splitPercent: 60, splitPriority: 1 }),
      fundingLine({ id: 'b', funderName: 'Family Funded', splitPercent: 40, splitPriority: 2 }),
    ]);
    expect(preview?.lines).toHaveLength(2);
    expect(preview?.lines[0]).toMatchObject({ funderName: 'Croydon Council', amount: 7.5, included: true });
    expect(preview?.lines[1]).toMatchObject({ funderName: 'Family Funded', amount: 5, included: true });
  });

  it('explains when only one funder has split %', () => {
    const preview = buildFunderSplitPreview(10, [
      fundingLine({ id: 'a', funderName: 'Croydon Council', splitPercent: 60, splitPriority: 1 }),
      fundingLine({ id: 'b', funderName: 'Family Funded', splitPercent: null, splitPriority: 2 }),
    ]);
    expect(preview?.lines[1]).toMatchObject({ included: false, amount: 0 });
    expect(preview?.lines[1]?.reason).toContain('No split %');
    expect(preview?.note).toContain('100%');
  });

  it('notes when funders have different charge cards', () => {
    const fundingChargeCardById = new Map([
      ['a', { id: 'card-la', name: 'Local Authority — Croydon Council' }],
      ['b', { id: 'card-family', name: 'charge card 2' }],
    ]);
    const preview = buildFunderSplitPreview(
      12.5,
      [
        fundingLine({ id: 'a', funderName: 'Croydon Council', splitPercent: 60, splitPriority: 1, isPrimary: true }),
        fundingLine({ id: 'b', funderName: 'Family Funded', splitPercent: 40, splitPriority: 2 }),
      ],
      {
        visitChargeCardId: 'card-la',
        visitChargeCardName: 'Local Authority — Croydon Council',
        fundingChargeCardById,
      },
    );
    expect(preview?.note).toContain('one gross charge');
    expect(preview?.lines[1]?.pricingNote).toContain('charge card 2');
    expect(preview?.lines[1]?.pricedWithVisitCard).toBe(false);
    expect(preview?.lines[0]?.pricedWithVisitCard).toBe(true);
  });
});

describe('buildFundingSplits', () => {
  it('ignores ended fundings', () => {
    const splits = buildFundingSplits([
      {
        id: 'a',
        funderId: '1',
        splitPercent: 60,
        splitPriority: 1,
        isPrimary: true,
        isActive: true,
        status: FundingStatus.ACTIVE,
        funder: { name: 'LA' },
      },
      {
        id: 'b',
        funderId: '2',
        splitPercent: 40,
        splitPriority: 2,
        isPrimary: false,
        isActive: true,
        status: FundingStatus.ENDED,
        funder: { name: 'Family' },
      },
    ]);
    expect(splits).toHaveLength(1);
  });
});
