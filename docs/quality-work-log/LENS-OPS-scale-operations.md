# Lens OPS — enterprise scale, reliability and operations (Quality module)

## Lens overview

**Persona.** The CTO of a care group with 120 branches in 6 regions, 9,000 staff and 15,000 service users, plus the SRE who will run CareFlow on Azure Container Apps (ACA). The questions: will the Quality module still answer in 5 years? Is it correct with more than one API replica? Can we deploy, roll back, restore and watch it? Can we onboard our group onto it at all?

**What I looked at.** The quality services (`careflow-api/src/cqc-*`, `src/quality-audits`) and the infrastructure they run on:
- `Dockerfile` and `deploy/azure/scheduled-jobs/*`;
- all 8 API workflows and 5 admin workflows (`.github/workflows/*`);
- `src/main.ts`, `src/jobs/*`, `src/health/*`, `src/notifications/*`, `src/common/utils/html-to-pdf.util.ts`, `src/common/filters/http-exception.filter.ts`;
- `prisma/seed.ts`, `prisma/seeds/allforcare-branches.seed.ts`, `prisma/scripts/run-*-seeds.sh`, `prisma/scripts/ensure-admin-email.ts`;
- the 539 migrations, `docs/SECURITY_AND_HOSTING.md`, `docs/AZURE_PRICING.md` and `docs/NOTIFICATIONS_BACKLOG.md`.

I timed the local API's unauthenticated endpoints: `/health/ready` and `/health/live` take about 0.21 s. Every quality route returns 401 before reaching the service, so I could not time quality queries without logging in. All volumes below come from reading the code paths.

**5-year volume model** (assumptions stated; used throughout):

| Entity | Assumption (120 branches) | Per year | 5 years |
|---|---|---|---|
| Audit schedules | 30 per branch (8 weekly, 14 monthly, 8 quarterly) | 3,600 live | 3,600+ (stopped ones kept) |
| `QualityAudit` rows | 616 per branch per year | ~74,000 | ~370,000, each with a copy of the template `sections` JSON (~6 KB, from `seed-data/audit-library/AUD-001.json`, 8.4 KB) ≈ 2.2 GB of JSON |
| `QualityAuditAnswer` | ~25 standards per audit | ~1.85 M | ~9.2 M |
| Answer-save requests (1 per click) | | ~1.85 M | ~9 M, each writing one `AuditLog` row |
| Mock inspections | 1 per branch per quarter | 480 | 2,400 inspections, 81,600 statement rows with `evidenceSnapshot` JSON |
| CQC evidence | ~40 per branch per month | ~58,000 | ~290,000 rows, ~3 statement links each |
| CQC notifications | ~3 per branch per month | ~4,300 | ~21,600 |

**Scenarios traced end to end.**
1. Opening the audits dashboard ("All branches"): `AuditDashboardPage` fires dashboard and list together. Each runs `sync()` over all 3,600 schedules.
2. Rolling a new audit template out to 120 branches.
3. Completing one audit at one branch.
4. The CQC dashboard with "All branches" selected.
5. Generating a ZIP evidence pack with policies.
6. A quality reminder fired from a scheduled job and delivered as a live notification.
7. A deploy that changes a quality column, then a rollback.
8. Restoring the database after an incident.
9. Onboarding a second customer (the 120-branch group) onto the Azure pipeline.

**Overall judgement.** The platform has some real operational foundations:
- **Jobs.** `JobRunner` gives exactly-once runs per period, heartbeats and stale detection (`src/jobs/job-runner.service.ts:31-62,113-243`).
- **Health and shutdown.** Liveness and readiness probes exist (`src/health/health.controller.ts`), and shutdown hooks are on (`src/main.ts:26`).
- **Deploy smoke test.** The ACA deploy runs migrations plus seeds twice against a throwaway Postgres to prove idempotency (`.github/workflows/deploy-azure-api.yml:68-131`).
- **Survey evidence sweep.** Capture is paged, retried and idempotent (`cqc-survey-evidence.service.ts:197-262`).

The Quality module uses none of these foundations, and the surrounding operations would not pass a group CTO's due diligence:
- **Deploys change production data and config.** Every deploy re-seeds production. One production pipeline resets the super-admin password to a value committed in git and runs demo-people seeders against live data. Every pipeline re-grants permissions that an admin revoked.
- **Onboarding needs code changes.** The product seed hard-codes one customer's organisation and branches.
- **Migrations are unsafe and unordered.** 114 are dated in the future, 3 timestamps collide, contract steps run while the old revision still serves, and ACA has no rollback.
- **No tests gate a release.** CI runs no tests in either repo.
- **Single-replica assumptions are everywhere.** In-memory rate limits, crons outside `JobRunner`, a replica-local Socket.IO, and a shared Chromium process that never recovers.
- **Backup and restore are undefined for Azure.** There is no RPO or RTO, and database and file backups are not coordinated.
- **No observability beyond scheduled-job alerts.** No correlation IDs, no APM, no API alerts.

At the module level, several reads silently stop being correct at group scale, not just slow. The CQC dashboard and evidence pack look only at the newest 50 completed inspections organisation-wide, which at 120 branches is about 5 weeks. Request paths do work that grows with the size of the whole organisation (a full schedule sync on every GET, the full evidence-link set on every dashboard).

### QM-OPS-01 — Stop production deploys resetting the super-admin password and running demo/placeholder seeders against live data
- **Severity:** Critical
- **Capability:** security / data integrity / governance
- **Where:**
  - `careflow-api/.github/workflows/deploy-api-allforcare.yml:1-6` (on push to `production`, "Deploy to cPanel VPS"), `:578-579` (`npx prisma migrate status || true`), `:584-589` (`ADMIN_SEED_PASSWORD="Admin@12345"`, `ADMIN_PASSWORD="Admin@12345"` for `suzzette@allforcare.co.uk`), `:591-603`;
  - `careflow-api/prisma/scripts/ensure-admin-email.ts:15-33,43-52` (hashes `ADMIN_PASSWORD || 'Admin@12345'` and overwrites `passwordHash`, `isActive: true`, `deletedAt: null`);
  - `careflow-api/prisma/scripts/run-deploy-seeds.sh:23-40` (steps 4/9-9/9: payroll FPS backfill writing DOB/address/NINO, Greenwich branch staff, Greenwich service users, Greenwich manager-attention records);
  - `careflow-api/prisma/scripts/run-azure-seeds.sh:3-6` (says outright that these seeders "write placeholder DOB/address/NINO data into real employee records").
- **Current behaviour:** Every push to the `production` branch deploys the Allfor Care production API on the VPS. The deploy then does all of the following:
  - runs `ensure-admin-email.ts` twice, before and after seeding. Each run resets the super admin's password to `Admin@12345`, which is committed in the workflow, re-activates the account and un-deletes it;
  - runs `run-deploy-seeds.sh`, which creates demo Greenwich staff, demo service users and "manager attention" records (IAs, care plans, assessments, notifications), and backfills payroll identity fields with placeholder data;
  - treats seed failure as non-blocking (`:597-601`) and migration status as informational (`|| true`).

  The Azure seed path deliberately refuses the same seeders (`run-azure-seeds.sh:13-27`), which shows the danger is known. The VPS production path still runs them.
- **Root cause:** Seeding is the deploy-time mechanism for *everything*: reference data, demo data, account recovery and data backfills. There is no separation between reference-data migrations, one-off data fixes and demo fixtures, and no environment classification that enforces it. The admin account is "recovered" by the pipeline instead of by an identity process.
- **Why it matters:**
  - Anyone who reads the repository can sign in to a live care provider as Super Admin after any deploy. That exposes every quality record: CQC evidence, statutory notifications naming service users, mock inspection findings. It also means a permission change can be made with no attributable actor.
  - Demo people and placeholder NINO/DOB written into a live register corrupt CQC evidence counts (`cqc-evidence-pack-context.service.ts:230-260` counts people and staff), statutory notification candidates and payroll RTI.
  - This fails any DSPT or penetration test immediately.
- **Enterprise fix:**
  1. Remove all credentials from workflows and scripts. The first super admin is created once by a break-glass runbook, with the secret in Key Vault and a forced change at first sign-in. Delete `ensure-admin-email.ts` from the deploy path.
  2. Split `prisma/` into three parts:
     - `reference/`: idempotent catalogue data, versioned and hash-checked;
     - `data-migrations/`: one-off, recorded in a `DataMigrationRun` table, never re-run;
     - `fixtures/`: demo data, which may only run when `ENVIRONMENT_CLASS in (dev, test, demo)`.
  3. Add a guard in the seed entry point that refuses fixtures when the database is tagged production. The tag is a row in `platform.Environment` written at provisioning time, not an env var.
  4. Make migration status and seed failure blocking.
  5. Audit live databases for Greenwich fixtures and placeholder identity values, and rotate the super-admin credential now.
