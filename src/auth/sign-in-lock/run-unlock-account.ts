/**
 * Last-resort unlock for someone with server access (docs/SIGN_IN_SECURITY_RUNBOOK.md):
 *
 *   node dist/src/auth/sign-in-lock/run-unlock-account.js <email> --by "<your name>"
 *
 * Exit code: 0 = unlocked (or it wasn't locked), 1 = wrong use, unknown email or an error.
 */
import { PrismaClient } from '@prisma/client';
import { unlockAccountByEmail } from './unlock-account';

async function main(argv: string[]): Promise<number> {
  const byAt = argv.indexOf('--by');
  const operator = byAt >= 0 ? argv[byAt + 1]?.trim() : '';
  const email = argv.filter((_, i) => byAt < 0 || (i !== byAt && i !== byAt + 1))[0]?.trim();
  if (!email || !operator) {
    console.error('Use: npm run unlock-account -- <email> --by "<your name>"');
    return 1;
  }
  const prisma = new PrismaClient();
  try {
    const result = await unlockAccountByEmail(prisma, email, operator.slice(0, 200));
    if (!result.found) {
      console.error(`No office account signs in with ${email}.`);
      return 1;
    }
    console.log(result.wasLocked ? `Unlocked ${email}. This is recorded in the audit log.` : `${email} isn't locked. Nothing was changed.`);
    return 0;
  } finally {
    await prisma.$disconnect();
  }
}

main(process.argv.slice(2))
  .then((code) => process.exit(code))
  .catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  });
