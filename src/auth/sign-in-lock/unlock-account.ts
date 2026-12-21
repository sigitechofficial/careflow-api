import type { Prisma, PrismaClient } from '@prisma/client';
import { AuditAction } from '../../audit-logs/enums/audit-action.enum';
import { AuditModule } from '../../audit-logs/enums/audit-module.enum';
import { SYSTEM_ROLE } from '../../common/auth/system-roles';
import { resetTwoStep } from '../two-step/two-step.util';
import { clearSignInLock } from './sign-in-lock.util';

export type UnlockResult = {
  found: boolean;
  wasLocked: boolean;
  /** Only with lostPhone. REFUSED: someone in the office can reset it instead. */
  twoStep: 'NOT_ASKED' | 'RESET' | 'NOTHING_TO_RESET' | 'REFUSED';
};

/**
 * The last-resort unlock, run on the server (docs/SIGN_IN_SECURITY_RUNBOOK.md). It takes the lock off one office
 * account and records it in the audit log. It never sets, resets or shows a password.
 *
 * `lostPhone` is for the only Super Admin, who has lost their phone and their recovery codes: nobody in the office
 * can reset their two-step sign-in, so it is removed here (they still need their password, and set it up again).
 * It is refused for anyone else, because another office user can do it.
 */
export async function unlockAccountByEmail(
  db: Pick<PrismaClient, '$transaction'>,
  email: string,
  operator: string,
  options: { lostPhone?: boolean } = {},
): Promise<UnlockResult> {
  return db.$transaction(async (tx: Prisma.TransactionClient): Promise<UnlockResult> => {
    const user = await tx.user.findFirst({
      where: { email: { equals: email.trim(), mode: 'insensitive' }, deletedAt: null },
      select: { id: true },
    });
    if (!user) return { found: false, wasLocked: false, twoStep: 'NOT_ASKED' };
    const record = (action: AuditAction, description: string, oldValues?: Prisma.InputJsonObject) =>
      tx.auditLog.create({
        data: {
          module: AuditModule.AUTH,
          action,
          eventType: 'SYSTEM',
          recordType: 'User',
          recordId: user.id,
          description,
          oldValues,
          metadata: { route: 'server-command', operator },
          status: 'SUCCESS',
        },
      });

    let twoStep: UnlockResult['twoStep'] = 'NOT_ASKED';
    if (options.lostPhone) {
      const superAdmins = await tx.user.findMany({
        where: {
          isActive: true,
          deletedAt: null,
          userRoles: { some: { role: { systemKey: SYSTEM_ROLE.SUPER_ADMIN, isActive: true, deletedAt: null } } },
        },
        select: { id: true },
      });
      // Nothing at all is changed on a refusal.
      if (superAdmins.length !== 1 || superAdmins[0].id !== user.id)
        return { found: true, wasLocked: false, twoStep: 'REFUSED' };
      twoStep = (await resetTwoStep(tx, user.id)) ? 'RESET' : 'NOTHING_TO_RESET';
      if (twoStep === 'RESET')
        await record(AuditAction.TWO_STEP_RESET, 'Two-step sign-in of the only Super Admin reset from the server (lost phone)');
    }
    const lock = await clearSignInLock(tx, 'USER', user.id);
    if (lock)
      await record(AuditAction.ACCOUNT_UNLOCKED, 'Office account unlocked from the server', {
        lockedUntil: lock.lockedUntil.toISOString(),
        failedCount: lock.failedCount,
      });
    return { found: true, wasLocked: Boolean(lock), twoStep };
  });
}
