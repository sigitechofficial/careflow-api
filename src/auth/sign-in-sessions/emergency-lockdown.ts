import { Injectable, UnauthorizedException } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import {
  SYSTEM_ROLE,
  type HasRoleKeys,
  holdsAnySystemRole,
} from '../../common/auth/system-roles';

/**
 * SET-2: General settings › Critical information › Emergency lockdown.
 *
 * - Web lockdown (`criticalLockdownWebAccess`): only these roles can sign in to the office website. Everyone
 *   else is refused at sign-in, renewal and on every request, and their website sign-ins are ended when it is
 *   switched on.
 * - App lockdown (`criticalLockdownCareAppAccess`): nobody can sign in to the Care app; open app sign-ins are
 *   ended (refresh tokens revoked) when it is switched on, and app requests are refused while it is on.
 */
export const LOCKDOWN_WEB_EXEMPT_ROLES = [
  SYSTEM_ROLE.SUPER_ADMIN,
  SYSTEM_ROLE.ADMIN,
] as const;

export const LOCKDOWN_CODE = 'EMERGENCY_LOCKDOWN';
export const LOCKDOWN_WEB_MESSAGE =
  'Sign-in is paused because your organisation has switched on an emergency lockdown. Please contact your manager.';
export const LOCKDOWN_APP_MESSAGE =
  'Care app sign-in is paused because your organisation has switched on an emergency lockdown. Please contact the office.';

export type LockdownState = { web: boolean; app: boolean };

export function lockdownException(
  channel: 'web' | 'app',
): UnauthorizedException {
  return new UnauthorizedException({
    statusCode: 401,
    code: LOCKDOWN_CODE,
    message: channel === 'web' ? LOCKDOWN_WEB_MESSAGE : LOCKDOWN_APP_MESSAGE,
  });
}

/** Whether this signed-in office user may use the website during a web lockdown. */
export function isLockdownWebExempt(
  subject: HasRoleKeys | null | undefined,
): boolean {
  return holdsAnySystemRole(subject, LOCKDOWN_WEB_EXEMPT_ROLES);
}

/** Any Prisma client or transaction (and test fakes). */
type Db = {
  organisationGeneralSettings: { findFirst: (args: any) => Promise<any> };
  userRole: { findMany: (args: any) => Promise<Array<{ userId: string }>> };
  authSession: { updateMany: (args: any) => Promise<{ count: number }> };
};

export async function loadLockdown(
  db: Pick<Db, 'organisationGeneralSettings'>,
): Promise<LockdownState> {
  const row = (await db.organisationGeneralSettings.findFirst({
    select: {
      criticalLockdownWebAccess: true,
      criticalLockdownCareAppAccess: true,
    },
  })) as {
    criticalLockdownWebAccess?: boolean;
    criticalLockdownCareAppAccess?: boolean;
  } | null;
  return {
    web: row?.criticalLockdownWebAccess === true,
    app: row?.criticalLockdownCareAppAccess === true,
  };
}

/** Users holding an exempt built-in role (active role). */
export async function lockdownExemptUserIds(
  db: Pick<Db, 'userRole'>,
): Promise<string[]> {
  const rows = await db.userRole.findMany({
    where: {
      role: {
        systemKey: { in: [...LOCKDOWN_WEB_EXEMPT_ROLES] },
        deletedAt: null,
        isActive: true,
      },
    },
    select: { userId: true },
  });
  return [...new Set(rows.map((r) => r.userId))];
}

/** Whether this user (by id) may sign in to the website during a web lockdown. */
export async function isUserLockdownWebExempt(
  db: Pick<Db, 'userRole'>,
  userId: string,
): Promise<boolean> {
  const rows = await db.userRole.findMany({
    where: {
      userId,
      role: {
        systemKey: { in: [...LOCKDOWN_WEB_EXEMPT_ROLES] },
        deletedAt: null,
        isActive: true,
      },
    },
    select: { userId: true },
  });
  return rows.length > 0;
}

/**
 * When a lockdown is switched on: end the sign-ins it covers (website sign-ins of everyone not exempt; every
 * Care app sign-in). Their refresh tokens stop working at once; open requests are refused by the per-request
 * check. Returns how many sign-ins were ended.
 */
export async function endSignInsForLockdown(
  db: Pick<Db, 'userRole' | 'authSession'>,
  switchedOn: LockdownState,
): Promise<{ web: number; app: number }> {
  const now = new Date();
  let web = 0;
  let app = 0;
  if (switchedOn.web) {
    const exempt = await lockdownExemptUserIds(db);
    web = (
      await db.authSession.updateMany({
        where: {
          kind: 'USER',
          revokedAt: null,
          ...(exempt.length ? { accountId: { notIn: exempt } } : {}),
        },
        data: { revokedAt: now, revokedReason: 'EMERGENCY_LOCKDOWN' },
      })
    ).count;
  }
  if (switchedOn.app) {
    app = (
      await db.authSession.updateMany({
        where: { kind: 'EMPLOYEE_APP', revokedAt: null },
        data: { revokedAt: now, revokedReason: 'EMERGENCY_LOCKDOWN' },
      })
    ).count;
  }
  return { web, app };
}

const CACHE_MS = 5_000;

/** The lockdown switches, read at most every few seconds (checked on every request). */
@Injectable()
export class EmergencyLockdownService {
  private cache: { at: number; state: LockdownState } | null = null;

  constructor(private readonly prisma: PrismaService) {}

  async state(): Promise<LockdownState> {
    if (this.cache && Date.now() - this.cache.at < CACHE_MS)
      return this.cache.state;
    const state = await loadLockdown(this.prisma);
    this.cache = { at: Date.now(), state };
    return state;
  }

  /** Office website sign-in or renewal by this user. */
  async assertWebSignInAllowed(userId: string): Promise<void> {
    if (!(await this.state()).web) return;
    if (await isUserLockdownWebExempt(this.prisma, userId)) return;
    throw lockdownException('web');
  }

  /** A request from a signed-in office user (roleKeys already loaded). */
  async assertWebRequestAllowed(user: HasRoleKeys): Promise<void> {
    if (!(await this.state()).web) return;
    if (isLockdownWebExempt(user)) return;
    throw lockdownException('web');
  }

  /** Care app sign-in, renewal or request. */
  async assertAppAllowed(): Promise<void> {
    if ((await this.state()).app) throw lockdownException('app');
  }
}
