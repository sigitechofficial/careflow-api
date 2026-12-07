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
  let serviceUserId: string;
  let seq = 900000 + Math.floor(Math.random() * 90000);

  beforeAll(async () => {
    userId = (await prisma.user.findFirstOrThrow({ where: { deletedAt: null }, select: { id: true } })).id;
    serviceUserId = (await prisma.serviceUser.findFirstOrThrow({ where: { deletedAt: null }, select: { id: true } })).id;
  });

  afterAll(async () => {
    await prisma.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(`SELECT set_config('careflow.allow_financial_reset', 'on', true)`);
      await tx.paymentAllocation.deleteMany({ where: { paymentId: { in: paymentIds } } });
      await tx.payment.deleteMany({ where: { id: { in: paymentIds } } });
      await tx.invoiceRunAuditEvent.deleteMany({ where: { invoiceRunId: { in: runIds } } });
      await tx.invoiceDocument.deleteMany({ where: { invoiceRunId: { in: runIds } } });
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
    // RP-34: money is allocated to one payer's invoice on the run.
    seq += 1;
    const doc = await prisma.invoiceDocument.create({
      data: {
        invoiceRunId: run.id,
        serviceUserId,
        payerKey: 'direct',
        total: new Prisma.Decimal(netTotal),
        invoiceNumber: `RACE-${seq}`,
        sequenceValue: seq,
        invoiceDate: new Date('2020-02-10'),
      },
    });
    return { ...run, docId: doc.id };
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
        service.addAllocation(userId, payment.id, { invoiceDocumentId: a.docId, amount: 700 }),
        service.addAllocation(userId, payment.id, { invoiceDocumentId: b.docId, amount: 600 }),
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
        service.addAllocation(userId, p1.id, { invoiceDocumentId: run.docId, amount: 500 }),
        service.addAllocation(userId, p2.id, { invoiceDocumentId: run.docId, amount: 500 }),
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
    await prisma.paymentAllocation.create({ data: { paymentId: payment.id, invoiceRunId: run.id, invoiceDocumentId: run.docId, amount: new Prisma.Decimal('60.00') } });
    const other = await newPayment('100.00');
    await expect(
      prisma.paymentAllocation.create({ data: { paymentId: other.id, invoiceRunId: run.id, invoiceDocumentId: run.docId, amount: new Prisma.Decimal('40.01') } }),
    ).rejects.toThrow('OVER_ALLOCATION');
  });

  it('a reversal keeps the allocation, frees the balance, and an allocation cannot be deleted', async () => {
    const run = await newRun('100.00');
    const payment = await newPayment('100.00');
    await service.addAllocation(userId, payment.id, { invoiceDocumentId: run.docId, amount: 100 });
    expect((await prisma.invoiceRun.findUniqueOrThrow({ where: { id: run.id } })).status).toBe('PAID');
    const alloc = await prisma.paymentAllocation.findFirstOrThrow({ where: { paymentId: payment.id } });
    await expect(prisma.paymentAllocation.delete({ where: { id: alloc.id } })).rejects.toThrow('ALLOCATION_HISTORY');
    await service.reverseAllocation(userId, payment.id, alloc.id, 'Allocated to the wrong invoice');
    const kept = await prisma.paymentAllocation.findUniqueOrThrow({ where: { id: alloc.id } });
    expect(kept).toMatchObject({ reversedById: userId, reversalReason: 'Allocated to the wrong invoice' });
    expect((await prisma.payment.findUniqueOrThrow({ where: { id: payment.id } })).matchStatus).toBe('UNMATCHED');
    expect((await prisma.invoiceRun.findUniqueOrThrow({ where: { id: run.id } })).status).toBe('SENT');
    // It can be allocated again (one live allocation per payment and invoice).
    await service.addAllocation(userId, payment.id, { invoiceDocumentId: run.docId, amount: 40 });
    expect((await prisma.invoiceRun.findUniqueOrThrow({ where: { id: run.id } })).status).toBe('PART_PAID');
  });

  it('RP-34: a council remittance pays only the council invoice; a part payment makes that invoice Part paid', async () => {
    const run = await newRun('150.00');
    // The same person on the run: the council pays £100, the family £50 (two invoices, two numbers).
    seq += 1;
    const family = await prisma.invoiceDocument.create({
      data: { invoiceRunId: run.id, serviceUserId, payerKey: 'family-test', total: new Prisma.Decimal('50.00'), invoiceNumber: `RACE-${seq}`, sequenceValue: seq, invoiceDate: new Date('2020-02-10') },
    });
    await prisma.invoiceDocument.update({ where: { id: run.docId }, data: { total: new Prisma.Decimal('100.00') } });
    const remittance = await newPayment('60.00');
    await service.addAllocation(userId, remittance.id, { invoiceDocumentId: run.docId, amount: 60 });
    const council = await prisma.invoiceDocument.findUniqueOrThrow({ where: { id: run.docId } });
    expect(council).toMatchObject({ status: 'PART_PAID' });
    expect(new Prisma.Decimal(council.paidAmount).toFixed(2)).toBe('60.00');
    expect((await prisma.invoiceDocument.findUniqueOrThrow({ where: { id: family.id } })).status).toBe('OPEN');
    expect((await prisma.invoiceRun.findUniqueOrThrow({ where: { id: run.id } })).status).toBe('PART_PAID');
    // More than the council invoice's outstanding balance is refused, even with money left on the payment.
    const big = await newPayment('100.00');
    await expect(service.addAllocation(userId, big.id, { invoiceDocumentId: run.docId, amount: 40.01 })).rejects.toThrow('outstanding balance');
    await service.addAllocation(userId, big.id, { invoiceDocumentId: run.docId, amount: 40 });
    await service.addAllocation(userId, big.id, { invoiceDocumentId: family.id, amount: 50 });
    expect((await prisma.invoiceDocument.findUniqueOrThrow({ where: { id: run.docId } })).status).toBe('PAID');
    expect((await prisma.invoiceRun.findUniqueOrThrow({ where: { id: run.id } })).status).toBe('PAID');
  });
});
