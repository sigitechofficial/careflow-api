/**
 * RP-45 meta-test: every route is authenticated, permission-checked and (for record routes on the
 * referral → service user journey) branch-scoped by declaration.
 *
 * It loads every `*.controller.ts` under src and reads Nest's own route metadata (the same metadata
 * the router uses), so a new route, or a route that loses its guard or rule, fails here in CI.
 */
import { readdirSync, statSync } from 'fs';
import { join, relative } from 'path';
import { Reflector } from '@nestjs/core';
import { MetadataScanner } from '@nestjs/core/metadata-scanner';
import { GUARDS_METADATA, METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { RequestMethod } from '@nestjs/common';
import { JwtAuthGuard } from '../guards/jwt-auth.guard';
import { PermissionsGuard } from '../guards/permissions.guard';
import { PAYROLL_SCOPE_KEY, PayrollScopeGuard } from '../guards/payroll-scope.guard';
import { ANY_PERMISSIONS_KEY, PERMISSIONS_KEY } from '../decorators/permissions.decorator';
import { IS_PUBLIC_KEY } from '../decorators/public.decorator';
import { RecordScopeGuard, recordScopeRulesFor } from './record-scope.guard';

type Route = {
  file: string;
  controller: string;
  handler: string;
  method: string;
  path: string;
  guards: unknown[];
  isPublic: boolean;
  hasPermission: boolean;
  recordScope: unknown[] | undefined;
  payrollScope: unknown;
};

const SRC = join(__dirname, '..', '..');
const reflector = new Reflector();
const scanner = new MetadataScanner();

function controllerFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) {
      if (name === 'node_modules') continue;
      out.push(...controllerFiles(full));
    } else if (name.endsWith('.controller.ts')) {
      out.push(full);
    }
  }
  return out;
}

function joinPath(...parts: string[]): string {
  return '/' + parts.map((p) => p.replace(/^\/+|\/+$/g, '')).filter(Boolean).join('/');
}

function asArray(v: unknown): string[] {
  if (v === undefined) return [''];
  return Array.isArray(v) ? (v as string[]) : [v as string];
}

function collectRoutes(): Route[] {
  const routes: Route[] = [];
  for (const file of controllerFiles(SRC)) {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const mod = require(file) as Record<string, unknown>;
    for (const exported of Object.values(mod)) {
      if (typeof exported !== 'function') continue;
      const ctrlPath = Reflect.getMetadata(PATH_METADATA, exported);
      if (ctrlPath === undefined || !Reflect.hasOwnMetadata('__controller__', exported)) continue;
      const proto = (exported as { prototype: object }).prototype;
      const classGuards: unknown[] = Reflect.getMetadata(GUARDS_METADATA, exported) ?? [];
      for (const name of scanner.getAllMethodNames(proto)) {
        const handler = (proto as Record<string, object>)[name];
        const methodPath = Reflect.getMetadata(PATH_METADATA, handler);
        if (methodPath === undefined) continue;
        const method = RequestMethod[Reflect.getMetadata(METHOD_METADATA, handler) as number];
        const methodGuards: unknown[] = Reflect.getMetadata(GUARDS_METADATA, handler) ?? [];
        const any = reflector.getAllAndOverride<string[]>(ANY_PERMISSIONS_KEY, [handler as never, exported]);
        const all = reflector.getAllAndOverride<string[]>(PERMISSIONS_KEY, [handler as never, exported]);
        for (const cp of asArray(ctrlPath)) {
          for (const mp of asArray(methodPath)) {
            routes.push({
              file: relative(SRC, file).replace(/\\/g, '/'),
              controller: (exported as { name: string }).name,
              handler: name,
              method,
              path: joinPath(cp, mp),
              guards: [...classGuards, ...methodGuards],
              isPublic: reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [handler as never, exported]) === true,
              hasPermission: Boolean(any?.length || all?.length),
              recordScope: recordScopeRulesFor(reflector, handler, exported),
              payrollScope: reflector.getAllAndOverride(PAYROLL_SCOPE_KEY, [handler as never, exported]),
            });
          }
        }
      }
    }
  }
  return routes;
}

const label = (r: Route) => `${r.method} ${r.path}  (${r.controller}.${r.handler}, ${r.file})`;

/**
 * Path prefixes of the referral → paying service user journey held to the full rule set. `/funders` is
 * included since private payer accounts (RP-19) made some funders a person's personal data (RP-58);
 * `/approvals` since an approval request carries the money and the person it is about (RP-37).
 */
