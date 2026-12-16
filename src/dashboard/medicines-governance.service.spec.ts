import { errorsPerThousand, MedicinesGovernanceService } from './medicines-governance.service';

describe('medicines governance (M-2)', () => {
  it('gives errors per 1,000 doses, and no figure when nothing was due', () => {
    expect(errorsPerThousand(3, 1200)).toBe(2.5);
    expect(errorsPerThousand(0, 1200)).toBe(0);
    expect(errorsPerThousand(2, 0)).toBeNull();
  });

  const build = (prisma: object, value: number | null = 7) =>
    new MedicinesGovernanceService(
      prisma as never,
      {} as never,
      {
        getOperationalTimezone: async () => 'Europe/London',
        getReviewSettings: async () => ({ medicationReviewDueSoonDays: 30 }),
      } as never,
      { value: async () => value } as never,
      { serviceUserWhere: () => ({}) } as never,
      {} as never,
    );
  const serviceUser = { id: 'su-1', firstName: 'Abeeha', lastName: 'Test', location: null };

  it('sorts agreements into overdue, due soon and in date, and lists covert packs with none', async () => {
    const inDays = (n: number) => new Date(new Date().setUTCHours(0, 0, 0, 0) + n * 86_400_000);
    const agreement = (id: string, n: number) => ({ id, decisionDate: inDays(-90), reviewDate: inDays(n), serviceUser, medication: { medicationName: id } });
    const service = build({
      medicationCovertAgreement: { findMany: async () => [agreement('a', -5), agreement('b', 10), agreement('c', 90)] },
      medicationPack: { findMany: async () => [{ id: 'p', name: 'Pack', serviceUser }] },
    });
    const { data } = await service.covert({} as never, {});
    expect(data.counts).toEqual({ inForce: 3, overdue: 1, dueSoon: 1, noAgreement: 1 });
    expect(data.items[0]).toMatchObject({ state: 'NO_AGREEMENT', reviewDate: null });
  });

  it('shows a controlled drug as due a count only when the office set how often', async () => {
    const medicine = { id: 'm', medicationName: 'Morphine', strength: '10mg', serviceUser, stockRecords: [] };
    const prisma = { serviceUserMedication: { findMany: async () => [medicine] } };
    expect((await build(prisma).controlledDrugs({} as never, {})).data.counts).toMatchObject({ total: 1, countDue: 1, neverCounted: 1 });
    expect((await build(prisma, null).controlledDrugs({} as never, {})).data.counts).toMatchObject({ withInterval: 0, countDue: 0, neverCounted: 1 });
  });
});
