import { clearSignInLock } from './sign-in-lock.util';

/**
 * SEC-1: an office login got a new password (changed, reset by email or set by the office). A lock from wrong
 * passwords ends. Call it wherever a User's passwordHash is written, with whichever Prisma client the caller holds.
 */
export async function afterOfficePasswordSet(
  db: Parameters<typeof clearSignInLock>[0],
  userId: string,
): Promise<void> {
  await clearSignInLock(db, 'USER', userId);
}
