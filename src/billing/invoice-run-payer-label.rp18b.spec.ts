import { InvoiceRunsService, linePayerName } from './invoice-runs.service';

/** RP-18 follow-up: a line no funding covered never reads as if the family pays. */
describe('payer shown for a run line', () => {
  it('funder, direct / family, or no funding on the day', () => {
    expect(linePayerName('Croydon Council', { funderId: 'f1', serviceUserFundingId: 'l1', exceptionMessage: null })).toBe('Croydon Council');
    expect(linePayerName(null, { funderId: null, serviceUserFundingId: 'l2', exceptionMessage: null })).toBe('Direct / family');
    expect(
      linePayerName(null, { funderId: null, serviceUserFundingId: null, exceptionMessage: 'No funding in force on 2026-12-05' }),
    ).toBe('No funding on 2026-12-05');
    expect(
      linePayerName(null, {
        funderId: null,
        serviceUserFundingId: null,
        exceptionMessage: 'Funding on 2026-12-05 is unclear (Kent Council: …). Add the dates to the funding line',
      }),
    ).toBe('Funding unclear on 2026-12-05');
  });

  it('keeps "no funding" lines apart from direct / family lines in the run summaries', () => {
    const s = Object.create(InvoiceRunsService.prototype) as InvoiceRunsService;
    const line = (funderName: string, amountValue: number) => ({
      funderId: null,
      funderName,
      funderCode: null,
      serviceUserId: 'su-1',
      serviceUserName: 'Robert Chen',
      serviceUserNumber: null,
      visitRef: 'V1',
      description: 'Visit',
      minutes: 60,
      splitPercent: null,
      amount: `£${amountValue}`,
      amountValue,
      exceptionMessage: null,
    });
    const groups = (s as any).buildFunderSummaries([line('Direct / family', 20), line('No funding on 2026-12-05', 0)]);
    expect(groups.map((g: any) => g.funderName).sort()).toEqual(['Direct / family', 'No funding on 2026-12-05']);
  });
});
