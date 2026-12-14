/**
 * RP-14 against a real Postgres: one DRAFT onboarding care package per person (partial unique index).
 * Skipped unless CAREFLOW_DB_RACE=1 and DATABASE_URL point at a migrated database. Everything runs in
 * a transaction that is rolled back.
 *
 *   CAREFLOW_DB_RACE=1 npx jest src/service-user-visit-plans/onboarding-draft.db.spec.ts
 */
import { PrismaClient } from '@prisma/client';

const RUN = process.env.CAREFLOW_DB_RACE === '1' && !!process.env.DATABASE_URL;
const d = RUN ? describe : describe.skip;

d('RP-14 one onboarding draft per person (real database)', () => {
  const prisma = new PrismaClient();
  afterAll(() => prisma.$disconnect());

  it('the database refuses a second DRAFT onboarding package; an ordinary draft or an active one is fine', async () => {
    const su = await prisma.serviceUser.findFirstOrThrow({ where: { deletedAt: null }, select: { id: true } });
    const outcome = await prisma
      .$transaction(async (tx) => {
        await tx.serviceUserVisitPlan.updateMany({ where: { serviceUserId: su.id, onboarding: true, status: 'DRAFT' }, data: { onboarding: false } });
        const base = { serviceUserId: su.id, status: 'DRAFT' as const, effectiveFrom: new Date(), weeklyContractedHours: '10', notes: 'RP-14 db spec' };
        await tx.serviceUserVisitPlan.create({ data: { ...base, onboarding: true } });
        await tx.serviceUserVisitPlan.create({ data: { ...base, onboarding: false } });
        await tx.serviceUserVisitPlan.create({ data: { ...base, onboarding: true, status: 'ACTIVE' } });
        const second = await tx.serviceUserVisitPlan.create({ data: { ...base, onboarding: true } }).then(() => 'created', (e: Error) => e.message);
        throw new Error(`ROLLBACK:${second}`);
      })
      .catch((e: Error) => e.message);
    expect(outcome).toMatch(/^ROLLBACK:/);
    expect(outcome).toMatch(/Unique constraint/);
  });
});