- **Acceptance criteria:**
  - [ ] `grep -R "Admin@12345\|ADMIN_PASSWORD" .github prisma/scripts` returns nothing.
  - [ ] A deploy to a database tagged production cannot execute any fixture script (integration test proves the refusal).
  - [ ] Deploy fails when `prisma migrate status` reports drift or when reference seeding fails.
  - [ ] Super-admin password is unchanged by a deploy (test compares `passwordHash` before/after).
- **Related:** QM-OPS-02, QM-OPS-12, SEC, DPC
- **Verified:** code-read + traced through call path (workflow → `run-deploy-seeds.sh` → scripts)
- **Lead check:** Confirmed in code (6 Dec 2026): `.github/workflows/deploy-api-allforcare.yml:584-589` (runs on every push to `production`; last changed `cd0833b`, 18 Nov 2026) exports `ADMIN_PASSWORD="Admin@12345"` and runs `prisma/scripts/ensure-admin-email.ts`, which at `:18-50` hashes that password and updates the existing admin with `passwordHash`, `isActive: true` and `deletedAt: null` every time. Each production deploy therefore resets the super-admin password to a value committed in the repository and re-enables the account even if it was disabled. **Immediate operational action, outside this backlog: rotate the production super-admin password and remove the reset from the workflow before the next deploy.**

### QM-OPS-02 — Stop every deploy silently re-granting permissions an organisation has revoked
- **Severity:** High
- **Capability:** governance / security / configuration
- **Where:** `careflow-api/prisma/seed.ts:1564-1577` (`assignPermKeys` → `rolePermission.upsert`), `:796-819` (quality grants to Admin, Manager, Care Coordinator, CQC Inspector), `:1241-1259` (CQC Inspector keys); `careflow-api/src/roles/roles.service.ts:94-101` (saving a role hard-deletes all `RolePermission` rows, then recreates the chosen ones); `careflow-api/.github/workflows/deploy-azure-api.yml:80` ("production re-seeds on every deploy"); `careflow-api/Dockerfile:44-46` (migrate image runs `prisma migrate deploy && run-azure-seeds.sh`)
- **Current behaviour:**
  1. An administrator removes a permission from a seeded role. For example, they take `cqc_evidence.export` away from `CQC Inspector` after QM-EVD-08, or `cqc_mock_inspection.manage` away from branch `Manager`s under QM-GOV-07.
  2. `roles.service.ts:96` deletes the row.
  3. On the next deploy, the migrate job runs `prisma db seed`, and `assignPermKeys` upserts the row back. The `update: {}` is irrelevant because the row no longer exists, so it is simply created.

  Nothing tells anyone, and nothing records the change in the audit log. The deploy smoke test proves only that seeding is idempotent on a *fresh* database (`deploy-azure-api.yml:76-86`), not that it respects customer changes.
- **Root cause:** Seeded role grants are treated as desired state instead of initial state. There is no record of "this grant was removed by the customer", because removal is a hard delete. There is also no ownership boundary between product defaults and tenant configuration.
- **Why it matters:**
  - Access-control decisions made for regulatory reasons, such as removing an inspector's export rights or restricting branch managers, are undone weekly by the release train.
  - A DSPT access-control review cannot rely on role configuration.
  - Every round-1 fix that relies on an admin narrowing a role (QM-GOV-07, QM-GOV-08, QM-EVD-08, QM-EVD-27) is defeated.
- **Enterprise fix:**
  - Give `RolePermission` a `source` (`SEED`, `ADMIN`) and soft-delete with `revokedAt`/`revokedById`.
  - The seed only creates grants for a role at the moment it first introduces a permission key. It keeps a `PermissionIntroduction{key, version}` ledger and never re-creates a revoked grant.
  - New product permissions are offered to roles through a "new permissions available" review screen, not auto-granted to customised roles.
  - Role changes are audit-logged with a before/after diff.
- **Acceptance criteria:**
  - [ ] Revoke a seeded permission, run the migrate image twice, and the permission is still revoked.
  - [ ] Introducing a new permission key grants it to default (never-customised) roles only.
  - [ ] Every role-permission change produces an audit row with the actor.
- **Related:** QM-GOV-07, QM-GOV-08, QM-EVD-08, QM-OPS-01
- **Verified:** code-read + traced through call path

### QM-OPS-03 — Replace the hard-coded single-customer seed with a tenant provisioning model so another group can be onboarded without code changes
- **Severity:** High
- **Capability:** core / configuration / governance
- **Where:**
  - `careflow-api/prisma/seeds/allforcare-branches.seed.ts:1-10` ("Real organisation … for Allfor Care Services Limited. Reference data: runs in every environment, including the Azure production seed path, on every deploy"), `:23-26` (`DEV_DEFAULT_TIMEZONE = 'Asia/Karachi'`, the schema default timezone);
  - `careflow-api/prisma/seed-data/allforcare-organisation.ts` (branches, zones, CQC location IDs);
  - `careflow-api/prisma/seed.ts:2633-2636`;
  - `careflow-api/.github/workflows/deploy-azure-api.yml:24-28` (one hard-coded RG, app, ACR), `:95-97` (smoke test *asserts* exactly the 5 Allfor Care branches and 5 locations);
  - `careflow-api/.github/workflows/deploy-api-allforcare.yml:23-27`;
  - `docs/quality-work-log/GOV-governance-cross-cutting.md:7` (one company per deployment, no tenant column).
- **Current behaviour:**
  - Every environment seeded from this repo becomes "Allfor Care Services Limited", with its CompanyProfile, its 5 CQC-registered branches and zones, and an Asia/Karachi timezone unless `alignTimezone` runs.
  - The Azure deploy pipeline targets a single resource group and app, and fails unless the database contains exactly Allfor Care's branches.
  - There is no provisioning flow for an organisation, its regions, branches (CQC location IDs), timezone, regulator or initial users. Onboarding a 120-branch group means editing `allforcare-organisation.ts` (a code change), forking the workflow and changing the smoke-test assertions.
  - A branch the customer deletes in the admin UI is recreated by the next deploy, because the seed keys on `cqcLocationId` and creates missing rows (`allforcare-branches.seed.ts:6-8`).
- **Root cause:** The product grew as a bespoke deployment for one provider. Tenant identity is source code, not data. There is no decision on the tenancy model: one deployment and database per customer, or shared multi-tenant. As a result, neither the infrastructure, the pipeline nor the schema supports a second customer.
- **Why it matters:**
  - A group CTO cannot be onboarded, and every customer means a code fork with its own drift.
  - The quality module's whole multi-branch story (QM-GOV-10, QM-EVD-04, QM-GOV-16) presupposes an organisation hierarchy that is provisioned, not seeded from code.
  - A wrong default timezone breaks statutory-notification clocks and audit due dates (QM-AUD-27).
- **Enterprise fix:**
  1. Decide and document the tenancy model. Recommended: dedicated database and ACA environment per customer, provisioned from one IaC module (QM-OPS-12), with per-tenant config in Key Vault and App Configuration.
  2. Create a `platform.Tenant` / `Organisation` record and a provisioning API or CLI (`provision-tenant --manifest org.yaml`). The manifest holds the legal entity, CQC provider ID, regions, branches with CQC location IDs, regulated activities, timezone, regulator and the first super admin (invite link, no password).
  3. Remove customer data from `prisma/seed*`. Reference data only.
  4. Parameterise the deploy workflow by environment (GitHub environments matrix). Smoke tests assert "no tenant data", not a named customer's data.
  5. Add an onboarding importer (CSV/XLSX for branches, users, service users) with validation and dry run.
- **Acceptance criteria:**
  - [ ] A fresh environment seeded from `main` contains no organisation, branch or person data.
  - [ ] A second tenant with 120 branches and 6 regions is provisioned from a manifest with no code change, and the same image deploys to both.
  - [ ] Deleting a branch in the UI survives a redeploy.
  - [ ] Default timezone for a UK tenant is Europe/London from provisioning.
- **Related:** QM-GOV-10, QM-AUD-27, QM-OPS-12, QM-OPS-01
- **Verified:** code-read

### QM-OPS-04 — Fix future-dated and colliding migration names so every environment applies migrations in one deterministic order
- **Severity:** High
- **Capability:** data integrity / operations
- **Where:** `careflow-api/prisma/migrations/`. 114 of 539 migrations are named after today (2026-12-06), including every quality migration from `20270111090000_cqc_mock_inspection` to `20270207090000_cqc_evidence_added_in_mock_inspection`. Duplicate timestamps: `20270110090000_learning_f2f_trainer_lessons` / `20270110090000_recruitment_inbox_settings`, `20270121090000_care_app_signup` / `20270121090000_cqc_mock_inspection_checks`, `20270121100000_cqc_mock_action_check` / `20270121100000_employee_document_compliance_type`. A stray `prisma/migrations/_diff_compliance.sql` sits beside them.
- **Current behaviour:** Prisma orders migrations by folder name.
  - **New migrations sort into the middle.** Any migration a developer creates today (`2026120x…`) sorts *before* the 114 already applied in production. `migrate deploy` applies it on existing databases, out of order relative to its intent. On a fresh database (new tenant, DR rebuild, test container) it runs *before* the 2027 migrations. If it alters a quality table (for example the indexes in QM-GOV-24, or `version` columns in QM-AUD-26 / QM-SCO-12), it fails on a fresh database while succeeding in production.
  - **Duplicates and history.** Duplicate timestamps make relative order depend on the rest of the name. `_migrations` history differs between environments, so `migrate dev` reports drift.
