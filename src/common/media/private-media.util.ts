import { createHmac, timingSafeEqual } from 'crypto';
import { posix } from 'path';

/**
 * What in the uploads folder may be served as public static files, and how private files are
 * reached instead (RP-42).
 *
 * Default deny: a stored file is public only when its area is on {@link PUBLIC_UPLOAD_AREAS} (or,
 * until migrated, {@link LEGACY_PUBLIC_UPLOAD_AREAS}). Everything else is private storage:
 *
 *  - Service user files ({@link SIGNED_PRIVATE_AREAS}: photos, documents, contracts, inventory
 *    photos, initial assessment pictures and attachments, body map photos, visit photos and incident
 *    pictures taken in the Care app) are referenced in API responses by a short-lived signed link
 *    (`/files/private/<path>?exp=&sig=`), issued only inside a response the caller was authorised and
 *    branch-scoped to receive. The link is bound to that one file and expires; it is served with
 *    `Cache-Control: private, no-store`. Stored values stay `/uploads/<path>`; links sent back in a
 *    request are turned back into the stored value.
 *  - Every other private area is reached only through its own permission-checked download endpoint
 *    (incident attachments, referral and recruitment mailbox attachments, recorded assessment
 *    conversations, specialist pathway documents, policies, CQC evidence).
 */

/** Organisation assets with no personal data: the company logo and care plan icons / pictures. */
export const PUBLIC_UPLOAD_AREAS = ['company/', 'care-pathway/', 'gallery-images/'] as const;

/**
 * Staff and recruitment files still served publicly. Not service user data and not part of RP-42;
 * listed (not silently allowed) so they are moved behind authenticated downloads in their own change.
 */
export const LEGACY_PUBLIC_UPLOAD_AREAS: Record<string, string> = {
  'employees/': 'Staff photos, documents, compliance and HR files: pending their own move to private storage (HR access control).',
  'recruitment/': 'Candidate CVs: pending their own move to private storage (recruitment access control).',
};

/** Private areas whose files are referenced by signed links in API responses. */
export const SIGNED_PRIVATE_AREAS = [
  'service-users/',
  'body-map/',
  'employee-app-observations/',
  'employee-app-incidents/',
] as const;

export const PRIVATE_MEDIA_ROUTE = '/files/private/';
const STORED_PREFIX = '/uploads/';
/** Long enough for a page to stay open; rounded so repeated reads give the same link. */
const LINK_TTL_MS = 60 * 60 * 1000;
const LINK_STEP_MS = 10 * 60 * 1000;

/**
 * A request path or stored path below the uploads folder ("service-users/photos/a.jpg"), decoded,
 * normalised and lower-cased for the area check, or null when it is not a valid relative path.
 */
export function uploadRelativePath(path: string): string | null {
  let p: string;
  try {
    p = decodeURIComponent(path);
  } catch {
    return null;
  }
  p = posix.normalize(p.replace(/\\/g, '/'));
  if (p.startsWith('/files/uploads/')) p = p.slice('/files/uploads/'.length);
  else if (p.startsWith(STORED_PREFIX)) p = p.slice(STORED_PREFIX.length);
  else return null;
  if (!p || p.startsWith('..') || p.includes('\0') || p.startsWith('/')) return null;
  return p;
}

/** May this uploads-relative path be served as a public static file? (Default: no.) */
export function isPublicUpload(relativePath: string): boolean {
  const p = relativePath.toLowerCase();
  return (
    PUBLIC_UPLOAD_AREAS.some((a) => p.startsWith(a)) ||
    Object.keys(LEGACY_PUBLIC_UPLOAD_AREAS).some((a) => p.startsWith(a))
  );
}

function signingKey(): string {
  const secret = process.env.JWT_ACCESS_TOKEN_SECRET;
  if (!secret) throw new Error('JWT_ACCESS_TOKEN_SECRET is not set');
  return `private-media:${secret}`;
}

function signature(relativePath: string, exp: number): string {
  return createHmac('sha256', signingKey()).update(`${relativePath}:${exp}`).digest('base64url');
}