const JOURNEY_PREFIXES = ['/service-users', '/crm', '/referral-mailbox', '/billing', '/funders', '/approvals'];
/** Route parameters that name a branch-owned record. */
const RECORD_PARAMS = [':id', ':serviceUserId', ':enquiryId'];

/**
 * Journey routes that are deliberately not staff-JWT + permission routes. Each needs a reason.
 * Keyed by "METHOD path".
 */
const AUTH_EXEMPT: Record<string, string> = {
  'GET /referral-mailbox/google/callback':
    'OAuth redirect from Google: the browser arrives without a bearer token; the signed one-time state (ReferralOAuthState) identifies the user.',
  'GET /referral-mailbox/microsoft/callback':
    'OAuth redirect from Microsoft: as above, authorised by the one-time state.',
  'POST /referral-mailbox/inbound/:mailboxId/:token':
    'Inbound-email webhook from the mail provider: authorised by the per-mailbox secret in the URL (SHA-256 compared).',
};

/**
 * RP-40 pending: billing routes that took a record id without a scope rule. RP-40 scoped every one of
 * them (invoice runs and payments organisation-wide, per-person invoices and charge-card resolution by
 * service user, charge / pay cards by what they are attached to, organisation configuration read by
 * every branch and changed organisation-wide), so the list is empty and must stay empty: a billing
 * route with a record id and no rule fails the test below. No exemptions without a written reason.
 */
const RP40_PENDING_SCOPE: string[] = [];

