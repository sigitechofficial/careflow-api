# V4 — Access, audit and settings: QA work log

## 1. Header

- **Date:** 7 Dec 2026 (run 11:07–12:00 PST, 06:07–07:00 UTC; resumed after the QA server restart)
- **Verifier:** V4. Cases: `coordination/qa/consolidated/V4-access-audit-settings.md` (216 cases: 176 to run, 40 held for batch 5)
- **Environment:** API http://localhost:3600 (no prefix), admin http://localhost:5190, DB `careadmin_qa`
- **Code:** main `3e6e0523` (`wt/qa-api`, `wt/qa-admin`), read-only. No application code changed.
- **Method:** API calls from Node scripts in `coordination/qa/scratch/V4/` (`s*.mjs`; raw results in `results.jsonl`); read-only Prisma SQL (`db.cjs`); headless Playwright (`scratch/V4/ui/*.cjs`, Chromium headless shell 1243, Europe/London, en-GB) for screen cases. Every `/dev/` or clear route was called with `dryRun=true` only or shown refused.
- **Direct DB writes (only on my own rows, only where the app cannot reach the state):**
  1. `ReferralEmail.locationId` set on two of my test referral emails (EM-G → Greenwich, EM-X → Transport). The app cannot place them: reading fails with "AI is not set up. Add AI_API_KEY…", and placing needs a read email.
  2. `CareStartReadinessOverride.expiresAt` moved to yesterday on my override OV-G (V4-151), instead of waiting 28 days.
  3. V4-204 ran `DELETE`/`UPDATE` on one `audit.AuditLog` row inside a transaction that the test rolled back; the row was checked intact afterwards.
- **Not run on purpose (shared-environment safety):** cases that change organisation-wide settings other verifiers depend on (date format, care-start policy values), install DDL triggers on the shared DB, run organisation-wide jobs, or fake the server clock. Each is listed with its reason in section 5.
- **Shared-data notes:** the referral settings standard rates were seeded for V4-015/V4-203 and restored to the original empty list straight after (checked: `standardRates: []`). The care-start policy was re-saved by Admin with the same values (V4-120), so nothing changed.
- **Status:** COMPLETE for this run. The servers were restarted by the coordinator during the screen cases; after the restart the API came back (401) and the remaining API cases were run, but the admin at :5190 stayed unreachable for more than 10 minutes, so the 13 screen cases were first marked Blocked. The coordinator restarted the admin (it had crashed, 0xC0000409) and all 13 were rerun the same day; results are in section 5.

## 2. Role and permission matrix (read from `identity.Role` / `RolePermission` in careadmin_qa)

Checked with SQL and with `GET /auth/me` for every login used. **Differences from 00-shared-setup.md §2–3 and §8.3 are in bold.**

