# V3 work log — M4 Assessment, care package and onboarding

- **Verifier:** V3 (QA agent). **Date:** 7 Dec 2026.
- **Environment:** API http://localhost:3600 (no route prefix), admin http://localhost:5190, database `careadmin_qa` (SELECT checks through psql; `BEGIN … ROLLBACK` only for the DBA case V3-011).
- **Code:** main `3e6e0523` (read-only worktrees `wt/qa-api`, `wt/qa-admin`).
- **Case file:** `coordination/qa/consolidated/V3-assessment-onboarding.md` (83 cases). Shared setup: `00-shared-setup.md`.
- **Users:** seed `admin@` (Super Admin), `om.greenwich@` (Manager, Greenwich `1df48044-…`), `rm.greenwich@` (**Branch Admin**, not Registered Manager: no `care_start.override`/`activate`), `coordinator@` (Care Coordinator, Greenwich). Login is rate limited and shared with three verifiers, so tokens were cached and reused.
- **Data:** every record created is named `QA-V3-…` (people "QA-V3-<tag> Private/Council"). No other verifier's data or seed data was edited.
- **Interruptions:** the coordinator restarted the QA servers during the run and the admin app crashed around 12:31 UTC; every screen case that hit 'connection refused' was rerun once the admin was back (V3-048, V3-053, V3-055, V3-060, V3-061, V3-070, V3-080), so none is left Blocked. V3-053's panel text is still taken from code, because the live panel did not render the text in the rerun.
- **What was not run:** destructive routes (`/dev/…`, reset rota, clear visit plans), org-wide rota generation and org-wide jobs (rolling rota, scheduled-end job) because they act on shared data; load-volume cases needing >2,000 people. Each is listed as "Not run" with the expected result taken from the code.
- **Method:** API cases through a small Node harness (`coordination/qa/scratch/V3/lib.mjs`, `fx.mjs`, `race.mjs` = H1), screen cases with headless Playwright (`coordination/qa/scratch/V3/*.spec.mjs`), screenshots in the same folder.


## 2. Summary

| Group | Pass | Fail | Blocked | Not run |
|---|---|---|---|---|
| **All 83 cases** | 38 | 42 | 0 | 3 |
| P1 | 18 | 8 | 0 | 0 |
| P2 | 10 | 24 | 0 | 2 |
| P3 | 10 | 10 | 0 | 1 |
| Known: regression (fixed RP) | 28 | 4 | 0 | 1 |
| Known: open (expected to fail) | 1 | 35 | 0 | 2 |
| Known: none | 9 | 3 | 0 | 0 |

A "Fail" on a case tagged "expected to fail" is a confirmed open defect (linked to its RP / JRY id or a QA-V3 finding), not a regression. Regressions of fixed RP items are called out in the findings with **REGRESSION** in the title.

## 3. Findings

### QA-V3-001 — "false" sent as text approves care start and submits an incomplete assessment
- Severity: High | Cases: V3-025, V3-058 | Links: New (cross-cutting behaviour 1 in 00-shared-setup §8.1; same root cause as the other L2 string-boolean cases)
- What happens: `PATCH /service-users/<IALab>/initial-assessments/731a651f-…/review {"status":"REVIEWED","approvedForCareStart":"false"}` as rm.greenwich → 200 "Initial assessment reviewed"; DB `metadata.approvedForCareStart = true`; `visitPlanDraft.status:"created"`; readiness ASSESSMENT gate `met:true` "Initial assessment reviewed; manager approved care start". Earlier on the same IA, `PATCH …/submit {"skipIncompleteValidation":"false"}` → 200 SUBMITTED with `metadata.submittedWithIncompleteFields:true`, although the plain `{}` submit had been refused with the five missing items.
- What should happen: 400 "approvedForCareStart must be a boolean value" / "skipIncompleteValidation must be a boolean value". A manager's "no" must never become "yes" on a care-start gate (RP-12 rule).
- Reproduce: 1. Submitted IA S. 2. `PATCH …/S/review {"status":"REVIEWED","approvedForCareStart":"false"}`. 3. `GET /service-users/<id>/care-start-readiness` → ASSESSMENT met. Submit: IA IN_PROGRESS with required answers missing, `PATCH …/submit {"skipIncompleteValidation":"false"}` → 200.
- Root cause: `src/main.ts:85-88` global `ValidationPipe` with `transformOptions.enableImplicitConversion:true`; class-transformer turns any non-empty string into `true` before `@IsBoolean()` runs (`src/initial-assessments/dto/review-initial-assessment.dto.ts:13-15`, `dto/submit-initial-assessment.dto.ts:11-14`).
- Recommended fix: turn off implicit conversion globally and convert explicitly per field (`@Type(() => Number)` for numeric query params; a strict boolean transformer that accepts JSON booleans, and only the literal strings "true"/"false" for query strings). Add a meta-test that posts `"false"` to every `@IsBoolean()` body field and expects 400.
- Evidence: `coordination/qa/scratch/V3/t_ia2.mjs`, `t_ia2b.mjs` output; `SELECT status, metadata->>'approvedForCareStart' FROM service_users."InitialAssessmentSubmission" WHERE id='731a651f-3e12-4ffc-ac3e-80613fa8ea41'` → REVIEWED / true.

### QA-V3-002 — Care-start approval survives reopen and a review that does not approve
- Severity: High | Cases: V3-004 | Links: New (weakens fixed RP-12)
- What happens: IA `731a651f-…` REVIEWED with `approvedForCareStart:true`. `PATCH …/status {"status":"IN_PROGRESS","reason":"Wrong medication list"}` → 200, metadata keeps `approvedForCareStart:true`. Answer changed (preferred times to MIDDAY), resubmitted → still true. `PATCH …/review {"status":"REVIEWED"}` (no flag) → 200, still true. Readiness ASSESSMENT `met:true` "manager approved care start" — the changed assessment was never approved.
- What should happen: reopening clears `approvedForCareStart` and `careStartConditions`; after the re-review without approval the gate reads "Manager has not approved care start".
- Reproduce: steps above (script `t_ia3.mjs`).
- Root cause: `src/initial-assessments/initial-assessments.service.ts:2120-2126` (reopen spreads `priorMeta`), `:1452-1457` (submit spreads metadata), `:1665-1677` (review copies `prevMeta` and only overwrites the flag when it is sent).
- Recommended fix: make care-start approval part of one review event, not carried metadata: store it on a review record (reviewer, time, conditions, the submission version reviewed), clear it on reopen, and have the readiness gate read the latest review of the current submitted version. Whether a reopen withdraws an existing approval is a care-start policy setting in admin (default: withdraw), with a Manager-and-above override that keeps the approval only with a reason (audited).
- Evidence: `t_ia3.mjs` output (status/metadata after each step).

### QA-V3-003 — Assessment submit, review and reopen race: both writes win
- Severity: High | Cases: V3-003, V3-006, V3-030 | Links: New
- What happens: (a) review + reopen fired together on IA `ee609a67-…`, 10 rounds: 10/10 both 200; every reopen audit row has `oldValues.status=SUBMITTED`. In rounds 0-2 the final status is REVIEWED (the accepted reopen for correction vanished); in rounds 3-9 the review side effects ran and then the status was overwritten to IN_PROGRESS with an audit row claiming SUBMITTED→IN_PROGRESS. (b) two submits together: 10/10 both 200 and two `initial_assessment_submitted` rows per IA (e.g. `8cfaadd2-…`); actions and risk records were not duplicated (the row lock serialises the sync: 5/5 as in the serial control `3f4f894f-…`), but the stage milestone, notifications and reassessment run twice. (c) two reviews together on 3 people: 200/200 every time and two `initial_assessment_reviewed` rows; key-safe fill and plan draft happened once.
- What should happen: serial outcomes — the second call gets 409 "This assessment changed; reload" (or 400 "Only submitted assessments can be reviewed" / "not in a submittable state"); one audit row per real transition; audit `oldValues` is the state actually replaced.
- Reproduce: H1 harness (`coordination/qa/scratch/V3/race.mjs`), scripts `t003.mjs`, `t006b.mjs`, `t030.mjs`.
- Root cause: status checked on a read outside the transaction, then an unconditional `update` by id: `initial-assessments.service.ts:1378-1381` + `:1549` (submit), `:1659-1662` + `:1679` (review), `:2110-2112` + `:2130` (status).
- Recommended fix: claim each transition inside the transaction with a conditional write (`updateMany where {id, status: <status read>}`, 409 when count is 0, as `service-user-visit-plans.service.ts:2675-2681` already does for plan activation) and build metadata from the row read inside the transaction. Apply to all three IA transitions.
- Evidence: script outputs; `SELECT "oldValues"->>'status' … action='initial_assessment_status_changed' AND "newValues"->>'reason'='Correction needed now'` → 10 × SUBMITTED.

### QA-V3-004 — Weekly contracted hours accept text, 0 and impossible values, and copy them to the person
- Severity: Medium | Cases: V3-027, V3-029 | Links: New (RP-14 area)
- What happens: `POST /service-users/<id>/visit-plans {"weeklyContractedHours":"10abc", slots:[S]}` → 201, plan `50b52ddd-…` stores "10abc" and DOM Care is synced to "10abc" (later errors read "current hours (10abch)"). "1e3", "200" (>168 h a week) and "0" → 201, stored as typed and synced to DOM Care (plans `99f52f7c-…`, `4106dcf7-…`, `f8c749bf-…`). On update, `PATCH …/a0f2f8fe-… {"amendmentReason":"QA","weeklyContractedHours":"3.75abc"}` → 200; plan and DOM Care now hold "3.75abc".
- What should happen: a decimal number of hours in a configured range (e.g. >0 and ≤168, 2 dp), refused with a clear message on create and update; the person's hours never hold text.
- Reproduce: `t027.mjs`, `t027b.mjs`, `t029b.mjs`.
- Root cause: `src/service-user-visit-plans/visit-plan-contracted-hours.util.ts:3-18` uses `parseFloat` (accepts "10abc", "1e3") with no range; `service-user-visit-plans.service.ts:1765-1766` update only trims; `src/service-user-dom-care/service-user-weekly-hours-sync.util.ts:142-149` `sameWeeklyHours` also uses `parseFloat`, so "3.75abc" passes the approval gate. Hours are a string column.
- Recommended fix: store weekly hours as `Decimal(5,2)` on plan and DOM Care (migration reports existing non-numeric values for correction); validate with one strict shared parser and a min/max range from admin settings (Dom rules); values outside the range need a Manager-and-above override with a reason (audited).
- Evidence: script outputs; `SELECT "weeklyContractedHours" FROM service_users."ServiceUserDomCare" WHERE "serviceUserId"='2beb0e63-bb5b-4a68-8701-88dfe6188341'` → "3.75abc".

