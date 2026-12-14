import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * RP-24 follow-up: the database guard on the charge lock. The live behaviour is checked against the
 * database by prisma/scripts/verify-charge-lock-trigger.js (rolled back); this spec pins the rules in
 * the migration that defines the trigger function last.
 */
describe('RP-24 charge lock trigger (latest definition)', () => {
  const dir = join(__dirname, '..', '..', 'prisma', 'migrations');
  const latest = readdirSync(dir)
    .filter((d) => /^\d{14}_/.test(d))
    .sort()
    .map((d) => ({ d, sql: (() => { try { return readFileSync(join(dir, d, 'migration.sql'), 'utf8'); } catch { return ''; } })() }))
    .filter((m) => m.sql.includes('visit_reconciliation_charge_lock_guard"() RETURNS trigger'))
    .pop()!;

  it('is defined by the release-guard migration (or a later one)', () => {
    expect(latest.d >= '20270301000500_charge_lock_release_guard').toBe(true);
  });

  it('checks the charge columns on every locked row, not only while the new lock is set', () => {
    expect(latest.sql).not.toMatch(/NEW\."chargeLockedByInvoiceRunId" IS NOT NULL THEN/);
    expect(latest.sql).toMatch(/IF OLD\."chargeLockedByInvoiceRunId" IS NULL THEN\s+RETURN NEW;/);
    for (const col of ['billableAmount', 'billableMinutes', 'approvedBillStart', 'approvedBillEnd', 'chargeCardId']) {
      expect(latest.sql).toContain(`NEW."${col}" IS DISTINCT FROM OLD."${col}"`);
    }
  });

  it('lets the lock go only when the run is gone, or via the release setting for a visit the run no longer claims', () => {
    expect(latest.sql).toContain('EXISTS (SELECT 1 FROM "billing"."InvoiceRun" r WHERE r."id" = OLD."chargeLockedByInvoiceRunId")');
    expect(latest.sql).toContain("current_setting('careflow.charge_lock_release', true)");
    expect(latest.sql).toMatch(/NOT EXISTS \(\s+SELECT 1 FROM "billing"\."InvoiceRunClaim" c/);
  });
});
