# V2 work log: Conversion and care-start readiness (M3)

- **Date:** 7 Dec 2026 (run 11:07–12:00 London; API timestamps in UTC 06:05–07:00)
- **Verifier:** V2 (QA data prefix `QA-V2-`)
- **Environment:** API http://localhost:3600 (no route prefix), admin http://localhost:5190, DB `careadmin_qa` (server time zone Asia/Karachi; timestamp columns hold UTC)
- **Code:** main `3e6e0523` (`wt/qa-api`, `wt/qa-admin`), read only. No application code was changed.
- **Case file:** `coordination/qa/consolidated/V2-conversion-readiness.md` (92 cases)
- **Scripts, raw output and screenshots:** `coordination/qa/scratch/V2/` (API: `rA*.mjs`, `rC.mjs`, `rR*.mjs`, `rP.mjs`, `rS.mjs`, `rG*.mjs`, `rO*.mjs`, `rAg.mjs`; UI: `ui1.mjs`, `ui2.mjs`, `ui3.mjs` with headless Chromium at 1440×1000, Europe/London; outputs `*.out`; screenshots `ui-*.png`)
- **What was run:** all 92 cases, through the API, the database (SELECT checks, plus the injections the cases ask for, on QA-V2 rows only) and the admin UI.
- **What was not run, or was run only in part:**
  - V2-053 (c) visit-plan activation and (d) Add Service User as Active: read from the code, not run live.
  - V2-067: the near-midnight BST case can't be reproduced on a GMT test clock, so it was confirmed from the code.
  - V2-042: what happens the day after funding ends can't be seen on the test clock.
  - V2-060: the "run before due" probe was inconclusive.
  - Each partial run is described on its case line.
- **Shared settings changed (Settings › Care start readiness).** Each change was put back straight away and checked with GET afterwards.

| Time (UTC) | Case | Change | Restored to | Restored at |
|---|---|---|---|---|
| 06:23:41.083 | V2-009 | overrideReasonMinLength 20 → 30 | 20 | 06:23:41.229 |
| 06:41:35.0 | V2-076 step 7 | enforceFrom 2026-12-07 → "2026-02-30" (accepted by the defect) | 2026-12-07 | 06:41:35.378 |
| 06:41:35.5 | V2-081 | CARE_PLAN WARN → BLOCK → OFF | WARN | 06:41:36.052 |
| 06:41:36.174 / 06:41:45.617 | V2-037 (two runs) | enforceFrom → 2099-01-01 | 2026-12-07 | 06:41:36.315 / 06:41:45.745 |
| 06:56:59.507 | V2-053 | overrideReasonMinLength 20 → 30 | 20 | 06:57:25.251 |

  Final policy, unchanged from the start: gates ASSESSMENT/FUNDING/CHARGE_CARD BLOCK and CARE_PLAN/AGREEMENT WARN, overrideReasonMinLength 20, overrideValidDays 28, enforceFrom 2026-12-07.
- **Incident to tell the other verifiers about (now fixed).**
  - At about 06:45 UTC I created charge card `48b68ce7` ("QA-V2-Council card", QA-V2-CC-LIVE) and sent no `assignmentLevel`. The API silently made it an **organisation default**, and it took over from "Private Client — Premium" as the general card. Readiness for a person with no card of their own showed "QA-V2-Council card (organisation default)".
  - I moved it to `assignmentLevel FUNDER` (QA-V2-Council) about two minutes later and checked that the organisation defaults are again only the two seeded cards.
  - Charge-card readiness or pricing that another verifier read in that window may have named this card. The defect is logged as QA-V2-012.
- **Other notes.**
  - The login rate limit (429) hit once. Tokens were cached in `scratch/V2/.tokens.json` during the run; that file was deleted at the end.
  - `GET /service-user-lookups/statuses` answers 200 with a Prisma query spec (`{"spec":{"action":"findMany",…}}`) instead of the statuses. I used the DB for the status ids. This is outside M3, so it is noted here and not raised as a finding.
  - A mistake in my helper created one extra ready person, "QA-V2-039,041 Private" (`6ec14d5a`). It is harmless and is listed under test data.

## Summary

| | Pass | Fail | Blocked | Not run | Total |
|---|---|---|---|---|---|
| **All** | 54 | 38 | 0 | 0 | 92 |
| P1 | 30 | 14 | 0 | 0 | 44 |
| P2 | 21 | 20 | 0 | 0 | 41 |
| P3 | 3 | 4 | 0 | 0 | 7 |
| Known: regression (fixed) | 52 | **3** | 0 | 0 | 55 |
| Known: open (expected to fail) | 1 | 35 | 0 | 0 | 36 |
| Known: none | 1 | 0 | 0 | 0 | 1 |

- **Failed regression-tagged cases:**
  - V2-003, RP-11, raised as QA-V2-006: concurrent conversions answer 400 "Database error".
  - V2-006, RP-11, raised as QA-V2-007: idempotent replays return a stale body.
  - V2-062, RP-12, in QA-V2-005: a date of birth with a time offset escapes the duplicate check.
- **Expected-to-fail case that passed:** V2-092. The active module tab already carries `aria-current="page"`.
- **Findings:** 23 (QA-V2-001 … QA-V2-023). By severity: High 10 (one marked REGRESSION, QA-V2-006), Medium 7, Low 6.
- **Expected-to-fail cases that failed as already recorded:** linked to the existing ids rather than logged again. They are V2-029 (JRY-24), V2-042 (RP-12), V2-047 (RP-50), V2-067 (RP-48), V2-072 (RP-19), V2-085 (R4-01/JRY-164) and V2-089 (RP-54).

## Findings

Findings are ordered by severity. Each finding gives its cases and the evidence file in `scratch/V2/`.

### QA-V2-006: REGRESSION. Concurrent conversions of one enquiry answer 400 "Database error" (P2028)
- Severity: High (REGRESSION of RP-11) | Cases: V2-003 | Links: RP-11
- What happens:
  - 8 concurrent `POST /crm/enquiries/:id/convert {quotationVersionId, activate:false}` with no key (QA-V2-003, enquiry `ea531a4a…`) gave 6 × 201 with the same serviceUserId `771dbd9c`. Exactly one had created:true. The other 2 got **400 `{"message":"Database error"}`**.
  - A rerun (QA-V2-003b) gave 4 × 201 and **4 × 400 `errors:["Database error (P2028)"]`**.
  - Data integrity held: 1 person, 1 carry-over row, 1 side effect.
- What should happen: every call returns success with the same person (case V2-003; RP-11 acceptance). A request that waits on the lock should wait, or get a clear 409 "conversion in progress".
- Reproduce:
  1. Build an accepted private quote with a client payer.
  2. Fire 8 identical convert calls at once (`rC.mjs 003` or `t9.mjs`).
  3. Read the status codes and `errors`.
- Root cause:
  - `src/crm/crm.service.ts:1256` opens `this.prisma.$transaction(async tx => …)` with the default interactive-transaction limits (maxWait 2 s, timeout 5 s).
  - `lockInScope` (`:260-262`) takes `SELECT … FOR UPDATE` on the enquiry, so the calls queue behind each other, and each conversion takes about 0.5–1 s.
  - Requests at the back of the queue exceed the Prisma transaction timeout and fail with P2028.
  - `src/common/filters/http-exception.filter.ts:191-195` maps any unmapped Prisma code to 400 "Database error".
- Recommended fix:
  - Give the conversion family of transactions (convert, initial-assessment, pre-admission, activate-service-user, quote service-user) explicit `maxWait` and `timeout` values. Hold them in one place and size them for the lock queue.
  - Serialise on an advisory lock taken before the interactive transaction starts, so that waiting does not count against the transaction timeout.
  - Map P2028 and lock timeouts to 409 `CONVERSION_IN_PROGRESS` with "Try again", never 400.
  - Add an e2e race test with 8 parallel calls.
- Evidence: `rC.out` (V2-003), output of `t9.mjs` in this log.

### QA-V2-001: Strings sent for booleans are treated as true (activation attempted, duplicate person, agreement wiped)
- Severity: High | Cases: V2-008, V2-025, V2-078 | Links: New (same root as L2-M8-003 / V4-085)
- What happens:
  - `convert {"commissioning":{"reference":"CP-QA-4"},"activate":"false"}` → 409 CARE_START_NOT_READY "Cannot convert this enquiry and make QA-V2-008 Council active yet…". Activation was attempted. With an override reason it would have made the person Active.
  - `convert {"createCarePackage":"false"}` → 201 with carePackage.created:true (plan `74f4955d`).
  - `POST /service-users {…, "confirmDuplicate":"false"}` with a duplicate name and DOB → 201, so a duplicate person was created (`47622908`).
  - `PUT /service-users/:id/care-agreement {"clear":"false"}` → 200 "Care agreement cleared" (person `f31ab9b9`).
- What should happen: 400 "`<field>` must be a boolean value" (case V2-008, V2-025, V2-078).
- Reproduce: send each body above as om.greenwich (`rA2.mjs`, `rP.mjs 025`, `rAg.mjs`).
- Root cause:
  - `src/main.ts:84-88`: the global ValidationPipe uses `transformOptions.enableImplicitConversion: true`.
  - class-transformer converts the string `"false"` to `true` before `@IsBoolean()` runs (`src/crm/dto/convert-enquiry.dto.ts:58-68`, `src/service-users/dto/create-service-user.dto.ts:230-233`, `src/care-start-readiness/dto/care-start-readiness.dto.ts:48-52`).
- Recommended fix:
  - Turn off implicit conversion for booleans across the platform. Either disable `enableImplicitConversion` and add explicit `@Type`/`@Transform` decorators for query-string numbers, or add a shared strict boolean transform that accepts only `true`/`false` JSON booleans (and `"true"`/`"false"` only on query DTOs, mapped correctly).
  - Add a DTO meta-test that fails when an `@IsBoolean` field accepts a string.
  - No business override is needed. This is input validation.
- Evidence: `rA2.out`, `rP.out`, `rAg` output in this log.

