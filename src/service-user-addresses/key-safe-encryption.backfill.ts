import type { PrismaClient } from '@prisma/client';
import { encryptKeySafeCode } from './key-safe.util';

type Db = Pick<PrismaClient, 'serviceUserAddress'>;

/**
 * RP-41 data migration: encrypts every key-safe code still stored in plain text. Idempotent (only rows
 * without the `enc:v1:` prefix are touched; empty codes become null) and batched. Runs at API start-up
 * (ServiceUserAddressesService) and from `npm run security:encrypt-key-safe-codes`. The key lives in
 * the application (FIELD_ENCRYPTION_KEY), so this cannot be a SQL migration.
 */
export async function encryptPlainKeySafeCodes(db: Db, batchSize = 200): Promise<number> {
  let done = 0;
  for (;;) {
    const rows = await db.serviceUserAddress.findMany({
      where: { keySafeNumber: { not: null }, NOT: { keySafeNumber: { startsWith: 'enc:v1:' } } },
      select: { id: true, keySafeNumber: true },
      take: batchSize,
    });
    if (!rows.length) return done;
    const before = done;
    for (const row of rows) {
      // Guarded on the value read, so a code changed meanwhile is not overwritten.
      const r = await db.serviceUserAddress.updateMany({
        where: { id: row.id, keySafeNumber: row.keySafeNumber },
        data: { keySafeNumber: encryptKeySafeCode(row.keySafeNumber) },
      });
      done += r.count;
    }
    // A short batch is the last; a batch where every row changed underneath us makes no progress: stop.
    if (rows.length < batchSize || done === before) return done;
  }
}