### QA-V3-005 — REGRESSION (RP-14, partial): the IA merge note on the onboarding package reports default rounds as the person's preferred times
- Severity: High (per the regression rule; the merge itself works — one draft, sourceSubmissionId set, audit row — but the note it writes misleads the activating manager) | Cases: V3-014 | Links: RP-14 (fixed)
- What happens: IA `769f02be-…` on QA-V3-Conv1 had only EVENING 18:00–18:45 selected. The review merged into package `19af7240-…` and appended "preferred visit times 07:00–11:00 (7 days), 11:00–14:00 (7 days), 14:00–17:00 (7 days), 18:00–18:45 (7 days), 20:00–07:00 (7 days) — compare with this package…". The manager is told to compare against four times the person never asked for.
- What should happen: only the selected times ("18:00–18:45 (7 days)"), or "no preferred visit times recorded".
- Reproduce: converted person with a quote package → IA with one preferred time → submit → review approve → read the plan notes.
- Root cause: `src/service-user-visit-plans/service-user-visit-plans.service.ts:3157-3158` maps every seed returned by `buildSlotsFromPreferredVisitTimes` (the whole round catalogue, unselected rounds with `isEnabled:false`) without filtering on `isEnabled`.
- Recommended fix: build the note from enabled seeds only, and store the assessed preferences as structured data on the plan so the activation screen can show "assessed vs agreed" side by side.
- Evidence: `t013.mjs` output (plan notes).

### QA-V3-006 — Slot times and duration can contradict each other (24-hour "overnight", 30 min on a 45 min slot)
- Severity: Medium | Cases: V3-002, V3-034 | Links: New (V3-002 also re-checks RP-14)
- What happens: `PATCH /service-users/67a4eee7-…/visit-plans/f8c749bf-… {"amendmentReason":"QA","slots":[{"slotCode":"X","daysOfWeek":[1],"plannedStartTime":"08:00","plannedEndTime":"08:00"}]}` → 200; slot stored `slotKind:OVERNIGHT, durationMinutes:1440` (DTO maximum 720). Slot D1 08:00–08:45 with `durationMinutes:30` → 200, stored 30 (rota shows 45; pay, billing and the quoted-hours check use 30).
- What should happen: start = end → 400 "The visit must end after it starts" (a real 24-hour visit needs an explicit live-in/24h kind); duration that disagrees with the times → 400 naming both figures, or the duration derived from the times only.
- Reproduce: `t002.mjs`.
- Root cause: `service-user-visit-plans.service.ts:415-431` derives `(end-start+1440)%1440 || 1440` and treats any end ≤ start as overnight; the DTO limit (`dto/visit-plan-slot.dto.ts:115`) applies only to a supplied duration; no cross-field check between duration and times (`:430`).
- Recommended fix: one slot-timing validator used by create, update and quote-to-plan: duration derived from the times (or required to equal them); overnight only when end < start and within a maximum visit length set in Dom rules settings; longer visits need the explicit 24h/live-in kind, with a Manager-and-above override with a reason.
- Evidence: `t002.mjs` output; `SELECT … FROM service_users."VisitPlanSlot" WHERE "visitPlanId"='f8c749bf-c735-4b89-aea7-302e75ef9fe5'`.

### QA-V3-007 — Revealing the IA door code writes no data-access record
- Severity: Medium | Cases: V3-042 | Links: New (related RP-41 fixed; contrast the key-safe reveal)
- What happens: `POST /service-users/dd7901bf-…/initial-assessments/105bdec4-…/answers/a9e53c7a-…/reveal-secure` as om.greenwich → 200 `{questionId, textValue:"4826"}`. One audit row `initial_assessment_secure_field_revealed` (AuditLog `a324f773-…`, recordType InitialAssessmentAnswer). `GET /audit-logs/data-access` (as Super Admin) shows no new row: the newest row is still `494b5342-…`, a VIEW written earlier by the *masked* `GET …/answers`. So the masked read is logged as data access, the disclosure of the secret is not.
- What should happen: the reveal writes a `DataAccessLog` VIEW row with a reason ("Door code revealed"), as the key-safe reveal does (`src/service-user-addresses/service-user-addresses.service.ts:77-97`). Data-access reports (DSAR, CQC) must show who saw the code.
- Reproduce: 1. As a Greenwich manager, save the §3.5 door code on an IA. 2. `POST …/answers/<doorCodeQuestionId>/reveal-secure`. 3. As Super Admin `GET /audit-logs/data-access?limit=3`: no row for the reveal.
- Root cause: `src/initial-assessments/initial-assessments.service.ts:1349-1365` calls only `audit.logAudit`; it never calls `audit.logDataAccess`.
- Recommended fix: route every secret disclosure (key-safe, IA door code, DOM Care door code) through one shared "reveal secret" service that writes the data-access row and the audit row in one place, with the reason, so a new secret field cannot skip it. Add a meta-test that every `reveal-secure` style route writes a data-access row.
- Evidence: script `coordination/qa/scratch/V3/t042.mjs` output; `SELECT action FROM audit."AuditLog" WHERE "createdAt">=<t0>` → only `initial_assessment_secure_field_revealed`.

### QA-V3-008 — IA review: empty enum message, and archiving is reported as "reviewed"
- Severity: Low | Cases: V3-025 | Links: New
- What happens: `PATCH …/review {"status":"SUBMITTED"}` → 400 `errors:["status must be one of the following values: "]` (empty list). `PATCH …/review {"status":"ARCHIVED","approvedForCareStart":true}` → 200 "Initial assessment reviewed", audit `initial_assessment_reviewed`; the approval flag is silently dropped.
- What should happen: "status must be REVIEWED or ARCHIVED"; archiving answers "Initial assessment archived" with its own audit action, and refuses approval fields sent with an archive (400) rather than ignoring them.
- Reproduce: SUBMITTED IA, the two calls above (`t_ia3.mjs`).
- Root cause: `src/initial-assessments/dto/review-initial-assessment.dto.ts:20-21` passes an array to `@IsEnum`; `initial-assessments.service.ts:1696-1722` uses one message and one audit action for both outcomes.
- Recommended fix: `@IsIn([REVIEWED, ARCHIVED])` with an explicit message; split archive into its own action and audit; reject approval fields when status is ARCHIVED.
- Evidence: script output.

### QA-V3-009 — The visit plan API hides where a package came from
- Severity: Low | Cases: V3-012 | Links: New (RP-14 traceability)
- What happens: `GET /service-users/c103d4ec-…/visit-plans` and `GET …/visit-plans/19af7240-…` return no `onboarding` and no `sourceEnquiryQuotationVersionId`, though the row has `onboarding=t`, `sourceEnquiryQuotationVersionId=c58f6ea1-…`. Screens cannot show "Onboarding package from EQ-2026-0011 V1" or link to the agreement.
- What should happen: the plan response carries `onboarding` and `sourceEnquiryQuotationId/VersionId` (with a label), as it already carries `sourceSubmissionId`.
- Reproduce: GET the plan of any converted person.
- Root cause: `service-user-visit-plans.service.ts` `mapPlan` (around line 297-340) maps `sourceSubmissionId` only.
- Recommended fix: add the provenance fields to `mapPlan` and show them in the plan header.
- Evidence: `t012.mjs` output.

### QA-V3-010 — "Start initial assessment" audit row shows the enquiry stage from before the move
- Severity: Low | Cases: V3-001 | Links: New
- What happens: ENQ-2026-0017: `enquiry_stage_changed` → ASSESSMENT (cause ASSESSMENT_STARTED), then `enquiry_converted` with `newValues {"stage":"NEW","convertedServiceUserId":"b509e529-…"}` although the stage is already ASSESSMENT.
- What should happen: the snapshot shows the stage after the command (ASSESSMENT), or leaves stage out.
- Reproduce: `POST /crm/enquiries/<NEW enquiry>/initial-assessment`; read `audit."AuditLog"` for the enquiry.
- Root cause: `src/crm/crm.service.ts:1601-1670` builds the snapshot from the enquiry read before the milestone.
- Recommended fix: re-read the enquiry inside the transaction (or take it from the milestone result) before writing the audit snapshot.
- Evidence: `t001.mjs` output.

### QA-V3-011 — Suspending or ending a care package accepts a blank reason; impossible dates are not refused
- Severity: Medium | Cases: V3-044, V3-046 | Links: New (cross-cutting behaviours 2 and 5 in 00-shared-setup §8.1)
- What happens: `POST /service-users/c103d4ec-…/visit-plans/19af7240-…/suspend {"pauseReasonCatalogId":"a1000001-…-000000000001","reason":"   "}` → 201 "Visit plan suspended"; VisitPlanStatusEvent SUSPENDED with reason "" and audit metadata `reason:""`; all 14 future visits cancelled. `POST …/4106dcf7-…/end {"reason":"   "}` → 201 "Visit plan ended". `POST …/end {"reason":"","effectiveTo":"2026-02-30"}` → 400 only for the missing retrospective reason; neither the blank reason nor the impossible date is reported (`@IsDateString` accepts 2026-02-30 and it would roll to 2 Mar 2026).
- What should happen: 400 "Give a reason" for blank/whitespace reasons (CQC audit field) and 400 "effectiveTo is not a real date" for impossible dates, reported together.
- Reproduce: active plan → suspend with `reason:"   "`; another plan → end with `reason:"   "`; end with `{reason:"",effectiveTo:"2026-02-30"}`.
- Root cause: `src/service-user-visit-plans/dto/suspend-visit-plan.dto.ts:9-12` and `dto/visit-plan-status.dto.ts:5-8` use `@IsString()` with no `@IsNotEmpty`/trim; the services trim afterwards (`service-user-visit-plans.service.ts:2977`) and save the empty string; `@IsDateString()` is non-strict.
- Recommended fix: one shared `@RequiredText(min)` decorator that trims then enforces a minimum length (minimum taken from admin settings for audit reasons), and `@IsDateString({ strict: true })` plus a calendar check in a shared date-only decorator; apply across journey DTOs.
- Evidence: `t044.mjs`, `t076.mjs` output.

