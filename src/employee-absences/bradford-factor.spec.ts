import { bradfordFactor, loadBradfordFactors } from './bradford-factor';

const TODAY = new Date('2026-12-16T12:00:00Z');
const span = (from: string, to = from) => ({ from: new Date(`${from}T09:00:00Z`), to: new Date(`${to}T17:00:00Z`) });

describe('Bradford factor (SET-2)', () => {
  it('is spells × spells × days', () => {
    expect(bradfordFactor([span('2026-11-02', '2026-11-11')], TODAY)).toEqual({ score: 10, spells: 1, days: 10 });
    expect(bradfordFactor([span('2026-03-02'), span('2026-05-04'), span('2026-09-07')], TODAY)).toEqual({ score: 27, spells: 3, days: 3 });
  });
  it('counts records that overlap or follow on as one spell, and no day twice', () => {
    expect(bradfordFactor([span('2026-11-04', '2026-11-06'), span('2026-11-02', '2026-11-04'), span('2026-11-07')], TODAY)).toEqual({ score: 6, spells: 1, days: 6 });
  });
  it('leaves out days over 52 weeks ago and days still to come', () => {
    expect(bradfordFactor([span('2025-11-01', '2025-11-05'), span('2026-12-15', '2026-12-20')], TODAY)).toEqual({ score: 2, spells: 1, days: 2 });
    expect(bradfordFactor([], TODAY)).toEqual({ score: 0, spells: 0, days: 0 });
  });
  it('is not worked out while the setting is off', async () => {
    const findMany = jest.fn();
    const prisma = { organisationGeneralSettings: { findUnique: async () => ({ calculateSicknessBradfordScale: false }) }, employeeAbsenceRecord: { findMany } };
    expect(await loadBradfordFactors(prisma as never, ['e'])).toBeNull();
    expect(findMany).not.toHaveBeenCalled();
  });
});