### QA-V2-005: Duplicate service users: conversion, concurrent create and an offset date of birth all bypass the check
- Severity: High (includes the regression-tagged V2-062) | Cases: V2-027, V2-035, V2-062 | Links: New (RP-11/RP-12 area)
- What happens:
  - V2-027: Discharged "QA-V2-Dorothy Clarke" 1938-04-02 already exists (`7b044453`). Converting a referral with the same name and DOB → 201, and a second person `f72163ef` is created.
  - V2-035: two concurrent `POST /service-users` for "QA-V2-Dup L4M3" 1941-03-03 → both 201, giving `5fb068fd` and `f77ba790`.
  - V2-062 step 3: DOB `"1938-04-02T00:00:00+01:00"` → 201, a new person `3ccf88fd`.
  - Steps 1, 2 and 4 of V2-062 correctly returned 409 DUPLICATE_SERVICE_USER.
- What should happen: 409 `DUPLICATE_SERVICE_USER` listing the match, with a link / re-admit route on conversion. Exactly one create in a race. The same calendar day matches (cases V2-027, V2-035, V2-062).
- Reproduce: `rA4.mjs 027`, `rC.mjs 035`, `rP.mjs 062`.
- Root cause:
  - `src/service-users/service-users.service.ts:835` runs the duplicate check before and outside the create transaction, with no lock and no unique key.
  - `:1440-1484` compares `dateOfBirth.toISOString().slice(0,10)`, so the UTC day of an offset timestamp becomes 1938-04-01.
  - `src/crm/crm.service.ts:1040-1096` (`createServiceUserFromEnquiry`) never calls the check.
- Recommended fix:
  - Store the date of birth as a calendar date, parsed in the organisation's time zone.
  - Add a normalised identity key (lower-cased trimmed name plus DOB, scoped to the organisation) and run the check inside the create transaction under an advisory lock on that key.
  - Call the same check from conversion. On a match return 409 with the matches and the actions "Link to existing" / "Re-admit".
  - Allow a deliberate duplicate only with `confirmDuplicate:true` plus a reason, recorded in the audit.
  - Make the check configurable in Settings (warn or block) with a Manager-and-above override and a reason, per the standing rule.
- Evidence: `rA4b.out`, `rC.out`, `rP.out`.

### QA-V2-010: Date of death: impossible values are accepted, and a death recorded in error cannot be corrected
- Severity: High | Cases: V2-019, V2-022 | Links: New
- What happens:
  - V2-022, person DOB 1940-05-01:
    - Reference value `"yesterday"` → 200, stored as text, status stays PRE_ADMISSION (silently not recorded).
    - `"2027-06-01"` → 200, DECEASED with a future date.
    - `"1939-01-01"` → 200, DECEASED before birth.
  - V2-019 (`97c11ce5`, Deceased): every route the messages point to refuses, and the record stays DECEASED:
    1. Clear references → 400 "…choose their correct status in the same save."
    2. Clear plus statusId → 400 STATUS_CHANGE_SEPARATE.
    3. Status route → 400 "…clear the date of death in Personal Details in the same save."
    4. Readmit → 409 "…correct it in Personal Details."
- What should happen:
  - 400 for an unparseable, future or before-birth date of death.
  - One audited correction route ("Death recorded in error") with a reason, restoring the previous status.
- Reproduce: `rP.mjs 019,022`.
- Root cause:
  - `src/service-users/service-user-date-of-death.util.ts:32-42` returns null for unparseable text, which the caller treats as "no death", and checks neither future dates nor dates before birth.
  - `src/service-users/service-users.service.ts:978-986` requires a status in the same save, while `:1031-1040` refuses any status in the details save (RP-60). `:1304-1327` and `:1397-1404` point back to Personal Details. The three rules form a loop.
- Recommended fix:
  - Validate the date of death (a real date, not in the future, not before the date of birth) in a DTO validator.
  - Add `POST /service-users/:id/correct-death {reason, restoreStatusId}`. It needs `service_users.status.update`, the reason length comes from settings, and it clears the date of death and restores the status in one transaction with an audit `service_user_death_corrected`.
  - Make the route configurable (which roles may use it), with a Manager-and-above override and a reason.
- Evidence: `rP.out`.

### QA-V2-011: A future `enforceFrom` is accepted and turns every rota blocker into a warning
- Severity: High | Cases: V2-037 | Links: New (RP-12 area)
- What happens:
  - `PUT /settings/care-start-readiness {"enforceFrom":"2099-01-01"}` → 200.
  - Person F (`71edf117`, Active, care start 14 Dec, ASSESSMENT unmet, override revoked) changed from `establishedBeforePolicy:false` to `true`.
  - `rosterCheck` then reports F's unmet gates as warnings, not blockers. So any person can be rostered unfunded or unassessed.
  - The change was restored within 0.2 s.
- What should happen: a future policy start date is refused with 400 "cannot be in the future" (case V2-037).
- Reproduce: `rS.mjs 037` (it restores the policy itself).
- Root cause:
  - `src/care-start-readiness/care-start-readiness.policy.ts:111-114` checks only the format.
  - `care-start-readiness.service.ts:289-291` derives `establishedBeforePolicy` from `serviceStartDate < enforceFrom`.
  - `:474-479` downgrades blockers for those people.
- Recommended fix:
  - Refuse an `enforceFrom` after today (organisation time zone) and, as part of QA-V2-003, any date that is not a real calendar date.
  - Record "grandfathered" status per person at the moment the policy first applied (a column set once), rather than recomputing it from a mutable setting.
  - Audit policy changes with before and after values (this already exists) and require a Manager-and-above reason for changing `enforceFrom`.
- Evidence: `rS.mjs` output in this log.

### QA-V2-012: A charge card created without an assignment level silently becomes an organisation default and replaces the general card
- Severity: High | Cases: found while setting up V2-039/V2-043 | Links: New (RP-62 area)
- What happens:
  - `POST /billing/charge-cards {name:"QA-V2-Council card", code:"QA-V2-CC-LIVE", status:"ACTIVE", effectiveFrom:"2026-12-07", currency:"GBP"}` (no assignmentLevel) → 201.
  - The card was stored as `ORGANISATION_DEFAULT`, and readiness for an unrelated person immediately said "only the general card "QA-V2-Council card" (organisation default) would apply" instead of "Private Client — Premium".
  - There was no warning or confirmation. Fixed on my own card within about 2 minutes (see the incident note in the header).
- What should happen:
  - `assignmentLevel` is required.
  - Creating or replacing an organisation default is an explicit, confirmed action with a reason, limited to Manager-and-above.
- Reproduce: as SA, POST a card without `assignmentLevel`, then `GET /service-users/<private person without a card>/care-start-readiness` and read CHARGE_CARD. Clean up straight afterwards.
- Root cause: `src/billing/billing-cards.service.ts:93, 124, 299, 1341, 1790` use `dto.assignmentLevel ?? 'ORGANISATION_DEFAULT'`, and the DTO marks the field optional (`src/billing/dto/billing-cards.dto.ts:521-524`).
- Recommended fix:
  - Make `assignmentLevel` required in the DTO, with no service default.
  - Changing the organisation default goes through a dedicated action. It needs `billing.scope.organisation` plus a Manager-and-above role, a reason and an audit entry, and it is configurable in Settings › Billing (who may change it). Pricing the organisation should never change as a side effect of creating a card.
- Evidence: `rG1.out`, output of `t17.mjs` in this log.

### QA-V2-013: Starting or reopening an initial assessment withdraws care-start approval for a person already receiving care
- Severity: High | Cases: V2-044, V2-082 | Links: New (RP-12/RP-16 area)
- What happens:
  - V2-044: READY1 (`bfd9a7c1`, Active, plan `7143b88e` active, IA reviewed and approved).
    - `POST …/initial-assessments {}` → a new DRAFT, and ASSESSMENT becomes not met.
    - `generate-schedule` 14–20 Dec → 409 CARE_START_NOT_READY "Visits cannot be put on the rota for this person yet…".
  - V2-082: reopening the reviewed IA (`PATCH …/status {IN_PROGRESS}`) on READY3 (`dbb56b6c`) also refuses the rota. The card shows no warning that care is running without a reviewed assessment.
- What should happen: a reassessment in progress keeps the approval behind care already running and shows a "reassessment in progress" warning (cases V2-044, V2-082).
- Reproduce: `rG.mjs 044`, `rG2.mjs 082`.
- Root cause: `src/care-start-readiness/care-start-readiness.service.ts:189-194` takes the most recently updated non-archived IA for the ASSESSMENT gate. `rosterCheck` (`:455-485`) applies it to Active people.
- Recommended fix:
  - For people already Active, the ASSESSMENT gate should read the latest REVIEWED and approved IA. A newer draft or a reopened IA is a warning ("reassessment in progress since …") on the card and in `rosterWarnings`.
  - Whether a reopened IA should hold the rota is a setting (default: warn), with a Manager-and-above override and a reason.
- Evidence: `rG2.out`, `rG2b.out`.

### QA-V2-014: Manual retry ignores a live lease, so concurrent retries create duplicate draft assessments
- Severity: High | Cases: V2-024 | Links: New (RP-13 area)
- What happens:
  - Side effect `2f0358b8` (INITIAL_ASSESSMENT_DRAFT, person `47d684fa`) was re-injected with a live lease (`nextAttemptAt` now + 9 min) and the open IAs were archived.
  - Each round fired 5 concurrent `POST /crm/enquiries/:id/side-effects/:id/retry`.
  - All answered 201, and the open IA drafts after rounds 0–4 were **2, 2, 3, 2, 4**.
- What should happen: exactly one draft per round. A retry respects a live lease (409 "already running") (case V2-024).
- Reproduce: `rO.mjs 024`.
- Root cause:
  - `src/crm/conversion-side-effects.service.ts:86-97`: `retry` sets `nextAttemptAt = now` unconditionally (no lease check), so each concurrent retry re-opens the claim.
  - `execute` (`:179-187`) checks for an existing IA and then creates one, with no lock or unique constraint.
- Recommended fix:
  - In `retry`, update only when `status = FAILED` or (`PENDING` and the lease has expired), and return 409 when the claim is live.
  - Make `execute` idempotent with a per-person advisory lock (or a partial unique index on one open onboarding IA per person) and create the draft in the same transaction that marks the side effect DONE.
- Evidence: `rO.out`.

