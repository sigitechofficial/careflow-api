/**
 * RP-24: checks the charge-lock trigger against the database in rolled-back transactions (leaves nothing behind).
 * Usage: node prisma/scripts/verify-charge-lock-trigger.js   (uses DATABASE_URL; needs one scheduled visit)
 * Expected: 1-4 REFUSED, 5-6 ACCEPTED, lock after run deleted: null.
 */
const { PrismaClient } = require('@prisma/client');
const p = new PrismaClient();
const step = async (tx, label, fn) => {
  await tx.$executeRawUnsafe('SAVEPOINT s');
  try { await fn(); console.log(label, '-> ACCEPTED'); await tx.$executeRawUnsafe('RELEASE SAVEPOINT s'); }
  catch (e) { console.log(label, '-> REFUSED', (e.message.match(/CHARGE_LOCKED[^;"]*/) || [''])[0]); await tx.$executeRawUnsafe('ROLLBACK TO SAVEPOINT s'); }
};
(async () => {
  const visit = await p.scheduledVisit.findFirst({ select: { id: true, scheduledJobId: true, serviceUserId: true, scheduledStartDateTime: true } });
  try {
    await p.$transaction(async (tx) => {
      const run = await tx.invoiceRun.create({ data: { periodLabel: 'trigger-check', periodStart: new Date('2030-01-01'), periodEnd: new Date('2030-01-07'), status: 'APPROVED' } });
      const vr = await tx.visitReconciliation.create({ data: { scheduledVisitId: visit.id, scheduledJobId: visit.scheduledJobId, serviceUserId: visit.serviceUserId, visitRef: 'TRIGGER-CHECK-2', plannedStartDateTime: visit.scheduledStartDateTime, billableAmount: 40, status: 'APPROVED_FOR_BOTH', chargeLockedByInvoiceRunId: run.id, chargeLockedAt: new Date() } });
      await tx.invoiceRunClaim.create({ data: { invoiceRunId: run.id, kind: 'VISIT', claimKey: 'VISIT:' + vr.id, visitReconciliationId: vr.id, serviceUserId: visit.serviceUserId } });
      const id = vr.id;
      await step(tx, '1 clear lock + change billableAmount in one UPDATE', () => tx.$executeRawUnsafe(`UPDATE billing."VisitReconciliation" SET "chargeLockedByInvoiceRunId"=null, "billableAmount"=1 WHERE id='${id}'`));
      await step(tx, '2 clear lock alone while run exists', () => tx.$executeRawUnsafe(`UPDATE billing."VisitReconciliation" SET "chargeLockedByInvoiceRunId"=null WHERE id='${id}'`));
      await step(tx, '3 release path while the run still claims the visit', async () => { await tx.$executeRawUnsafe(`SELECT set_config('careflow.charge_lock_release', '${run.id}', true)`); await tx.$executeRawUnsafe(`UPDATE billing."VisitReconciliation" SET "chargeLockedByInvoiceRunId"=null WHERE id='${id}'`); });
      await tx.invoiceRunClaim.deleteMany({ where: { invoiceRunId: run.id } });
      await step(tx, '4 release path + billableAmount change (claim gone)', async () => { await tx.$executeRawUnsafe(`SELECT set_config('careflow.charge_lock_release', '${run.id}', true)`); await tx.$executeRawUnsafe(`UPDATE billing."VisitReconciliation" SET "chargeLockedByInvoiceRunId"=null, "billableAmount"=1 WHERE id='${id}'`); });
      await step(tx, '5 release path, lock only (claim gone)', async () => { await tx.$executeRawUnsafe(`SELECT set_config('careflow.charge_lock_release', '${run.id}', true)`); await tx.$executeRawUnsafe(`UPDATE billing."VisitReconciliation" SET "chargeLockedByInvoiceRunId"=null WHERE id='${id}'`); });
      throw new Error('rollback');
    });
  } catch (e) { if (e.message !== 'rollback') console.log('err', e.message.slice(0, 300)); }
  try {
    await p.$transaction(async (tx) => {
      const run = await tx.invoiceRun.create({ data: { periodLabel: 'trigger-check', periodStart: new Date('2030-01-01'), periodEnd: new Date('2030-01-07'), status: 'APPROVED' } });
      const vr = await tx.visitReconciliation.create({ data: { scheduledVisitId: visit.id, scheduledJobId: visit.scheduledJobId, serviceUserId: visit.serviceUserId, visitRef: 'TRIGGER-CHECK-3', plannedStartDateTime: visit.scheduledStartDateTime, billableAmount: 40, status: 'APPROVED_FOR_BOTH', chargeLockedByInvoiceRunId: run.id } });
      await step(tx, '6 delete the run (ON DELETE SET NULL)', () => tx.invoiceRun.delete({ where: { id: run.id } }));
      const after = await tx.visitReconciliation.findUnique({ where: { id: vr.id }, select: { chargeLockedByInvoiceRunId: true } });
      console.log('   lock after run deleted:', after.chargeLockedByInvoiceRunId);
      throw new Error('rollback');
    });
  } catch (e) { if (e.message !== 'rollback') console.log('err', e.message.slice(0, 300)); }
  console.log('left behind: runs with trigger-check', await p.invoiceRun.count({ where: { periodLabel: 'trigger-check' } }));
  await p.$disconnect();
})();
