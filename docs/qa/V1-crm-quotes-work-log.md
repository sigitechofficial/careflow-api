# V1 work log: CRM intake (M1) and quotes and agreement (M2)

## 1. Header

- Date: 7 Dec 2026
- Verifier: V1
- Environment: API http://localhost:3600 (no route prefix), admin http://localhost:5190, database `careadmin_qa`
- Code: main `3e6e0523` (`wt/qa-api`, `wt/qa-admin`, read-only; no application code changed)
- Case file: `coordination/qa/consolidated/V1-crm-quotes.md` (186 cases); setup `00-shared-setup.md`; conflicts `index.md`
- Scripts, raw JSON results (`res-*.jsonl`) and screenshots: `coordination/qa/scratch/V1/`
- Users: seed logins admin@, om.greenwich@, ops.greenwich@, coordinator@, manager@ (Transport). Created QA roles `QA-V1- Coordinator` (seeded Care Coordinator permissions + `crm.read`/`crm.manage`, no `crm.enquiries.reopen`, no `service_users.care_start.override`) and `QA-V1- CRM only` (`crm.read`, `crm.manage`), with users `qa.v1.coord@careadmin.local` and `qa.v1.crmonly@careadmin.local` (Greenwich). The seeded `coordinator@` holds `crm.read` only for CRM, so every L4 "Coordinator" step ran as `qa.v1.coord`, and L1/L5 "CRM only" steps as `qa.v1.crmonly`.
- What was run: every API case through Node scripts (live HTTP, SQL read checks on `careadmin_qa`, race harness H1); screen cases through headless Playwright (Chromium headless shell) with the browser in Europe/London.
- What was not run, and why:
  - AI reading is not configured on the QA API (`aiConfigured:false`; "Read again" → 503 "AI is not set up"), so no referral email reaches READ. Cases that need a read email are Blocked (V1-060, 063, 066, 069, 144, 152, 154, part of 067, 141, 143).
  - Mail sending is not configured (quote EMAIL → 400 "Email sending is not set up"), so failed-email and email-capture cases are Blocked (V1-103, 105, 163; email branches of 087, 162, 178).
  - Invoice-run money cases V1-023 (and the invoice half of V1-021) need V5's billing setup (VAT card, reconciled visits, a run); quote side run, invoice side Blocked.
  - V1-139 needs a server-clock change (Not run). V1-151 needs a system with no referrals mailbox (Blocked).
  - Screen steps of a few API-first cases were not driven (V1-015 accept-in-UI, V1-028/029 form submit, V1-070 Activity panel, V1-183 summary card); their API checks are recorded.
- Environment notes: the API allows 200 requests a minute per IP and 21 logins a minute, shared by four verifiers; scripts cache tokens and back off on 429. The DB session time zone is Asia/Karachi and timestamps are stored without zone, so injected times use `now() at time zone 'utc'`. The admin crashed at about 12:31 UTC; every screen case first marked Blocked by that outage was rerun after it came back.
- Fixture corrections found while running: the F-L1-sent-quote recipe sends `daysOfWeek:[1..7]`, which the API refuses (`each value in daysOfWeek must not be greater than 6`; 0 = Sunday … 6 = Saturday), so it ran with `[0..6]`. A revised version starts with `validUntil` null by design (`quotations.service.ts:1752`).
- Side effect to know about: `POST /referral-mailbox/test-email` answers "… a copy was sent to <address in Referral settings › copyRepliesTo>" (a real staff address). Mail is not configured here, so nothing was sent, but the message says it was (QA-V1-025).

## 2. Summary

Counts by result, priority and Known tag (Pass includes "Pass (partial)" and "Pass (not reproduced)"; Blocked includes partly-run blocked cases):

| Result | P1 | P2 | P3 | Known: regression | Known: expected to fail | Known: none | Total |
|---|---|---|---|---|---|---|---|
| Pass | 17 | 54 | 38 | 52 | 6 | 51 | 109 |
| Fail | 9 | 28 | 25 | 3 | 58 | 1 | 62 |
| Blocked | 1 | 7 | 6 | 2 | 6 | 6 | 14 |
| Not run | 0 | 0 | 1 | 0 | 1 | 0 | 1 |
| **Total** | 27 | 89 | 70 | 57 | 71 | 58 | 186 |

- Expected-to-fail cases that passed (the gap is closed or did not reproduce): V1-017 (send/stage race, 20 rounds), V1-021 (quote rounding now half-up, £9.04), V1-040 (milestone race, 20 rounds), V1-089 (manual price needs a reason), V1-107 (no 500, C11), V1-122 (board numbers match the summary on this data).
- Regression-tagged cases that failed: V1-049, V1-056, V1-025. None is a regression of the fixed RP item itself (details in the findings): V1-049 is a wrong refusal code (QA-V1-001, raised as REGRESSION per the rule), V1-056 fails on open RP-48 while RP-11 holds (no duplicate person), V1-025 fails on the open RP-19 amendment item (QA-V1-026).

## 3. Findings

Paths are relative to `wt/qa-api/` (API) or `wt/qa-admin/` (prefixed `admin:`). Every block or check recommended below follows the standing rule: the rule and its limits live in an admin setting, and a Manager-or-above can override it with a recorded, audited reason, unless the item is a data-integrity rule with no legitimate override (stated where it applies).

### QA-V1-016 — An enquiry can be deleted after it became a service user, or while it has live quotes, and the delete races conversion
- Severity: High | Cases: V1-004, V1-056 | Links: RP-48 (open); RP-11 holds
- What happens: `DELETE /crm/enquiries/24b9d4f1-8b86-4b90-b5a2-eb23abd3c0bc` (WON, person 66807a87) → 200 "Enquiry deleted"; the row keeps stage WON and `convertedServiceUserId`; the person's `originEnquiry` becomes null; every quote route answers 404 "Enquiry not found". Inside a rolled-back transaction a second enquiry could be linked to the same person. Enquiry 082ebd45 with a SENT quote and an OPEN follow-up is deleted, leaving the version SENT and the follow-up OPEN. Convert and DELETE sent together (5 rounds): 4 rounds ended with the person created, the enquiry WON and the enquiry deleted.
- What should happen: a WON enquiry is the record of the agreement and is never deleted (archive only); open quote versions and follow-ups are closed with a reason in the same transaction, or the delete is refused; delete and convert serialise on the enquiry row (RP-48; L4-M1-012/013/014).
- Reproduce: 1. Accept a quote and `POST /crm/enquiries/:id/convert`. 2. `DELETE /crm/enquiries/:id` as om.greenwich → 200. 3. `GET /service-users/<person>` → originEnquiry null. 4. Race: scratch/V1/s8.mjs `056`.
- Root cause: `src/crm/crm.service.ts:1758-1782` `remove()` soft-deletes with no stage, person, quote or follow-up check and without the row lock conversion takes (`crm.service.ts:260-263`); `prisma/migrations/20270305010000_enquiry_conversion_idempotency/migration.sql:34` makes the person link unique for live rows only.
- Recommended fix: make removal a lifecycle action in the stage service: `SELECT … FOR UPDATE`, refuse WON (409, archive instead; no override, integrity rule), and refuse while open versions or follow-ups exist unless the caller chooses "close and delete", which cancels them with the reason in the same transaction and audits each. Whether a non-WON enquiry with live quotes may be deleted is a setting (Settings › CRM › Deletion) with a Manager+ override and reason. Extend the person-link unique index to deleted rows.
- Evidence: scratch/V1/res-s8.jsonl (`V1-004`, `V1-056`).

### QA-V1-012 — A quote send that answers 409 still leaves a committed "sent" communication
- Severity: High | Cases: V1-094 (also V1-017) | Links: New
- What happens: two sends of approved EQ-2026-0198 V1 with different keys at once: one 201 "External send recorded", one 409 "This quotation was changed by someone else — reload it"; both communication rows exist with status RECORDED. On the EMAIL channel the refused request would have emailed the client while telling staff it failed.
- What should happen: a refused send writes and sends nothing; communication, status move and stage milestone commit together.
- Reproduce: approve a quote; fire two `POST …/versions/:vid/send {channel:"EXTERNAL_EMAIL", idempotencyKey:k1|k2}` together (scratch/V1/s7.mjs `094`); count `service_users."EnquiryQuotationCommunication"` for the version → 2.
- Root cause: `src/crm/quotations/quotations.service.ts:1814-1891` writes (and for EMAIL delivers) the communication before the guarded status move (`:1431-1451`, `:2024-2094`); losing the compare-and-set does not undo it.
- Recommended fix: lock the version and recheck APPROVED first; write communication, status and milestone in one transaction; deliver EMAIL from an outbox row committed in that transaction, after commit. No setting (integrity rule).
- Evidence: res-s7.jsonl `V1-094`.

### QA-V1-026 — The quote billing check says "MATCHES" after a newer quote version was accepted
- Severity: High | Cases: V1-025 (also V1-019) | Links: RP-19 (open amendment item), RP-06
- What happens: person 61594356 was billed from EQ-2026-0173 V1 (£120.00). EQ-2026-0174 V1 (£130.00) was then accepted and is now `acceptedQuotationVersionId`. `GET /service-users/61594356…/quote-billing-check` → `status:"MATCHES"` against the superseded V1. Apply and convert correctly refuse to switch billing (409 / OTHER_VERSION_APPLIED), but the check tells staff billing matches the agreement.
- What should happen: the check compares billing with the enquiry's current accepted version and reports OTHER_VERSION / DIFFERS, naming both versions (L4-M2-022).
- Reproduce: scratch/V1/s6.mjs `025`.
- Root cause: `src/billing/quote-billing-carry-over.service.ts:159-163, 753-757` evaluates the check against the carried-over version, not the current accepted one.
- Recommended fix: evaluate against `Enquiry.acceptedQuotationVersionId`, return OTHER_VERSION with both versions and the price difference, and raise an onboarding/billing task to amend (the RP-19 amendment flow) — the amendment applies only after Manager+ approval with a reason.
- Evidence: res-s6.jsonl `V1-025`.

### QA-V1-007 — A boolean sent as the string "false" is stored as true (a 10% discount instead of £10)
- Severity: High | Cases: V1-012 | Links: New (cross-cutting behaviour 1, 00-shared-setup §8.1)
- What happens: PATCH extras `{kind:"DISCOUNT", amount:10, isPercentage:"false"}` → 200, stored `isPercentage:true`, weekly £96.21 instead of £96.90.
- What should happen: 400 `isPercentage must be a boolean value`.
- Reproduce: `PATCH /crm/enquiries/:e/quotations/:q/versions/:v {"extras":[{"kind":"DISCOUNT","description":"x","frequency":"WEEKLY","amount":10,"isPercentage":"false"}]}`; GET the version.
- Root cause: `src/main.ts:84-100` ValidationPipe `enableImplicitConversion:true` turns any non-empty string into `true` before `@IsBoolean()` (`src/crm/quotations/dto/quotation.dto.ts:260-290`); the same reaches `activate`, `createCarePackage`, `markEnquiryLost`, `approveForInvoice`.
- Recommended fix: turn implicit conversion off globally; convert query-string values explicitly with a strict transformer; JSON bodies must carry real booleans and numbers; add a spec that posts string booleans and numbers to every money and lifecycle DTO.
- Evidence: res-s4.jsonl `V1-012`.

