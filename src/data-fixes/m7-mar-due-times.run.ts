/**
 * M-7 one-off: correct the due times of doses the office recorded in summer time. See ./m7-mar-due-times.ts and
 * docs/M7_MAR_DUE_TIME_CORRECTION.md. Dry run by default: it prints the list and changes nothing.
 *
 *   node dist/src/data-fixes/m7-mar-due-times.run.js
 *   node dist/src/data-fixes/m7-mar-due-times.run.js --apply
 */
import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import {
  applyMarDueFix,
  describeMarDueFixItem,
  planMarDueFix,
} from './m7-mar-due-times';

async function main() {
  const unknown = process.argv.slice(2).filter((a) => a !== '--apply');
  if (unknown.length) throw new Error(`Unknown option: ${unknown.join(' ')}`);
  const apply = process.argv.includes('--apply');
  const prisma = new PrismaClient();
  try {
    const items = await planMarDueFix(prisma);
    console.log(
      `M-7 dose due times · ${apply ? 'APPLY' : 'DRY RUN'} · ${new Date().toISOString()}`,
    );
    for (const item of items) console.log(describeMarDueFixItem(item));
    console.log(`\n${items.length} to change.`);
    if (!apply) {
      console.log(
        'Dry run: nothing changed. Add --apply to make these changes.',
      );
      return;
    }
    const runId = randomUUID();
    const { changed, unchanged } = await applyMarDueFix(prisma, items, runId);
    console.log(
      `Run ${runId}: changed ${changed.length}; ${unchanged.length} had changed since the list was made and were left alone.`,
    );
    for (const u of unchanged) console.log(`  left: ${u.id}`);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
