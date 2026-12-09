import { createHash } from 'crypto';
import { Prisma } from '@prisma/client';

/**
 * RP-37: a snapshot is the exact set of values a checker approves. It is stored as canonical JSON
 * (keys sorted, money as fixed strings) and hashed, so "has the record changed since the request?"
 * is a plain comparison of two hashes.
 */
export type ApprovalSnapshot = Record<string, unknown>;

function canonical(value: unknown): unknown {
  if (value === null || value === undefined) return null;
  if (value instanceof Prisma.Decimal) return value.toFixed();
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map(canonical);
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      const v = (value as Record<string, unknown>)[key];
      if (v === undefined) continue;
      out[key] = canonical(v);
    }
    return out;
  }
  return value;
}

/** The snapshot as plain canonical JSON (what is stored). */
export function canonicalSnapshot(snapshot: ApprovalSnapshot): Record<string, unknown> {
  return canonical(snapshot) as Record<string, unknown>;
}

export function snapshotHash(snapshot: ApprovalSnapshot): string {
  return createHash('sha256').update(JSON.stringify(canonicalSnapshot(snapshot))).digest('hex');
}

/** Money to the penny as a string ("1234.50"), the form snapshots store amounts in. */
export function pence(value: Prisma.Decimal | string | number | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  return new Prisma.Decimal(value as Prisma.Decimal.Value).toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP).toFixed(2);
}
