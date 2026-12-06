/**
 * A small in-memory stand-in for PrismaClient, for service-level specs that need several services to
 * share real rows (create here, read there) without a database. It supports the query shapes the
 * quote → billing specs use: equality / null / not / in / notIn / equals+insensitive / gt(e) / lt(e),
 * AND / OR, to-one and to-many relation filters (`is`-style object, `some`), include / select of
 * relations listed in RELATIONS, `_count`, orderBy, take, nested `create` on to-many relations,
 * upsert, updateMany, count, $transaction(cb) and $executeRaw (recorded, no-op).
 *
 * It is deliberately not a general Prisma emulator: an unknown relation or operator throws, so a spec
 * never passes because a filter was silently ignored.
 */
import { randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';

type Row = Record<string, any>;
type Rel = { kind: 'one'; model: string; fk: string } | { kind: 'many'; model: string; fk: string };

const one = (model: string, fk: string): Rel => ({ kind: 'one', model, fk });
const many = (model: string, fk: string): Rel => ({ kind: 'many', model, fk });

const RELATIONS: Record<string, Record<string, Rel>> = {
  enquiry: { quotations: many('enquiryQuotation', 'enquiryId'), events: many('enquiryEvent', 'enquiryId') },
  enquiryQuotation: { enquiry: one('enquiry', 'enquiryId'), versions: many('enquiryQuotationVersion', 'quotationId') },
  enquiryQuotationVersion: {
    quotation: one('enquiryQuotation', 'quotationId'),
    patterns: many('enquiryQuotationVisitPattern', 'versionId'),
    fundings: many('enquiryQuotationFunding', 'versionId'),
    extras: many('enquiryQuotationExtra', 'versionId'),
  },
  serviceUser: {
    status: one('serviceUserStatus', 'statusId'),
    defaultChargeCard: one('chargeCard', 'defaultChargeCardId'),
    currentFunding: one('serviceUserFunding', 'currentFundingId'),
    assignments: many('serviceUserAssignment', 'serviceUserId'),
  },
  serviceUserFunding: {
    funder: one('funder', 'funderId'),
    fundingType: one('fundingType', 'fundingTypeId'),
    defaultChargeCard: one('chargeCard', 'defaultChargeCardId'),
  },
  serviceUserFundingType: { billingFundingType: one('fundingType', 'billingFundingTypeId') },
  funder: {
    defaultChargeCard: one('chargeCard', 'defaultChargeCardId'),
    defaultInvoiceTemplate: one('invoiceTemplate', 'defaultInvoiceTemplateId'),
  },
  chargeCard: {
    rules: many('chargeCardRule', 'chargeCardId'),
    defaultFunders: many('funder', 'defaultChargeCardId'),
    defaultServiceUsers: many('serviceUser', 'defaultChargeCardId'),
    defaultFundings: many('serviceUserFunding', 'defaultChargeCardId'),
  },
};

/** Columns that default when a create leaves them out (only what the specs rely on). */
const DEFAULTS: Record<string, () => Row> = {
  serviceUserFunding: () => ({ isPrimary: false, isActive: true, splitPriority: 1, deletedAt: null, status: 'UNKNOWN' }),
  chargeCard: () => ({ deletedAt: null, status: 'DRAFT', billingFrequency: 'WEEKLY', defaultChargeMethod: 'HOURLY_PRO_RATA', currency: 'GBP' }),
  chargeCardRule: () => ({ priority: 0, sortOrder: 0, chargeableFlag: true, multiplier: null, minimumMinutes: null, startTime: null, endTime: null }),
  funder: () => ({ deletedAt: null, isActive: true, defaultChargeCardId: null, defaultInvoiceTemplateId: null }),
  serviceUser: () => ({ deletedAt: null, isActive: true, defaultChargeCardId: null, currentFundingId: null, invoiceBillingFrequency: 'WEEKLY', careLevel: null }),
  serviceUserAgreedCharge: () => ({ deletedAt: null, status: 'ACTIVE' }),
};

function cmpValue(a: unknown): unknown {
  if (a instanceof Date) return a.getTime();
  if (a instanceof Prisma.Decimal) return a.toNumber();
  return a;
}

export class InMemoryPrisma {
  readonly tables = new Map<string, Map<string, Row>>();
  readonly executed: unknown[][] = [];
  [model: string]: any;

  constructor() {
    return new Proxy(this, {
      get: (target, prop: string | symbol) => {
        if (typeof prop === 'symbol' || prop in target) return (target as any)[prop];
        return target.delegate(prop);
      },
    });
  }

  table(model: string): Map<string, Row> {
    let t = this.tables.get(model);
    if (!t) {
      t = new Map();
      this.tables.set(model, t);
    }
    return t;
  }

  rows(model: string): Row[] {
    return [...this.table(model).values()];
  }

  async $transaction<T>(arg: ((tx: InMemoryPrisma) => Promise<T>) | Promise<unknown>[]): Promise<T | unknown[]> {
    if (typeof arg === 'function') return arg(this);
    return Promise.all(arg);
  }

  async $executeRaw(strings: TemplateStringsArray, ...values: unknown[]) {
    this.executed.push([strings.join('?'), ...values]);
    return 1;
  }

  /** Row locks (SELECT ... FOR UPDATE) are recorded and return no rows; a single process needs no lock. */
  async $queryRaw(strings: TemplateStringsArray, ...values: unknown[]) {
    this.executed.push([strings.join('?'), ...values]);
    return [];
  }

  /* ─── matching ─── */

  private matches(model: string, row: Row, where: Row | undefined): boolean {
    if (!where) return true;
    for (const [key, cond] of Object.entries(where)) {
      if (cond === undefined) continue;
      if (key === 'AND') {
        const list = Array.isArray(cond) ? cond : [cond];
        if (!list.every((w) => this.matches(model, row, w))) return false;
        continue;
      }
      if (key === 'OR') {
        if (!(cond as Row[]).some((w) => this.matches(model, row, w))) return false;
        continue;
      }
      const rel = RELATIONS[model]?.[key];
      if (rel) {
        if (rel.kind === 'one') {
          const target = row[rel.fk] ? this.table(rel.model).get(row[rel.fk]) : undefined;
          if (!target || !this.matches(rel.model, target, cond as Row)) return false;
        } else {
          const children = this.rows(rel.model).filter((c) => c[rel.fk] === row.id);
          const c = cond as Row;
          if (c.some && !children.some((ch) => this.matches(rel.model, ch, c.some))) return false;
          if (c.none && children.some((ch) => this.matches(rel.model, ch, c.none))) return false;
        }
        continue;
      }
      if (!this.fieldMatches(row[key], cond)) return false;
    }
    return true;
  }

  private fieldMatches(value: unknown, cond: unknown): boolean {
    const v = value === undefined ? null : value;
    if (cond === null) return v === null;
    if (cond instanceof Date || cond instanceof Prisma.Decimal || typeof cond !== 'object') {
      return cmpValue(v) === cmpValue(cond);
    }
    const c = cond as Row;
    for (const [op, arg] of Object.entries(c)) {
      if (arg === undefined) continue;
      switch (op) {
        case 'equals':
          if (c.mode === 'insensitive' && typeof v === 'string' && typeof arg === 'string') {
            if (v.toLowerCase() !== arg.toLowerCase()) return false;
          } else if (cmpValue(v) !== cmpValue(arg)) return false;
          break;
        case 'mode':
          break;
        case 'not':
          if (arg === null ? v === null : this.fieldMatches(v, arg)) return false;
          break;
        case 'in':
          if (!(arg as unknown[]).some((a) => cmpValue(a) === cmpValue(v))) return false;
          break;
        case 'notIn':
          if ((arg as unknown[]).some((a) => cmpValue(a) === cmpValue(v))) return false;
          break;
        case 'gte':
          if (v === null || (cmpValue(v) as number) < (cmpValue(arg) as number)) return false;
          break;
        case 'gt':
          if (v === null || (cmpValue(v) as number) <= (cmpValue(arg) as number)) return false;
          break;
        case 'lte':
          if (v === null || (cmpValue(v) as number) > (cmpValue(arg) as number)) return false;
          break;
        case 'lt':
          if (v === null || (cmpValue(v) as number) >= (cmpValue(arg) as number)) return false;
          break;
        default:
          throw new Error(`InMemoryPrisma: unsupported filter "${op}"`);
      }
    }
    return true;
  }

  private sort(rows: Row[], orderBy: unknown): Row[] {
    if (!orderBy) return rows;
    const keys = (Array.isArray(orderBy) ? orderBy : [orderBy]).flatMap((o) => Object.entries(o as Row));
    return [...rows].sort((a, b) => {
      for (const [k, dir] of keys) {
        if (typeof dir !== 'string') continue;
        const av = cmpValue(a[k] ?? null) as any;
        const bv = cmpValue(b[k] ?? null) as any;
        if (av === bv) continue;
        if (av === null) return 1;
        if (bv === null) return -1;
        const r = av < bv ? -1 : 1;
        return dir === 'desc' ? -r : r;
      }
      return 0;
    });
  }

  /* ─── shaping ─── */

  private shape(model: string, row: Row, args: Row | undefined): Row {
    const spec = args?.include ?? args?.select;
    const out: Row = { ...row };
    if (!spec) return out;
    for (const [key, val] of Object.entries(spec as Row)) {
      if (!val) continue;
      if (key === '_count') {
        const sel = (val as Row).select ?? {};
        out._count = Object.fromEntries(
          Object.keys(sel).map((k) => {
            const rel = RELATIONS[model]?.[k];
            if (!rel || rel.kind !== 'many') throw new Error(`InMemoryPrisma: no to-many relation ${model}.${k}`);
            return [k, this.rows(rel.model).filter((c) => c[rel.fk] === row.id).length];
          }),
        );
        continue;
      }
      const rel = RELATIONS[model]?.[key];
      if (!rel) continue; // a plain column in a select
      const nested = val === true ? undefined : (val as Row);
      if (rel.kind === 'one') {
        const target = row[rel.fk] ? this.table(rel.model).get(row[rel.fk]) : undefined;
        out[key] = target ? this.shape(rel.model, target, nested) : null;
      } else {
        let children = this.rows(rel.model).filter((c) => c[rel.fk] === row.id);
        if (nested?.where) children = children.filter((c) => this.matches(rel.model, c, nested.where));
        children = this.sort(children, nested?.orderBy);
        out[key] = children.map((c) => this.shape(rel.model, c, nested));
      }
    }
    return out;
  }

  private insert(model: string, data: Row): Row {
    const now = new Date();
    const row: Row = { id: randomUUID(), createdAt: now, updatedAt: now, ...(DEFAULTS[model]?.() ?? {}) };
    const nestedCreates: Array<[Rel, Row[]]> = [];
    for (const [k, v] of Object.entries(data)) {
      const rel = RELATIONS[model]?.[k];
      if (rel && rel.kind === 'many' && v && typeof v === 'object' && 'create' in (v as Row)) {
        const c = (v as Row).create;
        nestedCreates.push([rel, Array.isArray(c) ? c : [c]]);
        continue;
      }
      if (v !== undefined) row[k] = v;
    }
    this.assertUnique(model, row);
    this.table(model).set(row.id, row);
    for (const [rel, list] of nestedCreates) for (const c of list) this.insert(rel.model, { ...c, [rel.fk]: row.id });
    return row;
  }

  /** The unique keys the carry-over relies on for idempotency (mirrors the migration). */
  private assertUnique(model: string, row: Row, exceptId?: string) {
    const keys: Record<string, string[][]> = {
      chargeCard: [['code'], ['sourceQuotationVersionId']],
      funder: [['privateClientServiceUserId']],
      serviceUserFunding: [['sourceQuotationVersionId', 'sourceQuotationPayerKey']],
      serviceUserAgreedCharge: [['sourceQuotationExtraId']],
      quoteBillingCarryOver: [['quotationVersionId']],
    };
    for (const cols of keys[model] ?? []) {
      if (cols.some((c) => row[c] == null)) continue;
      const clash = this.rows(model).find((r) => r.id !== exceptId && cols.every((c) => r[c] === row[c]));
      if (clash) {
        throw new Prisma.PrismaClientKnownRequestError(`Unique constraint failed on ${model}(${cols.join(',')})`, {
          code: 'P2002',
          clientVersion: 'in-memory',
        });
      }
    }
  }

  private findUniqueRow(model: string, where: Row): Row | undefined {
    return this.rows(model).find((r) => this.matches(model, r, where));
  }

  delegate(model: string) {
    return {
      findUnique: async (args: Row) => {
        const r = this.findUniqueRow(model, args.where);
        return r ? this.shape(model, r, args) : null;
      },
      findUniqueOrThrow: async (args: Row) => {
        const r = this.findUniqueRow(model, args.where);
        if (!r) throw new Error(`InMemoryPrisma: ${model} not found`);
        return this.shape(model, r, args);
      },
      findFirst: async (args: Row = {}) => {
        const r = this.sort(this.rows(model).filter((x) => this.matches(model, x, args.where)), args.orderBy)[0];
        return r ? this.shape(model, r, args) : null;
      },
      findFirstOrThrow: async (args: Row = {}) => {
        const r = this.sort(this.rows(model).filter((x) => this.matches(model, x, args.where)), args.orderBy)[0];
        if (!r) throw new Error(`InMemoryPrisma: ${model} not found`);
        return this.shape(model, r, args);
      },
      findMany: async (args: Row = {}) => {
        let rows = this.sort(this.rows(model).filter((x) => this.matches(model, x, args.where)), args.orderBy);
        if (args.take != null) rows = rows.slice(0, args.take);
        return rows.map((r) => this.shape(model, r, args));
      },
      count: async (args: Row = {}) => this.rows(model).filter((x) => this.matches(model, x, args.where)).length,
      create: async (args: Row) => this.shape(model, this.insert(model, args.data), args),
      createMany: async (args: Row) => {
        for (const d of args.data as Row[]) this.insert(model, d);
        return { count: (args.data as Row[]).length };
      },
      update: async (args: Row) => {
        const r = this.findUniqueRow(model, args.where);
        if (!r) throw new Error(`InMemoryPrisma: ${model} to update not found`);
        const patch: Row = {};
        for (const [k, v] of Object.entries(args.data as Row)) {
          const rel = RELATIONS[model]?.[k];
          if (rel && rel.kind === 'many' && v && typeof v === 'object' && 'create' in (v as Row)) {
            const c = (v as Row).create;
            for (const item of Array.isArray(c) ? c : [c]) this.insert(rel.model, { ...item, [rel.fk]: r.id });
            continue;
          }
          if (v !== undefined) patch[k] = v;
        }
        this.assertUnique(model, { ...r, ...patch }, r.id);
        Object.assign(r, patch, { updatedAt: new Date() });
        return this.shape(model, r, args);
      },
      updateMany: async (args: Row) => {
        const rows = this.rows(model).filter((x) => this.matches(model, x, args.where));
        for (const r of rows) Object.assign(r, args.data, { updatedAt: new Date() });
        return { count: rows.length };
      },
      upsert: async (args: Row) => {
        const r = this.findUniqueRow(model, args.where);
        if (r) {
          Object.assign(r, args.update, { updatedAt: new Date() });
          return this.shape(model, r, args);
        }
        return this.shape(model, this.insert(model, args.create), args);
      },
      deleteMany: async (args: Row = {}) => {
        const rows = this.rows(model).filter((x) => this.matches(model, x, args.where));
        for (const r of rows) this.table(model).delete(r.id);
        return { count: rows.length };
      },
    };
  }
}