### QA-V2-015: "Find anything" never returns service users
- Severity: High | Cases: V2-090 | Links: New (worse than the RP-16 note in the case)
- What happens:
  - `GET /search?q=QA-V2-READY1` (Active person) and `q=Aisha` (seeded "Aisha Mohammed"), as Super Admin and as om.greenwich, return only enquiry hits or `[]`.
  - `GET /service-users?search=Aisha` finds her.
  - In the UI, Ctrl+K and typing a person's name gives no person result (`ui-090-search.png`).
- What should happen: the person appears and opens their Overview (`/view`), with the status shown as "Pre-admission".
- Reproduce: `t19.mjs`.
- Root cause:
  - The service-user source in `src/search/search.service.ts:79-91` rejects. `search()` (`:268-272`) swallows the rejection with `Promise.allSettled` and only logs `Search in Service users failed: …`, so the exact error is in the API log, which the QA seat can't read.
  - The source calls `ServiceUsersService.list({ search, limit, page } as never, actor)` through `moduleRef` and maps the result with `rowsOf`.
  - Separately, the hit links to `/profile` and shows `r.status?.toLowerCase()` (an object, so even fixed it renders badly).
- Recommended fix:
  - Fix the service-user source against the real `list` contract and pass a typed query with the same defaults as the list page (including all statuses).
  - Make source failures visible: return a `partial:true` flag the UI can show, and alert on repeated failures.
  - Link people to `/service-users/:id/view` and show the status display name.
  - Add an integration test that a seeded person is found.
- Evidence: output of `t19.mjs` in this log, `ui1.out`.

### QA-V2-007: Idempotency: replays return a stale body, a changed body is not detected, and keyless re-runs duplicate events and audit
- Severity: High (regression-tagged V2-006 failed) | Cases: V2-006, V2-086, V2-047 | Links: RP-11, RP-50
- What happens:
  - V2-006: 8 concurrent converts with one key → all 201 with the same person. There is 1 request row, 1 event and 1 enquiry_converted, so integrity holds.
  - But the 7 replays return the in-transaction snapshot: sideEffects PENDING and `carePackage {visitPlanId:null, created:false}`. The first response says DONE with plan `8ca7a70d`, so a retried client is told the care package was not made.
  - V2-086: the same key with a changed body `{activate:true, overrideReason}` → 201 replay `activated:false`, with no signal that the body differed.
  - V2-047: after six keyless re-runs there are 6 "Converted to service user" events and 6 enquiry_converted audit rows (1 carry-over audit).
- What should happen:
  - Identical replays return the final stored response.
  - A different body under the same key → 422.
  - A re-run of an already converted enquiry writes no new event or audit (or a single "re-run, nothing changed" note).
- Reproduce: `rC.mjs 006,086,003` and `t10.mjs`.
- Root cause:
  - `src/crm/crm.service.ts:271-306` (`idempotent`) stores `work()`'s result inside the transaction, before `enquiry-conversion.service.ts` adds the post-commit side-effect state, and does not store or compare a body hash.
  - `:1342-1394` writes the event, stage transition and audit on every run, even when the enquiry is already WON and linked.
  - `quotations.controller.ts:484-506` takes no key.
- Recommended fix:
  - Store a request hash with the key and answer 422 on a mismatch.
  - Re-read side-effect state when replaying (or store the final response after the post-commit step).
  - Short-circuit a re-run when the enquiry is already WON and linked with the same agreement: return the current state with no new event or audit.
  - Require an Idempotency-Key on every person-making endpoint, including the quote route.
- Evidence: `rC.out`, output of `t10.mjs` in this log.

### QA-V2-003: Impossible and unbounded dates are accepted (rolled over or stored as given)
- Severity: Medium | Cases: V2-046, V2-058, V2-072, V2-076, V2-078 | Links: New (V2-072 also RP-19 open follow-up)
- What happens:
  - Commissioning `confirmedOn` "2026-02-30" → stored 2026-03-02.
  - Readmit `serviceStartDate` "2027-02-29" → stored 2027-03-01.
  - Policy `enforceFrom` "2026-02-30" → stored literally.
  - Conversion `serviceStartDate` 2025-01-01 and 2099-01-01 → accepted. Readiness was evaluated on 1 Jan 2099.
  - Commissioning and agreement dates of tomorrow are accepted because of the "+24 h" tolerance.
  - Agreement signed 1900-01-01 → accepted.
- What should happen:
  - 400 for dates that are not real calendar dates.
  - Dates are judged as London calendar days: tomorrow is in the future.
  - Configurable bounds on how far back or ahead a start date may be, with a Manager override and a reason.
- Reproduce: `rA2.mjs` (V2-046, V2-072), `rR.mjs 058`, `rS.mjs 076`, `rAg.mjs`.
- Root cause:
  - `@IsDateString()` is non-strict, and `new Date()` rolls the date over (e.g. `src/crm/dto/convert-enquiry.dto.ts:28-31, 53-56`; `update-service-user-status.dto.ts:42-53`).
  - `Date.now() + 86_400_000` tolerance in `crm.service.ts:1289` and `care-start-readiness.service.ts:502`.
  - `care-start-readiness.policy.ts:111-114` uses `Date.parse`, which accepts 2026-02-30.
- Recommended fix:
  - Add one shared `IsCalendarDate` validator (strict YYYY-MM-DD, round-trip check) and one "today in the organisation time zone" helper for every future-date check.
  - Add configurable windows in Settings (service start up to N days back and M days ahead; agreement not before the referral date) with a Manager-and-above override and a reason.
- Evidence: `rA2.out`, `rR2.out`, `rS.out`.

### QA-V2-004: Converting an enquiry whose linked person was deleted dead-ends, and "Start initial assessment" reports success on the deleted record
- Severity: Medium | Cases: V2-068 | Links: New
- What happens:
  - The enquiry had a pre-admission person `b2c6dab7`, which was deleted (`DELETE /service-users/:id` → 200).
  - `convert` → 404 "Service user not found".
  - `POST …/initial-assessment` → **201 "Enquiry already has a service user"** with the deleted person's id and `sideEffects []`.
- What should happen: a clear 409 "The linked person was deleted; restore them or unlink the enquiry", with routes to do either, and no success response pointing at a deleted record.
- Reproduce: `rA3.mjs` (V2-068 block).
- Root cause:
  - Deleting the person leaves `Enquiry.convertedServiceUserId` pointing at a soft-deleted row (the partial unique index ignores only deleted enquiries).
  - `crm.service.ts:1313-1314` → `lockServiceUser` 404 (`care-start-readiness.service.ts:321-330`).
  - `crm.service.ts:1613` returns the link without checking `deletedAt`.
- Recommended fix:
  - When a person is deleted, clear or flag the enquiry link in the same transaction, with an event.
  - All person-making enquiry routes check that the linked person is live and answer 409 `LINKED_PERSON_DELETED` with "Restore" and "Unlink" actions (Manager-and-above, with a reason and audit).
- Evidence: `rA3.out`.

### QA-V2-016: Convert dialog guidance gaps: no branch link, a silent 3-character rule, and no fix links when refused
- Severity: Medium | Cases: V2-045, V2-048, V2-050 | Links: New (V2-050 title also R4-04)
- What happens:
  - V2-045: "Set the branch on the enquiry before converting." is plain text with no link (Convert is correctly disabled).
  - V2-048: "AB" disables Convert with no rule shown, and "ABC" enables it.
  - V2-050: "Not ready to make QA-V2-050 active" lists the checks with **no fix links**. The input is kept on Close (good). The title uses the first name only (R4-04).
- What should happen:
  - The branch message links to `/crm/:id/edit`.
  - The minimum length is stated ("At least 3 characters").
  - The refused-conversion dialog explains that the fixes are done after converting, or offers "Convert without activating".
- Reproduce: `ui2.mjs 045,048,050` as admin.
- Root cause: `admin/src/features/crm/components/ConvertEnquiryDialog.tsx`:
  - `:71` length rule with no hint;
  - `:175-193` field without a description;
  - `:207-211` plain paragraph;
  - `:224-231` passes `serviceUserId={enquiry.convertedServiceUserId ?? undefined}`, which is undefined before conversion, so `CareStartGateList` renders no links;
  - `action={`make ${enquiry.firstName} active`}` gives the first name only.
- Recommended fix:
  - Add an action link to edit the branch.
  - Read the reference minimum length from one shared constant used by both the API and the UI, and state it as helper text.
  - In the refusal, show "These are fixed on the person's record after converting. Convert now and keep them in onboarding", with a one-click "Convert without activating".
  - Use the full name.
- Evidence: `ui-045-nobranch.png`, `ui-048-ab.png`, `ui-050-blocked.png`, `ui2.out`.

### QA-V2-017: The override reason length ignores the policy in the Convert dialog (and, by code, visit-plan activation and Add Service User)
- Severity: Medium | Cases: V2-053 | Links: New
- What happens: with the policy at 30, the record's Make active shows "0/30 characters minimum". The Convert dialog shows "0/20 characters minimum" and enables "Override and make … active" at 20 characters, which the server then refuses.
- What should happen: N = the policy value everywhere, and the button enables only at N.
- Reproduce: `ui3.mjs` (it changes the policy to 30 and restores it).
- Root cause:
  - `CareStartBlockedDialog.tsx:18` defaults `minReasonLength` to 20.
  - `ConvertEnquiryDialog.tsx:224-231`, `ServiceUserVisitPlanTab.tsx:1922-1930` and `AddServiceUserPage.tsx:947-953` pass no `minReasonLength`. Only `CareStartReadinessCard.tsx:184` passes the policy value.
- Recommended fix:
  - `CareStartBlockedDialog` reads the policy itself (`GET /settings/care-start-readiness`, cached) or receives `overrideReasonMinLength` from the 409 body. The server should include it in every CARE_START_NOT_READY response.
  - Remove the hard-coded default.
- Evidence: `ui-053-a.png`, `ui-053-b.png`, `ui3.out`.

