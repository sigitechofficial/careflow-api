import type { PrismaClient } from '@prisma/client';
import { encryptKeySafeCode } from './key-safe.util';

type Db = Pick<PrismaClient, 'serviceUserAddress' | 'serviceUserDomCare' | 'serviceUserInitialAssessment'>;

/** The columns that hold an access (door / key-safe) code. */
const TARGETS = [
  { model: 'serviceUserAddress', column: 'keySafeNumber' },
  { model: 'serviceUserDomCare', column: 'doorCode' },
  { model: 'serviceUserInitialAssessment', column: 'doorCode' },
] as const;

type Delegate = {
  findMany: (args: unknown) => Promise<Array<Record<string, string | null>>>;
  updateMany: (args: unknown) => Promise<{ count: number }>;
};

/** Encrypts every access code (key-safe and old door codes) still stored in plain text. */
export async function encryptPlainAccessCodes(db: Db, batchSize = 200): Promise<number> {
  let total = 0;
  for (const t of TARGETS) total += await encryptColumn(db[t.model] as unknown as Delegate, t.column, batchSize);
  return total;
}

/**
 * RP-41 data migration: encrypts every key-safe code still stored in plain text. Idempotent (only rows
 * without the `enc:v1:` prefix are touched; empty codes become null) and batched. Runs at API start-up
 * (ServiceUserAddressesService) and from `npm run security:encrypt-key-safe-codes`. The key lives in
 * the application (FIELD_ENCRYPTION_KEY), so this cannot be a SQL migration.
 */
export async function encryptPlainKeySafeCodes(db: Db, batchSize = 200): Promise<number> {
  return encryptColumn(db.serviceUserAddress as unknown as Delegate, 'keySafeNumber', batchSize);
}

async function encryptColumn(delegate: Delegate, column: string, batchSize: number): Promise<number> {
  let done = 0;
  for (;;) {
    const rows = await delegate.findMany({
      where: { [column]: { not: null }, NOT: { [column]: { startsWith: 'enc:v1:' } } },
      select: { id: true, [column]: true },
      take: batchSize,
    });
    if (!rows.length) return done;
    const before = done;
    for (const row of rows) {
      // Guarded on the value read, so a code changed meanwhile is not overwritten.
      const r = await delegate.updateMany({
        where: { id: row.id, [column]: row[column] },
        data: { [column]: encryptKeySafeCode(row[column]) },
      });
      done += r.count;
    }
    // A short batch is the last; a batch where every row changed underneath us makes no progress: stop.
    if (rows.length < batchSize || done === before) return done;
  }
}
