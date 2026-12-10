/**
 * DEV / TEST DATABASES ONLY. Deletes all visit plans and scheduling rota data for every service user in
 * every branch. Keeps service users, employees, schedule areas (catalog) and all other records.
 *
 * RP-90: this is not reachable over HTTP. One person's rota is reset in the admin with
 * "Reset this person's rota" (POST /service-users/:id/visit-plans/rota-reset), which keeps worked,
 * priced and invoiced visits.
 *
 * The script refuses to run when NODE_ENV=production or DATABASE_URL points at a host that is not this
 * machine, unless you pass --i-understand-this-deletes-all-rota-data. It always prints the database
 * name and the row counts before deleting anything.
 *
 * Usage:
 *   npx ts-node --transpile-only prisma/scripts/clear-visit-plans-and-rota.ts --dry-run
 *   npx ts-node --transpile-only prisma/scripts/clear-visit-plans-and-rota.ts
 */
import { PrismaClient } from '@prisma/client';
import { decideDestructiveScript } from './lib/destructive-script-guard';

export const ACKNOWLEDGE_FLAG = '--i-understand-this-deletes-all-rota-data';

type Counts = Record<
  | 'visitAction'
  | 'jobAllocation'
  | 'callOffVisit'
  | 'scheduledVisit'
  | 'scheduledJob'
  | 'scheduleRun'
  | 'scheduleAreaStatus'
  | 'scheduleBatch'
  | 'visitPlanAmendment'
  | 'visitPlanSlot'
  | 'serviceUserVisitPlan',
  number
>;

async function countRows(prisma: PrismaClient): Promise<Counts> {
  const [
    visitAction,
    jobAllocation,
    callOffVisit,
    scheduledVisit,
    scheduledJob,
    scheduleRun,
    scheduleAreaStatus,
    scheduleBatch,
    visitPlanAmendment,
    visitPlanSlot,
    serviceUserVisitPlan,
  ] = await Promise.all([
    prisma.visitAction.count(),
    prisma.jobAllocation.count(),
    prisma.callOffVisit.count(),
    prisma.scheduledVisit.count(),
    prisma.scheduledJob.count(),
    prisma.scheduleRun.count(),
    prisma.scheduleAreaStatus.count(),
    prisma.scheduleBatch.count(),
    prisma.visitPlanAmendment.count(),
    prisma.visitPlanSlot.count(),
    prisma.serviceUserVisitPlan.count(),
  ]);
  return {
    visitAction,
    jobAllocation,
    callOffVisit,
    scheduledVisit,
    scheduledJob,
    scheduleRun,
    scheduleAreaStatus,
    scheduleBatch,
    visitPlanAmendment,
    visitPlanSlot,
    serviceUserVisitPlan,
  };
}

async function deleteAll(prisma: PrismaClient): Promise<Counts> {
  return prisma.$transaction(
    async (tx) => ({
      visitAction: (await tx.visitAction.deleteMany()).count,
      jobAllocation: (await tx.jobAllocation.deleteMany()).count,
      callOffVisit: (await tx.callOffVisit.deleteMany()).count,
      scheduledVisit: (await tx.scheduledVisit.deleteMany()).count,
      scheduledJob: (await tx.scheduledJob.deleteMany()).count,
      scheduleRun: (await tx.scheduleRun.deleteMany()).count,
      scheduleAreaStatus: (await tx.scheduleAreaStatus.deleteMany()).count,
      scheduleBatch: (await tx.scheduleBatch.deleteMany()).count,
      visitPlanAmendment: (await tx.visitPlanAmendment.deleteMany()).count,
      visitPlanSlot: (await tx.visitPlanSlot.deleteMany()).count,
      serviceUserVisitPlan: (await tx.serviceUserVisitPlan.deleteMany()).count,
    }),
    { timeout: 120_000 },
  );
}

async function main() {
  const dryRun = process.argv.includes('--dry-run');
  const decision = decideDestructiveScript({
    nodeEnv: process.env.NODE_ENV,
    databaseUrl: process.env.DATABASE_URL,
    argv: process.argv,
    acknowledgeFlag: ACKNOWLEDGE_FLAG,
  });

  console.log(`Database: ${decision.databaseName} on ${decision.host || 'unknown host'}${decision.local ? ' (this machine)' : ''}`);
  console.log(`NODE_ENV: ${process.env.NODE_ENV ?? '(not set)'}`);

  const prisma = new PrismaClient();
  try {
    const counts = await countRows(prisma);
    console.log(dryRun ? '\nDry run - counts only. Every branch:' : '\nRows that will be deleted, every branch:');
    for (const [label, n] of Object.entries(counts)) console.log(`  ${label}: ${n}`);

    if (dryRun) {
      console.log('\nRe-run without --dry-run to delete.');
      return;
    }
    if (!decision.allowed) {
      console.error(
        `\nRefused: ${decision.refusals.join('; ')}.\n` +
          'This script deletes every branch\'s visit plans and rota. It is for local dev and test databases only.\n' +
          `If you really mean to run it here, re-run with ${ACKNOWLEDGE_FLAG}.`,
      );
      process.exitCode = 2;
      return;
    }
    if (decision.refusals.length) {
      console.warn(`\nWARNING: ${decision.refusals.join('; ')} - continuing because ${ACKNOWLEDGE_FLAG} was given.`);
    }

    console.log('\nClearing visit plans and rota...');
    const deleted = await deleteAll(prisma);
    console.log('\nDeleted:');
    for (const [label, n] of Object.entries(deleted)) console.log(`  ${label}: ${n}`);
    console.log('\nDone - service users and schedule area catalog were kept.');
  } finally {
    await prisma.$disconnect();
  }
}

if (require.main === module) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
