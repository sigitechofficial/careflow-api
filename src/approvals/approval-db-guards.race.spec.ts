/**
 * RP-37 database backstops, against a real Postgres (constraints and triggers cannot be faked). Skipped
 * unless CAREFLOW_DB_RACE=1 and DATABASE_URL point at a migrated database. Every check runs in a
 * transaction that is rolled back, so nothing is left behind.
 *
 *   CAREFLOW_DB_RACE=1 npx jest src/approvals/approval-db-guards.race.spec.ts
 */
import { randomUUID } from 'crypto';
import { PrismaClient, Prisma } from '@prisma/client';

const RUN = process.env.CAREFLOW_DB_RACE === '1' && !!process.env.DATABASE_URL;
const d = RUN ? describe : describe.skip;

class Rollback extends Error {}

d('RP-37 database guards (real database)', () => {
  jest.setTimeout(60_000);
  const prisma = new PrismaClient();
  afterAll(() => prisma.$disconnect());

  /** Runs `work` in a transaction that is always rolled back; returns the error `work` threw, if any. */
  async function inRollback(work: (tx: Prisma.TransactionClient) => Promise<void>): Promise<unknown> {
    let failure: unknown = null;
    await prisma
      .$transaction(async (tx) => {
        try {
          await work(tx);
        } catch (e) {
          failure = e;
        }
        throw new Rollback();
      })
      .catch((e) => {
        if (!(e instanceof Rollback)) throw e;
      });
    return failure;
  }

  async function savepoint<T>(tx: Prisma.TransactionClient, fn: () => Promise<T>): Promise<unknown> {
    await tx.$executeRawUnsafe('SAVEPOINT sp');
    try {
      await fn();
      await tx.$executeRawUnsafe('RELEASE SAVEPOINT sp');
      return null;
    } catch (e) {
      await tx.$executeRawUnsafe('ROLLBACK TO SAVEPOINT sp');
      return e;
    }
  }

  const baseRequest = (over: Record<string, unknown> = {}) => ({
    kind: 'INVOICE_RUN' as const,
    subjectType: 'InvoiceRun',
    subjectId: randomUUID(),
    title: 'DB guard test',
    snapshot: { a: 1 },
    snapshotHash: 'x',
    policy: { requireSecondPerson: true, threshold: null },
    requestedById: randomUUID(),
    preparedByIds: [] as string[],
    ...over,
  });

  it('a second-person approval by the maker, or by someone who prepared the record, is refused by the database', async () => {
    const maker = randomUUID();
    const preparer = randomUUID();
    const err = await inRollback(async (tx) => {
      const byMaker = await savepoint(tx, () =>
        tx.approvalRequest.create({
          data: baseRequest({ status: 'APPROVED', requestedById: maker, decidedById: maker, decidedAt: new Date(), decisionMode: 'SECOND_PERSON' }) as never,
        }),
      );
      expect(String(byMaker)).toContain('ApprovalRequest_checker_not_maker_check');
      const byPreparer = await savepoint(tx, () =>
        tx.approvalRequest.create({
          data: baseRequest({
            status: 'APPROVED',
            requestedById: maker,
            preparedByIds: [preparer],
            decidedById: preparer,
            decidedAt: new Date(),
            decisionMode: 'SECOND_PERSON',
          }) as never,
        }),
      );
      expect(String(byPreparer)).toContain('ApprovalRequest_checker_not_maker_check');
      const ok = await savepoint(tx, () =>
        tx.approvalRequest.create({
          data: baseRequest({ status: 'APPROVED', requestedById: maker, decidedById: randomUUID(), decidedAt: new Date(), decisionMode: 'SECOND_PERSON' }) as never,
        }),
      );
      expect(ok).toBeNull();
    });
    expect(err).toBeNull();
  });

  it('only one pending request per kind and record', async () => {
    const subjectId = randomUUID();
    const err = await inRollback(async (tx) => {
      await tx.approvalRequest.create({ data: baseRequest({ subjectId }) as never });
      const second = await savepoint(tx, () => tx.approvalRequest.create({ data: baseRequest({ subjectId }) as never }));
      expect(String(second)).toContain('Unique constraint failed on the fields: (`kind`,`subjectId`)');
    });
    expect(err).toBeNull();
  });

  it('approval history cannot be deleted, and a decided request cannot be changed', async () => {
    const err = await inRollback(async (tx) => {
      const r = await tx.approvalRequest.create({ data: baseRequest() as never });
      const del = await savepoint(tx, () => tx.approvalRequest.delete({ where: { id: r.id } }));
      expect(String(del)).toContain('APPROVAL_HISTORY');
      const rewrite = await savepoint(tx, () => tx.approvalRequest.update({ where: { id: r.id }, data: { snapshot: { a: 2 } } }));
      expect(String(rewrite)).toContain('APPROVAL_HISTORY');
      await tx.approvalRequest.update({
        where: { id: r.id },
        data: { status: 'REJECTED', decidedById: randomUUID(), decidedAt: new Date(), decisionReason: 'no' },
      });
      const reopen = await savepoint(tx, () => tx.approvalRequest.update({ where: { id: r.id }, data: { status: 'PENDING', decidedById: null, decidedAt: null } }));
      expect(String(reopen)).toContain('APPROVAL_HISTORY');
    });
    expect(err).toBeNull();
  });

  it('an issued (locked / sent) invoice run and its lines cannot be changed or deleted; payment progress still can', async () => {
    const err = await inRollback(async (tx) => {
      const run = await tx.invoiceRun.create({
        data: {
          periodLabel: 'DB guard test',
          periodStart: new Date('2020-01-06'),
          periodEnd: new Date('2020-01-12'),
          status: 'SENT',
          netTotal: new Prisma.Decimal('100.00'),
          lockedAt: new Date(),
        },
      });
      const su = await tx.serviceUser.findFirst({ select: { id: true } });
      const total = await savepoint(tx, () => tx.invoiceRun.update({ where: { id: run.id }, data: { netTotal: new Prisma.Decimal('90.00') } }));
      expect(String(total)).toContain('ISSUED_INVOICE');
      const reopen = await savepoint(tx, () => tx.invoiceRun.update({ where: { id: run.id }, data: { status: 'APPROVED' } }));
      expect(String(reopen)).toContain('ISSUED_INVOICE');
      const del = await savepoint(tx, () => tx.invoiceRun.delete({ where: { id: run.id } }));
      expect(String(del)).toContain('ISSUED_INVOICE');
      if (su) {
        const line = await savepoint(tx, () =>
          tx.invoiceRunLine.create({
            data: { invoiceRunId: run.id, serviceUserId: su.id, description: 'x', amount: new Prisma.Decimal('1.00'), lineType: 'ADJUSTMENT' },
          }),
        );
        expect(String(line)).toContain('ISSUED_INVOICE');
      }
      const paid = await savepoint(tx, () => tx.invoiceRun.update({ where: { id: run.id }, data: { status: 'PART_PAID' } }));
      expect(paid).toBeNull();
      // The test reset switch opens it (outside production only, see financial-controls.util).
      await tx.$executeRawUnsafe(`SELECT set_config('careflow.allow_financial_reset', 'on', true)`);
      const reset = await savepoint(tx, () => tx.invoiceRun.delete({ where: { id: run.id } }));
      expect(reset).toBeNull();
    });
    expect(err).toBeNull();
  });

  it('RP-07: a standard rate version and superseded charge card rates cannot be changed or deleted', async () => {
    const err = await inRollback(async (tx) => {
      const row = await tx.quoteStandardRate.create({
        data: { locationId: null, hourlyRate: new Prisma.Decimal('30.00'), version: 99, effectiveFrom: new Date('2099-01-01'), status: 'PENDING_APPROVAL', isActive: false },
      });
      const edit = await savepoint(tx, () => tx.quoteStandardRate.update({ where: { id: row.id }, data: { hourlyRate: new Prisma.Decimal('25.00') } }));
      expect(String(edit)).toContain('RATE_HISTORY');
      const del = await savepoint(tx, () => tx.quoteStandardRate.delete({ where: { id: row.id } }));
      expect(String(del)).toContain('RATE_HISTORY');
      const approve = await savepoint(tx, () => tx.quoteStandardRate.update({ where: { id: row.id }, data: { status: 'ACTIVE', isActive: true } }));
      expect(approve).toBeNull();
      const card = await tx.chargeCard.create({ data: { name: 'Guard test', code: `GUARD-${randomUUID().slice(0, 8)}`, effectiveFrom: new Date('2026-01-01') } });
      const old = await tx.chargeCardRule.create({ data: { chargeCardId: card.id, amount: new Prisma.Decimal('25'), version: 1, supersededAt: new Date() } });
      const change = await savepoint(tx, () => tx.chargeCardRule.update({ where: { id: old.id }, data: { amount: new Prisma.Decimal('20') } }));
      expect(String(change)).toContain('RATE_HISTORY');
      const remove = await savepoint(tx, () => tx.chargeCardRule.delete({ where: { id: old.id } }));
      expect(String(remove)).toContain('RATE_HISTORY');
    });
    expect(err).toBeNull();
  });

  it('L4-M5-006: a person cannot have two primary funding lines', async () => {
    const err = await inRollback(async (tx) => {
      const su = await tx.serviceUser.findFirstOrThrow({ where: { deletedAt: null }, select: { id: true } });
      const ft = await tx.fundingType.findFirstOrThrow({ select: { id: true } });
      await tx.serviceUserFunding.updateMany({ where: { serviceUserId: su.id }, data: { isPrimary: false } });
      await tx.serviceUserFunding.create({ data: { serviceUserId: su.id, fundingTypeId: ft.id, isPrimary: true, status: 'PENDING' } });
      const second = await savepoint(tx, () =>
        tx.serviceUserFunding.create({ data: { serviceUserId: su.id, fundingTypeId: ft.id, isPrimary: true, status: 'PENDING' } }),
      );
      expect(String(second)).toContain('Unique constraint failed');
    });
    expect(err).toBeNull();
  });
});