- **Root cause:** Migration names were hand-written with planned dates instead of generated, and nothing in CI checks that names are unique, monotonic and not in the future.
- **Why it matters:** DR and new-tenant provisioning are exactly when you rebuild from migrations, and an order-dependent failure then blocks recovery. Every enterprise remediation in the quality backlog adds migrations to these tables.
- **Enterprise fix:**
  - Squash to a baseline at the current production state (`prisma migrate diff` → `0_baseline`), marked applied in all existing environments with `migrate resolve`.
  - From then on, generate names with `prisma migrate dev` only.
  - Add a CI check that fails on duplicate prefixes, prefixes later than commit time + 1 day, non-migration files in the folder, and any edit to an applied migration (checksum).
  - Run `migrate deploy` against an empty database *and* against a production-schema snapshot in CI (QM-OPS-06).
- **Acceptance criteria:**
  - [ ] CI fails if a migration folder name is duplicated or future-dated.
  - [ ] An empty Postgres reaches the production schema with `migrate deploy` and `migrate diff` reports no difference.
  - [ ] `_diff_compliance.sql` is removed and stray files are rejected.
- **Related:** QM-OPS-05, QM-OPS-06, QM-GOV-24
- **Verified:** code-read (`ls prisma/migrations | awk '$0>"20261206"' | wc -l` = 114)

### QM-OPS-05 — Make schema changes zero-downtime and reversible (expand/contract, concurrent indexes, ACA rollback)
- **Severity:** High
- **Capability:** operations / data integrity
- **Where:**
  - `careflow-api/.github/workflows/deploy-azure-api.yml:156-167` (migrations run first, while the old revision serves 100% of traffic), `:169-180` (new revision rolled out after);
  - `careflow-api/prisma/migrations/20270126090000_cqc_mock_action_assignees/migration.sql:5-11` (add `assignedEmployeeIds`, backfill, `DROP COLUMN "assignedEmployeeId"` in one migration);
  - `20270202090000_cqc_mock_action_completions/migration.sql:23-43` (INSERT backfill + UPDATE + `DROP COLUMN "completedByEmployeeId", "completionNote"`);
  - no migration uses `CREATE INDEX CONCURRENTLY` (grep: 0 of 539);
  - `careflow-api/.github/workflows/rollback-api.yml` and `restore-api-database.yml` target only the cPanel VPS (`:110-150`, PM2 paths).
- **Current behaviour:**
  - **Old code breaks mid-deploy.** The migration job drops columns the running revision still selects. For the minutes between migration and healthy rollout, every mock-inspection read or write in the old revision fails with Prisma "column does not exist". The admin sees 500s on the inspection workspace.
  - **Rollback is impossible.** There is no ACA rollback workflow. Even re-pointing traffic to the previous revision fails, because the previous code needs the dropped column.
  - **Index creation locks tables.** Indexes are created inside ordinary migrations, so on a 370k-row `QualityAudit` or a multi-million-row `AuditLog`, adding the indexes from QM-GOV-24 takes a write lock for the duration.
  - **Backfills have no batching.** Data backfills run as single UPDATEs inside the schema migration, with no batching, progress or resumability.
- **Root cause:** Migrations are written as single-step "transform" changes. There is no expand → migrate → contract discipline tied to releases, no migration linter, and the Azure path was never given an operational rollback.
- **Why it matters:** At 9,000 users there is no quiet deploy window, and domiciliary care runs 24/7 (eMAR, visit check-ins). A failed or slow migration means outage, and no rollback means a forward-fix under pressure.
- **Enterprise fix:**
  - **Expand/contract policy.** Release N adds new columns or tables and dual-writes. A batched backfill job (`JobRunner` job, resumable, idempotent) migrates the data. Release N+1 switches reads. Release N+2 drops the old columns, only once N+1 has been live for a full rollback window.
  - **Migration lint in CI** (e.g. squawk) that rejects in the same migration: `DROP COLUMN`, `ALTER TYPE`, non-concurrent `CREATE INDEX` on tables over a size threshold, `NOT NULL` without default, and DML.
  - **Concurrent indexes.** Use `CREATE INDEX CONCURRENTLY` in standalone non-transactional migrations.
  - **ACA rollback workflow.** Shift traffic to the previous revision with multiple-revision mode, blue/green with a traffic split, plus a database-compatibility check.
- **Acceptance criteria:**
  - [ ] A migration containing `DROP COLUMN` and a backfill fails CI lint.
  - [ ] During a test deploy under synthetic load, the old revision serves with zero 5xx while the migration runs.
  - [ ] A one-click workflow returns ACA traffic to the previous revision within 5 minutes and that revision works against the migrated schema.
  - [ ] All new indexes on quality tables are created concurrently.
- **Related:** QM-OPS-04, QM-OPS-10, QM-GOV-24
- **Verified:** code-read + traced through call path (deploy order)

### QM-OPS-06 — Run the test suites in CI and gate every deploy on them
- **Severity:** High
- **Capability:** testing / operations
- **Where:** `careflow-api/.github/workflows/ci.yml:14-52` (checkout, `npm ci`, `prisma generate`, `npm run build`, output checks, with no `npm test`, lint or `test:e2e`); `careflow-admin/.github/workflows/ci.yml:20-21` (`npm ci`, `npm run build` only); `careflow-api/.github/workflows/deploy-azure-api.yml` (no test step); grep for `jest|npm test` across all workflows matches only `deploy-azure-functions.yml`
- **Current behaviour:**
  - The quality module ships a large unit-spec base: `cqc-mock-inspection.service.spec.ts` alone is 1,634 lines, plus `quality-audits.service.spec.ts`, `cqc-survey-evidence.service.spec.ts`, the library validators and more. None of them run in any pipeline, and the admin repo's tests don't either.
  - A change that breaks scoring, scope rules or the library validators merges and deploys to production as long as TypeScript compiles.
  - The round-1 backlog assumes CI exists: dozens of acceptance criteria say "runs in CI" (QM-GOV-26, QM-SCO-23, QM-AUD-34, QM-NOT-29, QM-UX-26).
- **Root cause:** CI was set up as a build check for the VPS artefact, and the ACA pipeline copied the build-and-smoke-test shape. No one owns quality gates.
- **Why it matters:**
  - Regulatory logic (ratings, statutory deadlines, missed-audit transitions) can regress silently.
  - An enterprise buyer's security and quality questionnaire ("are automated tests required to pass before release?") is answered "no".
- **Enterprise fix:**
  - API CI: `lint`, `jest --ci --coverage` with per-module thresholds (quality ≥ 80% lines on services/utils), `test:e2e` against a Postgres service container, a migration check (QM-OPS-04/05) and an OpenAPI diff.
  - Admin CI: `tsc`, `eslint`, `vitest`, a Playwright smoke on the quality journeys.
  - Make these required status checks on `main`, `production` and `azure`, and run the same suite in the deploy workflow before images are pushed.
  - Publish test reports as artefacts.
- **Acceptance criteria:**
  - [ ] A deliberately failing quality spec blocks merge and blocks the ACA deploy.
  - [ ] Coverage thresholds are enforced per module.
  - [ ] Both repos have branch protection requiring the test jobs.
- **Related:** QM-GOV-26, QM-SCO-23, QM-AUD-34, QM-NOT-29, QM-UX-26
- **Verified:** code-read

### QM-OPS-07 — Remove the "newest 50 inspections organisation-wide" window from the CQC dashboard and evidence pack; it silently drops branches at group scale
- **Severity:** High
- **Capability:** insight / data integrity / performance
- **Where:** `careflow-api/src/cqc-dashboard/cqc-dashboard.service.ts:368-381` (`take: 50`, comment "Enough history to find the last rating of each key question"), `:422-453` (latest, previous and key-question ratings from those 50), `:478` (`averageComparison(completed)`), `:228-360` (per-branch comparison built only from those 50); `careflow-api/src/cqc-evidence-pack/cqc-evidence-pack.service.ts:467-479` (`mockFor`, same `take: 50`)
- **Current behaviour:** With "All branches" selected (or a regional user with many branches), the dashboard reads the 50 most recently completed mock inspections across the whole organisation.
  - At 120 branches doing quarterly mocks (480 a year), 50 inspections cover about 38 days.
  - **"What changed".** `averageComparison` needs two inspections of the *same* branch inside that window. With quarterly cadence almost no branch has two, so `comparison.byBranch` is empty or holds one or two branches, and the organisation "average change" is computed from whichever few branches happen to qualify.
  - **Key-question ratings.** Each key question takes the newest inspection in the window that rated it, so ratings older than 38 days vanish.
  - **"Previous" rating.** It is searched only inside the window, so it is usually null.
  - **Evidence pack.** `mockFor` picks statement scores from the same 50. A branch inspected 6 weeks ago shows "no mock score" in the pack given to an inspector.

  Nothing tells the user the window was truncated. A 5-branch organisation never notices: 50 inspections there is about 2.5 years.
