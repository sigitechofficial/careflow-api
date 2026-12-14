/**
 * RP-90: the organisation-wide rota wipe only exists as a maintenance script, and that script refuses
 * production and non-local databases unless the operator passes the explicit acknowledgement flag.
 */
import { decideDestructiveScript, describeDatabaseUrl } from '../../prisma/scripts/lib/destructive-script-guard';
import { ACKNOWLEDGE_FLAG } from '../../prisma/scripts/clear-visit-plans-and-rota';

const LOCAL = 'postgresql://postgres:pw@localhost:5432/careadmin_hotfix?schema=public';
const REMOTE = 'postgresql://app:pw@careflow-prod.postgres.database.azure.com:5432/careflow?sslmode=require';
const decide = (nodeEnv: string | undefined, databaseUrl: string | undefined, argv: string[] = []) =>
  decideDestructiveScript({ nodeEnv, databaseUrl, argv, acknowledgeFlag: ACKNOWLEDGE_FLAG });

describe('RP-90 clear-visit-plans-and-rota script guard', () => {
  it('names the database and host it would touch', () => {
    expect(describeDatabaseUrl(LOCAL)).toEqual({ databaseName: 'careadmin_hotfix', host: 'localhost', local: true });
    expect(describeDatabaseUrl(REMOTE)).toEqual(expect.objectContaining({ databaseName: 'careflow', local: false }));
    expect(describeDatabaseUrl('postgresql://u:p@127.0.0.1/db').local).toBe(true);
    expect(describeDatabaseUrl('postgresql://u:p@[::1]:5432/db').local).toBe(true);
    expect(describeDatabaseUrl(undefined).local).toBe(false);
  });

  it('runs on a local dev database', () => {
    expect(decide('development', LOCAL)).toEqual(expect.objectContaining({ allowed: true, refusals: [] }));
    expect(decide(undefined, LOCAL).allowed).toBe(true);
  });

  it('refuses NODE_ENV=production or a non-local host without the flag', () => {
    expect(decide('production', LOCAL)).toEqual(expect.objectContaining({ allowed: false, refusals: ['NODE_ENV is production'] }));
    expect(decide('development', REMOTE).allowed).toBe(false);
    expect(decide('production', REMOTE).refusals).toHaveLength(2);
    expect(decide('development', undefined).allowed).toBe(false);
  });

  it('only the exact acknowledgement flag unlocks it', () => {
    expect(ACKNOWLEDGE_FLAG).toBe('--i-understand-this-deletes-all-rota-data');
    expect(decide('production', REMOTE, ['--force']).allowed).toBe(false);
    expect(decide('production', REMOTE, [ACKNOWLEDGE_FLAG])).toEqual(expect.objectContaining({ allowed: true, acknowledged: true }));
  });
});