### QA-V1-008 — A quote priced at £0, or with a discount larger than the visits, can be issued without warning
- Severity: High | Cases: V1-008, V1-012 | Links: RP-19 (open)
- What happens: hourlyRate 0 → "Draft saved", weekly £0.00, preview issues [], submit 201. A £500 weekly discount on a £106.90 week → weekly £0.00, no issue, submit 201.
- What should happen: issue refused ("The rate must be more than £0"; "The discount is more than the visits") unless overridden.
- Reproduce: scratch/V1/s4.mjs `008`, `012`.
- Root cause: `src/crm/quotations/quote-pricing.util.ts:455-467` treats 0 as a set rate; `:656-722` floors the net at 0 silently; `quotations.service.ts:1453-1501` issues when the issue list is empty.
- Recommended fix: add both as pricing issues with limits in Settings › Quotes (minimum hourly rate, maximum discount as % of visits) and a Manager+ override whose reason is stored on the version and shown at approval.
- Evidence: res-s4.jsonl.

### QA-V1-010 — Who pays and the client-pays reason accept blank, whitespace and invalid values; a one-letter reason clears the funding blocker
- Severity: High | Cases: V1-020, V1-111 | Links: RP-19 (open)
- What happens: client payer name "   " → 200; email "not-an-email" → 200; address and postcode "   " → 200, stored ""; client-pays reason "          x" → 200, stored "x", billing readiness becomes ready:true.
- What should happen: 400 naming the blank name, invalid email or blank address; reason at least 10 characters after trimming.
- Reproduce: `PUT …/versions/:v/client-payer` and `…/client-pays-reason` with the bodies in the case rows.
- Root cause: `src/crm/quotations/dto/quotation.dto.ts:660-713` (`@IsString/@MinLength` without trim or `@IsEmail`); `src/crm/quotations/quotations.service.ts:2700-2722, 2763-2772` trim after validation and save.
- Recommended fix: trim in the DTO before `@IsNotEmpty/@MinLength`, validate email and UK postcode; keep the minimum reason length in Settings › Billing readiness under the existing Manager+ funding-approval permission.
- Evidence: res-s6.jsonl.

### QA-V1-004 — Enquiries accept branch, owner, assessor, funding type and care plan ids that do not exist
- Severity: High | Cases: V1-039 | Links: New
- What happens: creates with `00000000-0000-4000-8000-000000000001` in each field → all 201; enquiry 031e684c is stored with that locationId and no branch user can ever see it.
- What should happen: 400 naming the field; nothing written.
- Reproduce: scratch/V1/s3.mjs `039`.
- Root cause: `src/crm/crm.service.ts:310-317, 635-639` checks access, not existence; `prisma/schema.prisma` model Enquiry stores ownerId, locationId, fundingTypeId, assessorId as plain scalars.
- Recommended fix: add relations (foreign keys) for the four ids, validate carePlanFormIds against active forms, map FK errors to field messages. No override (integrity rule).
- Evidence: res-s3.jsonl.

### QA-V1-001 — REGRESSION: reopening an open enquiry at its current stage gives the wrong refusal
- Severity: High (raised at High because the case is a fixed-RP regression check; user impact is a misleading message, no data change) | Cases: V1-049 | Links: RP-05 (fixed)
- What happens: second `POST /crm/enquiries/e4937297…/reopen {"reason":"Client called back today"}` on a CONTACTED enquiry → 400 ENQUIRY_STAGE_UNCHANGED "The enquiry is already at CONTACTED."; with `stage:"ASSESSMENT"` → 409 ENQUIRY_NOT_LOST "Only a lost enquiry is reopened."
- What should happen: 409 ENQUIRY_NOT_LOST whenever the enquiry is not lost (RP-05 policy table).
- Root cause: `src/crm/enquiry-stage.policy.ts:94-97` runs the same-stage rule before the REOPEN rule at `:133`.
- Recommended fix: evaluate `cause === 'REOPEN' && from !== LOST` before the same-stage rule; add the case to the policy spec.
- Evidence: res-s1.jsonl `V1-049`, res-s2.jsonl `V1-049x`.

### QA-V1-018 — Referral settings silently clamp, drop or remove values, including the branch's standard private rate
- Severity: Medium | Cases: V1-005, V1-147, V1-150 | Links: RP-07 / JMAP-13 (rate part)
- What happens: standard rate −1 → 201 and the Greenwich rate is deactivated; 28.555 stored 28.56; minNoticeDays −5 / travelBuffer 500 / quoteValidDays 0 stored 0 / 90 / 1; unplacedLocationId of a non-existent branch stored; autoReplyDecisions [YES, NO, BOGUS] stored [YES]; every response "Request successful". (All values were restored after the test.)
- What should happen: 400 naming each value and its range; a rate is removed only by an explicit action; the response says what was dropped.
- Root cause: `src/referral-mailbox/referral-mailbox.controller.ts:48-64` (no Min/Max/maxDecimalPlaces/IsIn); `src/referral-mailbox/referral-automation.service.ts:229-266` clamps, filters and treats `!(rate > 0)` as remove.
- Recommended fix: validate ranges and decimals in the DTO from one settings schema, check the branch exists, refuse unknown decisions, add an explicit `remove:true` for a rate; rate changes go through RP-07 maker/checker with history.
- Evidence: res-s10.jsonl.

### QA-V1-014 — System status changes on quotes leave no audit row
- Severity: Medium | Cases: V1-164, V1-100, V1-006 | Links: RP-08 / RP-50 (open)
- What happens: lazy expiry writes the "Quote expired" event and no AuditLog row; supersession of a SENT version by a later send or acceptance writes no audit row.
- Root cause: `src/crm/quotations/quotations.service.ts:716-743` (expiry on read) and `:2033-2057` (supersede on send) bypass the guarded writer's audit.
- Recommended fix: route every status change through the guarded writer (`:1431-1451`) that writes event and audit together (actor SYSTEM where none); expire by scheduled job (RP-08).
- Evidence: res-s8.jsonl `V1-164`, res-s7.jsonl `V1-100`.

### QA-V1-015 — Funding confirmation double-writes under concurrency; quote PDF downloads are not logged
- Severity: Medium | Cases: V1-174, V1-168 | Links: RP-50 (open)
- What happens: two parallel confirms → two "Funding confirmed" events and two audit rows. A SENT quote PDF downloaded by coordinator@ → no AuditLog and no ExportLog row. (A DRAFT PDF is refused with 409.)
- Root cause: `src/crm/quotations/quotations.service.ts:2622-2688` read-then-update; `src/crm/quotations/quotations.controller.ts:335-355` streams the PDF with no data-access/export log.
- Recommended fix: `updateMany where status='PENDING_APPROVAL'`, event/audit only when one row changed; log each PDF download in the central export log.
- Evidence: res-s7.jsonl, res-s8.jsonl.

### QA-V1-017 — Quotes can be created, approved and sent on a lost enquiry, and created on a won one
- Severity: Medium | Cases: V1-116 | Links: JRY-164 (partly fixed)
- What happens: LOST enquiry b65dd5b8: create 201, approve 201, send 201, enquiry stays LOST. WON enquiry cc7487cc: create 201.
- Root cause: `src/crm/quotations/quotations.service.ts:1236-1290` (create) and `:1806-1830` (send) do not check the stage, unlike acceptance (`:2385-2387`).
- Recommended fix: 409 "This enquiry is lost. Reopen it first" on create/approve/send (no override; reopen is the route); on WON only an explicit amendment quote (RP-19).
- Evidence: res-s8.jsonl.

### QA-V1-003 — Impossible, future and non-ISO dates are accepted and rolled over
- Severity: Medium | Cases: V1-036, V1-091 | Links: New
- What happens: enquiry DOB 2030-01-01 stored; DOB 1940-02-30 stored 1940-03-01; quote start 2027-02-29 stored 2027-03-01; validUntil 2026-02-30 stored 2026-03-02 (also in the past).
- Root cause: `src/crm/dto/create-enquiry.dto.ts:64-67, 207-215` (`@IsString`) with `new Date()` in `src/crm/crm.service.ts:224-230`; `src/crm/quotations/dto/quotation.dto.ts:309-327` (`@IsDateString()` non-strict) parsed in `quotations.service.ts:1036-1042`.
- Recommended fix: one shared strict date-only validator (YYYY-MM-DD, real calendar day, round-trip) plus field rules (DOB not future; valid-until not before today) on all journey DTOs.
- Evidence: res-s3.jsonl, res-s4.jsonl.

### QA-V1-009 — Send and response records accept empty keys and impossible dates
- Severity: Medium | Cases: V1-098, V1-102 | Links: New
- What happens: send with `idempotencyKey:""` recorded (the same "" on another version → 409 "This send key was used for another quotation"); `sentAt` 2027-06-01 and `followUpDate` 2026-01-01 stored; ACCEPTED with `respondedAt` 2027-12-01 or 2020-01-01 → acceptedAt set to those dates.
- Root cause: `src/crm/quotations/dto/quotation.dto.ts:473-523, 548-551`; `src/crm/quotations/quotations.service.ts:1814-1849, 2370-2373`.
- Recommended fix: key required and non-blank; sentAt not future; follow-up not past; respondedAt between sentAt and now; back-dating beyond a configurable window needs a Manager+ override with reason.
- Evidence: res-s4.jsonl.

### QA-V1-002 — Enquiry names may be blank or whitespace
- Severity: Medium | Cases: V1-029 | Links: New
- What happens: `{firstName:"   ", lastName:""}` → 201, ENQ-2026-0120, names stored raw.
- Root cause: `src/crm/dto/create-enquiry.dto.ts:54-62` (no trim/`@IsNotEmpty`); `src/crm/crm.service.ts:660-661`.
- Recommended fix: trim then `@IsNotEmpty()` on both names in create and update DTOs.

### QA-V1-005 — Business rules enforced only in the admin form, not in the API
- Severity: Medium | Cases: V1-119, V1-120, V1-114 | Links: New
- What happens: hoursPerWeek 0 → 201 (form needs > 0); REFERRAL with no referring organisation → 201 (form requires it); a 10 h/week quote on an enquiry asking for 5 h → saved and approved.
- Root cause: `src/crm/dto/create-enquiry.dto.ts:193-205`; `src/crm/crm.service.ts:653-658`; `src/crm/quotations/quotations.service.ts:1084-1186`; the rules live only in `admin:src/features/crm/components/EnquiryForm.tsx:299-306` and `admin:src/features/crm/components/quote-editor/VisitPatternBuilder.tsx:426-444`.
- Recommended fix: enforce each rule in the API and serve it to the form; the over-hours limit is a quote setting with a Manager+ override and reason stored on the version.

### QA-V1-023 — "Cancel quote" cancels a sent quote with one click
- Severity: Medium | Cases: V1-082 | Links: New
- Root cause: `admin:src/features/crm/components/quote-editor/QuoteReviewPanels.tsx:544-550` calls `run('cancel', …)` directly; the API cancel takes no reason.
- Recommended fix: confirmation naming the version and its effect, default focus on "Keep quote", required reason stored and audited by the API.

### QA-V1-024 — The enquiry form and the quote editor lose typed changes with no warning
- Severity: Medium | Cases: V1-061, V1-077 | Links: New
- Root cause: `admin:src/features/crm/pages/QuotationEditorPage.tsx:433` only shows "Unsaved changes"; `admin:src/features/crm/components/EnquiryForm.tsx:606-613` and `admin:src/features/crm/pages/EnquiryNewPage.tsx:27` navigate at once; no blocker or beforeunload (compare `admin:src/features/service-users/visit-plan/components/VisitPlanUnsavedChangesGuard.tsx:11-35`).
- Recommended fix: reuse the shared unsaved-changes guard (router blocker + beforeunload) on both pages.

