/**
 * RP-35 race: concurrent allocations can never take a payment past its amount or an invoice past its
 * total, and matchedAmount always equals the sum of live allocations. Runs against a real Postgres (row
 * locks and triggers cannot be faked), so it is skipped unless CAREFLOW_DB_RACE=1 and DATABASE_URL point
 * at a migrated database. It creates its own payments and invoice runs and removes them (test reset switch).
 *
 *   CAREFLOW_DB_RACE=1 npx jest src/billing/payment-allocation.race.spec.ts
 */
import { PrismaClient, Prisma } from '@prisma/client';
import { PaymentsService } from './payments.service';

const RUN = process.env.CAREFLOW_DB_RACE === '1' && !!process.env.DATABASE_URL;
const d = RUN ? describe : describe.skip;
const N = 6;

d('RP-35 payment allocation under concurrency (real database)', () => {
  jest.setTimeout(90_000);
  const url = process.env.DATABASE_URL ?? '';
  const prisma = new PrismaClient({
    datasources: { db: { url: `${url}${url.includes('?') ? '&' : '?'}connection_limit=${N + 4}&pool_timeout=30` } },
  });
  const service = new PaymentsService(prisma as never, { logAudit: jest.fn(async () => undefined) } as never);
  const runIds: string[] = [];
  const paymentIds: string[] = [];
  let userId: string;

  beforeAll(async () => {
    userId = (await prisma.user.findFirstOrThrow({ where: { deletedAt: null }, select: { id: true } })).id;
  });

  afterAll(async () => {
    await prisma.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(`SELECT set_config('careflow.allow_financial_reset', 'on', true)`);
      await tx.paymentAllocation.deleteMany({ where: { paymentId: { in: paymentIds } } });
      await tx.payment.deleteMany({ where: { id: { in: paymentIds } } });
      await tx.invoiceRunAuditEvent.deleteMany({ where: { invoiceRunId: { in: runIds } } });
      await tx.invoiceRun.deleteMany({ where: { id: { in: runIds } } });
    });
    await prisma.$disconnect();
  });

  async function newRun(netTotal: string) {
    const run = await prisma.invoiceRun.create({
      data: {
        periodLabel: `RP-35 race ${Date.now()}`,
        periodStart: new Date('2020-02-03'),
        periodEnd: new Date('2020-02-09'),
        status: 'SENT',
        netTotal: new Prisma.Decimal(netTotal),
        lockedAt: new Date(),
      },
    });
    runIds.push(run.id);
    return run;
  }

  async function newPayment(amount: string) {
    const p = await prisma.payment.create({
      data: { reference: `RP35-${Date.now()}-${Math.random()}`, paymentType: 'BANK_TRANSFER', amount: new Prisma.Decimal(amount), receivedDate: new Date('2020-02-10') },
    });
    paymentIds.push(p.id);
    return p;
  }

  async function liveSum(where: Prisma.PaymentAllocationWhereInput) {
    const agg = await prisma.paymentAllocation.aggregate({ where: { ...where, reversedAt: null }, _sum: { amount: true } });
    return agg._sum.amount ?? new Prisma.Decimal(0);
  }

  it('£1,000 allocated at the same moment to run A (£700) and run B (£600): one succeeds, never both', async () => {
    for (let round = 0; round < N; round++) {
      const payment = await newPayment('1000.00');
      const [a, b] = await Promise.all([newRun('700.00'), newRun('600.00')]);
      const results = await Promise.allSettled([
        service.addAllocation(userId, payment.id, { invoiceRunId: a.id, amount: 700 }),
        service.addAllocation(userId, payment.id, { invoiceRunId: b.id, amount: 600 }),
      ]);
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      const total = await liveSum({ paymentId: payment.id });
      expect(total.lte(new Prisma.Decimal('1000.00'))).toBe(true);
      const stored = await prisma.payment.findUniqueOrThrow({ where: { id: payment.id } });
      expect(new Prisma.Decimal(stored.matchedAmount).equals(total)).toBe(true);
    }
  });

  it('two payments of £500 to one £700 invoice at the same moment: the invoice is never over-paid', async () => {
    for (let round = 0; round < N; round++) {
      const run = await newRun('700.00');
      const [p1, p2] = await Promise.all([newPayment('500.00'), newPayment('500.00')]);
      const results = await Promise.allSettled([
        service.addAllocation(userId, p1.id, { invoiceRunId: run.id, amount: 500 }),
        service.addAllocation(userId, p2.id, { invoiceRunId: run.id, amount: 500 }),
      ]);
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      expect((await liveSum({ invoiceRunId: run.id })).lte(new Prisma.Decimal('700.00'))).toBe(true);
      const after = await prisma.invoiceRun.findUniqueOrThrow({ where: { id: run.id } });
      expect(after.status).toBe('PART_PAID');
    }
  });

  it('the database itself refuses an over-allocation written around the service', async () => {
    const run = await newRun('100.00');
    const payment = await newPayment('100.00');
    await prisma.paymentAllocation.create({ data: { paymentId: payment.id, invoiceRunId: run.id, amount: new Prisma.Decimal('60.00') } });
    const other = await newPayment('100.00');
    await expect(
      prisma.paymentAllocation.create({ data: { paymentId: other.id, invoiceRunId: run.id, amount: new Prisma.Decimal('40.01') } }),
    ).rejects.toThrow('OVER_ALLOCATION');
  });

  it('a reversal keeps the allocation, frees the balance, and an allocation cannot be deleted', async () => {
    const run = await newRun('100.00');
    const payment = await newPayment('100.00');
    await service.addAllocation(userId, payment.id, { invoiceRunId: run.id, amount: 100 });
    expect((await prisma.invoiceRun.findUniqueOrThrow({ where: { id: run.id } })).status).toBe('PAID');
    const alloc = await prisma.paymentAllocation.findFirstOrThrow({ where: { paymentId: payment.id } });
    await expect(prisma.paymentAllocation.delete({ where: { id: alloc.id } })).rejects.toThrow('ALLOCATION_HISTORY');
    await service.reverseAllocation(userId, payment.id, alloc.id, 'Allocated to the wrong invoice');
    const kept = await prisma.paymentAllocation.findUniqueOrThrow({ where: { id: alloc.id } });
    expect(kept).toMatchObject({ reversedById: userId, reversalReason: 'Allocated to the wrong invoice' });
    expect((await prisma.payment.findUniqueOrThrow({ where: { id: payment.id } })).matchStatus).toBe('UNMATCHED');
    expect((await prisma.invoiceRun.findUniqueOrThrow({ where: { id: run.id } })).status).toBe('SENT');
    // It can be allocated again (one live allocation per payment and invoice).
    await service.addAllocation(userId, payment.id, { invoiceRunId: run.id, amount: 40 });
    expect((await prisma.invoiceRun.findUniqueOrThrow({ where: { id: run.id } })).status).toBe('PART_PAID');
  });
});
