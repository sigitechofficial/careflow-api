import type { Prisma, PrismaClient } from '@prisma/client';
import { AuditAction } from '../../audit-logs/enums/audit-action.enum';
import { AuditModule } from '../../audit-logs/enums/audit-module.enum';
import { clearSignInLock } from './sign-in-lock.util';

/**
 * The last-resort unlock, run on the server (docs/SIGN_IN_SECURITY_RUNBOOK.md). It takes the lock off one office
 * account and records it in the audit log. It never sets, resets or shows a password, and changes nothing else.
 */
export async function unlockAccountByEmail(
  db: Pick<PrismaClient, '$transaction'>,
  email: string,
  operator: string,
): Promise<{ found: boolean; wasLocked: boolean }> {
  return db.$transaction(async (tx: Prisma.TransactionClient) => {
    const user = await tx.user.findFirst({
      where: { email: { equals: email.trim(), mode: 'insensitive' }, deletedAt: null },
      select: { id: true },
    });
    if (!user) return { found: false, wasLocked: false };
    const lock = await clearSignInLock(tx, 'USER', user.id);
    if (lock) {
      await tx.auditLog.create({
        data: {
          module: AuditModule.AUTH,
          action: AuditAction.ACCOUNT_UNLOCKED,
          eventType: 'SYSTEM',
          recordType: 'User',
          recordId: user.id,
          description: 'Office account unlocked from the server',
          oldValues: { lockedUntil: lock.lockedUntil.toISOString(), failedCount: lock.failedCount },
          metadata: { route: 'server-command', operator },
          status: 'SUCCESS',
        },
      });
    }
    return { found: true, wasLocked: Boolean(lock) };
  });
}
