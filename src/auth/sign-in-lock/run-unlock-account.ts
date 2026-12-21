/**
 * Last-resort unlock for someone with server access (docs/SIGN_IN_SECURITY_RUNBOOK.md):
 *
 *   node dist/src/auth/sign-in-lock/run-unlock-account.js <email> --by "<your name>" [--lost-phone]
 *
 * Exit code: 0 = done (or it wasn't locked), 1 = wrong use, unknown email, refused or an error.
 */
import { PrismaClient } from '@prisma/client';
import { unlockAccountByEmail } from './unlock-account';

const USE = 'Use: npm run unlock-account -- <email> --by "<your name>" [--lost-phone]';

async function main(argv: string[]): Promise<number> {
  const args = [...argv];
  const lostPhone = args.includes('--lost-phone');
  if (lostPhone) args.splice(args.indexOf('--lost-phone'), 1);
  const byAt = args.indexOf('--by');
  const operator = byAt >= 0 ? args.splice(byAt, 2)[1]?.trim() : '';
  const email = args[0]?.trim();
  if (!email || !operator || args.length !== 1 || email.startsWith('-')) {
    console.error(USE);
    return 1;
  }
  const prisma = new PrismaClient();
  try {
    const result = await unlockAccountByEmail(prisma, email, operator.slice(0, 200), { lostPhone });
    if (!result.found) {
      console.error(`No office account signs in with ${email}.`);
      return 1;
    }
    if (result.twoStep === 'REFUSED') {
      console.error(
        'Not done: --lost-phone is only for the only Super Admin. Another office user can reset this person’s two-step sign-in in Settings. Nothing was changed.',
      );
      return 1;
    }
    if (result.twoStep === 'RESET')
      console.log('Two-step sign-in was removed. They sign in with their password and set it up again. This is recorded in the audit log.');
    if (result.twoStep === 'NOTHING_TO_RESET') console.log('They had no authenticator app or trusted device to remove.');
    console.log(result.wasLocked ? `Unlocked ${email}. This is recorded in the audit log.` : `${email} isn't locked.`);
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
