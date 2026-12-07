/**
 * RP-27 invoice corrections against a real Postgres (triggers, sequences and row locks cannot be faked).
 * Skipped unless CAREFLOW_DB_RACE=1. Creates its own runs and invoices and removes them (test reset switch).
 *
 *   CAREFLOW_DB_RACE=1 npx jest src/billing/invoice-corrections.race.spec.ts
 */
import { PrismaClient, Prisma } from '@prisma/client';
import { ApprovalsService } from '../approvals/approvals.service';
import { OrgScopeService } from '../common/org-scope/org-scope.service';
import { InvoiceCorrectionsService } from './invoice-corrections.service';
import { PaymentsService } from './payments.service';

const RUN = process.env.CAREFLOW_DB_RACE === '1' && !!process.env.DATABASE_URL;
const d = RUN ? describe : describe.skip;

d('RP-27 invoice corrections (real database)', () => {
  jest.setTimeout(90_000);
  const prisma = new PrismaClient();
  const audit = { logAudit: jest.fn(async () => undefined) };
  const approvals = new ApprovalsService(prisma as never, audit as never, new OrgScopeService(prisma as never));
  const corrections = new InvoiceCorrectionsService(prisma as never, approvals, audit as never);
  corrections.onModuleInit();
  const payments = new PaymentsService(prisma as never, audit as never);
  const runIds: string[] = [];
  const paymentIds: string[] = [];
  let maker: any;
  let checker: any;
  let serviceUserId: string;
  let seq = 800000 + Math.floor(Math.random() * 90000);

  beforeAll(async () => {
    const users = await prisma.user.findMany({ where: { deletedAt: null }, select: { id: true }, take: 2 });
    maker = { id: users[0]!.id, roles: [], permissions: ['billing.invoices.correct'], assignedLocationIds: null };
    checker = { id: users[1]!.id, roles: [], permissions: ['billing.invoices.credit_approve'], assignedLocationIds: null };
    serviceUserId = (await prisma.serviceUser.findFirstOrThrow({ where: { deletedAt: null }, select: { id: true } })).id;
  });

  afterAll(async () => {
    await prisma.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(`SELECT set_config('careflow.allow_financial_reset', 'on', true)`);
      const docIds = (await tx.invoiceDocument.findMany({ where: { invoiceRunId: { in: runIds } }, select: { id: true } })).map((x) => x.id);
      const notes = await tx.creditNote.findMany({ where: { invoiceDocumentId: { in: docIds } }, select: { id: true } });
      await tx.approvalRequest.deleteMany({ where: { subjectId: { in: notes.map((n) => n.id) } } });
      await tx.creditNote.deleteMany({ where: { invoiceDocumentId: { in: docIds } } });
      await tx.paymentAllocation.deleteMany({ where: { paymentId: { in: paymentIds } } });
      await tx.payment.deleteMany({ where: { id: { in: paymentIds } } });
      await tx.invoiceRunAuditEvent.deleteMany({ where: { invoiceRunId: { in: runIds } } });
      await tx.invoiceDocument.deleteMany({ where: { invoiceRunId: { in: runIds } } });
      await tx.invoiceRun.deleteMany({ where: { id: { in: runIds } } });
    });
    await prisma.$disconnect();
  });

  async function newInvoice(runStatus: 'LOCKED' | 'SENT', total: string, sent = false) {
    const run = await prisma.invoiceRun.create({
      data: {
        periodLabel: `RP-27 test ${Date.now()}`,
        periodStart: new Date('2020-03-02'),
        periodEnd: new Date('2020-03-08'),
        status: runStatus,
        netTotal: new Prisma.Decimal(total),
        approvedAt: new Date(),
        lockedAt: new Date(),
      },
    });
    runIds.push(run.id);
    seq += 1;
    return prisma.invoiceDocument.create({
      data: {
        invoiceRunId: run.id,
        serviceUserId,
        payerKey: 'direct',
        total: new Prisma.Decimal(total),
        invoiceNumber: `CORR-${seq}`,
        sequenceValue: seq,
        invoiceDate: new Date('2020-03-09'),
        lastSentAt: sent ? new Date() : null,
      },
    });
  }

  it('a void is refused once the invoice is sent; before sending it is voided with the reason', async () => {
    const sent = await newInvoice('SENT', '80.00', true);
    await expect(corrections.voidInvoice(maker, sent.id, 'Wrong period billed')).rejects.toThrow('has been sent');
    const unsent = await newInvoice('LOCKED', '80.00');
    await corrections.voidInvoice(maker, unsent.id, 'Wrong period billed');
    const after = await prisma.invoiceDocument.findUniqueOrThrow({ where: { id: unsent.id } });
    expect(after).toMatchObject({ status: 'VOID', voidReason: 'Wrong period billed', voidedById: maker.id });
  });

  it('a credit note waits for someone else, then gets its own number and reduces the balance', async () => {
    const inv = await newInvoice('SENT', '100.00', true);
    const out = await corrections.requestCreditNote(maker, inv.id, { kind: 'PARTIAL', amount: 30, reason: 'Visit on 3 Mar was 30 minutes short' });
    expect(out.approval.outcome).toBe('PENDING');
    await expect(approvals.approve({ ...maker, permissions: ['billing.invoices.credit_approve'] }, out.approval.requestId, undefined)).rejects.toThrow(
      'You asked for this approval',
    );
    await approvals.approve(checker, out.approval.requestId, 'Checked against the visit log');
    const note = await prisma.creditNote.findFirstOrThrow({ where: { invoiceDocumentId: inv.id } });
    expect(note.status).toBe('ISSUED');
    expect(note.creditNumber).toMatch(/^CN-\d+$/);
    const after = await prisma.invoiceDocument.findUniqueOrThrow({ where: { id: inv.id } });
    expect(new Prisma.Decimal(after.creditedAmount).toFixed(2)).toBe('30.00');
    // The rest is payable; paying it settles the invoice and the run.
    const pay = await prisma.payment.create({
      data: { reference: `RP27-${Date.now()}`, paymentType: 'BANK_TRANSFER', amount: new Prisma.Decimal('100.00'), receivedDate: new Date('2020-03-20') },
    });
    paymentIds.push(pay.id);
    await expect(payments.addAllocation(maker.id, pay.id, { invoiceDocumentId: inv.id, amount: 70.01 })).rejects.toThrow('outstanding balance');
    await payments.addAllocation(maker.id, pay.id, { invoiceDocumentId: inv.id, amount: 70 });
    expect((await prisma.invoiceDocument.findUniqueOrThrow({ where: { id: inv.id } })).status).toBe('PAID');
    expect((await prisma.invoiceRun.findUniqueOrThrow({ where: { id: inv.invoiceRunId } })).status).toBe('PAID');
  });

  it('credits can never exceed what is owed, and an issued credit note cannot be deleted', async () => {
    const inv = await newInvoice('SENT', '50.00', true);
    await expect(corrections.requestCreditNote(maker, inv.id, { kind: 'PARTIAL', amount: 50.01, reason: 'Too much credit' })).rejects.toThrow('at most');
    const out = await corrections.requestCreditNote(maker, inv.id, { kind: 'FULL', reason: 'Client was in hospital all week' });
    await approvals.approve(checker, out.approval.requestId, undefined);
    const note = await prisma.creditNote.findFirstOrThrow({ where: { invoiceDocumentId: inv.id } });
    await expect(prisma.creditNote.delete({ where: { id: note.id } })).rejects.toThrow('CREDIT_HISTORY');
    expect((await prisma.invoiceDocument.findUniqueOrThrow({ where: { id: inv.id } })).status).toBe('PAID');
  });
});
