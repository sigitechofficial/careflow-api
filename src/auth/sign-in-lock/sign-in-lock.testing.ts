/** Tests only: a sign-in lock that never locks anyone, for specs about something else. */
export function fakeSignInLock() {
  return {
    lockedUntil: jest.fn(async () => null),
    recordFailure: jest.fn(async () => null),
    clearAfterSignIn: jest.fn(async () => null),
    exception: jest.fn(),
  };
}

type Row = {
  accountKind: string;
  accountId: string;
  failedCount: number;
  firstFailedAt: Date | null;
  lockedUntil: Date | null;
};
/* eslint-disable @typescript-eslint/no-explicit-any -- a small stand-in for the Prisma client */

/** Tests only: an in-memory SignInLock table, with the raw statements SignInLockService uses. */
export function fakeSignInLockDb(settings: Record<string, unknown> | null = null) {
  const rows: Row[] = [];
  const key = (w: any) => w.accountKind_accountId as { accountKind: string; accountId: string };
  const find = (k: { accountKind: string; accountId: string }) =>
    rows.find((r) => r.accountKind === k.accountKind && r.accountId === k.accountId);
  const db: any = {
    rows,
    settings,
    organisationGeneralSettings: { findFirst: async () => db.settings },
    companyProfile: { findFirst: async () => null },
    $transaction: async (fn: (tx: any) => Promise<unknown>) => fn(db),
    $executeRaw: async (_sql: TemplateStringsArray, accountKind: string, accountId: string) => {
      if (!find({ accountKind, accountId }))
        rows.push({ accountKind, accountId, failedCount: 0, firstFailedAt: null, lockedUntil: null });
      return 1;
    },
    $queryRaw: async () => [],
    signInLock: {
      findUnique: async ({ where }: any) => {
        const r = find(key(where));
        return r ? { ...r } : null;
      },
      findMany: async ({ where }: any) =>
        rows.filter((r) => r.accountKind === where.accountKind && r.lockedUntil && r.lockedUntil > where.lockedUntil.gt),
      update: async ({ where, data }: any) => Object.assign(find(key(where))!, data),
      deleteMany: async ({ where }: any) => {
        const gone = rows.filter(
          (r) =>
            r.accountKind === where.accountKind &&
            r.accountId === where.accountId &&
            (!where.OR || !r.lockedUntil || r.lockedUntil <= new Date()),
        );
        for (const r of gone) rows.splice(rows.indexOf(r), 1);
        return { count: gone.length };
      },
    },
  };
  return db;
}

/** Tests only: two-step sign-in that never asks for a code, for specs about something else. */
export const fakeTwoStep = () => ({ begin: jest.fn(async () => null) });