- **Root cause:** Point-in-time state ("latest rating per branch per key question") is derived on read by scanning recent history with a fixed row cap sized for a small provider. There is no per-location state table.
- **Why it matters:** The group's nominated individual and regional directors see a "what changed" figure built from a handful of branches. Branches inspected more than a month ago appear to have no score, and the pack handed to CQC omits real scores. The result is wrong rather than slow, and it gets worse as the customer grows.
- **Enterprise fix:**
  - Maintain `CqcLocationRatingState` as specified in QM-EVD-04: per location (and whole-organisation), the latest and previous completed inspection per key question and statement. Update it transactionally on inspection complete, reopen or cancel, and rebuild it with a job.
  - Dashboard, pack and reports read the state table (O(locations)), never a capped history scan.
  - Comparison is computed per location from state rows and rolled up per region.
  - Remove all `take: N` caps that stand in for "latest per group" logic. Where a cap protects payload size, page explicitly and tell the user.
- **Acceptance criteria:**
  - [ ] Seed 120 branches × 8 quarterly inspections: every branch with ≥2 inspections appears in `comparison.byBranch`.
  - [ ] The pack for a branch last inspected 200 days ago shows that inspection's scores.
  - [ ] Dashboard query count and latency do not grow with the number of historical inspections (benchmark test).
- **Related:** QM-EVD-04, QM-EVD-05, QM-GOV-16
- **Verified:** code-read + traced through call path (volume arithmetic is inferred from the stated cadence)

### QM-OPS-08 — Rebuild notification delivery as an asynchronous, multi-replica pipeline before any quality reminder is built on it
- **Severity:** High
- **Capability:** core / performance / reliability
- **Where:** `careflow-api/src/notifications/notifications.service.ts:111-180` (`notifyUsers`: per recipient `effectivePreference` (twice), `notificationRecipient.update` setting `deliveredAt`, socket emit and `getUnreadCount`, all sequential); `careflow-api/src/notifications/notifications.gateway.ts:24-62` (`server.to(user:…)`, no adapter); `careflow-api/src/main.ts:23` (`new IoAdapter(app)`, no Redis adapter); `careflow-api/src/jobs/run-job.ts` (`NestFactory.createApplicationContext`, no HTTP or WebSocket server); `careflow-api/deploy/azure/scheduled-jobs/README.md:3-13` (daily jobs run as Container Apps Jobs via `run-job.js`)
- **Current behaviour:** Every reminder or escalation in the round-1 backlog (QM-GOV-05, QM-AUD-11, QM-NOT-01, QM-SCO-17, QM-EVD-16) will call `NotificationsService.notifyUsers`. Today that call has these problems:
  - **Synchronous N+1.** It runs about 5 queries per recipient, in sequence, inside the caller's request or job. A regional escalation to 300 managers is about 1,500 sequential queries.
  - **Replica-local emits.** It emits through a Socket.IO server with no Redis or Azure Web PubSub adapter. With more than one ACA replica, a user connected to replica B never receives an emit made on replica A. Socket.IO's polling transport also needs session affinity, which is not configured anywhere in the repo.
  - **Broken in job processes.** Inside a Container Apps Job (`run-job.js`), the gateway is never bound to a server. `this.server` is undefined, so the first emit throws after the `Notification` row has already been created. The job then records `failed`, and the retry rules in `JobRunner` either re-send or skip it.
  - **False delivery records.** `deliveredAt` is stamped before and regardless of any actual delivery.

  Quality sends no notifications today (GOV overview), so this has not yet failed in quality, but every planned quality reminder depends on it.
- **Root cause:** Notifications were designed as an in-process side effect of a single API process: write rows, then push to locally connected sockets. There is no outbox, no queue, no fan-out worker and no cross-replica pub/sub.
- **Why it matters:** Statutory-notification deadlines (QM-NOT-01) and overdue-audit escalation are the reminders whose silent loss creates regulatory breaches. Delivery that depends on which replica a user happened to connect to, or that crashes in the job runtime, is not acceptable for a 24-hour CQC clock.
- **Enterprise fix:**
  1. Write `Notification` plus a `NotificationOutbox` row in the business transaction.
  2. A dispatcher worker (JobRunner job every 30 s, or Azure Service Bus / Storage Queue consumer) fans out in batches. It does one preference query per batch, a bulk `createMany` of recipients and one unread-count query per user batch.
  3. Deliver real-time through Azure Web PubSub for Socket.IO or the `@socket.io/redis-adapter` (Azure Cache for Redis), so any process, including jobs, can publish.
  4. Stamp `deliveredAt` from the client ACK. Add email and push channels with per-channel status, retry with backoff, and a dead-letter table with an admin view.
  5. Add idempotency keys (`sourceType`, `sourceId`, `reminderKind`, `period`) with a unique index, so reminder jobs are safe to re-run.
- **Acceptance criteria:**
  - [ ] With 3 API replicas, a notification created by a Container Apps Job reaches a browser connected to any replica within 5 s.
  - [ ] Notifying 1,000 recipients performs O(1) queries per batch, not per recipient (query-count test).
  - [ ] Re-running a reminder job for the same period creates no duplicate notifications.
  - [ ] Failed deliveries land in a dead-letter view with reason and retry.
- **Related:** QM-GOV-05, QM-GOV-03, QM-NOT-01, QM-AUD-11, QM-GOV-25
- **Verified:** code-read. The job-context failure is inferred: Nest binds gateways only in `NestApplication`, not in `createApplicationContext`, and the gateway has no guard for an unbound `server`.

### QM-OPS-09 — Take Chromium and pdfkit rendering out of the API request path and make the renderer self-healing
- **Severity:** High
- **Capability:** reliability / performance
- **Where:**
  - `careflow-api/src/common/utils/html-to-pdf.util.ts:4` (module-level `browserPromise`), `:44-57` (launch once, cached forever), `:63-87` (`newPage`/`setContent` 60 s timeout), `:89-95` (`closeHtmlToPdfBrowser`, never called: grep finds no caller);
  - `careflow-api/src/cqc-evidence-pack/cqc-evidence-pack.service.ts:248-260` (for each unique policy, sequentially `policyFile`), `:434-443` (`policyExports.exportPolicy(..., 'pdf')` → Puppeteer render);
  - `careflow-api/src/policies/policy-export.service.ts:128`;
  - `careflow-api/src/main.ts:150-158` (`server.requestTimeout = 120 s`);
  - `careflow-api/src/cqc-evidence-pack/cqc-evidence-pack.controller.ts:33-42`;
  - `careflow-api/Dockerfile:85-87` (Chromium installed in the API image).
- **Current behaviour:**
  - **Policy rendering inside the request.** A ZIP evidence pack renders every adopted policy that has no uploaded file through headless Chromium, one after another, inside the HTTP request. These are in addition to the double pdfkit pass and the buffered ZIP in QM-EVD-09. Each render can take up to the 60 s `setContent` timeout.
  - **The renderer never recovers.**
    - If Chromium fails to launch once (for example under memory pressure), the rejected promise is cached and every later PDF export in that replica fails until restart.
    - If Chromium crashes or is OOM-killed, `browserPromise` still points at the disconnected browser, so every later export fails.
    - `/health/live` keeps returning 200 (`health.controller.ts:20-24`), so ACA never restarts the replica. There is no `disconnected` handler.
  - **No server-side time limit.** `server.requestTimeout` only limits how long Node waits to *receive* the request. Pack generation therefore runs unbounded. ACA ingress cuts the client off at its 240 s limit, but the Node work, Chromium pages and memory carry on to completion. A user who retries starts a second copy.
  - **Chromium is not shut down.** On SIGTERM, Chromium is never closed, so revisions leave child processes until the container is killed.
- **Root cause:** Document rendering was added as a convenience function in the API process, sharing memory, CPU and the event loop with interactive traffic. It has no lifecycle management, no isolation and no work queue.
- **Why it matters:**
  - One large pack on announcement day (exactly when 120 branches all export) can degrade or wedge PDF export for every module on that replica: care-plan PDFs, IA PDFs, quotes, policies.
  - With no health signal, nobody knows until users complain.
- **Enterprise fix:**
  - Move rendering into a dedicated **renderer worker** (a separate Container Apps app or job, scaled independently, Chromium only there) fed by the pack job queue (QM-EVD-09).
  - In the worker, use a browser pool with `disconnected` → relaunch, a max-pages-per-browser recycle, a per-render timeout, and memory limits.
  - Pre-render each published policy version to PDF once at publish time and store it in object storage, so packs copy files instead of rendering.
  - Remove Chromium from the API image.
  - Add an API-side `AbortSignal` / handler timeout interceptor for any remaining synchronous exports.
  - Add a readiness sub-check on renderer health in the worker.