| Permission | Super Admin | Admin | Manager | Registered Manager | Branch Admin | Care Coordinator | Accountant | CQC Inspector | Master Staff Alloc. | Others holding it |
|---|---|---|---|---|---|---|---|---|---|---|
| crm.read / crm.manage | yes/yes | yes/yes | yes/yes | yes/yes | **no/no** | read only | no | no | no | — |
| crm.enquiries.reopen | yes | yes | yes | yes | no | no | no | no | no | — |
| crm.mailboxes.manage | yes | yes | no | no | no | no | no | no | no | — |
| service_users.read | yes | yes | yes | yes | yes | yes | yes | yes | yes | HR, Staff Allocation |
| service_users.create / update | yes | yes | yes | yes | yes | yes | no | no | no | — |
| service_users.delete, status.update, portal.read/manage, IA delete, IA export, contacts.delete | SA only | — | — | — | — | — | — | — | — | — |
| service_users.initial_assessment.review | yes | yes | **yes** | **yes** | **yes** | no | no | no | no | **Senior Carer/Nurse** |
| care_start.activate / override | yes | yes | yes | yes | no | no | no | no | no | — |
| key_safe.reveal | yes | yes | yes | yes | yes | yes | no | no | no | — |
| funding.approve / funding.delete | yes/yes | yes/yes | yes/yes | yes/no | no/no | no/no | no | no | no | — |
| assignments.update, visit_plan.read, scheduling.generate_from_visit_plan | yes | yes | yes | yes | yes | yes | no | no | (schedules.build, scheduled_visits.create) | Staff Allocation (schedules.build, scheduled_visits.create) |
| funding_types.create/update, funders.create/update | yes | yes | yes | yes | yes | yes | no | no | no | — |
| billing.invoice_runs.manage, billing.payments.manage | yes | yes | yes | **no** | **yes** | yes | no | no | no | — |
| billing.scope.organisation | yes | yes | no | no | no | no | no | no | **yes** | — |
| payroll.scope.organisation | yes | no | no | no | no | no | no | no | no | Payroll Approver |
| audit_logs.read | yes | yes | yes | yes | yes | yes | no | yes | no | Privacy Officer |
| audit_logs.delete | yes | **yes** | no | no | no | no | no | no | no | — |
| employees.read / employees.update | yes/yes | yes/**no** | yes/no | yes/no | yes/yes | yes/no | yes/no | no | yes/no | HR, Staff Allocation (read) |
| users.create, roles.manage | yes | yes | no | no | **yes** | no | no | no | no | — |
| permissions.manage | yes | — | no | no | **no** | no | no | no | no | — |
| settings.manage | (no role holds it) | | | | | | | | | |

Seed logins (`/auth/me`): admin@ Super Admin, company-wide (null); company.admin@ Admin (null); master.alloc@ Master Staff Allocation (null); om.greenwich@ and ops.greenwich@ Manager [Greenwich]; **rm.greenwich@ is Branch Admin** [Greenwich] (not Registered Manager, so I created U-RM-G); sa.greenwich@ Staff Allocation [Greenwich]; coordinator@ Care Coordinator [Greenwich], **crm.read only** (no crm.manage, so the L4 "Coordinator" needs a custom role); manager@ Manager [Transport - Croydon Transport]. Greenwich is `1df48044-2bf1-4dbc-855d-912c029a63da` in careadmin_qa (the seed id quoted in the setup file does not exist here). **B-X = Transport - Croydon Transport `ca3bf765-ef20-48d6-b55d-1e4a64cc859f`**; U-MGR-X = manager@careadmin.local.

## 3. Summary (so far; updated after the restart)

| Priority | Pass | Fail | Blocked | Not run | Held (batch 5) | Total |
|---|---|---|---|---|---|---|
| P1 | 63 | 13 | 1 | 2 | 27 | 106 |
| P2 | 34 | 16 | 1 | 10 | 8 | 69 |
| P3 | 16 | 11 | 2 | 7 | 5 | 41 |
| **All** | **113** | **40** | **4** | **19** | **40** | **216** |

Failures by Known tag (after the screen rerun): 31 were tagged "expected to fail" (open RP / NEW gap) and failed as predicted; 1 is a **regression of a fixed item (RP-41, V4-170)**; 8 failed although tagged "none" or "regression (fixed)" with the main expectation met (V4-033, V4-125, V4-137, V4-169, V4-193, V4-195, V4-198, V4-205 — all Low/Medium, none a regression of the fixed RP item itself). No other "regression (fixed)" case failed: RP-02, RP-05, RP-10, RP-11, RP-12, RP-16, RP-38, RP-39 (on the guarded routes), RP-40 (meta-test), RP-56, RP-58, RP-63 all held.

Blocked: V4-179 (check not discriminating), V4-105 (people search broken, QA-V4-009), V4-121 (needs a fully ready person), V4-215 (reviewer accounts cannot be staff accounts). Not run: shared-settings, shared-job, DDL and fake-clock cases, and the billing-dependent M8 cases (V4-083, 087/088/089 billing parts, 094, 143, 158, 166, 197, 201), each with its reason in section 5.

## 4. Findings

Format per the brief. New QA-V4 findings first, then the existing items the expected-to-fail cases confirmed (linked, not re-raised).

### QA-V4-001 — A branch-limited Branch Admin can rename or switch off any role, and roles are recognised by name
- Severity: Critical | Cases: V4-106 (extra check) | Links: New
- What happens: `rm.greenwich`-type users (role Branch Admin, Greenwich only) hold `roles.manage`. As my QA Branch Admin `qa.v4.ba-g2` I sent `PATCH /roles/b36f40e7-7f89-4fc0-b339-737dff083c10 {"name":"QA-V4- portal renamed by BA","isActive":false}` → **200 "Role updated"**; the role was renamed and switched off (restored by Super Admin afterwards). The same user is correctly refused on `PUT /users/:id/roles` ("Cannot assign a role above your privilege level"), `PUT /users/:id/locations` ("Cannot assign a branch outside your scope") and `PUT /roles/:id/permissions` (403, no `permissions.manage`), and `POST /roles` creates an organisation-wide role (201). I did not touch any seeded role.
- Why it matters: company-wide scope and Super Admin bypass are decided by the **role name** (`users.service.ts:361-368` checks `IDENTITY_ROLE.SUPER_ADMIN / ADMIN / MASTER_STAFF_ALLOCATION`; `permissions.guard.ts` Super Admin pass). A branch user can therefore (a) rename "Admin" or "Super Admin" and remove every administrator's company-wide access (lock-out), or (b) rename "Admin" away and then rename "Branch Admin" to "Admin", which makes every Branch Admin company-wide — a two-call privilege escalation to every branch. Not executed (seed roles are off limits); the first step is proven on a QA role.
- What should happen: changing a role's name or active state is an organisation-level act: it needs company-wide scope and a dedicated explicit-grant permission, and the built-in roles cannot be renamed or switched off at all. Identity decisions must not depend on a mutable display name.
- Reproduce: 1. As Super Admin create a test role. 2. Sign in as any Branch Admin (branch-limited). 3. `PATCH /roles/<test role id> {"name":"x","isActive":false}` → 200. 4. `GET /roles` as Super Admin shows the new name and `isActive:false`.
- Root cause: `src/roles/roles.controller.ts` `@Patch(':id') @Permissions('roles.manage')` (no organisation scope, no privilege-level check) → `src/roles/roles.service.ts:51-59` updates `name`/`isActive` directly (only the Independent reviewer name is protected). `IDENTITY_ROLE` checks by name in `src/users/users.service.ts:361-368` and the permissions guard.
- Recommended fix: give roles a stable system key (`systemKey`/`isSystem`) and make every identity decision use it, never the name; forbid renaming or deactivating system roles; make role create/update/deactivate organisation-scoped and behind a dedicated explicit-grant permission (`roles.manage_organisation`), with the same "above your privilege level" check that role assignment already has; audit every role change with old/new values. Which roles may be edited by whom is an admin setting; a Manager-and-above override is not appropriate for privilege changes (it must stay with company-wide administrators).
- Evidence: `results.jsonl` lines `V4-106x`; restore call 200.

### QA-V4-002 — The IA door code can be revealed with read permission only (CQC Inspector and a read-only role)
- Severity: High | Cases: V4-040 | Links: New (RP-41 follow-up)
- What happens: control `POST /service-users/<SUG>/address/key-safe/reveal` as `qa.v4.read-g` (service_users.read + IA read + address read) → 403. But `POST /service-users/20d90c70-…/initial-assessments/62939055-…/answers/a9e53c7a-ce58-4c86-a54f-374978c57867/reveal-secure` → **200 `{"textValue":"G-DOOR-7531"}`** for that user and for `qa.v4.cqc-g` (CQC Inspector).
- What should happen: 403 for both, like the key-safe reveal (`service_users.key_safe.reveal`), RP-41 rule.
- Reproduce: create users with the roles above in Greenwich; save the §3.5 door code on an IA; call reveal-secure as each.
- Root cause: `src/initial-assessments/initial-assessments.controller.ts:166-168` `@AnyPermission('service_users.initial_assessment.read','service_users.read')`.
- Recommended fix: require `service_users.key_safe.reveal` (one secret-reveal permission for every door/key code), keep the data-access and audit rows; which roles hold it stays configurable in Roles & permissions.
- Evidence: results.jsonl `V4-040`.

### QA-V4-003 — An IA with the door code can be exported by users without the export permission
- Severity: High | Cases: V4-041 | Links: New (RP-41 follow-up)
- What happens: as `coordinator@careadmin.local` (no `service_users.initial_assessment.export`): `GET …/initial-assessments/62939055-…/html?includeSecureFields=true` → 200, HTML contains `G-DOOR-7531`; `/pdf?includeSecureFields=true` → 200 PDF (92 KB). Audit rows `pdf_exported` with `includeSecureFields: true` for both.
- What should happen: 403, or the secure fields left out, without the export permission.
- Root cause: `initial-assessments.controller.ts:245-295` reads `includeSecureFields` from the query with no permission check; `initial-assessments.service.ts:3584-3624`.
- Recommended fix: decide secure-field inclusion on the server from `service_users.initial_assessment.export` **and** `service_users.key_safe.reveal`; refuse (403) a request for secure fields without them; keep the audit flag.
- Evidence: results.jsonl `V4-041`; AuditLog `pdf_exported` rows by coordinator.

### QA-V4-004 — Bulk rota: candidates list every branch and generation runs for another branch's plan
- Severity: High | Cases: V4-048, V4-049 | Links: New
- What happens: as om.greenwich (Greenwich only) `GET /visit-plan-bulk-schedule/candidates` → 200 with 19 plans: 6 Greenwich, **13 from Merton, Haringey and Transport** with names (e.g. "Fatima Al-Rashid", SU-TEST-P04, Transport). `?locationId=<Transport>` → 200 with the Transport plans. `POST /visit-plan-bulk-schedule/generate {"planIds":["8805dcb0-dfce-4bb1-8d0d-463be62ffc13"],"readyOnly":true,"fromDate":"2026-12-14","toDate":"2026-12-18"}` (my Transport person QA-V4-SUX2) → **201, processed 1 / succeeded 1; 5 ScheduledJob and 5 ScheduledVisit rows created** for the Transport person.
- What should happen: only the user's branches listed; another branch's plan refused (404); no visits created.
- Root cause: `src/service-user-visit-plans/visit-plan-bulk-schedule.controller.ts:21-42` has no `RecordScopeGuard` and passes no actor to `listCandidates`; `visit-plan-bulk-schedule.service.ts:250-266` and `:293-315` query all plans.
- Recommended fix: pass the actor's `OrgScope` into both service calls and filter by `serviceUser.locationId in scope`; refuse plan ids outside scope with 404; add the controller to the route meta-test (RP-45) so new routes cannot skip scope.
- Evidence: `scratch/V4/v048-candidates.json`; SQL counts jobs 0 → 5 for `eb1d6edf-…`. The 5 visits stay on my QA person (not deleted, to avoid orphaning allocations).

### QA-V4-005 — Overdue suspension reviews list people from every branch
- Severity: High | Cases: V4-051 | Links: New
- What happens: after suspending my Transport person's plan with `reviewDueAt` today, `GET /visit-plans/suspension-reviews-overdue` as om.greenwich → 200 listing plan `8805dcb0-…`, "QA-V4-SUX2 QAV4Suxtwo", pause reason "Hospital / inpatient".
- What should happen: only people in the user's branches.
- Root cause: `src/service-user-visit-plans/visit-plan-governance.controller.ts:15-20` (no actor), `service-user-visit-plans.service.ts:2401-2430` (no scope in `where`).
- Recommended fix: pass `OrgScope` and filter `serviceUser.locationId`; cover in the meta-test.
- Evidence: `scratch/V4/v051.json` and results.jsonl `V4-051`.

### QA-V4-006 — The assignments route moves a person to another branch, or to no branch, and sets an out-of-branch key worker
- Severity: High | Cases: V4-055, V4-126 | Links: New (RP-39 follow-up)
- What happens: as coordinator@ (Greenwich) `PATCH /service-users/1674851a-…/assignments {"locationId":"<Transport>"}` → **200**; the person's `locationId` became Transport and the coordinator lost sight of them (`GET` → 404). `{"locationId":null}` → **200** and the person has no branch (invisible to every branch user). `{"keyWorkerId":"ccaf7b38-…"}` (employee employed only in Merton) → **200** keyWorkerId saved. The same changes on `PATCH /service-users/:id` are refused (404 / 403 / 400 "Key worker does not work in this person's branch"). Restored by Super Admin.
- What should happen: 404 for a target branch outside scope, 403 for null, 400 for an out-of-branch key worker or named nurse (RP-39 acceptance).
- Root cause: `src/service-user-assignments/service-user-assignments.controller.ts:31-41` has only the person rule, no `TARGET_BRANCH_RULES`; `service-user-assignments.service.ts:52-70` checks only "active employee/location", not scope or the employee's branch (compare `service-users.service.ts:189-226`).
- Recommended fix: one shared "change a person's branch / key worker" service used by both routes, with the target-branch scope rule and the branch-coverage check for key worker and named nurse; refuse null branch; audit old/new.
- Evidence: results.jsonl `V4-055`, `V4-126`.

### QA-V4-007 — The audit log is not limited by branch
- Severity: High | Cases: V4-103 (also seen in V4-216) | Links: New
- What happens: as coordinator@ (Greenwich): `GET /audit-logs?recordId=<Transport person 9f5ff2d3-…>` → 200, 5 rows incl. `service_user_updated` with old/new values (phone); `GET /audit-logs/<that row id>` → 200; `GET /audit-logs/data-access?limit=100` → 200 incl. the key-safe reveal row for the Transport person's address; `GET /audit-logs/login-history` → 200 with every user's logins (company.admin, other verifiers, the portal account, the inspector). A CQC Inspector with no branch at all also reads all 5,502 audit rows.
- What should happen: a branch user sees only entries about records in their branches (or the permission is removed from branch roles); login history and data-access logs are organisation-level.
- Root cause: `src/audit-logs/audit-logs.controller.ts:25-96` — no `RecordScopeGuard`; only billing/payroll modules are hidden (`payAuditModulesHiddenFrom`); `login-history`, `data-access`, `security-events`, `exports` take no user at all.
- Recommended fix: resolve each audit row's owning branch at write time (store `locationId` on AuditLog/DataAccessLog) and filter by `OrgScope`; make login history, security events and exports organisation-scoped (new explicit permission); review `audit_logs.read` on branch roles.
- Evidence: results.jsonl `V4-103`, `V4-216`.

### QA-V4-008 — REGRESSION (RP-41): two IA door-code answers are stored in plain text
- Severity: High | Cases: V4-170 | Links: RP-41 (regression)
- What happens: SQL over non-empty secure values: ServiceUserAddress.keySafeNumber 8/8 `enc:v1:`; ServiceUserDomCare.doorCode 4/4; ServiceUserInitialAssessment.doorCode 3/3; **InitialAssessmentAnswer (secureField questions) 6 encrypted, 2 plain** — answers `de34fac2-…` (submission `c92cd45f-…`, Bexley) and `c52ac7be-…` (submission `de9e29af-…`), value `4821#`, created 5 Dec 22:39 (seed).
- What should happen: every secure value starts with `enc:v1:`.
- Root cause: `prisma/seeds/care-plan-ia-demo-expansion.data.ts:499` and `:724` write the door code straight into `textValue`; `src/service-user-addresses/key-safe-encryption.backfill.ts:8-10` backfills only the three code columns, not secure IA answers.
- Recommended fix: write IA secure answers only through the encrypting writer (seed included); extend the backfill to every `secureField` answer; add a start-up/CI check that fails if any secure column holds a non-`enc:` value.
- Evidence: SQL output in this log (V4-170 line).

### QA-V4-009 — "Find anything" never returns service users or staff, for any user
- Severity: Medium | Cases: V4-105 (blocked by this), V4-171 | Links: New
- What happens: `GET /search?q=…` as Super Admin returns no hits for "Aisha", "Aisha Mohammed", "George Adeyemi", "QAV4Sugreen", "QAV4Suxother" although `GET /service-users?search=Aisha` finds the person; enquiries are found (e.g. `QAV4ENQGEnq`, `ENQ-2026-0096`). Same for om.greenwich and coordinator. The branch-scope part of V4-105 therefore cannot be proven for people, contacts or documents.
- What should happen: people and staff the user may see are found by name.
- Root cause (not fully confirmed live — I have no API log access): the Service users and Staff sources in `src/search/search.service.ts:78-104` fail and `:267-272` swallows the failure with `logger.warn`, so the user gets an empty list with no error. Check the API log for "Search in Service users failed".
- Recommended fix: fix the failing source; surface a source failure to the client ("Service users could not be searched") instead of hiding it; add an integration test that a seeded person is found.
- Evidence: results.jsonl `V4-105`.

### QA-V4-010 — Activating a new plan ends the old one with no audit row
- Severity: Medium | Cases: V4-153 | Links: New
- What happens: person `2888cbac-…`: plan A `462718eb-…` ACTIVE; created plan D `e776dda4-…` and activated it (201). A is now ENDED (`effectiveTo` 06:52:50Z) but A's audit rows are only `service_user_visit_plan_created` and `…_activated`.
- What should happen: one `service_user_visit_plan_ended` row for A (ACTIVE→ENDED, effectiveTo, cause "replaced by D").
- Root cause: `src/service-user-visit-plans/service-user-visit-plans.service.ts:2682-2690` ends A with `updateMany` and no audit or status event.
- Recommended fix: end the previous plan through the same end-plan service (status event + audit in the same transaction).
- Evidence: results.jsonl `V4-153`.

### QA-V4-011 — Impossible calendar dates are accepted and rolled over
- Severity: Medium | Cases: V4-088 | Links: New (expected-to-fail NEW)
- What happens: draft quote `PATCH … {"proposedStartDate":"2026-02-30"}` → 200, stored **2026-03-02**; `2027-02-29` → **2027-03-01**; `2026-04-31` → **2026-05-01**. `POST /crm/enquiries/<ENQA6>/convert {"serviceStartDate":"2027-02-29"}` → 201, person `47e5b766-…` `serviceStartDate` **2027-03-01**. (Funding, charge card, run, payment dates: billing, not run; care-start `enforceFrom`: shared policy, not run.)
- What should happen: 400 "not a real date".
- Root cause: `@IsDateString()` without `{ strict: true }` (e.g. `src/crm/dto/convert-enquiry.dto.ts:53-56`, quote DTO), then `new Date()`.
- Recommended fix: one shared `@IsDateOnly()` validator (YYYY-MM-DD, real calendar day) used by every date-only field.
- Evidence: results.jsonl `V4-088`.

### QA-V4-012 — Wrong JSON shapes are accepted: an object becomes "[object Object]", an empty array passes as the commissioning object
- Severity: Medium | Cases: V4-193 | Links: global type conversion (`src/main.ts:88`, queued fix) for the first part; New for the second
- What happens: `POST /crm/enquiries {"firstName":{"a":1},"lastName":"X","locationId":<G>}` → **201**, enquiry `663ebbf6-…` stored firstName **"[object Object]"**. `POST /crm/enquiries/<ENQGC>/convert {"commissioning":[]}` → **201** (converted, person `3a6fd1ab-…`); `{"commissioning":"CP-1"}` → 400 as expected. Other shapes refused correctly (`patterns:{}`, `[null]`, `null` body, text/plain).
- What should happen: 400 with a field message.
- Root cause: `enableImplicitConversion` turns the object into a string (`src/main.ts:84-88`); `src/crm/dto/convert-enquiry.dto.ts:47-51` has `@ValidateNested()` without `@IsObject()`/`@IsNotEmptyObject()`.
- Recommended fix: the queued pipe fix (no implicit conversion); add `@IsObject()` to every nested single-object DTO property (lint rule).
- Evidence: results.jsonl `V4-193`; SQL on Enquiry `663ebbf6-…`.

### QA-V4-013 — An 11 MB request answers 500 instead of 413
- Severity: Low | Cases: V4-195 | Links: RP-44
- What happens: `POST /crm/enquiries` with an 11 MB `needs` → **500 {"message":"request entity too large"}**. The 9 MB `checklistJson` case is correct (400 "must be shorter than or equal to 2500000 characters").
- What should happen: 413 "Payload too large".
- Root cause: the body-parser `PayloadTooLargeError` (status 413) is not an `HttpException`, and `src/common/filters/http-exception.filter.ts:89-124` maps unknown errors to 500.
- Recommended fix: map errors with a numeric `status`/`statusCode` from body-parser (`entity.too.large`) to 413 in the filter.
- Evidence: results.jsonl `V4-195`.

### QA-V4-014 — Creating a person does not default to the user's only branch (enquiries do)
- Severity: Low | Cases: V4-033 | Links: New
- What happens: om.greenwich (one branch) `POST /service-users` without `locationId` → 400 "locationId must be a UUID", "Location is required". The other steps pass (other branch 404, several-branch user 400).
- What should happen (case rule, same as enquiries in V4-107): 201 in the user's only branch.
- Root cause: `src/service-users/dto/create-service-user.dto.ts:151-155` requires `locationId`; the service has no single-branch default (compare `crm.service.ts:641-643`).
- Recommended fix: one shared "resolve target branch" helper (single branch → default, several → 400 "Choose the branch") used by both creates.

### QA-V4-015 — A branch filter on the enquiry list and summary returns the user's own enquiries from other branches
- Severity: Low | Cases: V4-002 | Links: New (RP-45 note)
- What happens: om.greenwich `GET /crm/enquiries?locationId=<Transport>` → 97 rows, all in Greenwich or with no branch (recorded by om.greenwich); `/crm/enquiries/summary?locationId=<Transport>` → total 95 (Super Admin's Transport total is 1). No Transport data leaks (case passes), but figures labelled "Transport" are Greenwich figures.
- Root cause: `src/common/org-scope/org-scope.service.ts:414-424` — the "recorded by me" OR branch is not intersected with the requested `locationId`.
- Recommended fix: apply the requested branch filter to both arms of the OR.

### QA-V4-016 — Referral settings: the GET payload cannot be saved back
- Severity: Low | Cases: V4-015 | Links: New
- What happens: re-POSTing exactly what `GET /referral-mailbox/settings` returned → 400 "property id should not exist", "property branchName should not exist" (on standardRates/coverage rows). With those two fields removed, all expectations hold (403 on other branch, all-branches rate and automation fields; Admin saves).
- Recommended fix: either accept and ignore read-only row fields (`id`, `branchName`) in the update DTO, or return a separate edit model; document the contract.

### QA-V4-017 — Plan, payment and person routes answer "Database error" for malformed or missing ids
- (Recorded under RP-44 — see V4-134. Also seen: `POST /service-users/<id>/visit-plans/undefined/activate` → 400 "Database error (P2023)".)

### QA-V4-018 — Review-status validation message lists no allowed values
- Severity: Low | Cases: V4-125 | Links: New
- What happens: `PATCH …/initial-assessments/<id>/review {"status":"X"}` → 400 `"status must be one of the following values: "` (empty list).
- Root cause: `src/initial-assessments/dto/review-initial-assessment.dto.ts:23-25` `@IsEnum([...])` with an array.
- Recommended fix: `@IsIn([REVIEWED, ARCHIVED])` or a small enum object.

### QA-V4-019 — Audit log action filter is case-sensitive and silently returns nothing
- Severity: Low | Cases: V4-099 | Links: New
- What happens: `GET /audit-logs?action=SERVICE_USER_KEY_SAFE_REVEALED` → 200, total 0; `?action=service_user_key_safe_revealed` → total 2.
- Recommended fix: validate `action` against the enum (accept either case) or 400 on an unknown action.

### QA-V4-020 — Stage changes made by quote side effects have no IP or user agent
- Severity: Low | Cases: V4-137 | Links: New (RP-05 follow-up)
- What happens: enquiry `ef77c711-…` audit trail: `enquiry_created`, `enquiry_converted` and the CONVERSION stage change carry IP and user agent; the CONTACT_MADE and QUOTE_SENT `enquiry_stage_changed` rows (from quote create/send) have **neither**.
- Root cause: the quotation service calls `EnquiryStageService` (`src/crm/enquiry-stage.service.ts:108-122`) without the request audit meta.
- Recommended fix: pass `RequestAuditMeta` through every side-effect call (make it a required argument).

### QA-V4-021 — Role grants differ from the documented matrix (product decision needed)
- Severity: Low (documentation / product) | Cases: V4-125, V4-135 | Links: New
- What happens: Manager, Registered Manager, Branch Admin and Senior Carer/Nurse hold `service_users.initial_assessment.review` (V4-125 expected "only Super Admin"; Manager passes the guard and gets 400 "Only submitted assessments can be reviewed"). Master Staff Allocation holds `billing.scope.organisation`. Branch Admin holds `roles.manage`, `users.create`, `employees.update`, billing manage, but no CRM. Admin holds `audit_logs.delete` (explicit-grant permission).
- Recommended fix: decide the intended grants, encode them once (seed + migration), and add a test that pins each journey permission to its roles.

### QA-V4-022 — The service-user lookup endpoints return a query description instead of rows
- Severity: Medium | Cases: setup (found while building fixtures) | Links: New
- What happens: `GET /service-user-lookups/statuses` → 200 `{"data":{"spec":{"action":"findMany","args":{"where":{"isActive":true},…},"model":"ServiceUserStatus"}}}`; `GET /service-user-lookups/titles` → `{"data":{}}`. The rows exist (`service_users.ServiceUserStatus`, 7 active). Any screen or client relying on these routes gets no statuses/titles/genders.
- Root cause: not traced (out of V4 scope); the controller appears to return an unevaluated query object.
- Recommended fix: trace and return rows; add a contract test for each lookup route.

### QA-V4-023 — Screens: no skip link; the "how do I add a service user" answer bypasses the enquiry; breadcrumbs reload the app; contrast; narrow search
- Severity: Medium (V4-140, V4-161), Low (V4-191, V4-207, V4-205) | Cases: V4-140, V4-161, V4-191, V4-207, V4-205 | Links: New (expected-to-fail NEW)
- What happens: V4-140 — on /crm the first Tab lands on a "UI trace (10)" button; there is no "Skip to" link. V4-161 — Ctrl+K "how do I add a new service user" answers "Service Users › Add Service User. Fill in their details…". V4-191 — on /crm/<id> crumbs are `<a href>` (Home, CRM, Enquiries & Referrals) and clicking "CRM" does a full document reload; the last crumb is a `<span>` with no `aria-current`. V4-207 — "Picture & identifiers" heading `rgb(2,132,199)` (sky-600) on white, 15.75px/700 = **4.10:1** (< 4.5:1). V4-205 — at 375 px the "Find anything" button opens a field 222 px wide (not full width); results and Clear work.
- Root cause: `admin/src/components/layout/AppLayout.tsx:29-56` (no skip link; a dev "UI trace" control is first in tab order), `admin/src/features/search/how-to.ts:19,57`, `admin/src/shared/ui/page-elements.tsx:41-58`, `ServiceUserPersonalDetailsForm.tsx:718` (`text-sky-600`), `TopbarNavSearch.tsx:312-333`.
- Recommended fix: skip link as first focusable element and the dev trace control hidden outside development; how-to answer pointing to Enquiries › Convert; breadcrumbs with the router `Link` and `aria-current="page"`; colour tokens checked to 4.5:1 in a design-token test; full-width mobile search.
- Evidence: `scratch/V4/ui-V4-161.png`, `ui-V4-205.png`; run output in section 5.

### QA-V4-025 — The person who recorded an enquiry keeps it after it moves branch, and can pull it back
- Severity: Medium | Cases: V4-108, V4-180 | Links: New (expected-to-fail NEW, product decision)
- What happens: om.greenwich records ENQ-R `e70c5a13-…` in Greenwich; Super Admin moves it to Transport. om still gets 200 on it (recorder rule) and `PATCH {"locationId":"<Greenwich>"}` → **200**: the record is taken back out of Transport without Transport's involvement. Meanwhile manager@ (Transport) adds a quote; om gets 404 on the quote version and `[]` on the quotation list, so om sees an enquiry whose quotes are hidden.
- What should happen: branch is the single owner rule. After a move, the recorder loses access (or keeps read-only access as a configurable "follow my referrals" setting), and only a user with scope over the current branch can move it.
- Root cause: `src/common/org-scope/org-scope.service.ts:414-424` (OR `recordedById = me` on every enquiry rule, including writes); quotes use the version's own branch (`quotations.service.ts:226-236`).
- Recommended fix: make enquiry write scope branch-only; offer recorder read access as an admin setting (default off) applied consistently to the enquiry and its quotes; audit branch moves with old/new branch.

### QA-V4-026 — Audit log filters have no accessible names, and the search does not find a person
- Severity: Low | Cases: V4-198 | Links: New
- What happens: on /admin/audit the search input has only a placeholder ("Search action, module, description…"); the "All modules" and "All event types" comboboxes have no `aria-label`/`aria-labelledby`; the date inputs are named "Date from"/"Date to". Searching "QAV4ENQA5Enq" (a person in the rows) returns no rows; searching "overrid" shows readable rows ("Care Start Readiness Overridden — Care start allowed before readiness checks were met (Initial assessment reviewed and care start approved)", person name, IP).
- Root cause: `admin/src/features/admin/pages/AuditLogPage.tsx:262-292`, `:339-371` (no labels); the API search covers action/module/description only.
- Recommended fix: visible or `aria-label` names for every filter; include the service user's name in the searchable text (or a dedicated person filter).

### QA-V4-027 — Quote and invoice numbers cannot be found with "Find anything"
- Severity: Low | Cases: V4-164 | Links: New (expected-to-fail NEW)
- What happens: Ctrl+K "EQ-2026-0030" (an existing quote) → "Nothing found. Try another word, or fewer words."
- Root cause: `src/search/search.service.ts:78-258` has no quotations or invoice source.
- Recommended fix: add scoped quotation-number and invoice-number sources (same branch scope as their parents).

### QA-V4-028 — Actions hidden from users without permission give no reason
- Severity: Low | Cases: V4-169 | Links: New
- What happens: as the Care Coordinator, SU-G2's Overview has no Make active and no text saying who can do it; the Sent quote page has no Send/Record response/Cancel and no "Read-only: you can view this quote". Nothing the server would refuse is shown (good).
- Root cause: `admin/src/features/service-users/care-start/CareStartReadinessCard.tsx:44-46`, `admin/src/features/crm/components/QuoteSummaryCard.tsx:111-153` hide the controls without a reason line.
- Recommended fix: one shared "you can view, a manager can …" hint component used wherever a main-path action is hidden for permission reasons.

### QA-V4-024 — Raw permission codes in user-facing text; a read-only user's Personal Details never loads
- Severity: Low | Cases: V4-196 | Links: New
- What happens: code confirms the texts "You need service_users.update to save changes." (`ServiceUserPersonalDetailsForm.tsx:1206-1208`) and "Required: billing.payments.read" (`BillingPaymentsPanel.tsx:52-59`). Live, as `qa.v4.read-g` (service_users.read, IA read, address read) the Personal Details panel stays on "Loading…" (screenshot), so the line could not be seen; the billing pages are not reachable from that user's navigation.
- Recommended fix: plain-language messages from one helper keyed by permission; find which request the read-only Personal Details form waits on and render read-only when it is refused.
- Evidence: `scratch/V4/ui-V4-196-personal.png`.

### Existing items confirmed (linked, not re-raised)
- **Global boolean/number conversion (`src/main.ts:88`, fix queued)** — V4-085: `convert {"activate":"false"}` and `{"activate":"0"}` are treated as **true** (409 CARE_START_NOT_READY for an activation that was not asked for); `PUT …/care-agreement {"clear":"false"}` **cleared** the agreement (SUG2); `POST /service-users {…duplicate name…, "confirmDuplicate":"false"}` **created the duplicate** (`636b08aa-…`). V4-087: enquiry `hoursPerWeek:""` stored **0**, `true` stored **1** (quote `hourlyRate` "" / true refused). V4-193 part 1.
- **RP-35** — V4-087 payment amount part (not run: payments are batch 5).
- **RP-48** — V4-089: quote `validUntil` and `proposedStartDate` `2027-06-30T23:30:00Z` (00:30 BST on 1 Jul) stored **2027-06-30**.
- **RP-44** — V4-134: every malformed id (`abc`) → 400 "Database error (P2023)" or "(P2010)" (`convert`), for Super Admin and om.greenwich; V4-195.
- **RP-50** — V4-142: `enquiry_updated` rows with `oldValues`/`newValues` null ("Enquiry ENQ-2026-0173 updated"); V4-147: funding confirmation and agreement written as `enquiry_quote_updated` with null old/new ("Funding confirmed: local authority", "Quote agreement recorded").
- **RP-08 / RP-50** — V4-145: Q-X v1 `4eba3ffc-…` was CANCELLED when Q-X2 was accepted; its only audit row is `enquiry_quote_created`.
- **RP-51** — V4-204: as the application DB user, `DELETE` and `UPDATE` on `audit."AuditLog"` both succeed (1 row each, rolled back by the test).
- **RP-54** — V4-214: `/service-users/<Transport person>/view` shows "NO IMAGE AVAILABLE / Service user / DOB — / Service user not found"; `/profile` shows the full tab strip (Profile, Overview, … Absence) and "Failed to load service user".
- **RP-17** — V4-150: om's locked picker is a `DIV` with `aria-label="Branch: Greenwich council - Greenwich"` and no role; at 375 px it is hidden (`visible:false`).
- **RP-36** — V4-189: "Private quotations" is a link to `/in-progress?title=Private+quotations` with visual "SOON" text and no accessible "coming soon"; the explanation text is present in the link text.
- **RP-90 (rota dev clear endpoints, hotfix in progress)** — V4-050: coordinator `POST /visit-plans/dev/clear-visit-plans-and-rota?dryRun=true` → **201** with organisation-wide counts (scheduledVisit 770, scheduledJob 775, serviceUserVisitPlan 69, …). Only the dry run was called. V4-046 (per-person route on another branch) is correctly 404.

## 5. Case results

`V4-0xx | priority | result | evidence | finding`

| Case | P | Result | Evidence / reason | Finding |
|---|---|---|---|---|
| V4-001 | P1 | Pass | om list 150 rows, has ENQG `d358ee6c`, not ENQX `24d0d26e`; SA has both | |
| V4-002 | P1 | Pass | list ?locationId=Transport 97 rows, none in Transport (all om-recorded); summary 95 vs SA 1 | QA-V4-015 (Low) |
| V4-003 | P1 | Pass | 404 "Enquiry not found" | |
| V4-004 | P1 | Pass | PATCH/move/notes/assessment-outcome/request-conversion/DELETE all 404; updatedAt, stage OFFER unchanged; no om audit row | |
| V4-005 | P1 | Pass | 404 "Resource not found"; still Greenwich | |
| V4-006 | P1 | Pass | 404; no enquiry | |
| V4-007 | P1 | Pass | /auth/me [], list `[]`, by id 404 | |
| V4-008 | P1 | Pass | om: no SUX / ENQX by name or phone; SA sees both | |
| V4-009 | P1 | Pass | 9 organisation funders, no private payer, both users | |
| V4-010 | P1 | Pass | om sees EM-G + EM-GD, not EM-X / EM-U; SA all four | |
| V4-011 | P1 | Pass | 404 ×3 "Referral email not found"; SA gets the attachment (control) | |
| V4-012 | P1 | Pass | read/recheck/reply/dismiss/enquiry all 404 | |
| V4-013 | P1 | Pass | 404 "Resource not found" | |
| V4-014 | P1 | Pass | om 404, MGR-MULTI 404, SA 200; EM-GD (default branch Greenwich) 200 for om | |
| V4-015 | P1 | Pass | GET Greenwich + all-branches rows only; unchanged re-save 201; Transport rate / all-branches rate / minNoticeDays → 403 naming the scope; Admin saves. Raw GET payload refused 400 | QA-V4-016 (Low) |
| V4-016 | P1 | Pass | 404 ×2 | |
| V4-017 | P1 | Pass | 404 "Quotation version not found" | |
| V4-018 | P1 | Pass | compare/preview/pdf 404, no bytes | |
| V4-019 | P1 | Pass | every write via ENQX 404; via own ENQG 404 with valid bodies (bad bodies get 400 first, no data); Q-X status/price unchanged | |
| V4-020 | P1 | Pass | 404 (COMM-X `77ecdf60` is RECORDED, not FAILED: no failing-mail setup) | |
| V4-021 | P1 | Pass | 404 with `{action:"COMPLETE"}`; `{status:"DONE"}` 400 (not a DTO field) | |
| V4-022 | P1 | Pass | 404 "Funding not found on this quotation"; QF-X still PENDING_APPROVAL | |
| V4-023 | P1 | Pass | 404; no person; ENQX stage OFFER (note: `reference` in the case body is not a DTO field → 400) | |
| V4-024 | P1 | Pass | 404 "Quotation version not found on this enquiry"; no person | |
| V4-025 | P1 | Pass | 403 "Only a manager with the care-start override permission…"; no person, ENQA2 unchanged | |
| V4-026 | P1 | Pass | 404 ×4 | |
| V4-027 | P1 | Pass | activate/readmit 404; SUX still Pre-admission | |
| V4-028 | P1 | Pass | coordinator 403; om on Transport person 404; om nested 409 "This override is not in force"; OV-X still in force | |
| V4-029 | P1 | Pass | 404 ×3 | |
| V4-030 | P1 | Pass | queue has SUG2, not SUX; ?locationId=Transport → [] | |
| V4-031 | P1 | Pass | 404, 404 "Service user area not found", 403 "Choose one of your branches…" | |
| V4-032 | P1 | Pass | 404 | |
| V4-033 | P1 | Fail | step 1 400 "Location is required"; steps 2–3 as expected | QA-V4-014 (Low) |
| V4-034 | P1 | Pass | 13 IA routes 404; no data-access row for om on IA-X | |
| V4-035 | P1 | Pass | 404 ×4 "Initial assessment submission not found" (PATCH needs ≥1 answer); answer still encrypted | |
| V4-036 | P1 | Pass | html/pdf/cqc-evidence 404; no pdf_exported by om | |
| V4-037 | P1 | Pass | 404 ×2 | |
| V4-038 | P1 | Pass | 404 ×7; IA-X attachments still 1; no new upload file | |
| V4-039 | P1 | Pass | 404; no reveal audit | |
| V4-040 | P1 | Fail (expected) | read-only role and CQC Inspector get 200 with the door code | QA-V4-002 (High) |
| V4-041 | P1 | Fail (expected) | coordinator html/pdf with secure fields 200, door code in HTML | QA-V4-003 (High) |
| V4-042 | P1 | Pass | list/review-queue never show IA-X or the Bexley IA; Transport/Bexley filters ignored | |
| V4-043 | P1 | Pass | 404 ×6 | |
| V4-044 | P1 | Pass | 404 ×2 | |
| V4-045 | P1 | Pass | 404 for IA-X and the Bexley IA (used a SUBMITTED other-branch IA; reviewing IA-X needs a full IA) | |
| V4-046 | P1 | Pass | 404 (dryRun=true only) | |
| V4-047 | P1 | Pass | review queue 200, 8 rows for 7 people, all Greenwich (SQL); per-person route on the Transport person 404 | |
| V4-048 | P1 | Fail (expected) | 13 of 19 candidates from other branches | QA-V4-004 (High) |
| V4-049 | P1 | Fail (expected) | 201, 5 visits created for the Transport person | QA-V4-004 (High) |
| V4-050 | P1 | Fail (expected) | 201 dry-run counts organisation-wide | RP-90 |
| V4-051 | P1 | Fail (expected) | Transport plan listed for om | QA-V4-005 (High) |
| V4-052 | P1 | Pass | 404, 404, 403 (no contacts.delete); CON-X phone unchanged | |
| V4-053 | P1 | Pass | 404, 404, 404 "Superseded document not found"; not linked | |
| V4-054 | P1 | Pass | photo / legacy picture 404; files in uploads/service-users 21 → 21 | |
| V4-055 | P1 | Fail (expected) | 200; moved to Transport; null → 200 branchless; restored | QA-V4-006 (High) |
| V4-056 … V4-082 | P1 | Held | billing (batch 5) — 27 cases | |
| V4-083 | P1 | Not run | end-to-end journey through invoice and payment: billing steps are being rewritten in batch 5; the conversion/care-start part is covered by V4-084, V4-117, V4-118 | |
| V4-084 | P1 | Pass | om convert ENQA5 activate+override: service_user_created, enquiry_stage_changed (CONVERSION), enquiry_converted (quotationVersionId), quote_billing_carried_over, care_start_readiness_overridden (gates, CONVERSION, expiry, reason), service_user_status_changed — all within 230 ms. "Billing not ready" repeat not run | |
| V4-085 | P1 | Fail (expected) | "false"/"0" treated as true on activate, care-agreement clear, confirmDuplicate | main.ts:88 (queued) |
| V4-086 | P1 | Pass | 200 → branch removed → 404 with the same token | |
| V4-087 | P1 | Fail (expected) | hoursPerWeek "" → 0, true → 1; hourlyRate refused; payment/funding parts not run (batch 5) | RP-35, main.ts:88 |
| V4-088 | P1 | Fail (expected) | quote dates and conversion serviceStartDate rolled over | QA-V4-011 (Medium) |
| V4-089 | P1 | Fail (expected) | quote dates sliced to 30 Jun; billing parts not run | RP-48 |
| V4-090 | P1 | Pass | carer token 403 "Staff access required" ×5 | |
| V4-091 | P1 | Pass | portal token 403 ×4 | |
| V4-092 | P1 | Pass | 6 portal routes 200 with SUG data only; ?serviceUserId ignored | |
| V4-093 | P1 | Pass | masked `••••`, hasKeySafeNumber; PATCH 2468; column `enc:v1:…`; om reveal 2468 | |
| V4-094 | P1 | Not run | payments and funding contracts are batch 5 (case left unheld by mistake?) | |
| V4-095 | P1 | Pass | om 403; portal role: list 20/131 rows all Greenwich, Transport person 404 ×2 | |
| V4-096 | P1 | Pass | inspector 403 ×7, /search 200 no hits; /auth/me has no assignedLocationIds (company-wide if ever granted a permission) | |
| V4-097 | P1 | Pass | no plaintext code on 5 routes; masked fields present (compose not tested: no care plan forms) | |
| V4-098 | P1 | Pass | coordinator 200, read-only 403, CQC 403, om on Transport 404 | |
| V4-099 | P1 | Pass | one DataAccessLog (VIEW, "Key-safe code revealed", ServiceUserAddress) + one `service_user_key_safe_revealed`, IP + UA, no code | QA-V4-019 (Low) |
| V4-100 | P1 | Pass | masked; read-only 403; om 200 (2580 / 1111); Transport 404 | |
| V4-101 | P1 | Pass | 6 photo path variants 404, staff file 404; public gallery file 200 `public, max-age=86400` | |
| V4-102 | P1 | Pass (partial) | 200 `private, no-store`, nosniff, no ACAO; sig/exp/path tampering 404 "File not found". Real 1-hour expiry not waited | |
| V4-103 | P1 | Fail (expected) | coordinator reads Transport person's audit, data-access and all login history | QA-V4-007 (High) |
| V4-104 | P1 | Pass | om 403; Admin 403 "Deleting financial records in bulk is disabled…"; 5,314 rows intact; Admin holds audit_logs.delete | QA-V4-021 |
| V4-105 | P1 | Blocked | search returns no people for anyone; enquiry part passes | QA-V4-009 (Medium) |
| V4-106 | P1 | Pass | om 403 ×3, /auth/me unchanged. Extra: Branch Admin renames/deactivates roles | QA-V4-001 (Critical) |
| V4-107 | P2 | Pass | om without locationId → 201 in Greenwich; MGR-MULTI → 400 "Choose the branch that received this enquiry" | |
| V4-108 | P2 | Fail (expected) | om records ENQ-R `e70c5a13-…`; SA moves it to Transport; om GET 200, manager@ GET 200; om PATCH `locationId:Greenwich` → **200**, pulled back into Greenwich | QA-V4-025 (Medium) |
| V4-109 | P2 | Pass | GET 200; create/patch/move/convert 403 | |
| V4-110 | P2 | Pass | coordinator 403, CRM-manage-only 403, om **201 "Enquiry reopened"** + `enquiry_reopened` by om | |
| V4-111 | P2 | Pass | om 403 ×5; Admin `/test` passes the guards (201 "Nothing to test: this mailbox receives posted emails.") | |
| V4-112 | P2 | Pass | anonymous POST to a wrong token → 404; referral emails 6 → 6 | |
| V4-113 | P2 | Pass | GETs 200, POSTs 403 | |
| V4-114 | P2 | Pass | coordinator 403, CRM-only 403, om 200 "Reason recorded" | |
| V4-115 | P2 | Pass | Accountant 403, coordinator 403, om passes guard (409 readiness) | |
| V4-116 | P2 | Pass | 404 ×2 | |
| V4-117 | P2 | Pass | coordinator 403, Accountant 403, RM 201, om 201 | |
| V4-118 | P2 | Pass | coordinator 403; RM and om 409 CARE_START_NOT_READY canOverride true | |
| V4-119 | P2 | Pass | om 403; SA 200 + `service_user_status_changed`; reverted | |
| V4-120 | P2 | Pass | GET 200 (policy only); om 403 "Only a company-wide administrator…"; Admin 200 + `care_start_readiness_policy_updated` | |
| V4-121 | P2 | Blocked | needs a person with every required gate met (reviewed IA approved for care start, funding in force, card); a reviewable IA needs the whole assessment form (V3 scope). Permission itself shown in V4-117/118 (RM passes the guard) | |
| V4-122 | P2 | Pass | queue [], readiness 404 | |
| V4-123 | P2 | Pass | 400 "Key worker does not work in this person's branch…" ×2 | |
| V4-124 | P2 | Pass | om 403, Admin 403 (only Super Admin holds delete) | |
| V4-125 | P2 | Fail | delete 403 OK; Manager passes the review guard (holds the permission) | QA-V4-021, QA-V4-018 |
| V4-126 | P2 | Fail (expected) | 200, Merton key worker saved; cleared | QA-V4-006 (High) |
| V4-127 … V4-133 | P2 | Held | billing (batch 5) | |
| V4-134 | P2 | Fail (expected) | all 400 "Database error (P2023/P2010)" | RP-44 |
| V4-135 | P2 | Pass | identities as in section 2 (differences recorded) | QA-V4-021 |
| V4-136 | P2 | Fail (expected) | rerun after admin restart: all 6 record pages titled "Allfor Care Services Limited – CareAdmin" (/crm/:id, /edit, quote, quote service-user, invoice run, charge card edit) | RP-17 |
| V4-137 | P2 | Fail (partial) | rows present with causes; side-effect stage rows have no IP/UA | QA-V4-020 (Low) |
| V4-138 | P2 | Pass | own QA Admin with a Greenwich UserLocation: Transport person 200, /auth/me null | |
| V4-139 | P2 | Not run | needs an L4 coordinator role and automation (AI not set up) | |
| V4-140 | P2 | Fail (expected) | first Tab = "UI trace (10)", no skip link | QA-V4-023 |
| V4-141 | P2 | Pass | created, carried_over, overridden, status_changed; by serviceUserId also plan/dom-care rows | |
| V4-142 | P2 | Fail (expected) | old/new null | RP-50 |
| V4-143 | P2 | Not run | invoice run lifecycle — batch 5 | |
| V4-144 | P2 | Pass | removed crm.manage from my QA role → 403 with the same token; restored | |
| V4-145 | P2 | Fail (expected) | cancelled version has no status audit | RP-08, RP-50 |
| V4-146 | P2 | Not run | changes the shared care-start policy while other verifiers test it | |
| V4-147 | P2 | Fail (expected) | generic `enquiry_quote_updated`, no values | RP-50 |
| V4-148 | P2 | Not run | sets `enforceFrom:null` on the shared policy | |
| V4-149 | P2 | Not run | needs a failed side effect (outbox) | |
| V4-150 | P2 | Fail (expected) | hidden at 375 px; locked div without role | RP-17 |
| V4-151 | P2 | Pass | override lapsed → ASSESSMENT/FUNDING/CHARGE_CARD unmet, no override | |
| V4-152 | P2 | Pass | four "property … should not exist" | |
| V4-153 | P2 | Fail (expected) | A ENDED with no audit | QA-V4-010 (Medium) |
| V4-154 | P2 | Pass | Manager task "Convert QA-V4-ENQA2 … (ENQ-2026-0111)", due 9 Dec, /crm/<id>; DONE after conversion | |
| V4-155 | P2 | Not run | runs an organisation-wide job | |
| V4-156 | P2 | Not run | funding-type mapping per type, time | |
| V4-157 | P2 | Pass | SA and carer 403 "Portal access required" | |
| V4-158 | P2 | Not run | invoice runs — batch 5 | |
| V4-159 | P2 | Pass | WON refusal, activation refusal, bad gate: no audit rows, policy unchanged | |
| V4-160 | P2 | Pass | disabled → 401 "Invalid token"; re-enabled | |
| V4-161 | P2 | Fail (expected) | answer "Service Users › Add Service User…" | QA-V4-023 |
| V4-162 | P2 | Held | billing | |
| V4-163 | P2 | Not run | DDL trigger on the shared audit table would break other verifiers | |
| V4-164 | P2 | Fail (expected) | Ctrl+K "EQ-2026-0030" → "Nothing found. Try another word, or fewer words." | QA-V4-027 (Low) |
| V4-165 | P2 | Pass | name shown literally on the enquiry page and board; no dialog; preview JSON is data, PDF util escapes | |
| V4-166 | P2 | Not run | depends on billing cases | |
| V4-167 | P2 | Pass | 200 then 401; login after expiry 401 ("Invalid credentials", not the case text); deleted inspector's token 401 | |
| V4-168 | P2 | Pass | coordinator and om: GET 200 (employees.read), POST 403 (no employees.update; only Branch Admin and SA hold it) | |
| V4-169 | P2 | Fail | no server-refused button is shown (coordinator: none on person, enquiry, quote; om: Make active, Edit quote, Mark as won/lost, Send again, Record response, Cancel quote) — but the coordinator gets no reason anywhere ("A manager makes them active", "Read-only") | QA-V4-028 (Low) |
| V4-170 | P2 | Fail (REGRESSION) | 2 plaintext IA secure answers | QA-V4-008 (High) |
| V4-171 | P2 | Pass | 404, 404, no hit, no private link (search returns no people at all) | QA-V4-009 |
| V4-172 | P2 | Pass | DataAccessLog VIEW route `service_users.detail` + `service_user_profile_viewed` audit by om, IP + UA | |
| V4-173 | P2 | Pass | no credential fields on 4 routes (invoice run part: batch 5) | |
| V4-174 | P2 | Pass | `npx jest record-scope.routes.spec.ts`: 10/10, RP-40 pending list empty. Gaps it cannot see are proven live: V4-048–051, V4-055, V4-103, roles PATCH | |
| V4-175 | P2 | Pass | 50 rows, Greenwich only, no codes; fields include dateOfBirth, status, careType, fundingType, riskLevel (no NHS number) | |
| V4-176 | P3 | Pass | no mailbox connect/change/remove controls for om or coordinator; om's settings dialog: "You can change the rates and coverage of your own branches. Automation, screening, rules, copies and the all-branches rate apply to every branch and are changed by an administrator" | |
| V4-177 | P3 | Pass | Lost enquiry `c886c725-…`: coordinator sees no Reopen, om sees "Reopen enquiry" (board drag-to-Won not exercised) | |
| V4-179 | P3 | Blocked | the quote's Create service user page showed no "Approve funding" or client-pays reason control for om either, so the check does not discriminate; needs a version awaiting funding confirmation in the exact state the control appears | |
| V4-181 | P3 | Pass | coordinator: no Make active / Re-admit / Change status on SU-G2; om: Make active, and Change status offers "Active" only | |
| V4-178 | P3 | Pass | Accountant 403, CQC 403 | |
| V4-180 | P3 | Pass | manager@ quote on ENQ-R (branch Transport); om GET version → 404 "Resource not found" while the enquiry is visible; quotation list for om returns `[]` (mismatch logged in QA-V4-025) | QA-V4-025 |
| V4-182 … V4-186 | P3 | Held | billing | |
| V4-187 | P3 | Pass | CRM and person routes: 400 shape, no dotted paths. Billing routes: 403 for a branch user (RP-40 org scope first) | |
| V4-188 | P3 | Pass | the current navigation is an icon rail of single `<a>` links (Home, My tasks, Service users…) with no button inside; the classic collapsible sidebar the case describes is not rendered (only "Pin page menu open") | |
| V4-189 | P3 | Fail (expected) | /in-progress link, visual SOON | RP-36 |
| V4-190 | P3 | Pass | user with an employee's email, no UserLocation → [Greenwich]; SUG 200, SUX 404 | |
| V4-191 | P3 | Fail (expected) | full reload, no aria-current | QA-V4-023 |
| V4-192 | P3 | Pass | Mark as won by keyboard → dialog; close "X" named "Close", 32×32; Esc returns focus to "Mark as won" (Change status › Cancel part not run) | |
| V4-193 | P3 | Fail | object → "[object Object]"; commissioning [] accepted | QA-V4-012 (Medium) |
| V4-194 | P3 | Not run | long-toast timing | |
| V4-195 | P3 | Fail | 11 MB → 500 | QA-V4-013 (Low) |
| V4-196 | P3 | Fail (expected) | codes in source; read-only Personal Details stuck "Loading…" | QA-V4-024 |
| V4-197 | P3 | Not run | needs L1-M5-002 private payer (batch 5) | |
| V4-198 | P3 | Fail | rows read "Care Start Readiness Overridden — Care start allowed before readiness checks were met (…)" with the person name; but the search box is placeholder-only ("Search action, module, description…"), the Module and Event type comboboxes have no accessible name, and searching a person's name finds nothing | QA-V4-026 (Low) |
| V4-199 | P3 | Pass | enquiry → `/service-users/39b6a83e-…/view`; person → `/crm/8978855a-…` | |
| V4-202 | P3 | Fail (expected) | converted person's Referral & Quotes tab: "No referral recorded" / "No quotations" while the Origin link points to the enquiry | RP-01 |
| V4-206 | P3 | Pass | All: both Greenwich (SU-G2) and Transport (SUX) people; note "Branch: use the branch picker at the top of the page." (Greenwich-only filter not toggled) | |
| V4-200 | P3 | Pass | 2001 → 400; 2000 (emoji, \n, \r\n) → 201; stored reason identical except trailing space trimmed | |
| V4-201 | P3 | Not run | funding concurrency — batch 5 | |
| V4-203 | P3 | Pass | Greenwich rate 25 → 27.5 saved with the screen payload; Transport and all-branches unchanged (auto-pricing use not tested: AI not set up) | |
| V4-204 | P3 | Fail (expected) | DELETE and UPDATE allowed | RP-51 |
| V4-205 | P3 | Fail | search opens, results, Clear works; field 222 px of 375 | QA-V4-023 (Low) |
| V4-207 | P3 | Fail (expected) | sky-600 heading 4.10:1 | QA-V4-023 |
| V4-208 | P3 | Pass (partial) | carried-over lines approvedById = converting Manager; hand-approved part is batch 5 | |
| V4-209 | P3 | Pass | codes present: ENQUIRY_WON_NEEDS_CONVERSION, ENQUIRY_LOST_REOPEN, CONVERSION_NEEDS_AGREEMENT, CARE_START_NOT_READY (+readiness, canOverride), DUPLICATE_SERVICE_USER (+matches, otherBranchMatches), STATUS_CHANGE_SEPARATE. Others not triggered | |
| V4-210 | P3 | Not run | runs the shared job three times | |
| V4-211 | P3 | Not run | changes the organisation date format for everyone | |
| V4-212 | P3 | Not run | care-start settings page (shared policy) | |
| V4-213 | P3 | Not run | needs a faked server clock | |
| V4-214 | P3 | Fail (expected) | placeholder header / full tab strip | RP-54 |
| V4-215 | P3 | Blocked | an Independent reviewer cannot be a staff account (`PUT /users/:id/roles` → 400 "A staff account cannot be made an independent reviewer…"); reviewer accounts are created per survey and set their own password from an email | |
| V4-216 | P3 | Pass | CQC with no branch: list empty, 404, audit 200 (all rows); Privacy Officer 403 / 403 / 200 | QA-V4-007 |

## 6. Conflicts resolved

- **C1 (reopen success status):** side A is right: `POST /crm/enquiries/:id/reopen` answers **201 "Enquiry reopened"** (live, V4-110). The controller route has no `@HttpCode`, so Nest returns 201 for POST; L4-M1-003 / L2-M1-010 expecting 200 are wrong.
- **Setup role mismatches (00-shared-setup §2–3):** settled from `identity.RolePermission` — see section 2. rm.greenwich is Branch Admin (no CRM, no care start); coordinator@ is Care Coordinator with `crm.read` only; Manager and Registered Manager hold IA review; Master Staff Allocation holds `billing.scope.organisation`.

## 7. Test data created (all in careadmin_qa)

- **Users** (local dev seed password, not recorded): qa.v4.mgr-none (Manager, no branch), qa.v4.mgr-multi (Manager, Greenwich + Transport), qa.v4.rm-g (Registered Manager), qa.v4.acc-g (Accountant), qa.v4.cqc-g (CQC Inspector), qa.v4.po (Privacy Officer), qa.v4.read-g (QA-V4- SU read only), qa.v4.crmonly-g (QA-V4- CRM manage only), qa.v4.crmonly-l1 (QA-V4- CRM only), qa.v4.port-adm-g (QA-V4- portal), qa.v4.ba-g2 (Branch Admin), qa.v4.adm-g (Admin, Greenwich UserLocation), qa.v4.indrev (no role: reviewer role refused), user `1db12349-…` with email reverify1-test.kofi@example.test, last name QA-V4-EMPMATCH (Manager, no UserLocation) — all Greenwich unless stated.
- **Roles:** QA-V4- CRM manage only `7cc0f715-…`, QA-V4- SU read only `54ac4e8f-…`, QA-V4- portal `b36f40e7-…`, QA-V4- CRM only `6e580be2-…`, QA-V4- BA made `273ad373-…` (created by the Branch Admin probe).
- **People (QA-V4-…):** SUG `20d90c70-dac8-4c93-bd0d-6b40b292c8ff` (Active, override OV-G `37509192-…` now lapsed, key-safe, contact, DOM Care and legacy IA codes, photo, document `69e8cae0-…`, IA `62939055-…` with door code and attachment, plan `31875abc-…`, portal account qa.v4.portal-g@example.test), SUG2 `e0f4609b-…`, SUG3 `b8187de0-…` (Active by override), SUG4 `1674851a-…`, SUDEL `46d7c3ce-…`, SUX `9f5ff2d3-ba97-40a6-9610-0b835d35776b` (Transport, same enrichment; IA `85588dc3-…`, attachment `72aca1a0-…`, plan `cf13e70a-…`, contact `8123bdeb-…`, document `5e709ff8-…`), SUX2 `eb1d6edf-…` (Transport, Active by override OV-X `ccc22117-…`; plan `8805dcb0-…` SUSPENDED with 5 generated visits), V033a — not created, V085 `e1e1850d-…`, duplicate `636b08aa-…`; converted people ENQA3 `c4b0de85-…`, ENQA4 `39b6a83e-…`, ENQA5 `2888cbac-…` (Active; plans `462718eb-…` ENDED, `e776dda4-…` ACTIVE), ENQA6 `47e5b766-…`, ENQA2 `7dd133df-…`, ENQGC `3a6fd1ab-…`.
- **Enquiries (QA-V4-…):** ENQG `d358ee6c-…`, ENQX `24d0d26e-…`, ENQA1–ENQA6, ENQL `01978f57-…` (Lost), ENQXC `0fa2f55f-…`, ENQGC `c888b459-…`, ENQGM `d7030fed-…`, MARKUP `b94cda51-…`, V144a `4c8230be-…`, "[object Object] X" `663ebbf6-…`. Quotes: EQ-2026-0030, -0031 and the versions in `scratch/V4/ids.json`.
- **Referral inbox:** webhook mailboxes QA-V4-MBU `bd023d73-…` (no default branch) and QA-V4-MBGD `c468e230-…` (default Greenwich); emails EM-G `7acb83c4-…`, EM-X `759440f2-…`, EM-U `d1a6e043-…`, EM-GD `5986c9f1-…`. Note: each test referral reported "a copy was sent to suzettethomas@allforcare.co.uk" (the organisation's `copyRepliesTo`); the QA API has no SMTP settings, so mail is in log mode, but this real address in the QA referral settings is worth removing.
- **Temporary inspectors:** qa-v4-ti (deleted by the test), qa-v4-ti2 (expired).
- All ids: `coordination/qa/scratch/V4/ids.json`.
