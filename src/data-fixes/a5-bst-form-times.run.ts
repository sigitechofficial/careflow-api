/**
 * A5 one-off: move future summer times typed in the old admin absence and special-visit forms to
 * the real time. See ./a5-bst-form-times.ts for what is changed and why.
 *
 * Run it after the fixed admin is live, with that go-live time (UTC ISO). DATABASE_URL must point at
 * the target database. Dry run by default: it prints the list and changes nothing.
 *
 *   node dist/src/data-fixes/a5-bst-form-times.run.js --written-before 2026-12-20T18:30:00Z
 *   node dist/src/data-fixes/a5-bst-form-times.run.js --written-before 2026-12-20T18:30:00Z --apply
 *
 * (From a checkout: npx ts-node --transpile-only src/data-fixes/a5-bst-form-times.run.ts …)
 * Running it again changes nothing: corrected records carry a `bst_form_time_corrected` audit row.
 */
import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import {
  applyBstFormTimeFix,
  describeBstFixItem,
  planBstFormTimeFix,
} from './a5-bst-form-times';

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

async function main() {
  const raw = arg('--written-before');
  const writtenBefore = raw ? new Date(raw) : null;
  if (
    !raw ||
    !writtenBefore ||
    Number.isNaN(writtenBefore.getTime()) ||
    !/[zZ]|[+-]\d{2}:?\d{2}$/.test(raw)
  ) {
    throw new Error(
      'Pass --written-before <when the fixed admin went live, as an ISO time with Z or an offset>.',
    );
  }
  const apply = process.argv.includes('--apply');
  const prisma = new PrismaClient();
  try {
    const now = new Date();
    const items = await planBstFormTimeFix(prisma, { writtenBefore, now });
    console.log(
      `A5 summer-time correction · ${apply ? 'APPLY' : 'DRY RUN'} · now ${now.toISOString()} · written before ${writtenBefore.toISOString()}`,
    );
    for (const item of items) console.log(describeBstFixItem(item));
    const toChange = items.filter((i) => !i.skip);
    console.log(
      `\n${toChange.length} to change, ${items.length - toChange.length} listed and left alone.`,
    );
    if (!apply) {
      console.log(
        'Dry run: nothing changed. Add --apply to make these changes.',
      );
      return;
    }
    const runId = randomUUID();
    const { changed, unchanged } = await applyBstFormTimeFix(
      prisma,
      toChange,
      runId,
    );
    console.log(
      `Run ${runId}: changed ${changed.length}; ${unchanged.length} had changed since the list was made and were left alone.`,
    );
    for (const u of unchanged) console.log(`  left: ${u.kind} ${u.id}`);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