- **Acceptance criteria:**
  - [ ] Killing the Chromium process during an export results in the next export succeeding without a container restart.
  - [ ] The API image contains no Chromium. Pack generation with 60 unrendered policies does not raise API p95 latency for other routes.
  - [ ] Each published policy version has a stored PDF with sha256, and packs never render policies.
  - [ ] A client disconnect cancels or deduplicates the pack job.
- **Related:** QM-EVD-09, QM-EVD-10, QM-OPS-13
- **Verified:** code-read + traced through call path

### QM-OPS-10 — Define and implement backup, restore and DR for the Azure platform, with database and evidence files recoverable to the same point in time
- **Severity:** High
- **Capability:** reliability / governance / data integrity
- **Where:**
  - `careflow-api/docs/SECURITY_AND_HOSTING.md:§8` ("To confirm: backup frequency, point-in-time restore window, the recovery time and recovery point … when a restore was last tested"), `§7` (backup retention "To confirm"), `§3` (UK region "To confirm");
  - `careflow-api/.github/workflows/restore-api-database.yml:20-31,110-150` and `rollback-api.yml:28-37` (VPS-only: `pg_dump` files and PM2 paths);
  - `careflow-api/.github/workflows/deploy-api-allforcare.yml:481-506` (VPS takes a `pg_dump` before each release);
  - `careflow-api/.github/workflows/deploy-azure-api.yml` (no pre-migration backup or restore point);
  - `careflow-api/Dockerfile:10` ("/app/uploads is where the Azure Files share is mounted").
- **Current behaviour:**
  - The VPS deployments have a crude pre-release dump and a restore workflow. The Azure platform, where the enterprise product runs, has neither.
  - Azure Database for PostgreSQL point-in-time restore may exist by platform default, but nothing in the repo or docs configures, tests or documents it.
  - **Files are backed up separately, if at all.** Evidence attachments, policy files and incident files live on an Azure Files share. Any snapshot of it is independent of the database, so a restore to time T leaves `CqcEvidenceAttachment` rows pointing at files that don't exist, or orphan files. The pack then silently writes "Not found, so not included" (`cqc-evidence-pack.service.ts:236-240`).
  - **No resilience targets or rehearsals.** There is no RPO/RTO, no restore rehearsal, no geo-redundant backup, no secondary-region plan, and no runbook for a corrupted quality dataset (for example a bad migration rewriting `QualityAudit.status`).
- **Root cause:** Operations were built for the original VPS hosting. The Azure migration covered build and deploy but not recovery. Files and data are stored in two systems with no shared recovery point.
- **Why it matters:** Statutory notifications, completed audits and frozen mock-inspection results are regulatory records. Losing or desynchronising them after an incident is a reportable data-protection breach and a regulatory evidence gap. Enterprise procurement and DSPT require stated, tested RPO/RTO.
- **Enterprise fix:**
  - **Targets.** Set RPO ≤ 15 min and RTO ≤ 4 h (or as contracted).
  - **Database.** PostgreSQL Flexible Server with zone-redundant HA, 35-day PITR and geo-redundant backup to UK West.
  - **Files.** Move them to Blob (QM-EVD-17) with versioning, soft delete and point-in-time restore for block blobs, kept in step with database PITR. Make attachment rows immutable and reference blob version IDs, so any database point in time maps to the exact file versions.
  - **Runbooks and workflows.** Write runbooks and GitHub workflows for: Azure PITR restore to a new server, a validation suite, then swap; single-table recovery; regional failover.
  - **Rehearsal.** Run a quarterly restore drill with evidence recorded. Before each migration, record a restore-point marker (timestamp plus image tag) in the deploy summary.
- **Acceptance criteria:**
  - [ ] Documented, contract-ready RPO/RTO, and a successful timed restore drill in the last quarter.
  - [ ] After a PITR restore to time T, every attachment row resolves to a file version that existed at T (automated check).
  - [ ] A one-click Azure restore workflow exists and is tested.
  - [ ] Backups and logs are confirmed in UK regions.
- **Related:** QM-EVD-17, QM-GOV-19, QM-OPS-05, QM-OPS-12
- **Verified:** code-read

### QM-OPS-11 — Add production observability: structured logs with correlation IDs, APM/tracing, error tracking, API alerts and quality-specific metrics
- **Severity:** High
- **Capability:** operations
- **Where:**
  - `careflow-api/src/main.ts` (no request-id middleware, no tracing setup; default Nest text logger);
  - `careflow-api/src/common/filters/http-exception.filter.ts:14,93,106` (`logger.warn(exception.message)` / `logger.error(exception)`, with no route, user, request ID or status);
  - `careflow-api/package.json` (no `applicationinsights`, `@opentelemetry/*`, `pino`/`winston` or Sentry);
  - `careflow-api/deploy/azure/scheduled-jobs/05-alerts.sh:4-8` (the only alerts: 5 scheduled-job rules);
  - the quality modules hold exactly one `Logger` (`cqc-survey-evidence.service.ts:158`), which logs failures as free text.
- **Current behaviour:**
  - **No way to trace a request.** When a manager reports "the audits page took 30 s" or "the evidence pack failed", the SRE has only unstructured console lines in Log Analytics, with no request ID to join the API log, Prisma queries and the client error. Errors are logged without the route, the user or the branch.
  - **No visibility of performance.** There is no latency, error-rate or saturation metric per route, and no alert on 5xx rate, p95 latency, database CPU or connections, memory, replica restarts, Azure Files throttling or pack failures.
  - **No front-end error tracking.** Front-end errors in the admin app go nowhere.
  - **No quality health signals.** Nothing reports "statutory notifications past due", "audits that should have become MISSED but didn't", or "survey captures failing", even though `CqcSurveyCapture` records `FAILED` outcomes.
- **Root cause:** Observability was scoped to the scheduled-jobs migration (one log-line contract for alerts) and never designed for the platform as a whole.
- **Why it matters:** Without telemetry the SRE cannot meet any SLA, find the scale problems in this document before users do, or prove an incident timeline to a regulator or the ICO (72-hour breach reporting).
- **Enterprise fix:**
  - **Telemetry.** Adopt OpenTelemetry with the Azure Monitor exporter (Application Insights) in API, workers and Functions, auto-instrumenting HTTP, Prisma and outgoing calls. Admin app uses the App Insights JS SDK with the same operation ID.
  - **Logging.** JSON logging (pino) with `requestId` (accept or generate `traceparent` / `x-request-id`, return it in responses and error bodies), `userId`, `route`, `status`, `durationMs`. Redact by the same `secret-fields` rules.
  - **Error tracking.** Error tracking with release tagging.
  - **SLOs and alerts.** Define SLOs (for example dashboard p95 < 1 s, availability 99.9%) with alerts on burn rate.
  - **Domain metrics.** Expose `quality.notifications.overdue`, `quality.audits.missed_transition_lag`, `quality.pack.duration_ms` / `size_bytes` / `failures`, `quality.survey_capture.failed`, and alert on them.
- **Acceptance criteria:**
  - [ ] Every API response carries a request ID that finds the matching log lines and trace spans (including SQL) in one query.
  - [ ] Alerts exist for 5xx > 1% for 5 min, p95 > 2 s, DB CPU > 80%, replica restarts, and overdue statutory notifications > 0.
  - [ ] A 500 in a quality route produces an error-tracking issue with route, user ID (pseudonymised) and release.
- **Related:** QM-OPS-13, QM-OPS-08, QM-GOV-20
- **Verified:** code-read

### QM-OPS-12 — Converge on one release path with infrastructure as code and environment parity
- **Severity:** High
- **Capability:** operations / governance
- **Where:** `careflow-api/.github/workflows/deploy-api.yml:3-8` (push `main` → cPanel VPS "careflowbackend"), `deploy-api-allforcare.yml:1-6` (push `production` → cPanel VPS "allforcare"), `deploy-azure-api.yml:6-14` (push `azure` → ACA); `prisma/scripts/run-deploy-seeds.sh` vs `run-azure-seeds.sh` (different seed sets); `careflow-api/deploy/azure/` (scripts only for scheduled jobs and Whisper; no IaC for the API container app, database, storage, ingress, scale rules, session affinity or probes: no `*.bicep`/`*.tf` in either repo); `careflow-api/deploy/azure/scheduled-jobs/README.md:3-27` (says 11 jobs and lists 5, while `src/jobs/job-catalogue.ts:6-25` lists 18; "None of these scripts has been run"); Node 20 for the API (`Dockerfile:12`) vs Node 22 for the Functions (README "Notes")
- **Current behaviour:**
  - **Three production pipelines.** Three branches deploy to three production targets. Each has different seeders, different migration handling (`migrate status || true` on VPS, a Container Apps Job on ACA), different backup behaviour and different job scheduling (in-process cron on VPS, partly external on ACA).
  - **No IaC.** The ACA app's replica counts, CPU/memory, ingress timeout, session affinity, health-probe wiring, volume mounts and secrets exist only in the Azure portal or ad-hoc CLI. A second environment, or a DR rebuild, cannot be reproduced from the repo.
  - **Untrustworthy docs.** The scheduled-jobs runbook is out of date against the code it describes.