### QA-V3-012 — REGRESSION (RP-14, partial): the quoted-hours refusal loses its figures, so the dialog headline never shows
- Severity: High (per the regression rule; the user impact is limited to the dialog headline, since the message text still names both figures) | Cases: V3-018 | Links: RP-14 (fixed), JRY-30
- What happens: `POST /service-users/c3591a92-…/visit-plans/29e702e8-…/activate {}` → 409 `{"success":false,"message":"This care package is 10.02h a week; the accepted quote EQ-2026-0238 V1 agreed 10h (0.02h more). …","code":"QUOTED_HOURS_EXCEEDED","canOverride":true}`. The service throws `quotedHours` and `planHours` too, but they are not in the response. The admin `QuotedHoursExceededDialog` reads `body.quotedHours`/`body.planHours` and only then shows "This package is Xh a week; the client agreed Yh."
- What should happen: 409 body carries `quotedHours: 10`, `planHours: 10.02` (case V3-018 / RP-14 contract) and the dialog shows the headline.
- Reproduce: person converted from a 10 h/week quote, add one minute to a slot, activate with `{}`; read the JSON body.
- Root cause: `src/common/filters/http-exception.filter.ts:37-49` copies only an allow-list of extra fields (`code`, gates, `canOverride`) from the exception response; `quotedHours`/`planHours` thrown at `src/service-user-visit-plans/service-user-visit-plans.service.ts:2595-2601` are dropped. Consumer: `admin/src/features/service-users/visit-plan/QuotedHoursExceededDialog.tsx:13-18, 52-53`.
- Recommended fix: give contract errors a typed `details` object that the filter passes through whole (one place), instead of a per-field allow-list, and add an e2e test asserting the QUOTED_HOURS_EXCEEDED body. Also round `planHours` in the audit metadata (stored 10.01666666666667).
- Evidence: `t018b.mjs` output.

### QA-V3-013 — Activating an Active or Ended package answers 400 instead of 409
- Severity: Low | Cases: V3-040 | Links: New (conflict C16)
- What happens: `POST /service-users/849caab5-…/visit-plans/6820e3cd-…/activate {}` (ACTIVE) and `…/32dca84e-…/activate` (ENDED) → 400 "Only draft or suspended plans can be activated". Nothing is written (correct).
- What should happen: 409 Conflict. The request is well formed; it conflicts with the plan's current state. The same method already answers 409 for the other state conflicts (`CARE_START_STATUS`, "This visit plan changed while you were activating it"), and clients treat 409 as "reload and look again".
- Reproduce: activate an ACTIVE or ENDED plan.
- Root cause: `src/service-user-visit-plans/service-user-visit-plans.service.ts:2631-2633` throws `BadRequestException`; same pattern in suspend (`:2784-2786`) and end (`:2973-2975`).
- Recommended fix: one state-transition guard for visit plans (allowed-from table like the IA one) that throws a 409 with a code (`VISIT_PLAN_INVALID_TRANSITION`) and the current status, used by activate, suspend and end.
- Evidence: `t040.mjs` output.

### QA-V3-014 — Ending a package cancels the visit on the chosen "last day of visits"
- Severity: Medium | Cases: V3-076 | Links: New
- What happens: plan `6820e3cd-…` (QA-V3-Q10A) with visits Mon–Fri 09:00. `POST /service-users/849caab5-…/visit-plans/6820e3cd-…/end {"reason":"QA-V3 care ending","effectiveTo":"2026-12-14"}` → 201 "Visit plan scheduled to end". The 14 Dec 09:00 visit is CANCELLED along with 15–21 Dec. The End dialog asks for the "Last day of visits (effective end date)" (`admin/src/features/service-users/visit-plan/VisitPlanEndDialog.tsx:135`), and the plan itself stays ACTIVE on 14 Dec (the scheduled-end job only ends plans with `effectiveTo < today`). The client loses the last day's care.
- What should happen: visits on the last day run; cancellation starts the day after `effectiveTo`. Preview and cancellation use the same rule.
- Reproduce: active plan with daily visits; end with a future `effectiveTo`; list the visits on that date.
- Root cause: `src/service-user-visit-plans/service-user-visit-plans.service.ts:3077-3081` cancels from `fromDate: effectiveTo` (inclusive). The cancellation is also person-wide (`cancelServiceUserJobsInRange`), not scoped to this plan's slots.
- Recommended fix: define `effectiveTo` once as the inclusive last day of care (shared date util), cancel from `effectiveTo + 1 day` and only this plan's visits; make the preview call the same function with the same date.
- Evidence: `t076b.mjs` output; `SELECT v."scheduledStartDateTime", j.status … WHERE s."visitPlanId"='6820e3cd-309f-4ba8-ace9-5419bb50888d'`.

### QA-V3-015 — A visit slot saved with no days becomes a daily visit
- Severity: Medium | Cases: V3-036 | Links: New
- What happens: `POST /service-users/c3591a92-…/visit-plans {"weeklyContractedHours":"10","slots":[{"slotCode":"X","daysOfWeek":[],"scheduleFrequency":"WEEKLY","plannedStartTime":"08:00","plannedEndTime":"08:30","isEnabled":true}]}` → 201; slot stored `daysOfWeek {1,2,3,4,5,6,0}`. Activation → 201; preview 8–21 Dec → 14 visits; `generate-schedule` on the same shape (plan `2d2a012a-…`) created 7 visits in 8–14 Dec.
- What should happen: a weekly slot with no days is refused (400 "Choose at least one day for slot X"), and activation refuses a package whose enabled slots produce no visits ("Enable at least one visit slot before activation").
- Reproduce: as above; read `service_users."VisitPlanSlot"`.
- Root cause: `src/service-user-visit-plans/service-user-visit-plans.service.ts:475` (`normalizeSlots`) replaces an empty `daysOfWeek` with the catalogue default (every day); `dto/visit-plan-slot.dto.ts:40-45` allows an empty array.
- Recommended fix: require at least one day for WEEKLY slots in the DTO (and a day-of-month/pattern for MONTHLY); keep catalogue defaults only for slots the client did not send at all; at activation, compute the visits each enabled slot yields and refuse when the total is zero.
- Evidence: `t036.mjs` output and the SELECT above.

### QA-V3-016 — Monthly visits on the 29th–31st silently disappear in short months
- Severity: Low | Cases: V3-038 | Links: New
- What happens: slot `M31` (MONTHLY, BY_DATE, `monthlyDaysOfMonth:[31]`) on plan `f43f2d9e-…`: preview Jan 2027 → 1 visit, Feb 2027 → 0, Apr 2027 → 0; `[29]`: Feb 2027 → 0, Feb 2028 → 1. The preview returns `visitsToCreate:0` with all skip counters 0, and saving the slot gives no warning, so a manager is never told the client gets no visit in those months.
- What should happen: the save and the preview say "No visit in months without a 31st (Feb, Apr, Jun, Sep, Nov)", or the organisation chooses (admin setting) to move such visits to the last day of the month; the preview counts them as skipped with a reason.
- Reproduce: monthly slot on day 31, preview February.
- Root cause: monthly expansion in the generator skips non-existent dates without counting them (`service-user-visit-plans.service.ts` generate/preview loop, around `:3500-3610`); no rule or message for short months in `dto/visit-plan-slot.dto.ts:136-150`.
- Recommended fix: add a "short month rule" (skip / last day) to Dom rules settings, apply it in one date-expansion helper shared by preview and generate, and report skipped occurrences with a reason in the preview.
- Evidence: `t038.mjs` output.

