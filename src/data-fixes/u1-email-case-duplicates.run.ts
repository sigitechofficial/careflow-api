/**
 * U-1 one-off report (read only): accounts whose emails differ only in case. Changes nothing.
 * DATABASE_URL must point at the target database.
 *
 *   node dist/src/data-fixes/u1-email-case-duplicates.run.js
 *
 * (From a checkout: npx ts-node --transpile-only src/data-fixes/u1-email-case-duplicates.run.ts)
 */
import { PrismaClient } from '@prisma/client';
import { findEmailCaseDuplicates } from './u1-email-case-duplicates';

async function main() {
  const prisma = new PrismaClient();
  try {
    const found = await findEmailCaseDuplicates(prisma);
    if (!found.length) {
      console.log('U-1: no emails that differ only in case.');
      return;
    }
    console.log(
      `U-1: ${found.length} email(s) used more than once when case is ignored. Nothing was changed.`,
    );
    for (const d of found) {
      console.log(`\n${d.kind} · ${d.email}`);
      for (const r of d.rows) {
        console.log(
          `  ${r.email}  ${r.label}  id ${r.id}${r.createdAt ? `  added ${r.createdAt.toISOString().slice(0, 10)}` : ''}`,
        );
      }
    }
  } finally {
    await prisma.$disconnect();
  }
}

void main().catch((e: unknown) => {
  console.error(e);
  process.exitCode = 1;
});