- **Root cause:** The platform is mid-migration from VPS to Azure, with no decommission plan and no single source of truth for infrastructure.
- **Why it matters:**
  - Behaviour validated on one target is not what runs on another. QM-OPS-01 exists only because of this divergence.
  - Enterprise customers expect a reproducible environment per tenant (QM-OPS-03), staging that mirrors production, and change control.
- **Enterprise fix:**
  - **IaC.** Bicep or Terraform modules for: ACA environment and apps (API, renderer, workers) with min/max replicas, scale rules, probes, ingress and affinity; PostgreSQL Flexible Server (HA, PITR, private networking, PgBouncer); Blob storage; Key Vault; App Insights; Service Bus/Redis; alerts.
  - **Pipeline.** One trunk-based pipeline: build once → test (QM-OPS-06) → deploy to `dev` → `staging` (production-shaped, anonymised data) → `production`, with GitHub environment approvals.
  - **Retire the VPS.** Decommission the VPS pipelines with a dated plan.
  - **Docs from code.** Generate the jobs runbook table from `job-catalogue.ts`.
  - **Parity.** Pin one Node LTS across API, workers and Functions.
- **Acceptance criteria:**
  - [ ] `terraform plan` / `bicep what-if` against production shows no drift.
  - [ ] A new environment is created from IaC plus the tenant manifest in under a day.
  - [ ] Exactly one workflow can deploy to production.
  - [ ] The jobs runbook is generated and matches `JOB_CATALOGUE`.
- **Related:** QM-OPS-01, QM-OPS-03, QM-OPS-05, QM-OPS-10
- **Verified:** code-read

### QM-OPS-13 — Make the platform genuinely scale-out safe before running more than one API replica
- **Severity:** High
- **Capability:** reliability / performance
- **Where:**
  - `careflow-api/src/app.module.ts:173-181` (`ThrottlerModule` with in-memory storage, `200` requests per `60 s` per tracker; the default tracker is client IP after `applyTrustProxy`, `main.ts:29-32`);
  - `@Cron` handlers that bypass `JobRunner` and so run once per replica: `src/incidents/incident-suspension-start.job.ts:16`, `src/staff-access/staff-leavers-access.job.ts:12`, `src/surveys/survey-applicant-invites.service.ts:276`, `src/surveys/survey-benchmarks.service.ts:260`, `src/surveys/survey-link-guard.ts:180`;
  - `src/search/document-text-indexer.service.ts:26` (`setInterval` per replica);
  - `src/platform-costs/platform-costs-sync.service.ts:52` and `docs/AZURE_PRICING.md` "Operational notes" (`TODO(job-lock)`, "Single replica today");
  - `src/config/jobs.config.ts:5` ("cPanel / single API replica").
- **Current behaviour:**
  - **Rate limits break and blur.** Rate limits are per replica and per IP. A branch office of 40 staff behind one NAT address shares 200 requests a minute. A quality dashboard load issues several requests per user (dashboard, list, auth, lookups), so a busy office morning produces 429s. Scaled to N replicas, the limit silently becomes N×200 and is no longer a security control.
  - **Side effects multiply.** Five scheduled handlers run on every replica, multiplying side effects such as invites, benchmark recalculation and access revocation. This is the same failure class as the "3x cron bug" in `docs/NOTIFICATIONS_BACKLOG.md:§0`, which duplicated payout batches.
  - **Notifications don't cross replicas** (QM-OPS-08).
  - **Quality-specific races.** `sync()` and the schedule duplicate check are only safe by unique-key luck or not at all (QM-AUD-26 addition). Settings singletons race (QM-GOV-27).
- **Root cause:** The application was built and tested as one long-lived process. Process-local state (rate counters, timers, sockets, Chromium) was never inventoried against a multi-replica target.
- **Why it matters:** 9,000 staff and a 24/7 carer app need at least 2–3 replicas for availability and rolling deploys. Turning on scale-out today trades capacity for duplicate actions and broken real-time.
- **Enterprise fix:**
  - **Inventory and move process state.** Throttler storage goes to Redis, keyed by user ID for authenticated routes and IP only for anonymous ones. Every timer and cron goes through `JobRunner` with period keys, or into the external scheduler. Sockets use a shared adapter. The renderer becomes a separate service (QM-OPS-09).
  - **Prove it.** Add a "replica-safety" CI test that boots two app instances against one database and asserts that each scheduled handler runs once per period.
  - **Configure ACA.** Set min 2 replicas, with session affinity only where still required.
- **Acceptance criteria:**
  - [ ] With 3 replicas for 24 h, every scheduled side effect occurs exactly once per period (JobRun audit).
  - [ ] 40 authenticated users behind one IP can use the quality module without 429s, while anonymous brute-force is still limited globally.
  - [ ] No `@Cron`/`setInterval` outside `JobRunner` remains (lint rule).
- **Related:** QM-OPS-08, QM-OPS-09, QM-AUD-26, QM-GOV-27, QM-GOV-05
- **Verified:** code-read

### QM-OPS-14 — Provide group-scale bulk operations: schedule, launch, reassign and retire across branches and regions in one governed action
- **Severity:** High
- **Capability:** workflow / performance / governance
- **Where:** `careflow-api/src/quality-audits/dto/quality-audits.dto.ts:504-540` (`CreateAuditScheduleDto`: one `templateCode`, one optional `locationId`); `careflow-api/src/quality-audits/quality-audit-schedules.service.ts:278-339` (create: count-then-create duplicate check, then `sync()` over every schedule, then `one()` → `list()` → `sync()` again and a load of every schedule to find one, `:406-411`); `careflow-api/src/cqc-mock-inspection/cqc-mock-inspection.service.ts:1256-1377` (create: one `locationId` or whole organisation); no bulk endpoints in `quality-audits.controller.ts`, `cqc-mock-inspection.controller.ts`, or for reassigning `accountableUserId` / lead reviewer / action assignees
- **Current behaviour:** Rolling out a new template, for example the medication audit, to 120 branches takes 120 separate form submissions. Each POST runs `sync()` twice over all schedules: with 3,600 schedules that is about 7,200 `findFirst` queries plus two loads of every schedule with template JSON. The rollout is therefore O(N²), roughly 860,000 queries, and through the UI it is 120 manual repetitions. The same gaps apply elsewhere:
  - running a mock inspection "across region North" (12 branches) is 12 separate creates;
  - when a registered manager leaves, their schedules, open audits, mock actions and accountable roles must be reassigned one record at a time;
  - closing or selling a branch means stopping each schedule by hand;
  - nothing records the group-level intent, such as "this programme of audits was mandated by the Quality Director".
- **Root cause:** The quality model is branch-at-a-time CRUD with no concept of a group programme or campaign, no region dimension (QM-GOV-10), and write paths that do organisation-wide work per call.
- **Why it matters:** Central quality teams in groups operate by programme ("every branch runs the new IPC audit monthly from 1 April"). Without bulk operations, onboarding and every annual cycle cost days of manual work and invite inconsistency (different first-due dates, missed branches). Leaver reassignment gaps leave accountable owners who no longer work there, the failure QM-GOV-05 warns about.
- **Enterprise fix:**
  1. Add `QualityProgramme{id, kind AUDIT_SCHEDULE|MOCK_INSPECTION, templateId, scope (regionIds/locationIds/serviceTypes), cadence, firstDueRule, accountableRule (role at location, e.g. registered manager), createdBy, status}` that materialises per-location schedules or inspections through a background job, idempotent per (programme, location). New branches joining the region inherit the programme.
  2. Add bulk APIs for reassignment (`POST /quality/reassign {fromUserId, toUserId|rule, scope, kinds[]}`), stop, pause and change-cadence, with dry-run preview, a job with progress, and a per-item audit trail.
  3. Remove organisation-wide `sync()` and `one()` from write paths (QM-AUD-09) so per-item creation is O(1).
  4. Add a leaver hook from HR / staff-access (`staff-leavers-access.job.ts`) that opens a reassignment task.
- **Acceptance criteria:**
  - [ ] One request schedules a template for 120 branches, completes as a job in < 60 s, and creates exactly 120 schedules (re-running creates none).
  - [ ] A dry run lists what will change before a bulk reassignment, and every changed record is audit-logged with the programme or bulk-operation ID.
  - [ ] A leaver with quality ownership generates a reassignment task on leaving.
- **Related:** QM-AUD-09, QM-AUD-12, QM-GOV-10, QM-GOV-06, QM-SCO-18
- **Verified:** code-read + traced through call path (query counts are computed from the code paths under the stated volume model)

