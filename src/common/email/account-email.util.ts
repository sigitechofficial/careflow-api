import { ConflictException } from '@nestjs/common';
import type { PrismaClient } from '@prisma/client';

/**
 * U-1: sign-in emails are one address whatever the case it was typed in. Every office-user email
 * is stored trimmed and lower-case, and every lookup ignores case (rows saved before this may still
 * hold capitals).
 */
export function normaliseAccountEmail(raw: string): string {
  return raw.trim().toLowerCase();
}

type UserReader = Pick<PrismaClient, 'user'>;

/** Refuses an email another (not deleted) office user already signs in with, in any case. */
export async function assertNoOtherOfficeUserWithEmail(
  db: UserReader,
  email: string,
  exceptUserId?: string | null,
  message = 'Another office user already uses this email',
): Promise<void> {
  const clash = await db.user.findFirst({
    where: {
      email: { equals: normaliseAccountEmail(email), mode: 'insensitive' },
      deletedAt: null,
      ...(exceptUserId ? { id: { not: exceptUserId } } : {}),
    },
    select: { id: true },
  });
  if (clash) throw new ConflictException(message);
}

/**
 * The office user for a typed sign-in email. Ignores case; if older rows differ only in case, the
 * one typed exactly wins, else the oldest (the duplicates report lists these for the office to merge).
 */
export async function findOfficeUserByEmail(
  db: UserReader,
  email: string,
  opts: { activeOnly?: boolean } = {},
) {
  const typed = email.trim();
  if (!typed) return null;
  const rows = await db.user.findMany({
    where: {
      email: { equals: typed, mode: 'insensitive' },
      deletedAt: null,
      ...(opts.activeOnly ? { isActive: true } : {}),
    },
    orderBy: { createdAt: 'asc' },
    take: 5,
  });
  return rows.find((r) => r.email === typed) ?? rows[0] ?? null;
}

/** An employee's email as stored: trimmed and lower-case; blank means none. */
export function normaliseEmployeeEmail(
  raw: string | null | undefined,
): string | null | undefined {
  if (raw === undefined) return undefined;
  if (raw === null) return null;
  const e = normaliseAccountEmail(raw);
  return e || null;
}

type EmployeeReader = Pick<PrismaClient, 'employeePersonalDetail'>;

/**
 * U-1: refuses an employee email another (not deleted) employee already has, in any case. The
 * employee email becomes their Care app and website sign-in, so it must be theirs alone.
 */
export async function assertNoOtherEmployeeWithEmail(
  db: EmployeeReader,
  email: string | null | undefined,
  exceptEmployeeId?: string | null,
): Promise<void> {
  if (!email) return;
  const clash = await db.employeePersonalDetail.findFirst({
    where: {
      email: { equals: email, mode: 'insensitive' },
      employee: { deletedAt: null },
      ...(exceptEmployeeId ? { employeeId: { not: exceptEmployeeId } } : {}),
    },
    select: { firstName: true, lastName: true },
  });
  if (clash) {
    const who =
      [clash.firstName, clash.lastName].filter(Boolean).join(' ') ||
      'another employee';
    throw new ConflictException(
      `This email is already used by ${who}. Each person needs their own email.`,
    );
  }
}
