import type { PrismaClient } from '@prisma/client';

/**
 * U-1 one-off report: sign-in accounts whose emails differ only in case (or surrounding spaces).
 * Read only. Before the fix an office user could be added as "HR@…" next to "hr@…"; login and
 * password reset then depended on how the address was typed. The office merges or removes these by hand.
 */
export type EmailCaseDuplicate = {
  kind:
    | 'Office user'
    | 'Care app account'
    | 'Family portal account'
    | 'Employee email';
  email: string;
  rows: Array<{
    id: string;
    email: string;
    label: string;
    createdAt: Date | null;
  }>;
};

type Row = { id: string; email: string; label: string; createdAt: Date | null };

function group(
  kind: EmailCaseDuplicate['kind'],
  rows: Row[],
): EmailCaseDuplicate[] {
  const byKey = new Map<string, Row[]>();
  for (const r of rows) {
    const key = r.email.trim().toLowerCase();
    if (!key) continue;
    byKey.set(key, [...(byKey.get(key) ?? []), r]);
  }
  return [...byKey.entries()]
    .filter(([, list]) => list.length > 1)
    .map(([email, list]) => ({ kind, email, rows: list }));
}

const name = (first?: string | null, last?: string | null) =>
  [first, last].filter(Boolean).join(' ') || '(no name)';

export async function findEmailCaseDuplicates(
  prisma: PrismaClient,
): Promise<EmailCaseDuplicate[]> {
  const [users, appAccounts, familyAccounts, employees] = await Promise.all([
    prisma.user.findMany({
      where: { deletedAt: null },
      select: {
        id: true,
        email: true,
        firstName: true,
        lastName: true,
        createdAt: true,
      },
    }),
    prisma.employeePortalAccount.findMany({
      where: { deletedAt: null },
      select: { id: true, email: true, createdAt: true, employeeId: true },
    }),
    prisma.serviceUserPortalAccount.findMany({
      where: { deletedAt: null },
      select: { id: true, email: true, createdAt: true, serviceUserId: true },
    }),
    prisma.employeePersonalDetail.findMany({
      where: { email: { not: null }, employee: { deletedAt: null } },
      select: {
        id: true,
        email: true,
        firstName: true,
        lastName: true,
        employeeId: true,
      },
    }),
  ]);
  return [
    ...group(
      'Office user',
      users.map((u) => ({
        id: u.id,
        email: u.email,
        label: name(u.firstName, u.lastName),
        createdAt: u.createdAt,
      })),
    ),
    ...group(
      'Care app account',
      appAccounts.map((a) => ({
        id: a.id,
        email: a.email,
        label: `employee ${a.employeeId}`,
        createdAt: a.createdAt,
      })),
    ),
    ...group(
      'Family portal account',
      familyAccounts.map((a) => ({
        id: a.id,
        email: a.email,
        label: `service user ${a.serviceUserId}`,
        createdAt: a.createdAt,
      })),
    ),
    ...group(
      'Employee email',
      employees.map((e) => ({
        id: e.employeeId,
        email: e.email ?? '',
        label: name(e.firstName, e.lastName),
        createdAt: null,
      })),
    ),
  ];
}