### QM-OPS-15 — Establish a per-request query budget and a database connection model sized for replicas, jobs and Functions
- **Severity:** Medium
- **Capability:** performance / reliability
- **Where:** `careflow-api/src/auth/strategies/jwt.strategy.ts:28-57` (`sessions.endedReason` plus `usersService.getAuthContext` on every request); `careflow-api/src/users/users.service.ts:253-325` (user with roles and permissions, reviewer-grant count, assigned locations, location labels: 4–5 queries); `careflow-api/src/prisma/prisma.service.ts:1-23` (default Prisma pool, no `connection_limit` documented); `careflow-api/src/config/database.config.ts:4`; `careflow-api/src/cqc-dashboard/cqc-dashboard.service.ts:135-143` (three sections in parallel, each with nested parallel queries); `careflow-api/src/cqc-evidence/cqc-evidence.service.ts:132-151` (`visibleWhere`: two extra queries on every evidence call)
- **Current behaviour:**
  - **Per-request overhead.** Every authenticated request spends about 5–6 queries on authentication before any quality work. A CQC dashboard request adds about 15–20 more: framework load, `visibleWhere` twice, link scan, counts, groupBys, comparison.
  - **Pool sizing.** Prisma's default pool is `num_cpus × 2 + 1`, about 3 connections on a 1-vCPU ACA replica. Parallel `Promise.all` fan-out queues behind it, and a single `sync()` holds a connection for thousands of sequential queries.
  - **No connection budget.** Nothing in the repo defines a total across API replicas, the 5 Container Apps Jobs, the Functions-triggered runs, Whisper and the migrate job, and no PgBouncer sits in front of PostgreSQL Flexible Server.
- **Root cause:** No capacity model. Query cost per route is not measured, and connection limits are left at defaults.
- **Why it matters:** At group concurrency (hundreds of office users at 9am), connection exhaustion fails *all* modules, including eMAR and visit check-in, not just quality.
- **Enterprise fix:**
  - Cache the auth context per session in Redis, invalidated on role, permission, location or session change (events from roles and users services).
  - Set an explicit `connection_limit` and `pool_timeout` per process type, and put PgBouncer (built into Flexible Server) in transaction mode in front.
  - Document the connection budget in IaC.
  - Add a query-count assertion harness (Prisma `$on('query')`) to integration tests with budgets per quality route (dashboard ≤ 15, list ≤ 8, answer ≤ 6), and per-route DB-time metrics (QM-OPS-11).
- **Acceptance criteria:**
  - [ ] An authenticated request with a warm cache performs ≤ 1 auth query.
  - [ ] Integration tests fail when a quality route exceeds its query budget.
  - [ ] Load test: 500 concurrent users on quality pages with 3 replicas keeps DB connections below 70% of the server limit.
- **Related:** QM-EVD-23, QM-SCO-21, QM-OPS-11, QM-OPS-13
- **Verified:** code-read (pool size and connection limits are inferred from Prisma defaults; production DATABASE_URL is not in the repo)

### QM-OPS-16 — Give the audit log and notification tables a growth strategy: partitioning, tiered retention and archival
- **Severity:** Medium
- **Capability:** performance / governance / data protection
- **Where:** `careflow-api/prisma/schema.prisma:2731-2759` (`AuditLog`: JSON `oldValues`/`newValues`/`metadata`, 7 single-column indexes, no partitioning); `:7722-7760` (`Notification`, `NotificationRecipient`); `careflow-api/src/audit-logs/audit-logs.service.ts:249-288` (`logAudit`), `:654-662` (only deletion is the test reset); `careflow-api/src/quality-audits/quality-audits.service.ts:754-761` (one audit row per answer click); `careflow-api/docs/SECURITY_AND_HOSTING.md:§6` ("To confirm: how long the audit log is kept")
- **Current behaviour:**
  - **Growth.** The quality module alone writes about 1.85 M audit rows a year from answer clicks under the volume model, plus every evidence, inspection and notification change. The rest of the platform (visits, eMAR, payroll) adds far more for 9,000 staff.
  - **No lifecycle.** All of it lands in one unpartitioned `audit.AuditLog` table with JSON payloads and 7 indexes that every insert must maintain. There is no retention period, archival or partition pruning. Notifications and recipients have `expiresAt` but nothing deletes them.
  - **Slowing reads.** Audit-log reads filtered by `recordType, recordId` stay indexed, but `module` + `createdAt` range reports and exports scan ever-larger indexes.
- **Root cause:** Audit and notification storage was designed as an append-only table without a records-lifecycle policy or a capacity plan.
- **Why it matters:**
  - Insert latency and index bloat grow on the hottest write path, which every quality write waits on, because audit failures block the write (`audit-logs.service.ts:290-300`).
  - Storage cost grows without bound.
  - Unbounded retention of personal data in audit JSON conflicts with UK GDPR storage limitation (DPC lens), and an undefined retention period fails procurement.
- **Enterprise fix:**
  - Range-partition `AuditLog` (and `NotificationRecipient`) by month with `pg_partman`, created concurrently through the expand/contract process (QM-OPS-05).
  - Set a policy per module: for example, quality and regulatory audit 8 years, operational 2 years, read-only notifications 90 days.
  - A monthly archival job exports old partitions to immutable Blob (Parquet + WORM / legal-hold container) with a hash manifest, then detaches and drops them. An archive-query path covers investigations.
  - Coalesce high-frequency answer events: one audit entry per answer change, plus a session summary.
- **Acceptance criteria:**
  - [ ] `AuditLog` is partitioned monthly and inserts stay < 5 ms p95 at 50 M rows (benchmark).
  - [ ] Retention per module is configurable, documented and enforced by a job, with an archive manifest per partition.
  - [ ] Notifications past expiry are purged.
- **Related:** QM-GOV-20, QM-GOV-23, QM-OPS-10, DPC
- **Verified:** code-read (volumes from the stated model)

### QM-OPS-17 — Bound the JSON copied into every audit and inspection row, and stop shipping it on every read
- **Severity:** Medium
- **Capability:** performance / data integrity
- **Where:** `careflow-api/src/quality-audits/quality-audit-schedules.service.ts:131-147` (each generated audit copies `s.template.sections`), `:127-163` (`MAX_BACKFILL = 120`, `:42`: one schedule can create 120 MISSED rows, each with a full sections copy); `careflow-api/src/quality-audits/quality-audits.service.ts:60-74` (`auditInclude` loads the audit's own `sections` **and** `template.sections` for every list row and every write); `careflow-api/src/cqc-mock-inspection/cqc-mock-inspection.service.ts:497-566,1338-1345` (`evidenceSnapshot` copies every current evidence item for each statement, unbounded; for a whole-organisation inspection `branchWhere` returns `{}`, so all branches' evidence is copied), `:1580-1590` (refresh rewrites all of it)
- **Current behaviour:**
  - **Audit sections.** Under the volume model, 370k audits each hold a ~6 KB sections copy (about 2.2 GB of duplicated JSON in 5 years), and the list endpoint transfers two copies per row.
  - **Mock evidence snapshots.** A whole-organisation mock inspection at year 5 snapshots every current evidence item linked to each of 34 statements, potentially tens of thousands of items. That is multi-MB TOAST values, re-read in full on every score click (`requireWritable` → `inspectionInclude`, QM-SCO-21) and returned to the browser in `detail()`.
  - **Backfill.** A schedule created with an old first-due date, or a long-stopped one restarted, writes up to 120 full copies in one request.
- **Root cause:** Point-in-time integrity was achieved by copying whole documents into every row. There is no content-addressed version table and no size bound or projection on reads.
- **Why it matters:** Storage, backup size and restore time grow with history, not with the active estate. Write latency and browser payloads grow for the reviewers doing the most important work, close to an inspection.
- **Enterprise fix:**
  - Store template content once per version (`QualityAuditTemplateVersion`, QM-AUD-05) and reference it by `templateVersionId`.
  - For mock inspections, store snapshot items in a normalised `CqcMockStatementEvidence(statementRowId, evidenceId, evidenceVersionId, capturedAt)` join table (QM-EVD-12 versions), paginated in the UI.
  - Select only needed columns on list and write paths.
  - Cap backfill at creation time (validate first due date, QM-AUD-13) instead of generating history.
- **Acceptance criteria:**
  - [ ] `QualityAudit` has no `sections` column, and list rows don't include template content.
  - [ ] A score click on a whole-organisation inspection with 50k evidence items transfers < 50 KB from the database.
  - [ ] Database size growth per 10k audits is < 10 MB excluding answers.
- **Related:** QM-AUD-05, QM-AUD-13, QM-SCO-04, QM-SCO-21, QM-EVD-12
- **Verified:** code-read (sizes are estimated from `seed-data/audit-library/AUD-001.json`, 8.4 KB)

## Additions to existing items

