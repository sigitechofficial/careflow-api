/**
 * RP-41 data migration: encrypt every key-safe code still stored in plain text (idempotent). The API also
 * does this at start-up; run it by hand after an import or before switching a deployment over.
 *
 *   npm run security:encrypt-key-safe-codes
 */
import { PrismaClient } from '@prisma/client';
import { encryptPlainAccessCodes } from '../../src/service-user-addresses/key-safe-encryption.backfill';

async function main() {
  const prisma = new PrismaClient();
  try {
    const n = await encryptPlainAccessCodes(prisma);
    console.log(`Key-safe and door codes encrypted: ${n}`);
  } finally {
    await prisma.$disconnect();
  }
}

void main();