### QA-V2-018: Gate rows do not say "met" or "not met" in text (screen readers and greyscale)
- Severity: Medium (accessibility) | Cases: V2-055 | Links: New
- What happens: each row reads "Charge card that prices the visitsRequired <detail> <fix>" whether met or not. The only state cue is an icon `svg aria-hidden="true"`.
- What should happen: a visible and announced state ("Met", "Not met", "Overridden until DD/MM/YYYY", "Warning") as well as Required/Recommended (WCAG 1.4.1 and 1.3.1).
- Reproduce: open `/service-users/b0821287…/view` and read the "Ready to start care" list (ui1.out, V2-055 rows).
- Root cause: `admin/src/features/service-users/care-start/CareStartGateList.tsx:14-35` renders the state only as the icon colour.
- Recommended fix: add a text status badge per row (also exposed as `aria-label`/visually-hidden text) from one shared state-label map.
- Evidence: `ui1.out`, `ui-017-view.png`.

### QA-V2-021: A newly converted person is hidden from All Service Users, and the empty state does not say why
- Severity: Medium | Cases: V2-074 | Links: New (RP-16 area)
- What happens: om searched "QA-V2-074" on `/service-users/all` for person `da0c673a`, who was just converted and is Pre-admission. The page shows "No service users match your filters." with Status "In service (active)". The search input has no label (no aria-label, no `<label>`).
- What should happen: Pre-admission people are found, or the empty state names the filter and offers "show all statuses (1 Pre-admission match)". The input is labelled.
- Reproduce: `ui1.mjs list`.
- Root cause: `admin/src/features/service-users/utils/service-users-list-query.ts:6` sets the default status filter. `ServiceUsersPage.tsx:577-585, 630-642, 826-830` give the generic empty state and an input with a placeholder only.
- Recommended fix:
  - Include onboarding (Pre-admission) in the default "In service" view, or make the default configurable per organisation.
  - When filters hide matches, show the count and a one-click "Show all statuses".
  - Label the input.
- Evidence: `ui-074-list.png`.

### QA-V2-002: Text length is checked before trimming, so padded references are stored too short
- Severity: Medium | Cases: V2-002 (step 4), V2-009 (step 1 note) | Links: New (RP-10 area)
- What happens:
  - `convert {"commissioning":{"reference":"  ab  "}}` → 201, person `b0821287` created, and `commissioningReference` stored as "ab", below the 3-character rule.
  - V2-009: an override reason of 25 spaces is treated as "no reason" (409 CARE_START_NOT_READY) rather than a validation error. This is the same root: no trimming before validation.
- What should happen: 400 "reference must be at least 3 characters" after trimming (case V2-002), and 400 "Give a reason…" for a blank reason.
- Reproduce: `rA.mjs` (V2-002), `rR.mjs 009`.
- Root cause: `src/crm/dto/convert-enquiry.dto.ts:16-20` applies `@MinLength(3)` to the untrimmed string, and `crm.service.ts:1270, 1293` trims afterwards. `care-start-readiness.service.ts:396-397` trims the override reason and treats empty as absent.
- Recommended fix: add a shared `@Trim()` transform before the length validators on all free-text DTO fields (commissioning reference, reasons, names), so the rule is checked on the stored value. Keep the readiness 409 only for a truly absent reason.
- Evidence: `rA.out`, `rR1.out`.

### QA-V2-009: An override can be revoked after it expired, and an unknown override id answers 409, not 404
- Severity: Low | Cases: V2-080 | Links: New
- What happens:
  - Override `4f0e5933` had expired (injected `expiresAt` 1 minute in the past; readiness already showed `override:null`). Revoke → 201 "Override revoked".
  - Revoke of `00000000-0000-4000-8000-000000000001` → 409 "This override is not in force (already revoked or not found)".
- What should happen: 409 "This override already expired on <date>" for an expired override, and 404 for an unknown id.
- Reproduce: `rR3.mjs 080`.
- Root cause: `src/care-start-readiness/care-start-readiness.service.ts:550-555` uses `updateMany where {id, serviceUserId, revokedAt: null}`, which ignores `expiresAt` and merges "not found" with "already revoked".
- Recommended fix: look up the row first, answer 404 / 409-revoked / 409-expired, and then revoke with a guarded update (keeping the race-safe single revoke seen in V2-066).
- Evidence: `rR2.out`, `rR3.out`.

### QA-V2-008: "Make active" on an Active person writes a no-op status audit
- Severity: Low | Cases: V2-087 | Links: New
- What happens: `POST /service-users/71edf117/activate {"reason":"again"}` on an Active person → 201 "Status updated", plus a new `service_user_status_changed` audit with oldValues.statusId = newValues.statusId = ACTIVE.
- What should happen: 409 "already Active", or 2xx with no new audit row (case V2-087).
- Reproduce: `rR.mjs 087`.
- Root cause: `src/service-users/service-users.service.ts:1334-1378`. `guardStatusChange` returns null for the same status (`care-start-readiness.service.ts:348`), but `activate` still updates and audits.
- Recommended fix: short-circuit when the current status is already ACTIVE and return 200 "Already active" with no write or audit. The audit then records only real transitions.
- Evidence: output of `t15.mjs` in this log.

### QA-V2-019: Without permission to start care, the card hides "Make active" and does not say who can
- Severity: Low | Cases: V2-059 | Links: New (RP-63 area)
- What happens: the seeded Care Coordinator sees "3 required checks not met before care can start." with no button and no explanation. For an Active person the card reads "Active, but required checks are not met…".
- What should happen: "A manager who can start care makes them active" whenever the button is hidden for lack of permission.
- Reproduce: `ui2.mjs 059 coordinator@careadmin.local`.
- Root cause: `admin/src/features/service-users/care-start/CareStartReadinessCard.tsx:75-95` drops the button with no permission text.
- Recommended fix: render a short permission note in place of the button.
- Evidence: `ui2.out`, `ui-059-coord.png`.

### QA-V2-020: "Get ready for care" puts a different first step than the onboarding stepper
- Severity: Low | Cases: V2-071 (and evidence for JRY-24 in V2-029) | Links: New (JRY-24 covers the contradicting ticks)
- What happens: on QA-V2-029, "Start with the first three" is Publish a care plan → Set up the visit plan → Record access & entry details, while the stepper's current step is Assessment.
- What should happen: one order everywhere: assessment → funding → charge card → care plan → active.
- Reproduce: open `/service-users/0d246f42…/view`.
- Root cause: `admin/src/features/service-users/dashboard/ServiceUserOverviewParts.tsx:266-274, 296-316` uses its own priority list, separate from `onboarding.api.ts:32-37`.
- Recommended fix: drive "Get ready for care" from the onboarding derivation (one source of truth, as JRY-24 asks) and keep profile completeness as a separate secondary list.
- Evidence: `ui-029-view.png`, `ui1.out`.

### QA-V2-022: A Won enquiry shows no onboarding progress and has two links to the same person
- Severity: Low | Cases: V2-075 | Links: New (RP-16 area)
- What happens: `/crm/9ebef7a1…` shows Actions "Converted to a service user, so the stage no longer changes…" plus **View service user**, and Outcome "View linked service user →". There is no onboarding stage or blocker.
- What should happen: one link, plus the person's onboarding stage and blocker (as on the Won board card).
- Reproduce: `ui1.mjs origin`.
- Root cause: `admin/src/features/crm/pages/EnquiryDetailPage.tsx:549-553, 616-629, 832-840`.
- Recommended fix: show the onboarding summary from `GET /service-users/:id/onboarding` in the Outcome card and keep one link.
- Evidence: `ui-075-enquiry.png`.

### QA-V2-023: The card's Re-admit form does not state the 10-character minimum
- Severity: Low | Cases: V2-088 | Links: New
- What happens: "Why is QA-V2-015D Person being re-admitted?" has no hint. At 9 characters, "Re-admit as Pre-admission" is disabled with no reason given. The Change status dialog does show the rule.
- What should happen: "At least 10 characters." in both places.
- Reproduce: `ui1.mjs readmit`.
- Root cause: `admin/src/features/service-users/care-start/CareStartReadinessCard.tsx:116-146` has no helper text.
- Recommended fix: read the minimum from the same shared constant as the API DTO and show it as helper text with a counter.
- Evidence: `ui-088-card-readmit.png`.

### Linked, not re-logged (expected to fail; behaviour as already recorded)
- V2-029 → **JRY-24**: "Get ready for care" ticks Initial assessment and Charge card while the stepper and gates say they are not met.
- V2-042 → **RP-12** "What's left": activation passes silently with funding ending tomorrow, and gates are not re-checked.
- V2-047 → **RP-50**. The duplicate events and audit are also described in QA-V2-007.
- V2-067 → **RP-48**: the UTC day is taken with `slice(0,10)`.
- V2-072 → **RP-19** open follow-up. The date bounds are also in QA-V2-003.
- V2-085 → **R4-01 / JRY-164 / JRY-06**: initial assessment on a Lost enquiry → 201, unchanged.
- V2-089 → **RP-54**: the person header renders above "not found".
- V2-050 title (first name only) → **R4-04**, still open.
- V2-014 contact name stored whole in firstName → **JRY-23**, still open.

## Case results

Format: `case | priority | result | evidence | finding`