- **QM-AUD-09 — Severity challenge: High → Critical; adds quantification and the outage path.**
  - **Cost per GET.** With 3,600 live schedules (120 branches × 30), every GET of the audits list, dashboard, reports or schedules makes Postgres send every schedule row *with* `template.sections` JSON (`quality-audit-schedules.service.ts:44-55,103-106`), about 21 MB, then runs 3,600 sequential `findFirst` queries (`:118-122`) on one pooled connection. That is several seconds per GET.
  - **Compounding.** `AuditDashboardPage.tsx:51-52` fires two such GETs per page load. `complete()` runs the same organisation-wide sync inside the user's request (`quality-audits.service.ts:819`).
  - **Outage path.** With ~3 Prisma connections per replica (QM-OPS-15), a handful of managers opening audits pages at 9am saturate the pool. Requests for every module then queue behind them, including eMAR and carer check-in.
  - Because availability of clinical recording is at stake, this is Critical, not a performance nicety.
  - The fix must be a `JobRunner` job using a per-schedule idempotency key (unique `(scheduleId, dueDate)` already exists, `schema.prisma:18245+`), not a cron outside `JobRunner` (QM-OPS-13).
- **QM-GOV-05 — the fix should name the existing JobRunner contract and two prerequisites.**
  - Quality jobs must be added to `JOB_NAMES` / `JOB_CATALOGUE` (`src/jobs/job-catalogue.ts:6-25`) with `org-date` period keys, so internal, Function and Container-job triggers deduplicate.
  - Reminder delivery depends on QM-OPS-08: `notifyUsers` fails in the Container Apps Job runtime and does not cross replicas.
  - Each reminder needs a per-item idempotency key, because a `JobRunner` period retry re-runs the whole job (`job-runner.service.ts:121-210`).
- **QM-EVD-23 — Severity challenge: Medium → High.**
  - `overview()` loads *every* current evidence-statement link into Node memory on each dashboard request (`cqc-evidence.service.ts:225-231`). That is about 300k links at year 5 under the volume model, and `CqcDashboardService.evidenceSection` then calls `evidenceWhere` again (`cqc-dashboard.service.ts:201-202`).
  - For a branch user in a 120-branch organisation, `visibleWhere` builds `NOT locationIds hasSome [119 UUIDs]` (`:135-139`) on an un-indexed array. Postgres must evaluate that against every evidence row on every call: list, detail, export, pack and dashboard.
  - At group scale the dashboard degrades from slow to timing out.
- **QM-AUD-33 — Severity challenge: Low → Medium.** `previousResults` (`quality-audits.service.ts:327-368`) loads all completed audits with `result` JSON for up to 20 template+branch pairs per page, with no date bound. For weekly audits after 5 years that is about 260 rows per pair, up to ~5,000 rows with JSON per 20-row page, for every list request (and the dashboard page requests it on load).
- **QM-GOV-24 — Severity challenge: Low → Medium; adds the time-ordered and report indexes, and the migration constraint.**
  - **Missing indexes for actual ORDER BY / range clauses:**
    - `CqcMockInspection(status, completedAt DESC)` (`cqc-dashboard.service.ts:369-373`, `cqc-evidence-pack.service.ts:468-473`; the model has only `locationId`, `status` and `templateId` indexes, `schema.prisma:17943-17977`);
    - `CqcEvidence(status, periodEnd DESC NULLS LAST, createdAt DESC)` for list ordering (`cqc-evidence.service.ts:331`) and `CqcEvidence(createdAt)` for reports (`cqc-dashboard.service.ts:589-592`);
    - `CqcNotification(becameAwareAt)` (`cqc-dashboard.service.ts:738-744`);
    - `CqcMockInspectionAction(createdAt)` and `(completedAt)` (`:646-650`);
    - `QualityAudit(templateId, locationId, status, completedAt DESC)` for `previousResults` and `(status, completedAt)` for reports (`quality-audits.service.ts:333-345,479-487`);
    - `pg_trgm` GIN indexes for the `contains … insensitive` searches on evidence `title`/`summary`/`sourceLabel` (`cqc-evidence.service.ts:315-323`) and audit `title` (`quality-audits.service.ts:246`).
  - **Migration constraint.** All must be created `CONCURRENTLY` in non-transactional migrations (QM-OPS-05), named correctly (QM-OPS-04).
- **QM-EVD-09 — adds request-lifecycle and storage facts.**
  - ZIP packs also render each un-uploaded policy through Puppeteer sequentially inside the request (`cqc-evidence-pack.service.ts:251-260,434-443`). The shared Chromium never recovers from a crash (QM-OPS-09).
  - `server.requestTimeout` (`main.ts:157`) does not bound handler time, so after ACA ingress drops the client at 240 s the work continues. A retry then doubles memory.
  - In production, `readFileSync` / `existsSync` run against an Azure Files SMB mount (`Dockerfile:10`). Each synchronous call blocks the event loop for a network round trip, not a local disk read: worse than the item states.
- **QM-EVD-17 / QM-GOV-19 — correction of the multi-replica claim, plus the real risks.**
  - **Correction.** Production does not use container-local disk. `/app/uploads` is an Azure Files share (`Dockerfile:10,96`), shared by replicas and by the Container Apps Jobs, which copy the API's volumes (`deploy/azure/scheduled-jobs/README.md:29-31`). The "lost on scale-out" scenario applies to the VPS and dev, not ACA.
  - **Real ACA risks:**
    - synchronous SMB I/O on the event loop (`cqc-evidence-upload.util.ts:87`, `cqc-evidence.service.ts:527`);
    - Azure Files IOPS throttling shared with every module's uploads and the public static mount (`main.ts:89-96`, served per replica from SMB);
    - file backups not aligned with database PITR (QM-OPS-10);
    - no lifecycle or soft delete on the share.
  - The structural fix (Blob behind a storage service) is unchanged. Its justification should be these points, not data loss on scale-out.
- **QM-AUD-26 — Severity challenge: Low → Medium; wider scope.**
  - `QualityAuditSchedule` creation checks for duplicates with `count` then `create` (`quality-audit-schedules.service.ts:304-311`) and has no partial unique index on `(templateId, locationId) WHERE stoppedAt IS NULL` (`schema.prisma:18143-18166` has only single-column indexes).
  - Two concurrent creates (two tabs, two replicas, or any bulk script, QM-OPS-14) produce duplicate live schedules. `sync()` then generates two audits per period for one branch, doubling the workload and splitting compliance figures.
  - Area code allocation (`quality-audit-templates.service.ts:123`) has the same count-then-create pattern.
- **QM-SCO-21 — widen to the audits answering path.** Each audit answer click runs:
  - `requireWritable` (full `auditInclude` with both sections copies, answers and actions);
  - possibly `beginRow` and a second `requireVisible`;
  - an upsert, an audit `update` and an audit-log insert;
  - another full `requireVisible`, and `detail()` (3 lookups).

  That is about 8–10 queries and two to three full-JSON loads per click (`quality-audits.service.ts:709-767`). Under the volume model that is about 1.85 M clicks a year, roughly 17 M queries a year from answering alone. The same "return the whole aggregate" fix (patch response, column projection) applies.
- **QM-GOV-26 — adds that no test of any kind runs in CI today** (QM-OPS-06). The integration harness it proposes has nowhere to run until the pipelines are changed, so QM-OPS-06 is a prerequisite.
- **QM-GOV-27 — multi-replica makes the race real, not theoretical.** Two replicas serving the first settings save can both find no row and both create one (`cqc-mock-inspection.service.ts:2104-2108,2143-2155`). Which row is "the oldest" then decides scoring for every later inspection.
- **QM-EVD-04 / QM-GOV-10 — interplay with QM-OPS-07.** The per-location state model they propose is also what removes the `take: 50` truncation. Plan them as one piece of work.

## Out of scope / noticed elsewhere

- `careflow-api/docs/NOTIFICATIONS_BACKLOG.md:§0` — duplicate `EmployeePayoutBatch` rows from the 3x cron bug are still to be reconciled on live, and `executeAutomaticMonthlyPayout` still uses check-then-create (finance risk).
- `careflow-api/deploy/azure/scheduled-jobs/README.md:96-99` — with `replicaRetryLimit 1`, a failed daily job retries into `already-ran` and shows "Succeeded" in Azure. Alerting depends on log parsing alone.
- `careflow-api/src/notifications/notifications.service.ts:140-143` — `notifyUsers` throws `BadRequestException` when no recipient has in-app enabled. Background callers then fail the whole job for a preference setting.
- `careflow-api/src/search/document-text-indexer.service.ts:26` — the indexer runs on every replica with a process-local `running` flag, so documents are indexed concurrently by each replica.
- `careflow-api/src/main.ts:35-46` — the static uploads mount sets `Access-Control-Allow-Origin: *` and `Cache-Control: public, max-age=86400` for all non-denied paths. This is SEC/DPC territory, beyond QM-GOV-19's quality files.
- `careflow-api/.github/workflows/deploy-api-allforcare.yml:585` — a real customer administrator's email is committed in the workflow (privacy and phishing target). It is also covered in QM-OPS-01.
- `careflow-api/prisma/seeds/allforcare-branches.seed.ts:26` — the schema default timezone `Asia/Karachi` affects every module's date logic until it is aligned.
- Local API `GET /api/docs-json` did not respond within 120 s during this review, although `/api/docs` returned 200 in 0.2 s. This may be large OpenAPI generation on demand; worth checking before relying on `openapi:export` in CI.