### QA-V1-020 — CRM and quote controls without accessible names; information only in title or by drag
- Severity: Medium | Cases: V1-033, 035, 038, 051, 090, 123, 126, 135, 136, 145, 167, 170, 172, 175 | Links: New (V1-126 also RP-17)
- What happens: board search (placeholder only) and two selects unnamed; stages move only by drag; won-card blocker, owner and disabled-button reasons only in `title`; "Change stage", Mark-as-lost fields, activity note, legacy review, compare select and agreement input unlabelled; "0d" unexpanded; new-tab links unannounced; folder tabs without arrow keys; nine fix buttons all "Add on profile".
- Root cause: `admin:src/features/crm/pages/EnquiryBoardPage.tsx:131-145, 173-228, 407-441`; `admin:src/features/crm/pages/EnquiryDetailPage.tsx:524-536, 565-580, 644-681, 898-913`; `admin:src/features/crm/components/quote-editor/QuoteReviewPanels.tsx:790-796, 817-850`; `admin:src/features/crm/components/QuoteSummaryCard.tsx:53-80`; `admin:src/features/crm/components/DuplicateWarning.tsx:46-91`; `admin:src/features/crm/pages/ReferralInboxPage.tsx:786-821`; `admin:src/features/crm/pages/QuoteServiceUserPage.tsx:102-140, 387-418`.
- Recommended fix: shared labelled form primitives everywhere (`htmlFor`/`aria-label`), blockers and disabled reasons as visible text or `aria-describedby`, a keyboard "Move to…" action on cards, roving tabindex on tablists, row-specific button names, and an axe check in the CRM e2e suite.

### QA-V1-021 — Board filters are lost on return, and the inbox detail is out of view on a phone
- Severity: Low | Cases: V1-032, V1-149 | Links: New
- Root cause: `admin:src/features/crm/pages/EnquiryBoardPage.tsx:245-246, 404-463` keeps tab, search and filters in React state; `admin:src/features/crm/pages/ReferralInboxPage.tsx:783-786, 831-843` stacks list and detail with no scroll or panel at narrow width.
- Recommended fix: keep board state in URL search params; at narrow width open the email as a panel or scroll it into view.

### QA-V1-022 — Dead ends and inconsistent formats on the quote → person path
- Severity: Low | Cases: V1-095, V1-161, V1-169, V1-177 | Links: RP-19 (V1-095)
- Root cause: blockers as plain text (`admin:src/features/crm/pages/QuoteServiceUserPage.tsx:744-752, 988-997`); "Not set up" with no route (`admin:…/QuoteReviewPanels.tsx:181-210`); `toFixed(2)` money (`admin:src/features/crm/components/ConvertEnquiryDialog.tsx:165`, `admin:src/features/service-users/care-start/OriginEnquiryCard.tsx:38`); no back link on "Quotation not found" (`admin:src/features/crm/pages/QuotationEditorPage.tsx:803-809`).
- Recommended fix: each blocker links to its fix; say where email sending is configured (or who to ask); one shared `formatMoney` (en-GB); add "Back to enquiries & referrals".

### QA-V1-019 — One action with several names and two entry behaviours
- Severity: Low | Cases: V1-048, V1-092 | Links: RP-17
- Root cause: `admin:src/features/crm/pages/EnquiryDetailPage.tsx:538-539, 594-637`; `admin:src/features/crm/components/QuoteSummaryCard.tsx:112-124`; `admin:src/features/crm/pages/QuoteServiceUserPage.tsx:1020-1028`.
- Recommended fix: one action "Convert to service user" that always opens the checklist page.

### QA-V1-013 — Concurrent revise shows staff a raw database message
- Severity: Low | Cases: V1-106 | Links: New (settles C11)
- What happens: loser of two parallel revises → 409 "Unique constraint failed: quotationId, versionNumber"; exactly one V2.
- Root cause: `src/crm/quotations/quotations.service.ts:1721-1747` checks for an open draft without a lock; the exception filter passes the constraint text through.
- Recommended fix: lock the quotation row before the check; map the unique violation to "V2 is already being prepared — finish or cancel it first".

### QA-V1-011 — Refusal messages read "A expired / A accepted / A sent quotation"
- Severity: Low | Cases: V1-018, V1-076, V1-173 | Links: New
- Root cause: `src/crm/quotations/quote-workflow.util.ts:54-60` builds `A ${label} quotation…`.
- Recommended fix: status-label table with the right article.

### QA-V1-006 — Empty timeline notes are saved
- Severity: Low | Cases: V1-131 | Links: New
- Root cause: `src/crm/dto/note-enquiry.dto.ts:1-8` (`@IsString()` only).
- Recommended fix: trim + `@IsNotEmpty()`.

### QA-V1-025 — "Test referral posted … a copy was sent to <address>" is reported when nothing is sent
- Severity: Low | Cases: found while setting up V1-066/067 | Links: New
- What happens: `POST /referral-mailbox/test-email?mailboxId=<QA-V1-MB>` → 201 "…; a copy was sent to <copyRepliesTo address>" while mail is not configured (the send error is swallowed). The address is a real staff mailbox, so on a system with mail configured every QA test referral would email it.
- Root cause: `src/referral-mailbox/referral-mailbox.service.ts:563-577` builds the message regardless of the send result; recipients come from shared settings (`:614-619`).
- Recommended fix: report the real outcome and route webhook-mailbox test copies through Message delivery (held outside production), as the Gmail path does (`:589-594`).

### Known items confirmed (linked, not re-logged)
RP-01 (V1-073), RP-07 / JRY-20 (V1-013), RP-08 / RP-20 (V1-011, V1-018), RP-17 (V1-030, V1-159), RP-43 (V1-153), RP-49 (V1-071), JRY-09 (V1-058), JRY-167 (V1-133), RP-19 (V1-023 by code).

## 4. Case results

Format: `case | priority | result | evidence | finding`. Ids in brackets are record ids (prefix shown).

