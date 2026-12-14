/**
 * RP-90: refuses an organisation-wide destructive maintenance script anywhere but a local dev/test
 * database, unless the operator passes the explicit acknowledgement flag.
 *
 * Refused when NODE_ENV=production, or when DATABASE_URL points at a host that is not this machine
 * (localhost, 127.x.x.x, ::1, *.localhost, or a Unix socket). Pure, so it is unit tested.
 */

export type DestructiveScriptTarget = {
  databaseName: string;
  host: string;
  local: boolean;
};

export type DestructiveScriptDecision = DestructiveScriptTarget & {
  allowed: boolean;
  /** Why it is refused (empty when allowed without the flag). */
  refusals: string[];
  acknowledged: boolean;
};

function isLocalHost(host: string): boolean {
  const h = host.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!h) return true; // no host: Unix socket on this machine
  if (h.startsWith('/')) return true;
  if (h === 'localhost' || h.endsWith('.localhost')) return true;
  if (h === '::1') return true;
  return /^127(?:\.\d{1,3}){3}$/.test(h);
}

export function describeDatabaseUrl(databaseUrl: string | undefined): DestructiveScriptTarget {
  if (!databaseUrl) return { databaseName: '(DATABASE_URL not set)', host: '', local: false };
  try {
    const url = new URL(databaseUrl);
    const socketHost = url.searchParams.get('host');
    const host = url.hostname || socketHost || '';
    const databaseName = decodeURIComponent(url.pathname.replace(/^\//, '')) || '(default)';
    return { databaseName, host: host || '(socket)', local: isLocalHost(url.hostname || socketHost || '') };
  } catch {
    return { databaseName: '(unreadable DATABASE_URL)', host: '', local: false };
  }
}

export function decideDestructiveScript(params: {
  nodeEnv: string | undefined;
  databaseUrl: string | undefined;
  argv: string[];
  acknowledgeFlag: string;
}): DestructiveScriptDecision {
  const target = describeDatabaseUrl(params.databaseUrl);
  const acknowledged = params.argv.includes(params.acknowledgeFlag);
  const refusals: string[] = [];
  if ((params.nodeEnv ?? '').trim().toLowerCase() === 'production') refusals.push('NODE_ENV is production');
  if (!target.local) refusals.push(`DATABASE_URL host "${target.host || 'unknown'}" is not this machine`);
  return { ...target, acknowledged, refusals, allowed: refusals.length === 0 || acknowledged };
}