V2-001 | P1 | Pass | ENQ-2026-0010 (9ebef7a1) convert {createCarePackage:true} 201 "Service user created from the enquiry"; created:true, PRE_ADMISSION, billing APPLIED, carePackage created (plan 75a97bfc), sideEffects CARE_PACKAGE_DRAFT DONE; enquiry WON; event "QA-V2-001 Private — created (accepted quote EQ-2026-0012 V1)"; audits service_user_created, enquiry_stage_changed WON cause CONVERSION, enquiry_converted, quote_billing_carried_over. UI toast/landing covered by V2-007 | 
V2-002 | P1 | Fail | R=ENQ-2026-0014: 1 `{}` 409 CONVERSION_NEEDS_AGREEMENT (exact message); 2 5 spaces 409 same; 3 "ab" 400 "reference must be longer than or equal to 3 characters"; 1-3 stage NEW, no person. 4 "  ab  " → 201, person b0821287 created and commissioningReference stored "ab" (should be 400). 5 "CP-QA-001" (fresh referral) 201 WON. L1-M3-004: private with SENT quote `{}` 409 CONVERSION_NEEDS_AGREEMENT, stage OFFER, no person | QA-V2-002
V2-003 | P1 | Fail | REGRESSION. ENQ for QA-V2-003, 8 concurrent convert {quotationVersionId, activate:false}, no key: 6 × 201 same serviceUserId 771dbd9c (exactly one created:true) but 2 × 400 "Database error"; rerun (QA-V2-003b): 4 × 201, 4 × 400 errors ["Database error (P2028)"] (interactive transaction timeout while queued on the enquiry row lock). Integrity holds: 1 person, convertedServiceUserId = it, 1 carry-over row, 1 CARE_PACKAGE_DRAFT side effect | QA-V2-006
V2-004 | P1 | Pass | person 8e500f91: name, DOB 1938-07-14, location Greenwich + 1 ServiceUserAssignment (Greenwich), fundingTypeId SELF_FULL = enquiry's, address/postcode/lat/long = enquiry's, serviceStartDate 2026-12-14 = quote proposedStartDate, sourceEnquiryId = enquiry, PRE_ADMISSION | 
V2-005 | P1 | Pass | ENQ-2026-0016 convert {commissioning:{reference:"CP-QA-V2-005",confirmedOn:today}} 201; commissionedBy "QA-V2 Royal Borough ASC" (from referral), confirmedOn, recordedById set; WON; event "… created (Commissioning confirmed: CP-QA-V2-005)"; billing null; no side effects; Pre-admission (person c52c902c) | 
V2-006 | P1 | Fail | 8 concurrent convert with one key: all 201, same serviceUserId, created:true replayed; 1 EnquiryConversionRequest row, 1 "Converted" event, 1 enquiry_converted audit, 1 person (integrity pass). But bodies are not identical: the 7 replays return the in-transaction snapshot (sideEffects status PENDING, carePackage {visitPlanId:null, created:false}, different billing/readiness) while the first returns DONE with plan 8ca7a70d (rerun QA-V2-006b) | QA-V2-007
V2-007 | P1 | Pass | admin, ENQ-2026-0270 (QA-V2-007): Mark as won → dialog "Accepted quote EQ-2026-0234 V1 (£120.00/week).", "Create the draft care package from the quote", "Make them active now" unticked → Convert → app opened /service-users/c669b191…/view with Onboarding, Ready to start care, Origin above Get ready for care (ui-007-dialog.png, ui-007-landing.png). Toast not captured by the headless selector; its text is in ConvertEnquiryDialog.tsx:96-101 | 
V2-008 | P1 | Fail | R3 `{commissioning:{reference:"CP-QA-4"},activate:"false"}` → 409 CARE_START_NOT_READY "Cannot convert this enquiry and make QA-V2-008 Council active yet…" (the string "false" was treated as true and activation attempted). P `{createCarePackage:"false"}` → 201 with carePackage.created:true (plan 74f4955d), side effect CARE_PACKAGE_DRAFT DONE | QA-V2-001
V2-009 | P1 | Pass | person b0821287: 1 (25 spaces) → 409 CARE_START_NOT_READY (current rule; enterprise 400 noted under QA-V2-002); 2 "too short" → 400 "Give a reason of at least 20 characters…"; 3 policy overrideReasonMinLength 20 → 30 at 06:23:41.083Z, om 25 chars → 400 "…at least 30 characters…", restored to 20 at 06:23:41.229Z (GET confirms 20); 4 QA-V2 Coordinator (activate, no override) → 403 "Only a manager with the care-start override permission…". 0 override rows, 0 audits | QA-V2-002
V2-010 | P1 | Pass | QA-V2 Coordinator (activate, no override): convert {activate:true} key K → 409 CARE_START_NOT_READY, blocking [ASSESSMENT], canOverride:false; then 0 persons, 0 request rows, stage OFFER, 0 side effects, 0 new audits. Manager same K + 25-char reason → 201 (C5: code returns 201) ACTIVE; override context CONVERSION, gates [ASSESSMENT], expiresAt = created + 28 d; audits enquiry_converted, care_start_readiness_overridden, service_user_status_changed in the same conversion transaction | 
V2-011 | P1 | Pass | private enquiry → initial-assessment person 235a82af → DOB changed to 1938-07-15 → quote accepted → convert {createCarePackage:true} 201 "Enquiry converted to its service user", created:false, same id; DOB 1938-07-15 kept; event "… — linked (accepted quote EQ-2026-0035 V1)"; 1 person | 
V2-012 | P1 | Pass | person 2583767f (om): 1 {statusId:ACTIVE, firstName} → 400 STATUS_CHANGE_SEPARATE (exact message), name unchanged, 0 audits; 2 same statusId + firstName → 200, name changed; 3 overrideReason → 400 "property overrideReason should not exist"; 4 confirmDuplicate → 400 "property confirmDuplicate should not exist". L1 (SA): {statusId:ACTIVE, preferredName:"Bill"} 400 nothing written; {preferredName} 200 saved. L3 seeded Care Coordinator on 358c8afd: {statusId:DISCHARGED, notes} 400, notes unchanged; with current statusId 200, status ignored. UI part in the UI run | 
V2-013 | P1 | Pass | inside a rolled-back DO block: set E2.convertedServiceUserId = P → unique violation on Enquiry_convertedServiceUserId_live_key ("Key (convertedServiceUserId)=(771dbd9c…) already exists"); insert ServiceUser with sourceEnquiryId = E1 → violation on ServiceUser_sourceEnquiryId_key | 
V2-014 | P1 | Pass | person c52c902c: one contact "Rita Referrer", isProfessional true, isPrimary false, SOCIAL_WORKER, organisation, role "Social worker", professionalReference QA-V2-REF-005, notes "Referrer on ENQ-2026-0016"; no family contact. (Name stored whole in firstName, lastName null = JRY-23, already logged) | JRY-23
V2-015 | P1 | Pass | X Pre-admission unknown status → 400 "Unknown status"; D Discharged → ACTIVE 409 CARE_START_TERMINAL_STATUS "This person was discharged. Re-admit them (with a reason) to start a new admission."; → PRE_ADMISSION same 409; X → DECEASED 400 "Enter the date of death in Personal Details to set the status to Deceased."; "abc" → 400 "statusId must be a UUID". Statuses unchanged, no audits | 
V2-016 | P1 | Pass | 4 concurrent routes (initial-assessment, pre-admission, convert createCarePackage, activate-service-user with override): all 201, same person 1dca3dea; persons 1; side effects CARE_PACKAGE_DRAFT 1, INITIAL_ASSESSMENT_DRAFT 1; open IA drafts 1; visit plans 1; final ACTIVE | 
V2-017 | P1 | Pass | om on /service-users/b0821287/view: "Make active" visible in Ready to start care; opens "Not ready to make QA-V2-002R Council active" with "Start care anyway (manager override)"; closed without overriding, still Pre-admission (ui-017-view.png, ui-052-blocked.png) | 
V2-018 | P1 | Pass | ENQ-2026-0026 `{activate:true}` 409 CARE_START_NOT_READY, canOverride:true, blocking [ASSESSMENT], message "Cannot convert this enquiry and make QA-V2-018 Private active yet: 1 required check is not met (…)"; stage OFFER, no person, 0 funding lines for the version. R4 commissioning+activate 409, message lists 3 checks separated by "; ", canOverride true; stage NEW, no commissioning stored, no person, only enquiry_created audit. UI blocked dialog checked in V2-050 | 
V2-019 | P1 | Fail | T 97c11ce5 Deceased via date of death 2026-12-01: 1 clear references → 400 "This person is recorded as Deceased. To remove the date of death, choose their correct status in the same save."; 2 same + statusId PRE_ADMISSION → 400 STATUS_CHANGE_SEPARATE; 3 status route → 400 "This person has a date of death. To change their status, clear the date of death in Personal Details in the same save."; 4 readmit → 409 "A deceased person cannot be re-admitted. If the death was recorded in error, correct it in Personal Details." Every route points to another; the record stays DECEASED | QA-V2-010
V2-020 | P1 | Pass | ENQ QA-V2-020: CARE_PACKAGE_DRAFT 01c73bc2 injected PENDING, attempts 4, quotationVersionId NULL, due; job run → FAILED, attempts 5, lastError "No accepted quote recorded for the care package"; event "Draft care package from the accepted quote not made" note "(after 5 attempts; retry from…)"; audit conversion_side_effect_failed with metadata.enquiryId; quotationVersionId restored; retry → 201 "Draft care package from the accepted quote: done", DONE, resultId = plan bae8b1b9, attempts 6, one draft plan. UI Retry toast in the UI run | 
V2-021 | P1 | Pass | same enquiry: 10-char reason 400 "Give a reason of at least 20 characters…"; 25+ char reason 201 activated:true ACTIVE; override row gates [ASSESSMENT], context CONVERSION, expiresAt = created + 28 d; audits care_start_readiness_overridden (metadata reason, unmet) and service_user_status_changed "Service user made active on converting enquiry ENQ-2026-0026" | 
V2-022 | P1 | Fail | DOB 1940-05-01: "yesterday" → 200, reference stored as text "yesterday", status stays PRE_ADMISSION (death silently not recorded); "2027-06-01" (future) → 200 DECEASED; "1939-01-01" (before birth) → 200 DECEASED. No validation | QA-V2-010
V2-023 | P1 | Pass | om Personal Details: Status "Pre-admission" read-only with "Change status" and "Changed on its own, not by saving these details."; Change status › Active shows "3 required care-start checks are not met: you will see them next."; Make active → blocked dialog; Close; Save personal details → "Personal details saved", no "Save failed", status unchanged (ui-023-*.png) | 
V2-024 | P1 | Fail | IA draft side effect 2f0358b8 on person 47d684fa; each round: open IAs archived, row re-injected PENDING with a live lease (nextAttemptAt now+9 min), 5 concurrent retries: all 201 ("done" / "still not done"); open IA drafts after rounds 0-4: 2, 2, 3, 2, 4 (expected 1 each) | QA-V2-014
V2-025 | P1 | Fail | POST /service-users duplicate name/DOB with confirmDuplicate:"false" → 201 "Service user created" (47622908); the string was converted to true | QA-V2-001
V2-026 | P1 | Pass | referral + quote MIXED (QA-V2-Council 60 %, client remainder), accepted, no client payer: convert {} → 409 QUOTE_BILLING_NOT_READY "Billing cannot be set up from EQ-2026-0026 V1 yet. The client pays part of the care, but who pays is not recorded: …", blockers [CLIENT_PAYER_MISSING with missing[4]]. Counts: ServiceUser 0, ServiceUserFunding 0, ChargeCard 0, QuoteBillingCarryOver 0, ConversionSideEffect 0, stage OFFER, 0 new audit rows | 
V2-027 | P1 | Fail | existing Discharged "QA-V2-Dorothy Clarke" 1938-04-02 (7b044453); referral with the same name/DOB, convert {commissioning:CP-QA-DUP} → 201, second person f72163ef created (Pre-admission). No duplicate check on conversion | QA-V2-005
V2-028 | P1 | Pass | council referral, quote client 100 %, accepted: #1 409 blockers FUNDING_TYPE_MISMATCH + CLIENT_PAYER_MISSING; client-pays-reason 200; #2 409 CLIENT_PAYER_MISSING only; client payer George Payer recorded; #3 201, private funder "George Payer (paying for QA-V2-028 Council)" and client funding line use the recorded payer, not the referrer | 
V2-029 | P1 | Fail | QA-V2-029 (0d246f42; self-funded, no own card, Draft IA): Onboarding shows Assessment current and Charge card "Assign a charge card"; Ready to start care says charge card not met ("only the general card "Private Client — Premium" (organisation default) would apply…") and assessment not met; Get ready for care counts "Initial assessment — View" (CARE 1 of 5) and "Charge card — View" (BILLING 2 of 3) as done (ui-029-view.png) | JRY-24
V2-030 | P1 | Pass | referral → pre-admission person 47c768bb → discharged (admin) → convert {commissioning:CP-QA-T} 409 CARE_START_TERMINAL_STATUS "The linked person is deceased or discharged and cannot be converted again from the enquiry. Re-admit them first."; enquiry stage NEW (not WON) | 
V2-031 | P1 | Pass | READY2 a1017bb2 ON_HOLD with all gates met; 10 rounds of concurrent PATCH status DISCHARGED + ACTIVE (SA), reset by readmit + ON_HOLD: 9 rounds DISCHARGED 200 / ACTIVE 409 CARE_START_TERMINAL_STATUS, 1 round both 200 with audit chain ON_HOLD>ACTIVE, ACTIVE>DISCHARGED; final DISCHARGED every round; never ACTIVE after a DISCHARGED row | 
V2-032 | P1 | Pass | person 8e500f91 right after conversion: readiness gates ASSESSMENT (BLOCK, not met, "No initial assessment", fix tab initial-assessment), FUNDING, CHARGE_CARD, CARE_PLAN (WARN), AGREEMENT (WARN); blocking [ASSESSMENT]; ready:false. Card lists the five rows with fix links (ui1.out) | 
V2-033 | P1 | Pass | QA-V2-057 (d80b2763): activate {} 409 CARE_START_NOT_READY "Cannot make QA-V2-057 Private active yet: 1 required check is not met (…)", canOverride:true; with overrideReason + reason → 201 "Status updated", ACTIVE; audits care_start_readiness_overridden (metadata reason, unmet) and service_user_status_changed (metadata.reason). UI toast in the UI run | 
V2-034 | P1 | Pass | same enquiry, first attempt: 409 QUOTE_BILLING_NOT_READY, blockers FUNDING_TYPE_MISMATCH ("…Add the funder to the quote (revise it), or record why the client pays.") and CLIENT_PAYER_MISSING (lists what is missing); stage OFFER, no person, no funding line | 
V2-035 | P1 | Fail | 2 concurrent POST /service-users "QA-V2-Dup L4M3" 1941-03-03 (no confirmDuplicate): both 201, two persons 5fb068fd and f77ba790 | QA-V2-005
V2-036 | P1 | Pass | QA-V2-READY1 (bfd9a7c1; IA reviewed + approved, client funding APPROVED, quote card): readiness ready:true, blocking []; POST /activate {} 201 "Status updated"; ACTIVE; 0 override rows; audit service_user_status_changed (PRE_ADMISSION → ACTIVE). Card text checked in the UI run | 
V2-037 | P1 | Fail | F = 71edf117 (Active, care start 2026-12-14 > enforceFrom, override revoked, ASSESSMENT unmet): readiness establishedBeforePolicy:false. PUT enforceFrom "2099-01-01" → 200 accepted; F now establishedBeforePolicy:true, so rosterCheck (care-start-readiness.service.ts:474-479) turns F's blockers into warnings and F may be rostered. Restored to 2026-12-07 within 0.2 s (06:41:45.6Z → 45.7Z). (F is not in the bulk-rota candidates list because its only plan is DRAFT, so the effect was read from the readiness flag and the code) | QA-V2-011
V2-038 | P1 | Pass | discharged e45fc49a activate {} → 409 CARE_START_TERMINAL_STATUS ("…Re-admit them (with a reason)…"); readmit {reason, serviceStartDate:+3d} → 201 "Re-admitted as Pre-admission", PRE_ADMISSION, serviceEndDate null, start 2026-12-10, audit service_user_readmitted {reason}; deceased bcf569d4 readmit → 409 "A deceased person cannot be re-admitted. If the death was recorded in error, correct it in Personal Details." | 
V2-039 | P1 | Pass | council person c52c902c (QA-V2-005): (a) CHARGE_CARD not met "No funding line in force on 14 Dec 2026, and their funding type says a third party pays: there is no funder to price visits for yet (add the funding line, then the card agreed with the funder)"; (b) QA-V2-Council APPROVED line from 14 Dec → not met "QA-V2-Council: only the general card "Private Client — Premium" (organisation default) would apply; it is not set for this funder…"; (c) PATCH /funders/QA-V2-Council {defaultChargeCardId} → met "Priced for each payer: QA-V2-Council: QA-V2-Council card (the funder's card)" | 
V2-040 | P1 | Pass | person 366dc3b1 (IA approved, own SERVICE_USER card, start today): 1 APPROVED from tomorrow → "No funding line in force on 7 Dec 2026"; 2 from today → met; 3 PENDING → "QA-V2-Council: awaiting approval"; 4 APPROVED ending today → met; 5 ended yesterday → not in force; 6 APPROVED line with no start date → "No dated funding line in force on 7 Dec 2026 (a line has no start date)"; 7 person 040b start tomorrow + line from tomorrow → met (at 2026-12-08). FUNDING met only in 2, 4, 7 | 
V2-041 | P1 | Pass | person d89f63fb: PENDING QA-V2-Council line from 14 Dec → FUNDING not met "QA-V2-Council: awaiting approval"; PATCH …/approve {approvalReference:"PO-1"} 200 "Funding approved" → met "1 funding line in force and ready to bill" | 
V2-042 | P1 | Fail | person 042 ready except for a line ending tomorrow (8 Dec): readiness ready:true, FUNDING met "1 funding line in force and ready to bill", warnings only [CARE_PLAN]; POST /activate {} → 201 "Status updated" with no warning that funding ends tomorrow. Day-after behaviour not observable on the test clock; code re-checks gates only at activation/roster time (RP-12 "What's left") | RP-12
V2-043 | P1 | Pass | same person: APPROVED council line + only org default → not met naming the general card; DRAFT card attached to the funder (024fb88f) → still not met; ACTIVE funder card effectiveFrom 2026-12-21 (7684bcd9) → still not met (not in force on 14 Dec); met only once an ACTIVE in-force card was set on the funder (V2-039 c) | 
V2-044 | P1 | Fail | READY1 bfd9a7c1 (Active, start 14 Dec > enforceFrom, IA reviewed+approved): plan 7143b88e activated; ASSESSMENT met. POST …/initial-assessments {} → new DRAFT; ASSESSMENT now not met "Assessment must be manager-reviewed…; Manager has not approved care start"; generate-schedule 14-20 Dec → 409 CARE_START_NOT_READY "Visits cannot be put on the rota for this person yet: …" | QA-V2-013
V2-045 | P2 | Fail | admin, ENQ-2026-0271 (QA-V2-045; branch removed on own row): amber text "Set the branch on the enquiry before converting." has no link or button (0 links); Convert to service user is disabled (ok) (ui-045-nobranch.png) | QA-V2-016
V2-046 | P2 | Fail | R2: confirmedOn today+2 → 400 "The commissioning date cannot be in the future" (ok); "2026-02-30" → 201 and stored commissioningConfirmedOn 2026-03-02 (should be 400); today+1 (2026-12-08) accepted and stored (24 h tolerance: a London date tomorrow is accepted); S (self-funded, no quote) → 400 "A self-funded or family-funded package needs an accepted quote…" (ok) | QA-V2-003
V2-047 | P2 | Fail | after the V2-003 race (6 successful runs, no key): 6 "Converted to service user" events, 6 enquiry_converted audit rows, 1 quote_billing_carried_over. Every re-run without a key writes a new event and audit (expected 1/1/1) | RP-50 / QA-V2-007
V2-048 | P2 | Fail | admin, QA-V2-048 referral: typing "AB" leaves Convert disabled with no rule shown (label only "Commissioner's reference (required)"); "ABC" enables it (ui-048-ab.png) | QA-V2-016
V2-049 | P2 | Pass | L (ENQ LOST via /move NO_CAPACITY) convert as SA and om → 409 "This enquiry is marked Lost. Reopen it before converting it."; N (own QA row, locationId set NULL in DB because a branchless enquiry cannot be made in the app) → 400 "Set the branch on the enquiry first"; P unknown version → 404 "Quotation version not found on this enquiry"; superseded V0 b921e950 → 409 "This quote was replaced by a later accepted quote. Convert from the accepted one."; "not-a-uuid" → 400 "quotationVersionId must be a UUID"; P stage OFFER, no person after refusals | 
V2-050 | P2 | Fail | admin, QA-V2-050 referral, reference QA-REF-001, Make them active now → "Not ready to make QA-V2-050 active" lists the checks with no fix links (0 anchors; serviceUserId undefined before conversion); Close returns the Convert dialog with QA-REF-001 and the tick kept (good). Title uses the first name only (R4-04 still open) (ui-050-blocked.png) | QA-V2-016 / R4-04
V2-051 | P2 | Pass | self-funded enquiry, commissioning ABC-123 → 400 "A self-funded or family-funded package needs an accepted quote, not a commissioning confirmation"; stage NEW, nothing written | 
V2-052 | P2 | Pass | dialog title "Not ready to make QA-V2-002R Council active", description "3 required checks are not met; 1 recommended check is also open."; checks only in the list; the server sentence is not repeated | 
V2-053 | P2 | Fail | policy 20 → 30 at 06:56:59.5Z, restored to 20 at 06:57:25.3Z. (a) record Make active shows "0/30 characters minimum"; (b) Convert dialog with Make them active now shows "0/20 characters minimum" and enables "Override and make … active" at 20 characters (server needs 30). (c) visit plan activation and (d) Add Service User as Active not run live; code passes no minReasonLength there (ServiceUserVisitPlanTab.tsx:1922-1930, AddServiceUserPage.tsx:947-953) (ui-053-a.png, ui-053-b.png) | QA-V2-017
V2-054 | P2 | Pass | P: superseded version refused 409 (nothing written); convert from accepted EQ-2026-0023 V1 → 201 "Service user created from the enquiry", carry-over row for EQ-2026-0023 V1, charge card code Q-EQ-2026-0023-V1 | 
V2-055 | P2 | Fail | gate rows read e.g. "Initial assessment reviewed and care start approvedRequired No initial assessment Start the initial assessment": no "Met"/"Not met" text; the only state cue is an svg with aria-hidden="true" (ui1.out) | QA-V2-018
V2-056 | P2 | Pass | fix links: assessment → /profile?tab=assessment (Initial Assessment tab active), funding → ?tab=funding (Funding tab active), care plan → /service-users/:id/care-plan. The charge-card fix on this person correctly points to funding (no line yet); ?tab=charge-card not exercised | 
V2-057 | P2 | Pass | payer "George Son" (Son): contacts Fiona Daughter (DAUGHTER, primary, notes "From enquiry ENQ-2026-0104") and George Son (SON, not primary, address "5 Son Street, London, SE10 8XX", notes "Pays for care on the accepted quote (ENQ-2026-0104)"). Payer with relationship Self → not added (only Fiona) | 
V2-058 | P2 | Fail | padded "          x" → 400 "Give a reason of at least 10 characters…" (ok); serviceStartDate "2027-02-29" → 201 and stored 2027-03-01 (should be 400); Active B → 409 "Only a discharged person is re-admitted"; Deceased Z → 409 "A deceased person cannot be re-admitted…"; D first → 201; second → 409; 1 service_user_readmitted row | QA-V2-003
V2-059 | P2 | Fail | seeded Care Coordinator (service_users.read, no care_start.activate) on b0821287: card "3 required checks not met before care can start." with no Make active button and nothing saying a manager makes them active | QA-V2-019
V2-060 | P2 | Pass | QA-V2-060 CARE_PACKAGE_DRAFT, attempts 0, quotationVersionId NULL: after failures 1-4 nextAttemptAt − now ≈ 1 (0.81 read 11 s later), 5 (4.97), 15 (14.69), 60 (59.97) min; PENDING until the 5th failure → FAILED (next +240 min). The "job before due" probe was inconclusive (the 1-minute back-off had already elapsed); the claim condition nextAttemptAt ≤ now is at conversion-side-effects.service.ts:125-129 | 
V2-061 | P2 | Pass | activate-service-user {overrideReason} + key → 201 "Active service user created", created/activated true, ACTIVE, billing APPLIED, sideEffects [] present; enquiry WON; override row context CONVERSION, gates [ASSESSMENT] | 
V2-062 | P2 | Fail | existing QA-V2-Dorothy Clarke 1938-04-02 (7b044453, f72163ef with SE10 9AA): 1 lower/upper case → 409 DUPLICATE_SERVICE_USER, matches both, otherBranchMatches 0 (count); 2 padded → 409; 4 different DOB + "se109aa" → 409 matching f72163ef; 3 DOB "1938-04-02T00:00:00+01:00" → 201, person 3ccf88fd created (UTC day 1938-04-01 compared) | QA-V2-005
V2-063 | P2 | Pass | om: options ["Active"], button "Make active"; admin: ["Active","Discharged","Inactive","On Hold","Pending"] (no Deceased, not the current status), button "Change status"; both show "To record a death, enter the date of death in Personal Details."; combobox labelled "New status" | 
V2-064 | P2 | Pass | POST …/versions/:vid/service-user {createCarePackage:true, overrideReason} → 201 "Service user created", billing APPLIED, carePackage created (plan fead9334) DONE. Quote page text checked in V2-084 | 
V2-065 | P2 | Pass | QA-V2-028 (08a201a1) activate with the case's body {overrideReason, note:"QA L3"} → 400 "property note should not exist" (the DTO field is `reason`; case text is wrong, not a defect). With {overrideReason, reason:"QA-V2 L3"} → 201; GET /audit-logs?recordId as SA shows care_start_readiness_overridden (reason, unmet) and service_user_status_changed (metadata.reason "QA-V2 L3"), both by om.greenwich (6ba0f52a) | 
V2-066 | P2 | Pass | person e6962a93 (status route needs service_users.status.update: Manager om → 403, so status steps ran as Super Admin; revoke as Manager): 1 ACTIVE + reason → 200, 1 override, 1 overridden audit; 3 ACTIVE again with no reason → 200, still 1 override; expiresAt injected past; 5 → 409 CARE_START_NOT_READY, status ON_HOLD; 6 new override, 2 concurrent revokes → one 201 (C10) one 409 "not in force", 1 revoked audit, revokedAt set once | 
V2-067 | P2 | Fail | Origin card on 8e500f91: "ENQ-2026-0010" → /crm/9ebef7a1…, "EQ-2026-0012 V1" → the quote; "accepted 07/12/2026" (correct today, GMT). Near-midnight BST not reproducible on the test clock; code still uses acceptedAt.slice(0,10) (OriginEnquiryCard.tsx:37; commissioning confirmedOn :49) = UTC day | RP-48
V2-068 | P2 | Fail | referral → pre-admission person b2c6dab7 → DELETE as SA (200 "Service user deleted") → convert → 404 "Service user not found" (no way forward). Worse: POST …/initial-assessment → 201 "Enquiry already has a service user" with serviceUserId = the deleted person, sideEffects [] | QA-V2-004
V2-069 | P2 | Pass | SA: 1 A→ACTIVE 409 CARE_START_NOT_READY; 2 D→ACTIVE 409 TERMINAL; 3 D→PRE_ADMISSION 409 "…Re-admit them…"; 4 X readmit 409 "A deceased person cannot be re-admitted"; 5 "short" 400; 6 201, D PRE_ADMISSION, serviceEndDate null, isActive true, 1 service_user_readmitted; 7 PATCH {statusId:ACTIVE, firstName} → 400 STATUS_CHANGE_SEPARATE, firstName unchanged; no other writes | 
V2-070 | P2 | Pass | GET /service-users/8e500f91 originEnquiry {id, reference ENQ-2026-0010, kind ENQUIRY, stage WON, referringOrganisation null, acceptedQuote {quotationNumber EQ-2026-0012, versionNumber 1, acceptedAt, weeklyTotal 120}, commissioning null}; council person c52c902c has commissioning.reference CP-QA-V2-005; card links to /crm/<id> | 
V2-071 | P2 | Fail | QA-V2-029: Get ready for care "Start with the first three": Publish a care plan, Set up the visit plan, Record access & entry details; Onboarding current step is Assessment | QA-V2-020
V2-072 | P2 | Fail | R5 serviceStartDate 2025-01-01 → 201 (stored 2025-01-01, readiness at 2026-12-07); R6 2099-01-01 → 201, readiness evaluated at 2099-01-01. No bound or confirmation (open RP-19 follow-up as the case says) | RP-19 / QA-V2-003
V2-073 | P2 | Pass | 2 concurrent readmits of discharged 073D: [201 "Re-admitted as Pre-admission", 409 "Only a discharged person is re-admitted"]; 1 service_user_readmitted row | 
V2-074 | P2 | Fail | om /service-users/all, search "QA-V2-074" (person da0c673a just converted, Pre-admission): "No service users match your filters." with Status filter "In service (active)"; search input has no label (aria-label null, no label element) | QA-V2-021
V2-075 | P2 | Fail | /crm/9ebef7a1 (Won, person Pre-admission): Actions "Converted to a service user, so the stage no longer changes…" + "View service user", Outcome "View linked service user →"; no onboarding stage or blocker | QA-V2-022
V2-076 | P2 | Fail | 1 ASSESSMENT:"MAYBE" → 400 "ASSESSMENT must be BLOCK, WARN or OFF"; 2 → 400 "Unknown gate INSURANCE"; 3, 4 → 400 "The override reason must be at least 10 characters (and at most 500)"; 5 0/91 → 400 "An override lasts between 1 and 90 days"; 6 "07/12/2026" → 400 "The policy start date must be a date (YYYY-MM-DD)"; 7 "2026-02-30" → 200 and stored literally as enforceFrom "2026-02-30" (restored to 2026-12-07 within 0.5 s, 06:41:35Z); 8 "20" → 200 (implicit conversion, value unchanged); 9 "block" → 400; 10 → 400 "property lifetime should not exist". Policy unchanged after every refusal | QA-V2-003
V2-077 | P2 | Pass | person 077: line APPROVED from today+14, service start today+3 → at 2026-12-10 not met "No funding line in force on 10 Dec 2026"; start set to today+14 → at 2026-12-21 met; line PENDING → not met "awaiting approval" | 
V2-078 | P2 | Fail | person f31ab9b9: today+2 → 400 "The agreement cannot be signed in the future"; today+1 → 200 stored 2026-12-08 (24 h tolerance); 1900-01-01 → 200 stored; 256-char reference → 400 max 255; {clear:true, signedOn} → cleared, date ignored (no conflict error); {clear:"false"} → 200 "Care agreement cleared" (string converted to true, agreement wiped) | QA-V2-001 / QA-V2-003
V2-079 | P2 | Pass | person 8e500f91 (private, Pre-admission): AGREEMENT not met "Private client: no signed care agreement recorded"; PUT care-agreement {signedOn:today, reference:"Paper file A3"} 200 "Care agreement recorded" → met "Care agreement recorded 7 Dec 2026 (Paper file A3)"; {clear:true} → "Care agreement cleared", not met again. UI toast in the UI run | 
V2-080 | P2 | Fail | override eb583ed5 on 71edf117: "short" → 400 (MinLength 10); valid → 201 "Override revoked" + audit care_start_readiness_override_revoked; again → 409 "This override is not in force (already revoked or not found)"; unknown id → same 409 (should be 404); readiness after revoke: ASSESSMENT not met, override null. Expired override 4f0e5933 (expiresAt injected to the past on own row) → 201 revoked again (should be 409 "already expired") | QA-V2-009
V2-081 | P2 | Pass | GET returns gates, overrideReasonMinLength 20, overrideValidDays 28, enforceFrom 2026-12-07, labels. CARE_PLAN BLOCK → person 8e500f91 blocking [ASSESSMENT, CARE_PLAN], "No published care plan"; OFF → met "Not checked (Settings → Care start readiness)", blocking [ASSESSMENT]; other fields unchanged by each PUT; restored to WARN (06:41:36Z); 3 care_start_readiness_policy_updated audits. Settings UI in the UI run | 
V2-082 | P2 | Pass | READY3 dbb56b6c Active with active plan; PATCH IA d22a3ca4 status IN_PROGRESS {reason:"Correct medication"} → 200 allowed; readiness ASSESSMENT not met "Assessment must be manager-reviewed…"; onboarding stage ASSESSMENT, step ASSESSMENT CURRENT, ACTIVE DONE; rota generation now refused 409 CARE_START_NOT_READY (recorded; same root as V2-044; no card warning that care runs without a reviewed IA) | QA-V2-013
V2-083 | P2 | Pass | existing QA-V2-L1Test Dupe 1950-01-01: create → 409 DUPLICATE_SERVICE_USER "A person with this name and date of birth already exists…", matches [{id,name,dateOfBirth,postcode,status}], otherBranchMatches (a count); with confirmDuplicate:true → 201; Pre-admission; onboarding Enquiry step "Added directly (no enquiry)" DONE. Note: the API needs statusId (400 "Status is required" without it), so "defaults to Pre-admission" is a form default, checked in the UI run | 
V2-084 | P2 | Pass | quote service-user page: "View QA-V2-001 Private" and "Converted — onboarding … is Pre-admission … Make active" (does not claim Active); dashboard offers Make active to om; enquiry page shows "View service user" | 
V2-085 | P2 | Fail | LOST referral 84202627: POST …/initial-assessment → 201 "Pre-admission service user created", person 631d9d73 + INITIAL_ASSESSMENT_DRAFT DONE; enquiry stays LOST with convertedServiceUserId set. Same as R4-01, unchanged | R4-01 / JRY-164 / JRY-06
V2-086 | P3 | Pass | key K: convert {activate:false} 201; same K with {activate:true, overrideReason} → 201 replay activated:false; person stays PRE_ADMISSION, 0 override rows. Behaviour recorded; enterprise gap (no body hash → 422) logged with the replay finding | QA-V2-007
V2-087 | P3 | Fail | Active person 71edf117 POST /activate {reason:"again"} → 201 "Status updated" and a new service_user_status_changed audit with oldValues.statusId = newValues.statusId = ACTIVE | QA-V2-008
V2-088 | P3 | Fail | discharged QA-V2-015D: card Re-admit form "Why is QA-V2-015D Person being re-admitted?" with no "At least 10 characters"; at 9 characters "Re-admit as Pre-admission" is disabled with no explanation (ui-088-card-readmit.png) | QA-V2-023
V2-089 | P3 | Fail | om opens other-branch person 3ff08d6d: "NO IMAGE AVAILABLE / Service user / DOB — / All service users" header above "Service user not found" (ui-089-out-of-scope.png) | RP-54
V2-090 | P3 | Fail | Worse than recorded: Find anything returns no service-user hits at all. GET /search?q=QA-V2-READY1 (Active) and q=Aisha (seeded Aisha Mohammed) as SA and om → only enquiry hits / []; GET /service-users?search=Aisha finds her. When hits appear the code links to /profile and shows the status lower-case (search.service.ts:83-91) | QA-V2-015
V2-091 | P3 | Pass | Active QA-V2-091: → INACTIVE 200 isActive false; → ON_HOLD 200 isActive true | 
V2-092 | P3 | Pass | active module tab (Overview) carries aria-current="page" (TanStack Link), so the case's a11y claim does not hold; order observation stands (Profile first, Overview second) | 