- M1 lif | undefined | Not run | not recorded |
- M1 sha | undefined | Not run | not recorded |
- M2 lif | undefined | Not run | not recorded |
- M2 sha | undefined | Not run | not recorded |
- V1-001 | P1 | Pass | 1→400 ENQUIRY_STAGE_UNCHANGED; 2→400 ENQUIRY_WON_NEEDS_CONVERSION; 3→409 ENQUIRY_LOST_REOPEN; 4→409 ENQUIRY_WON_TERMINAL; 5→400 enum; event/audit counts unchanged (A dda979d7, B 4d474189, C 3133c5a2) | 
- V1-002 | P1 | Pass | 400 ENQUIRY_WON_NEEDS_CONVERSION with Convert/Request conversion wording; stage OFFER and stageChangedAt unchanged; events 2→2, audit 2→2 (28de8c2c) — UI: dragging open card 6f7823f3 onto Won (manager with service_users.create) opens the 'Convert to service user' dialog instead of moving | 
- V1-003 | P1 | Pass | API: LOST/OTHER, LOST/PRICE, OFFER → 409 ENQUIRY_WON_TERMINAL ('…discharge the person from their record.'); PATCH assessmentAt 200, stage stays WON; one CONVERSION stage audit only (864ebe42). UI won page e19e434e: no stage controls, no Mark as won / lost, 'Converted to a service user, so the stage no longer changes…' and 'View service user' (V1-003-won-page.png). IA submit (L4 step 3) not run (V3 flow) | 
- V1-004 | P1 | Fail | WON enquiry with person 66807a87: DELETE → 200 'Enquiry deleted' (deletedAt set, stage WON, convertedServiceUserId kept); person's originEnquiry now null; GET quotations → 404 'Enquiry not found'; in a rolled-back transaction a second enquiry could be linked to the same person (partial unique index covers live rows only). Enquiry with a SENT quote and an open follow-up (deleted by the QA-V1 Coordinator): 200, version stays SENT, follow-up stays OPEN, quote routes 404 (24b9d4f1, 082ebd45) | RP-48 (QA-V1-016)
- V1-005 | P1 | Fail | No standard rate existed, so one was created for Greenwich (£28.50, 201). hourlyRate -1 → 201 'Request successful', the Greenwich rate silently deactivated (GET standardRates []), auto-quotes would fall back; 28.555 → 201, stored 28.56 (rounded, not refused); 'abc' → 400 'hourlyRate must be a number…'. The QA rate was removed afterwards (hourlyRate null → inactive) and the settings returned to their earlier state | RP-07 / JMAP-13 (QA-V1-018)
- V1-006 | P1 | Pass | 3 rounds, two managers accept QA (£120) and QB (£96) at once: one 201 'Response recorded', the other 409 'This quotation was changed by someone else — reload it'; end state exactly one ACCEPTED and the other SUPERSEDED, pointer = the winner, one enquiry_quote_response_recorded row. The case's 'both 200, later commit wins' is not how the code serialises: the first acceptance supersedes every other open version, so the second finds its version gone and is refused. One agreement either way. Gap noted: no audit row for the SENT→SUPERSEDED move of the loser (see V1-100) (e267680f, b502d172, 64178a3f) | 
- V1-007 | P1 | Pass | Same version accepted twice at once: one 409 'changed by someone else', one 201; one ACCEPTED version, one response row, one 'Quote accepted' event, one enquiry_quote_response_recorded row (d1840489) | 
- V1-008 | P1 | Fail | 28.555 → 400 (max 2 dp) OK; null → saved, preview issue 'Set the hourly rate for this quote', submit 400 OK; '' → 400 (not converted to 0) OK. hourlyRate 0 → 200 'Draft saved', weekly £0.00, preview issues [], submit 201: a £0 quote can be issued | RP-19 (QA-V1-008)
- V1-009 | P1 | Pass | In a rolled-back transaction: UPDATE second version to ACCEPTED → 23505 unique violation 'Key (enquiryId)=(…) already exists' (one-accepted index); UPDATE enquiryId=gen_random_uuid() → trigger put it back to the quotation's enquiry (cbe91116) | 
- V1-010 | P1 | Pass | Issue refused with every expected message: over 100%; 'add up to 110%'; 'Funding (£1000.00/week) is more than the weekly total (£106.90)'; private with LA → 'choose Mixed'; mixed with client only → 'needs at least one local authority, NHS or other funder'; -1 and 33.333 → 400 at the DTO (RP-21 regression holds) | 
- V1-011 | P1 | Fail | Seeded coordinator@ (crm.read only) → 403 (case role cannot write quotes). As om.greenwich: PATCH fundings with status CONFIRMED → 200 'Draft saved'; DB rows LOCAL_AUTHORITY CONFIRMED 60.00 and PRIVATE_CLIENT CONFIRMED 40.00; no 'property status should not exist' (version e5ddd4c0) | RP-08 / RP-20
- V1-012 | P1 | Fail | 1 → issue 'Loyalty: enter 0–100% or a £ amount' OK; 3 → 'Mileage: enter the rate per mile' OK; 4 → 'Set-up fee: enter an amount' OK. 2 → £500 discount on a £106.90 week: weekly £0.00, preview issues [], submit 201 with no warning. 5 → isPercentage 'false' stored true: weekly £96.21 (10% off) instead of £96.90 (£10 off) | RP-19, QA-V1-007
- V1-013 | P1 | Fail | om.greenwich created a quote with a manual weekly price and a 10% discount, submitted it and approved it alone: submit 201, approve 201; createdById = submittedForApprovalById = approvedById = om.greenwich (7781bdf2). Second-manager step not needed because self-approval was allowed | RP-07 / JRY-20
- V1-014 | P1 | Pass | Two parallel sends with one key: '201 External send recorded' and '201 Already recorded'; one communication row with the key; version SENT; one 'Quote sent' event, one enquiry_quote_sent row, one QUOTE_SENT stage move to OFFER (c180f284) | 
- V1-015 | P1 | Pass (API; UI accept covered by V1-088) | ACCEPTED with acceptedAt; Enquiry.acceptedQuotationVersionId = this version; stage stays OFFER; convertedServiceUserId null; no CONVERSION audit row; prerequisites listed (branch, assessment, funding, agreement) (60e4c32d) | 
- V1-016 | P1 | Pass | L1: EQ-b accepted → EQ-a V1 SUPERSEDED, the other draft quotation CANCELLED, pointer → EQ-b, event 'Accepted quote superseded — EQ-2026-0133 V1 replaced by EQ-2026-0134 V1', audit old ACCEPTED → new SUPERSEDED with newValues.supersededBy. L4: accepting Q3 V2 made Q1 V1 SUPERSEDED, Q1 V2 CANCELLED, Q2 V1 CANCELLED, Q3 V2 ACCEPTED within 9 ms of each other (one transaction). Setup note: 'Q3 V1 APPROVED and Q3 V2 SENT' cannot exist (sending V2 supersedes V1), so Q3 V1 was SENT then SUPERSEDED by the V2 send (20e13804, 0c114bea) | 
- V1-017 | P1 | Pass (not reproduced) | 20 fresh rounds of send (manager) and move to ASSESSMENT (second manager) at once: every round both 201, version SENT, stage OFFER, one communication row. The stage-race window the case describes did not open on this run; the code path (communication committed before the milestone CAS) is unchanged, so the risk stands but is not proven | 
- V1-018 | P1 | Fail | SENT version with validUntil injected to 2 days ago, list not read: ACCEPTED 201 'Response recorded' (402883d0). With the list read first the version became EXPIRED and acceptance → 409 'A expired quotation cannot become accepted' (grammar: 'A expired'); outcome depends on whether someone opened the list (38b1d3e4) | RP-08
- V1-019 | P1 | Pass | L: 409 'This enquiry is lost…', nothing written. W (converted, billing carried from V1): V2 accepted 201, V1 SUPERSEDED with event 'Accepted quote superseded'; quote-billing/apply → 409 'Billing was already carried over from a different version of the quote. Price changes go through a re-quote or a charge card amendment.'; quote-billing-check shows the old version V1 with status MATCHES. The amendment flow is the open RP-19 item (see V1-025) (6eb62d2c) | 
- V1-020 | P1 | Fail | 2 → 400 'Add an email or phone number for the person who pays' OK; 5 (superseded version) → 409 'This version is closed; record who pays on the current version' OK; 6 / L4 (billing carried) → 409 'Billing has already been set up from this quote; change the payer on the service user's Funding tab', clientPayerName and the private payer Funder (name, contactName, email) unchanged OK. 1 name '   ' → 200 'Payer recorded'; 3 email 'not-an-email' → 200; 4 address and postcode '   ' → 200, stored as empty strings. Step 7: 'SE10 9AA EXT' is 12 characters, not 13, so 200 is correct under MaxLength(12) (case text miscounts) (f04f46eb, 8fbaed01) | RP-19 (QA-V1-010)
- V1-021 | P1 | Pass (quote side live; invoice side Blocked) | Quote: Monday 30 min at £20.10/h (£10.05) with a 10% weekly discount → snapshot discountWeekly £1.01, weeklyTotal £9.04 (half-up; the £1.00 / £9.05 float result in the case's code reading did not occur) (d6265025). Invoice side not run live (needs a completed, reconciled visit and an invoice run, V5 billing setup); by code percentageDiscountAmount (billing/invoice-agreed-charges.util.ts:112-114) is Decimal half-up, which gives −£1.01 and £9.04, so quote and invoice agree | 
- V1-022 | P1 | Pass | PUT client-payer 200 'Payer recorded'; all clientPayer* fields stored; event 'Payer recorded — EQ-2026-0168 V1 — Fiona Daughter (Daughter)'; audit enquiry_quote_updated; no email/phone → 400; cancelled version → 409 'This version is closed…' (bed99bc2) | 
- V1-023 | P1 | Blocked (code reading supports the defect) | Needs a branch charge card with a 20% VAT treatment and an invoice run over billed visits (V5 billing setup), not built here. Code: billing/invoice-runs.service.ts has no VAT handling at all (no 'vat' term), while the quote adds VAT into weeklyTotal (quote-pricing.util.ts) and the carry-over divides funder £ amounts by that VAT-inclusive weeklyTotal (quote-billing-carry-over.util.ts:386-398). Expected-to-fail stands unverified live | RP-19
- V1-024 | P1 | Pass | Council referral with an all-client quote: readiness blocker FUNDING_TYPE_MISMATCH; PUT reason 200 'Reason recorded', reason/byId/at stored, event 'Client pays recorded', blocker cleared (ready true); self-funded enquiry → 400 'The enquiry's funding type is not council, NHS or direct payment; no reason is needed' (19862db2) | 
- V1-025 | P1 | Fail | Pointer moves to Q2 V1 and FX V1 SUPERSEDED with one audit row OK; convert with Q2 → 201 billing.status OTHER_VERSION_APPLIED, no new funding line or card (1→1, 1→1) OK; apply (with and without quotationVersionId) → 409 'Billing was already carried over from a different version…' OK. But GET quote-billing-check → status MATCHES against the superseded V1 (£120.00) while the accepted agreement is Q2 (£130.00): staff are told billing matches the quote (3a242382, person 61594356) | RP-19
- V1-026 | P1 | Pass | Converted with createCarePackage:false (no plan). 3 parallel care-package calls: one 201 'Draft care package created' (created:true), two 409 'The care package is already being created — reload in a moment'; one plan e085dc7c DRAFT; convertedVisitPlanId = that plan; one 'Draft care package created' event; audits service_user_visit_plan_created + enquiry_quote_converted ×1 (f444ecd7). See C15 for the status codes | 
- V1-027 | P1 | Pass | After injecting convertedVisitPlanId NULL and convertedAt −11 min: care-package → 201, same plan e085dc7c relinked, still one plan; audit 'Draft care package recovered from EQ-2026-0176 V1'; one new event. Response message reads 'Draft care package created' (created:true) rather than saying it was recovered – wording only | 
- V1-028 | P2 | Pass (API; form submit not driven) | 201 'Enquiry created', ENQ-2026-0118, kind ENQUIRY, stage NEW, urgency ROUTINE, source FAMILY; one event 'Enquiry created'; audit enquiry_created recordType Enquiry 'Enquiry ENQ-2026-0118 created' | 
- V1-029 | P2 | Fail | POST {firstName:'   ', lastName:''} → 201 'Enquiry created', ENQ-2026-0120 consumed, names stored raw ['   ',''] (230f521f) | QA-V1-002
- V1-030 | P2 | Fail | As Super Admin: H1, breadcrumb (Home / CRM / Enquiries & Referrals) and tab title 'Enquiries & Referrals – CareAdmin'; the sidebar CRM child is 'Enquiry' and the Service Users › People shortcut is 'Enquiries' (Sidebar.tsx:581, :247); the board tab 'Enquiries' (276) means enquiries only beside 'Referrals' (48). Three names for one page (scratch/V1/V1-030-crm.png) | RP-17
- V1-031 | P2 | Pass | 201 'Referral created', kind REFERRAL, organisation/role/reference stored; referralDate is stored only when sent (fixture body sends none, so null); event 'Referral created'; audit 'Referral ENQ-2026-0119 created' (4aa7320f) | 
- V1-032 | P2 | Fail | Referrals tab + search 'QA-V1-UI' ('2 of 48'); open a card; 'Back to enquiries & referrals' → /crm with search empty and tab reset; browser Back → same (filters are React state, not in the URL) | QA-V1-021
- V1-033 | P2 | Fail | /crm toolbar: search input has only placeholder 'Search name, ref, contact, postcode, referrer…' (no label/aria-label); the two native selects (sources, urgency) have no label, aria-label or labelledby; 'Follow-up overdue' checkbox is inside a label (OK) | QA-V1-020
- V1-034 | P2 | Pass | Name+DOB lists ENQ-2026-0142 (id, ref, name, stage); phone 07700900333 matches; name with no DOB matches; converted person QA-V1-062 listed under serviceUsers with DOB. (Phone matching fails when the stored number has spaces: see V1-133 / JRY-167) | 
- V1-035 | P2 | Fail | Hint reads only 'Drag a card to another column to change its stage.'; cards are plain links (no keyboard move, no aria description); Enter opens /crm/:id where Change stage › Update exists | QA-V1-020
- V1-036 | P2 | Fail | banana → 400 'Invalid date'; DOB 2030-01-01 → 201 stored 2030-01-01; DOB 1940-02-30 → 201 stored 1940-03-01 (silent roll-over); requestedStartDate yesterday → 201 (allowed); nextFollowUpAt '31/12/2026' → 400 'Invalid date' (not parsed in US order) | QA-V1-003
- V1-037 | P2 | Pass | 10 rounds as QA-V1 Coordinator: 8 rounds one 201 + one 409 ENQUIRY_STAGE_CHANGED_MEANWHILE, 2 rounds both 201 serially (CONTACTED>ASSESSMENT then ASSESSMENT>OFFER); audit chain shows each oldValues.stage = actual from-stage, never two rows from the same stage in a round (2275486b) | 
- V1-038 | P2 | Fail | Won card e19e434e shows 'Onboarding: Assessment · 0d' (RP-16 regression holds); the blocker 'Assessment: No initial assessment' is only a title attribute, the card has no aria-label/aria-describedby, and '0d' is not expanded to days | QA-V1-020
- V1-039 | P2 | Fail | All five created 201 with ids that match no row: locationId (031e684c, stored 00000000-…-0001, invisible to every branch user), ownerId (244a0080), assessorId (cea4b5c8), fundingTypeId (6420c71c), carePlanFormIds (c17c7f71) | QA-V1-004
- V1-040 | P2 | Pass | 20 fresh rounds: the PATCH with assessmentAt always 200 and assessmentAt saved; the hand move got 409 ENQUIRY_STAGE_CHANGED_MEANWHILE in 18 rounds and 201 in 2; the booking was never lost (expected-to-fail did not reproduce on this run) | 
- V1-041 | P2 | Pass | 200, stage ASSESSMENT, events 'Assessment booked' (8 Dec 2026, 10:00 · at Home) and 'Moved to ASSESSMENT' note 'Assessment booked', audit cause ASSESSMENT_BOOKED. 'with <assessor>' appears only when assessorId is a user id (the test passed an employee id, which is accepted without a check, see V1-039) (1a5c788a) | 
- V1-042 | P2 | Pass | PATCH locationId null → 400 'An enquiry must keep the branch that received it'; '' → 400 'locationId must be a UUID' (refused, message differs from the case text); branch user with no locationId → 201 Greenwich; Super Admin with none → 400 'Choose the branch that received this enquiry'; branch unchanged (91c9eb6f) | 
- V1-043 | P2 | Pass | Won card e19e434e dropped on Contacted: error toast 'Move refused — This enquiry became a service user, so its stage no longer changes. To end their care, discharge the person from their record.'; card stays in Won (V1-043-drag-won.png) | 
- V1-044 | P2 | Pass | Steps 1-4 all 400 with the expected messages, nothing written (counts 2/2→2/2); step 5 201 LOST; L4 as QA-V1 Coordinator: steps 1-2 400, step 3 201, audit newValues {stage LOST, lostReasonCode OTHER, lostReason 'Moved abroad'} (7616d35f, a459fbca) | 
- V1-045 | P2 | Pass | As QA-V1 CRM-only (crm.read + crm.manage): drop of sent-quote card 513d1d39 on Won opens 'Ask for QA-V1-L1 QA-V1-UI-Sent to be converted' explaining the permission; 'Note for them (optional)' labelled textarea; submit → toast 'Conversion requested — 7 task(s) raised.'; detail page shows 'Request conversion' (no Mark as won) (V1-045-request.png) | 
- V1-046 | P2 | Pass | OFFER 201, CONTACTED 201 (note kept), same stage 400 ENQUIRY_STAGE_UNCHANGED; audit causes MANUAL, MANUAL (25d54159) | 
- V1-047 | P2 | Pass | N=6 open tasks → after convert 6 DONE, 0 open; WON; one enquiry_stage_changed cause CONVERSION and one enquiry_converted with newValues.quotationVersionId = v, 10 ms apart in the same transaction (a0b71ef4) | 
- V1-048 | P2 | Fail | On open enquiry 6f7823f3 as Super Admin both 'Mark as won' and 'Create service user' open the same dialog titled 'Convert to service user' (V1-048-actions.png) | RP-17 (QA-V1-019)
- V1-049 | P2 | Fail | Steps 1-5 as expected (1 DTO min length, 2 trimmed-length message, 3-4 DTO enum, 5 201 at CONTACTED, lost reason cleared, audit enquiry_reopened oldValues stage LOST/PRICE). Step 5 repeat: 400 ENQUIRY_STAGE_UNCHANGED 'The enquiry is already at CONTACTED.' instead of 409 ENQUIRY_NOT_LOST; with stage ASSESSMENT the same call gives 409 ENQUIRY_NOT_LOST (e4937297, 9ab661f3) | QA-V1-001
- V1-050 | P2 | Pass | 3 parallel calls: one 201 requested:true, two 201 'already requested'; 6 open tasks (not 18); 1 event, 1 audit (bff2f941) | 
- V1-051 | P2 | Fail | 'Change stage' label has no htmlFor and the native select has no id/aria-label (accessible name empty) | QA-V1-020
- V1-052 | P2 | Pass (UI) | 201 LOST, lostReasonCode PRICE, event 'Moved to LOST' note 'Price / cost — Chose cheaper agency' (label is 'Price / cost', case text says 'Price'), audit enquiry_stage_changed (d9d1f8fb) — Lost page shows 'Lost enquiries move again only when a manager reopens them, with a reason.' and Reopen enquiry; the Change stage block is hidden (class hidden) | 
- V1-053 | P2 | Pass | 1→409 no visit booked; 2→409 not happened yet; 3→400 enum; 4→201 NO_SHOW then 201 ATTENDED, two events, audit oldValues NO_SHOW; 5→409 decided; 6→outcome null, stage ASSESSMENT. Success code is 201 (see C3) (C f5c0be51, D 03c1f11a) | 
- V1-054 | P2 | Pass | 10 parallel creates all 201; ENQ-2026-0072..0081 contiguous, no duplicates; 10 enquiry_created audit rows | 
- V1-055 | P2 | Pass | move to NEW 409 ENQUIRY_LOST_REOPEN; reopen 201 'Enquiry reopened' at CONTACTED, lost fields null, event 'Reopened: …', audit enquiry_reopened oldValues {LOST, PRICE, 'Chose cheaper agency'} metadata.reason. L4: step 2 (role without crm.enquiries.reopen) 403 'Insufficient permissions' from the permission guard (the policy code ENQUIRY_REOPEN_FORBIDDEN is never reached from this route); step 3 400 DTO; step 4 400 DTO enum (see C2); counts unchanged 3/3; step 5 201 ASSESSMENT, lost fields null, one 'Moved to ASSESSMENT' event 'Reopened: Family called back today', one enquiry_reopened row with oldValues LOST/PRICE/'Too dear' (d9d1f8fb, f4333ecc) | 
- V1-056 | P2 | Fail | 5 rounds of convert (manager) and DELETE (second manager) at once: 4 rounds ended with person created and linked AND stage WON AND enquiry deleted (convert 201, delete 200) – the state the case forbids; 1 round delete first and convert 404. No duplicate person in any round (RP-11 holds) | RP-48 (QA-V1-016)
- V1-057 | P2 | Pass | 1→409; 2→201 'Assessment visit recorded as not happened: book it again', outcome NO_SHOW, byId = om.greenwich, event note '7 Dec 2026, 05:15 · Nobody home · Book the visit again', 1 audit row; 3→outcome fields null. L4 (inject in UTC) 409 / 201 / cleared. UI row checked in UI batch (8c385b0e, 5fa990c0) | 
- V1-058 | P2 | Fail | /crm/new?kind=REFERRAL, empty submit → one toast 'First and last name are required. Please try again or contact support…'; focus stays on 'Create referral'; 0 aria-invalid fields, 0 required/aria-required inputs; after names, next toast 'Enter the referring organisation' (one at a time) (V1-058-form.png) | JRY-09
- V1-059 | P2 | Pass | 201 {requested:true, openTasks:6}; 6 RoleTask rows OPEN, link /crm/<id>, due 9 Dec, Greenwich, title 'Convert QA-V1-L1 QA-V1-059 (ENQ-2026-0098) to a service user'; event + 1 audit; repeat 'Conversion already requested'; after convert all 6 DONE (df52d88b) | 
- V1-060 | P2 | Blocked | Needs automatic enquiry creation from a read email (AI not configured) and two API processes; only one API process (shared, not to be restarted) | 
- V1-061 | P2 | Fail | EnquiryForm.tsx / EnquiryNewPage.tsx have no unsaved-changes guard or beforeunload (only the visit plan has VisitPlanUnsavedChangesGuard); Cancel and sidebar navigate away at once (code reading; not driven in the browser) | QA-V1-024
- V1-062 | P2 | Pass | Second convert without key: 201 created:false, same serviceUserId dafd4765, stage WON, one person, one 'Moved to WON' event (9622973b) | 
- V1-063 | P2 | Blocked | Needs a referral email with a drafted reply (AI drafting not configured) and a mail provider to send it (not configured) | 
- V1-064 | P2 | Pass | Start initial assessment (POST /initial-assessment) → Pre-admission person e6037bf1; PATCH enquiry lastName/postcode → person lastName 'QA-V1-064-Corrected' and address postcode SE10 9ZZ. After activation with an override (Active), PATCH lastName again → person unchanged (sync only while Pre-admission) (080e04c1) | 
- V1-065 | P2 | Pass | 129-char key → 400 'Idempotency-Key is at most 128 characters', enquiry still NEW; same key twice on A → same body content (jsonb key order differs only) and one person; key on B → 409 'This Idempotency-Key was already used for a different request'; same key on A /pre-admission → 409; key '   ' → treated as no key (201). L4: E2 convert with K → 409, E2 stays NEW, no person; E1 initial-assessment with K → 409 | 
- V1-066 | P2 | Blocked | Test referral posted to the QA-V1-MB webhook mailbox (201), but AI reading is not configured: the email goes to FAILED with 'AI is not set up', so it never reaches READ and 'Create enquiry' cannot be exercised | 
- V1-067 | P2 | Blocked (partly run) | AI reading is not configured on this QA API (aiConfigured false; 'Read again' → 503 'AI is not set up. Add AI_API_KEY…'), so no email reaches READ: steps 1 and 3 cannot be set up. Ran: unread email → 400 'This email has not been read yet. Use "Read again" first.' (step 2 OK); {} → 400 'locationId must be a UUID' (step 4 OK); not-a-uuid → 400 'Validation failed (uuid is expected)' (step 5 OK); a dismissed (unread) email gives the 'not read yet' 400, so the dismissed check could not be reached (QA-V1-MB mailbox, emails 4bde024a, e4948a3e) | 
- V1-068 | P2 | Pass | coordinator@ (crm.read) GET /referral-mailbox 200; no encryptedSecret / encryptedRelaySecret / webhookTokenHash / password / token values; only hasApiKey/hasPassword flags. Minimisation note: every mailbox (including other branches' and unplaced) with address, IMAP host/username fields and lastError is shown to any crm.read user | 
- V1-069 | P2 | Blocked | Admin rerun after the crash: the test email is FAILED/unread (AI reading not configured), so the 'No enquiry yet' box and branch picker are not shown; needs a read email | 
- V1-070 | P2 | Pass | Timeline in order: Enquiry created; Quote created (EQ-2026-0247 V1 (draft)); Moved to CONTACTED (EQ created); Quote approved; Quote sent; Moved to OFFER (sent); Quote accepted (by Fiona Daughter); Payer recorded; Converted to service user (created (accepted quote EQ-2026-0247 V1)); Moved to WON (accepted quote …); Draft care package created. Each stage event names its cause. UI Activity checked in UI batch (0710496c) | 
- V1-071 | P2 | Fail | GET /referral-mailbox/emails/4bde024a/attachments/0 as om.greenwich → 200 (docx, 10 KB; email unplaced, mailbox default Greenwich); no AuditLog row for the email (0 → 0) and the latest /audit-logs/data-access row is unchanged (an IA read from earlier) | RP-49
- V1-072 | P2 | Pass (partial) | Ctrl+K focuses input aria-label 'Find anything: people, records, pages, tabs and settings'; typing ENQ-2026-0322 lists 'QA-V1-L1 QA-V1-UI-Sent · ENQ-2026-0322'. Enter on the hit did not navigate in the headless run (URL stayed /crm) and 'new client' returned no options in the time waited – not confirmed either way | 
- V1-073 | P2 | Fail | /service-users/5f5b2815…/profile?tab=referrals › 'New referral' opens the per-person referral dialog (Referral source, organisation, contact, date…) – a separate referral model that never reaches CRM; /crm 'New referral' opens /crm/new?kind=REFERRAL (V1-073-profile-referral.png) | RP-01 / RP-17
- V1-074 | P2 | Pass | 201 'Quotation created', EQ-2026-0177 V1 DRAFT, proposedStartDate = enquiry requestedStartDate (2026-12-14), owner = om.greenwich (enquiry had no owner); event 'Quote created — EQ-2026-0177 V1 (draft)'; enquiry NEW → CONTACTED cause CONTACT_MADE; audit enquiry_quote_created (5d4a36ec) | 
- V1-075 | P2 | Pass | 8:00 and 24:00 → 400 'startTime must be HH:mm'; 0 and 1441 → 400 Min/Max; carers 5 → 400 Max 4; span 60 vs 45 → issue refused with the exact message; window before start → 'the time window must end after it starts (same day)'; overnight 22:00–07:00 540 min accepted and priced £1,282.50/week (540 min × 5 × £28.50/h) | 
- V1-076 | P2 | Pass | send on DRAFT → 409 'must be approved before it is sent', no communication; approve SENT → 409; cancel ACCEPTED → 409; revise DRAFT → 409 'Only an issued quotation can be revised…'; PATCH ACCEPTED → 409 'Accepted quotations cannot be edited…', rate still 24; event/audit counts 12/3 unchanged. Wording: 'A sent quotation…', 'A accepted quotation…' (article not matched to the vowel) (6bd8d07c) | QA-V1-011
- V1-077 | P2 | Fail | Editor shows 'Unsaved changes' (QuotationEditorPage.tsx:433) but there is no navigation blocker or beforeunload anywhere in the editor: Back, version switch, sidebar and refresh drop edits silently (code; the headless run did not find a time input to edit on the draft V2, so the exits were confirmed from code) | QA-V1-024
- V1-078 | P2 | Pass | [7] → 400 Max 6; [] weekly and ONE_OFF without dates saved, issue refused 'choose at least one day' / 'add the date of the one-off visit'; [1,1,3] stored [1,3] while preview says 'Morning: a day is listed twice' and the saved draft issues (inconsistency recorded as the case asks); ONE_OFF '2027-01-10T09:00:00Z' stored as date 2027-01-10 and issues | 
- V1-079 | P2 | Pass | 10 fresh PENDING_APPROVAL versions, approve (manager) and cancel (second manager) at once: every round 201 + 409, final APPROVED, exactly one APPROVED status audit row, no CANCELLED row | 
- V1-080 | P2 | Pass | PATCH rate 26 + Tea call weekdays → 200 'Draft saved'; weekly £151.20 → £222.30; still DRAFT, editable | 
- V1-081 | P2 | Pass | end before start → 400 'The proposed end date is before the start date'; valid before issue → 400 'Valid until is before the issue date'; effective to before from → saved, issue 'Morning: effective to is before effective from'; end = start → accepted | 
- V1-082 | P2 | Fail | Sent quote 513d1d39 › Review & Send shows 'Download PDF', 'Revise', 'Cancel quote'; Cancel quote calls run('cancel', 'Quotation cancelled') directly with no confirmation (QuoteReviewPanels.tsx:544-550) (V1-082-review.png) | QA-V1-023
- V1-083 | P2 | Pass | submit → PENDING_APPROVAL, pricingSnapshot with calculatedAt, issuedAt/issuedById, issueDate today, submittedForApprovalAt/ById; event 'Quote submitted for approval'; PATCH → 409 'Pending approval quotations cannot be edited — create a revision' (05798df6) | 
- V1-084 | P2 | Pass | approve on empty draft → 400 'Add at least one visit…', DRAFT; with visit → 400 'Set the valid-until date…', DRAFT; with validUntil → 201 APPROVED (3f8589a9) | 
- V1-085 | P2 | Pass | reject-approval → DRAFT, snapshot cleared, editable again; resubmit; approve {note:'OK'} → APPROVED with approvedAt, approvedById, approvalNote 'OK'; events 'Quote returned to draft', 'Quote approved'. UI buttons checked in UI batch | 
- V1-086 | P2 | Pass | 201 'External send recorded'; SENT; one communication RECORDED, sentAt now, subject 'Your care quotation EQ-2026-0194 V1'; enquiry CONTACTED → OFFER cause QUOTE_SENT; follow-up OPEN due 10 Dec and enquiry nextFollowUpAt 10 Dec (7409f724) | 
- V1-087 | P2 | Pass (no-mail branch only) | Mail sending is not configured on this QA system: send EMAIL → 400 'Email sending is not set up — record the send as external instead', version stays APPROVED. The 'mail set up' and 'provider fails' branches could not be run (no mail provider) | 
- V1-088 | P2 | Pass | Note under the form: 'Accepting marks this exact version. The enquiry is not marked Won automatically — create the service user to win it.'; Record response with Accepted on sent quote cfe207aa opens /crm/…/quotes/…/service-user headed 'Create service user — QA-V1-L1 QA-V1-UI-088' (V1-088-after-accept.png). The toast was not captured in the headless run | 
- V1-089 | P2 | Pass | manualChargePerVisit 15 without reason and with '   ' → 400 'Morning: give a reason for the manual charge', nothing saved; with 'Agreed with family' → saved with overrideById (om.greenwich) and overrideAt; -1 → 400 Min 0. The manual-price reason rule of RP-07 is in place (the rest of RP-07 is covered by V1-013) | 
- V1-090 | P2 | Fail | Accepted quote 3e34ecc7 › Responses: 'Create draft care package from accepted quote' disabled; reason 'Create the service user first' only in title, no aria-describedby, no visible text (V1-090-175-responses.png) | QA-V1-020
- V1-091 | P2 | Fail | PATCH proposedStartDate 2027-02-29 → 200, stored 2027-03-01; validUntil 2026-02-30 → 200, stored 2026-03-02 (also a valid-until date nine months in the past accepted on a draft); 2028-02-29 stored correctly (2c5c7daf) | QA-V1-003
- V1-092 | P2 | Fail | Enquiry 3e34ecc7 with an accepted quote: three buttons labelled 'Create service user'; the quote-bar one opens /crm/…/quotes/…/service-user (checklist page), the Actions one opens the 'Convert to service user' dialog at once; the checklist page's own button is 'Convert to service user' | RP-17 (QA-V1-019)
- V1-093 | P2 | Pass | PATCH approved → 409 'Approved quotations cannot be edited — create a revision'; revise → 201 'Draft V2 created'; second revise → 409 'V2 is already being prepared…'; revise on draft V2 → 409 'Only an issued quotation can be revised…' (00d12510) | 
- V1-094 | P2 | Pass (API step); step 2 Not run | Two parallel sends with different keys (EXTERNAL_EMAIL, as mail is not set up): one 201 'External send recorded', one 409 'This quotation was changed by someone else'; version SENT once, one QUOTE_SENT stage move; two communication rows RECORDED (k1 and k2), including the row of the request that answered 409 (c51319fa). Admin double-click (step 2) not driven; the editor reuses one key per click until the call settles (QuoteReviewPanels useRef) | QA-V1-012
- V1-095 | P2 | Fail | (a) accepted quote on no-branch enquiry 221d9dda: '12 things still missing — set the branch before creating the service user.' and 'Set the branch' as plain text with Convert disabled; no link to /crm/:id/edit (page links are only breadcrumb and ENQ ref). (b) sent quote: 'This version is not accepted. Record the client's acceptance on the quote first.', Convert disabled (V1-095-blockers.png) | RP-19 (QA-V1-022)
- V1-096 | P2 | Pass | send on DRAFT → 409 'must be approved before it is sent', no communication row; approve DECLINED → 409 'A declined quotation cannot become approved'; ACCEPTED on CANCELLED → 409 'A response cannot be recorded on a cancelled quotation' | 
- V1-097 | P2 | Pass | LOST enquiry: accept → 409 'This enquiry is lost. Reopen it before recording that the client accepted a quote.'; version stays SENT; pointer null; no response row (06bd7ad6) | 
- V1-098 | P2 | Fail | 1 → 400 'Email sending is not set up — record the send as external instead' OK; 2 → 400 recipientEmail must be an email OK; 5 → 400 key ≤100 OK. 3 → POST channel with idempotencyKey '' → 201 'External send recorded' (row stored with key ''), the same '' on another version → 409 'This send key was used for another quotation'; 4 → sentAt 2027-06-01 (future) and followUpDate 2026-01-01 (past) stored as given | QA-V1-009
- V1-099 | P2 | Pass | SENT version with internal note, approval note and manual override reason: preview keys are client-facing only (provider, number, dates, client/contact name, visits, extras, totals, rates, VAT label, funding, client liability, clientNotes, terms); none of the three secret strings, no creator email; PDF 200 application/pdf 118 KB saved as scratch/V1/V1-099.pdf (f394d68d) | 
- V1-100 | P2 | Pass | Q1 V1 changes requested → V2; V2 edited, submitted, approved, sent: Q1 V2 SENT, Q1 V1 SUPERSEDED with event 'Quote superseded — EQ-2026-0200 V1 replaced by V2'; Q2 V1 stays SENT; one enquiry_quote_sent row. As the case notes for M8: no audit row for Q1 V1's supersession (0) | QA-V1-014
- V1-101 | P2 | Pass | A: DECLINED, enquiry LOST, lostReasonCode CHOSE_ANOTHER_PROVIDER, stage cause QUOTE_DECLINED. B (markEnquiryLost:false): DECLINED, enquiry stays OFFER (1f982c91, 64d0d5b9) | 
- V1-102 | P2 | Fail | DECLINED without code → 400 'Choose why the quote was declined'; OTHER without detail → 400; nothing written (counts unchanged). ACCEPTED with respondedAt 2027-12-01 (future) → 201, acceptedAt 2027-12-01; respondedAt 2020-01-01 (before the send) → 201, acceptedAt 2020-01-01 | QA-V1-009
- V1-103 | P2 | Blocked | Needs a FAILED email communication, which needs a configured mail provider pointed at a dead port; mail sending is not configured on this QA API | 
- V1-104 | P2 | Pass | CHANGES_REQUESTED → V1 CHANGES_REQUESTED, V2 DRAFT returned in the response; events 'Quote changes requested — … · Only weekdays' and 'Quote revised — EQ-2026-0204 V2 (draft) from V1' (b9e378f3) | 
- V1-105 | P2 | Blocked | Quote email send needs a mail provider; send EMAIL → 400 'Email sending is not set up' (see V1-087), so no mail, recipient rule or capture can be checked | 
- V1-106 | P2 | Fail | 5 rounds of two parallel revises: one 201 'Draft V2 created', the other 409 with the raw database text 'Unique constraint failed: quotationId, versionNumber'; exactly one V2, never a V3. Not a 500 (the filter maps P2002 to 409; see C11) but staff see a database message instead of 'V2 is already being prepared — finish or cancel it first' | QA-V1-013
- V1-107 | P2 | Pass | 5 rounds of two parallel creates on an enquiry with a current quote: both 201 'Quotation created', exactly one current quotation, distinct EQ numbers; no 500 (C11) | 
- V1-108 | P2 | Pass | agreement 201 'Agreement recorded', agreementReceivedAt/byId/note stored; second call keeps the same date; prerequisite 'Agreement — Agreement recorded by staff'; on a SENT version 409 'Record the agreement on the accepted quotation'; after conversion the AGREEMENT gate reads 'Agreement recorded on the accepted quote 7 Dec 2026' (2a7aef46) | 
- V1-109 | P2 | Pass | SENT: agreement → 409 'Record the agreement on the accepted quotation'; confirm → 409 'Confirm funding on the accepted quotation (change a draft in Who pays)'. ACCEPTED: agreement twice 201/201, one agreement event; confirm ASC-1 twice 201/201, one 'Funding confirmed' event, CONFIRMED ref ASC-1; unknown funding → 404 'Funding not found on this quotation' (f530bacb) | 
- V1-110 | P2 | Pass | LA 100% PENDING_APPROVAL on accepted quote: confirm 201, CONFIRMED with reference LA-PKG-QA-V1, event 'Funding confirmed — … · ref LA-PKG-QA-V1 · Panel approved', prerequisite Funding pending → 'Confirmed', weekly unchanged £151.20; repeat changes nothing (a598f410) | 
- V1-111 | P2 | Fail | reason '          x' (10 spaces + x) → 200 'Reason recorded', stored 'x', readiness ready:true with clientPaysReason 'x' (FUNDING_TYPE_MISMATCH lifted by a one-letter reason); valid reason → 200 (19b6401a) | RP-19 (QA-V1-010)
- V1-112 | P2 | Pass | MIXED quote (Mon–Fri 09:00 60 min £24, Sat 10:00 30 min with weekend +50%, set-up £50, mileage 10 × £0.45, 5% discount, council FIXED £60): snapshot visits £138.00 (120 + 18), extras £4.50, discount £7.13 (half-up), net and weekly £135.37, one-off £50.00, client weekly £75.37; stored weeklyTotal 135.37, oneOffTotal 50.00, clientWeeklyLiability 75.37, VAT 0.00 match the snapshot (90f9d578) | 
- V1-113 | P2 | Pass (partial) | Accepted quote with assessmentAt 1 h ago: prerequisite 'Assessment visit date passed · record the outcome' (done false); after ATTENDED 'Assessment visit attended · submit the initial assessment'. The IA-submitted step (done:true) is V3's L1-M4-005 flow and was not run here (632f9dbd) | 
- V1-114 | P2 | Fail | Enquiry hoursPerWeek 5; PATCH a 2h×5 pattern (600 min/week) → 200; approve → 201 APPROVED. API has no hours check (the editor's overHoursMessage is UI-only) (dc721fcb) | QA-V1-005
- V1-115 | P2 | Pass | (a) council accepted 7795c0e5: rows 'Funding matches the enquiry', 'Who pays MISSING', funding row action 'Confirm funding', Convert disabled (V1-115a.png). (b) accepted 3e34ecc7: '11 things still missing — you can still create the service user and complete them later.', Convert enabled | 
- V1-116 | P2 | Fail | LOST enquiry b65dd5b8: create quote 201, approve 201, send 201 'External send recorded'; enquiry stays LOST. WON enquiry cc7487cc: create quote 201 (no amendment flag) | JRY-164 (QA-V1-017)
- V1-117 | P3 | Pass | 400 each: firstName ≤120, needs ≤10000, 'property stage should not exist', 'property convertedServiceUserId should not exist' | 
- V1-118 | P3 | Pass | PATCH kind ENQUIRY 200 'Enquiry updated'; organisation, role, reference, date all null; event 'Details updated'; audit enquiry_updated (bcf26a0a) | 
- V1-119 | P3 | Fail | 168 → 201; 168.01 → 400; -1 → 400; visits 24 → 201, 25 → 400, 1.5 → 400 integer. hoursPerWeek 0 → 201 while the admin form refuses 0 (EnquiryForm requires > 0): API and UI rules disagree | QA-V1-005
- V1-120 | P3 | Fail | Step 1 REFERRAL with no referringOrganisation → 201 'Referral created' (UI requires it); step 2 referral fields on an ENQUIRY dropped (null) – pass; step 3 back to ENQUIRY clears all four fields – pass | QA-V1-005
- V1-121 | P3 | Pass | kind=REFERRAL 27 rows all referrals; stage=NEW 40 rows all NEW; search QA-V1-REF- 5 rows all matching referral reference; search se10 (lower case) matches; newest first | 
- V1-122 | P3 | Pass | GET /crm/enquiries/summary (om.greenwich) total 324, open 235, won 76, lost 13, winRate 85, followUpsDue 5, lostByReason.PRICE 8; board cards show the same (324 / 235 / 76 / 85% '76 won · 13 lost' / 5). Note: the cards are still computed in the browser from the loaded rows (EnquiryBoardPage.tsx:47, 251), the JRY-162 design point; they agree on this data set | JRY-162 (note)
- V1-123 | P3 | Fail | Contacted card 54d2203f markup: days shown as bare '0d' with no label; owner is an empty span with title 'Unassigned' only. (No attachment on the QA card, so the nested span role=link was read from code EnquiryBoardPage.tsx:195-228) | QA-V1-020
- V1-124 | P3 | Pass | At OFFER: PATCH assessmentAt 200 and new quotation 201; stage stays OFFER; events 'Assessment booked','Quote created' only, no 'Moved to'; only the manual stage audit row (c06a9b8e) | 
- V1-125 | P3 | Pass | Events 'Follow-up scheduled' (Call daughter · due 6 Dec 2026, 09:00) and 'Assigned to Sophie Langley'; no 'Details updated'; followUpsDue 0 → 1 (c86a0016) | 
- V1-126 | P3 | Fail | Inline Mark as lost on referral 73de626c: reason select and details textarea have no accessible name (labels not associated); 'Confirm lost' disabled until a reason, still disabled for Other with no detail, label changes to 'Details (required)' (OK). Toast text is 'Enquiry marked lost' for a referral (EnquiryDetailPage.tsx:524-536) | RP-17 (QA-V1-020)
- V1-127 | P3 | Pass | Timeline 'Assessment booked — 15 Jun 2027, 00:30'; Plan › Assessment row '15/06/2027 00:30' (London, not 14 Jun) (e4852f7b) | 
- V1-128 | P3 | Pass | Drop on Lost opens 'Mark as lost — <name>' with focus inside; 8×Tab keeps focus in the dialog; Confirm lost disabled with no reason; Esc closes, card stays in Contacted. (The headless drag picked a neighbouring Contacted card, QA-V1-UI-TwoVer; behaviour is the same.) | 
- V1-129 | P3 | Pass | Seeded coordinator@ has crm.read only → 403 (case premise); run as QA-V1 CRM-only: 1→201 requested:true openTasks 6, repeat 201 'Conversion already requested' requested:false; 2→409 lost; 3→409 already converted; 4→400 max length (f0d7a877) | 
- V1-130 | P3 | Pass | Dialog 'Reopen QA-V1-L1 QA-V1-UI-Lost' with 'Reopen at' (Radix select, label for + aria-label) default Contacted and 'Why is it being reopened?' textarea labelled; help 'At least 10 characters.'; Reopen disabled at 5 characters, enabled at 12 (V1-130-reopen.png). Toast text read from code: '<name> reopened at Contacted' | 
- V1-131 | P3 | Fail | note '' → 201 'Note added' and note '   ' → 201, each writes an empty 'Note' event; {} → 400 'note must be a string'; 2001 → 400 max length (d7c46eda) | QA-V1-006
- V1-132 | P3 | Pass | 200, 29 rows, keys id and name only. Minimisation note: the list holds office users of every branch for a Greenwich-only coordinator | 
- V1-133 | P3 | Fail | Enquiry Dorothy Clarke 1938-04-02 phone '07700 900123' (ENQ-2026-0141): name case-insensitive match OK; DOB differs → no match OK; firstName only → empty OK; bad date → 400 'Invalid date' OK. Phone: '900123' empty (OK) but '+44 7700 900123' and even '07700900123' return no match against the stored spaced number | JRY-167
- V1-134 | P3 | Pass | 201 'Note added', event 'Note' with the text, audit enquiry_note_added (4cce86b9) | 
- V1-135 | P3 | Fail | /crm/new with Margaret / QA-V1-Okafor: role=status region 'This person may already be on the system', ENQUIRIES 'ENQ-2026-0337 · Margaret QA-V1-Okafor (New)', 'You can still save — check the records above first…' (OK); the link opens target=_blank with no new-tab wording or aria-label (V1-135-duplicate.png) | QA-V1-020
- V1-136 | P3 | Fail | Activity note input has only placeholder 'Add a note…' (no label); Enter adds the note and it appears in the timeline | QA-V1-020
- V1-137 | P3 | Pass | DELETE 200 'Enquiry deleted'; GET 404 'Enquiry not found'; not in list; deletedAt set, isActive false; audit enquiry_deleted (83031cd2) | 
- V1-138 | P3 | Pass | Enquiry 8198cf53 moved New → Quote sent by hand: stepper New 07/12/2026, Contacted Skipped, Assessment Skipped, Quote sent 07/12/2026 Current (aria-current=step), Won; meta Branch, Owner Unassigned, Added 07/12/2026 by Sophie Langley, In this stage since 07/12/2026 (DD/MM/YYYY). The after-23:00 UK-day check was not reproducible today (all events at UK daytime) | 
- V1-139 | P3 | Not run (needs clock change) | The server clock cannot be moved on the shared QA API and the run is on 7 Dec. Recorded: DB session time zone Asia/Karachi, API host clock UTC+5:30 (scripts saw local 11:07 when the API wrote 06:10Z); code uses getFullYear() on the server's local clock (crm.service.ts:642-649), so a host east of UTC would roll to ENQ-2027 at 18:30 UTC on 31 Dec – the RP-48 risk stands | RP-48
- V1-140 | P3 | Pass | Enquiry 624c15c4 with no branch (state set on the QA-V1 row in SQL, not reachable through the app now): meta row 'Not set' with 'Set branch', which opens /crm/624c15c4…/edit (V1-140.png) | 
- V1-141 | P3 | Pass (first email); second Blocked | Test email e4948a3e with no enquiry: dismiss → 201 'Dismissed', status DISMISSED, absent from ?status=open (still in the unfiltered list). The second email (one with an enquiry) cannot be made without AI reading | 
- V1-142 | P3 | Pass | om.greenwich opening Transport enquiry 55092dc9: H1 'Enquiry not found', 'This enquiry may have been removed.', 'Back to enquiries & referrals'; no details (breadcrumb still shows CRM, RP-54) | 
- V1-143 | P3 | Blocked (first step Pass) | Unread email → 400 'This email has not been read yet. Use "Read again" first.' OK; POST …/read → 503 'AI is not set up…', so the retry after reading cannot run | 
- V1-144 | P3 | Blocked | Needs an email in ENQUIRY_CREATED, which needs AI reading (not configured) | 
- V1-145 | P3 | Fail | /crm/referral-inbox folders role=tab in a tablist 'Folders' with counts (To do 3, Not care 0, Done 0, Dismissed 1, All 4); no arrow-key handling and no aria-controls/tabpanel link for the folder tabs (ReferralInboxPage.tsx:786-821); empty-folder texts present in code ('Nothing needs you…', 'No emails here.') | QA-V1-020
- V1-146 | P3 | Pass | Lost card f1e57fd3 dropped on Contacted opens 'Reopen QA-V1-L1 QA-V1-UI-Lost' with 'Reopen at Contacted' and a required reason (same dialog as V1-055/130) (V1-146-drag-lost.png) | 
- V1-147 | P3 | Fail | POST settings {minNoticeDays:-5, travelBufferMinutes:500, quoteValidDays:0} → 201 'Request successful'; stored 0, 90 and 1 (silently clamped, user not told). Restored to 2/15/30 | QA-V1-018
- V1-148 | P3 | Pass | GET enquiry → onboarding {stage ASSESSMENT, stageLabel Assessment, complete false, blocker 'Assessment: No initial assessment', daysInStage 0}; Won card shows 'Onboarding: Assessment · 0d' with the blocker on hover (title). 'Care started' after activation not checked (needs F-L1-active, V3). See C14 | 
- V1-149 | P3 | Fail | 375×812: tapping an email in the list does not scroll; the detail pane stays out of view (detailInView false); folder tabs fit (V1-149-narrow.png) | QA-V1-021
- V1-150 | P3 | Fail | copyRepliesTo with 'not-an-email' → 400 'each value in copyRepliesTo must be an email' OK; unplacedLocationId 00000000-…-0001 (no such branch) → 201 and stored; autoReplyDecisions [YES,NO,BOGUS] → 201, stored [YES] with nothing in the response saying two were dropped. Restored (unplaced null, decisions YES/POSSIBLY/NEED_INFO) | QA-V1-018
- V1-151 | P3 | Blocked | Needs a system with no referrals mailbox; several mailboxes exist in careadmin_qa (including other verifiers'), and removing them would disturb other runs. Code reading: ReferralInboxPage.tsx:766-781 shows setup text with no 'ask an administrator' line for non-managers | 
- V1-152 | P3 | Blocked | Needs an extraction with visitsPerDay '2.5' / hoursPerWeek '200', which needs AI reading (not configured) | 
- V1-153 | P3 | Fail | GET /referral-mailbox/emails (list) returns per row: bodyText (661 chars), extraction, replyText, replyHtml, screening, checks, decisionReasons, attachments – the full body and extraction, not summary fields | RP-43
- V1-154 | P3 | Blocked | Needs a read inbound email to create the enquiry from; AI reading is not configured | 
- V1-155 | P3 | Pass | All five 400 with the field message (stage enum, kind enum, ownerId UUID, search ≤100, 'property page should not exist') | 
- V1-156 | P3 | Pass | pricing-preview 201 with the pattern priced £168.00/week (7 × 1 h × £24); no quotation rows written (0 → 0). Note: the F-L1 recipe's daysOfWeek [1..7] is invalid (0 = Sunday … 6 = Saturday); run with [0..6] | 
- V1-157 | P3 | Pass | Create quotation on 975beeac → /crm/…/quotes/new with sections 1 Visits, 2 Who pays, 3 Price & details only; footer 'Save the draft to unlock Review & Send and Responses.' (V1-157-newquote.png). Next/Previous button names not separately read | 
- V1-158 | P3 | Fail | Approved quote: the two 'Send' buttons and accepted quote: the two 'Create service user' buttons are marked as the next step only by variant and title='Next step'; no aria-label/aria-describedby or visible text (QuoteSummaryCard.tsx:165, :187) | QA-V1-020
- V1-159 | P3 | Fail | Enquiry pill 'Quote sent' (crm-labels.ts:15) while the quote status is 'Sent' (quote-labels.ts:21); enquiry type 'Local Authority' (crm-labels.ts:47, :97) vs quote funding 'Local authority' (quote-labels.ts:52, :60) | RP-17
- V1-160 | P3 | Pass | approve on a complete DRAFT → 201, APPROVED in one step with pricingSnapshot and issuedAt (current behaviour; see V1-013 for RP-07) | 
- V1-161 | P3 | Fail | Send form: 'Email from CareFlow' radio is disabled with only 'Not set up' (no reason or link to Message delivery); default falls back to 'Emailed outside CareFlow' with the note 'CareFlow does not send anything — this records…' (V1-161-send-form.png) | QA-V1-022
- V1-162 | P3 | Pass (partial) | Radio group aria-label 'How it is sent', options role=radio with aria-checked; Recipient email labelled; 'Record send' shown for the external channel. Email branch (Send email disabled while empty, toast 'Quotation emailed') not runnable: mail not configured | 
- V1-163 | P3 | Blocked | Needs a FAILED EMAIL communication (mail provider not configured). Retrying a RECORDED communication was not separately exercised | 
- V1-164 | P3 | Fail | validUntil injected to 2 days ago; two parallel list reads: version EXPIRED once with one 'Quote expired — EQ-2026-0254 V1 passed its valid-until date' event; no AuditLog row for the system expiry (0); QUERY response 201, response row written, status stays EXPIRED (2f8e99dd) | RP-08 / RP-50 (QA-V1-014)
- V1-165 | P3 | Pass | preview 200: Weekly £151.20 = snapshot weeklyTotal 151.20, four-weekly £604.80, extras and terms present; PDF 200 application/pdf 126 KB (d4727232) | 
- V1-166 | P3 | Pass (partial) | progressbar named 'Details in place' aria-valuenow 42 with '8 of 19' visible (42%); 'Missing (11)' filter works. The 'nothing missing' state was not built | 
- V1-167 | P3 | Fail | 375×812 Create service user page: detail lines truncated with … (e.g. 'Whatever the funders don’t cover', the page title); nine fix buttons all named 'Add on profile' (V1-167-narrow.png) | QA-V1-020
- V1-168 | P3 | Fail | PDF of an unissued DRAFT → 409 (refused; the 'today 200' note is out of date) – pass for the draft part. PDF of the SENT version as coordinator@ → 200 application/pdf with no AuditLog row (6 → 6) and no ExportLog row: quote downloads holding the client's name, address and price are not logged (76757439, d4727232) | RP-50 (QA-V1-015)
- V1-169 | P3 | Fail | Quote and Plan show '£1,050.00'; the Convert dialog and Origin card build the amount with toFixed(2) → '£1050.00/week' (ConvertEnquiryDialog.tsx:165, OriginEnquiryCard.tsx:38) | QA-V1-022
- V1-170 | P3 | Fail | Legacy enquiry a4f54f3c › Review legacy quote: stage select has no accessible name and the note field uses placeholder 'What was found (required)' as its only label (QuoteSummaryCard.tsx:63); Save review disabled until the note is filled (OK) (V1-170-legacy.png) | QA-V1-020
- V1-171 | P3 | Pass | revise → 201 'Draft V2 created'; V1 rate unchanged £24; compare V2 with V1 lists status, valid until, hourly rate £24.00 → £25.00 and totals £151.20 → £157.50; revise on the draft → 409 'Only an issued quotation can be revised…' | 
- V1-172 | P3 | Fail | Two-version quote 077a289d › Responses › 'Compare versions' heading; the select ('Choose a version…') has no label association or aria-label (the Version picker above has aria-label 'Version') | QA-V1-020
- V1-173 | P3 | Pass | Reading the list marked the version EXPIRED and wrote 'Quote expired — … passed its valid-until date'; accept → 409 'A expired quotation cannot become accepted' (current behaviour; RP-08 lazy expiry recorded under V1-018) (95dc08af) | QA-V1-011
- V1-174 | P3 | Fail | Two parallel confirms of a PENDING_APPROVAL council row: both 201 'Funding confirmed', two 'Funding confirmed' events and two enquiry_quote_updated audit rows (21346907) | RP-50 (QA-V1-015)
- V1-175 | P3 | Fail | 'Accepted — before care starts' › Record agreement received: input has only placeholder 'Where the signed agreement is kept' (no label/aria-label), unlike the Create service user page which sets aria-label | QA-V1-020
- V1-176 | P3 | Pass | Two parallel agreement calls: both 201, one event, one audit row (8d1e1cdd) | 
- V1-177 | P3 | Fail | om.greenwich opening the Transport quote: H1 'Quotation not found', 'It may have been removed, or it belongs to a branch you cannot access.'; no link back to Enquiries & referrals (only the breadcrumb) (V1-177-quote-notfound.png) | QA-V1-022
- V1-178 | P3 | Pass (partial) | Quote with an overdue follow-up 0c4ef339: Plan › Quote shows 'Overdue · <date>' in words (QuoteSummaryCard.tsx:219), red text plus the word. The failed-email line and retry could not be produced (mail not configured) | 
- V1-179 | P3 | Pass | (a) 51b7da29: 'Assessment stage reached — no assessment booked yet' with 'Book assessment visit'; (b) 168ba9c0: 'The visit time has passed: record what happened.' with labelled 'Visit note' and buttons 'Attended' and 'Did not happen' (the case says 'No-show') (V1-179-past.png) | 
- V1-180 | P3 | Pass | RESCHEDULE without date → 400 'Choose the new due date'; COMPLETE → 200 then 409 'This follow-up is already closed'; SNOOZE → 400 enum. Past due 2025-01-01 accepted (201) and the enquiry nextFollowUpAt becomes 2025-01-01, so it shows overdue at once (recorded). Note: the create response carries no follow-up id (data {message}) | 
- V1-181 | P3 | Pass | follow-up +2d OPEN, enquiry nextFollowUpAt 9 Dec; RESCHEDULE +4d → old row CANCELLED, new OPEN 11 Dec, nextFollowUpAt 11 Dec; COMPLETE → nextFollowUpAt cleared; COMPLETE again → 409 'This follow-up is already closed' (ab1363e4) | 
- V1-182 | P3 | Pass | locationId of another branch (Transport) → 404 'Resource not found' (refused, generic text, no branch message); EUR → 400 GBP only; status / pricingSnapshot → 400 'property … should not exist'; draft unchanged (Greenwich, GBP, DRAFT) | 
- V1-183 | P3 | Pass | POST …/<EQ-a>/current → 201 'Current quotation changed'; EQ-a isCurrent true, EQ-b false; one current per enquiry (b6aa8108). Summary card checked in UI batch | 
- V1-184 | P3 | Pass | 'abc' and a v1 UUID → 400 'Validation failed (uuid v 4 is expected)'; version under another enquiry → 404 'Quotation version not found' | 
- V1-185 | P3 | Pass | blank note → 400 'Add a note explaining the review'; MOVE_STAGE without stage → 400 'Choose the stage to move back to'; stage OFFER → 400 enum NEW/CONTACTED/ASSESSMENT; acknowledge 201 then 409 'This legacy quote was already reviewed' (f2ba53b2) | 
- V1-186 | P3 | Pass | MOVE_STAGE CONTACTED → 201 'Legacy quote reviewed', stage CONTACTED, audit cause LEGACY_RECONCILE; repeat → 409 'already reviewed' (36fd2bc2) |

## 5. Conflicts resolved

- **C1 (reopen success status):** 201 is right. `POST /crm/enquiries/:id/reopen` returns 201 "Enquiry reopened" (Nest POST default); V1-055 and V1-049 both observed 201. The L4/L2 "200" expectation is wrong.
- **C2 (reopen with stage WON):** Side B is right: the DTO enum runs first, so 400 "stage must be one of the following values: NEW, CONTACTED, ASSESSMENT, OFFER" (`src/crm/dto/move-enquiry.dto.ts:29-40`); the policy's WON check is never reached from this route.
- **C3 (assessment outcome success status):** 201 is right ("Assessment visit recorded as not happened: book it again" / "… attended"); V1-053 and V1-057 both observed 201.
- **C4 (request conversion success status):** 201 for every call; repeats are 201 "Conversion already requested" with `requested:false` (never 409). V1-050, V1-059, V1-129.
- **C6 (self-approval):** both describe today's code correctly: a manager approves their own draft in one step (V1-160 Pass as current behaviour); the RP-07 rule in V1-013 is the target and fails today.
- **C11 (P2002 response):** 409 is right today: the exception filter maps P2002 to 409 with the raw constraint text (V1-106); V1-107's parallel creates both returned 201 with one current quotation. No 500 seen. The raw text is QA-V1-013.
- **C14 (won-card blocker on hover):** L5 (V1-038) is right: the onboarding line passes RP-16, but a title-only blocker fails accessibility; V1-148 passes on the RP-16 content.
- **C15 (care package again):** both shapes occur: under a race the losers get 409 "The care package is already being created — reload in a moment" (V1-026); the recovery call returns 201 with the same plan (V1-027). All 201 not 200.
- **C5 (convert status) side in V1-025:** convert returns 201 (V1-025, V1-062); the L4 "200" is wrong.

## 6. Test data created

All in `careadmin_qa`, prefixed `QA-V1-`:
- Users `qa.v1.coord@careadmin.local` (7113cb7a-93ed-4a60-88b0-cb004cd38d10) and `qa.v1.crmonly@careadmin.local` (971a5c27-23b1-4cda-bfe7-09758d8f7969), Greenwich; roles `QA-V1- Coordinator` and `QA-V1- CRM only`.
- About 238 enquiries named `QA-V1-…` (ENQ-2026-0011 … ENQ-2026-0343; names `QA-V1-L1 …`, `QA-V1-Val …`, `QA-V1-L4 …`, plus `Dorothy Clarke` (ENQ-2026-0141) and `Margaret QA-V1-Okafor` (ENQ-2026-0337) for the duplicate cases), about 213 quotations on them, 28 service users made by conversion (`QA-V1-…` names), with their funding lines, charge cards, agreed charges and draft care packages; one Transport enquiry by manager@ (`QA-V1-UI-OtherBranch`, 55092dc9).
- Two QA-V1 enquiries had `locationId` set to NULL in SQL to reach the pre-branch-rule state (624c15c4 `QA-V1-UI-NoBranch`, 221d9dda `QA-V1-UI-NoBranchAcc`); one has the dangling branch 00000000-…-0001 (031e684c).
- Referral mailbox `QA-V1-MB` (webhook, 40334019-9acb-419a-b06c-d4878d0f7a66, default branch Greenwich) with two test emails (4bde024a FAILED, e4948a3e DISMISSED).
- A Greenwich standard private rate was created and removed (two inactive `QuoteStandardRate` rows, £28.50 and £28.56). Referral settings were changed and restored to minNoticeDays 2, travelBufferMinutes 15, quoteValidDays 30, unplacedLocationId null, autoReplyDecisions YES/POSSIBLY/NEED_INFO.
- One person activated with an override for V1-064 (e6037bf1, `QA-V1-064-Corrected`).
- Fixture ids for the screen cases: `coordination/qa/scratch/V1/ui-fixtures.json`.
- V1-002 | P1 | Pass | UI: dragging open card 6f7823f3 onto Won (manager with service_users.create) opens the 'Convert to service user' dialog instead of moving | 
- V1-088 | P2 | Pass | Note under the form: 'Accepting marks this exact version. The enquiry is not marked Won automatically — create the service user to win it.'; Record response with Accepted on sent quote cfe207aa opens /crm/…/quotes/…/service-user headed 'Create service user — QA-V1-L1 QA-V1-UI-088' (V1-088-after-accept.png). The toast was not captured in the headless run | 
- V1-158 | P3 | Fail | Approved quote: the two 'Send' buttons and accepted quote: the two 'Create service user' buttons are marked as the next step only by variant and title='Next step'; no aria-label/aria-describedby or visible text (QuoteSummaryCard.tsx:165, :187) | QA-V1-020