/** Is this a stored `/uploads/...` value in an area that responses carry as a signed link? */
export function isSignedPrivateStoredPath(value: string): boolean {
  if (!value.startsWith(STORED_PREFIX)) return false;
  const rel = value.slice(STORED_PREFIX.length).split(/[?#]/)[0]!;
  if (!rel || rel.includes('..') || /\s/.test(value)) return false;
  const lower = rel.toLowerCase();
  return SIGNED_PRIVATE_AREAS.some((a) => lower.startsWith(a));
}

/** The signed link for a stored private path (`/uploads/service-users/photos/a.jpg`). */
export function signedPrivateMediaUrl(stored: string, now = Date.now()): string {
  const rel = stored.slice(STORED_PREFIX.length).split(/[?#]/)[0]!;
  const exp = Math.ceil((now + LINK_TTL_MS) / LINK_STEP_MS) * LINK_STEP_MS;
  const encoded = rel.split('/').map(encodeURIComponent).join('/');
  return `${PRIVATE_MEDIA_ROUTE}${encoded}?exp=${exp}&sig=${signature(rel, exp)}`;
}

/** Checks a signed link's path, expiry and signature (constant-time). */
export function verifyPrivateMediaSignature(
  relativePath: string,
  exp: string | undefined,
  sig: string | undefined,
  now = Date.now(),
): boolean {
  if (!exp || !sig || !/^\d+$/.test(exp)) return false;
  const expMs = Number(exp);
  if (!Number.isFinite(expMs) || expMs < now || expMs > now + LINK_TTL_MS + LINK_STEP_MS) return false;
  const lower = relativePath.toLowerCase();
  if (!SIGNED_PRIVATE_AREAS.some((a) => lower.startsWith(a))) return false;
  const expected = Buffer.from(signature(relativePath, expMs));
  const given = Buffer.from(sig);
  return expected.length === given.length && timingSafeEqual(expected, given);
}

/**
 * A signed link sent back by a client (relative or absolute, any API base) as the stored value
 * (`/uploads/<path>`); any other string is returned unchanged.
 */
export function storedPathFromSignedLink(value: string): string {
  const at = value.indexOf(PRIVATE_MEDIA_ROUTE);
  if (at < 0 || !/[?&]sig=/.test(value)) return value;
  // Whatever API base the client put in front (https://api.host, /api): only a plain origin and/or path.
  if (at > 0 && !/^(https?:\/\/[^/?#\s]+)?(\/[^?#\s]*)?$/i.test(value.slice(0, at))) return value;
  const rel = value.slice(at + PRIVATE_MEDIA_ROUTE.length).split(/[?#]/)[0]!;
  let decoded: string;
  try {
    decoded = rel.split('/').map(decodeURIComponent).join('/');
  } catch {
    return value;
  }
  const stored = `${STORED_PREFIX}${decoded}`;
  return isSignedPrivateStoredPath(stored) ? stored : value;
}

function shouldWalk(value: object): boolean {
  if (Array.isArray(value)) return true;
  const proto = Object.getPrototypeOf(value);
  if (proto === Object.prototype || proto === null) return true;
  if (ArrayBuffer.isView(value) || value instanceof Date || value instanceof Map || value instanceof Set) return false;
  return typeof (value as { toJSON?: unknown }).toJSON !== 'function';
}

/**
 * Copy-on-write: returns `value` with `fn` applied to every string at any depth. Untouched subtrees
 * keep their identity; inputs are never changed (same walker design as stripSecretFields).
 */
export function mapStringsDeep<T>(value: T, fn: (s: string) => string): T {
  const seen = new WeakMap<object, unknown>();
  const walk = (v: unknown): unknown => {
    if (typeof v === 'string') return fn(v);
    if (v === null || typeof v !== 'object' || !shouldWalk(v)) return v;
    if (seen.has(v)) return seen.get(v);
    seen.set(v, v);
    if (Array.isArray(v)) {
      let out: unknown[] | null = null;
      for (let i = 0; i < v.length; i++) {
        const next = walk(v[i]);
        if (next !== v[i]) {
          out ??= v.slice();
          out[i] = next;
        }
      }
      const result = out ?? v;
      seen.set(v, result);
      return result;
    }
    const source = v as Record<string, unknown>;
    let out: Record<string, unknown> | null = null;
    for (const key of Object.keys(source)) {
      const next = walk(source[key]);
      if (next !== source[key]) {
        out ??= { ...source };
        out[key] = next;
      }
    }
    const result = out ?? v;
    seen.set(v, result);
    return result;
  };
  return walk(value) as T;
}

/** Response side: stored private paths become signed links. */
export function signPrivateMediaLinks<T>(value: T, now = Date.now()): T {
  return mapStringsDeep(value, (s) => (isSignedPrivateStoredPath(s) ? signedPrivateMediaUrl(s, now) : s));
}

/** Request side: signed links sent back become the stored paths again. */
export function unsignPrivateMediaLinks<T>(value: T): T {
  return mapStringsDeep(value, (s) => (s.includes(PRIVATE_MEDIA_ROUTE) ? storedPathFromSignedLink(s) : s));
}
