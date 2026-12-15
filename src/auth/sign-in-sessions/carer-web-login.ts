import { Injectable, UnauthorizedException } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { SYSTEM_ROLE } from '../../common/auth/system-roles';

/**
 * SET-2: General settings › Service management › Prevent carer web login.
 *
 * When Yes, an office login whose active roles are all carer roles (Carer/Domestic, Senior Carer/Nurse) cannot
 * use the website: refused at sign-in, renewal and on every request, and their website sign-ins are ended when
 * it is switched on. They use the Care app. Anyone who also holds another role is not affected.
 */
export const CARER_WEB_ROLES = [
  SYSTEM_ROLE.CARER_DOMESTIC,
  SYSTEM_ROLE.SENIOR_CARER_NURSE,
] as const;

export const CARER_WEB_LOGIN_CODE = 'CARER_WEB_LOGIN_OFF';
export const CARER_WEB_LOGIN_MESSAGE =
  'Carers sign in on the Care app. Your organisation does not allow carer accounts to use the website.';

export function carerWebLoginException(): UnauthorizedException {
  return new UnauthorizedException({
    statusCode: 401,
    code: CARER_WEB_LOGIN_CODE,
    message: CARER_WEB_LOGIN_MESSAGE,
  });
}

/** Active roles are all carer roles (at least one). Custom roles have no system key, so they count as "other". */
export function isCarerOnly(subject: {
  roles?: readonly string[] | null;
  roleKeys?: readonly string[] | null;
}): boolean {
  const roles = subject.roles ?? [];
  const keys = subject.roleKeys ?? [];
  return (
    roles.length > 0 &&
    keys.length === roles.length &&
    keys.every((k) => (CARER_WEB_ROLES as readonly string[]).includes(k))
  );
}

/** Any Prisma client or transaction (and test fakes). */
type Db = {
  organisationGeneralSettings: {
    findFirst: (args: object) => Promise<unknown>;
  };
  userRole: { findMany: (args: object) => Promise<unknown> };
  authSession?: { updateMany: (args: object) => Promise<{ count: number }> };
};

export async function isCarerWebLoginPrevented(
  db: Pick<Db, 'organisationGeneralSettings'>,
): Promise<boolean> {
  const row = (await db.organisationGeneralSettings.findFirst({
    select: { preventCarerWebLogin: true },
  })) as {
    preventCarerWebLogin?: boolean;
  } | null;
  return row?.preventCarerWebLogin === true;
}

type RoleRow = { userId: string; role: { systemKey: string | null } };

async function activeRoles(
  db: Pick<Db, 'userRole'>,
  userId?: string,
): Promise<RoleRow[]> {
  return (await db.userRole.findMany({
    where: {
      ...(userId ? { userId } : {}),
      role: { deletedAt: null, isActive: true },
    },
    select: { userId: true, role: { select: { systemKey: true } } },
  })) as RoleRow[];
}

function carerOnlyUserIds(rows: RoleRow[]): string[] {
  const byUser = new Map<string, Array<string | null>>();
  for (const r of rows)
    byUser.set(r.userId, [...(byUser.get(r.userId) ?? []), r.role.systemKey]);
  return [...byUser]
    .filter(
      ([, keys]) =>
        keys.length > 0 &&
        keys.every(
          (k) => k && (CARER_WEB_ROLES as readonly string[]).includes(k),
        ),
    )
    .map(([id]) => id);
}

export async function isUserCarerOnly(
  db: Pick<Db, 'userRole'>,
  userId: string,
): Promise<boolean> {
  return carerOnlyUserIds(await activeRoles(db, userId)).includes(userId);
}

/** When switched on: end the website sign-ins of carer-only logins. Returns how many were ended. */
export async function endCarerWebSignIns(
  db: Required<Pick<Db, 'userRole' | 'authSession'>>,
): Promise<number> {
  const ids = carerOnlyUserIds(await activeRoles(db));
  if (!ids.length) return 0;
  return (
    await db.authSession.updateMany({
      where: { kind: 'USER', revokedAt: null, accountId: { in: ids } },
      data: { revokedAt: new Date(), revokedReason: 'CARER_WEB_LOGIN_OFF' },
    })
  ).count;
}

const CACHE_MS = 5_000;

/** The setting, read at most every few seconds (checked on every website request). */
@Injectable()
export class CarerWebLoginService {
  private cache: { at: number; on: boolean } | null = null;

  constructor(private readonly prisma: PrismaService) {}

  async prevented(): Promise<boolean> {
    if (this.cache && Date.now() - this.cache.at < CACHE_MS)
      return this.cache.on;
    const on = await isCarerWebLoginPrevented(this.prisma);
    this.cache = { at: Date.now(), on };
    return on;
  }

  /** A request from a signed-in office user (roles and roleKeys already loaded). */
  async assertWebRequestAllowed(user: {
    roles?: readonly string[] | null;
    roleKeys?: readonly string[] | null;
  }) {
    if (isCarerOnly(user) && (await this.prevented()))
      throw carerWebLoginException();
  }
}