describe('RP-45 route authorisation meta-test', () => {
  const routes = collectRoutes();
  const journey = routes.filter((r) => JOURNEY_PREFIXES.some((p) => r.path === p || r.path.startsWith(p + '/')));
  const key = (r: Route) => `${r.method} ${r.path}`;

  it('finds the journey controllers', () => {
    expect(routes.length).toBeGreaterThan(500);
    expect(journey.length).toBeGreaterThan(200);
  });

  it('covers /funders/:id (RP-58)', () => {
    const byId = journey.filter((r) => r.path === '/funders/:id').map((r) => r.method).sort();
    expect(byId).toEqual(['DELETE', 'GET', 'PATCH']);
  });

  it('every journey route requires JwtAuthGuard and PermissionsGuard and a permission, unless @Public or exempt with a reason', () => {
    const failures = journey
      .filter((r) => !r.isPublic && !AUTH_EXEMPT[key(r)])
      .filter((r) => !r.guards.includes(JwtAuthGuard) || !r.guards.includes(PermissionsGuard) || !r.hasPermission)
      .map(label);
    expect(failures).toEqual([]);
  });

  it('auth exemptions still exist (remove stale entries)', () => {
    const present = new Set(journey.map(key));
    expect(Object.keys(AUTH_EXEMPT).filter((k) => !present.has(k))).toEqual([]);
  });

  it('every journey route with a record id declares a scope rule enforced by its guard', () => {
    const failures = journey
      .filter((r) => !r.isPublic && !AUTH_EXEMPT[key(r)])
      .filter((r) => RECORD_PARAMS.some((p) => r.path.split('/').includes(p)))
      .filter((r) => !RP40_PENDING_SCOPE.includes(key(r)))
      .filter((r) => {
        if (r.recordScope?.length) return !r.guards.includes(RecordScopeGuard);
        if (r.payrollScope) return !r.guards.includes(PayrollScopeGuard);
        return true;
      })
      .map(label);
    expect(failures).toEqual([]);
  });

  it('every route that declares a record scope rule lists RecordScopeGuard after JwtAuthGuard and PermissionsGuard', () => {
    const failures = routes
      .filter((r) => r.recordScope?.length)
      .filter((r) => {
        const scopeAt = r.guards.indexOf(RecordScopeGuard);
        return scopeAt < 0 || scopeAt < r.guards.indexOf(JwtAuthGuard) || scopeAt < r.guards.indexOf(PermissionsGuard);
      })
      .map(label);
    expect(failures).toEqual([]);
  });

  it('every route in the application is authenticated or @Public, or listed with a reason', () => {
    const failures = routes
      .filter((r) => !r.isPublic && !AUTH_EXEMPT[key(r)])
      .filter((r) => r.guards.length === 0)
      .map(label);
    expect(failures.filter((f) => !APP_WIDE_KNOWN_UNGUARDED.some((k) => f.startsWith(k)))).toEqual([]);
  });

  it('RP-40: every billing and funder route declares a scope rule enforced by its guard (lists included)', () => {
    const failures = routes
      .filter((r) => r.path.startsWith('/billing/') || r.path === '/billing' || r.path.startsWith('/funders'))
      .filter((r) => !r.isPublic && !AUTH_EXEMPT[key(r)])
      .filter((r) => {
        if (r.recordScope?.length) return !r.guards.includes(RecordScopeGuard);
        if (r.payrollScope) return !r.guards.includes(PayrollScopeGuard);
        return true;
      })
      .map(label);
    expect(failures).toEqual([]);
  });

  it('RP-40: invoice run records and actions are organisation-wide; lists are branch lists; per-person invoices follow the person', () => {
    const rule = (k: string) => journey.find((r) => key(r) === k)?.recordScope;
    for (const k of [
      'GET /billing/invoice-runs/:id',
      'GET /billing/invoice-runs/:id/export',
      'POST /billing/invoice-runs/:id/calculate',
      'POST /billing/invoice-runs/:id/approve',
      'POST /billing/invoice-runs/:id/lock',
      'POST /billing/invoice-runs/:id/send',
      'GET /billing/invoice-runs/:id/email-recipients',
      'POST /billing/invoice-runs/:id/email-invoices',
      'GET /billing/invoice-runs/:id/service-user-email-preview',
      'POST /billing/invoice-runs/:id/email-service-user',
      'GET /billing/payments/:id',
      'POST /billing/payments/:id/allocations',
      'POST /billing/payments/:id/allocations/:allocationId/reverse',
    ]) {
      expect([k, rule(k)]).toEqual([k, [expect.objectContaining({ kind: 'organisation', permission: 'billing.scope.organisation' })]]);
    }
    expect(rule('GET /billing/invoice-runs')).toEqual([
      { kind: 'branchList', organisationPermission: 'billing.scope.organisation' },
    ]);
    expect(rule('GET /billing/invoice-runs/service-user/:serviceUserId')).toEqual([
      { kind: 'serviceUser', key: 'serviceUserId' },
    ]);
    expect(rule('GET /billing/charge-cards/resolve/:serviceUserId')).toEqual([{ kind: 'serviceUser', key: 'serviceUserId' }]);
  });

  it('RP-37: every approval request route follows the request (person / branch / organisation); lists filter in the service', () => {
    const rule = (k: string) => journey.find((r) => key(r) === k)?.recordScope;
    for (const k of ['GET /approvals/:id', 'POST /approvals/:id/approve', 'POST /approvals/:id/reject', 'POST /approvals/:id/cancel']) {
      expect([k, rule(k)]).toEqual([k, [{ kind: 'approvalRequest', key: 'id' }]]);
    }
    for (const k of ['GET /approvals', 'GET /approvals/summary']) {
      expect([k, rule(k)]).toEqual([k, [expect.objectContaining({ kind: 'filteredInService' })]]);
    }
    expect(rule('GET /billing/invoice-runs/:id/approval')).toEqual([
      expect.objectContaining({ kind: 'organisation', permission: 'billing.scope.organisation' }),
    ]);
  });

  it('RP-40 pending list holds only billing routes that still exist and still lack a rule', () => {
    expect(RP40_PENDING_SCOPE).toEqual([]);
    expect(RP40_PENDING_SCOPE.filter((k) => !/^(GET|POST|PATCH|PUT|DELETE) \/billing\//.test(k))).toEqual([]);
    const byKey = new Map(journey.map((r) => [key(r), r]));
    // Remove an entry as soon as RP-40 gives the route a rule (or the route goes away).
    expect(RP40_PENDING_SCOPE.filter((k) => !byKey.has(k) || byKey.get(k)!.recordScope?.length || byKey.get(k)!.payrollScope)).toEqual([]);
  });
});

/** Routes outside the journey with no guard at all, each with a reason (kept short on purpose). */
const APP_WIDE_KNOWN_UNGUARDED: string[] = [
  // Signed, expiring links (HMAC of id + expiry; checked in the handler, 404 on a bad signature), opened by
  // <video>/<a> elements that cannot send a bearer token.
  'GET /body-map/videos/:videoId/:kind ',
  'GET /learning/certificate-pdf/:id ',
  'GET /learning/files/:fileId ',
  // Liveness / readiness probes for the hosting platform; return no data.
  'GET /health/live ',
  'GET /health/ready ',
  // Inbound-email webhook: see AUTH_EXEMPT.
  'POST /referral-mailbox/inbound/:mailboxId/:token ',
];