### QA-V3-017 — The quoted-hours check is skipped once the package's quote version is superseded
- Severity: High | Cases: V3-047 | Links: New (gap in the RP-14 fix; RP-06 area)
- What happens: QA-V3-Sup: plan built from EQ-2026-0266 V1 (10 h), edited to 12 h. While V1 was the agreement, activation → 409 QUOTED_HOURS_EXCEEDED. After V2 (8 h) was accepted and V1 became SUPERSEDED, `POST …/visit-plans/<plan>/activate {}` → 201: a 12 h package went live against an 8 h agreement with no manager reason and no audit of the overrun. The client is rostered (and later invoiced) for 4 h a week they did not agree.
- What should happen: the check uses the agreement in force (enquiry's `acceptedQuotationVersionId`, V2 8 h) → 409 "12h a week; the accepted quote EQ-2026-0266 V2 agreed 8h", with the manager override and reason as usual; the plan should also be flagged as built from a superseded quote.
- Reproduce: convert from V1, edit the draft above V1's hours, revise and accept V2 with fewer hours, activate.
- Root cause: `src/service-user-visit-plans/service-user-visit-plans.service.ts:2566-2576` prefers the plan's `sourceEnquiryQuotationVersionId` (V1) and then filters `status:'ACCEPTED'`; V1 is SUPERSEDED so `version` is null and the method returns without checking.
- Recommended fix: resolve "the agreement in force" in one shared service (the enquiry's accepted version, or the active agreement record) and check against it; when the plan's source version is no longer the agreement, refuse activation with a clear "This package was built from a superseded quote" message until the manager re-bases it (with the existing Manager-and-above override and reason). Hours rule configurable in admin as today.
- Evidence: `t047.mjs`, `t047b.mjs` output; `SELECT id,"versionNumber",status FROM service_users."EnquiryQuotationVersion" WHERE "quotationId"='d26be112-c756-4d44-84c7-236e83cd2102'`.

### QA-V3-018 — Onboarding queue ignores unknown stages and accepts malformed ids silently
- Severity: Low | Cases: V3-075 | Links: New (RP-16 follow-up)
- What happens: `GET /onboarding/queue?stage=BOGUS` and `?stage=funding` → 200 with all 114 rows (as if no filter); `?locationId=abc` and `?ownerId=abc` → 200 with an empty list. A typo in a saved link or a stale filter shows "everyone" or "nobody" with no hint.
- What should happen: 400 naming the allowed stages (ASSESSMENT, FUNDING, CHARGE_CARD, CARE_PLAN, ACTIVE …) and 400 "locationId must be a UUID".
- Reproduce: the four calls above as om.greenwich.
- Root cause: `src/care-start-readiness/care-start-readiness.controller.ts:109-123` reads raw query strings with no DTO; `src/care-start-readiness/onboarding.service.ts:105-120` applies `stage` only when it matches a known value.
- Recommended fix: a query DTO (`@IsEnum(OnboardingStage)`, `@IsUUID()` for locationId/ownerId) on the route, so the global validation pipe refuses bad values.
- Evidence: `t059.mjs` output.

### QA-V3-019 — A malformed person id answers "Database error"
- Severity: Low | Cases: V3-079 | Links: New for M4 (cross-cutting behaviour 4 in 00-shared-setup §8.1, L2-M8-001); not a regression of RP-16
- What happens: `GET /service-users/abc/onboarding` as Super Admin → 400 `{"message":"Database error"}`. The 404s for a deleted or unknown person are correct.
- What should happen: 400 "id must be a UUID" (or 404 "Service user not found"), never a database message.
- Reproduce: the call above.
- Root cause: `src/care-start-readiness/care-start-readiness.controller.ts:36-42` (and the other `service-users/:id/...` controllers) take `@Param('id')` without `ParseUUIDPipe`; Prisma raises P2023, mapped to "Database error" by the exception filter.
- Recommended fix: a shared `@UuidParam('id')` decorator (ParseUUIDPipe v4) used by every route with an id, enforced by a meta-test over the route table (like the RP-45 scope meta-test).
- Evidence: `t079.mjs` output.

### QA-V3-020 — Number of carers allows up to 99 on the legacy assessment record while the package allows 4
- Severity: Low | Cases: V3-082 | Links: New (RP-14 consistency)
- What happens: `PATCH /service-users/0b9955c0-…/initial-assessment {"numberOfCarers":5}` → 200 and `{"numberOfCarers":99}` → 200 (stored on `ServiceUserInitialAssessment`). The quote (`carersPerVisit`) and visit plan slots (`requiredCarers` max 4) allow 1–4, so the same fact has three limits.
- What should happen: one limit for "carers per visit" (1–4, or a value set in admin Dom rules settings), refused with the same message everywhere.
- Reproduce: the calls above.
- Root cause: `src/service-user-initial-assessment/dto/patch-service-user-initial-assessment.dto.ts:10-16` (`@Max(99)`) vs `src/service-user-visit-plans/dto/visit-plan-slot.dto.ts` (`requiredCarers @Max(4)`).
- Recommended fix: a shared carers-per-visit constraint read from Dom rules settings, used by the quote, visit plan, DOM Care and legacy assessment DTOs (or retire the legacy field, see RP-15).
- Evidence: `t078.mjs` output.

### QA-V3-021 — Onboarding and IA screens: findability and accessibility gaps (RP-16 / RP-17 follow-ups)
- Severity: Medium (V3-033 is the most serious: an outage reads as "no work") ; others Low | Cases: V3-028, V3-031, V3-033, V3-035, V3-037, V3-039, V3-065, V3-066, V3-069, V3-071, V3-061 (dialog labels), V3-080 | Links: New (all re-check RP-16/RP-17 follow-ups; tagged "expected to fail")
- What happens (live, headless Chromium, admin http://localhost:5190):
  1. V3-033: with `/onboarding/queue` blocked the page shows "Nobody is waiting to start care." and every stage count "(0)" — no error, no retry (`ui-V3-033-failed-queue.png`).
  2. V3-031: Owner options "Everyone, David Chen, Sophie Langley"; after choosing David Chen only "Everyone, David Chen" remain.
  3. V3-035: "Blocked on" and "Pre-admission · ENQ-2026-0315" are plain text; only the name links (to Overview).
  4. V3-037: at 375×812 the page says "Branch: use the branch picker at the top of the page." while `topbar-location-select` is hidden; table 860 px wide in a 373 px container, no scroll hint.
  5. V3-065: overdue days are marked only by `font-semibold text-red-700`; header "Days" has no unit.
  6. V3-028: Ctrl+K "pre-admission" finds nothing and "new client" does not find Onboarding; no breadcrumb.
  7. V3-039: stepper has no `aria-current="step"`; 7 state markers are `aria-hidden`, so a screen reader hears "Enquiry, Converted, Assessment…" with no state.
  8. V3-066: two failed conversion steps each have a button named just "Retry".
  9. V3-071: for a Pre-admission person the Initial Assessment, Funding and Charge card tabs are 14th, 16th and 17th of 19.
  10. V3-069: one IA reachable at three URLs with titles "Initial Assessment – CareAdmin", "Profile – CareAdmin" and "CareAdmin — Care Management Platform"; label "Initial assessment" vs "Initial Assessment".
  11. V3-061: the 'Add Professional Contacts' dialog has 13 labels with no `for` and 10 unnamed inputs (the table headers and row are correct, so RP-64 holds).
  12. V3-080: contact row buttons are "Edit contact"/"Delete contact" on every row and are disabled without a reason.
- What should happen: error state with retry; owner list independent of the current filter; blocker and enquiry ref link to their fix (`?tab=funding`, `/crm/:id`); branch filter at every width; overdue shown in text ("9 (over a week)", header "Days in stage"); page words for pre-admission/new client and a breadcrumb; `aria-current="step"` and an accessible state per step; button names "Retry: Draft care package"; onboarding tabs grouped first while a person is not established; one IA route and one spelling; contact buttons named per contact and hidden or explained when disabled.
- Reproduce: open the pages above as om.greenwich / admin (scripts `coordination/qa/scratch/V3/ui1.mjs`, `ui2.mjs`, `ui3.mjs`).
- Root cause: `admin/src/features/service-users/onboarding/OnboardingQueuePage.tsx:23-27` (owners from rows), `:59` (branch hint), `:61-65` (no `isError` branch), `:66-67` (`min-w-[860px]`), `:81-98` (plain-text blocker/ref), `:99` (colour only); `admin/src/components/layout/TopbarLocationSelect.tsx:70-73` (`hidden sm:flex`); `admin/src/features/search/page-words.ts:5-41` (no words); `admin/src/features/service-users/onboarding/OnboardingStepper.tsx:37-68` (aria-hidden markers, no aria-current), `:92-113` (Retry name); `admin/src/features/service-users/service-user-profile-tabs.ts:53-77` (tab order); `admin/src/router.tsx:405-406`, `ServiceUserModuleTabs.tsx:76-80` (routes/labels); `admin/src/features/service-users/components/ServiceUserContactsTab.tsx:513-521, 598-617` (button names, disabled without reason).
- Recommended fix: treat onboarding as one capability screen set: an owners endpoint (or `meta.owners`) for the filter; a shared query-state component that renders loading / error+retry / empty distinctly (used by every list page); blocker objects carrying their fix link from the API (`fix` already exists on steps); a responsive branch filter component; a stepper built on an accessible list pattern (`aria-current`, visually hidden state text); contextual accessible names for row and step actions; one canonical IA route with redirects from the others; onboarding-first tab order for Pre-admission people driven by the onboarding status.
- Evidence: `ui1.out`, `ui2.out`, `ui3.out`, screenshots `ui-onboarding-queue.png`, `ui-V3-033-failed-queue.png`, `ui-V3-037-narrow.png`, `ui-V3-041-stepper.png`, `ui-V3-066-retry.png`.


## 4. Case results

Format: `case | priority | result | evidence | finding`. Ids are shortened to their first 8 characters where long; full ids are in section 6.

V3-001 | P1 | Pass | POST /crm/enquiries/6db27677…/initial-assessment → 201 'Pre-admission service user created', serviceUserId b509e529…, created:true, side effect INITIAL_ASSESSMENT_DRAFT DONE resultId 96055f4a… (= IA DRAFT from /latest); stage NEW→ASSESSMENT cause ASSESSMENT_STARTED, event 'Initial assessment started', not WON; 2nd call → 201 'Enquiry already has a service user', same id. Note: enquiry_converted audit newValues says stage NEW (stale snapshot, see QA-V3-010) | —
V3-002 | P1 | Fail | Plan f8c749bf…: PATCH slot X 08:00-08:00 → 200; stored slotKind OVERNIGHT durationMinutes 1440 (above the 720 DTO limit). (Slot saved disabled because isEnabled was not sent, so weekly-hours showed 0) | QA-V3-006
V3-003 | P1 | Fail | Person Race003, IA ee609a67…: review(om) and reopen(ops) fired together 10 rounds: 10/10 both 200. Every reopen audit has oldValues SUBMITTED. Rounds 0-2 final REVIEWED (accepted reopen for correction silently lost); rounds 3-9 final IN_PROGRESS after review side effects ran, reopen audit says SUBMITTED→IN_PROGRESS though it overwrote REVIEWED. Last audit row matched final status in all rounds | QA-V3-003
V3-004 | P1 | Fail | IA 731a651f… REVIEWED+approved → reopen (status IN_PROGRESS) keeps metadata approvedForCareStart:true; resubmit keeps it; PATCH review {status:'REVIEWED'} with no approval flag → metadata still true; readiness ASSESSMENT met:true 'manager approved care start' with no fresh approval | QA-V3-002
V3-005 | P1 | Pass | PATCH …/submit {notes:'Assessed at home'} → 200 SUBMITTED, audit initial_assessment_submitted; enquiry ENQ-2026-0086 NEW→ASSESSMENT 'Initial assessment completed' cause ASSESSMENT_DONE; on ENQ-2026-0049 (already OFFER) stage not moved back; accepted-quote prerequisite Assessment done:true 'Initial assessment submitted · awaiting manager review'; readiness ASSESSMENT met:false 'Assessment must be manager-reviewed before care package activation; …' | —
V3-006 | P1 | Fail | Person Race006: 10 rounds of two simultaneous PATCH …/submit: 10/10 both 200 and 2 initial_assessment_submitted audit rows per IA (e.g. 8cfaadd2…). Actions 5 / risk records 5 per IA, same as the serial control 3f4f894f… (the row lock on update serialises the sync, so no duplicate actions seen), but the second submit re-runs the stage milestone, notifications and reassessment | QA-V3-003
V3-007 | P1 | Pass | Person 'QA-V3-IAReview1 Private' (DOM Care 7h). PATCH …/105bdec4…/review {REVIEWED, approvedForCareStart:true, careStartConditions:'Key safe fitted first'} → 200 'Initial assessment reviewed'; status REVIEWED, reviewedById = om.greenwich; metadata approvedForCareStart true; audit initial_assessment_reviewed; visitPlanDraft.status 'created' → DRAFT onboarding plan 8453198e… 7h, sourceSubmissionId set; readiness ASSESSMENT met 'Initial assessment reviewed; manager approved care start' | —
V3-008 | P1 | Pass | 2 rounds (QA-V3-Race008-0/1): person from Start IA, IA SUBMITTED with preferred times, DOM 7h, 5h quote converted createCarePackage:false; care-package (om) and review approve (ops) fired together → 201 + 200 both rounds; exactly one onboarding DRAFT each (c43de548…, c2def855…) linked to the version, weeklyContractedHours 5; DOM Care 7→5 with audit service_user_dom_care_updated. Round 1: IA noted on the package (sourceSubmissionId set). Round 0: review committed first but its draft step lost the race to the unique index, so the IA's preferred times were not noted on the package (sourceSubmissionId null, no merge audit) — no second draft, as required | —
V3-009 | P1 | Pass | IALab person: PATCH …/review {REVIEWED, approvedForCareStart:false} as rm.greenwich → 200 REVIEWED, visitPlanDraft null; readiness ASSESSMENT met:false 'Manager has not approved care start' | —
V3-010 | P1 | Pass | GET …/105bdec4…/answers → 200; door-code answer textValue null, secureMasked true, hasSecureValue true; '4826' not in body. Key-safe master filled on review stored enc:v1:… | —
V3-011 | P1 | Pass | Inside BEGIN…ROLLBACK on person dd7901bf… (has onboarding DRAFT 8453198e…): 2nd onboarding=true DRAFT → ERROR duplicate key violates unique constraint 'ServiceUserVisitPlan_one_onboarding_draft'; onboarding=false DRAFT → INSERT ok; onboarding=true ACTIVE → INSERT ok; rolled back (script v011.sql) | —
V3-012 | P1 | Pass | Person QA-V3-Conv1 (c103d4ec…): one plan 19af7240… DRAFT, DB onboarding=t, sourceEnquiryQuotationVersionId = accepted c58f6ea1…, weeklyContractedHours 7, enabled slot Q1 daily 08:00-09:00 from the quote (plus 5 disabled default rounds); DOM Care 7h/1 carer, audit service_user_dom_care_updated; version convertedVisitPlanId = 19af7240…. Note: GET /visit-plans does not return onboarding or sourceEnquiryQuotationVersionId (DB-verified) | QA-V3-009
V3-013 | P1 | Pass | Pre-admission: activate {} → 409 CARE_START_STATUS 'Make the person active before activating their care package (Pre-admission people are not put on the rota).'; with overrideReason → same 409; plan DRAFT. Discharged (QA-V3-Sup after admin discharge): new DRAFT 34f038f8… activate {} and with overrideReason → 409 CARE_START_STATUS 'This person is not receiving care (deceased, discharged or inactive); their care package cannot be activated.'; plan stays DRAFT. Note: discharge leaves the person's ACTIVE plan 5247d9b8… ACTIVE and a new draft can still be created for a discharged person | —
V3-014 | P1 | Fail | Conv1 (quote package 19af7240…), IA 769f02be… with only EVENING 18:00-18:45 preferred, review approve as rm → visitPlanDraft {status:'merged'}; still one onboarding DRAFT; sourceSubmissionId set; audit 'Initial assessment noted on the onboarding care package (no second draft made)'. But the note lists FIVE preferred times '07:00–11:00, 11:00–14:00, 14:00–17:00, 18:00–18:45, 20:00–07:00' — the disabled default rounds are reported as assessed preferences | QA-V3-005
V3-015 | P1 | Fail | Conv1 plan 19af7240… effectiveFrom 2026-12-14 (quote proposed start) → after activation 2026-12-07T06:43:51 (now); generate-schedule-preview 7–20 Dec → visitsToCreate 14, i.e. 7 visits before the agreed start. Same as JRY-31 | JRY-31 / RP-19
V3-016 | P1 | Pass | Conv1 plan 19af7240…: two simultaneous POST …/activate {} (om, ops) → 201 + 409 'This visit plan changed while you were activating it. Reload and try again.'; one service_user_visit_plan_activated row; effectiveFrom set once | —
V3-017 | P1 | Pass | QA-V3-Adopt: Start IA from enquiry → person f499b1c3…; DOM 7h; IA reviewed+approved → onboarding DRAFT fffe133a… 7h. 10h quote EQ-2026-0267 accepted, convert {createCarePackage:true} → 201; still one onboarding DRAFT fffe133a…, now sourceEnquiryQuotationVersionId 16172d63…, weeklyContractedHours 10, note 'weekly hours set to 10h from the quote (were 7h)'; DOM Care 10 with audit old 7 → new 10; side effect CARE_PACKAGE_DRAFT DONE resultId fffe133a… | —
V3-018 | P1 | Fail | 10h quote (Mon–Fri 120 min). A: exactly 10h → 201 activated. B (10h01): om {} → 409 code QUOTED_HOURS_EXCEEDED, message 'This care package is 10.02h a week; the accepted quote EQ-2026-0238 V1 agreed 10h (0.02h more). Bring the visits within the quote…', canOverride true — but NO quotedHours/planHours fields in the body; coordinator {} → 409 canOverride false; coordinator with reason → 403 'Only a manager with the care-start override permission…'; om 'too short' → 400 'Give a reason of at least 20 characters…'; om 30-char reason → 201, audit visit_plan_quoted_hours_overridden (quotedHours 10, planHours 10.0166…, reason) 46 ms before service_user_visit_plan_activated (same transaction). C: 8h weekly + 4h fortnightly → 201 (counted 2h). UI dialog headline 'This package is …h a week; the client agreed …h.' cannot render without the two fields (QuotedHoursExceededDialog.tsx:52-53) | QA-V3-012
V3-019 | P1 | Pass | Person Q10A: plan A 32dca84e… ACTIVE with 10 visits 8–21 Dec; drafts D1 1a31308f…, D2 6820e3cd… (10h). Both activated together with cancelEndedPlanJobs:true → 201/201 (person lock serialises). Final: D2 ACTIVE; A and D1 ENDED; A's 10 future visits CANCELLED; D1 had none. Expected end state holds. Note: the second caller gets 201 with no word that it ended a package activated a moment earlier, and its cancel list (otherActivePlans read before the transaction, :2641-2649) did not include D1 — harmless here only because a just-activated plan has no visits yet | —
V3-020 | P1 | Pass | Conv1 made Active (POST /service-users/c103d4ec…/activate {} → 201, all BLOCK gates met). activate-impact-preview 200 (no other plans); activate → 201 'Visit plan activated', ACTIVE, approvedById om, approvedAt set, audit service_user_visit_plan_activated; GET …/onboarding complete:true stage ACTIVE. (effectiveFrom 'now' — see V3-015/JRY-31.) Stepper text not checked in UI: the stepper is hidden once complete | —
V3-021 | P1 | Pass | Conv1: POST …/visit-plans/from-assessment/769f02be… → 201 'Visit plan already exists for this assessment', same plan 19af7240…; care-package twice → 201/201 visitPlanId 19af7240… both; 1 onboarding DRAFT | —
V3-022 | P1 | Pass | Person Q10C Active; funding line 25df6ce8… ended (PATCH …/end endDate 2026-12-14) → FUNDING unmet 'status ended'. New draft 7ade7c4a…: activate {} → 409 CARE_START_NOT_READY 'Cannot activate QA-V3-Q10C Private's care package yet: 1 required check is not met (Funding line…)'; with overrideReason (55 chars) → 201 ACTIVE; CareStartReadinessOverride 0fd0a6d0… gates [FUNDING], context VISIT_PLAN_ACTIVATION, expires 2027-01-04; audit care_start_readiness_overridden in the same second as service_user_visit_plan_activated | —
V3-023 | P1 | Pass | Conv1 plan ACTIVE: POST …/generate-schedule {fromDate:2026-12-14,toDate:2026-12-27} → 201 visitsCreated 14 (one per daily slot); 14 ScheduledJob rows 14–27 Dec 08:00; GET /scheduled-jobs?serviceUserId=…&dateFrom=2026-12-14 → total 14; none before effectiveFrom (now 7 Dec after JRY-31). DRAFT plan 4106dcf7… → 400 'Only active visit plans can generate scheduled visits' | —
V3-024 | P1 | Pass | IN_PROGRESS IA 731a651f…: status→SUBMITTED 400 'Use Submit assessment to submit an initial assessment.'; →REVIEWED 400 '…only be marked reviewed through manager review.'; same status 400 'The assessment is already in progress.'; SUBMITTED→REVIEWED 400 (manager review msg); REVIEWED→IN_PROGRESS {reason:'Wrong medication list'} 200 with correctionRequired true, lastReopenReason, reopenedAt, audit oldValues REVIEWED; ARCHIVED→IN_PROGRESS 400 'cannot move from archived to in progress'; DRAFT→SUBMITTED 400; DRAFT→DRAFT 400 'already draft'; CANCELLED→DRAFT 400. Statuses unchanged on every 400 | —
V3-025 | P1 | Fail | IN_PROGRESS review → 400 'Only submitted assessments can be reviewed' (ok); approvedForCareStart:"false" (string) as rm → 200 REVIEWED with metadata approvedForCareStart TRUE, visitPlanDraft 'created', readiness ASSESSMENT met (P1 defect); ARCHIVED + approvedForCareStart:true → archived, flag ignored (a=null) but response says 'Initial assessment reviewed'; status SUBMITTED → 400 but message is 'status must be one of the following values: ' with an empty list | QA-V3-001, QA-V3-008
V3-026 | P1 | Pass | QA-V3-Q6 (7cb36000…) Active with ACTIVE plan 9263037f…: discharged by admin (PATCH status DISCHARGED → 200; plan stays ACTIVE), re-admitted by om (POST /readmit → 201 'Re-admitted as Pre-admission'); generate-schedule 14–20 Dec → 409 CARE_START_NOT_READY 'Visits cannot be put on the rota for this person yet: Pre-admission people are not put on the rota.'; ScheduledJob count 0 → 0 | —
V3-027 | P2 | Fail | '' → 400 should not be empty; '   ' → 400 required; 'abc','-5' → 400 valid number; 41 chars → 400 max length; '3.75' → 201. '10abc' → 201 stored '10abc' AND synced to DOM Care as the person's hours (later error text '(10abch)'); '1e3','200','0' → 201 stored as typed and synced to DOM Care (persons d462bb4f…, 6689d970…, 67a4eee7…) | QA-V3-004
V3-028 | P2 | Fail | Nav item Onboarding (Sidebar.tsx:228, People section, nav-service-users-onboarding) opens /service-users/onboarding; tab title 'Onboarding – CareAdmin', H1 'Onboarding'; Ctrl+K 'onboarding' → 'Onboarding · Service Users · People'. Open part confirmed: 'pre-admission' → no results; 'new client' → Add Service User / Enquiry / Referral inbox … but not Onboarding; no breadcrumb on the page | QA-V3-021
V3-029 | P2 | Fail | With DOM Care hours set (the only reachable state: creating a plan syncs them), 'abc' and null → 400 'needs approval'; clearing DOM Care hours via PATCH /dom-care is also refused. But '3.75abc' on plan a0f2f8fe… → 200 'Visit plan updated', stored '3.75abc' on the plan and on DOM Care (sameWeeklyHours parseFloat treats it as 3.75; update only trims) | QA-V3-004
V3-030 | P2 | Fail | 3 persons (Race030-0..2), IA with door code, no key-safe master: two simultaneous PATCH …/review approve → 200/200 every round, 2 initial_assessment_reviewed rows; key-safe fill once (service_user_address_updated ×1), one onboarding DRAFT (e.g. 59d321e7…) | QA-V3-003
V3-031 | P2 | Fail | Admin on /service-users/onboarding: Owner options 'Everyone, David Chen, Sophie Langley'; after choosing David Chen the list is 'Everyone, David Chen' — Sophie Langley can no longer be chosen directly (options built from the rows shown, OnboardingQueuePage.tsx:23-27). Stage options keep counts ('Assessment (95)', 'Funding (8)' …) | QA-V3-021
V3-032 | P2 | Pass | POST /service-users/369b4485…/initial-assessments {templateId} → 201 DRAFT 6556907c…; repeat → 409 'An active draft or in-progress assessment already exists for this service user and template' | —
V3-033 | P2 | Fail | Playwright blocked /onboarding/queue: page shows 'Nobody is waiting to start care.' with stage counts all (0) and no error or retry (screenshot coordination/qa/scratch/V3/ui-V3-033-failed-queue.png). Code: OnboardingQueuePage.tsx:61-65 renders the empty state when q.data is undefined | QA-V3-021
V3-034 | P2 | Fail | durationMinutes 30 with 08:00-08:45 → 200 saved 30 (rota 45, billing 30); 720 → 200; 721 → 400 'must not be greater than 720'; 0 → 400; '25:00' → 400 regex; repeatEvery 0 → 400; requiredCarers 5 → 400 | QA-V3-006
V3-035 | P2 | Fail | Row QA-V3-Race008-1: 'Blocked on' = 'Funding: Fiona Daughter (paying for …): status ended' and 'Pre-admission · ENQ-2026-0315' are plain text; the only link is the name → /service-users/f85ae36c…/view | QA-V3-021
V3-036 | P2 | Fail | Person Q10B: draft f43f2d9e… with only slot {X, daysOfWeek:[], scheduleFrequency:'WEEKLY', 08:00-08:30, enabled} → activate {} → 201. Worse than expected: the empty day list is silently saved as every day {1,2,3,4,5,6,0}; generate-schedule-preview 8–21 Dec → 14 visits, and generate on the first such plan 2d2a012a… created 7 visits for 8–14 Dec. A package nobody gave days to runs daily | QA-V3-015
V3-037 | P2 | Fail | Viewport 375×812 (admin): text 'Branch: use the branch picker at the top of the page.' shown while topbar-location-select is not visible; table scrollWidth 860 in a 373 px container with no scroll hint (screenshot ui-V3-037-narrow.png) | QA-V3-021
V3-038 | P2 | Fail | Q10B active plan f43f2d9e…, monthly BY_DATE slot: [31] → Jan 2027 1 visit, Feb 0, Apr 0 (skipped, consistent); [29] → Feb 2027 0, Feb 2028 1, Mar 2027 1; [0] → 400 'must not be less than 1'; [32] → 400 'must not be greater than 31'. Behaviour is consistent (skip) but the preview never says a month was skipped (visitsToCreate 0 with every skip counter 0), and no warning on save. Jan–Apr in one preview → 400 'Date range cannot exceed 31 days' | QA-V3-016
V3-039 | P2 | Fail | Stepper on QA-V3-Race008-1: 0 aria-current attributes; 7 aria-hidden markers (the step icons/numbers); list items read only 'Enquiry', 'Converted', 'Assessment', '4 Funding …', so done/current/overridden states are not announced | QA-V3-021
V3-040 | P2 | Fail | ACTIVE 6820e3cd… → 400 'Only draft or suspended plans can be activated'; ENDED 32dca84e… → same 400; draft bb28c82f… with 0 enabled slots → 400 'Enable at least one visit slot before activation'; Pre-admission person's draft 8453198e… → 409 CARE_START_STATUS 'Make the person active…'. No status change, no audit row. Fails only on the status code: state refusals answer 400 where the same method answers 409 for the other state conflicts (conflict C16) | QA-V3-013
V3-041 | P2 | Pass | QA-V3-Race008-1 (/service-users/f85ae36c…/view): stepper header 'At Funding for 0 days' (owner part omitted because the enquiry has no owner; with an owner it reads '… · owner David Chen', see V3-057); current step fix link 'Complete the funding line' → /service-users/f85ae36c…/profile?tab=funding; 'Publish the care plan' → /care-plan. Enquiry step done (converted from ENQ-2026-0315), so 'Open enquiry' not applicable. Screenshot ui-V3-041-stepper.png | —
V3-042 | P2 | Fail | Reveal → 200 textValue '4826'; audit row initial_assessment_secure_field_revealed by om.greenwich present (RP-41 part holds); no DataAccessLog row for the reveal (newest is the earlier masked-GET VIEW 494b5342…) | QA-V3-007
V3-043 | P2 | Fail | Sidebar Assessment & care plans still has 'Initial Assessment (Legacy)' (Sidebar.tsx:262, nav-service-users-initial-assessment-legacy); /service-users/initial-assessment-checklist opens live: title 'Initial Assessment (Legacy) – CareAdmin', H1 'Initial Assessment Checklist', no redirect | RP-15
V3-044 | P2 | Fail | Conv1 plan 19af7240… ACTIVE: effectiveFrom tomorrow → 400 'effectiveFrom cannot be in the future — use Record Absences…'; 3 days ago without retrospectiveReason → 400 'retrospectiveReason is required…'; expectedResumeAt yesterday → 400 'expectedResumeAt cannot be in the past'; unknown pause reason → 400 'Pause reason not found or inactive'; DRAFT plan → 400 'Only active visit plans can be suspended'; reason '   ' → 201 'Visit plan suspended', VisitPlanStatusEvent SUSPENDED with reason '' and all 14 future visits cancelled | QA-V3-011
V3-045 | P2 | Fail | Nav 'IA review queue' (Sidebar.tsx:270); /initial-assessments/review-queue title 'Initial assessment review queue – CareAdmin', H1 'Initial assessment — manager review queue', no breadcrumb; second item 'Assessment review queue' (/assessments/review-queue, router title 'Assessment review queue'); no description distinguishing them | RP-15 / RP-17
V3-046 | P2 | Fail | Conv1 plan: {reason:'',effectiveTo:'2026-02-30'} → 400 but only 'retrospectiveReason is required when the effective date is in the past' (no error for the blank reason or the impossible date, which @IsDateString accepts and rolls to 2 Mar); {reason:'Care ended'} → 201 ENDED effectiveTo 2026-12-07, future visits cancelled; again → 400 'Visit plan is already ended'. Extra: {reason:'   '} on plan 4106dcf7… → 201 'Visit plan ended' with an empty reason | QA-V3-011
V3-047 | P2 | Fail | Person QA-V3-Sup (7f…): V1 EQ-2026-0266 accepted 10h, converted, draft plan (source V1) edited to 12h. Before V2: activate {} → 409 QUOTED_HOURS_EXCEEDED '12h … V1 agreed 10h'. Revised V2 at 8h (Mon–Fri 96 min) → submitted, approved, sent, accepted: V1 SUPERSEDED, enquiry acceptedQuotationVersionId = V2. Activate {} → 201 'Visit plan activated' with NO check: 12h package active against an 8h agreement | QA-V3-017
V3-048 | P2 | Fail | Live: on /crm/6db27677… (ENQ-2026-0017) 'Continue initial assessment' opens /service-users/initial-assessment?serviceUserId=b509e529…; that page has no link to /crm/… and no ENQ reference anywhere | RP-15
V3-049 | P2 | Pass | Quote EQ-2026-0265: Mon–Fri 60 WEEKLY + Sat 120 FORTNIGHTLY + one-off 180 → plan weeklyContractedHours '6', slots Q1, Q2 (repeatEvery 2), Q3-1 ONE_OFF. Weekday slot at 61 min → 409 QUOTED_HOURS_EXCEEDED 'This care package is 6.08h a week; … agreed 6h (0.08h more)' (one-off not counted either side; body lacks quotedHours/planHours fields, see QA-V3-012); back to 60 min → 201 activated (6.00h) | —
V3-050 | P2 | Pass | QA-V3-Sent051 enquiry (/crm/…, no person, no IA): card 'Full initial assessment · Not started · The same assessment as on a service user. Starting it makes a Pre-admission service user from this enquiry; the enquiry stays at its stage.'; clicking 'Start full initial assessment' opened /service-users/initial-assessment?serviceUserId=28fb0fcd… (new Pre-admission person); back on the enquiry the action reads 'Continue initial assessment' and the stage stays 'Quote sent'. The later 'View initial assessment · Submitted/Reviewed' state was not re-checked in the UI (API side covered by V3-005) | —
V3-051 | P2 | Pass | SENT version (QA-V3-Sent051) → 409 'Only an accepted quotation can become a care package'; SUPERSEDED V1 of QA-V3-Sup → same 409; no plan created | —
V3-052 | P2 | Not run | Not run (affects shared data): firing the visit-plan-scheduled-end job processes every ACTIVE plan with a SCHEDULED_END event in the org. Code reading (expected FAIL): processScheduledEndPlans (service-user-visit-plans.service.ts:2513-2549) reads ACTIVE plans, then runs an unconditional update to ENDED by id and writes the audit outside any transaction, so a suspend committed in between is overwritten. Precondition exists on own data: QA-V3-Q10A plan 6820e3cd… ACTIVE with SCHEDULED_END effectiveTo 2026-12-14 | —
V3-053 | P2 | Fail | Code: InitialAssessmentCareActivationPanel.tsx:41 'This assessment meets the requirements to activate the care package.' and :66 'Review the visit pattern, activate the plan, then generate rota visits.' are driven only by the IA evaluation, not care-start readiness. Live, the panel text was not found on /service-users/122d8fd7…/initial-assessment (QA-V3-Race030-0) in the rerun after the admin restart; its activation is then refused ('Not ready to activate this care package', V3-055 run) | RP-15
V3-054 | P2 | Not run | Not run (affects shared data): the rolling-rota job generates visits for every eligible person in the org. Expected from code (visit-plan-rolling-rota.job.ts:92-170): people failing the rota check (Inactive) are skipped and listed; existing slot/day visits are not duplicated (generate skips a slot/day that already has a visit, service-user-visit-plans.service.ts:3522-3549 — note that also keeps cancelled visits blocking regeneration) | —
V3-055 | P2 | Pass | Live, QA-V3-Gate55 (b0a910a1…, Active, funding ended → FUNDING unmet): Visit Plan › 'Activate authorised package' › confirm → dialog 'Not ready to activate this care package · 1 required check is not met; 2 recommended checks are also open', gate list with fix links 'Complete the funding line' → /profile?tab=funding (serviceUserId in the link), 'Publish the care plan', 'Record the signed agreement'; manager override offered as 'Start care anyway (manager override)' with reason. Screenshot ui-V3-055.png | —
V3-056 | P2 | Pass | GET /visit-plan-bulk-schedule/candidates as om → 200, 26 candidates. QA-V3-Q10A/B/C ready:true, readinessIssues [], careStartWarnings []; QA-V3-Q6 (re-admitted Pre-admission with ACTIVE plan) ready:false 'Pre-admission people are not put on the rota'. Established seeded people (e.g. Edith AgentC-Test) ready:true with careStartWarnings incl. 'Charge card that prices the visits: … only the general card "Private Client — Premium" (organisation default) would apply … (care started before the readiness policy)'. Bulk screen not opened (generation there is org-wide, not run) | —
V3-057 | P2 | Pass | (API as above) Screen: stepper header 'At Assessment for 0 days · owner David Chen' with fix link 'Start the initial assessment' | —
V3-058 | P2 | Fail | IN_PROGRESS IA 731a651f… missing required items: {} → 400 listing five items '…'; {skipIncompleteValidation:"false"} → 200 SUBMITTED with metadata submittedWithIncompleteFields:true (string 'false' read as true); 2nd submit → 400 'Assessment is not in a submittable state' | QA-V3-001
V3-059 | P2 | Pass | (API as above) Screen /service-users/onboarding: columns Person, Branch, Stage, Blocked on, Days, Owner; Days red from 7 in code (:99) | —
V3-060 | P2 | Fail | Live, QA-V3-Conv1 (c103d4ec…): /profile?tab=referrals reads 'No referral recorded for this service user yet.' and 'No quotations.', while Overview › Origin shows 'Enquiry ENQ-2026-0009 · Accepted quote EQ-2026-0011 V1 · accepted 07/12/2026 · £168.00/week' | RP-01 / RP-17
V3-061 | P2 | Fail | Live, QA-V3-Ref1 (b509e529…) Contacts and Family: Professional Contacts headers Name, Organisation, Role, Their reference, Phone, Other Phone, Portal Access, Action; row 'Rita Referrer | QA-V3 Royal Borough ASC | Social worker | QA-V3-REF-001 | 07700900111'; Personal Contacts empty (RP-56/RP-64 regression parts hold). Open a11y part fails: 'Add Professional Contacts' dialog has 13 labels ('First name *', 'Organisation', 'Role', 'Their reference for this person' …) with no for= and not wrapping their inputs; all 10 inputs have no id, aria-label or label | QA-V3-021
V3-062 | P2 | Pass | status → 400 'property status should not exist'; onboarding → 400 'property onboarding should not exist'; no amendmentReason → 400 'amendmentReason must be a string'; assignedEmployeeIds ['not-a-uuid'] → 400 'each value in assignedEmployeeIds must be a UUID'; plan unchanged DRAFT, no new plan | —
V3-063 | P3 | Pass | POST …/22b58d38…/pre-admission → 201 'Pre-admission service user created' serviceUserId 369b4485…; no side effects, no IA; stage stays NEW; event 'Pre-admission service user created'; audit enquiry_converted '…linked to a pre-admission service user to add their details' | —
V3-064 | P3 | Pass | PATCH …/answers (preferred times + 7 required §1 text answers) → 200 'Answers saved' savedCount 7; POST …/validate blocks 84 → 77; status IN_PROGRESS (not SUBMITTED) | —
V3-065 | P3 | Fail | No row was ≥7 days in the shared data (all QA rows are 0–1 days), so checked in code and DOM: Days cells use only class 'font-semibold text-red-700' when daysInStage ≥ 7 (OnboardingQueuePage.tsx:99); header reads 'Days' with no unit; no text or labelled icon | QA-V3-021
V3-066 | P3 | Fail | QA-V3-Adopt (two conversion steps set FAILED in the test DB): stepper lists 'Draft initial assessment: not made (QA-V3 injected failure (test DB)) Retry' and 'Draft care package from the accepted quote: not made (…) Retry'; both buttons have accessible name 'Retry' and no aria-label | QA-V3-021
V3-067 | P3 | Pass | POST …/versions/c58f6ea1…/care-package again → 201 'Draft care package already created' {visitPlanId 19af7240…, created:false}; still 1 plan | —
V3-068 | P3 | Pass | E1 = QA-V3-Adopt enquiry, SE1 738df051… (CARE_PACKAGE_DRAFT DONE): retry → 409 'This step is already done'; under E2 (QA-V3-Sent051) → 404 'Conversion step not found on this enquiry'; unknown id → 404 same; SE1 unchanged (attempts 1, updatedAt unchanged) | —
V3-069 | P3 | Fail | Same person (f85ae36c…): /service-users/:id/initial-assessment → title 'Initial Assessment – CareAdmin'; /profile?tab=assessment → title 'Profile – CareAdmin'; /service-users/initial-assessment?serviceUserId=… → title 'CareAdmin — Care Management Platform'. Three URLs, three titles; profile tab label 'Initial Assessment' (capital A, V3-071 tab list) vs module tab 'Initial assessment' (ServiceUserModuleTabs.tsx:76-80) | QA-V3-021
V3-070 | P3 | Pass | Live, QA-V3-Owner57 visit plan: added a Morning visit (unsaved), clicked Overview → in-app dialog 'Unsaved changes · The visit schedule has changes that are not saved yet. Leave this page and discard them?' with 'Stay on this page' / 'Leave without saving'; Stay kept the page (URL unchanged); browser reload raised the native beforeunload prompt. Side note: the quote-made slot Q1 (daily 08:00–09:00) did not show in the 'Set up visits' rounds view (all rounds 'No visit added yet') | —
V3-071 | P3 | Fail | QA-V3-Owner57 (Pre-admission) /profile: 19 tabs; Initial Assessment 14th, Funding 16th, Charge card 17th, after Photographs (4), Personal Inventory (5), NFC tags (13); no onboarding grouping. 375 px view not checked (admin restarted mid-run) | QA-V3-021
V3-072 | P3 | Pass | IA 3f4f894f… reviewed by rm; recommendation 'cp-5-respiratory': {declined} → 400 'A decline reason is required (min 3 characters)'; reason 'no' → 400 min length 3; {accepted} → 200; accepted→declined reason 'ab' → 400; reason '  x' (trimmed) → 400 'A decline reason is required…'; 'ACCEPTED' → 400 'must be one of the following values: accepted, declined, deferred'. Note: the route takes the public id (legacyRecommendationId), not the table row id | —
V3-073 | P3 | Fail | Nav 'Setup checklist' (Sidebar.tsx:1055) → /checklist whose tab title is 'Checklist' (router.tsx:499); SetupChecklistPage has no link to /service-users/onboarding (code search: none) | RP-17
V3-074 | P3 | Pass | Conv1 plan SUSPENDED (via V3-044) → POST …/activate {reactivationReason:'Back from respite'} → 201 'Visit plan re-activated', ACTIVE, suspendedAt cleared, VisitPlanStatusEvent REACTIVATED 'Back from respite', audit service_user_visit_plan_reactivated with reason; readiness re-run in the same transaction (code :2656-2670; person ready so passes). effectiveFrom kept | —
V3-075 | P3 | Fail | ?stage=BOGUS → 200, all 114 rows (filter silently ignored); ?stage=funding → 200, 114 rows (ignored); ?stage=FUNDING → 8 FUNDING rows; ?locationId=abc → 200 empty list (no 400, no 'Database error'); ?ownerId=abc → 200 empty; another branch (Transport ca3bf765…) → 200 empty (no other-branch rows: scope holds) | QA-V3-018
V3-076 | P3 | Fail | Person Q10A plan 6820e3cd… ACTIVE, 10 visits 8–21 Dec. end-impact-preview?fromDate=2026-12-15 → jobsCancelled 5; POST …/end {reason, effectiveTo:2026-12-14} → 201 'Visit plan scheduled to end' (ACTIVE, effectiveTo 14 Dec, SCHEDULED_END event — ENDED later by the scheduled-end job). 6 visits cancelled, including the 14 Dec 09:00 visit, although the admin dialog labels the date 'Last day of visits (effective end date)' | QA-V3-014
V3-077 | P3 | Not run | Not run (needs >2,000 non-terminal people; the shared QA DB has 114 in the queue and the limit cannot be lowered without changing code). Code reading (expected FAIL): onboarding.service.ts:116 findMany take:2000 with no paging and meta.total = rows returned, so totals by stage undercount beyond 2,000 without saying so | —
V3-078 | P3 | Pass | QA-V3-Owner57 (DRAFT ea7e0a45… 7h from quote): PATCH /dom-care {weeklyContractedHours:'9'} → 400 'Weekly contracted hours can only be changed through a manager-approved request' (the RP-14 hours rule once hours are set — the case's 'saved' predates that rule); numberOfCarers 2 → 200 saved; POST …/prefill-dom-care → 201, copies DOM Care INTO the plan (numberOfCarers 1→2, hours 7) — the route is prefillFromDomCare, so the case text had the direction reversed | —
V3-079 | P3 | Fail | QA-V3-VPLab soft-deleted by admin (DELETE … → 200). /onboarding → 404 'Service user not found'; /care-start-readiness → 404; unknown UUID → 404 (RP-16 behaviour holds). /service-users/abc/onboarding → 400 'Database error' (malformed id reaches Prisma) | QA-V3-019
V3-080 | P3 | Fail | Live, QA-V3-Ref1 contacts: row buttons named 'Edit contact' and 'Delete contact' (no contact name); add buttons 'Add Personal Contacts', 'Add GP Details', 'Add Professional Contacts'. Disabled-without-reason part from code (ServiceUserContactsTab.tsx:516, 526 disabled={!canUpdate}/{!canDelete}) | QA-V3-021
V3-081 | P3 | Pass | GET /initial-assessments/review-queue as rm → 200 data.submissions; QA-V3-PreAdm1 IA 6556907c… listed with serviceUserName, submittedAt 2026-12-07T06:15, status SUBMITTED, queueReasons ['Awaiting manager review','Care activation blocked']; after PATCH review it is no longer listed. (A 'limit' query param is refused: 'property limit should not exist'.) Screen not opened | —
V3-082 | P3 | Fail | PATCH /service-users/0b9955c0…/initial-assessment numberOfCarers 5 → 200, 99 → 200 (stored on ServiceUserInitialAssessment), 0 → 400 'must not be less than 1', 'two' → 400. Quote and visit plan allow 1–4 | QA-V3-020
V3-083 | P3 | Pass | (API as above) Screen /service-users/05e78fde…/view: stepper shows 'Draft initial assessment: not made (QA-V3 injected failure (test DB))' with a Retry button | —

## 5. Conflicts resolved

**C15 — Creating the care package again on a version that already has one (V3-067 vs V1-026).** Live: a second `POST …/versions/c58f6ea1-…/care-package` → **201** "Draft care package already created" `{visitPlanId:19af7240-…, created:false}`; twice more in V3-021 → 201 with the same id. Right expectation: **V3-067's** (idempotent success with the same plan id, `created:false`). V1-026's "409 already being created" applies only to a call that arrives while another is still inside its claim; a completed, repeated call is a replay, and an idempotent replay should succeed with the original result. Both expectations agree on the invariant that matters: never a second plan.

**C16 — Activating an ACTIVE or ENDED plan: 400 or 409 (V3-040, L4 vs L2).** Live: 400 "Only draft or suspended plans can be activated", nothing written. Right expectation: **409** (L2). The request is valid; it conflicts with the current state. The same `activate` method already answers 409 for its other state conflicts (`CARE_START_STATUS`, "This visit plan changed while you were activating it"), and clients treat 409 as "reload". Logged as QA-V3-013 (Low); the refusal itself is correct.

**Case-text corrections found while running (not in the index):**
- V3-078 expected `prefill-dom-care` to copy the plan into DOM Care. The route is `prefillFromDomCare` (`service-user-visit-plans.service.ts:3101`): it copies DOM Care into the plan, and that is what happened. DOM Care hours can no longer be changed directly once set (RP-14 approval rule), so "PATCH dom-care 9 h saved" is now correctly a 400.
- V3-005's precondition (enquiry at NEW/CONTACTED) is broken by sending a quote (stage → OFFER); the milestone then correctly does not move the stage back. The forward move was verified on a separate enquiry at NEW.
- V3-029's precondition ("plan on a person with no DOM Care hours") cannot be reached through the app, because creating a plan syncs its hours to DOM Care. The defect was shown through the reachable path instead (`"3.75abc"`).
- V3-036's "weekly slot with no days … never runs" is worse in practice: the empty list is stored as every day (QA-V3-015).

## 6. Test data created

All records are prefixed `QA-V3-`. No users or roles were created (the seed users covered every role the cases needed). SQL changes on own rows only: ConversionSideEffect rows of ENQ-2026-0314 and of the QA-V3-Adopt enquiry set to FAILED (V3-083/V3-066, as the case allows); V3-011 inserts were rolled back.

**People (service users)** — id | name | status at end of run:
```
 c103d4ec-fd27-4a3b-9dad-9541e9443e61 | QA-V3-Conv1 Private      | ACTIVE
 b509e529-037f-4ccf-bad1-8789d66ef5d2 | QA-V3-Ref1 Council       | PRE_ADMISSION
 369b4485-b19b-452b-8394-f54fe04c46a4 | QA-V3-PreAdm1 Private    | PRE_ADMISSION
 927acbbf-dd06-4aa8-8b54-c6a30f0c98d2 | QA-V3-PreAdm2 Private    | PRE_ADMISSION
 dd7901bf-999b-47e4-b5a2-72c1dbb26ca3 | QA-V3-IAReview1 Private  | PRE_ADMISSION
 50b6824b-5bc3-4b0c-992e-4bbe7a04f92a | QA-V3-IALab Private      | PRE_ADMISSION
 0711df00-3ef3-482c-8f34-355b4656b5c8 | QA-V3-Race003 Private    | PRE_ADMISSION
 f6863559-7735-48bf-afca-df76e3dbfe76 | QA-V3-Race006 Private    | PRE_ADMISSION
 122d8fd7-2bf4-4b24-a0cf-fff02cf73145 | QA-V3-Race030-0 Private  | PRE_ADMISSION
 99696e37-cf5f-4d38-a44c-4abbf23bfb3c | QA-V3-Race030-1 Private  | PRE_ADMISSION
 36491ab1-f829-452b-b315-61776052d3f8 | QA-V3-Race030-2 Private  | PRE_ADMISSION
 e3d7da02-0328-4c0c-ad6b-8598db9ba2b1 | QA-V3-VPLab Private      | PRE_ADMISSION
 d462bb4f-c4a5-4dc3-9dc7-2211007cc90a | QA-V3-VPLab-1e3 Private  | PRE_ADMISSION
 6689d970-449c-4977-b48a-eeb3638f7b4e | QA-V3-VPLab-200 Private  | PRE_ADMISSION
 67a4eee7-7920-40ec-9daa-65234304ba38 | QA-V3-VPLab-0 Private    | PRE_ADMISSION
 2beb0e63-bb5b-4a68-8701-88dfe6188341 | QA-V3-VPLab-3_75 Private | PRE_ADMISSION
 849caab5-8f6e-4d6b-b51a-d4110030a247 | QA-V3-Q10A Private       | ACTIVE
 c3591a92-fb36-4e00-9f7d-c197c597731d | QA-V3-Q10B Private       | ACTIVE
 055e5ebb-8ad6-45b4-bc6a-fd0a2a7cd941 | QA-V3-Q10C Private       | ACTIVE
 7cb36000-f309-45cb-907a-9dd6d942ad74 | QA-V3-Q6 Private         | PRE_ADMISSION
 5b30caa0-f71b-4dfd-8216-3bbd046a1f7b | QA-V3-Sup Private        | DISCHARGED
 f499b1c3-9ea3-4b00-a3c7-f9072ac4a44e | QA-V3-Adopt Private      | PRE_ADMISSION
 05e78fde-36bb-4874-b7fe-e524079648b3 | QA-V3-Race008-0 Private  | PRE_ADMISSION
 f85ae36c-a56f-478d-b123-34b3bf011d87 | QA-V3-Race008-1 Private  | PRE_ADMISSION
 0b9955c0-d7cb-47b8-8934-3823554fdc87 | QA-V3-Owner57 Private    | PRE_ADMISSION
 8893b4ba-6440-4949-bf1d-b8c55588d680 | QA-V3-Owner31 Private    | PRE_ADMISSION

```

**Enquiries** — id | reference | first name:
```
 e05bcfdf-cd90-4149-9b54-395a2e087ec3 | ENQ-2026-0009   | QA-V3-Conv1
 6db27677-aa2c-4fc3-9e44-5a4cac2a9b33 | ENQ-2026-0017   | QA-V3-Ref1
 22b58d38-581c-45b6-884e-e22896868c95 | ENQ-2026-0049   | QA-V3-PreAdm1
 ff2bb709-d716-4fe8-8c8b-1c24cfaccbed | ENQ-2026-0086   | QA-V3-PreAdm2
 1d7db20e-aafa-4a2f-905e-d29c7dbe56bd | ENQ-2026-0117   | QA-V3-IAReview1
 e40b27af-ed9b-449f-a7ac-d7bc9bc5d8da | ENQ-2026-0148   | QA-V3-IALab
 a33effb0-75dd-4304-acd7-e732844a3877 | ENQ-2026-0152   | QA-V3-Race003
 a624ac67-d142-423d-a6f1-0cb562903cad | ENQ-2026-0158   | QA-V3-Race006
 ffb26ef1-fec5-42eb-9a1a-c4493f8641d4 | ENQ-2026-0168   | QA-V3-Race030-0
 77d12215-1121-43b0-aa94-5264f8246ded | ENQ-2026-0169   | QA-V3-Race030-1
 05dc7b1c-d49c-4c77-bd54-64147bd97ba8 | ENQ-2026-0170   | QA-V3-Race030-2
 0f0a5fa1-deac-4b38-8c31-857fa92fcaed | ENQ-2026-0192   | QA-V3-VPLab
 7b79f2de-a3b1-4ae4-b97c-31c4b4dc5520 | ENQ-2026-0202   | QA-V3-VPLab-1e3
 ab194a9e-aab4-49f7-b2d6-7845f4bc2dec | ENQ-2026-0204   | QA-V3-VPLab-200
 f8ef171f-3786-45a1-8af8-233252d18aea | ENQ-2026-0207   | QA-V3-VPLab-0
 e7235c2d-8575-45bd-8dd8-b2fb0d32259f | ENQ-2026-0209   | QA-V3-VPLab-3_75
 b3134983-1da3-4603-a915-ce8915c27a39 | ENQ-2026-0276   | QA-V3-Q10A
 c4038d46-be2e-4e13-9cd8-43961cc69f85 | ENQ-2026-0277   | QA-V3-Q10B
 f2be2441-7ce9-46eb-a9c4-934788be13a8 | ENQ-2026-0278   | QA-V3-Q10C
 2e6b87e1-4d39-4eca-8c64-727d9f0874ee | ENQ-2026-0309   | QA-V3-Q6
 ea232cae-833c-450c-9e1a-46aaa7387873 | ENQ-2026-0311   | QA-V3-Q6
 012075a1-edb9-4cfb-bede-acf2f134b233 | ENQ-2026-0312   | QA-V3-Sup
 c29f31d8-29f9-40d4-a93a-d7883b1ee5a4 | ENQ-2026-0313   | QA-V3-Adopt
 f6ff5de7-4a7b-4938-9229-f4baa715c6dd | ENQ-2026-0314   | QA-V3-Race008-0
 6fdfe661-f706-47bd-90c8-9e352e38e906 | ENQ-2026-0315   | QA-V3-Race008-1
 b21f6ad9-4acd-4aa9-ae8e-10f5c5f47465 | ENQ-2026-0338   | QA-V3-Sent051
 f821d174-c1c8-42d2-940a-8a8bdd077ce4 | ENQ-2026-0339   | QA-V3-Owner57
 73a8503a-65fb-4848-a612-8200aa6f1e04 | ENQ-2026-0340   | QA-V3-Owner31

```

Key plans: 19af7240-ade6-46df-a74a-2c0ae43a76a5 (Conv1, ENDED), 32dca84e/1a31308f/6820e3cd (Q10A), 29e702e8/2d2a012a/f43f2d9e (Q10B), 408e755f/7ade7c4a (Q10C), 9263037f (Q6), 5247d9b8/34f038f8 (Sup), 50b52ddd/99f52f7c/4106dcf7/f8c749bf/a0f2f8fe (VPLab hours tests), fffe133a (Adopt), c43de548/c2def855 (Race008). Quotes EQ-2026-0011, 0238–0240 (10 h), 0265 (6 h mixed), 0266 V1/V2 (superseded test), 0267, 0268, 0270, 0282 and others on the enquiries above. Scripts and raw output: coordination/qa/scratch/V3/ (t*.mjs, ui*.mjs, ui*.out, screenshots ui-*.png).

