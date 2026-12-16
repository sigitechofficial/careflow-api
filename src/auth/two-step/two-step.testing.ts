/* eslint-disable @typescript-eslint/no-explicit-any -- a small stand-in for the Prisma client */
import { fakeSignInLockDb } from '../sign-in-lock/sign-in-lock.testing';

function matches(row: any, where: any = {}): boolean {
  return Object.entries(where).every(([k, v]: [string, any]) => {
    if (k === 'OR') return v.some((w: any) => matches(row, w));
    const value = row[k] ?? null;
    if (v && typeof v === 'object' && !(v instanceof Date)) {
      if ('gt' in v) return value !== null && value > v.gt;
      if ('lt' in v) return value !== null && value < v.lt;
      if ('lte' in v) return value !== null && value <= v.lte;
    }
    return value === v;
  });
}

function table(defaults: () => any = () => ({})) {
  const rows: any[] = [];
  const write = (r: any, data: any) => {
    for (const [k, v] of Object.entries<any>(data))
      r[k] = v && typeof v === 'object' && 'increment' in v ? r[k] + v.increment : v;
    return r;
  };
  return {
    rows,
    findUnique: async ({ where }: any) => {
      const r = rows.find((x) => matches(x, where));
      return r ? { ...r } : null;
    },
    findMany: async ({ where }: any) => rows.filter((r) => matches(r, where)),
    create: async ({ data }: any) => {
      const r = { ...defaults(), ...data };
      rows.push(r);
      return { ...r };
    },
    update: async ({ where, data }: any) => write(rows.find((r) => matches(r, where)), data),
    updateMany: async ({ where, data }: any) => {
      const hit = rows.filter((r) => matches(r, where));
      hit.forEach((r) => write(r, data));
      return { count: hit.length };
    },
    upsert: async ({ where, create, update }: any) => {
      const r = rows.find((x) => matches(x, where));
      if (r) return write(r, update);
      rows.push({ ...defaults(), ...create });
      return create;
    },
    deleteMany: async ({ where }: any) => {
      const hit = rows.filter((r) => matches(r, where));
      for (const r of hit) rows.splice(rows.indexOf(r), 1);
      return { count: hit.length };
    },
    aggregate: async ({ where }: any) => ({
      _sum: { emailsSent: rows.filter((r) => matches(r, where)).reduce((n, r) => n + r.emailsSent, 0) },
    }),
  };
}

/** Tests only: the tables two-step sign-in uses, with one office user. */
export function fakeTwoStepDb(user: { id: string } & Record<string, unknown>, settings: Record<string, unknown>) {
  const db: any = fakeSignInLockDb(settings);
  const lockRaw = db.$executeRaw;
  db.user = {
    findFirst: async ({ where }: any) => (where.id === user.id && user.isActive !== false ? user : null),
  };
  db.userTwoStep = table(() => ({ encryptedSecret: null, pendingEncryptedSecret: null, enrolledAt: null, lastTotpStep: null, recoveryCodeHashes: [] }));
  db.signInChallenge = table(() => ({ attempts: 0, emailCodeHash: null, emailsSent: 0, consumedAt: null, createdAt: new Date() }));
  db.trustedDevice = table(() => ({ createdAt: new Date(), lastUsedAt: new Date() }));
  db.$executeRaw = async (sql: TemplateStringsArray, ...args: any[]) => {
    if (!sql.join('').includes('array_remove')) return lockRaw(sql, ...args);
    const [hash, , userId] = args;
    const r = db.userTwoStep.rows.find((x: any) => x.userId === userId && x.enrolledAt && x.recoveryCodeHashes.includes(hash));
    if (!r) return 0;
    r.recoveryCodeHashes = r.recoveryCodeHashes.filter((h: string) => h !== hash);
    return 1;
  };
  return db;
}