## Conflicts resolved

- **C5. Convert an enquiry: success status (201 vs 200).**
  - **201 is right for the current API.** `POST /crm/enquiries/:id/convert`, `/activate-service-user` and the quote `…/service-user` route have no `@HttpCode`, so Nest answers 201 for a POST. Every successful convert in this run answered 201: V2-001, V2-010 step 3, V2-021, V2-054, V2-061, V2-064, and all 8 replays in V2-006 ("201 with identical bodies" in L4's terms).
  - The L4 cases' "200" is the wrong expectation and was read as "2xx". Their other assertions (one person, one key row, no duplicates) were judged on their own.
  - Enterprise note: a replay could use 200 to tell "already done" from "created". That is part of the idempotency redesign in QA-V2-007, not a defect on its own.
- **C10. Revoke a care-start override: success status (201 vs 200).**
  - **201 is right.** `POST …/care-start-overrides/:id/revoke` answered 201 "Override revoked" in V2-080, and in V2-066 the race gave one 201 and one 409 "not in force".
  - L2's "2xx" and L1's "201" agree. L4's "200" is read as "the success response".
- **Setup inconsistencies relevant to V2.**
  - The seeded Care Coordinator (`coordinator@`) has no `crm.manage` and no `service_users.care_start.activate`. For V2-010 and V2-009 step 4 I created the role "QA-V2- Coordinator" (Care Coordinator permissions + `crm.read`, `crm.manage`, `service_users.care_start.activate`, without `.override` and `crm.enquiries.reopen`).
  - The status route `PATCH /service-users/:id/status` needs `service_users.status.update`, which Manager lacks (om → 403). V2-066's status steps therefore ran as Super Admin and its revokes ran as Manager.
  - V2-065's body field `note` does not exist; the DTO field is `reason`. This is an error in the case text, not a defect.

## Test data created (all in `careadmin_qa`, prefix QA-V2-)

- **User:** `qa.v2.coord@careadmin.local` (id `476eca96-3294-4762-925d-decca810a750`, last name QA-V2-COORD), branch Greenwich, role **QA-V2- Coordinator** (`11d3509c-3f08-47f1-a23f-b86b946cd280`).
- **Funder:** **QA-V2-Council** `8910e177-4e09-4e09-a531-e01c1aaf1f3b` (LOCAL_AUTHORITY; `defaultChargeCardId` = `48b68ce7`).
- **Charge cards:**
  - QA-V2-CC-DRAFT `024fb88f` (FUNDER, DRAFT)
  - QA-V2-CC-FUT `7684bcd9` (FUNDER, ACTIVE from 2026-12-21)
  - QA-V2-CC-LIVE `48b68ce7` (created by mistake as ORGANISATION_DEFAULT, now FUNDER → QA-V2-Council; see the incident note)
  - person cards QA-V2-040-CARD, QA-V2-040B-CARD, QA-V2-077-CARD, QA-V2-042-CARD
  - quote cards `Q-EQ-2026-00xx-V1` from the conversions
- **Enquiries:** 50 with first name `QA-V2-…` (ENQ-2026-0010 … ENQ-2026-0275; numbers interleave with other verifiers). Key ones:

| Case | Enquiry |
|---|---|
| V2-001 | ENQ-2026-0010 `9ebef7a1` |
| V2-005 | ENQ-2026-0016 |
| V2-018 / V2-021 | ENQ-2026-0026 `baf76e4f` |
| V2-003 | `ea531a4a` |
| V2-049 L | `84202627` (LOST) |
| V2-049 N | own row with `locationId` set NULL in the DB |
| V2-045 | ENQ-2026-0271 `cfeef6f7` (own row with `locationId` set NULL in the DB) |
| V2-007 | ENQ-2026-0270 `b9088bd5` (converted in the UI) |
| V2-074 | ENQ-2026-0275 |

- **Service users:** 68 with first name `QA-V2-…`. Key ones:

| Person | Id | State |
|---|---|---|
| V2-001 | `8e500f91` | Pre-admission |
| V2-005 council | `c52c902c` | QA-V2-Council funding line `71346a44` |
| V2-002 | `b0821287` | Pre-admission, 3 checks unmet; used for the UI cases |
| V2-002 step 5 | `d89f63fb` | funding line `672251c0` approved |
| READY1 | `bfd9a7c1` | Active, plan `7143b88e` active, extra DRAFT IA |
| READY2 | `a1017bb2` | Discharged after V2-031 |
| READY3 | `dbb56b6c` | Active, IA reopened |
| extra ready person "QA-V2-039,041 Private" | `6ec14d5a` | |
| V2-021 | `71edf117` | Active; override revoked |
| V2-027 Dorothy Clarke duplicates | `7b044453` (Discharged), `f72163ef`, `3ccf88fd`, `47622908` | |
| V2-035 duplicates | `5fb068fd`, `f77ba790` | |
| V2-068 | `b2c6dab7` | deleted |
| V2-085 | `631d9d73` | from the Lost enquiry |
| V2-019 | `97c11ce5` | Deceased, cannot be corrected |
| V2-022 | `1b070d69`, `6c546999`, `75bd7953` | |
| V2-015 X / D, V2-038, V2-058, V2-069, V2-073, V2-091 persons | | |
| V2-040 | `366dc3b1` | |
| V2-024 | `47d684fa` | 4 open draft IAs after the race |
| V2-029 | `0d246f42` | |
| V2-007 | `c669b191` | |
| V2-074 | `da0c673a` | |

- **DB injections (own QA-V2 rows only, as the cases direct):**
  - ConversionSideEffect rows for V2-020 (`01c73bc2`), V2-024 (`2f0358b8`) and V2-060.
  - CareStartReadinessOverride `expiresAt` for V2-066 (`e6962a93`) and V2-080 (`4f0e5933`, and `5e593cbb`, which was revoked while still in force after a time-zone slip in my first injection).
  - `InitialAssessmentSubmission.status = ARCHIVED` for V2-024's person.
  - `Enquiry.locationId = NULL` for V2-049 N and V2-045.
- **Nothing was hard-deleted.** The only delete was V2-068's documented `DELETE /service-users/b2c6dab7` (soft delete).
