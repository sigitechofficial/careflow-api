# Referral-to-care journey — work log

Living backlog from driving CareFlow end to end in the real UI, from a referral arriving to care
being delivered and billed, plus a single-source-of-truth (SSOT) review of the data behind it.
Covers `careflow-api` and `careflow-admin`.

Started 6 Dec 2026 on `main` (API `cce1650`, admin `20676998`), on a freshly migrated and seeded
local database. Items are **logged for pickup**, not scheduled. Keep appending.

## Rules for every item

Same rules as [QUALITY_WORK_LOG.md](QUALITY_WORK_LOG.md): enterprise depth, **root cause, no
patches**, `repo/path:line` evidence (re-check before starting, line numbers drift), and the same
item fields: severity, journey stage, where, current behaviour, root cause, why it matters,
enterprise fix, acceptance criteria, related, how verified.

ID prefixes:
- **JRY** — found by driving the UI (what a user actually experiences, with API and browser logs).
- **SSOT** — the same fact stored or computed in more than one place.
- **JMAP** — journey structure in code: states, transitions, handoffs, gating.

Severity: **Critical** wrong care/regulatory outcome, security/data breach, data loss or money wrong ·
**High** blocks a core journey step or fails an enterprise evaluation · **Medium** defect with a
workaround · **Low** polish or code health.

<!-- summary:start -->
## Summary

| Section | Critical | High | Medium | Low | Total |
|---|---|---|---|---|---|
| **JRY** | 32 | 107 | 74 | 19 | 232 |
| **SSOT** | 8 | 19 | 12 | 1 | 40 |
| **JMAP** | 3 | 17 | 14 | 1 | 35 |
| **All** | 43 | 143 | 100 | 21 | 307 |

Walkthrough (6 Dec 2026), one fictional referral end to end: referral → enquiry → assessment booking → quote → acceptance → service user → initial assessment → visit plan activation → rota generation → allocation (UI crashed; done via the same API the dialog calls) → carer check-in and completion (carer API, seeded carer) → call-monitoring alerts → visit reconciliation → invoice run. Round 3 added care plan → carer tasks, medication → MAR, incident → CQC candidate, payroll set-up and recording a death (JRY-54..61). Round 4 added carer sickness and holidays against allocations, pre-employment compliance at allocation, and reconciliation approval and override (JRY-62..69). Round 5 added a carer safeguarding concern and the family portal (JRY-70..74). Round 6 added a live package change: amendment, weekly-hours gate and carer notice (JRY-75..77). Round 7 added carer medication recording (eMAR) for scheduled, PRN and controlled medicines (JRY-78..81). Round 8 added carer observations and complaints (JRY-82..84). Round 9 added access control for carers and branch-scoped office staff, and clock-out gates (JRY-85). Round 10 added leavers (JRY-86) and three parallel testers: workforce (JRY-87..99), finance (JRY-100..120) and scheduling operations (JRY-121..133). Round 11 added clinical records (JRY-134..148), information governance (JRY-149..161) and CRM and reporting (JRY-162..173); re-verification on the updated code (merge 83000607) added JRY-174..178. Re-verified items: 1 fixed, 7 partly fixed, 87 still open (JRY-183 since fixed by the security hotfix, merge 5d00f9bd). Round 12 added carer app robustness and lone-worker safety (JRY-179..194), incidents and hospital stays (JRY-195..209), and night, live-in and household care with the hours-approvals queue (JRY-210..223).

### Critical items

- **JRY-14** — Stop mapping the referring professional as the person's next of kin
- **JRY-17** — Make funding on the referral and the quote one record
- **JRY-22** — Carry the accepted funding onto the service user at conversion
- **JRY-30** — Enforce the care-start gate on the server when a visit plan is activated
- **JRY-31** — Never generate visits before the package start date
- **JRY-36** — Stop draft assessment answers overwriting the live address that visits copy
- **JRY-40** — Make call-monitoring location checks fail closed and judge timing on the server
- **JRY-44** — Price commissioned visits from the funder contract, not a private premium card
- **JRY-49** — Refuse to pick between competing charge cards instead of choosing the last-edited one
- **JRY-54** — End care, visits and carer access when a death is recorded
- **JRY-66** — Refuse to allocate visits for a person who has died or left the service
- **JRY-67** — Block allocation when legally required pre-employment checks are missing
- **JRY-70** — Turn a carer's safeguarding concern into an alert and a case, and stop telling the carer the office knows when it does not
- **JRY-72** — Review portal changes to identity, address and home-access details before they reach carers
- **JRY-75** — Never withhold planned care to fit a weekly-hours figure; treat over-hours as a funding exception
- **JRY-78** — Record every medication administration as its own entry; never overwrite a dose
- **JRY-82** — Judge observations on the server against the person's ranges and escalate deterioration
- **JRY-85** — Enforce branch scope on every person sub-record endpoint, read and write
- **JRY-87** — Enforce branch scope on every employee sub-record endpoint, read and write
- **JRY-100** — Freeze a visit's billing once it is on an approved or locked invoice run, and never lock a visit whose invoice approval was withdrawn
- **JRY-121** — Never let a delivered visit be reopened or cancelled by a later allocation change
- **JRY-122** — Never let a two-carer visit start or close with one carer without an exception and an alert
- **JRY-134** — Check every new medicine against the person's allergies by drug class, show the warning in the office and in the Care app, and block or require a recorded override
- **JRY-135** — Let the office confirm a DNACPR / ReSPECT decision, and show the confirmed decision to carers on the visit screen
- **JRY-149** — Never let a user, or a mislabelled notification type, silence missed-visit safeguarding and late-visit alerts
- **JRY-150** — Provide subject access, rectification, restriction, erasure and retention for people and staff
- **JRY-179** — Let a carer raise an SOS whenever they are on shift, including after clock-out and between visits
- **JRY-180** — Route SOS to the on-call responder by a real channel, escalate it when nobody acknowledges, and treat "unsafe situation" as a staff-safety alert
- **JRY-183** — Never hard-delete SOS alerts, attendance, MAR or observations when an office user "resets" a visit
- **JRY-195** — Restore the visits a hospital stay called off when the person comes home early, and make the return prompt say what it will actually do
- **JRY-201** — Do not let closing an incident lock out its open Duty of Candour steps and corrective actions
- **JRY-215** — Make live-in care a scheduled, monitored and paid service, not a profile form
- **SSOT-04** — Stop stale enquiry coordinates being attached to the service user's address, and keep an address history
- **SSOT-07** — Stop draft initial-assessment answers writing straight into live, carer-facing records
- **SSOT-10** — Model commissioned hours once, effective-dated and typed, instead of as seven loosely synced copies
- **SSOT-11** — Stop reconstructing historical commissioned hours from the audit log for timebank and invoice charges
- **SSOT-13** — Carry the accepted quote's prices into the billing rate source instead of re-pricing from unrelated charge cards
- **SSOT-14** — Turn the accepted quote's funding split into the service user's funding lines at admission
- **SSOT-17** — Snapshot bill-to, PO, funding reference and person details on issued invoices
- **SSOT-18** — Make the person's lifecycle status drive plans, jobs, portal and billing
- **JMAP-01** — Enforce a server-side care-start gate before plan activation and visit generation
- **JMAP-02** — Run full allocation compliance on visit-plan generation and carer sync
- **JMAP-12** — Remove the hard-coded personal Bcc address from referral replies
<!-- summary:end -->

---

## JRY — UI walkthrough findings

_Logged as the walkthrough proceeds. Test person: "Margaret Okafor-Test" (fictional), referral
ENQ-2026-0001, Greenwich branch._

### JRY-01 — Give the referral inbox a working intake without AI or a connected mailbox
- **Severity:** High
- **Journey stage:** referral
- **Where:** admin `/crm/referral-inbox` (`careflow-admin/src/features/crm/`), API `careflow-api/src/referral-mailbox/`
- **Current behaviour:** With no mailbox connected and no `AI_API_KEY`, the inbox shows "Claude is not set up on the server yet" and, underneath, "Nothing needs you. New referrals are handled automatically." There is no way to paste an email, upload a referral document (PDF/DOCX from a council portal) or forward one manually into the inbox. Observed 6 Dec 2026.
- **Root cause:** The inbox is designed as the output view of an AI pipeline, not as the referral intake queue. Intake channels are mailbox connectors only, and processing depends on one AI provider being configured.
- **Why it matters:** Referrals arrive by portal download, fax-to-email, phone and paper as well as email. A provider without AI configured (or during an AI outage) has no intake queue, and the empty state says all is well while referrals may be missed. Response-time obligations to commissioners start at receipt.
- **Enterprise fix:** Make the inbox the single intake queue for every channel: mailbox connectors, manual upload (PDF/DOCX/image with OCR), paste-in email, phone/manual entry, and an API/webhook for portals. AI extraction becomes an optional enrichment step with a human review state; processing degrades to manual triage when AI is unavailable. Empty and error states reflect reality ("No intake channel connected: referrals are not being received").
- **Acceptance criteria:**
  - [ ] A user can create an inbox item by uploading a referral document or pasting an email, with no mailbox and no AI configured.
  - [ ] When AI is unavailable, items land in a manual triage state instead of being skipped.
  - [ ] The empty state never says referrals are handled automatically when no channel is connected.
- **Related:** JRY-05, JMAP (referral ingestion)
- **Verified:** observed in the running app
- **Status on batch 4 code (merge e97220b8, 7 Dec 2026):** **Still open** — No intake channel without AI/mailbox; the empty state still says referrals are handled automatically. No batch 4 change. Repro steps: `coordination/jry-batch4-reverify.md`.

### JRY-02 — Capture the facts a provider needs at referral: contact, NHS number, GP, next of kin, consent, risks
- **Severity:** High
- **Journey stage:** referral
- **Where:** admin `/crm/new?kind=REFERRAL` (`careflow-admin/src/features/crm/`), API `careflow-api/src/crm/`
- **Current behaviour:** The referral form captures name, DOB, branch, address, care-plan areas, free-text needs, referrer details, intake, hours, start date and funding. It has no phone number for the person, no NHS number, no GP, no next of kin / main contact / LPA, no consent or lawful-basis record for holding the referral, no discharge date or current location (hospital ward), and no intake risk flags (lives alone, safeguarding concern, key safe handling, infection risk, environmental risks). In the test referral these facts had to go into free-text notes ("Lives alone… Key safe in place").
- **Root cause:** The enquiry model is a sales/CRM lead, not a referral record. Clinical and safeguarding facts are deferred to the initial assessment, so they are either lost or retyped later.
- **Why it matters:** Hospital-discharge and council referrals carry exactly these facts. Without them the provider cannot contact the person, book the assessment, check capacity, or spot urgent risks before the first visit. Re-entering them later creates divergent copies (see SSOT items).
- **Enterprise fix:** Model the referral as a structured intake: person contact, NHS number (with PDS lookup), GP practice, contacts/NOK/LPA, current location and discharge date, presenting needs and risk flags, consent/lawful basis and who gave it. Store these once on a person record that the enquiry, assessment and service user all reference (SSOT), not as enquiry-only fields.
- **Acceptance criteria:**
  - [ ] All listed facts can be captured as structured fields at referral.
  - [ ] Those facts appear on the assessment and the service user without retyping, and an edit in one place is visible everywhere.
  - [ ] An urgent risk flag at referral is visible to whoever books the assessment and the first visit.
- **Related:** SSOT (identity, contacts), JRY-03
- **Verified:** observed in the running app
- **Status on batch 4 code (merge e97220b8, 7 Dec 2026):** **Still open** — The referral form still has no person phone, NHS number, GP, next of kin/LPA, consent/lawful basis, discharge date/location or risk flags. Repro steps: `coordination/jry-batch4-reverify.md`.

### JRY-03 — Stop using care-plan form templates as the "care needs" list at referral
- **Severity:** Medium
- **Journey stage:** referral
- **Where:** admin `/crm/new`, "Care needs: Select care plans…" (hint "Care plans from Settings → Care pathway"); API `GET /crm/enquiries/care-plans`
- **Current behaviour:** The care-needs picker lists care-plan form templates, including entries that are not needs ("Care Plan review form", "Advance"). The referral record then shows them under "CARE PLANS".
- **Root cause:** No needs taxonomy exists; the referral borrows the care-plan template catalogue, coupling intake classification to how care-plan forms are configured.
- **Why it matters:** Renaming or adding a care-plan form changes what a referral can say about needs; reporting on referral demand by need is meaningless; staff see "care plans" on a referral.
- **Enterprise fix:** A managed needs taxonomy (personal care, mobility, medication support, nutrition, continence, cognition, mental health, end of life, domestic, social…) mapped to care-plan sections. Referral, assessment and care plan reference the same taxonomy.
- **Acceptance criteria:**
  - [ ] The referral picker lists needs, not form templates.
  - [ ] Each need maps to the care-plan sections it pre-populates.
- **Related:** JRY-02, SSOT (care needs)
- **Verified:** observed in the running app
- **Status on batch 4 code (merge e97220b8, 7 Dec 2026):** **Still open** — "Care needs" is still "Select care plans…" with hint "Care plans from Settings → Care pathway". Repro: same form, Care needs picker. Repro steps: `coordination/jry-batch4-reverify.md`.

### JRY-04 — Split "funding type" into funder, contract basis and service type
- **Severity:** Medium
- **Journey stage:** referral
- **Where:** admin `/crm/new` "Funding type" (managed in Settings → Funding types); API `GET /crm/enquiries/funding-types`
- **Current behaviour:** One list mixes who pays ("Local authority", "Direct payment — self-managed", "Attorney / lasting power of attorney funds", "Court of Protection deputy"), the contract basis ("block contract", "framework contract", "spot purchase") and the service type ("enablement / reablement", "respite / short break", "emergency / crisis").
- **Root cause:** Three independent dimensions are flattened into one list.
- **Why it matters:** Billing, rates, invoice rules, commissioner reporting and split funding depend on these dimensions separately. A reablement package on a block contract cannot be represented.
- **Enterprise fix:** Model funder (organisation or person), funding mechanism, contract (with rates and terms) and service type as separate references, with split funding over time. Rates and invoices derive from the contract, not from a label.
- **Acceptance criteria:**
  - [ ] A package records funder, contract basis and service type independently, and can have more than one funder.
  - [ ] Invoices and rates resolve from the contract reference.
- **Related:** SSOT (funding and rates), JRY-07
- **Verified:** observed in the running app
- **Status on batch 4 code (merge e97220b8, 7 Dec 2026):** **Still open** — "Funding type" still mixes payer, contract basis and service type ("Local authority — spot purchase" chosen for ENQ-2026-0007). Repro: same form, Funding type picker, hint "Managed in Settings → Funding types". Repro steps: `coordination/jry-batch4-reverify.md`.

### JRY-05 — Start the referral clock at receipt, assign an owner and acknowledge the referrer
- **Severity:** High
- **Journey stage:** referral
- **Where:** admin referral record `/crm/$enquiryId` ("Not recorded: source detail, received"); API `careflow-api/src/crm/`
- **Current behaviour:** "Received at" is optional and is not defaulted to the creation time, so the test referral shows it as "Not recorded". There is no acknowledgement to the referrer and no response-time target, and the owner defaults to "Unassigned" with no prompt or queue.
- **Root cause:** Referral handling has no service-level model: no received-time contract, no SLA policy per source and urgency, no ownership rule.
- **Why it matters:** Councils and discharge teams expect a response within hours; urgent and emergency referrals need same-day action. Without a clock and an owner, referrals sit unseen, and response performance cannot be reported to commissioners.
- **Enterprise fix:** Make received-at mandatory (defaulted from the channel); SLA policies by source and urgency with timers, escalation and breach reporting; auto-assignment rules per branch; acknowledgement to the referrer from a template, quoting the enquiry reference.
- **Acceptance criteria:**
  - [ ] Every referral has a received-at time and an owner on creation.
  - [ ] An urgent referral not actioned within its SLA escalates to the branch manager.
  - [ ] The referrer receives an acknowledgement with the reference number.
- **Related:** JRY-01
- **Verified:** observed in the running app
- **Status on batch 4 code (merge e97220b8, 7 Dec 2026):** **Still open** — Received-at not defaulted, owner Unassigned, no acknowledgement. Repro steps: `coordination/jry-batch4-reverify.md`.

### JRY-06 — Make one governed route from referral to service user
- **Severity:** High
- **Journey stage:** conversion
- **Where:** admin referral record `/crm/$enquiryId` (buttons "Start full initial assessment", "Create service user", "Create quotation"); quote route `/crm/$enquiryId/quotes/$quotationId/$versionId/service-user`; `/service-users/add`
- **Current behaviour:** A brand-new referral at stage "New" offers three ways to create a service user: start the initial assessment ("makes a Pre-admission service user from this enquiry; the enquiry stays at its stage"), "Create service user" directly, and conversion from a quote. A fourth is `/service-users/add`. None requires the previous stage to be complete.
- **Root cause:** No lifecycle model spans enquiry → assessment → acceptance → service user; each feature added its own entry point.
- **Why it matters:** Duplicate service users, service users with no assessment or agreed package, enquiries left open after conversion, and data captured on one route missing from the others (SSOT).
- **Enterprise fix:** One person lifecycle (referral → assessment → offer/decision → pre-admission → active) with explicit, permissioned transitions; every entry point drives the same state machine and creates or links the same person record. Detail in the JMAP items.
- **Acceptance criteria:**
  - [ ] Every route to a service user goes through the same transition service and links the enquiry.
  - [ ] A service user cannot become active without a completed assessment and an agreed package (configurable per service type).
- **Related:** JMAP, SSOT
- **Verified:** observed in the running app
- **Status on batch 4 code (merge e97220b8, 7 Dec 2026):** **Partly fixed** (RP-10 `a029d927`, `4315fa53`; RP-05 `93aba9c8`) — All person-making routes now go through one conversion service; Mark as won needs an agreement; the board cannot drop onto Won. Still failing: "Start full initial assessment" creates a Pre-admission person from an enquiry at any stage, **including a Lost one**, outside the conversion rules (see JRY-164 and JRY-224). Repro steps: `coordination/jry-batch4-reverify.md`.

### JRY-07 — Separate branches from the councils and contracts they serve
- **Severity:** Medium
- **Journey stage:** cross-stage
- **Where:** branch picker on `/crm/new` and elsewhere
- **Current behaviour:** Branch names mix organisational units and commissioning arrangements: "Allfor Care Doncaster", "London · Allfor Care Croydon", "London · Greenwich council - Greenwich", "London · Bexley ISF - Bexley". A council and a funding mechanism (ISF) appear as branches.
- **Root cause:** No separate model for commissioners and contracts, so contracts were created as locations.
- **Why it matters:** Branch reporting mixes operations with contracts; one branch serving two councils, or one council served by two branches, cannot be represented; CQC registration is per location, not per contract.
- **Enterprise fix:** Keep locations as the organisational and CQC unit (org → region → branch). Model commissioners and contracts separately and link packages to both.
- **Acceptance criteria:**
  - [ ] Branch lists contain only organisational units.
  - [ ] A package records its branch and its contract independently.
- **Related:** JRY-04, QM-GOV (organisation hierarchy)
- **Verified:** observed in the running app
- **Status on batch 4 code (merge e97220b8, 7 Dec 2026):** **Still open** — Branch picker still lists "London · Greenwich council - Greenwich" (and other council/contract names) as branches. Repro: `/crm/new` → Receiving branch. Repro steps: `coordination/jry-batch4-reverify.md`.

### JRY-08 — Label every input on the enquiry and referral form
- **Severity:** Medium
- **Journey stage:** referral
- **Where:** admin `/crm/new`; in the accessibility tree, First name, Last name, referring organisation, reference, referrer name/role/phone/email, source detail and hours have no accessible name
- **Current behaviour:** Visible labels are not associated with their inputs, so screen readers announce an unnamed edit field.
- **Root cause:** Fields are rendered without label/id pairing or `aria-labelledby`, and no shared form-field component enforces it.
- **Why it matters:** WCAG 2.2 AA failure on the first screen of the journey; public-sector buyers test for this.
- **Enterprise fix:** One shared form-field component that always binds label, hint and error to the control; axe check in CI.
- **Acceptance criteria:**
  - [ ] Every control on the form has an accessible name matching its visible label (axe passes).
- **Related:** QM-UX-08
- **Verified:** observed in the running app (accessibility tree)
- **Status on batch 4 code (merge e97220b8, 7 Dec 2026):** **Partly fixed** (not a batch 4 change) — Most inputs on `/crm/new` are now wrapped in their `<label>` (`input.labels` returns "First name*", "Last name*", "Referring organisation*", "Name", "Role", "Phone", "Email", "Hours per week*" …), so they have accessible names. Still unnamed: the address finder's postcode box and "Start typing the address or postcode…" (placeholder only), and the companion text inputs next to each date field (no label, no aria). Selects take the whole label text including every option ("Source Self Family GP Hospital …"). Repro steps: `coordination/jry-batch4-reverify.md`.

### JRY-09 — Show validation errors once, on the field, in plain words
- **Severity:** Medium
- **Journey stage:** referral
- **Where:** admin `/crm/new`, submit without a branch
- **Current behaviour:** Submitting without a branch shows two identical toasts: "Choose the branch that received this enquiry. Please try again or contact support if the problem continues." The field itself is not marked.
- **Root cause:** Client validation errors go through the generic API-error toast path, which appends support text, and the error is dispatched twice.
- **Why it matters:** Users are told to contact support for a missing field; duplicated messages look broken.
- **Enterprise fix:** Separate validation errors (inline, on the field, focus moved) from system errors (toast with retry and correlation ID); fix the double dispatch at its source.
- **Acceptance criteria:**
  - [ ] A missing required field shows one inline error and moves focus to it.
  - [ ] System-error toasts carry a correlation ID; validation messages never mention support.
- **Related:** QM-UX-08
- **Verified:** observed in the running app
- **Status on batch 4 code (merge e97220b8, 7 Dec 2026):** **Still open** — Submitting without a branch shows a toast "Choose the branch that received this enquiry. Please try again or contact support if the problem continues."; the field is not marked and focus does not move. Repro steps: `coordination/jry-batch4-reverify.md`.

### JRY-10 — Store structured addresses with a property identifier
- **Severity:** Medium
- **Journey stage:** referral
- **Where:** admin `/crm/new` address block
- **Current behaviour:** Postcode lookup returns only the town ("Found SE10 9NF in Greenwich. Type the house number and street below"); the address is then one free-text line plus postcode.
- **Root cause:** No address model (lines, town, postcode, UPRN, coordinates) and no property-level lookup provider.
- **Why it matters:** Scheduling, travel time, mileage, invoices and safeguarding need a precise, consistent address; free text produces divergent copies across enquiry, service user and invoices.
- **Enterprise fix:** Structured address with UPRN and coordinates from a property-level lookup (e.g. OS Places / AddressBase), stored once on the person and referenced elsewhere.
- **Acceptance criteria:**
  - [ ] Choosing a postcode offers the property list; the stored address has lines, postcode, UPRN and coordinates.
- **Related:** SSOT (address)
- **Verified:** observed in the running app
- **Status on batch 4 code (merge e97220b8, 7 Dec 2026):** **Still open** (env-limited; `IDEAL_POSTCODES_API_KEY` unset) — "Found SE10 9NF in Greenwich. Type the house number and street below." Address stored as one line: enquiry `addressLine "Greenwich22 Reverify Road, Greenwich"` (the lookup pre-fills "Greenwich" into the line, and my typing was appended to it — reviewer input, but the pre-fill into a free-text line is how it got there), service user `ServiceUserAddress.addressLine1` the same, `town null`, no UPRN, lat/long null. Repro steps: `coordination/jry-batch4-reverify.md`.
- **Lead check (env):** The town-only result is because `IDEAL_POSTCODES_API_KEY` is unset locally (`/address-lookup/status` → `addressList: false`). With the key, a property list with lines and coordinates is returned. The remaining defect is the degraded mode (single free-text line, no UPRN) and the lack of structured storage.

### JRY-11 — Stop tracking runtime upload folders in git
- **Severity:** Low
- **Journey stage:** cross-stage
- **Where:** `careflow-api/uploads/` (408 tracked files); a normal local setup rewrote 145 tracked `uploads/care-pathway/standard/*.svg` files (line endings)
- **Current behaviour:** After a standard local setup, `git status` shows 145 modified files under `uploads/`.
- **Root cause:** Shipped product assets (standard icons) live in the runtime uploads folder, which the seed writes to.
- **Why it matters:** Developers commit noise or lose real changes; product assets share a folder with user uploads (see QM-GOV-19 for that folder's public exposure).
- **Enterprise fix:** Move product assets to a versioned static location; keep `uploads/` (or blob storage) runtime-only and git-ignored.
- **Acceptance criteria:**
  - [ ] A fresh setup leaves `git status` clean.
- **Related:** QM-GOV-19
- **Verified:** observed (`git status` after setup)
- **Status on batch 4 code (merge e97220b8, 7 Dec 2026):** **Still open** — `git -C careflow-api status --short uploads | wc -l` → 137 modified files under `uploads/care-pathway/standard/`. Repro steps: `coordination/jry-batch4-reverify.md`.

### JRY-12 — Pin the database session time zone to UTC
- **Severity:** Low
- **Journey stage:** cross-stage
- **Where:** local Postgres, `current_setting('TimeZone')` = `Asia/Karachi` (inherited from the host)
- **Current behaviour:** The app displays London dates correctly (checked: "05/12/2026" at 23:40 UTC is right), but the database session time zone follows the host machine.
- **Root cause:** No explicit time zone in the database or connection configuration.
- **Why it matters:** SQL using `now()::date`, `date_trunc` or timestamp-to-date casts gives different answers per environment, so bugs appear on some machines only.
- **Enterprise fix:** Set `timezone=UTC` at database and connection level; do all civil-date conversion in the application with the organisation time zone.
- **Acceptance criteria:**
  - [ ] `SHOW TimeZone` returns UTC in every environment.
- **Related:** —
- **Verified:** observed (SQL query)
- **Status on batch 4 code (merge e97220b8, 7 Dec 2026):** **Still open** — `select current_setting('TimeZone')` → `Asia/Karachi`. Repro steps: `coordination/jry-batch4-reverify.md`.

### JRY-13 — Keep form reference data usable when the API blips
- **Severity:** Low
- **Journey stage:** cross-stage
- **Where:** admin `/crm/new` during an API restart (owners, funding types, care plans, settings all returned 500)
- **Current behaviour:** Field hints change to "Could not load funding types" / "Could not load staff list" and stay that way; there is no retry, and the form can still be submitted with those fields empty.
- **Root cause:** Reference-data queries fail once and render a static error as help text; no retry/backoff or blocking state for required reference data.
- **Why it matters:** A brief outage silently degrades data quality on records created during it.
- **Enterprise fix:** Shared reference-data hooks with retry/backoff, an inline "Retry" action, and a submit guard when required reference data failed to load.
- **Acceptance criteria:**
  - [ ] After a transient 500, reference lists reload automatically or with one click; submit is blocked while required lists are unavailable.
- **Related:** QM-UX (loading and error states)
- **Verified:** observed in the running app
- **Status on batch 4 code (merge e97220b8, 7 Dec 2026):** **Still open** (code read + new evidence) — `EnquiryForm.tsx:536, 586` still render "Could not load funding types" / "Could not load staff list" as the hint with no retry. Evidence: during the API recompile at 22:13 UTC, `GET /api/crm/enquiries/9b3cfbb3-…` returned 500 and the enquiry page showed "Enquiry not found — This enquiry may have been removed." (the record existed). A server error is shown as "removed". Repro steps: `coordination/jry-batch4-reverify.md`.

### JRY-14 — Stop mapping the referring professional as the person's next of kin
- **Severity:** Critical
- **Journey stage:** conversion
- **Where:** admin `/crm/$enquiryId/quotes/$quotationId/$versionId/service-user` ("People: Family or next of kin — Priya Shah · 020 8921 0000 · priya.shah@example.test"); API conversion in `careflow-api/src/crm/`
- **Current behaviour:** For a referral whose referrer is a council social worker (role "Social worker", source "Local Authority"), the create-service-user screen lists that social worker as the person's family / next of kin, ready to be written to the new service user.
- **Root cause:** The enquiry has one "contact" slot that holds either a family enquirer or a professional referrer, and conversion maps it to next of kin regardless of the referral type, role or source.
- **Why it matters:** Next of kin is who staff call in an emergency, who receives family-level information, and who is consulted about care. Recording a professional there is a confidentiality breach waiting to happen and leaves the real family unrecorded.
- **Enterprise fix:** Model referrer (professional, organisation, role) and the person's contacts (relationship, NOK flag, LPA, emergency contact, consent to share) as distinct entities. Conversion carries the referrer to a "professionals involved" record and never to NOK; NOK must be explicitly captured and confirmed.
- **Acceptance criteria:**
  - [ ] Converting a professional referral never creates a next-of-kin or family contact from the referrer.
  - [ ] The referrer appears under professionals involved with organisation and role.
  - [ ] An enquiry from a family member maps to a contact only with an explicit relationship.
- **Related:** JRY-02, SSOT (contacts)
- **Verified:** observed in the running app
- **Status on batch 4 code (merge e97220b8, 7 Dec 2026):** **Fixed** (RP-56 `0e6f9227`) — Converting ENQ-2026-0007 made Rita Socialwork a professional contact (`isProfessional true`, `isPrimary false`, organisation "Reverify4-Test Royal Borough ASC", role "Social worker", reference R4-REF-001, relationship "Social Worker"). The create-service-user checklist showed "Family or next of kin — MISSING". The convert dialog lists her as "Referrer (professional contact)".

### JRY-15 — Do not create an Active service user before assessment, funding approval and agreement
- **Severity:** High
- **Journey stage:** conversion
- **Where:** admin create-service-user screen after quote acceptance ("A new service user is created … as Active, and the enquiry is marked Won. 12 things still missing — you can still create the service user and complete them later.")
- **Current behaviour:** With the assessment "booked, not yet carried out", the council funding "pending approval" and no signed agreement, the screen still offers to create the service user as Active (readiness shown as "6 of 18").
- **Root cause:** Readiness is computed and displayed but not enforced; status on creation is hard-wired to Active rather than derived from the lifecycle.
- **Why it matters:** Active service users can be scheduled, invoiced and counted in capacity and CQC data before care is safely assessed or funded. Care could start without a risk assessment; the provider could deliver unfunded care.
- **Enterprise fix:** Create the person as Pre-admission and move to Active only through a transition that checks configurable gates (assessment complete and signed off, risk assessments done, funding confirmed or a recorded override with reason and approver, agreement signed). Readiness items become the gate definitions.
- **Acceptance criteria:**
  - [ ] Conversion creates a Pre-admission record when any mandatory gate is open.
  - [ ] Moving to Active with an open gate requires an override with reason, recorded in the audit trail.
- **Related:** JRY-06, JMAP
- **Verified:** observed in the running app
- **Status on batch 4 code (merge e97220b8, 7 Dec 2026):** **Fixed** (RP-12 `f135ef6f`, `8def1b06`, RP-63 `b3a9ef79`) — Conversion created a **Pre-admission** person. Ticking "Make them active now" returned the not-ready dialog and nothing was written (DB: enquiry still OFFER, no person). Make active from the record → "Not ready … 2 required checks are not met"; the override (reason ≥ 20 chars) wrote `CareStartReadinessOverride` (gates ASSESSMENT, FUNDING; expires 03/01/2027) and audit rows `care_start_readiness_overridden` + `service_user_status_changed`.

### JRY-16 — Price quotes from the funder's contract and rate card, not a typed hourly rate
- **Severity:** High
- **Journey stage:** quote
- **Where:** admin `/crm/$enquiryId/quotes/new` ("Hourly rate (£ per carer per hour)*", placeholder "e.g. 25.00"); funders in Settings → Funders show "Standard rates —"
- **Current behaviour:** The hourly rate is typed by hand on each quote. The funder's standard rates are not used (the seeded funders have none), and billing rate cards are not consulted.
- **Root cause:** Quotes, funder rates and billing rate cards are separate stores with no reference between them.
- **Why it matters:** A quote can be accepted at a rate that differs from the council contract and from what billing later invoices; margin, invoices and commissioner disputes follow.
- **Enterprise fix:** Quotes resolve rates from the funder contract (rate card by service type, time band, day type and carers), show the source, and require an authorised override with reason to deviate. Billing uses the same contract reference.
- **Acceptance criteria:**
  - [ ] Choosing a funder with a contract pre-fills every rate from its rate card.
  - [ ] Any manual rate change records who, why and the contract rate it replaced.
  - [ ] An invoice line for an accepted package uses the same rate as the accepted quote.
- **Related:** JRY-04, SSOT (rates)
- **Verified:** observed in the running app
- **Status on batch 4 code (merge e97220b8, 7 Dec 2026):** **Still open** (RP-07 not started) — The quote still asks for "Hourly rate (£ per carer per hour)*" typed by hand (placeholder "e.g. 25.00"); choosing Royal Borough of Greenwich did not fill any rate. Repro steps: `coordination/jry-batch4-reverify.md`.

### JRY-17 — Make funding on the referral and the quote one record
- **Severity:** Critical
- **Journey stage:** quote
- **Where:** referral form "Funding type" (Settings → Funding types); quote "Who pays" funders (Settings → Funders); Settings → Funding routes; quote footer "Funding type: Private (set from the funders)"
- **Current behaviour:** The referral recorded "Local authority — spot purchase" from the Royal Borough of Greenwich. The new quote ignored it: "No funders — the client pays the full amount", "Funding type: Private (set from the funders)", "Client pays per week £343.00", and still said "Everything is filled in. Ready to approve." Greenwich was not in the funder list at all; it had to be created in Settings. After adding the funder the quote said "Funding type: Local authority" while the referral and the conversion screen still say "Local authority — spot purchase".
- **Root cause:** Three unconnected catalogues (Funding types, Funders, Funding routes) and per-stage copies of funding, with the quote deriving its own type from its funder lines.
- **Why it matters:** A council-funded person can be sent a private quote for £343/week; funding facts disagree between enquiry, quote and service user; invoices may go to the wrong payer.
- **Enterprise fix:** One funding arrangement per package, referencing a funder organisation and contract, created at referral and carried (by reference) through quote, service user and billing. Catalogues merged into funder → contract → service type. The quote cannot be approved while its funding contradicts the referral without an explicit change.
- **Acceptance criteria:**
  - [ ] A quote created from a referral starts with the referral's funder and contract.
  - [ ] The referrer's organisation can be selected or created as a funder from the referral.
  - [ ] Funding shown on enquiry, quote, service user and invoice is the same record.
- **Related:** JRY-04, JRY-07, SSOT (funding)
- **Verified:** observed in the running app
- **Status on batch 4 code (merge e97220b8, 7 Dec 2026):** **Partly fixed** (RP-19 work before batch 4; RP-62 `76796856`) — The quote now warns "The enquiry's funding type is 'Local authority — spot purchase', but the quote has no council, NHS or other funder…", and the funding line is carried to the service user. Still failing: the new quote starts with **no funder** ("No funders — the client pays the full amount", "Funding type: Private (set from the funders)") and, at the same time, the header says **"Everything is filled in. Ready to approve."**; referral funding type and quote funders are still separate catalogues; the referring organisation cannot be picked as a funder from the referral. Repro steps: `coordination/jry-batch4-reverify.md`.

### JRY-18 — Require billing details for a funder before it can be used
- **Severity:** Medium
- **Journey stage:** quote
- **Where:** admin Settings → Funders → Add funder
- **Current behaviour:** "Royal Borough of Greenwich" (type Local Authority) was saved with only a name and type: no billing contact, email, address, payment terms or rates. It was immediately usable on a quote.
- **Root cause:** No completeness rules per funder type; invoicing requirements are not expressed on the funder model.
- **Why it matters:** Invoices to the council will have no address or contact; payment terms are unknown; this surfaces only at the first invoice run.
- **Enterprise fix:** Funder-type rules (council/NHS need billing contact, address, PO requirements, terms; self-funders need a payer person) enforced before the funder can carry an approved funding line.
- **Acceptance criteria:**
  - [ ] A Local Authority funder without billing contact and address cannot be used on an approved quote.
- **Related:** JRY-17
- **Verified:** observed in the running app
- **Status on batch 4 code (merge e97220b8, 7 Dec 2026):** **Still open** — Funder "Royal Borough of Greenwich" `419a3e35-0758-416d-aba7-42a1d487ad75` has only name and funding type (no billing contact, email, address, terms). It was used on approved quote EQ-2026-0009 and carried to funding line `1fe98247-…` with every `billing*` field null. Repro steps: `coordination/jry-batch4-reverify.md`.

### JRY-19 — Book assessments as real appointments with qualified assessors
- **Severity:** High
- **Journey stage:** assessment
- **Where:** referral record "Book assessment visit" → opens the whole enquiry edit form (Assessment date & time, Assessor, Assessment place)
- **Current behaviour:** Booking an assessment is three fields on the edit form. The assessor list includes every user, including role accounts ("Branch Admin", "Care Coordinator", "Company Admin") and carers; the chosen assessor (Amina Yusuf) is a carer login (`carer1.greenwich@careadmin.local`). No notification or task was created for the assessor (0 notifications), no calendar entry exists, the person and referrer are not told, and the enquiry stage stays "New".
- **Root cause:** The assessment booking is a set of enquiry fields, not an appointment with an owner, competence rule and lifecycle.
- **Why it matters:** Assessments are missed or done by unqualified staff; nobody knows they are booked; the pipeline misreports where referrals are.
- **Enterprise fix:** An assessment appointment entity linked to the person: assessor filtered by competence/role and branch, availability and travel, calendar entry, notifications to assessor and contact, stage transition on booking and on completion, reschedule/cancel with reason.
- **Acceptance criteria:**
  - [ ] Only staff with the assessor competence for the branch can be chosen.
  - [ ] Booking creates a calendar entry and notifies the assessor; the enquiry moves to Assessment.
- **Related:** JRY-06, JMAP
- **Verified:** observed in the running app and DB query
- **Status on batch 4 code (merge e97220b8, 7 Dec 2026):** **Partly fixed** (RP-05 `93aba9c8`, RP-09 `9c8beee6`) — Booking now moves the enquiry to Assessment and writes "Assessment booked" + "Moved to ASSESSMENT" events, and the outcome can be recorded after the time. Still failing: booking is still the whole edit form; the Assessor list still offers carers (Amina Yusuf, Chloe Mensah, Liam Walsh) and role accounts (Branch Admin, Care Coordinator, Company Admin, Master Allocator, Site Manager, Staff Allocator, Super Admin); no notification, task or calendar entry for the assessor. Repro steps: `coordination/jry-batch4-reverify.md`.

### JRY-20 — Separate quote preparation from approval
- **Severity:** Medium
- **Journey stage:** quote
- **Where:** quote "Review & Send" → "Approve" (the same Super Admin who drafted it approved it)
- **Current behaviour:** The drafter can approve their own quote; there is a "Submit for approval" option but nothing requires it.
- **Root cause:** No approval policy (who may approve, thresholds, segregation of duties).
- **Why it matters:** Pricing commitments to councils and families without a second check; enterprise buyers expect four-eyes control on pricing.
- **Enterprise fix:** Approval policies by value, margin and deviation from contract rate, with segregation of duties and an audit trail.
- **Acceptance criteria:**
  - [ ] When policy requires, the drafter cannot approve their own quote.
- **Related:** JRY-16
- **Verified:** observed in the running app
- **Status on batch 4 code (merge e97220b8, 7 Dec 2026):** **Still open** (RP-07 not started) — Super Admin drafted and approved EQ-2026-0008 and EQ-2026-0009 alone ("Approve" offered next to "Submit for approval"; `POST …/approve` 201). Repro steps: `coordination/jry-batch4-reverify.md`.

### JRY-21 — Address the quote to the right party and allow electronic acceptance
- **Severity:** Medium
- **Journey stage:** quote
- **Where:** quote client preview / PDF
- **Current behaviour:** The PDF reads "Prepared for Margaret Okafor-Test" although it is sent to the commissioning social worker; issue and validity dates are ISO ("2026-12-05", "2027-01-04") unlike the UK format used elsewhere; acceptance is "please contact us; acceptance is recorded by our office"; "Sent at" is not defaulted when recording an external send.
- **Root cause:** One recipient model for private and commissioned packages; document dates not formatted with the org date format; no acceptance channel.
- **Why it matters:** Councils expect a provider response addressed to them with their reference; manual acceptance loses evidence of what was agreed and when.
- **Enterprise fix:** Recipient chosen by funding arrangement (commissioner vs person/family), commissioner reference on the document, org date format everywhere, and a secure acceptance link with recorded identity, time and version.
- **Acceptance criteria:**
  - [ ] A council-funded quote is addressed to the commissioner with their case reference.
  - [ ] Dates on client documents use the org date format.
  - [ ] A recipient can accept the exact version online and the acceptance is recorded.
- **Related:** JRY-14
- **Verified:** observed in the running app
- **Status on batch 4 code (merge e97220b8, 7 Dec 2026):** **Still open** — Preview/PDF for the council-funded EQ-2026-0008: "Prepared for Reverify4-Test Journeyperson", "Issue date 2026-12-06", "Valid until 2027-01-05", "Proposed start 2026-12-14" (ISO), "To accept, please contact us; acceptance is recorded by our office." Record send "Emailed outside CareFlow": "Sent at" empty by default. Repro steps: `coordination/jry-batch4-reverify.md`.

### JRY-22 — Carry the accepted funding onto the service user at conversion
- **Severity:** Critical
- **Journey stage:** conversion
- **Where:** conversion from accepted quote EQ-2026-0001 V1 → service user `a00a72ff-…` (local DB, 6 Dec 2026)
- **Current behaviour:** The accepted quote had one funding line: Royal Borough of Greenwich, Local Authority, 100%, £343.00/week, "pending approval". After "Create service user" the service user has **0** `ServiceUserFunding` rows. The conversion screen's "Funding" check was based on the quote's own rows, not on what the service user would get.
- **Root cause:** Funding lives on the quote and is not carried by reference or converted; the service-user funding model is separate (see SSOT-13 / SSOT-14).
- **Why it matters:** Billing has no payer for an active, council-funded service user; invoices either fail or default to the person; commissioner approval status is lost.
- **Enterprise fix:** One funding arrangement entity created at referral/quote and referenced by the service user (SSOT-13/14 design). Conversion links it; it is never copied or dropped. Conversion fails (in a transaction) if funding cannot be linked.
- **Acceptance criteria:**
  - [ ] After converting an accepted quote, the service user's funding equals the quote's funding (funder, share, amount, approval status), as the same record.
  - [ ] Conversion cannot complete with the funding left behind.
- **Related:** JRY-17, SSOT-13, SSOT-14
- **Verified:** observed in the running app and DB query
- **Status on batch 4 code (merge e97220b8, 7 Dec 2026):** **Partly fixed** (RP-19, before batch 4) — After conversion the person has funding line `1fe98247-…`: Royal Borough of Greenwich, £182/wk, £26/h, 7 h, start 14/12/2026, status PENDING, `sourceQuotationVersionId b3a77e5f-…`, charge card "Reverify4-Test Journeyperson — quoted rates (EQ-2026-0009 V1)". Still failing the acceptance criterion "as the same record": it is a copy; the quote's funding row (`PENDING_APPROVAL`) and the person's line (`PENDING`) are separate and can diverge. Repro steps: `coordination/jry-batch4-reverify.md`.

### JRY-23 — Store contacts with structured names and a real relationship
- **Severity:** High
- **Journey stage:** conversion
- **Where:** `ServiceUserContact` row created by conversion (local DB): `firstName: "Priya Shah"`, `lastName: null`, `relationshipTypeId` → "Other", `isPrimary: true`, `notes: "From enquiry ENQ-2026-0001"`
- **Current behaviour:** Confirms JRY-14 in the database: the referring social worker became the service user's **primary contact**, with her full name in the first-name field and the relationship "Other".
- **Root cause:** The enquiry stores the contact as one name string; conversion pours it into the first-name field and defaults relationship to Other and primary to true.
- **Why it matters:** Contact lists, letters and search break on unstructured names; the primary contact is a professional, not family.
- **Enterprise fix:** Part of JRY-14: structured person names for contacts, explicit relationship captured at intake, no defaulting to primary.
- **Acceptance criteria:**
  - [ ] Converted contacts have separate first and last names and the relationship captured at intake; none is primary unless chosen.
- **Related:** JRY-14, SSOT (contacts)
- **Verified:** DB query
- **Status on batch 4 code (merge e97220b8, 7 Dec 2026):** **Partly fixed** (RP-56) — Converted contact is not primary, is professional, relationship "Social Worker". Still failing: `firstName "Rita Socialwork"`, `lastName null`. Repro steps: `coordination/jry-batch4-reverify.md`.

### JRY-24 — Use one readiness model for a new service user
- **Severity:** Medium
- **Journey stage:** conversion
- **Where:** conversion screen "Ready 6 of 18"; service-user overview "Get ready for care 6 / 21"; profile header "25% complete"
- **Current behaviour:** Three screens measure the same person's readiness three ways and disagree. The date of birth on the profile header is shown in red as "12-03-1941", a third date format.
- **Root cause:** Each screen computes its own checklist; no shared readiness definition.
- **Why it matters:** Managers cannot tell what is really missing; the gate design in JRY-15 needs one definition.
- **Enterprise fix:** One readiness/gate definition (configurable per service type) served by the API and rendered everywhere.
- **Acceptance criteria:**
  - [ ] The conversion screen, overview and header show the same items and the same count.
- **Related:** JRY-15
- **Verified:** observed in the running app
- **Status on batch 4 code (merge e97220b8, 7 Dec 2026):** **Partly fixed** (RP-16 `f459707c`) — The new Onboarding stepper and the "Ready to start care" card come from one service and agree. Still failing: the same person shows four other measures that disagree: conversion page "Ready 6 of 19", overview "Get ready for care 6 / 21", header "Profile complete 19%", and the "Get ready" list shows **Initial assessment: View / "On file"** while the stepper says "No initial assessment" (DB: no `InitialAssessmentSubmission` at that time). DOB in the header is "14-02-1940". Repro steps: `coordination/jry-batch4-reverify.md`.

### JRY-25 — Remove empty sections from the regulated initial assessment, or give them content
- **Severity:** High
- **Journey stage:** assessment
- **Where:** admin `/service-users/initial-assessment?serviceUserId=…` section list
- **Current behaviour:** The page calls itself a "14-section regulated assessment" but lists 23 sections (numbering skips to suit), and six of them have "No fields": Pain assessment tool, Aide-memoire to establish therapy needs, Alternative to MUST, Advance care planning, End of life assessment, Clinical outcome summary (baseline). After answering the consent questions, "10. Mental capacity assessment identified" became **REQUIRED** while still having "No fields", and then showed "✓ Completed" by itself.
- **Root cause:** The assessment template is published with placeholder sections, and completion is computed from field counts, so an empty required section counts as complete.
- **Why it matters:** Pain, nutrition (MUST), end of life, advance care planning and the MCA outcome are exactly what inspectors and clinicians expect a baseline assessment to cover. An empty "required" MCA section that self-completes means capacity can appear assessed when it was not.
- **Enterprise fix:** Template versioning with a publish gate (no empty sections), validated clinical content for each section (validated tools such as MUST, Abbey/PAINAD, Waterlow), and completion based on the section's rules, not on "no unanswered fields".
- **Acceptance criteria:**
  - [ ] A template with an empty section cannot be published.
  - [ ] A required section is complete only when its rules are satisfied; empty never means complete.
- **Related:** JRY-26, QM-INS (assessment defensibility)
- **Verified:** observed in the running app
- **Status on batch 4 code (merge e97220b8, 7 Dec 2026):** **Still open** — New draft for Journeyperson: "Pain assessment tool", "Aide-memoire…", "Alternative to MUST", "Advance care planning", "End of life assessment", "Clinical outcome summary (baseline)" all "No fields"; numbering skips 10. Repro steps: `coordination/jry-batch4-reverify.md`.

### JRY-26 — Make section completion reflect the answers, and remove "Complete anyway"
- **Severity:** High
- **Journey stage:** assessment
- **Where:** same page; section list badges and the "Complete anyway" button
- **Current behaviour:** Section badges contradict their own counts: "Practical task ✓ — 1 of 11 answered", "Waterlow pressure score ✓ — 0 of 1 answered". A "Complete anyway" button marks a section complete without its questions answered. The list reorders itself as answers change (required sections jump to the top), so a user loses their place.
- **Root cause:** Completion is a manual flag that can be set independently of answers, and the nav order is derived from live validation state.
- **Why it matters:** Managers and reviewers trust ticks; an assessment can be submitted looking complete when risk sections (Waterlow, falls, moving and handling) are blank.
- **Enterprise fix:** Completion derived only from answers and section rules; any override needs a recorded reason and is shown distinctly in review and in the PDF; stable section order with a separate "needs attention" filter.
- **Acceptance criteria:**
  - [ ] A tick is shown only when the section's rules pass.
  - [ ] Overrides are listed in manager review with reason and user.
  - [ ] Section order does not change while answering.
- **Related:** JRY-25
- **Verified:** observed in the running app
- **Status on batch 4 code (merge e97220b8, 7 Dec 2026):** **Still open** (code read; not reproduced live in this run) — "Complete anyway" still exists in `InitialAssessmentSpecialistRelevanceBanner.tsx`; no change in batch 4. In this run Personal details went from "6 of 249" to "7 of 249 answered" just by opening another section (no answer entered). Repro steps: `coordination/jry-batch4-reverify.md`.

### JRY-27 — Carry referral information into the assessment and show the booked appointment
- **Severity:** High
- **Journey stage:** assessment
- **Where:** service user → Initial assessment tab; assessment header ("PHONE —", "NHS NUMBER —", "Contacts (1)")
- **Current behaviour:** The assessment starts with name, DOB and address only. The referral's needs text (discharged after a fall, fractured wrist, lives alone, medication prompts, frame, key safe), the referral's care areas and the referrer are not shown or pre-filled. The assessment booked on the enquiry (8 Dec 2026 10:00, Amina Yusuf, at home) does not appear on the service user or the assessment at all.
- **Root cause:** Enquiry and service user are separate copies (SSOT); the booking lives on enquiry fields; the assessment template has no mapping from intake data.
- **Why it matters:** The assessor goes in without the referral's risks; facts are re-asked and re-typed; the booked appointment is invisible to the people running the service user.
- **Enterprise fix:** One person record and one referral record referenced by the assessment; intake facts pre-populate the relevant sections with provenance; the assessment appointment (JRY-19) is linked to the assessment it produces.
- **Acceptance criteria:**
  - [ ] Opening the assessment shows the referral needs, risks and referrer with provenance.
  - [ ] The booked assessment appointment is visible on the service user and links to the assessment.
- **Related:** JRY-02, JRY-19, SSOT-07
- **Verified:** observed in the running app
- **Status on batch 4 code (merge e97220b8, 7 Dec 2026):** **Still open** — Assessment header shows DOB, address, "PHONE —", "NHS NUMBER —", "Contacts (1)"; no referral needs text ("discharged after fall…"), no referrer, no booked appointment (8 Dec, Sophie Langley). The person overview now has an "Origin" card (referral ENQ-2026-0007 and accepted quote, RP-10), but the booking is not on the person or the assessment. Repro steps: `coordination/jry-batch4-reverify.md`.

### JRY-28 — Remove developer wording from user-facing screens
- **Severity:** Low
- **Journey stage:** assessment
- **Where:** service user → Initial assessment tab: "Enterprise initial assessment — 14-section regulated assessment … Questions and answers are loaded from the backend template API — not the legacy checkbox catalog."
- **Current behaviour:** Implementation notes appear as product copy.
- **Root cause:** Copy written during development was never reviewed; no content governance (see QM-INS-10).
- **Why it matters:** Looks unfinished to customers and inspectors; "14-section" is also wrong (23 sections).
- **Enterprise fix:** Content review of all user-facing copy; product copy kept in a reviewed catalogue.
- **Acceptance criteria:**
  - [ ] No user-facing text mentions APIs, legacy catalogues or internal names.
- **Related:** QM-INS-10
- **Verified:** observed in the running app
- **Status on batch 4 code (merge e97220b8, 7 Dec 2026):** **Still open** — "Enterprise initial assessment — 14-section regulated assessment for … Questions and answers are loaded from the backend template API — not the legacy checkbox catalog." (`ServiceUserInitialAssessmentEnterpriseTab.tsx:64`). Repro steps: `coordination/jry-batch4-reverify.md`.

### JRY-29 — Give assessment answer controls accessible names
- **Severity:** Medium
- **Journey stage:** assessment
- **Where:** assessment questions rendered as `<div role="radiogroup">` with unlabeled Yes/No radios (e.g. name `ia-yesno-097020d5-…`)
- **Current behaviour:** Each radio group has no `aria-labelledby` pointing at its question, so assistive technology announces only "Yes, radio button".
- **Root cause:** The question renderer does not bind the question text to the control group.
- **Why it matters:** WCAG 2.2 AA failure across the largest form in the product.
- **Enterprise fix:** The shared question renderer binds question text, hint and error to every control type; axe check in CI.
- **Acceptance criteria:**
  - [ ] Every radio group announces its question.
- **Related:** JRY-08, QM-UX-08
- **Verified:** observed (DOM inspection)
- **Status on batch 4 code (merge e97220b8, 7 Dec 2026):** **Still open** — Section 1 has 9 `role="radiogroup"` elements; only 1 has `aria-label` (the "understand the information" question); the first (`ia-yesno-097020d5-…`) has neither `aria-label` nor `aria-labelledby`. Repro steps: `coordination/jry-batch4-reverify.md`.

### JRY-30 — Enforce the care-start gate on the server when a visit plan is activated
- **Severity:** Critical
- **Journey stage:** visit plan
- **Where:** admin `/service-users/$id/visit-plan` → "Activate authorised package"; the blockers panel on the assessment "Actions & care plans" tab ("Care cannot start until all blockers are resolved and a manager approves care start. Manager approved care start: No")
- **Current behaviour:** With the assessment submitted incomplete and not manager-reviewed, no manager approval of care start, no care plan, capacity in doubt and the MCA not done, "Activate authorised package" succeeded ("Authorised package activated"). The confirmation dialog had an empty body and showed none of the blockers. Confirms JMAP-01 live.
- **Root cause:** The readiness evaluation (`evaluateCareActivation`, see JMAP-01) is used only for display; visit-plan activation and rota generation do not call it.
- **Why it matters:** Care can start, and visits be generated, for someone with no reviewed assessment, no risk assessment, no care plan and unresolved capacity: a direct safety and regulatory (Reg 9, 12, 11) risk.
- **Enterprise fix:** One server-side care-start gate (configurable per service type) enforced on activation, rota generation (manual and the rolling job) and allocation; overrides only by authorised roles with reason, recorded and reported; the UI shows the same gate result in the confirmation.
- **Acceptance criteria:**
  - [ ] Activation is refused (API 4xx with the open gates listed) while any mandatory gate is open.
  - [ ] The rolling rota job never generates visits for a plan whose gate is open.
  - [ ] An authorised override records who, when and why, and appears in governance reports.
- **Related:** JMAP-01, JRY-15
- **Verified:** observed in the running app
- **Status on batch 4 code (merge e97220b8, 7 Dec 2026):** **Fixed** (RP-12 `f135ef6f`, `8def1b06`, RP-60/63) — Activating the package of a Pre-admission person → "Not ready to activate this care package — Make the person active before activating their care package (Pre-admission people are not put on the rota)". After the person was made Active with a manager override (ASSESSMENT, FUNDING, reason, audit), activation succeeded. Above the quote: `POST …/visit-plans/a147229b-…/activate` → 409 `QUOTED_HOURS_EXCEEDED` "This care package is 14h a week; the accepted quote EQ-2026-0009 V1 agreed 7h…", `canOverride: true`. Note: the first confirmation ("Activate visit plan — This saves your draft…") still lists no gates; they appear only after the refusal.

### JRY-31 — Never generate visits before the package start date
- **Severity:** Critical
- **Journey stage:** scheduling
- **Where:** visit plan → "Regenerate rota" (From defaults to today, 06/12/2026); plan `effectiveFrom` = 2026-12-14
- **Current behaviour:** Regenerating with the default dates created 56 visits from 6 Dec 2026 to 2 Jan 2027 (DB: 56 jobs / 56 visits, **16 before 14 Dec**, first at 2026-12-06 08:00), all `NEEDS_ATTENTION` (unallocated). The plan's agreed start (14/12, from the accepted quote) was ignored.
- **Root cause:** Rota generation takes its range from the form, not intersected with the plan's (and slots') effective period.
- **Why it matters:** Unagreed visits appear on the rota, trigger missed-visit (ECM) alerts, may be allocated and paid, and may be invoiced to the council before the package starts.
- **Enterprise fix:** Generation always clamps to the plan and slot effective windows (and the person's status and the care-start gate); the form defaults to the plan start; preview lists any dates excluded and why.
- **Acceptance criteria:**
  - [ ] No visit is generated before `effectiveFrom` or after `effectiveTo`, whatever range is requested.
  - [ ] The From date defaults to the later of today and the plan start.
- **Related:** JRY-30, SSOT-10/11
- **Verified:** observed in the running app and DB query
- **Status on batch 4 code (merge e97220b8, 7 Dec 2026):** **Still open** (and the cause is wider than logged) — Regenerate rota still uses the From date in the form (default today), not the package start; and **activating a DRAFT package resets `effectiveFrom` to the moment of activation** (`service-user-visit-plans.service.ts:2695`, pre-batch code), so conversion's 14/12/2026 start is lost before generation. Repro steps: `coordination/jry-batch4-reverify.md`.

### JRY-32 — Show every visit in the visit plan, whatever its slot code
- **Severity:** High
- **Journey stage:** visit plan
- **Where:** visit plan "Visit schedule" grouped by Morning / Midday / Afternoon / Evening / Night; DB `VisitPlanSlot` rows `Q1` 08:00–09:00 and `Q2` 17:00–18:00 ("From quotation EQ-2026-0001 V1", enabled)
- **Current behaviour:** The quote's two daily visits were carried into the draft plan as slots `Q1` and `Q2`, but the screen shows "No visit added yet" in every slot, because it only renders slots whose code matches the five standard groups. The same page says "Planned 14h … Visit pattern matches weekly contracted hours", computed from the hidden slots.
- **Root cause:** The UI groups by slot code instead of by time; conversion writes non-standard codes.
- **Why it matters:** A coordinator sees an empty plan and adds the visits again, doubling the package (28 h) and the rota, while the summary says it matches.
- **Enterprise fix:** Group visits by their time window, not code; conversion creates visits in the standard model; a consistency check fails loudly if any enabled slot is not displayed.
- **Acceptance criteria:**
  - [ ] Visits carried from a quote appear in the correct time group immediately after conversion.
  - [ ] Every enabled slot is visible on the plan.
- **Related:** JRY-22, SSOT (visit plan)
- **Verified:** observed in the running app and DB query

### JRY-33 — Do not let an assessment with capacity in doubt be submitted unsigned, and prioritise the MCA
- **Severity:** High
- **Journey stage:** assessment
- **Where:** assessment "Submit for manager review" dialog; auto-generated action register
- **Current behaviour:** The dialog listed "Capacity in doubt — MCA must be completed before submit", "MCA required but not completed" and "Assessor sign-off required" under "Incomplete — you can submit without these", and "Submit incomplete assessment" went through. The auto-generated action "MCA assessment" was given **LOW** priority, due **2027-01-03**, after the 14 Dec care start.
- **Root cause:** Validation rules have no severity model (blocking vs warning) beyond a few "safety rules"; auto-action priority and due dates are fixed defaults, not derived from the trigger or the care start.
- **Why it matters:** Care decisions, consent and the care plan rest on capacity; an unsigned assessment has no accountable assessor. Inspectors check exactly this.
- **Enterprise fix:** Rule severities (block / require override / warn) configured per rule; MCA-in-doubt and assessor sign-off block submission; triggered actions take priority and due date from rule config relative to the care start (MCA due before care starts).
- **Acceptance criteria:**
  - [ ] Submission is blocked while capacity is in doubt without an MCA, or without assessor sign-off.
  - [ ] An MCA action raised by the assessment is High and due before the package start date.
- **Related:** JRY-25, JRY-30
- **Verified:** observed in the running app

### JRY-34 — Keep care-plan creation behind manager review of the assessment
- **Severity:** Medium
- **Journey stage:** care plan
- **Where:** assessment "Care plan recommendations" ("Manager review is pending. Care plans created now may need revisiting after the assessment is marked reviewed." + "Proceed anyway")
- **Current behaviour:** Care plans can be generated from an unreviewed, incomplete assessment with one click.
- **Root cause:** Same missing lifecycle gate as JRY-30; the UI warns instead of the server enforcing.
- **Why it matters:** Carers work from a care plan built on unreviewed, possibly wrong, assessment answers.
- **Enterprise fix:** Care plans generated from an assessment are drafts until the assessment is reviewed; publishing a care plan requires a reviewed assessment (or an authorised override).
- **Acceptance criteria:**
  - [ ] A care plan generated from an unreviewed assessment cannot be published.
- **Related:** JRY-30
- **Verified:** observed in the running app

### JRY-35 — Keep internal notes out of the family-visible plan notes
- **Severity:** Medium
- **Journey stage:** visit plan
- **Where:** visit plan "Notes for the person and family (optional) — Shown on the plan and in the person's portal" pre-filled with "Draft created from accepted quotation EQ-2026-0001 V1. Review, assign carers and activate when ready."
- **Current behaviour:** Conversion writes an internal workflow note into the field the family sees in the portal.
- **Root cause:** One notes field reused for system provenance and family communication.
- **Why it matters:** Internal process text (and potentially commercial detail) is exposed to families; erodes trust.
- **Enterprise fix:** Separate internal notes, provenance (system metadata) and family-facing notes; conversion writes provenance only.
- **Acceptance criteria:**
  - [ ] After conversion, the family-visible notes field is empty.
- **Related:** —
- **Verified:** observed in the running app

### JRY-36 — Stop draft assessment answers overwriting the live address that visits copy
- **Severity:** Critical
- **Journey stage:** cross-stage
- **Where:** assessment section 2 answers (marked "SYNCED"); `ServiceUserAddress` (addressLine2 "Little Woodhouse", town "Leeds" after a draft save); every generated `ScheduledJob.address` = "14 Hilltop Road, Greenwich, London, Little Woodhouse, Leeds, SE10 9NF"; demo values from `careflow-api/src/dev-tools/ia-autofill-build.util.ts`
- **Current behaviour:** During the walkthrough the assessment's QA demo filler (moderate scenario) put a demo locality into a **draft** assessment. The draft immediately overwrote the live service-user address (line 2 and town), and rota generation then copied the corrupted address onto all 56 visits. The visit page shows a Greenwich street with a Leeds locality and a doubled postcode. The demo data is test input, but the chain is real: any draft answer (an assessor's partial or mistaken address) reaches live records and carer rotas the same way. Confirms SSOT-07 live, plus the per-visit address copies in SSOT.
- **Root cause:** Draft assessment saves write straight into live records (SSOT-07), and visits store their own copy of the address at generation with no refresh (SSOT).
- **Why it matters:** Carers can be sent to the wrong place; travel, mileage and geofence checks use wrong data; the error spreads to every future visit. In production the QA filler can also be enabled (`ENABLE_IA_QA_DEMO`), so demo data could overwrite real people's records.
- **Enterprise fix:** Assessment answers become proposals applied only on manager review (as the key-safe code already does), with a diff and provenance; visits reference the person's current address (with a snapshot only for completed/billed visits); the demo filler is impossible to enable against real records.
- **Acceptance criteria:**
  - [ ] Saving a draft assessment never changes the live service-user record.
  - [ ] Correcting the address updates all future visits automatically.
  - [ ] The QA demo filler cannot run outside a sandbox tenant.
- **Related:** SSOT-07, SSOT-04, JRY-10
- **Verified:** observed in the running app and DB query (demo data was the walkthrough's input)
- **Status on batch 4 code (merge e97220b8, 7 Dec 2026):** **Still open** (code read; not re-tested live) — `InitialAssessmentsService.saveAnswers` (`:727`) still calls `syncDomCareFromAnswers` (`:909`), which upserts `ServiceUserAddress` (`:1004`) on a draft save; batch 4 did not touch it. Repro (from the original): open a draft IA for a test person, change the section 2 address answers (marked SYNCED), Save section, then read `ServiceUserAddress` → changed before any review. Repro steps: `coordination/jry-batch4-reverify.md`.

### JRY-37 — Geocode addresses so visits can be verified on arrival
- **Severity:** High
- **Journey stage:** visit delivery
- **Where:** `latitude`/`longitude` are null on the enquiry, the service-user address and all 56 generated jobs (DB query)
- **Current behaviour:** No step in referral, conversion or rota generation produces coordinates for a new person's home.
- **Root cause:** No mandatory geocoding at address capture (JRY-10); coordinates only arrive if an upstream source (e.g. AI extraction) supplies them, and are copied, not derived (SSOT-04).
- **Why it matters:** Call monitoring cannot verify the carer is at the property; travel time and mileage cannot be calculated; geofence-based exceptions are meaningless for the new person.
- **Enterprise fix:** Geocode on every address save from a property-level source (UPRN → coordinates), block activation of a visit plan without coordinates (or require a recorded exception), and recompute when the address changes.
- **Acceptance criteria:**
  - [ ] Every active service-user address has coordinates with source and timestamp.
  - [ ] A visit plan cannot be activated for an address without coordinates unless an exception is recorded.
- **Related:** JRY-10, SSOT-04
- **Verified:** DB query
- **Lead check (env):** Not an environment issue. `GET /address-lookup/addresses?postcode=SE10 9NF` returned area coordinates (51.480285, -0.00602) with no paid key configured; they were discarded on save.

### JRY-38 — Stop the visit page claiming a safeguarding review that never happened
- **Severity:** High
- **Journey stage:** visit delivery
- **Where:** `careflow-admin/src/features/safeguarding/components/VisitSafeguardingBanner.tsx:16-17,53-64`; API `GET /safeguarding/missed-visits/:jobId/decision` returns `{"data":{"data":null}}` when there is no decision
- **Current behaviour:** A newly generated visit with no safeguarding decision shows "Reviewed for safeguarding: no concern needed". The API double-wraps the empty result, so the hook's value is `{data: null}` (truthy) and the component renders the "no concern" branch for anything that is not `RAISED`.
- **Root cause:** Inconsistent response envelope (nested `data`) plus a component that treats "not RAISED" as "decided: no concern" instead of checking for an actual decision.
- **Why it matters:** False safeguarding assurance on, very likely, every visit without a decision; managers and inspectors may believe missed visits were reviewed.
- **Enterprise fix:** One response envelope contract across the API (typed, tested); the banner renders only for an explicit decision (`RAISED` or `NO_CONCERN` with decider and time); contract tests for empty results.
- **Acceptance criteria:**
  - [ ] A visit with no decision shows no safeguarding banner.
  - [ ] "No concern" is shown only with the decision's author and time.
  - [ ] A contract test covers the empty-decision response.
- **Related:** QM-INS (false assurance)
- **Verified:** observed in the running app, network response and code read

### JRY-39 — Fix the allocate dialog crash so unallocated visits can be staffed
- **Severity:** High
- **Journey stage:** allocation
- **Where:** `careflow-admin/src/features/scheduling/components/ScheduleJobAllocateDialog.tsx:117` (mounted by `schedule-jobs/ScheduleJobsPageContent.tsx:57`); reached from the visit page "Manage carers" (`/scheduling/schedule-jobs?visitAction=allocate&actionJobId=…`) and from the rota board's right-click "Allocate Employees"
- **Current behaviour:** For the new person's unallocated visits, opening the allocate dialog crashes the rota board ("Schedule Jobs failed to load"; console: "Maximum update depth exceeded" inside the Radix dialog overlay ref). Reproduced twice via the deep link and once from the board. The same dialog opens normally for an already-allocated seeded visit. The other UI route, assigning carers on the visit-plan slot, is unavailable because the plan screen hides the slots (JRY-32). Result: **no working UI path to staff the new person's visits.**
- **Root cause:** A render loop in the dialog's unallocated path (inferred: state set from a ref/effect that re-triggers while the page strips `visitAction` from the URL); no error isolation, so the whole board fails.
- **Why it matters:** Coordinators cannot cover new packages; visits go unstaffed (missed care) or are worked around off-system.
- **Enterprise fix:** Fix the loop at its source; isolate the dialog in its own error boundary; e2e test that opens allocation for unallocated, partially and fully allocated visits from every entry point.
- **Acceptance criteria:**
  - [ ] The allocate dialog opens for an unallocated visit from the visit page and from the board.
  - [ ] A dialog error never takes down the rota board.
- **Related:** JRY-32
- **Verified:** observed in the running app (console stack); root cause inferred

### JRY-40 — Make call-monitoring location checks fail closed and judge timing on the server
- **Severity:** Critical
- **Journey stage:** visit delivery
- **Where:** `POST /employee-app/visits/:jobId/check-in` response `"withinArea": true, "distanceMeters": null` for an address with no coordinates; `careflow-api/src/employee-app/employee-app-visits.service.ts:1070-1095` (arrival kind from the client's `timingStatus`); `careflow-api/src/scheduling/visit-timing-exception-reason.util.ts:98-104`
- **Current behaviour:** The carer checked in at 00:12 to a visit scheduled for 08:00, sending arbitrary GPS coordinates and `timingStatus: "on_time"`. The check-in was accepted as on time and **within area**, because the home has no coordinates (distance null → within area true). The admin visit page then reports "No arrival answers or location warnings". Early arrival was only detected at completion. The "structured" timing reason accepts any 1–160 character string (`'anything'` was accepted).
- **Root cause:** Geofence evaluation treats missing reference coordinates as a pass; arrival timing on check-in is classified from client input instead of server time versus schedule; the reason "code" is free text.
- **Why it matters:** Electronic call monitoring is evidence for commissioners (paid by verified time) and for safety (was the carer there?). Failing open means visits can be claimed from anywhere; commissioners' ECM requirements are not met.
- **Enterprise fix:** Server-side timing classification on every event; geofence result `UNVERIFIABLE` (an exception) when reference coordinates are missing, never "within area"; reason codes from a managed catalogue; exceptions surfaced in reconciliation and commissioner reports.
- **Acceptance criteria:**
  - [ ] A check-in at an address without coordinates is recorded as location-unverifiable and raises an exception.
  - [ ] A check-in far outside the visit window is classified early/late by the server regardless of client input.
  - [ ] Only catalogue reason codes are accepted.
- **Related:** JRY-37, JMAP-24
- **Verified:** observed via the carer API and admin UI; code read

### JRY-41 — Apply package dates and the person's lifecycle to allocation and delivery
- **Severity:** High
- **Journey stage:** allocation
- **Where:** `POST /scheduled-jobs/:id/allocate` on the 6 Dec visit (package starts 14 Dec); carer check-in and completion on the same visit
- **Current behaviour:** A visit generated before the agreed start (JRY-31) could be allocated (only a time-conflict and soft warnings applied), checked in, completed as "fully_delivered" and sent to visit reconciliation for pay and billing.
- **Root cause:** Allocation and delivery validate the visit and the carer, not whether the visit is inside the authorised package period or whether the person's lifecycle permits care.
- **Why it matters:** Unauthorised care is delivered, paid and billed; commissioners reject invoices; audit trails show care outside the agreement.
- **Enterprise fix:** One authorisation check (package period, person status, care-start gate) used by generation, allocation, check-in and reconciliation.
- **Acceptance criteria:**
  - [ ] Allocating, checking in to or approving a visit outside the authorised package period is refused or raises a blocking exception.
- **Related:** JRY-30, JRY-31, SSOT-18
- **Verified:** observed via API and admin UI

### JRY-42 — Give the carer a usable visit: tasks, medication, plain name, correct address
- **Severity:** High
- **Journey stage:** visit delivery
- **Where:** `GET /employee-app/visits/:jobId` for the new person's visits
- **Current behaviour:** The carer sees visit name "Q1", tasks "0/0", medication "0/0", no NHS number, no coordinates, and the address "14 Hilltop Road, Greenwich, London, Little Woodhouse, Leeds, West Yorkshire, SE10 9NF". The referral said she needs help with washing, dressing, meals and medication prompts. The job status stayed `needs_attention` after a carer was allocated and confirmed. The carer completed the visit with every leaving-safe check ticked and nothing to record.
- **Root cause:** No care plan or tasks are required before visits are delivered (JRY-30); visits copy slot codes and addresses at generation (SSOT); job status is not recomputed on allocation.
- **Why it matters:** Carers arrive without instructions; medication prompts are missed; the record says "fully delivered" with no evidence of what care was given.
- **Enterprise fix:** Delivery requires a published care plan with tasks (or a recorded exception); visit names come from the plan's human label; addresses resolve from the person (JRY-36); status derived from allocation state.
- **Acceptance criteria:**
  - [ ] A visit cannot be started without care tasks unless an exception is recorded.
  - [ ] Visit names never show internal slot codes.
  - [ ] Allocation and confirmation update the job status.
- **Related:** JRY-30, JRY-32, JRY-36
- **Verified:** observed via the carer API

### JRY-43 — Use one compliance assessment for carers, with blocking rules for critical items
- **Severity:** Medium
- **Journey stage:** allocation
- **Where:** allocation warnings ("Employee has 20 compliance item(s) requiring attention" for both Amina Yusuf and Chloe Mensah); `GET /employees/:id/compliance` returns `[]` for the same carer
- **Current behaviour:** Allocation reports 20 compliance issues as a soft warning (confirm and proceed), while the employee compliance endpoint says there are none. Visit-plan carers are confirmed with no checks at all (JMAP-02).
- **Root cause:** Two compliance computations; no criticality model (DBS, right to work, mandatory training should block).
- **Why it matters:** Staff without valid checks can be sent to vulnerable people; managers cannot tell which number is true.
- **Enterprise fix:** One compliance service with item criticality and blocking rules, used by allocation (all paths), the employee record and reports.
- **Acceptance criteria:**
  - [ ] Allocation and the employee record show the same compliance result.
  - [ ] Expired critical items block allocation on every path, with an authorised override.
- **Related:** JMAP-02
- **Verified:** observed via API

### JRY-44 — Price commissioned visits from the funder contract, not a private premium card
- **Severity:** Critical
- **Journey stage:** billing
- **Where:** visit reconciliation for VIS-L09-20261206-0001: `clientCharge.cardCode "CHG-PVT-PREM-2026"`, `cardName "Private Client — Premium"`, £38.00/hr; accepted quote EQ-2026-0001 V1 at £24.50/hr funded 100% by the Royal Borough of Greenwich
- **Current behaviour:** The council-funded visit was priced on a private premium charge card at £38.00/hr; the accepted quote rate was £24.50/hr. Pricing is "frozen at completion".
- **Root cause:** Billing resolves a charge card independently of the quote and funding (SSOT-13/14); with no funding line (JRY-22) it falls back to a private card.
- **Why it matters:** Invoices at the wrong rate and to the wrong payer; commissioner disputes; private clients could be overcharged by the same fallback.
- **Enterprise fix:** Charge resolution from the funding arrangement's contract only; no silent fallback (a missing contract is a blocking exception); quote, contract and invoice share one rate source.
- **Acceptance criteria:**
  - [ ] A visit for a funded package is priced from that funder's contract.
  - [ ] A visit with no resolvable contract cannot be priced or billed until fixed.
- **Related:** SSOT-13, SSOT-14, JRY-16, JRY-22
- **Verified:** observed via the reconciliation API response

### JRY-45 — Make invoice runs show what they left out, and change state when calculated
- **Severity:** High
- **Journey stage:** billing
- **Where:** `/billing/invoice-runs` and `/billing/invoice-runs/$id`; `POST /billing/invoice-runs/:id/calculate` (201, three times)
- **Current behaviour:** Calculating the week containing the completed visit returned "0 service users · £0.00 · 0 exceptions" and the run stayed DRAFT, so the page still said "No invoices calculated yet". The visit was waiting in reconciliation with a FUNDING_SETUP_INCOMPLETE exception, which the run did not mention. The Calculate button on the runs list gave no feedback at all.
- **Root cause:** The run only selects approved billable visits and does not report completed visits excluded for being unapproved or unfundable; run status does not advance on an empty calculation.
- **Why it matters:** Delivered care silently goes unbilled; finance believes the period is complete.
- **Enterprise fix:** Calculation reports every completed visit in the period as billed, excluded (with reason) or pending approval; the run cannot be approved while excluded visits are unexplained; status and feedback reflect the calculation.
- **Acceptance criteria:**
  - [ ] A run lists excluded visits with reasons and counts them as exceptions.
  - [ ] Calculate always shows the result and advances the run state.
- **Related:** JMAP-26, JMAP-28
- **Verified:** observed in the running app and network responses

### JRY-46 — Require a reason for exception overrides, and report when an approval does nothing
- **Severity:** High
- **Journey stage:** billing
- **Where:** `/billing/visit-reconciliation` row action "All" ("Approve despite exceptions (FUNDING_SETUP_INCOMPLETE) — manager override"); dialog "Reason (optional) — You can confirm without a reason"; `POST /billing/visit-reconciliations/:id/approve` → 201
- **Current behaviour:** The manager override for approving pay and billing on a visit with a funding exception has an optional reason. After confirming, the API returned 201 but the visit stayed `PENDING_REVIEW` with `approvedAt: null`; the UI showed nothing.
- **Root cause:** Override policy not enforced (no mandatory reason, no role check shown); the approve endpoint returns success when the approval is not applied.
- **Why it matters:** Overrides on money without justification fail audit; users believe a visit is approved when it is not.
- **Enterprise fix:** Overrides require reason and an authorised role, recorded in the audit trail; the endpoint returns an error (with the blocking exception) when approval is not applied.
- **Acceptance criteria:**
  - [ ] An exception override without a reason is refused.
  - [ ] Approve either changes the status or returns an error the UI shows.
- **Related:** JMAP-28
- **Verified:** observed in the running app and network response

### JRY-47 — Remove "Delete all" from financial screens
- **Severity:** Medium
- **Journey stage:** billing
- **Where:** `/billing/invoice-runs` ("Delete all" next to "New invoice run"); `/billing/visit-reconciliation` ("Delete all")
- **Current behaviour:** One-click bulk delete buttons sit beside everyday actions on invoice runs and visit reconciliation.
- **Root cause:** Development/test conveniences shipped in production UI.
- **Why it matters:** Accidental or malicious loss of financial and audit records.
- **Enterprise fix:** Remove bulk deletes; financial records are voided or reversed individually with reason and audit; any data reset belongs in a sandbox tool.
- **Acceptance criteria:**
  - [ ] No bulk delete exists on financial screens or their APIs.
- **Related:** "DELETE /audit-logs" note in QUALITY_WORK_LOG.md
- **Verified:** observed in the running app

### JRY-48 — Use one date format in API payloads and exports
- **Severity:** Low
- **Journey stage:** billing
- **Where:** visit reconciliation response `visitDate: "12-06-26"` (alongside `date: "2026-12-06"`)
- **Current behaviour:** A US-style `MM-DD-YY` date appears in the reconciliation payload used for exports.
- **Root cause:** Ad-hoc date formatting per field.
- **Why it matters:** 12 June vs 6 December ambiguity in exports to finance and commissioners.
- **Enterprise fix:** ISO dates in all API payloads; org date format applied only at presentation and export with explicit locale.
- **Acceptance criteria:**
  - [ ] No API payload carries a non-ISO date string.
- **Related:** JRY-21
- **Verified:** observed (network response)

### JRY-49 — Refuse to pick between competing charge cards instead of choosing the last-edited one
- **Severity:** Critical
- **Journey stage:** billing
- **Where:** `careflow-api/src/billing/charge-card-assignment.util.ts:221-240` (sort by level priority, then `updatedAt` desc); seeded cards `CHG-STD-UK-2026` "Private Client — Fixed Visit Rates" and `CHG-PVT-PREM-2026` "Private Client — Premium", both `ORGANISATION_DEFAULT`, `ACTIVE`, effective from 2026-01-01, updated 79 ms apart (22:39:44.746 vs 22:39:44.825)
- **Current behaviour:** Two organisation-default charge cards are active at once. Resolution silently takes the most recently updated, so Premium became everyone's fallback rate purely because it was saved a fraction of a second later. Editing either card (even its notes) swaps which one the whole organisation is billed on. Pay cards handle the same situation correctly by refusing to choose ("No card is chosen until one of them is ended…", `pay-card-assignment.util.ts:416`).
- **Root cause:** No uniqueness rule per assignment level and target for overlapping effective periods; a timestamp is used as a business tie-break.
- **Why it matters:** Billing rates for every unmatched service user depend on edit order; a harmless edit can reprice the organisation.
- **Enterprise fix:** Enforce one active card per level and target per effective period (database exclusion constraint plus service validation); treat any remaining ambiguity as a blocking pricing exception, matching pay-card behaviour; show conflicts on the card screens.
- **Acceptance criteria:**
  - [ ] Two overlapping cards at the same level and target cannot both be active.
  - [ ] If ambiguity exists, the visit is not priced and an exception names the conflicting cards.
- **Related:** JRY-44, SSOT-13
- **Verified:** code read and DB query

### JRY-50 — Make branch-level charge cards work: require a target and support the region hierarchy
- **Severity:** High
- **Journey stage:** billing
- **Where:** card `CHG-LON-BRN-2026` "London Branch — LA Uplift", level `BRANCH_REGION`, `assignmentTargetId` **null**; matcher `charge-card-assignment.util.ts:148-149` (exact `locationId` equality)
- **Current behaviour:** The London branch card has no target, so it can never match (the matcher requires a target id). Even with a target, matching is exact location equality, so a "London" card cannot apply to the Greenwich branch under it. The card list shows it as active with the label "Branch: London".
- **Root cause:** Validation on create/update does not apply to seeded or legacy rows; no organisation hierarchy (QM-GOV org → region → branch), so "region" cards have nothing to roll up through.
- **Why it matters:** Configured uplifts silently never apply; finance believes London rates are in force.
- **Enterprise fix:** Database constraint that non-default levels have a target; region-aware matching on the location hierarchy; a configuration health check listing cards that can never match.
- **Acceptance criteria:**
  - [ ] A branch/region card without a target cannot exist.
  - [ ] A region card applies to every branch in that region unless a more specific card exists.
- **Related:** JRY-07, QM-GOV (organisation hierarchy)
- **Verified:** DB query and code read

### JRY-51 — Select charge rules by actual visit length correctly, including minimum charges
- **Severity:** High
- **Journey stage:** billing
- **Where:** card `CHG-PVT-PREM-2026` rules (15/30/45/60-minute FIXED charges and an "hourly (over 1 hour)" HOURLY rule per day type); reconciliation for VIS-L09-20261206-0001 applied "Sunday charge — hourly (over 1 hour)" at £38.00/hr to a 1-minute visit (£0.63)
- **Current behaviour:** A 1-minute Sunday visit was priced with the "over 1 hour" hourly rule, pro rata, instead of the 15-minute fixed minimum (£9.50) or an exception. The planned visit was 60 minutes.
- **Root cause:** Rule matching falls through to the hourly rule when no fixed band matches below the smallest band, and there is no explicit minimum-charge or billing-basis (planned vs actual vs commissioned) policy.
- **Why it matters:** Short or cut-short visits are mis-billed in either direction; commissioner contracts usually specify billing on planned time with tolerances or minimum units.
- **Enterprise fix:** Explicit billing basis per contract (planned, actual, rounded units, minimum charge, tolerances); rule bands with defined boundaries and a test matrix; visits outside every band raise an exception.
- **Acceptance criteria:**
  - [ ] A visit shorter than the smallest band is priced by the contract's minimum-charge rule or raises an exception.
  - [ ] The "over 1 hour" rule never applies to visits of an hour or less.
- **Related:** JRY-44
- **Verified:** observed via the reconciliation API; DB query of card rules
- **Lead check (settings and code):** Fixed bands match only when the visit length is exactly a band (`visit-reconciliation.util.ts:820`, `rule.minimumMinutes === visitMinutes`); anything else (1, 31, 50 minutes…) falls through to the hourly "over 1 hour" rule pro rata (`:843-844`), so this affects most real visits, not only very short ones. `ChargeCardRule.roundingRule` is stored and returned by `billing-cards.service.ts:157,179` but read by no pricing code (all 115 seeded rules have it null) — a setting with no effect. The organisation day-type priority applies to pay only; charges ignore it by design (`:812`). There is no organisation-level billing basis (planned vs actual vs commissioned) setting at all.

### Environment and settings check (6 Dec 2026)

The local API reads 81 environment variables; 57 are unset in the local `.env` (most have safe defaults). Each walkthrough finding was checked against the environment and the linked settings:

| Finding | Env-related? | What the environment explains | What remains a product defect |
|---|---|---|---|
| JRY-01 referral inbox | Partly: `AI_API_KEY` unset, no mailbox | Why emails cannot be read locally | No manual or upload intake path; empty state says "handled automatically" with nothing connected |
| JRY-10 address lookup | Partly: `IDEAL_POSTCODES_API_KEY` unset | Why the street-level address list is missing (`/address-lookup/status` → `addressList: false`); with the key, lines and coordinates come back | Without the paid list the form degrades to one free-text line and no UPRN; still Medium |
| JRY-37 no coordinates | **No** | — | `/address-lookup/addresses?postcode=SE10 9NF` returned `area.latitude 51.480285, longitude -0.00602` with no key, but the enquiry, service user and all visits were saved with null coordinates. The app discards coordinates it already has |
| JRY-40 geofence fails open | **No** | — | Settings say `domRestrictJobOutsideGeofence: true`, radius 100 m, tolerance 150 m, ECM early tolerance 10 min; none applied at check-in |
| Quote "Email from CareFlow — Not set up" | Yes: `MAIL_*` / `SMTP_*` / `ZEPTOMAIL_*` unset | Expected locally; not logged as a defect | — |
| Carer push skipped ("FCM skipped") | Yes: Firebase service account absent | Expected locally | — |
| All other JRY items | No | — | Unchanged |

### JRY-52 — Keep each call-monitoring rule in one setting
- **Severity:** High
- **Journey stage:** call monitoring
- **Where:** `OrganisationGeneralSettings` (`domGeofenceDistanceMeters` 100, `domGeofenceToleranceMeters` 150, `domGlobalToleranceMinutes` 30, `domRestrictJobOutsideGeofence` true) and `EcmThresholdLookup` (`geofenceRadiusMeters` 100, `earlyArrivalToleranceMinutes` 10, `lateArrivalToleranceMinutes` 15, `veryLateThresholdMinutes` 30) — Settings → Dom Care and Settings → ECM thresholds
- **Current behaviour:** The geofence radius and the arrival tolerances are each configured in two places with different values (timing: 30 min global vs 10/15 min ECM; geofence: 100 m + 150 m tolerance vs 100 m). The walkthrough's check-in honoured neither (467 min early, accepted on time; no coordinates, "within area").
- **Root cause:** Dom Care settings and ECM thresholds evolved separately; no single policy object for visit verification.
- **Why it matters:** Managers cannot know which number governs alerts, exceptions, pay and billing; commissioners' ECM tolerances cannot be evidenced.
- **Enterprise fix:** One visit-verification policy (per organisation, overridable per contract/commissioner) with radius, tolerances and enforcement mode; every consumer (check-in, ECM tiles, reconciliation, pay, billing) reads it; migrate and remove the duplicates.
- **Acceptance criteria:**
  - [ ] Each tolerance and radius exists in exactly one setting.
  - [ ] Check-in, ECM and reconciliation classify the same visit identically.
- **Related:** JRY-40, SSOT
- **Verified:** DB query of both settings stores

### JRY-53 — Ship the clock-out reason catalogue and never accept free text as a "structured" reason
- **Severity:** Medium
- **Journey stage:** visit delivery
- **Where:** `VisitClockOutEndReasonCatalog` has **0 rows** after seeding (arrival reasons: 4 EARLY, 5 LATE); `employee-app-visits.service.ts:1084-1095` falls back to free-text notes when a catalogue is empty; `visit-timing-exception-reason.util.ts:103-104` accepts any 1–160 character string
- **Current behaviour:** Early clock-out asked only "Write why you clocked out early" because there are no clock-out reasons; completion then accepted `'anything'` as the structured timing reason.
- **Root cause:** Reference catalogues are optional and silently replaced by free text; the reason validator accepts free text by design.
- **Why it matters:** Exception reporting by reason (commissioner returns, workforce issues) is impossible; data quality depends on whether an admin remembered to fill a catalogue.
- **Enterprise fix:** Required catalogues seeded with a governed default set and protected from being emptied; validators accept only catalogue codes, plus optional notes.
- **Acceptance criteria:**
  - [ ] A fresh organisation has clock-in and clock-out reason catalogues.
  - [ ] A reason not in the catalogue is rejected.
- **Related:** JRY-40
- **Verified:** DB query and code read

### JRY-54 — End care, visits and carer access when a death is recorded
- **Severity:** Critical
- **Journey stage:** service-user record
- **Where:** service user → Profile → Status "Deceased" + Date of Death → "Save personal details"; DB after save
- **Current behaviour:** Before: 55 future open visits, plan ACTIVE, 3 active carer allocations. After recording death (date 05/12/2026): still **55 future open visits, 0 cancelled, plan ACTIVE with no end date, 3 active allocations**, and the carer app still returns the 14 Dec visit normally (HTTP 200, no warning). The save showed no confirmation of consequences. Confirms SSOT-18 live.
- **Root cause:** Status is a plain profile field; no lifecycle service reacts to it (SSOT-18).
- **Why it matters:** Carers are sent to the home of a person who has died; missed-visit alerts and safeguarding prompts fire; visits may be paid and invoiced; families receive automated messages; a basic dignity and safety failure.
- **Enterprise fix:** A death/discharge workflow (date, time, place, who confirmed, expected/unexpected) that, in one transaction, ends the plan, cancels future visits with reason, removes allocations and notifies carers, stops billing from the date, disables portal and messaging, and raises the Reg 16 notification and any safeguarding/duty-of-candour steps.
- **Acceptance criteria:**
  - [ ] Recording a death cancels all visits after the date of death and ends the plan and allocations.
  - [ ] Allocated carers are told; the carer app shows the visit as cancelled.
  - [ ] No visit, pay line or invoice line can be created after the date of death without an authorised override.
- **Related:** SSOT-18, JRY-41
- **Verified:** observed in the running app, carer API and DB
- **Status on batch 4 code (merge e97220b8, 7 Dec 2026):** **Still open**, behaviour changed — New rota generation for a deceased person is now refused (`POST …/generate-schedule` → 409 "Visits cannot be put on the rota for this person yet: Deceased people are not put on the rota."), but recording a death still leaves everything already planned in place. Repro steps: `coordination/jry-batch4-reverify.md`.
- **Also observed in round 12 (tester H, merged here):** Make every route that records a death (incident category "Death", absence reason "Deceased") start the one death workflow. 1. I raised INC-2026-000005 (Death, Critical): "hospital ward phoned to say Hazel died", confirmed by "Ward 7 nurse". 2. Afterwards Hazel's status stayed Active (`dateOfDeath:null`) and the plan stayed `ACTIVE`. **42 future visits are still scheduled, 1 of them allocated** to Chloe. 3. The incident page offers no "record death / end care" step. 4. The CQC candidates list shows the incident **twice**: as DEATH ("Death recorded") and as SERIOUS_INJURY ("Critical severity"). 5. Separately, the absence form offers "Deceased" as an absence reason, a third way to record a death. Code-read: it only calls off visits; nothing else happens.
### JRY-55 — Guide status changes and reject records dated after a death
- **Severity:** Medium
- **Journey stage:** service-user record
- **Where:** service user Profile "Status*" dropdown (options include "— None —"); toast "Save failed — Enter the date of death in Personal Details to set the status to Deceased."
- **Current behaviour:** A required status offers "— None —". Choosing Deceased does not reveal or focus the date-of-death field; the requirement appears only as a toast after a failed save. The system accepted an incident (06/12/2026 00:39) and a completed visit (06/12/2026 00:12) dated after the recorded death (05/12/2026).
- **Root cause:** Status is edited as a field rather than through transitions with their own required data; no temporal consistency checks between death and other records.
- **Why it matters:** Wrong or incomplete statuses; contradictory records that an inspector or coroner would question.
- **Enterprise fix:** Status transitions as dedicated actions with their required fields (JRY-54); cross-record validation against date of death with a reviewed exception path.
- **Acceptance criteria:**
  - [ ] Status cannot be blank; choosing Deceased opens the death workflow.
  - [ ] Records dated after the date of death are flagged for review.
- **Related:** JRY-54
- **Verified:** observed in the running app

### JRY-56 — Link the incident to the visit where it happened
- **Severity:** High
- **Journey stage:** visit delivery
- **Where:** `/incidents/raise` → "Visit (where it happened or was discovered)*" after selecting Margaret Okafor-Test: "No visits found around this date" (with Chloe selected and no person, other people's visits were listed)
- **Current behaviour:** The person had a visit completed by the reporting carer that morning (VIS-L09-20261206-0001) and two more that day, but the picker found none, so the incident had to be recorded as "Not during a visit". The new person's visits have `scheduleAreaId: null` (inferred cause: the picker filters by schedule area or branch model).
- **Root cause:** Visit lookup depends on a secondary branch model (ScheduleArea) that new packages do not populate (SSOT, two branch models).
- **Why it matters:** Incidents lose their link to the visit, carer and care being delivered; learning, ECM and safeguarding analysis break; CQC evidence is weaker.
- **Enterprise fix:** One branch model (SSOT); the picker queries visits by person and date only; visits always carry their branch.
- **Acceptance criteria:**
  - [ ] Selecting a person lists their visits around the incident time, whatever their schedule area.
- **Related:** JRY-57, SSOT (branch)
- **Verified:** observed in the running app; cause inferred

### JRY-57 — Use one branch list everywhere
- **Severity:** Medium
- **Journey stage:** cross-stage
- **Where:** referral/enquiry branch picker ("London · Greenwich council - Greenwich", …) vs incident branch picker ("Greenwich", "Croydon 1–5", "Cleaning 1", "ALF Private", "Croydon Transport", …); CQC notification candidate shows "Greenwich council - Greenwich" for an incident raised under "Greenwich"
- **Current behaviour:** Two different branch lists are offered in different modules for the same organisation; one incident shows two branch names depending on the screen.
- **Root cause:** `Location` and `ScheduleArea` both act as "branch" (SSOT review).
- **Why it matters:** Reports by branch disagree; staff pick the wrong unit; CQC location-level evidence is unreliable.
- **Enterprise fix:** One organisational unit model referenced by all modules; schedule areas become sub-units of a branch.
- **Acceptance criteria:**
  - [ ] Every branch picker lists the same units with the same names.
- **Related:** JRY-07, JRY-56
- **Verified:** observed in the running app

### JRY-58 — Turn the published care plan into carer tasks, and require consent to publish
- **Severity:** High
- **Journey stage:** care plan
- **Where:** service user → Care plan → "Washing and dressing" (published v1); Tasks planner; carer visit detail
- **Current behaviour:** After publishing (support: "Morning: assist strip wash and dressing; evening: assist undressing"), the carer's visit still showed "0/0 done". Tasks appeared only after adding them separately in the Tasks planner (then "0/2 done"). The publish dialog said "No blocking gaps" with the consent signature empty and the assessment not manager-reviewed. The referral's chosen care areas (Communication, Continence, Mobility) were not among the recommended plans, and the template catalogue includes a template named "Test".
- **Root cause:** Care plan content and visit tasks are separate stores with no derivation; publish rules do not include consent or assessment review.
- **Why it matters:** The care plan carers acknowledge and the tasks they perform can drift apart; care is published without consent; double entry for coordinators.
- **Enterprise fix:** Care plan support actions generate (or link to) visit tasks with timing, and changes propagate as a reviewed diff; publishing requires consent (or a recorded capacity/best-interest route) and a reviewed assessment; template catalogue governed (no test templates in production).
- **Acceptance criteria:**
  - [ ] Publishing a care plan with support actions proposes the matching visit tasks.
  - [ ] A care plan cannot be published without consent or a recorded alternative.
- **Related:** JRY-34, JRY-42
- **Verified:** observed in the running app and carer API

### JRY-59 — Store date-only values as dates, not time-zone-shifted timestamps
- **Severity:** Medium
- **Journey stage:** care plan
- **Where:** care plan "Next review date" picked as **31/12/2026**, published view shows **30/12/2026** (browser time zone Asia/Karachi)
- **Current behaviour:** A date chosen in a non-UK browser time zone is saved a day earlier.
- **Root cause:** Date-only fields are converted to midnight in the browser's time zone and stored as UTC timestamps, then displayed in the organisation time zone.
- **Why it matters:** Reviews, MAR dates, DOBs or start dates entered by staff outside the UK (or on misconfigured devices) shift silently; reviews fall due early or late.
- **Enterprise fix:** Date-only fields stored as `date` (no time) end to end, with a shared date-input component that never converts through local time.
- **Acceptance criteria:**
  - [ ] A date picked in any browser time zone is stored and shown as the same calendar date.
- **Related:** JRY-12
- **Verified:** observed in the running app

### JRY-60 — Use the UK medicines dictionary and record prescriptions properly
- **Severity:** High
- **Journey stage:** visit delivery
- **Where:** service user → Meds → Add medication; `careflow-api/src/openfda/openfda.service.ts:17` (`https://api.fda.gov/drug/label.json`); saved rows
- **Current behaviour:** Medication name lookup uses the US FDA label database. The form has no prescriber or source (GP, discharge letter, MAR chart), no structured strength or dose unit (saved dose "2"), and one prescription with two times was stored as two separate medication rows. The morning and evening doses did reach the right carer visits (0/1 each).
- **Root cause:** No UK medicines terminology (dm+d) integration; the medication model mixes the prescription and its administration schedule.
- **Why it matters:** Names and strengths will not match UK prescriptions and MAR charts; errors in transcription are a leading cause of medication incidents; changing or stopping a medicine needs edits in several rows.
- **Enterprise fix:** dm+d-backed product selection (VMP/AMP, strength, form, units), prescription record with prescriber, source document and verification (second check), and one prescription with many scheduled administrations.
- **Acceptance criteria:**
  - [ ] Medicines are selected from dm+d with strength and unit.
  - [ ] Each prescription records its source and who verified the transcription.
  - [ ] Stopping a medicine ends all its scheduled times in one action.
- **Related:** SSOT (medication)
- **Verified:** observed in the running app, code read and DB query

### JRY-61 — Make payroll ready before pay accrues, and say what is missing
- **Severity:** Medium
- **Journey stage:** payroll inputs
- **Where:** `/payroll/runs` → Create run: "No open periods. Generate periods from UK Payroll schedules first."; `/payroll/schedules`: 0 schedules, 0 tax years, 0 open periods; visit reconciliation already holds frozen carer pay (£0.25); "Delete all runs" on payroll runs
- **Current behaviour:** Carers accrue pay on visits while payroll has no tax year, schedule or period, and nothing on the visit, reconciliation or payroll screens says pay cannot be processed. The create-run dialog does not link to the missing set-up. Payroll runs also have a one-click "Delete all runs".
- **Root cause:** No organisation readiness model linking operations to payroll configuration; bulk delete conveniences in production UI (JRY-47).
- **Why it matters:** Carers' pay is delayed or computed off-system; finance discovers the gap at month end.
- **Enterprise fix:** A payroll readiness check on the organisation dashboard and on reconciliation (tax year, schedules, periods, employer settings), guided set-up, and removal of bulk delete.
- **Acceptance criteria:**
  - [ ] When payroll is not configured, reconciliation and the payroll area show what is missing with links to fix it.
  - [ ] "Delete all runs" does not exist.
- **Related:** JRY-46, JRY-47
- **Verified:** observed in the running app

### Walkthrough notes (6 Dec 2026, round 3)

- **Works as intended:** quote visits reach the carer through due time plus the nearest-visit grace (tasks "0/2 done" after the planner); medication morning and evening doses reach the matching visits; a High-severity incident with hospital admission created a "Serious injury" CQC candidate, and recording the death created a "Death of a person using the service" candidate; the manager notification for the incident was created (11 recipients).
- **Still missing on those candidates:** no due date or clock (confirms QM-NOT-01).
- **Not product defects (reviewer errors, corrected):** an "Advance" care plan was opened by a mis-targeted scripted click; a medication saved as type "Spray" because the reviewer's click landed on the wrong dropdown item — the body-map prompt for it was correct.
- **QA demo data spread:** the service user's portal email became `qa.client@example.net` from the assessment demo filler (same chain as JRY-36).

### JRY-62 — Free or flag a carer's existing visits when sickness is recorded
- **Severity:** High
- **Journey stage:** allocation
- **Where:** `/employee/absences` → Record absence (Sickness, Amina Yusuf, 08/12/2026 00:00–23:59, ABS-0001); `employee-absences.service.ts` create/update (no call to `ScheduleLifecycleImpactService`); rota timeline `schedule-timelines.service.ts:343-358` (reads `EmployeeHoliday` only)
- **Current behaviour:** After the sickness was saved, Amina's three visits that day stayed **CONFIRMED / ALLOCATED**. The rota row for 8 Dec shows the three visits and no time-off marker. The dialog has no "apply to schedule" choice and no preview of affected visits. Yet a new allocation for the same day is hard-blocked ("Employee is off sick for this visit date", `EMPLOYEE_ON_LEAVE`, `hardBlock: true`), so the system enforces a rule on new work that it ignores for existing work.
- **Root cause:** Only holidays and non-core activities call `unallocateEmployeeJobsInRange`; absence records have no schedule impact, and the rota timeline reads a different time-off table.
- **Why it matters:** Sickness is the most common last-minute absence. Visits stay assigned to a carer who will not come, so they are missed rather than re-covered, and call monitoring only notices after the visit is late.
- **Enterprise fix:** One time-off service (see JRY-63) whose every create, edit and delete runs the same schedule impact: list affected visits before saving, unallocate or mark them "needs cover" on save, notify the coordinator and carer, and show time off on every rota view.
- **Acceptance criteria:**
  - [ ] Recording sickness or casual leave shows the affected visits before saving and frees them on save.
  - [ ] The rota shows the carer as off for that period.
  - [ ] Existing and new allocations follow the same rule.
- **Related:** JRY-63, JRY-64
- **Verified:** observed in the running app, allocate API and DB

### JRY-63 — Keep carer time off in one record that scheduling, HR and payroll all read
- **Severity:** High
- **Journey stage:** allocation
- **Where:** `EmployeeHoliday` (employee record → Holidays; scheduling), `EmployeeAbsenceRecord` (`/employee/absences`; UKVI tracker), `EmployeeLeaveEntry` (`/payroll/employees/:id/leave-entries`; leave balance). Allocation rules: `allocation-rule-hits.util.ts:82-139` (holiday check reads `EmployeeHoliday`; leave check reads absence records of types `Sickness`, `Casual leave` and authorised parental leave only, `employee-absence.dto.ts:30`)
- **Current behaviour:** A holiday recorded in the absence tracker for Chloe Mensah on 9 Dec (ABS-0002, type "Holiday") is invisible to allocation: she was then allocated a visit that day with no time-off warning. Her existing three visits that day stayed allocated, and the rota showed no marker. A holiday booked on the employee record does mirror into the tracker and unallocates visits, but neither path writes a payroll leave entry (leave entries stayed empty), and the employee has no leave terms, so the leave balance never moves. The tracker also offers "Days Off", "Unauthorised" and "Other", which no rule reads.
- **Root cause:** Three tables model the same fact; only one direction is synchronised (holiday → tracker), and each consumer reads a different one.
- **Why it matters:** Whether a carer is treated as away depends on which screen the office used. Carers are rostered on booked leave, holiday pay and entitlement are wrong or off-system, and UKVI absence reporting can disagree with the rota.
- **Enterprise fix:** One time-off record (type, period, status, approval, evidence) with derived views for UKVI tracking and payroll leave; every type has a defined rota effect; all consumers read it; migrate the three stores into it.
- **Acceptance criteria:**
  - [ ] A holiday recorded anywhere blocks allocation, shows on the rota and reduces the leave balance.
  - [ ] Each time-off type has a documented rota and pay effect.
  - [ ] There is one table for carer time off.
- **Related:** JRY-61, JRY-62, JRY-64
- **Verified:** observed in the running app, allocate API, payroll leave API and DB; code read

### JRY-64 — Re-run the schedule impact when a holiday is changed or cancelled
- **Severity:** High
- **Journey stage:** allocation
- **Where:** `employee-holidays.service.ts` `update` (from line 121) and `remove` (from line 145), versus `create` (from line 89); `PATCH`/`DELETE /employees/:id/holidays/:holidayId`
- **Current behaviour:** Booking a 10 Dec holiday for Chloe unallocated her three visits that day (correct). Extending it to 11 Dec left her three 11 Dec visits **CONFIRMED / ALLOCATED**. Cancelling the holiday left the three 10 Dec visits **UNALLOCATED**, with no prompt to restore her and no "needs cover" signal. The create response did not include the list of visits that were freed.
- **Root cause:** Only `create` calls the schedule impact service; `update` and `remove` change dates without recomputing which visits are affected.
- **Why it matters:** Extended leave silently leaves visits with an absent carer; cancelled leave silently leaves visits uncovered. Both end as missed visits.
- **Enterprise fix:** Every change to time off computes the difference between old and new periods: unallocate newly covered visits, offer to restore visits that are no longer covered (where nobody else has taken them), and show the coordinator a summary of what changed.
- **Acceptance criteria:**
  - [ ] Extending time off frees the newly covered visits.
  - [ ] Shortening or cancelling time off offers to restore the carer to the freed visits.
  - [ ] The response and UI list the visits affected.
- **Related:** JRY-62, JRY-63
- **Verified:** observed via the admin API and DB; code read

### JRY-65 — Derive the sickness flag from the absence type
- **Severity:** Medium
- **Journey stage:** allocation
- **Where:** `careflow-admin/src/features/employees/components/EmployeeAbsenceFormDialog.tsx:76,228` (default `sicknessFlag: false`, always sent; no control for it in the dialog); API default `employee-absences.service.ts:343` (`dto.sicknessFlag ?? dto.absenceType === 'Sickness'`); consumers: tracker "Sickness" tile and "Sickness only" filter (`:236,265`), dashboard staff-off count (`home-signals.service.ts` `staffOff`)
- **Current behaviour:** ABS-0001 has type **Sickness** but **Sickness Flag: No**; the tracker's Sickness tile shows **0**, the "Sickness only" filter hides it, and the dashboard's staff-off sickness count will not include it.
- **Root cause:** A derived fact is stored as a separate field, and the form sends a default that overrides the server's derivation.
- **Why it matters:** Sickness reporting, Bradford scores and absence-management triggers undercount every sickness recorded in the UI.
- **Enterprise fix:** Remove the stored flag (derive it from the type) or make the server ignore client values that contradict the type; backfill existing rows.
- **Acceptance criteria:**
  - [ ] Every absence of type Sickness counts as sickness in the tracker, filters and dashboard.
- **Related:** JRY-63
- **Verified:** observed in the running app and DB; code read

### JRY-66 — Refuse to allocate visits for a person who has died or left the service
- **Severity:** Critical
- **Journey stage:** allocation
- **Where:** `POST /scheduled-jobs/:id/allocate` → `allocation-checks.service.ts` (no service-user status check); Margaret Okafor-Test recorded deceased (date of death 05/12/2026); visit 731cc4dc (9 Dec 17:00)
- **Current behaviour:** Chloe Mensah was allocated to Margaret's 9 Dec visit four days after her recorded death. The response warned only about compliance ("20 compliance item(s) requiring attention") and created the allocation (`PENDING_CONFIRMATION`). Nothing mentioned that the person has died.
- **Root cause:** Allocation checks cover the carer (leave, skills, compliance, hours) but not the person's lifecycle status; status is a plain profile field (SSOT-18).
- **Why it matters:** A carer can be sent to the home of someone who has died, the same harm as JRY-54 but created after the death was recorded.
- **Enterprise fix:** A hard, non-overridable allocation block (and visit-generation block) for people who are deceased or discharged, based on the lifecycle model in JRY-54 and SSOT-18.
- **Acceptance criteria:**
  - [ ] Allocating any visit dated on or after a person's date of death or discharge is refused with a clear reason.
- **Related:** JRY-54, SSOT-18
- **Verified:** observed via the admin allocate API and DB

### JRY-67 — Block allocation when legally required pre-employment checks are missing
- **Severity:** Critical
- **Journey stage:** allocation
- **Where:** Settings → `OrganisationGeneralSettings.complianceAllocationMode` = **WARN** (schema default, `schema.prisma` "Existing orgs stay WARN so rotas are not surprise-blocked"); `allocation-compliance.util.ts:235` (blocks only when mode is BLOCK); 21 requirements marked `blocksAllocation`, including DBS, Right to Work, Reference 1 and 2, ID, Safeguarding Adults (and "Medication Training" listed twice)
- **Current behaviour:** Both seeded carers have 20 blocking items outstanding and are allocated with a yellow warning only. With WARN as the default, a new organisation allocates carers who have no DBS or Right to Work on file.
- **Root cause:** Legal pre-employment checks are treated as configurable preferences; the default favours not disrupting rotas.
- **Why it matters:** Regulation 19 and Schedule 3 of the Health and Social Care Act 2008 (Regulated Activities) Regulations 2014 require these checks before a person works; working without a valid Right to Work check exposes the provider to civil penalties. Every carer showing the same warning also trains coordinators to ignore it.
- **Enterprise fix:** Statutory checks (DBS, Right to Work, references, identity) always block and cannot be configured to warn; the organisation setting applies only to non-statutory items. Default new organisations to BLOCK; give existing ones a dated migration with a readiness report; de-duplicate requirement rows.
- **Acceptance criteria:**
  - [ ] A carer without a valid DBS or Right to Work record cannot be allocated, whatever the setting.
  - [ ] The requirement list has one row per compliance type.
- **Related:** JMAP-02
- **Verified:** observed via the allocate API and DB; code read

### JRY-68 — Report what bulk approval actually did
- **Severity:** High
- **Journey stage:** billing
- **Where:** `/billing/visit-reconciliation` → Bulk approve all → Pay & bill; `careflow-admin/src/features/billing/components/BillingVisitReconciliationPanel.tsx:291-300`
- **Current behaviour:** The toast said **"Approved 1 visit(s) — Pay & bill."** The API replied `"Approved 0 visit(s)"`, `skipped: [{reason: "Blocking exceptions present: FUNDING_SETUP_INCOMPLETE"}]`. The visit stayed Pending Review. The confirmation dialog did not mention that the selected visit had blocking exceptions.
- **Root cause:** The toast counts the ids sent, not the `approved` and `skipped` lists returned.
- **Why it matters:** Finance believes visits are approved for pay and billing; they are missing from payroll and invoice runs, and nobody is told why.
- **Enterprise fix:** Show approved and skipped counts with reasons and links; warn in the dialog when selected visits have blocking exceptions; treat partial success as a warning, not a success.
- **Acceptance criteria:**
  - [ ] The message after bulk approval matches the server's result, including skipped visits and reasons.
- **Related:** JRY-45, JRY-69
- **Verified:** observed in the running app and network response; code read

### JRY-69 — Make a manager override either approve the visit or fail, and record it honestly
- **Severity:** High
- **Journey stage:** billing
- **Where:** row action "Approve despite exceptions (FUNDING_SETUP_INCOMPLETE) — manager override"; `visit-reconciliations.service.ts:2136-2280` (`approve` sets the status, then `evaluateInternal` in the same transaction); audit row `visit_reconciliation_approved` 13:14:04
- **Current behaviour:** The override dialog is identical to a normal approval (reason optional, no mention of the exception). After confirming, the API returned 201 "Request successful" with status **PENDING_REVIEW**; the exceptions were deleted and re-created. The audit log records **"visit_reconciliation_approved", `managerOverride: true`**, with `status: PENDING_REVIEW`.
- **Root cause:** The override is not stored as a resolution of the exception, so re-evaluation immediately puts the visit back to pending; the audit entry is written regardless of the outcome.
- **Why it matters:** The audit trail says a manager overrode an exception and approved billing when nothing was approved, which is exactly what an auditor relies on. The user sees no error. Overrides with no reason weaken financial controls.
- **Enterprise fix:** An override resolves named exceptions with a required reason and the approver's identity, and evaluation honours it; non-overridable exceptions (such as "no payer") are refused with a clear message; the audit records the final state only after it is committed.
- **Acceptance criteria:**
  - [ ] An override either results in an approved visit or returns an error explaining why it cannot be overridden.
  - [ ] A reason is required for every override.
  - [ ] The audit entry matches the saved status.
- **Related:** JRY-68, JMAP (financial controls)
- **Verified:** observed in the running app, network response, DB and audit log; code read
- **Status on updated code (merge 83000607, 6 Dec 2026):** **Still open** — re-verifier 2 found the same on the updated code: a manager-override approval returns 201 "Request successful" and writes an "approved" audit row while the visit stays PENDING_REVIEW; it also happens for pay-only approval, so a billing-side funding gap blocks the carer's pay.

### Walkthrough notes (6 Dec 2026, round 4)

- **Works as intended:** a new allocation for a carer recorded off sick is hard-blocked; booking a holiday on the employee record unallocates that day's visits and mirrors into the absence tracker; allocation judges compliance expiry on the visit date, not today.
- **Evidence for JRY-36:** the reconciliation and invoice address for Margaret is "14 Hilltop Road, Greenwich, London **Little Woodhouse**"; "Little Woodhouse" is `QA_DEMO_ADDRESS_LINE2` from the assessment demo autofill (`dev-tools/ia-autofill-build.util.ts:136`), so the demo filler's data now reaches billing.
- **Invoice runs:** a draft run that has never been sent is labelled "Not sent"; recalculating INV-1001 again gave 0 lines and £0.00 with no explanation (JRY-45).
- **Servers:** the earlier API and admin processes ended when the previous session closed (no crash in the logs). Another session's API runs from `wt/pricing-api` on port 3300 with its own database, so it does not affect these results, but two TypeScript compilers at about 3.8 GB each made start-up take several minutes.

### JRY-70 — Turn a carer's safeguarding concern into an alert and a case, and stop telling the carer the office knows when it does not
- **Severity:** Critical
- **Journey stage:** visit delivery
- **Where:** carer app `POST /employee-app/visits/:jobId/log/concerns` → `employee-app-visits.service.ts` `createLogConcern` (writes into the visit's `metadata.employeeApp.concerns` JSON and a timeline event only); `newAuditRecordId()` (`employee-app-contract.util.ts:73`, a random UUID); `/safeguarding`
- **Current behaviour:** As Chloe Mensah, on Doris Clarke's 17:00 visit, I raised a concern of type "safeguarding", severity "high": "unexplained bruising on both forearms; person said a relative grabbed her". The API replied `officeNotified: true` with an `auditRecordId`. Afterwards there were **0 new notifications** (127 before and after), **0 safeguarding cases**, and the Safeguarding page showed "Open cases 0". The `auditRecordId` matches no audit row. A second concern with severity "catastrophic" was accepted (the DTO documents low/medium/high but validates any string up to 16 characters) and shown with a milder "warning" tone. The only trace is a timeline entry on that one visit.
- **Root cause:** Concerns are stored as visit log entries; nothing routes them to the safeguarding module, notifications or a manager; the response flags are hard-coded rather than reporting what happened.
- **Why it matters:** A disclosure of abuse can sit unseen while the carer believes the office has it. Under the Care Act 2014 safeguarding duties and CQC Regulation 13, the provider must act on concerns promptly; a false "office notified" receipt removes the carer's reason to phone in.
- **Enterprise fix:** A carer concern of a safeguarding type creates a safeguarding case (status RAISED) linked to the visit, person and carer, and alerts the safeguarding lead and on-call manager with acknowledgement tracking and escalation. The response reports the real case reference and notification outcome. Severity and type are validated against catalogues. Audit ids returned to clients are real audit rows.
- **Acceptance criteria:**
  - [ ] A safeguarding concern from the carer app creates a case and an acknowledged alert within the configured time.
  - [ ] `officeNotified` is true only when a notification was actually delivered.
  - [ ] Unknown severities and types are rejected.
- **Related:** QM-NOT (statutory notifications), `VisitSafeguardingBanner` false "Reviewed" message (earlier finding)
- **Verified:** observed via the carer API, DB counts and the running app; code read
- **Status on updated code (merge 83000607, 6 Dec 2026):** **Still open** — As Chloe on Edith's visit `dca382f7` (17:54), I raised a safeguarding concern ("ReverifyC-Test: unexplained bruising … relative grabbed her", severity high): - The API returned 201 with `officeNotified:true` and `auditRecordId d8d4352f…`. **No** audit row has that id. - `SafeguardingCase` count is still 0, and no notification was created. - A second concern with severity `catastrophic` was also accepted with 201. - New detail: both concerns were accepted on a visit that was already **completed**.

### JRY-71 — Give each portal user their own identity, set their own password, and audit portal administration
- **Severity:** High
- **Journey stage:** family portal
- **Where:** `ServiceUserPortalAccount` (`serviceUserId @unique`, one account per person); `PUT /service-users/:id/portal-account`, `POST /service-users/:id/portal-account/set-password` (`service-user-portal-accounts.service.ts` `upsertAdmin`, `setPassword`); `POST /auth/service-user/login` (no forgot-password or invite route)
- **Current behaviour:** A person has at most one portal login, so the person and every family member share it. Office staff type the password (`set-password`), so staff know it, and there is no invite, self-set or reset flow. Creating the account, enabling it and setting its password wrote **no audit entry**; portal logins are audited with `user: null`.
- **Root cause:** The portal was modelled as "the service user logs in" rather than as named people (the person, relatives, attorneys) with their own credentials and permissions.
- **Why it matters:** Nobody can tell which relative did what; access cannot be withdrawn from one relative without locking out everyone; staff-known passwords undermine any audit; there is no way to reflect lasting power of attorney or the person's consent about who sees what (UK GDPR, Caldicott principles).
- **Enterprise fix:** Portal users as separate identities linked to a person with a relationship, legal basis (self, LPA health and welfare, consent) and permission set; invitation by email with self-set password and MFA; self-service reset; every administrative action and portal action audited against the named user.
- **Acceptance criteria:**
  - [ ] Two relatives can have separate logins with different permissions for the same person.
  - [ ] Staff cannot see or set a portal user's password.
  - [ ] Every portal account change and portal login is audited with the named user.
- **Related:** JRY-72
- **Verified:** observed via the admin API and audit log; code read

### JRY-72 — Review portal changes to identity, address and home-access details before they reach carers
- **Severity:** Critical
- **Journey stage:** family portal
- **Where:** `PATCH /portal/profile` (`PatchPortalProfileDto`: first/last name, date of birth, address lines, postcode, key safe number, access instructions and more); `POST /portal/allergies` → `allergiesService.create(null, …)` (`service-user-portal.service.ts:667`); carer `GET /employee-app/visits/:jobId`
- **Current behaviour:** Through Doris's portal login I changed the key safe code and access instructions. Within seconds Chloe's visit detail showed `keySafe.code: "9999"` and the new note. No notification was created, no audit entry was written, and the service user's `updatedById` is null. The same endpoint accepts a new name, date of birth and address; allergies added in the portal go straight into the clinical record with no author.
- **Root cause:** Portal writes call the same services staff use, with no change-request, review or provenance layer.
- **Why it matters:** Anyone holding the shared login (JRY-71), including someone the person is being protected from, can change how carers enter the home, where carers go, or who the person is on record, without the office knowing. Unattributed allergy entries are unreliable clinical data.
- **Enterprise fix:** Portal edits to identity, address, access and clinical fields become change requests that staff review (with the old and new values) before they apply; low-risk preference fields can apply directly; every change is attributed to the named portal user and audited; carers are told when access details change.
- **Acceptance criteria:**
  - [ ] A portal change to address, key safe, name, date of birth or allergies is pending until a staff member approves it.
  - [ ] The office is notified of each pending change.
  - [ ] Every applied change records who requested and who approved it.
- **Related:** JRY-36, JRY-71, SSOT-07
- **Verified:** observed via the portal API, carer API, DB and audit log; code read
- **Status on updated code (merge 83000607, 6 Dec 2026):** **Partly fixed** — Fixed (RP-41, commits `0705157a`/`ce6f3b98`): the stored code is now encrypted (`enc:v1:…`) and the portal profile returns only `keySafeNumberMasked "••••"`. Still failing: - Through Edith's portal login, `PATCH /portal/profile {"keySafeNumber":"7319","accessInstructions":"ReverifyC-Test: use side gate"}` returned 200 "Profile updated" and applied **immediately**. - Chloe's carer visit detail at once shows `keySafe.code "7319"` and the new access note. - No change request or review step exists, no audit row was written, no notification was created, and `ServiceUser.updatedById` stays null. - Identity, address and allergy edits use the same unreviewed path (code unchanged apart from encryption).

### JRY-73 — Refuse portal access for a person who has died or left the service
- **Severity:** Medium
- **Journey stage:** family portal
- **Where:** `PUT /service-users/:id/portal-account` for Margaret Okafor-Test (recorded deceased, date of death 05/12/2026)
- **Current behaviour:** Portal access was created and enabled for Margaret with no warning (I disabled it again afterwards). By contrast, *deleting* a service user disables the portal, cancels future visits and ends plans in one transaction (`service-users.service.ts:1085-1105`), which is the cascade a death never triggers (JRY-54).
- **Root cause:** No lifecycle model; status is a plain field (SSOT-18).
- **Why it matters:** Bereaved relatives may be sent invitations or messages for the person who has died; records stay reachable after the relationship has ended.
- **Enterprise fix:** Part of the lifecycle workflow in JRY-54: death or discharge ends portal access (with a defined read-only period for the family if policy allows) and blocks new access.
- **Acceptance criteria:**
  - [ ] Portal access cannot be enabled for a person after their date of death or discharge without an authorised exception.
- **Related:** JRY-54, JRY-66, SSOT-18
- **Verified:** observed via the admin API; code read
- **Status on batch 4 code (merge e97220b8, 7 Dec 2026):** **Still open** — `PUT /service-users/38a219f4-…/portal-account {"isEnabled":true,"email":"r4-portal@example.test"}` on the deceased person → 200 `isEnabled: true`. (I disabled it again straight after.) Expected: refused without an authorised exception. Repro steps: `coordination/jry-batch4-reverify.md`.

### JRY-74 — Show the family visits that were missed or are running late
- **Severity:** Medium
- **Journey stage:** family portal
- **Where:** `GET /portal/dashboard` (`upcomingVisits`, `upcomingEvents`, `carePlans`), `GET /portal/completed-visits`
- **Current behaviour:** Doris's 08:00 visit had no check-in five hours later (still `ALLOCATED`, listed under "Missed visits to review" in Safeguarding). The portal showed no trace of it: upcoming visits start at 17:00 and completed visits are empty.
- **Root cause:** The portal lists only future and completed visits; there is no state for late or missed.
- **Why it matters:** Families are often the first safety net for a missed visit; hiding it removes that net and erodes trust when they find out later.
- **Enterprise fix:** The portal shows today's visits with live status (on the way, arrived, late, missed, cancelled with reason), driven by the same call-monitoring state the office sees, with optional family alerts.
- **Acceptance criteria:**
  - [ ] A visit with no check-in past its tolerance shows as late or missed in the portal.
- **Related:** JRY-40
- **Verified:** observed via the portal API and DB

### Walkthrough notes (6 Dec 2026, round 5)

- **Works as intended:** the carer's safeguarding concern text did not appear in any portal response (dashboard, profile, visit plans, completed visits, contacts, medications); portal upcoming visits show carer names only, not carer contact details.
- **Seed data, not product defects:** Doris Clarke sits in the "Merton" branch with a Wembley (HA0) address, and George and Enid Morrison share "2 Rose Cottage, Chingford" across different service users; seeded visits today have no check-ins, so "Missed visits to review" lists 30.
- **Local test data:** portal account `doris.family.test@example.net` enabled for Doris (test password in the reviewer's scratchpad, not in this log), her key safe set to 9999 with a test access note, two test concerns on visit 22637ab6; Margaret's portal account created and disabled.

### JRY-75 — Never withhold planned care to fit a weekly-hours figure; treat over-hours as a funding exception
- **Severity:** Critical
- **Journey stage:** rota generation
- **Where:** rolling rota job (`VisitPlanRollingRotaJob`, 17:00 run on 6 Dec) → `EmployeeHoursApproval` rows of type `SERVICE_USER_VISIT_OVER_HOURS`; Doris Clarke's plan `ae7a22cc` (morning 08:00–09:30 and evening 17:00–18:00, every day = 17.5 h a week) against "Weekly contracted hours 10.5" on the DOM Care tab; `/service-users/:id/visit-plan` summary "Planned (busiest week): 12h 30m"
- **Current behaviour:** From 12 Dec to 3 Jan, Doris has **no visits at all on Fridays, Saturdays and Sundays**: neither the morning personal-care call nor the evening call exists on the rota. The rota job created **22 separate pending approvals**, one per withheld visit, including Christmas Day and New Year's Day. Nothing marks those days as a care gap: they do not appear under Safeguarding → missed visits, in call monitoring, or in the portal. The plan was activated and saved with 17.5 h planned against a 10.5 h contract ("The plan can be saved"), and the plan page's "busiest week 12h 30m" figure counts only the visits that were made.
- **Root cause:** The service user's weekly contracted hours are enforced as a cap on care delivery at rota time, rather than checked when the plan is agreed or treated as a funding and billing exception; withheld visits leave the rota and live only as approval requests.
- **Why it matters:** A person assessed as needing two visits a day goes without care three days a week unless a manager clears 22 requests. That is neglect by configuration (Regulations 9 and 12, Care Act 2014 duties), and nobody responsible for the person's safety is told.
- **Enterprise fix:** The plan cannot be activated when planned hours exceed commissioned hours without a recorded decision (funder uplift requested, private top-up, or reduce the plan with a reviewed care rationale). At rota time the agreed plan is always delivered; hours above commission become one funding exception per week for finance and the commissioner, never missing visits. Any day without planned care that the plan says should have it raises a care-gap alert to the registered manager.
- **Acceptance criteria:**
  - [ ] An active plan's visits are all on the rota regardless of the contracted-hours figure.
  - [ ] Planned hours above commissioned hours produce a single weekly funding exception, not withheld visits.
  - [ ] A plan cannot be activated over commissioned hours without a recorded decision.
- **Related:** SSOT-10, SSOT-11, JRY-30
- **Verified:** observed via DB queries of visits and approvals, and in the running app
- **Status on updated code (merge 83000607, 6 Dec 2026):** **Still open (DB; rolling rota not yet run on new code)** — Doris Clarke (read only), 7 Dec–3 Jan: - Mon–Thu have 2 visits a day. - **Sat 12, Sun 13, and every Fri/Sat/Sun from 18 Dec to 3 Jan have 0 visits.** Fri 11 has 2. - 23 `SERVICE_USER_VISIT_OVER_HOURS` approvals are PENDING, the latest from 13:43 UTC.
- **Also observed in round 12 (tester I, merged here):** Never drop planned care on rejection or expiry of an over-hours request without a care-gap decision
. 
### JRY-76 — Make live package amendments effective-dated, apply them as previewed, and separate request from approval
- **Severity:** High
- **Journey stage:** care package change
- **Where:** `/service-users/:id/visit-plan` → Edit visit (Evening) → end time 18:30 → Step 4 "Record amendment" → "Confirm rota impact" → over-hours dialog ("Send for approval" / "Approve now")
- **Current behaviour:**
  - The visit editor has no effective-from date; the change edits the slot that has run since 01/06/2025.
  - The preview said "18 upcoming visits will be moved" (and "18 visits rescheduled" before applying). The toast after applying said "Rota updated: 4 rescheduled". Only the first evening visit of each week (6, 14, 21, 28 Dec) now ends at 18:30; the other 14 still end at 18:00 pending hours approval, so the person gets 90 minutes some evenings and 60 on others.
  - The rescheduled visits end at 18:30 but keep `estimatedDurationMinutes: 60`.
  - The person who made the change is offered "Approve now" with an optional reason.
  - The preview did not mention the extra hours against an already over-contract package, the absence of a funder authorisation, or carer impact.
- **Root cause:** Amendments rewrite the slot in place and then apply per visit through the weekly-hours gate (JRY-75); the preview counts candidate visits rather than simulating the gate; duration is stored separately from start and end; no segregation between requester and approver.
- **Why it matters:** The care actually delivered differs from the plan that was approved and audited; managers act on a preview that is wrong; a coordinator can approve their own over-commission change.
- **Enterprise fix:** Amendments carry an effective-from date and create a new plan version; the preview is produced by the same code that applies the change; duration is derived from start and end; over-commission changes go to a different approver with a required reason.
- **Acceptance criteria:**
  - [ ] Every amendment has an effective date and leaves visits before it unchanged.
  - [ ] The number of visits the preview says will change equals the number that changes.
  - [ ] A visit's stored duration always equals its end minus its start.
  - [ ] The person requesting an over-commission change cannot approve it.
- **Related:** JRY-75, SSOT-10
- **Verified:** observed in the running app and DB

### JRY-77 — Tell allocated carers when their visit changes
- **Severity:** High
- **Journey stage:** care package change
- **Where:** plan amendment at 13:43 UTC changing Doris's 6 Dec visit (allocated to Chloe Mensah) from 17:00–18:00 to 17:00–18:30; notifications table; API log (no push attempt, no "FCM skipped" line)
- **Current behaviour:** The only notification created was the managers' over-hours alert. Chloe, whose visit started in under four hours and now runs 30 minutes longer, received nothing; the API did not attempt a push. The family portal did show the new end time.
- **Root cause:** Plan amendment and visit reschedule paths do not emit carer-facing change events; only allocation and unallocation do.
- **Why it matters:** The carer plans the evening round on the old times; the person's visit is cut short or the next person's visit is late.
- **Enterprise fix:** Any change to an allocated visit's time, duration, tasks or address sends the carer a change notice that they must acknowledge, with escalation to the coordinator when it is not acknowledged before the visit.
- **Acceptance criteria:**
  - [ ] Changing an allocated visit notifies its carers and records their acknowledgement.
- **Related:** JRY-64, JRY-76
- **Verified:** observed via DB, API log and the portal API

### Walkthrough notes (6 Dec 2026, round 6)

- **Works as intended:** a live plan change requires an amendment reason, is stored as a `VisitPlanAmendment` with before and after snapshots, shows an impact preview, and the portal shows the new end time.
- **Seed data, not product defects:** Doris's two active medications have no dose schedules, so the missing Friday–Sunday visits could not be traced to missed doses; her plan notes shown to the family read "[PERSONA:SU-P01] Test persona for scheduling QA".
- **Funding context:** Doris's funding row is "APPROVED" with no funder, rate or authorised weekly hours; the 10.5 h used to withhold visits comes from the DOM Care profile, a separate copy of commissioned hours (SSOT-10).
- **Local test data:** Doris's evening slot now ends at 18:30; 23 pending hours approvals for her (22 from the rota run, 1 from the amendment).

### JRY-78 — Record every medication administration as its own entry; never overwrite a dose
- **Severity:** Critical
- **Journey stage:** visit delivery (eMAR)
- **Where:** carer `POST /employee-app/visits/:jobId/medication/:medicationKey/administrations` → `employee-app-visits.service.ts` `recordMedicationAdministration` (from line 3762); `MedicationAdministrationEvent`; audit `medication_administered`
- **Current behaviour:** On Doris Clarke's 17:00 visit (carer Chloe Mensah):
  - Five PRN Paracetamol doses recorded one after another all returned the **same `administrationId`**; the MAR holds **one** dose, timed at the first.
  - Three doses of PRN Codeine 30 mg (a controlled drug with "max 2 doses in 24 hours, min 4 h gap") also produced **one** record, so the over-limit check (`prnOverLimit`) never saw a second or third dose; every call returned success.
  - Metformin recorded "G" (given) was replaced 20 seconds later by outcome "ZZ" (not given) with no correction reason; the MAR now says not given and the "given" entry is gone.
  - The first recording of each dose has no audit entry; only the overwrites are audited.
- **Root cause:** Administrations are upserted per medicine, dose key and visit; PRN uses a single `prn` key per visit; corrections are treated as ordinary saves.
- **Why it matters:** The MAR is a legal record of what a person was given. Lost doses lead the next carer to give more (overdose risk, especially with controlled drugs and paracetamol); a "given" silently turning into "not given" cannot be defended to CQC, a coroner or the NMC/Social Work England (NICE SC1, Regulation 12 and 17).
- **Enterprise fix:** Append-only administration events: every PRN dose is a new event checked against limits across all visits; a scheduled dose can have one outcome, and changing it is a correction that keeps the original, requires a reason and records who and when; every event is audited on creation.
- **Acceptance criteria:**
  - [ ] Two PRN doses in one visit create two MAR entries and the second is checked against the limits.
  - [ ] Changing a recorded outcome requires a correction reason and keeps the original visible.
  - [ ] Every administration has an audit entry at creation.
- **Related:** JRY-79, JRY-80, JRY-81
- **Verified:** observed via the carer API, DB and audit log; code read
- **Status on updated code (merge 83000607, 6 Dec 2026):** **Still open** — Chloe on `917c6df4` (17:56–17:57): - **Three PRN Paracetamol doses** (max 1 per time, 4 h gap) all returned 201 with the **same** `administrationId 63fb0bc4`. The DB holds **one** event. - Metformin was recorded `ZZ` and then `G` 21 s later, with no correction reason. Same event `afd693f5`, now G; the ZZ is gone. - The first PRN record (17:57:11) and the first Metformin record (17:56:58) have **no audit row**; only the overwrites are audited. Their returned `auditRecordId`s match no audit row.
- **Status on fix branch `fix-mar-append-only` (careflow-api `da639e6b` + `4381ee4f`, admin `16417e91` + `f8747591`; not merged; tested on API :3800, DB `careadmin_fixes`, 9 Dec 2026):** **Fixed on the branch, awaiting merge**:
  - Three PRN Paracetamol doses gave three MAR records, and Codeine doses 2 and 3 were flagged over the limit.
  - Changing Metformin from G needs `correctionReason` (409 `MAR_CORRECTION_REASON_REQUIRED`). The original row is kept and marked superseded by the new one.
  - A database trigger refuses any change to a superseded row's outcome, notes, times or link.
  - Every new record is audited inside the same transaction.
  - The office correction (`PATCH /service-users/:id/medication-events/:eventId`) creates a replacement in the same way and refuses a superseded row (409 `MAR_RECORD_SUPERSEDED`).

### JRY-79 — Only accept administrations within the dose window, during the visit
- **Severity:** High
- **Journey stage:** visit delivery (eMAR)
- **Where:** same endpoint; Metformin scheduled 17:30, marked time-critical with 30-minute tolerance; visit 17:00–18:30 not yet started
- **Current behaviour:** The carer's medication tab already showed the 17:30 dose as "due" at 13:57, and recording it as given at 13:57 succeeded, 3½ hours early and before check-in. No timing exception was raised. The stored `scheduledDateTime` is 17:00 (the visit start), not the dose's 17:30.
- **Root cause:** No check of the administration time against the dose's due time and tolerance or the visit's check-in; the event stores the visit time instead of the dose time.
- **Why it matters:** Time-critical medicines (insulin, Parkinson's medication) given at the wrong time cause harm; a record made away from the person cannot be trusted; MAR reports by due time are wrong.
- **Enterprise fix:** Administrations require an open check-in and fall within the dose's tolerance window (with a recorded exception path for early or late doses that alerts the office for time-critical medicines); store the dose's due time.
- **Acceptance criteria:**
  - [ ] Recording a dose before check-in is refused.
  - [ ] A time-critical dose outside its tolerance needs a reason and alerts the office.
  - [ ] The stored scheduled time equals the dose's due time.
- **Related:** JRY-40, JRY-78
- **Verified:** observed via the carer API and DB
- **Status on fix branch `fix-mar-append-only` (careflow-api `da639e6b` + `4381ee4f`, admin `16417e91` + `f8747591`; not merged; tested on API :3800, DB `careadmin_fixes`, 9 Dec 2026):** **Fixed on the branch, awaiting merge**:
  - Recording before check-in returns 409 `NOT_CHECKED_IN`.
  - The time-critical Metformin given 2190 minutes late returned 409 `MAR_TIMING_REASON_REQUIRED` (window ±30 min). With a reason, it saved `scheduledDateTime` 17:30 (the dose's due time), `minutesFromDue` 2190 and the reason.
  - The office received the CRITICAL alert "Time-critical medication given 2190 min late — Doris".
  - Settings (Dom Care › Medication recording): `marRequireCheckIn` (on), `marDoseWindowMode` REASON / BLOCK / OFF and `marDoseWindowMinutes` (60; 5–720). Decisions D5–D7 are in `docs/fix-batches/DECISIONS.md` on the branch.

### JRY-80 — Validate outcomes, require reasons, and make the "medication not given" alert real
- **Severity:** High
- **Journey stage:** visit delivery (eMAR)
- **Where:** `mapMarOutcomeCode` (`employee-app-contract.util.ts:48-71`: any unknown code becomes `NOT_GIVEN`); `assertMarCarerAdministrationFields` (reason only required for "PG"); `OrganisationGeneralSettings.alertRequiredMedicationNotGiven` = true, read only by `parseOrganisationAlertsSettings` for the settings screen
- **Current behaviour:** Outcome "ZZ" was accepted and stored as not given. Refused and not-given outcomes need no reason. The time-critical Metformin recorded as not given raised **no alert** (the only notification was "Controlled medication given"), although the organisation's "alert when required medication is not given" setting is on. No code outside the settings service reads that setting.
- **Root cause:** Free-text outcome codes; reason rules only for one code; the alert setting was added to the settings model without a consumer.
- **Why it matters:** Missed or refused medicines go unnoticed by the office; MAR reports contain meaningless codes; managers trust a switch that does nothing.
- **Enterprise fix:** Outcome codes from a governed catalogue (the standard MAR key); refused, withheld and not-given outcomes require a catalogue reason; a not-given or refused dose of a required or time-critical medicine raises an alert with acknowledgement and escalation when the setting is on; a test that every setting has a consumer.
- **Acceptance criteria:**
  - [ ] Unknown outcome codes are rejected.
  - [ ] Refused and not-given outcomes require a reason.
  - [ ] With the setting on, a not-given required medicine creates an alert.
- **Related:** JRY-53, JRY-78
- **Verified:** observed via the carer API and DB; code read
- **Status on fix branch `fix-mar-append-only` (careflow-api `da639e6b` + `4381ee4f`, admin `16417e91` + `f8747591`; not merged; tested on API :3800, DB `careadmin_fixes`, 9 Dec 2026):** **Fixed on the branch, awaiting merge**:
  - Outcome "ZZ" is refused with the allowed list. "Refused" without a catalogue reason is refused.
  - With `alertRequiredMedicationNotGiven` on, a not-given required dose raises an alert, at CRITICAL for a time-critical medicine.

### JRY-81 — Require PRN limits and keep a controlled-drug register
- **Severity:** High
- **Journey stage:** medication set-up
- **Where:** Doris's seeded PRN Paracetamol (`prnMinGapHours`, `prnMaxDosesIn24Hours`, `prnMaxDosePerTime` all null; carer tab "No dose in the last 24 hours", status "ok"); `POST /service-users/:id/medications` (Codeine created with `isControlledMedication: true` and no stock); `MedicationStockRecord` (0 rows)
- **Current behaviour:** A PRN medicine can be set up with no minimum gap and no daily maximum, so the limit check can never warn. A controlled drug was created and given with no stock balance, no receipt and no register entry; the system has no controlled-drug register for the person's home. One "Controlled medication given" notification was sent for three recordings.
- **Root cause:** PRN limits are optional fields; controlled-drug handling is limited to a flag, a witness question and a notification.
- **Why it matters:** Paracetamol and opioid overdoses are a recognised harm; controlled drugs in a person's home need a running balance and an audit trail that a provider can show on request.
- **Enterprise fix:** PRN set-up requires indication, minimum gap, maximum per dose and per 24 hours (from the prescription); controlled drugs carry a receipt, running balance and returns or destruction record, and each administration decrements the balance with discrepancies alerted.
- **Acceptance criteria:**
  - [ ] A PRN medicine cannot be saved without its limits.
  - [ ] Every controlled-drug administration updates a running balance that the office can reconcile.
- **Related:** JRY-60, JRY-78
- **Verified:** observed via the carer API, admin API and DB
- **Status on fix branch `fix-mar-append-only` (careflow-api `da639e6b` + `4381ee4f`, admin `16417e91` + `f8747591`; not merged; tested on API :3800, DB `careadmin_fixes`, 9 Dec 2026):** **Fixed on the branch, awaiting merge**:
  - A PRN medicine without its indication, minimum gap and maximums returns 400 (setting `marPrnLimitsRequired`, on).
  - Stock ledger on the controlled Codeine: a delivery of 2 opened the register. Three carer doses wrote three USED rows (balance −1) and raised one CRITICAL alert, "Controlled drug stock discrepancy — Doris".
  - A count correction needs a witness for a controlled drug. It takes the number counted (0), records the difference (+1) and audits the balance before and after (`medication_stock_movement_recorded`).
  - A MAR correction (carer or office) reverses the dose's stock use. A medicine with no delivery or count keeps no balance.
  - The one-alert-for-three-doses issue is JRY-229. Liquid units are JRY-230.

### Walkthrough notes (6 Dec 2026, round 7)

- **Works as intended:** controlled drugs require a witness answer with a coded reason when no witness is present (single-carer visits are allowed with a reason); the carer's tab shows PRN limits, the CD tag and the time-critical tag; a "Controlled medication given" notification is raised.
- **Local test data:** Doris has two test medicines ("Walkthrough Test Metformin 500mg tablets" due 17:30 and "Walkthrough Test Codeine 30mg tablets" PRN) and three administration records on visit 22637ab6.

### JRY-82 — Judge observations on the server against the person's ranges and escalate deterioration
- **Severity:** Critical
- **Journey stage:** visit delivery (observations)
- **Where:** carer `POST /employee-app/visits/:jobId/observations` (`employee-app-visits.service.ts` from line 4055: `abnormal` and `critical` copied from the request, default false); `VitalAcceptedRangeCatalog` (7 rows, only sent to the app by `visit-observations-catalog.service.ts:454`); `ServiceUserUsualParameter` (read only by the medical safety summary); `OrganisationGeneralSettings.alertFluidAlertsEnabled` (read only by the settings service)
- **Current behaviour:** On Doris Clarke's visit, as Chloe Mensah:
  - Oxygen saturation **82 %**, sent as abnormal and critical with "Called office": saved, **no notification**.
  - Temperature **39.8 °C**, sent without flags: stored as **not abnormal**.
  - Oxygen saturation **250 %** and temperature **−5 °C**: both accepted and stored.
  The server never compares a reading with accepted ranges, the person's usual parameters or NEWS2 thresholds, and nothing escalates a deteriorating reading. The fluid-alerts setting has no consumer.
- **Root cause:** Clinical validation and abnormality flags live in the mobile app; the server stores what it is sent; alert settings were added without logic behind them.
- **Why it matters:** Deterioration (sepsis, hypoxia) is missed unless the carer phones in; an older or modified app, or an offline sync, bypasses every check; impossible values corrupt trends and reports. Regulation 12 expects providers to recognise and respond to deterioration (NICE NG51, RESTORE2 practice in community care).
- **Enterprise fix:** The server validates every reading against accepted ranges, classifies it against the person's usual parameters and NEWS2 where applicable, and raises an alert with acknowledgement and escalation (on-call, clinical lead) for amber and red results; settings like fluid alerts drive real rules; the app shows the server's classification.
- **Acceptance criteria:**
  - [ ] Physiologically impossible values are rejected by the API.
  - [ ] A reading outside the person's range or a NEWS2 trigger creates an alert whatever the app sends.
  - [ ] Every alert setting in Settings has server logic and a test.
- **Related:** JRY-80 (dead "not given" alert setting), JRY-70
- **Verified:** observed via the carer API and DB; code read
- **Status on updated code (merge 83000607, 6 Dec 2026):** **Still open** — Observations on `917c6df4`: - SpO₂ **82 %**, sent abnormal/critical with "Called office": stored, **no notification** in the following 20 s+. - Temperature **39.8**, sent without flags: stored `abnormal:false`. - SpO₂ **250 %** and temperature **−5**: both accepted with 201.

### JRY-83 — Route complaints that allege harm into safeguarding, and alert someone when a complaint arrives
- **Severity:** High
- **Journey stage:** complaints
- **Where:** `POST /feedback` (`feedback.service.ts`: no notification or safeguarding references); `/complaints` UI ("Safeguarding" exists only as a category label in `feedback-labels.ts`); portal controller (no complaint route despite `FeedbackChannel.PORTAL`)
- **Current behaviour:** A HIGH-severity complaint from Doris's daughter that the carer "pulled her arm hard… she has a bruise" (CMP-2026-0001, about Chloe Mensah) was saved with **no handler, no notification and no safeguarding case**; Chloe stays allocated to Doris. The family cannot raise a complaint from the portal, and the carer app has no route either.
- **Root cause:** Complaints are a standalone register; there is no triage step that checks for harm, and no event routing.
- **Why it matters:** An allegation of physical harm must be considered under safeguarding at once (Care Act 2014, Regulation 13); here it waits in a list. Families who cannot complain through the portal must phone or write, and Regulation 16 requires an accessible complaints system.
- **Enterprise fix:** A triage step on every complaint (does it allege harm, neglect or abuse; does it involve a named carer) that opens a linked safeguarding case and alerts the safeguarding lead; automatic handler assignment by branch and an alert to them; complaint submission from the portal and carer app with acknowledgement to the complainant.
- **Acceptance criteria:**
  - [ ] A complaint alleging harm creates or links a safeguarding case and alerts the safeguarding lead.
  - [ ] Every new complaint has a handler and the handler is notified.
  - [ ] The family can submit a complaint in the portal.
- **Related:** JRY-70, JRY-71
- **Verified:** observed via the admin API and DB; code read

### JRY-84 — Count complaint deadlines in real working days and record ombudsman signposting
- **Severity:** Medium
- **Journey stage:** complaints
- **Where:** `feedback-workflow.util.ts:3-30` (`COMPLAINT_ACKNOWLEDGE_WORKING_DAYS = 3`, `COMPLAINT_RESPONSE_WORKING_DAYS = 20`, `addWorkingDays` counts Monday–Friday in UTC); bank holidays held separately in `billing/bank-holidays.service.ts`; `FeedbackRecord` fields
- **Current behaviour:** A complaint received on Wednesday 23 Dec 2026 got an acknowledgement deadline of **28 Dec**, the substitute Boxing Day bank holiday, and a response deadline of 20 Jan that counts 25 Dec, 28 Dec and 1 Jan as working days. The record has no field for telling the complainant about the Local Government and Social Care Ombudsman.
- **Root cause:** A local working-day calculation that ignores the organisation's bank-holiday calendar and time zone; the response stage has no signposting step.
- **Why it matters:** Deadlines and overdue reports are wrong around holidays; final responses that do not signpost the ombudsman fall short of the expected complaint standard and are a common inspection finding.
- **Enterprise fix:** One working-day service using the organisation's bank-holiday calendar and time zone, shared by complaints, safeguarding and HR; the final response step records the signposting given.
- **Acceptance criteria:**
  - [ ] Complaint deadlines skip the organisation's bank holidays.
  - [ ] A complaint cannot be closed without recording ombudsman signposting.
- **Related:** JRY-83
- **Verified:** observed via the admin API and DB; code read

### Walkthrough notes (6 Dec 2026, round 8)

- **Environment:** at 19:02 local time the API restarted mid-test because files changed on disk; the roughly 140 modified icon files under `uploads/care-pathway/standard` returned to their committed state at the same moment, so something regenerates those files. One request was cut off; it was repeated after the restart and the result is the one recorded. Not a product defect, but a watcher that restarts on generated files makes local testing flaky.
- **Works as intended:** complaint references are generated (CMP-2026-0001) with acknowledgement and response deadlines; observations accept an "unable to record" outcome from a reason catalogue.
- **Local test data:** four test observations on Doris's 17:00 visit (SpO2 82 % and 250 %, temperature 39.8 °C and −5 °C); complaint CMP-2026-0001 about Chloe Mensah.

### JRY-85 — Enforce branch scope on every person sub-record endpoint, read and write
- **Severity:** Critical
- **Journey stage:** cross-stage (access control)
- **Where:** about 30 controllers under `service-users/:id/…` (address, allergies, assignments, absences, communication-notes, contacts, documents, dom-care, flash-message, initial-assessment(s), inventory, live-in-profile, medication-allergies, medication-events, medication-packs, medication-reviews, medication-supply, medication-support-profile, medications, nfc-tags, observations, privacy, visit-tasks, …) whose modules never call `assertServiceUserInScope` / `assertServiceUserAccessible`; contrast `GET /service-users/:id` (`service-users.controller.ts:89`), which is scoped
- **Current behaviour:** Logged in as the Greenwich operations manager (`om.greenwich`, scoped to Greenwich), I asked for Doris Clarke, who belongs to Merton. `GET /service-users/<Doris>` returned **404** (correctly scoped), but 26 sub-record endpoints returned **200 with her data**: home address and **key safe code**, her daughter's contact details, observations, initial assessment (reason for admission, medical history), medications and medication events. A write also succeeded: `POST /service-users/<Doris>/allergies` added an allergy to her clinical record ("Allergy recorded").
- **Root cause:** Branch scope is checked per handler rather than once for every route that names a service user; sub-record modules were added without the check, and nothing tests for it.
- **Why it matters:** Staff in one branch can read and change the records of people they have no relationship with, including how to enter their homes. This is a personal data breach risk under UK GDPR (Article 5(1)(f), Article 32) and a breach of the need-to-know principle (Caldicott); unauthorised clinical writes corrupt the record.
- **Enterprise fix:** A single guard (or route-level policy) that resolves any `:id` / `:serviceUserId` parameter to the person and enforces the caller's location scope before any handler runs, for every HTTP method; an automated test that enumerates every route with a person id and asserts out-of-scope callers get 404; audit of out-of-scope attempts.
- **Acceptance criteria:**
  - [ ] Every endpoint that takes a service user id returns 404 to a caller whose scope excludes that person, for GET, POST, PATCH and DELETE.
  - [ ] A test fails the build when a new person-scoped route lacks the guard.
- **Related:** QM-SEC (branch scope in the quality module), JRY-72
- **Verified:** observed via the admin API as a branch-scoped manager; code read
- **Status on updated code (merge 83000607, 6 Dec 2026):** **Partly fixed** — As `om.greenwich` I re-ran every GET under `/service-users/:id/**` (127 person-scoped GET routes taken from the route map) against Doris Clarke. 122 now return 404 "Service user not found", including address, contacts, observations, initial assessment(s), medications, medication events, allergies, documents and dom-care; before the update 26 returned 200. Writes are blocked too: on my own Merton person `033b9f24…`, `om.greenwich` and `rm.greenwich` got 404 for POST allergies, POST contacts, PATCH address, PUT flash-message, POST communication-notes, POST observations and PATCH the person. The commits that fixed this are `ad4e3568` (RecordScopeGuard on every `service-users/:id/**` controller), `a79f2d52` and `e95be5d5`. **What still fails:** routes that take a person id outside `/service-users` are not guarded. `GET /service-user-hours/timebank/<Doris>` returns 200 with her name, SU number, branch "Merton - Merton", weekly hours and the full week-by-week ledger. `…/timebank/<Doris>/balance` and `…/over-care?weekStart=` also return 200, and on my Merton person `rm.greenwich` gets 200 too. The new route meta-test (`fb8266da`) covers only `/service-users`, `/crm`, `/referral-mailbox` and `/billing`, so it does not catch these routes. `GET /incidents/service-user/<Doris>/history` returns 200 but with an empty list (the service takes the user), so it leaks nothing.

### Walkthrough notes (6 Dec 2026, round 9)

- **Works as intended:** the carer app is correctly scoped. Amina got 403 "You are not allocated to this visit" on six endpoints of Chloe's visit and 403 "Client is not on your round" on eight client endpoints for a person not on her round; Chloe got 403 on a visit she had been unallocated from. Clock-out is gated on the server: completion was refused with "Outstanding medication (0/1)" while a scheduled dose was unresolved, and refused without a check-in ("Actual start and end times are required").
- **Repeat evidence for JRY-78:** recording Metformin again as "G" overwrote the earlier "ZZ" outcome on the same record.
- **Local test data:** test allergy "Walkthrough test cross-branch write" on Doris, added by the Greenwich manager.

### JRY-86 — Make a leaving date end the carer's visits, access and deployability in one place
- **Severity:** High
- **Journey stage:** workforce (leavers)
- **Where:** `PATCH /employees/:id/employment` (`employee-employment.service.ts` ~line 287: ends sign-ins only if the date has passed, otherwise `StaffLeaversAccessJob`); `employees.service.ts` `updateStatus` (cascade only when the status is named exactly "Inactive"); allocation `checkHrStatus` (`allocation-checks.service.ts:641`, reads `EmployeeHRProfile.employeeLifecycleStatus`); statuses available: Active, Inactive only
- **Current behaviour:** I set Liam Walsh's leaving date to 08/12/2026. Afterwards: a leaving record exists for 8 Dec, his status is still **Active**, he has **no HR profile** (so the allocation "has left" block cannot fire), his Care app account is **enabled**, and his **12 visits from 8 Dec onwards stay CONFIRMED**. Allocating him to a visit on 10 Dec was refused only for a time clash and "another run"; no warning mentioned that he will have left. Tester A repeated this with a leaving date in the past: sign-ins ended at once, but 4 future visits stayed allocated, a new 22 Dec allocation was accepted and a "You have been allocated" push went to the leaver. Suspension exists in two places that behave differently: the incident "Suspend carer" action (sets Inactive, frees all future visits) and HR deployment "Red" (blocks new allocations only; see JRY-95).
- **Root cause:** "Has this person left" is held in four places (personal status, employment end date, leaving record, HR lifecycle status) with different consumers; the leaving date drives sign-in removal but not the rota or allocation.
- **Why it matters:** Visits after a carer's last day stay assigned to someone who will not come; leavers can be given new work and are sent visit notifications.
- **Enterprise fix:** One employee lifecycle (active, suspended, notice period, left) with an effective date; entering a leaving or suspension date frees visits from that date (with a cover list for the coordinator), blocks allocation from that date, and schedules access removal; one source that every consumer reads.
- **Acceptance criteria:**
  - [ ] Setting a leaving date unallocates every visit after it and lists them for cover.
  - [ ] Allocation after a leaving date is refused.
  - [ ] Suspension has one behaviour wherever it is started, and frees visits in its window.
- **Related:** JRY-62, JRY-63, JRY-83
- **Verified:** observed via the admin API and DB (Liam Walsh); repeated by tester A via UI (Employment tab), API, DB and log; code read
- **Status on updated code (merge 83000607, 6 Dec 2026):** **Still open** — I created my own carer, Reverify1-Test Kofi `ab455c99…` (Greenwich), and allocated him to visits on 10, 16 and 20 Dec. I then set his leaving date to 18/12/2026 (`PATCH …/employment` 200; a leaving record was created). The 20 Dec allocation stayed `PENDING_CONFIRMATION`, his status stayed Active and his HR lifecycle stayed Pre-employment. A new allocation on 22 Dec (after the leaving date) was accepted (201) with only "Employee has 20 compliance item(s) requiring attention". The API log shows `VISIT_ASSIGN push … "AgentA-Test visit 2026-12-22"` to him at 22:51:27. The lifecycle code was not touched by the update. Behaviour is unchanged.

### JRY-87 — Enforce branch scope on every employee sub-record endpoint, read and write
- **Severity:** Critical
- **Journey stage:** cross-stage (access control, workforce records)
- **Where:** `employees.service.ts:149-152`: only `getById` calls `orgScope.assertEmployeeInScope`. No scope check in the employee sub-record controllers: `employees/:id/employment`, `/personal-details`, `/compliance` (+ checklist and verify), `/emergency-contacts`, `/holidays`, `/reviews`, `/leaving-records`, `/portal-account` (GET/PUT), `/sign-in-access`, `/visits`, `/schedule-impact-preview`, `PATCH /employees/:id/status`, `PATCH /employees/:id`, `DELETE /employees/:id`, `/hr/employees/:employeeId/hr-profile`, `/supervision/employees/:employeeId/summary`. Grep of `assertEmployeeInScope` finds it only in employees `getById`, payroll-scope guard, incidents, ECM, search, surveys and scripts. Contrast `/payroll/employees/:id/*`, which returns 404 (scoped).
- **Current behaviour:** Test employee AgentA-Test Marcus Merton (`ccaf7b38-…`) works in **Merton** (`dbf37b86`). Results by user, all scoped to Greenwich only:
  - **`sa.greenwich` (Staff Allocation):** `GET /employees/E2` → **404**. But `GET …/employment` → 200 (with **National Insurance number QQ123456C**), `…/personal-details` → 200 (**date of birth 1990-01-01, home address, mobile, email**), `…/emergency-contacts`, `…/holidays`, `…/reviews`, `…/leaving-records`, `…/portal-account`, `…/sign-in-access`, `…/visits?month=2026-12` and `…/schedule-impact-preview` → all 200.
  - **`om.greenwich` (Manager):** the same reads, plus `…/compliance`, `…/compliance/checklist` (DBS record and notes), `/hr/employees/E2/hr-profile` and `/supervision/employees/E2/summary` → 200. Payroll profile and leave → 404, which is correct.
  - **`rm.greenwich` (Branch Admin) changed the Merton carer's records:**
    - `PATCH …/personal-details` (address) → 200 "Personal details updated".
    - `PATCH …/employment` (NI number changed to QQ123456D) → 200.
    - `PATCH /employees/E2/status` to **Inactive** → 200 "Employee status updated". This is the cascade that unassigns all future visits and ends sign-ins (`employees.service.ts:401-466`).
    - `PUT …/portal-account {"isEnabled":true}` → 200, which switched on Care app access.
- **Root cause:** Branch scope is checked per handler, not by a guard on every route that takes an employee id. The employee sub-record modules were added without the check. This is the same pattern as JRY-85, here on employee records.
- **Why it matters:**
  - Office staff can read and change another branch's employees' identity, address, NI number, DBS details and access. This is a UK GDPR Article 5(1)(f) / Article 32 risk.
  - A branch admin can deactivate another branch's carer, which silently unassigns that branch's visits (see JRY-92). That is a direct care-delivery risk.
- **Enterprise fix:**
  - A route-level employee-scope guard. It resolves any `:id` / `:employeeId` that names an employee and applies `assertEmployeeInScope` for every HTTP method, before any handler runs.
  - Out-of-scope attempts are audited.
  - A contract test enumerates every employee-id route and asserts that an out-of-scope caller gets 404.
- **Acceptance criteria:**
  - [ ] Every endpoint that takes an employee id returns 404 to a caller whose location scope excludes that employee, for GET, POST, PATCH, PUT and DELETE.
  - [ ] A test fails the build when a new employee-scoped route lacks the guard.
- **Related:** JRY-85 (same gap on person sub-records), SSOT-33
- **Verified:** API (3 seeded office roles), DB (E2 address/NI/status changed), code read. UI not used, because the browser is signed in as Super Admin.
- **Status on updated code (merge 83000607, 6 Dec 2026):** **Partly fixed** — I tested tester A's Merton carer Marcus `ccaf7b38…` as Greenwich-only users. **Now 404:** `…/personal-details`, `…/compliance` (+ checklist, required-types, item), `…/reviews` (+ next-due, history) and `GET /employees/:id`. This comes from `56edd545` (employee rule on documents, compliance, personal-details, skills, certifications and reviews). **Still 200 for `sa.greenwich` and `om.greenwich`:** `…/employment` (returns NI number `QQ123456D`, start date, branch), `…/emergency-contacts`, `…/holidays`, `…/leaving-records`, `…/non-core-activities`, `…/portal-account`, `…/sign-in-access`, `…/visits`, `…/working-patterns`. `om.greenwich` also gets 200 on `/hr/employees/:id/hr-profile`, `/supervision/employees/:id/summary`, `…/open-actions` and `…/supervisor`. **Still accepted for `rm.greenwich` (Branch Admin):** `PATCH …/employment` 200 (DB `updatedAt` 17:50:07), `PATCH /employees/:id/status` 200 "Employee status updated" (I re-applied his current Inactive status), `PUT …/portal-account {"isEnabled":false}` 200, `PUT …/sign-in-access` 200 and `PATCH /employees/:id` 200 "Employee updated". `PATCH …/personal-details` now gets 404.

### JRY-88 — Do not deploy people who have not started or are not cleared: apply start date and HR lifecycle to allocation, the Care app and visit notifications
- **Severity:** High
- **Journey stage:** onboarding → allocation
- **Where:**
  - `allocation-checks.service.ts:167-205` (`checkEmployeeAvailability`) ignores `employment.startDate`.
  - `hr/utils/hr-deployment-allocation.util.ts:8-27` blocks only `LEFT`/`ALUMNI` and Red. `PRE_EMPLOYMENT`, `CLEARED`, `ONBOARDING` and `ACTIVE_PAUSED` pass with no warning.
  - `staff-access.service.ts:641` `blockedReason` checks only a passed end date.
  - Lifecycle is never set by any event (grep: the only writer is recruitment conversion setting `ONBOARDING`, `candidates.service.ts:1202`).
- **Current behaviour:**
  - **Created like the office does:** I created AgentA-Test Nadia Onboard (`3255afcd-…`) with `POST /employees` + `PATCH /employment`, the same calls the Add Employee screen makes. Start date was **14/12/2026**. She had no compliance records, no HR profile and no checks.
  - **What the screens said:** the Employee overview showed "Status: Active". `GET /hr/employees/:id/hr-profile` reported `employeeLifecycleStatus: ACTIVE, deploymentStatus: GREEN` (default with no row).
  - **Allocated before her start date:** `POST /scheduled-jobs/15f598fd…/allocate` for **10 Dec** (four days before her start date) → 201 "Allocation created — confirmation required". The only warning was "Employee has 20 compliance item(s) requiring attention", and the allocation was then confirmed.
  - **Allocated while Pre-employment:** I set the HR lifecycle to **Pre-employment**. Allocating 16 Dec → 201 with the same compliance-only warning. The HR list showed her at the same time as `readinessStatus: RED` with 20 MISSING items (DBS, Right to Work, references…).
  - **Care app:**
    - `PUT /employees/:id/sign-in-access {app:true,password}` → 200, "We've emailed … to say their access is ready".
    - She signed in (201) and `GET /employee-app/schedule?date=2026-12-10` listed the visit with the client name.
    - The API log shows `VISIT_ASSIGN push … "You have been allocated to AgentA-Test visit 2026-12-10"`.
  - **Active (Paused):** `ACTIVE_PAUSED` lifecycle also allocated with no HR warning (20 Dec allocation, 15:24 UTC).
- **Root cause:** "Can this person work yet" is not modelled. The start date is a plain HR field. The lifecycle status is a manual label that no consumer except the "left" check reads. Allocation, app access and notifications each decide separately.
- **Why it matters:**
  - Regulation 19 and Schedule 3 (HSCA 2008 Regulated Activities Regs 2014) require the checks before a person works.
  - A new starter or an uncleared applicant can be rostered, given the client list in the Care app, and sent to a home before their contract starts or their DBS / Right to Work is back.
- **Enterprise fix:**
  - One deployability service drives allocation (all paths), Care app access and visit notifications. Its inputs are:
    - the employment start and end dates;
    - the lifecycle, derived from events (offer accepted → pre-employment, cleared → cleared, start date reached → active, suspension → paused, leaving date → leaving/left);
    - the HR deployment status;
    - statutory compliance.
  - Pre-employment, cleared-not-started and paused are not deployable, and the reason is shown.
- **Acceptance criteria:**
  - [ ] Allocating a visit dated before the employment start date is refused with the reason.
  - [ ] Pre-employment, Onboarding (before start) and Active (Paused) carers cannot be allocated; the employee overview shows the lifecycle, not just "Active".
  - [ ] The Care app shows no client visits to a person who is not deployable on that date.
- **Related:** JRY-67, JRY-86, JMAP-02
- **Verified:** API, DB (`job_allocations` CONFIRMED for 10 Dec), log (VISIT_ASSIGN push), UI (Employee overview "Status: Active"; HR profile page showing "Pre-employment"/"Active (Paused)"), code read.
- **Status on updated code (merge 83000607, 6 Dec 2026):** **Still open** — Kofi has a start date of 14/12/2026 and no checks. Allocating him to the 10 Dec visit was accepted (201 "Allocation created — confirmation required"; the only warning was "Employee has 20 compliance item(s) requiring attention"). After I set the HR lifecycle to `PRE_EMPLOYMENT`, a 16 Dec allocation was also accepted with the same compliance-only warning. The log shows `VISIT_ASSIGN push … 2026-12-10` and `… 2026-12-16` to him. `allocation-checks`, `hr-deployment-allocation.util` and `staff-access` are unchanged since 3 Dec.

### JRY-89 — Judge each compliance requirement on the current record, and supersede old records on renewal
- **Severity:** High
- **Journey stage:** compliance and training expiry
- **Where:** the first matching record is used in three places:
  - `allocation-compliance.util.ts:197-199`: `records.find(row => row.complianceTypeId === typeId)` takes the first matching record from an unordered `findMany` (`allocation-compliance.service.ts:66`).
  - HR readiness (`hr-profile.service.ts:63-70`) does the same.
  - `compliance-expiry-reminders.service.ts:102-115` reminds on every record with an expiry date, superseded or not.
- **Current behaviour:**
  - **Setup:** Nadia's DBS record `c0c3d602` expired 17/12/2026. I added a renewal DBS record `9d14d590` (issued 05/12/2026, expires 05/12/2029) and verified it.
  - **Employment Compliance screen:** shows the renewal: "DBS* Provided … 05/12/2026 05/12/2029", and the overview shows "0 expired · 0 near expiry".
  - **Allocation:** allocating the 20 Dec visit afterwards still warned **"Employee has 1 compliance item(s) requiring attention (DBS (EXPIRED))"**.
  - **HR list:** `GET /hr/employees` showed `readinessStatus: AMBER, issues: ["DBS (EXPIRING_SOON)"]`.
  - **Reminder job:** at 15:20 UTC the `compliance-expiry-reminders` job logged "checked=1 sent=1". It created `ComplianceReminder 7d3e9793` (`EXPIRY_30_DAYS`, **record c0c3d602 — the superseded one**). The reminder went to four managers (rm/om/ops.greenwich, company.admin).
- **Root cause:** Several records can exist per compliance type, with no "current" pointer and no supersede-on-renew. Each consumer picks a record its own way: the UI picks the newest, allocation and HR pick whichever the database returns first, and reminders use all of them.
- **Why it matters:**
  - In BLOCK mode a carer with a renewed DBS is refused work. In WARN mode coordinators learn to ignore "DBS expired" warnings.
  - The reverse is also possible: an older valid record can hide a newer rejected one.
  - Managers get expiry reminders for documents already renewed.
- **Enterprise fix:**
  - One current record per employee and compliance type, enforced by a partial unique index or a `supersededAt` field.
  - Renewal creates a new version and supersedes the old one atomically.
  - One compliance evaluation service, used by allocation, HR readiness, reminders, reports and the UI.
- **Acceptance criteria:**
  - [ ] After a renewal is verified, allocation, HR readiness, reminders and the employee screen all report the renewed record.
  - [ ] No reminder is sent for a superseded record.
  - [ ] A carer has at most one current record per compliance type.
- **Related:** JRY-43
- **Verified:** UI (Employment Compliance and Overview), API (allocate, HR list), DB (`compliance_reminders` row for `c0c3d602`), log (15:20 job line), code read.
- **Status on updated code (merge 83000607, 6 Dec 2026):** **Still open** — For Kofi I created and verified DBS `01aae515` (expires 17/12/2026), then a renewal `80eb0f3b` (05/12/2026 to 05/12/2029, VALID). In the UI the Employment Compliance tab shows only the renewal ("DBS* Provided … 05/12/2026 05/12/2029"). But `GET /hr/employees?search=Reverify1` reports `"DBS (EXPIRING_SOON)"`, and both rows stay current in the DB (no supersede). Allocation still uses `records.find(...)` on the first row returned (`allocation-compliance.util.ts:200`, unchanged). At 18:20 UTC the reminder job logged "Compliance expiry reminders: checked=1 sent=1". It created `ComplianceReminder c8da9880` (`EXPIRY_30_DAYS`) for the **superseded** record `01aae515` and sent four managers "DBS expiring — Reverify1-Test Kofi Leaver … expires in 11 days (17 Dec 2026). Upload the renewed document…", although the renewal had been verified 28 minutes earlier.

### JRY-90 — Require evidence and a second person before a compliance check counts as valid
- **Severity:** High
- **Journey stage:** onboarding (compliance)
- **Where:** `PATCH /employees/:id/compliance/:complianceId/verify` (`employee-compliance.service.ts` ~line 440: no document or segregation check). `compliance-status.calculator.ts:61-66`: `verifiedAt` makes a record VALID before the `requiresDocument` check.
- **Current behaviour:**
  - As Super Admin I created and then verified **20 mandatory items** for Nadia in one minute, with no files. They included DBS, Right to Work, Reference 1 and 2, ID passport and Safeguarding.
  - Every one became `VALID`. The screen shows "Provided" next to "No document uploaded" for each row.
  - Right to Work was accepted with **no expiry date and no check type** (no share code, no list A/B).
  - The same user created and verified each record.
- **Root cause:** Verification is a single status flag. It is not tied to evidence, to the check method, or to a different verifier.
- **Why it matters:**
  - Regulation 19 / Schedule 3 needs evidence of each check.
  - The Home Office right-to-work code needs a dated copy and a follow-up date for time-limited permission.
  - Without them, a CQC inspection or a civil-penalty defence cannot be supported. A single user can mark a carer fully compliant with nothing on file.
- **Enterprise fix:**
  - A compliance type defines the required evidence (document, check method, reference number, expiry rules).
  - Verify is refused until that evidence is attached.
  - Maker-checker: the verifier cannot be the person who entered the record.
  - Right to Work captures the check type and a follow-up date for time-limited permission.
- **Acceptance criteria:**
  - [ ] Verifying an item whose type requires a document, with no document attached, is refused.
  - [ ] The user who created or uploaded a record cannot verify it.
  - [ ] A time-limited Right to Work cannot be saved without a follow-up date.
- **Related:** JRY-67
- **Verified:** UI (Employment Compliance table), API, DB, code read.
- **Status on updated code (merge 83000607, 6 Dec 2026):** **Still open** — Super Admin created and verified Kofi's DBS records and a Right to Work record (`63150c38`) with **no document, no expiry and no check type**. All were accepted, and the DB shows `createdById = verifiedById` with `_count.documents = 0`, `status VALID`. The UI shows "Right to Work* Provided … No document uploaded". `compliance-status.calculator.ts` is unchanged.

### JRY-91 — Chase overdue supervisions and appraisals for existing staff, and report what the reminder job skipped
- **Severity:** High
- **Journey stage:** supervision and appraisals
- **Where:**
  - `supervision-reminders.service.ts:99-106`: anything due before `employee.createdAt` is counted as `beforeAdded` and never sent.
  - Summary log line `:126-129` omits `beforeAdded`.
  - `review-dues.ts`: the next due date is computed from the start date until a review is recorded.
- **Current behaviour:**
  - **What the UI shows:** `/employee/review-status` shows "Overdue **61**". All seven seeded Greenwich staff (Amina Yusuf, Liam Walsh, Chloe Mensah, …) are overdue for Supervision (due 30/06/2024), Spot Check, Probation Review and Annual Appraisal (due 01/04/2025), "from schedule, nothing recorded yet".
  - **What the reminder job did:** it ran at 18:10, 19:10 and 20:10 PKT and logged "checked=56 sent=0 already=0 booked=0 none=0 failed=0", then "checked=64 …" after my carer was added. `SupervisionReminderLog` has **0 rows**.
  - Every overdue item was dropped as `beforeAdded`, because the staff were added to CareFlow on 5 Dec with 2024 start dates. The log line does not say so.
  - These items will never be reminded or escalated: the due date stays in the past until someone records a session.
- **Root cause:** To avoid "overdue by 1,700 days" noise after migration, the job treats every past-due item for migrated staff as history. It does not ask the office to record or set the last-done date once. The summary also hides the skip count.
- **Why it matters:**
  - Regulation 18 (staffing) requires supervision and appraisal. CQC expects them to be tracked.
  - The dashboard says 61 are overdue, but nobody is told, so they stay overdue.
- **Enterprise fix:**
  - At onboarding or migration, require a "last done" date per review type, or a deliberate baseline. Until it is entered, raise one "baseline needed" task per carer to the supervisor or branch manager.
  - After that, overdue reminders and escalation apply normally.
  - The job summary reports `beforeAdded` and the baseline-needed count.
- **Acceptance criteria:**
  - [ ] A carer whose supervision is overdue and was never recorded generates either a baseline task or an overdue reminder, never nothing.
  - [ ] The reminder job's log and run record include the number skipped and why.
- **Related:** (none found in JRY/SSOT/JMAP)
- **Verified:** UI (Review status page), API (`/employee-reviews/overview`), DB (`supervision_reminder_logs` = 0), log (three job lines), code read.
- **Status on updated code (merge 83000607, 6 Dec 2026):** **Still open** — `/employee-reviews/overview` still lists the seeded Greenwich staff as OVERDUE from 2024. The 18:10 UTC run logged `Supervision reminders (2026-12-06 Europe/London): checked=80 sent=3 already=0 booked=0 none=0 failed=0`, still with no `beforeAdded` count. The 3 sends were all DUE_IN_7 reminders for Owen AgentE-Test, a new starter (dues 08/12/2026). None of the overdue migrated staff got one: `supervision_reminder_logs` holds only those 3 rows. `supervision-reminders.service.ts:100` still skips them as `beforeAdded`.

### JRY-92 — Make deactivating a carer a confirmed action with a reason, an impact preview and a cover list
- **Severity:** High
- **Journey stage:** leavers / inactivation
- **Where:**
  - Staff list switch, `careflow-admin/src/features/employees/pages/EmployeePage.tsx:653-672` (`handleStatusToggle`): one click, no dialog, and `scheduleImpact` in the response is ignored.
  - `employees.service.ts:401-466` (`updateStatus`).
  - Two status fields: `Employee.isActive` and `EmployeePersonalDetail.statusId`.
- **Current behaviour:**
  - **Switching off:** in my tab, on `/employee/staff-list`, I clicked the switch "Set AgentA-Test Nadia Onboard to inactive".
    - One `PATCH /api/employees/3255…/status → 200`.
    - No dialog, no toast, no reason asked.
    - In the DB all **5 future allocations** (10, 16, 18, 20, 22 Dec) became `UNALLOCATED`, "Employee status set to inactive".
    - The API log shows no unassign notification to the carer or a coordinator, and nothing on screen listed the visits now needing cover.
    - `Employee.isActive` stayed `true` while `statusId` became Inactive.
  - **Switching back on:** one click → Active again. This was allowed although her **end date (05/12/2026) had passed**. Nothing was restored or offered, and Care app access stayed off.
  - **Other screens:** the staff list never showed that she had left.
- **Root cause:**
  - Inactivation is a lookup value change with a hidden side-effect in the service.
  - The UI treats it as a cosmetic toggle.
  - There is no reason, preview, cover workflow or lifecycle rule, and two "active" flags disagree.
- **Why it matters:**
  - One misclick on a list empties a carer's rota with no record of which visits need cover. Those visits become missed visits.
  - Reactivating a leaver makes them allocatable again (see JRY-86).
- **Enterprise fix:**
  - Status changes go through the lifecycle service (JRY-88), with:
    - a confirmation dialog;
    - a required reason;
    - a preview of affected visits (`schedule-impact-preview` already exists);
    - a "needs cover" list and a coordinator notification on save;
    - an audit record.
  - Reactivation is refused while the employment end date has passed.
  - `Employee.isActive` is derived from the status, or removed.
- **Acceptance criteria:**
  - [ ] Changing a carer to inactive shows the affected visits and needs a reason before saving.
  - [ ] After saving, the freed visits appear as needing cover and the coordinator is notified.
  - [ ] A carer whose end date has passed cannot be set to Active.
- **Related:** JRY-86, JRY-62
- **Verified:** UI (staff list switch, no dialog or toast), network (PATCH /status 200 ×2), DB (allocations, statusId, isActive), log (no unassign notification), code read.
- **Status on updated code (merge 83000607, 6 Dec 2026):** **Still open** — In `tab-8` on `/employee/staff-list?search=Reverify1` I clicked "Set Reverify1-Test Kofi Leaver to inactive". One `PATCH /api/employees/ab455c99…/status → 200` was sent. There was no dialog, no reason field, no toast and no list of affected visits; the row just showed "Inactive". In the DB his allocations became `UNALLOCATED` "Employee status set to inactive", `Employee.isActive` stayed `true`, and the log showed no unassign notification. Earlier, via the API, his status could be set back to Active while his end date (05/12/2026) had passed. `EmployeePage.tsx` `handleStatusToggle` is unchanged.

### JRY-93 — Retire the legacy Care app endpoint that re-enables access for leavers and inactive or suspended carers
- **Severity:** High
- **Journey stage:** leavers / access
- **Where:** `PUT /employees/:id/portal-account` (`employees.controller.ts:107-116` → `employee-portal-accounts.service.ts:251` `upsertAdmin`). It does no check for leaving date, status or suspension. Compare `PUT /employees/:id/sign-in-access` (`staff-access.service.ts:168-171`, `blockedReason`). The admin UI no longer calls the legacy endpoint (grep finds no `employees/…/portal-account` caller), but it is still live under `employees.update`.
- **Current behaviour:**
  - **Before:** Nadia's end date 05/12/2026 had passed and access had been ended (login → 403 "Your app access is blocked").
  - **Correct endpoint:** `PUT …/sign-in-access {"app":true}` → "No changes", `blockedReason: "… has left (end date passed)"`.
  - **Legacy endpoint:** `PUT …/portal-account {"isEnabled":true}` → 200, `isEnabled: true`.
  - **Result:** the leaver then signed in (`POST /employee-app/auth/login` → 201) and `GET /employee-app/schedule?date=2026-12-20` returned her visit with the client's name.
  - **Wider exposure:** the same endpoint enabled the Care app for the Merton carer immediately after he was set Inactive (JRY-87). The hourly `StaffLeaversAccessJob` only switches access off again at the next :15 run, and only for end-date leavers, not for inactive or suspended carers.
- **Root cause:** Two endpoints manage the same credential with different rules. The older one was never removed when the access rules moved to `staff-access`.
- **Why it matters:** A person who has left or is suspended can regain access to client names, addresses and visit details. This is a UK GDPR risk and a safeguarding risk where the suspension is for alleged harm.
- **Enterprise fix:** Remove the legacy write endpoint, or route it through `StaffAccessService.setAccess` so that one rule set (leaving date, status, suspension, approval) applies to every way of enabling a credential. Add a test that every credential-enabling path refuses blocked staff.
- **Acceptance criteria:**
  - [ ] No API call can enable Care app access for a carer whose end date has passed, who is inactive, or who is under an active suspension.
  - [ ] There is one endpoint for managing employee sign-in access.
- **Related:** SSOT-33, JRY-86
- **Verified:** API (both endpoints, carer app login and schedule), DB (`employee_portal_accounts.isEnabled`), code read. No UI path exists for the legacy endpoint.
- **Status on updated code (merge 83000607, 6 Dec 2026):** **Still open** — I set Kofi's end date to 05/12/2026 (passed). `PUT …/sign-in-access {"app":true}` was refused: 400 "Reverify1-Test Kofi has left (end date passed), so sign-in access can't be switched on." Before the update this returned a 200 "No changes", so the correct endpoint is now a clearer refusal. But the legacy `PUT /employees/:id/portal-account {"isEnabled":true}` still returned 200 `isEnabled: true`, and the DB `employee_portal_accounts.isEnabled = true`. I switched it off again afterwards. I did not re-test a Care app login, because I hold no password for this account.

### JRY-94 — Make the recruitment and compliance settings do what they say, or remove them
- **Severity:** Medium
- **Journey stage:** onboarding (Settings)
- **Where:** Settings → General Settings → Employee Settings (`GeneralSettingsEmployeePanel.tsx`): "Compliance Required By" (Role/Work Area vs Citizenship), "Compliance Approval Required For New Employee" (Manager vs HR), "Mandate compliance for new employees", "Default Carer Status", "Send email when Employee is active". In the API, `complianceRequiredBy`, `complianceApprovalForNewEmployee`, `mandateComplianceForNewEmployees`, `defaultCarerStatus` and `sendEmailWhenEmployeeActive` are referenced only in the settings DTO and service (grep of `careflow-api/src`).
- **Current behaviour:**
  - The screen shows all five controls (read in my tab; not changed). Current values: Role/Work Area, Manager Approval Required, Mandate = NO, Default Carer Status = Active.
  - No part of the product reads them:
    - New employees are created with whatever status the form sends.
    - Requirements are matched by role and work area regardless of the setting.
    - Compliance approval is a single verify action by anyone holding `employees.compliance.verify` (JRY-90): no manager-vs-HR routing.
    - Nothing mandates compliance at creation.
- **Root cause:** The settings were added to the screen and schema without consumers.
- **Why it matters:** Managers set what they think is the approval or mandate policy and the product silently ignores it. This creates false assurance about pre-employment controls.
- **Enterprise fix:** Implement each setting in the onboarding workflow:
  - approval routing to the named role;
  - a "mandate compliance" gate on activation;
  - citizenship-based requirement matching;
  - a default status on creation;
  - the activation email.
  Or remove the controls. Add a settings contract test that fails when a persisted setting has no consumer.
- **Acceptance criteria:**
  - [ ] Each employee setting on the screen has a documented, tested effect, or is removed.
  - [ ] With "HR Approval Required", a compliance item verified by a non-HR user stays pending.
- **Related:** JRY-67
- **Verified:** UI (settings screen read), DB (`organisation_general_settings` values), code read (grep).
- **Status on updated code (merge 83000607, 6 Dec 2026):** **Still open** — Code read and live behaviour. `complianceRequiredBy`, `complianceApprovalForNewEmployee`, `mandateComplianceForNewEmployees`, `defaultCarerStatus` and `sendEmailWhenEmployeeActive` are still referenced only in the settings DTO and service. Live: Kofi was created with the status the request sent, and a single Super Admin both entered and verified his compliance items, whatever the "Manager Approval Required" setting says. I did not change the settings (org-wide).

### JRY-95 — Make HR deployment and lifecycle status act on existing visits and access, and derive them from events
- **Severity:** High
- **Journey stage:** suspension / leavers
- **Where:** `hr-profile.service.ts` `updateProfile` (no schedule impact, no `endStaffSignIns`). `allocation-checks.service.ts:641` `checkHrStatus` (new allocations only). The HR profile page text: "Red · Not deployable. Must not be put on visits (for example an expired DBS, a suspension or an investigation)".
- **Current behaviour:**
  - **Red blocks new visits only:** with Nadia already allocated to the 20 Dec visit, I set HR deployment to **Red**. A new allocation (22 Dec) was hard-blocked: "HR status is Red (not deployable): HR must change it before visits are given". This is correct. But the **existing 20 Dec allocation stayed `PENDING_CONFIRMATION` / job `ALLOCATED`**, and nothing ended app access.
  - **Paused is not a stop:** "Active (Paused)" changed nothing.
  - **Lifecycle never follows events:**
    - After her leaving date passed, the lifecycle stayed **Pre-employment**.
    - After she was set Inactive it was unchanged.
    - After `DELETE /employees/:id` (15:25 UTC) the HR profile row stays `ACTIVE_PAUSED / RED`, `deletedAt null`.
  - **Correction to the JRY-86 draft:** a suspension mechanism does exist, in two places:
    - incident "Suspend carer" (`incidents.service.ts:3456-3487`, sets the employee Inactive and unassigns all future visits);
    - HR deployment Red (blocks new allocations only).
    They behave differently. Lifting an incident suspension sets the carer Active again (`:3830-3847`) even if they have left meanwhile, and does not restore Care app access (code read).
- **Root cause:** Deployability is spread over HR lifecycle, HR deployment, personal status, employment end date and incident suspensions. Each is changed by hand and each consumer reads a different one.
- **Why it matters:**
  - A carer HR marks "not deployable" (for example, under investigation) still goes to every visit already on their rota.
  - The HR record misstates who works for the organisation (deleted and left staff appear as current), which affects CQC workforce returns and the Skills for Care ASC-WDS submission.
- **Enterprise fix:**
  - One effective-dated employee lifecycle (see JRY-88, JRY-86).
  - Setting Red or a suspension previews and frees visits in its window, notifies the coordinator, and suspends app access.
  - Leaving and deletion move the lifecycle to Leaving/Left.
  - Lifting a suspension restores only what the suspension removed, and never for a leaver.
- **Acceptance criteria:**
  - [ ] Setting HR deployment to Red (or suspending) shows the carer's future visits, frees them on save and ends Care app access.
  - [ ] Passing the leaving date, or deleting the employee, sets the HR lifecycle to Left.
  - [ ] Lifting a suspension never reactivates a carer whose end date has passed.
- **Related:** JRY-86, JRY-62
- **Verified:** UI (HR profile page: status chips "Active (Paused)", "Red" and the deployment text), API, DB, code read.
- **Status on updated code (merge 83000607, 6 Dec 2026):** **Still open** — Kofi had four live allocations. I set his HR deployment to **RED**: a new 18 Dec allocation was hard-blocked (400 "HR status is Red (not deployable)…"), but all four existing allocations stayed `PENDING_CONFIRMATION`. The lifecycle stayed `PRE_EMPLOYMENT` after the leaving date passed and after he was set Inactive. `hr-profile.service.ts` is unchanged.

### JRY-96 — Re-check already-allocated visits when a check expires, and name them in the expiry reminder
- **Severity:** Medium
- **Journey stage:** compliance and training expiry
- **Where:** compliance is evaluated only at allocation time (`allocation-checks.service.ts` `checkCompliance`). `compliance-expiry-reminders.service.ts:153-233` sends text only.
- **Current behaviour:**
  - **Allocation is checked at the visit date:** DBS record `c0c3d602` expires 17/12/2026. Allocation correctly judged on the visit date: the 16 Dec visit allocated with no DBS warning; the 18 Dec visit warned "DBS (EXPIRED)".
  - **Visits already on the rota are not re-checked:** visits allocated before the problem was known (16/18/20 Dec) stay allocated, and no job re-evaluates them.
  - **The reminder does not help:** the 15:20 reminder to managers says the DBS "expires in 11 days" and links to the compliance tab. It does not list the 18 and 20 Dec visits that fall after the expiry.
- **Root cause:** Compliance is a point-in-time check at allocation. Expiry is a notification, not a scheduling event.
- **Why it matters:** A carer can be sent on a visit after their DBS or mandatory training has lapsed, because the rota was built before the lapse.
- **Enterprise fix:**
  - A daily rota-compliance sweep: for each allocated future visit, evaluate compliance at the visit date. Flag or (in BLOCK mode) free visits after a statutory item's expiry.
  - The expiry reminder lists the affected visits with a link to cover them.
- **Acceptance criteria:**
  - [ ] Visits allocated after a carer's statutory check expires are flagged on the rota and listed in the expiry reminder.
  - [ ] In BLOCK mode they are freed for cover ahead of the expiry date.
- **Related:** JRY-67, JRY-43
- **Verified:** API (allocate on 16/18 Dec), DB (`compliance_reminders`), log (15:20 job), code read.
- **Status on updated code (merge 83000607, 6 Dec 2026):** **Still open** — I allocated Kofi to the 18 and 20 Dec visits. Both are after his old DBS expiry of 17 Dec, and his renewed DBS exists. Both allocations were accepted, and no job re-checks them (no change to `allocation-checks` / `compliance-expiry-reminders`). The 18:20 UTC expiry reminder (`COMPLIANCE_EXPIRING`, "expires in 11 days (17 Dec 2026). Upload the renewed document…") lists neither visit, though both fall after that expiry date.

### JRY-97 — Keep training in one record and judge learning expiry on the visit date
- **Severity:** Medium
- **Journey stage:** compliance and training expiry
- **Where:**
  - `allocation-compliance.service.ts:85-90` and `allocation-compliance.util.ts:220-229`: learning is read from `LearningComplianceSnapshot.complianceStatus`, a status stored at the last recalculation. The `today` (visit date) parameter is not applied to it.
  - Training is held twice: as `EmployeeCompliance` types (Manual Handling, Safeguarding Adults, Medication Training, Care Certificate, all `blocksAllocation`) and as learning assignments and certificates. Nothing links them (grep: `learning/` never writes `employeeCompliance`).
  - Setting `includeLearningInAllocationBlock` = false (read only).
- **Current behaviour:**
  - I recorded Manual Handling, Safeguarding and Medication Training as verified compliance items with no course in Learning. They count as VALID for allocation.
  - With the learning setting off, a lapsed course certificate in Learning has no effect.
  - With it on, a certificate expiring between today and the visit date would still read as its stored status until the 02:30 UTC maintenance job recalculates it (code read).
- **Root cause:** Learning and HR compliance were built as separate systems with no single training record.
- **Why it matters:** Mandatory training can look valid in one screen and lapsed in another. Allocation may use the wrong one, which is a Regulation 18 risk.
- **Enterprise fix:**
  - One training record per competency, fed by Learning completions and external certificates.
  - Compliance types reference it rather than duplicating it.
  - Allocation evaluates its expiry at the visit date.
- **Acceptance criteria:**
  - [ ] A course certificate expiring before a visit date produces the same result in allocation as an expired compliance record.
  - [ ] Manual Handling (and similar) has one source of truth.
- **Related:** SSOT-34, JRY-43
- **Verified:** code read, DB (settings), API (allocation behaviour with compliance-only training).
- **Status on updated code (merge 83000607, 6 Dec 2026):** **Still open** — Code read, as in the original. `allocation-compliance.util.ts:220-229` and `allocation-compliance.service.ts:140` still read the stored `LearningComplianceSnapshot.complianceStatus` without the visit date. Learning and `EmployeeCompliance` remain separate. The files are unchanged since 3 Dec.

### JRY-98 — Do not create records when a screen is opened, and count only required items as required
- **Severity:** Low
- **Journey stage:** onboarding (compliance UI)
- **Where:** Employee → Employment Compliance tab triggers `POST /api/employees/:id/compliance/ensure-checklist` on view. The Overview compliance tile.
- **Current behaviour:**
  - **Opening the tab writes data:** opening the tab in my tab sent `POST …/ensure-checklist → 201`. That created **11 new `EmployeeCompliance` rows** with status `MISSING`, for optional types (Biometric card, Covid, Flu, Driving licence…).
  - **Overview counts are wrong:** the Overview then showed "20 provided of **31 required**, 11 missing or pending". Only 20 are mandatory; the rest are marked optional (`isMandatory=false`).
- **Root cause:** The checklist is materialised as data from a read screen, and the overview counts every checklist row as required.
- **Why it matters:** Every visit to the tab can create rows, and managers see carers as non-compliant because of optional items.
- **Enterprise fix:** Derive the checklist (requirements left-joined to current records) without writing. Count required and optional items separately.
- **Acceptance criteria:**
  - [ ] Viewing the compliance tab never creates records.
  - [ ] The overview counts mandatory items only as "required".
- **Related:** JRY-43
- **Verified:** UI, network (ensure-checklist 201), DB (11 rows created 15:12 UTC).
- **Status on updated code (merge 83000607, 6 Dec 2026):** **Still open** — In `tab-8`, opening Kofi's Employment Compliance tab sent `POST /api/employees/ab455c99…/compliance/ensure-checklist` (network log). Via the API, the same call created **29** placeholder rows (`"Created 29 compliance placeholder(s)"`), taking his rows from 3 to 32, of which only 21 belong to mandatory requirements. The Overview tile then showed "2 provided of **31 required**, 29 missing or pending".

### JRY-99 — Scope and make atomic the hire step from candidate to employee
- **Severity:** Medium
- **Journey stage:** recruitment → onboarding
- **Where:** `hr/recruitment/candidates/candidates.service.ts:1139-1232` (`CandidateConversionService.convert`).
- **Current behaviour (code read):**
  - **No branch scope:** every other candidate action uses `loadScoped` (recruitment scope by vacancy/branch). `convert` loads the candidate with `findFirst({ id })` and no scope, so a user with `hr.candidates.convert` in one branch can hire another branch's candidate by id.
  - **Not atomic:** conversion runs six separate operations outside one transaction: create employee, personal details, employment, HR profile, candidate update, check transfer. If one fails, a half-created employee remains and the candidate is not marked converted, so retrying creates a duplicate.
  - **Not all checks carry over:** checks that cannot be copied are only reported back (`checksNotCopied`). The new employee then has missing compliance items although the candidate was cleared.
- **Root cause:** Orchestration was written as a sequence of service calls, without a transaction or the scope helper the rest of the module uses.
- **Why it matters:** Cross-branch hiring bypasses branch approvals, and partial conversions leave orphan staff records.
- **Enterprise fix:** One transactional `hire` command with the recruitment scope check, idempotency on the candidate, and a hard stop if any cleared check cannot be carried over.
- **Acceptance criteria:**
  - [ ] Converting an out-of-scope candidate returns 404.
  - [ ] A failure at any step leaves no employee record and the candidate unconverted.
- **Related:** JMAP-05, JMAP-06 (same pattern on service users)
- **Verified:** code read only. The full ATS flow was not run, for lack of time.
- **Status on updated code (merge 83000607, 6 Dec 2026):** **Still open** — Code read only, as in the original. `CandidateConversionService.convert` (`candidates.service.ts:1139-1144`) still loads the candidate with `findFirst({ id, deletedAt: null })` and no recruitment scope. Employee, personal details, employment and HR profile are still created by separate service calls; only the candidate update and stage history run in one `$transaction`. The controller (`candidates.controller.ts:213`) has no scope decorator. The only change in the update is UUID file names for CVs.

---

### JRY-100 — Freeze a visit's billing once it is on an approved or locked invoice run, and never lock a visit whose invoice approval was withdrawn
- **Severity:** Critical
- **Journey stage:** billing — invoice approve/lock, change after invoicing
- **Where:** `PATCH /billing/visit-reconciliations/:id`, `POST …/:id/reject`, `POST …/:id/evaluate`; `invoice-runs.service.ts:2776-2840` (`lock`); `visit-reconciliations.service.ts:1673-1678` (only status `LOCKED` blocks edits, and nothing ever sets it)
- **Current behaviour:**
  - Run INV-1002 (7d68f343…) approved in the UI at 15:15:10 with VIS-L06-20261206-0013 at £25.20 (council £19.20 + family £6.00).
  - After approval, I changed that visit's billable end time (`approvedBillEnd` 18:09, 200 OK) and rejected it for invoicing (`scope: INVOICE`, 201). DB: `status REJECTED_FOR_INVOICE`, `billableMinutes 180`, `billableAmount 25.2`.
  - I then locked the run in the UI (15:15:34). DB: the rejected visit now has `includedInInvoiceRunId = 7d68f343…`, and the locked invoice still bills it £25.20 for "150" minutes.
  - After lock, on VIS-…-0014 (invoiced at £24.00, 0 min): `PATCH` times → 200 "Payable time changed… Carer pay is now £15.25", reject BOTH → 201, evaluate → 201. DB: `billableMinutes 60`, `billableAmount 25.2`, `status APPROVED_FOR_PAY` (invoice side rejected) — while the locked invoice line still says £24.00 and 0 min.
  - The dedicated amount endpoint is guarded ("This visit's charge is already on an approved invoice run INV-1002 … cannot be changed here"; after lock "Visit is already included in an invoice run"), so the protection exists on one route only.
  - Reconciliation status is never moved to `LOCKED` on invoice lock; the only edit guard checks that status.
- **Root cause:** The invoice lock is recorded as a pointer (`includedInInvoiceRunId`) set at lock time without re-checking eligibility; edit, reject and re-evaluate paths check only `status === LOCKED`, which no code sets; the guard lives in `setBillableAmount` alone.
- **Why it matters:** The issued invoice and the underlying visit record disagree; finance cannot prove what was billed; a visit rejected for billing is still charged to a council and a family (Care Act charging, commissioner audit, consumer law for the private payer).
- **Enterprise fix:** One billing-state machine per visit: on run approval the visit's billable side becomes `ON_RUN` (read-only); lock makes it `INVOICED`; all edit/reject/evaluate paths go through one guard; lock re-validates every line against current eligibility in the same transaction and refuses (listing visits) if any changed; post-invoice changes only through credit/re-bill (JRY-101).
- **Acceptance criteria:**
  - [ ] After a run is approved, any change to a visit's billable times, amount or invoice decision is refused with the run number, on every endpoint.
  - [ ] Lock fails if any line's visit is no longer approved for invoicing or its amount differs from the line.
  - [ ] After lock, the visit's billable fields can be changed only by a credit note or re-bill document.
- **Related:** SSOT-17, JMAP-28, JRY-69
- **Verified:** UI (approve, lock, record as sent on INV-1002), network (201/200 responses), DB (`VisitReconciliation`, `InvoiceRunLine`), code read
- **Status on updated code (merge 83000607, 6 Dec 2026):** **Partly fixed** — On my new run INV-1003 (`9aa37d44`), once it was approved, these were refused with 409 "charge is on invoice INV-1003 … approved, so it can no longer be changed": PATCH of the bill window, reject INVOICE and the manual amount. - Evaluate and forced recalculate kept £12.67. Reject BOTH kept the charge (status APPROVED_FOR_INVOICE). - After Lock the same 409s apply. A direct DB update is refused by the trigger: `CHARGE_LOCKED: … its charge cannot change`. - **Still fails:** INV-1002's visits were approved by the old code after the backfill migration ran (14:42), so they have `includedInInvoiceRunId` set but no `chargeLockedByInvoiceRunId`. `PATCH` of tester B's VIS-…-0014 bill window on PAID INV-1002 still returned 200 (I restored it). - Fix commit: 0815bcee. The guard trusts only the lock column; re-run the backfill, or also guard on `includedInInvoiceRunId`.

### JRY-101 — Provide a credit note and re-bill path for a wrong locked or sent invoice
- **Severity:** High
- **Journey stage:** billing — correction after lock/send
- **Where:** `invoice-runs.controller.ts` (no credit, void, unlock or single-run delete route; only `DELETE /billing/invoice-runs` = delete all, gated as test reset by `assertFinancialResetEnvironment`); schema has no credit-note model (`grep -i creditNote` → none; only timebank "negative = credit")
- **Current behaviour:** INV-1002 is wrong in two ways (a rejected visit billed; a visit whose amount later changed). There is no supported way to correct it: no credit note, no void/re-issue, no unlock. The API error text tells the user to "unlock or remove it", but no such action exists. The UI run page offers Download CSV, Excel, Resend invoices only.
- **Root cause:** Invoices are modelled as run views, not as issued documents with a correction lifecycle (SSOT-17).
- **Why it matters:** Over-charged councils and families cannot be refunded or credited on the record; HMRC and audit require corrections by credit note, not edits; staff will be pushed to off-system fixes or the bulk "delete all".
- **Enterprise fix:** `InvoiceDocument` lifecycle (issued → part-credited/credited/void), `CreditNote` documents numbered in their own sequence and linked to the original invoice and lines, a "re-bill corrected visits" action that creates a new invoice for the corrected amounts, payment allocations that can move from invoice to credit/refund; remove the misleading "unlock" wording.
- **Acceptance criteria:**
  - [ ] A finance user can issue a full or partial credit note against a sent invoice, with reason and approver.
  - [ ] The corrected visit can be re-billed on a new invoice; aged debt reflects invoice − credit − payments.
  - [ ] No error message refers to an action that does not exist.
- **Related:** SSOT-17, JRY-47
- **Verified:** UI (run page actions), network (400 messages), code read
- **Status on updated code (merge 83000607, 6 Dec 2026):** **Still open** — There is still no credit-note, void or re-bill model or route (`grep creditNote` finds nothing). The one improvement: the 409 text now says CareAdmin cannot raise credit notes, instead of offering a non-existent "unlock".

### JRY-102 — Issue one invoice per debtor, not one per service user, when a package is split between payers
- **Severity:** High
- **Journey stage:** billing — invoice documents, bill-to
- **Where:** `InvoiceDocument @@unique([invoiceRunId, serviceUserId])` (`schema.prisma` ~11317); `invoice-runs.service.ts:3507-3577` (`syncInvoiceDocuments`), `:3605-3648` (payment terms from one funder)
- **Current behaviour:** Finley AgentB-Test is funded 80% AgentB-Test Borough Council (Net 30) and 20% family top-up (card "Due on receipt"). The run produced one document INV-1002 for £49.20, `paymentTerms "Net 30"`, due 05/01/2027, covering both payers. The UI shows "INV-1002 · 2 funders · Split · £49.20". The council's share (£38.40) and the family's (£10.80) carry the same invoice number; the family debtor is named "Private / Self-Funded" (a shared organisation-wide funder record), with the daughter only as "attention".
- **Root cause:** Document identity is keyed to the person, not to the bill-to party; payer is the funder record, and self-funders share one generic funder.
- **Why it matters:** Two legal debtors cannot receive the same invoice number with different amounts; the family is given 30-day council terms; remittance matching and debt recovery (and any dispute) are per debtor.
- **Enterprise fix:** One `InvoiceDocument` per (run, bill-to party), each with its own number, terms, due date and snapshot; self-funded payers as parties (SSOT-40) rather than one shared "Private / Self-Funded" funder.
- **Acceptance criteria:**
  - [ ] A split-funded person produces one invoice per payer, each with its own number, terms and due date.
  - [ ] A private payer's invoice names the paying person or party, not a generic funder.
- **Related:** SSOT-17, SSOT-40
- **Verified:** UI (run page), DB (`InvoiceDocument`), API (`serviceUserSummaries`), code read
- **Status on updated code (merge 83000607, 6 Dec 2026):** **Still open** — INV-1003 is a single document for 2 payers: council £13.44 and client £7.40, both "Net 30", due 05/01/2027. The UI shows "INV-1003 · 2 funders · Split". The schema still has `@@unique([invoiceRunId, serviceUserId])`.

### JRY-103 — Allocate payments to a payer's invoice, and hold overpayments as credit instead of settling another payer's debt
- **Severity:** High
- **Journey stage:** billing — payments
- **Where:** `PaymentAllocation` links to `invoiceRunId` only (`schema.prisma` ~11447); `POST /billing/payments` (limit = whole run balance); `payments.service.ts`
- **Current behaviour:** UI "Record funder payment": council £20 (ref "AgentB-Test REM-001") → run PART_PAID (no toast). Then council remittance £29.20 (API, same payload as the UI) → accepted because the run balance was £29.20, although the council's own outstanding was £18.40. Result: run and invoice "Paid", balance £0.00 (UI), while the per-funder view still shows family "£10.80 outstanding, UNPAID". `/billing/payments/aged-debt` and `/outstanding-invoices` show nothing for this person, so the family's £10.80 has vanished and the council's £10.80 overpayment is not recorded as credit.
- **Root cause:** Allocation granularity is the run, not the invoice/payer; over-allocation checks the run total only; no unapplied-cash / credit balance.
- **Why it matters:** Debt is silently written off; the council is owed a refund nobody sees; reconciliation with council remittances fails.
- **Enterprise fix:** Allocate to invoice documents (per payer, JRY-102); cap each allocation at that invoice's balance; surplus becomes an unapplied credit on the payer's account, refundable or allocatable with approval.
- **Acceptance criteria:**
  - [ ] A payment from payer A cannot reduce payer B's balance.
  - [ ] Overpayments appear as payer credit and in aged-debt/credit reports.
  - [ ] Invoice status is derived from its own balance.
- **Related:** JRY-102
- **Verified:** UI (record payment dialog, run page), network, DB (`Payment`, `PaymentAllocation`, run status PAID), API (aged debt)
- **Status on updated code (merge 83000607, 6 Dec 2026):** **Still open** — A council remittance of £20.84 was accepted against INV-1003, whose council share was £13.44. - The run went to PAID with £0.00 outstanding, while the "Direct / family" payer shows £7.40 UNPAID. - `aged-debt` and `outstanding-invoices` show nothing for this person. - `PaymentAllocation` still links to `invoiceRunId` only.

### JRY-104 — Require a reason and person approval for manual time or charge changes, audit them, and keep minutes and amount consistent
- **Severity:** High
- **Journey stage:** reconciliation
- **Where:** `PATCH /billing/visit-reconciliations/:id` (`visit-reconciliations.service.ts:1673-1760`: audit only when pay changes; `approvalNotes` optional); `:4460-4466` (`AUTO_VERIFIED` stamped on re-evaluation); UI dialog "Set client / funder charge manually — Notes (optional)"
- **Current behaviour:**
  - VIS-…-0013 (actual 15:09:06–15:09:17, 11 s): I set pay and bill to 15:09–16:09 without a reason → status APPROVED_FOR_BOTH, `approvalSource AUTO_VERIFIED`. The UI says "Approved automatically: the visit had no exceptions".
  - I then changed only the billable end to 17:39: 200, no audit row at all (audit rows exist only for pay changes), `billableMinutes 150` but `billableAmount` stayed £25.20 ("frozen at completion"); the UI shows "Approved time 15:09–17:39 · Hours 1 hrs · £25.20". The invoice line carries 150 minutes for one hour's charge.
  - In the UI I set a manual client charge of £24.00 on VIS-…-0014 with no notes: saved (201), audit `visit_reconciliation_billable_amount_set` with no reason; the visit stays "Approved automatically".
- **Root cause:** Office edits are re-evaluated like device evidence and auto-approved; reasons optional; bill-side changes are outside the audit block; pricing freezes on first approval so later time changes do not re-price.
- **Why it matters:** Anyone with the reconciliation permission can bill a council for unevidenced time with no reason and no trace, and the record says the system verified it (fraud risk, commissioner audit, CQC record accuracy).
- **Enterprise fix:** Manual edits create an `ADJUSTED` state requiring a coded reason and a second-person approval; every pay or bill field change is audited old/new; minutes and amount recomputed together or the edit is refused; approval source "MANUAL_ADJUSTMENT".
- **Acceptance criteria:**
  - [ ] A time or amount edit without a reason is refused.
  - [ ] Every bill-side change writes an audit row with old/new values and reason.
  - [ ] An edited visit is never labelled "approved automatically".
  - [ ] Billable minutes and billable amount always agree with the card.
- **Related:** JRY-46, JRY-69, SSOT-25
- **Verified:** UI (details dialog text, manual charge save), network, DB (`VisitReconciliation`, `AuditLog`), code read
- **Status on updated code (merge 83000607, 6 Dec 2026):** **Still open** — I changed VIS-…-0015's pay and bill window to 18:00–19:00 with no reason (200). - Result: `billableMinutes 60` but `billableAmount £8.17` (a correct price is £25.33). The audit row records only the pay fields. - On VIS-…-0020, a time edit with no reason left it `APPROVED_FOR_BOTH`, `approvalSource AUTO_VERIFIED`. - Later re-evaluation rewrote manager-approved 0015 and 0016 to `AUTO_VERIFIED`.

### JRY-105 — Raise a finance exception for zero-length and out-of-window visits instead of auto-approving them
- **Severity:** High
- **Journey stage:** visit completion → reconciliation
- **Where:** `visit-reconciliation.util.ts:214-231` (`UNDERRUN` only when `actualMinutes > 0`; no window check)
- **Current behaviour:** Liam Walsh checked in to BED (planned 19:00–20:00) at 15:09 and completed at 15:09:17; Afternoon (planned 16:00–17:00) 15:12:20–15:12:42. ECM raised "arrived 231 min early" and "stayed 0 min of a planned 60 min" (notifications and log 20:09:06, 20:09:18, 20:12:43). Reconciliation raised no exception: VIS-…-0014 was auto-approved APPROVED_FOR_BOTH with carer pay `null` and charge `null`; the UI said "Approved for both — the carer is paid and the client / funders are charged" next to "Amount cannot be calculated".
- **Root cause:** Underrun test excludes 0 minutes; no rule compares actual times with the planned window; operations alerts and finance exceptions are independent.
- **Why it matters:** Undelivered or mis-recorded care is auto-approved; carers are silently paid nothing for a visit marked delivered; or the visit is billed after a manual edit (JRY-104).
- **Enterprise fix:** Exceptions for duration below a configurable minimum (including 0), start outside tolerance of the planned window, and unpriceable visits; these block auto-approval; ECM alerts link to the same exception.
- **Acceptance criteria:**
  - [ ] A completed visit under the minimum duration is held with an exception.
  - [ ] A visit started outside the planned tolerance is held.
  - [ ] "Approved for both" is never shown when an amount cannot be calculated.
- **Related:** JRY-40, JRY-51, JMAP-24
- **Verified:** UI, DB, log, notifications table, code read
- **Status on updated code (merge 83000607, 6 Dec 2026):** **Still open** (small change) — A visit with an exactly zero duration (check-in and completion at the same second) now gets a non-blocking UNVERIFIED_TIMES exception. - Two visits started 4.6 h and 5 h before plan and lasting 26 s (VIS-…-0017) and 4 s (VIS-…-0020) were auto-approved APPROVED_FOR_BOTH / AUTO_VERIFIED with `billableAmount null`. This happened although the log has the ECM alerts "arrived 278 min early" and "stayed 0 min". - The UI details dialog still says "Approved for both — the carer is paid and the client / funders are charged" next to "Amount cannot be calculated". - The invoice run silently skips such a visit (0 min, null amount): there is no exception line.

### JRY-106 — Keep pay and invoice decisions separate, so rejecting the charge never removes the carer's pay
- **Severity:** High
- **Journey stage:** reconciliation → carer pay
- **Where:** single `VisitReconciliationStatus` enum; `visit-reconciliations.service.ts:2297-2321` (`reject`)
- **Current behaviour:** VIS-…-0013 was approved for both (carer pay £15.25). Rejecting the invoice side only set `REJECTED_FOR_INVOICE`; the visit then disappeared from Liam's pay: `GET /employee-app/me/salary` and `GET /billing/payroll-runs/employee/:id/earnings` list only VIS-…-0014 (£12.71). Rejecting `scope: BOTH` on 0014 stored `REJECTED_FOR_PAY` while the audit row says `scope BOTH`.
- **Root cause:** One status field encodes two independent decisions; `BOTH` maps to `REJECTED_FOR_PAY`.
- **Why it matters:** Carers lose pay for work done when finance disputes the charge (wage law, NMW); audit says something different from the stored state.
- **Enterprise fix:** Separate `payDecision` and `billDecision` (each pending/approved/rejected/settled) with their own approver and reason; derive list status from both.
- **Acceptance criteria:**
  - [ ] Rejecting the charge leaves approved pay intact and visible to the carer.
  - [ ] Rejecting both stores both rejections, and the audit matches.
- **Related:** JRY-69
- **Verified:** API (carer app, earnings), DB, audit log, code read
- **Status on updated code (merge 83000607, 6 Dec 2026):** **Still open** — Rejecting INVOICE on approved VIS-…-0020 (pay £7.63) set REJECTED_FOR_INVOICE, and the visit disappeared from Liam's `/employee-app/me/salary` and payroll earnings. - Reject BOTH on 0017 stored REJECTED_FOR_PAY. - New evidence 1: a funding change (no funding on the day) moved invoiced 0015 from APPROVED_FOR_BOTH to APPROVED_FOR_INVOICE. Pay approval (£15.25) was lost and did not come back when the funding was restored. - New evidence 2: a pay-only manager-override approval was ignored while the funding exception was open (see JRY-69).

### JRY-107 — Refuse pay rates below the legal minimum wage, and run the NMW check before pay is shown as earned
- **Severity:** High
- **Journey stage:** carer pay
- **Where:** active pay cards (DB): `PAY-INT-2026` "Standard hourly" £12.60 and "Real Living Wage uplift" £12.60 (WEEKDAY); `PAY-AGY-2026` £11.50; `PAY-BNK-2026` £12.25; `PAY-COMPLETE-UK-2026` weekday daytime, travel, waiting, shadowing £12.21; `PAY-NGT-2026` sleep-in awake £12.21; NLW constant `pay-compliance.util.ts:39` (`AGE_21_AND_OVER: 12.71` from 1 Apr 2026); UI `/billing/pay-cards/676950a5…/edit` shows 12.6 with no warning
- **Current behaviour:** All are ACTIVE in Dec 2026, below the £12.71 the code itself records. Liam (PAY-INT-2026, worker type Internal) has a weekday base of £12.60; the disruption-pay proposal used `hourlyRate 12.6`. No warning on the card, the reconciliation or the carer app; the period NMW check exists only inside payroll runs, which cannot run locally (JRY-61). "Real Living Wage uplift" at £12.60 is mislabelled.
- **Root cause:** No validation of rates against the NMW table on card save/activation or rate-history change; seeded rates not updated for April 2026.
- **Why it matters:** Underpayment of the legal minimum is an HMRC enforcement and naming matter; carers see earnings that are unlawful.
- **Enterprise fix:** Validate every hourly-equivalent rule (and travel/waiting) against the NMW band in force for the card's effective dates; block activation or require a documented exemption; scheduled check when NMW changes; show the NMW status in pay previews and the carer's earnings.
- **Acceptance criteria:**
  - [ ] An ACTIVE pay card cannot have an hourly rule below the applicable NMW for its effective period.
  - [ ] On 1 April changes, cards that fall below are flagged before the date.
- **Related:** JRY-61
- **Verified:** UI (pay card editor), DB (pay card rules), API (disruption proposal), code read
- **Status on updated code (merge 83000607, 6 Dec 2026):** **Still open** — ACTIVE pay cards below £12.71 remain: PAY-INT-2026 12.6, PAY-AGY-2026 11.5, PAY-BNK-2026 12.25, PAY-COMPLETE-UK-2026 12.21, PAY-NGT-2026 12.21. No commit touched pay-compliance or card validation.

### JRY-108 — Make the "pay employee %" cancellation setting drive carer pay, or remove it
- **Severity:** Medium
- **Journey stage:** late cancellation → carer pay
- **Where:** `organisation-general-settings/dom-care-settings.util.ts:4-35` (`payEmployeePercent`, default 100% under 24 h); not referenced by any pay code (`grep payEmployeePercent` → settings util/DTO/UI only); `POST /billing/visit-disruptions`
- **Current behaviour:** I cancelled "Morning — Finley" (7 Dec 09:00) at 17.8 h notice, reason CLIENT_REQUEST, Charge (API, `PATCH /scheduled-jobs-housekeeping/jobs/154aa462…/cancel`). The settings say pay the carer 100%. Liam's allocation was cancelled, no pay item was created; the visit appears under "undecided cancellations"; recording the event returned "No approved rule covers this event. A person decides what is paid." (`/billing/visit-disruptions/rules` → `[]`).
- **Root cause:** Two configurations for the same policy (Dom Care cancellation rules and visit-disruption pay rules); only the second is read, and it is empty.
- **Why it matters:** Carers are not paid for short-notice cancellations the organisation's policy says they are paid for; settings mislead managers.
- **Enterprise fix:** One cancellation policy object owning both charge and pay outcomes; when a cancellation is recorded, carer pay decisions are created from it automatically for every allocated carer.
- **Acceptance criteria:**
  - [ ] Cancelling inside the window creates a proposed pay decision matching the configured percentage.
  - [ ] There is one place to configure cancellation pay.
- **Related:** JRY-52 (one setting per rule)
- **Verified:** API, DB (`ScheduledJobCancellation`, settings), code read
- **Status on updated code (merge 83000607, 6 Dec 2026):** **Still open** — `payEmployeePercent` is still referenced only by the settings util, and `/billing/visit-disruptions/rules` → `[]`.
- **Also observed by tester C:** charged cancellation of a 2-carer visit billed the person 100% while carer pay stayed 0%; the carer cancellation-pay code is never called.

### JRY-109 — Price every charge for a split-funded person the same way, from each payer's contract
- **Severity:** Medium
- **Journey stage:** billing — funder vs private split
- **Where:** `multi-funder-charge.util.ts` (per-funder cards), `billing-run.util.ts:66-87` (`splitAmount`), `invoice-runs.service.ts:2335-2380` (stored total split), `:2700-2770` (late cancellation priced with `resolveForServiceUser` then `splitAmount`)
- **Current behaviour:** Same person, same day: VIS-…-0013 family share £6.00 (20% of the family card's £30); VIS-…-0014 (manual £24) family share £4.80 (20% of £24 — the UI explains "priced with the primary rate card"). Invoice line for the family share records `chargeCardId` of the council card (d427b911) even when priced on the family card. Late-cancellation lines are priced with the person-level card and split by percent (code read; I did not run the 7–13 Dec period because it would include AgentC's charged cancellation).
- **Root cause:** Three pricing paths (per-funder, stored-total split, late-cancellation) with different rules.
- **Why it matters:** The private payer's price depends on which path a visit took; disputes and contract breaches.
- **Enterprise fix:** One pricing service: each payer's share priced from its own contract, for visits, manual adjustments and cancellations alike; the line stores the card actually used.
- **Acceptance criteria:**
  - [ ] Each payer's share of any charge is priced from that payer's contract.
  - [ ] Every line's card id is the card that produced its amount.
- **Related:** SSOT-13, SSOT-14, JRY-44
- **Verified:** UI (split text), DB (lines), code read
- **Status on updated code (merge 83000607, 6 Dec 2026):** **Partly fixed** — Visit lines are now priced per payer and store the card actually used. On INV-1003 the family share carries card 854eab6e (my private £30 card) and the council share carries 15222635 (fix 2aefe66b). - **Still fails:** the late cancellation of Finley (7 Dec, picked up by run f0ee57f7) bills the family £4.80, which is 20% of the council's £24 card, not the family card's £30 × 20% = £6.00. The line stores the council card `d427b911`.

### JRY-110 — Work out the cancellation policy on the server for every cancellation
- **Severity:** Medium
- **Journey stage:** late cancellation
- **Where:** `scheduled-jobs-housekeeping.service.ts:1701-1795` (`cancellationSource === 'VISIT_PLAN'` uses `dto.noticeHours`, `dto.suggestedChargePercent`, `dto.policySnapshot`)
- **Current behaviour:** For rota cancellations the server computes notice and policy (my cancellation stored `noticeHours 17.82`, `suggestedChargeDecision PENDING_REVIEW`, basis COMMISSIONED_FUNDING). For `cancellationSource: VISIT_PLAN` the client-sent notice, suggested percent and snapshot are stored as the "policy at the time" and drive the billed `chargePercent`.
- **Root cause:** Trusting client-supplied policy results.
- **Why it matters:** A cancellation days ahead can be recorded as 0 h notice / 100% charge with a fabricated policy snapshot.
- **Enterprise fix:** Always compute notice and policy server-side; accept only the decision and reason from the client.
- **Acceptance criteria:**
  - [ ] Stored notice, suggestion and snapshot are identical whatever the client sends.
- **Related:** —
- **Verified:** code read; rota path observed in DB
- **Status on updated code (merge 83000607, 6 Dec 2026):** **Still open** (code read, as was the original) — `scheduled-jobs-housekeeping.service.ts:1780-1793` still stores `dto.noticeHours`, `dto.suggestedChargePercent` and `dto.policySnapshot` for non-rota cancellations.

### JRY-111 — Check purchase orders against the visit date, require them where the contract does, and print the PO in force at issue
- **Severity:** Medium
- **Journey stage:** funding set-up → reconciliation → invoice
- **Where:** `funding-contract.util.ts:70-76` (expiry compared with today); `visit-reconciliation.util.ts:284-292` (`PO_MISSING` mapped only from messages containing "purchase order", none produced); invoice calculation never checks PO
- **Current behaviour:** PO AGB-PO-0001 expiring 2026-12-05 raised PO_EXPIRED on the 6 Dec visit (good). Extending the expiry cleared it and the visit auto-approved. Re-evaluating any older visit after a PO lapses would now flag it, and a visit after expiry passes if evaluated earlier. `PO_MISSING` can never be raised. After the invoice was sent I changed the PO to AGB-PO-0002-NEW and the funder address; the sent INV-1002 bill-to now shows the new PO and "99 AgentB Moved Street" (Evidence for SSOT-17).
- **Root cause:** PO treated as current funding readiness, not as a dated authority for the service delivered.
- **Why it matters:** Councils reject invoices without a valid PO for the service dates.
- **Enterprise fix:** PO history with valid-from/to and authorised value/hours; visits matched to the PO covering their date; a per-funder "PO required" rule raising PO_MISSING; PO snapshotted on the invoice.
- **Acceptance criteria:**
  - [ ] Validity is judged on the visit date.
  - [ ] A council requiring POs cannot be invoiced without one.
- **Related:** SSOT-17
- **Verified:** API, DB, code read
- **Status on updated code (merge 83000607, 6 Dec 2026):** **Still open** — `funding-contract.util.ts:247-252` still compares PO expiry with today, and `PO_MISSING` is still only mapped, never produced. - After INV-1003 was sent, I changed the council PO to "RVB-PO-2-AFTER-SEND" and the billing address. The sent invoice's bill-to now shows the new PO and "9 ReverifyB Moved Street".

### JRY-112 — Save the billing address when a funding line is created
- **Severity:** Medium
- **Journey stage:** funding set-up
- **Where:** `service-user-funding.service.ts:319-376` (`createForServiceUser` omits `billingAddressLine1/2`, `billingTown`, `billingCounty`, `billingCountry`, `billingPostcode`; update maps them at :250-261)
- **Current behaviour:** `POST /service-users/6c610a51…/funding` with billing address for the family line → 201 but every billing address field null; contact name and email saved. A PATCH afterwards saved them.
- **Root cause:** Create mapping incomplete.
- **Why it matters:** Private payers' invoices go out without a postal address.
- **Enterprise fix:** Single mapper for create and update with a test that every DTO field round-trips.
- **Acceptance criteria:**
  - [ ] Creating a line with a billing address returns and stores it.
- **Related:** JRY-18
- **Verified:** API (I used the API, not the UI form), DB, code read
- **Status on updated code (merge 83000607, 6 Dec 2026):** **Still open** — `POST /service-users/9c34d14e…/funding` with billing address fields returned 201 for both lines, but every address field was null in the response and the DB. A later PATCH saved them. As a result, INV-1003's bill-to `addressLines` were `[]` until the PATCH.

### JRY-113 — Raise a funding exception when delivered or billed hours exceed the funder's authorised hours
- **Severity:** High
- **Journey stage:** funding usage / timebank
- **Where:** `GET /billing/service-users/:id/funding-usage`; `service-user-hours.service.ts:132-170` (package hours from visit plan before funder authorisation)
- **Current behaviour:** Council line authorises 1 h/week. The 4 h/week plan generated 4 visits with no warning. Week 30 Nov–6 Dec funding usage: `hours 0.86, hoursRemaining -3.14`; council billed for the full visits. No reconciliation exception, no notification (notifications table checked), invoice calculation does not read authorised hours. Timebank uses the plan's 4 h (`weeklyMinutes 206`), status "NOTHING". The month view (`hoursRemaining 0.43`) hides the weekly breach.
- **Root cause:** Authorised hours are display-only; timebank measures against the provider's plan, not the commissioner's authorisation.
- **Why it matters:** Councils refuse payment above authorised hours; or the person is billed for care not commissioned.
- **Enterprise fix:** Authorised hours per funding line effective-dated; generation, reconciliation and invoicing compare delivered/billed hours with it and raise a blocking funding exception plus alert to the package owner.
- **Acceptance criteria:**
  - [ ] Exceeding weekly authorised hours raises an exception before invoicing.
  - [ ] An alert reaches the responsible manager.
- **Related:** JRY-75, SSOT-10 (evidence for both)
- **Verified:** API, DB (notifications), code read
- **Status on updated code (merge 83000607, 6 Dec 2026):** **Still open** — I cut the council line to 1 authorised h/week while 2 h were delivered and billed in the week. There was no reconciliation exception and no notification. Funding-usage (month view) shows `hours 4.43, hoursRemaining 2.93`.

### JRY-114 — Stop duplicate invoice runs and number invoices only when issued
- **Severity:** Medium
- **Journey stage:** invoice run create
- **Where:** `invoice-runs.service.ts:2168-2205` (number allocated at create), `:1201-1219` (`getById` allocates numbers on read), `:3542` (invoice date = calculation date)
- **Current behaviour:** UI "New invoice run" → Weekly → 30/11–06/12 created INV-1002 although draft INV-1001 covers the same week; no warning, no toast, dialog stayed open. Both runs are "Week ending 06 Dec 2026" by "Super Admin". The draft consumed a number; the invoice date is the calculation date; after "Record as sent" the invoice row still shows "Sent at —".
- **Root cause:** No uniqueness per period/cadence; numbers taken at draft and on read.
- **Why it matters:** Overlapping runs can race for the same visits; numbering gaps and dates that are not the issue date (HMRC invoice requirements).
- **Enterprise fix:** One open run per period/cadence/scope; numbers and invoice dates assigned at issue; reads never write.
- **Acceptance criteria:**
  - [ ] A second run for an overlapping period is refused.
  - [ ] Draft runs carry no invoice number.
- **Related:** JMAP-28, JRY-45
- **Verified:** UI, DB, code read
- **Status on updated code (merge 83000607, 6 Dec 2026):** **Still open** — A second run overlapping my December run (31 Dec – 31 Dec) was created with no warning. - Draft runs still take numbers: INV-1003 was taken at create, and INV-1004/1005 by the uncalculated-then-calculated draft. - A monthly run is labelled "Week ending 31 Dec 2026". - `sentAt` is still null in the invoice summary after Record as sent.

### JRY-115 — Do not approve or lock runs with exceptions, and do not send unlocked runs
- **Severity:** High
- **Journey stage:** invoice approve/lock/send
- **Where:** `invoice-runs.service.ts:2552-2562` (approve allowed from `EXCEPTION_FOUND`), `:2776-2830` (lock claims every line's visit, including £0 exception lines), `:2842-2852` (send allowed from `APPROVED`)
- **Current behaviour:** Code read: a run with "No active funding contract" or "Charge card missing" lines (£0) can be approved and locked; lock sets `includedInInvoiceRunId` on those visits, so they can never be billed by a later run. Send is allowed from APPROVED, skipping lock (visits not claimed, timebank not recorded). Not run live, to avoid creating exception lines on other testers' data.
- **Root cause:** Status checks too permissive.
- **Why it matters:** Delivered care becomes permanently unbillable; sent invoices without a lock.
- **Enterprise fix:** Approve only when exceptions are zero or each is resolved/excluded with reason; excluded visits are released, not claimed; send only from LOCKED.
- **Acceptance criteria:**
  - [ ] A run with open exceptions cannot be approved.
  - [ ] Exception lines never claim a visit.
  - [ ] Send requires lock.
- **Related:** JRY-45, JMAP-28
- **Verified:** code read
- **Status on updated code (merge 83000607, 6 Dec 2026):** **Fixed** (original was code read; partly re-tested live) — On run f0ee57f7, approve without a reason gave 400 "This run has 1 exception line … give a reason". - Edith's exception line ("No funding in force on 2026-12-07") made no claim: only Finley's priced line claimed. - Mark sent from EXCEPTION_FOUND gave 400. `email-invoices` before lock gave 400 "Lock the invoice run before sending invoices". - I did not run approve-with-reason live, because it would have billed AgentB's cancellation on my run. Fix commits: d16375d0, 55bfcdb9, 24b7810c, fc756eb6.

### JRY-116 — Apply only funding lines in force on the visit date, and never bill more or less than 100%
- **Severity:** Medium
- **Journey stage:** billing — funder split
- **Where:** `multi-funder-charge.util.ts:66-131` (lines built from all inputs, not the filtered active splits), `:166-169` (no status/date filter), `invoice-runs.service.ts:2329-2333` (current lines, no date filter), `billing-run.util.ts:77-85` (last split takes the remainder), `funding-contract.util.ts:24-40` (split check counts ended lines while `isActive`)
- **Current behaviour:** Code read: an ended or suspended line with a split % and card still receives a share in the per-funder path; funding start/end dates are ignored at invoicing (current lines used for old visits); with one line at 80% the stored-total path bills it 100%; an ended line still counts towards the 100% cap.
- **Root cause:** Funding is not effective-dated in pricing (SSOT-10/14).
- **Why it matters:** Wrong payer or wrong share after funding changes.
- **Enterprise fix:** Resolve funding lines effective on the visit date and billable status; splits must total 100% for that date or raise an exception.
- **Acceptance criteria:**
  - [ ] An ended line never receives a share.
  - [ ] Splits not totalling 100% on a visit date raise an exception.
- **Related:** SSOT-10, SSOT-14
- **Verified:** code read
- **Status on updated code (merge 83000607, 6 Dec 2026):** **Partly fixed** — Fixed parts (a5485036, e655cc4e, 3b0c8077): - Overlapping splits not totalling 100% are refused: 70% + 20% gave 400 FUNDING_SPLIT_COVERAGE "…= 90%. Where funding lines overlap, the splits must total exactly 100%". - A day with no funding raises the blocking FUNDING_SETUP_INCOMPLETE "No funding in force on 2026-12-06". - A line not in force on the day gets no share. - **Still fails:** when only the council line (split 70%) covered 6 Dec, VIS-…-0020's whole £12.67 was shared to it ("70%" stored, 100% billed). This is by design in 3b0c8077 ("a range covered by one line is not constrained"), which contradicts the acceptance criterion "splits not totalling 100% … raise an exception".

### JRY-117 — Make the invoice export a usable invoice schedule
- **Severity:** Medium
- **Journey stage:** export
- **Where:** `GET /billing/invoice-runs/:id/export` (`invoice-run-export.util.ts:265-301`)
- **Current behaviour:** CSV columns: Visit reference, Date, Slot, Service user, Carer, Planned/Actual, durations, Address, Funder, Amount, Paid, Outstanding. Outstanding is the funder total repeated on each line (£38.40 twice, £10.80 twice: column sums to £98.40 for a £49.20 invoice). No invoice number, PO, funding reference, billed minutes or rate, tax treatment (cards say "VAT exempt", invoices carry no VAT field at all). Lines show "Actual 0m, Short (-60)" next to £19.20 billed.
- **Root cause:** Export built from visit evidence, not from invoice lines.
- **Why it matters:** Commissioners reconcile on PO, billed units and rate; misleading totals.
- **Enterprise fix:** Export per invoice document with header (number, date, PO, payer, terms, tax treatment) and lines (billed minutes, rate, amount); paid/outstanding at document level only.
- **Acceptance criteria:**
  - [ ] Summing the export's outstanding equals the invoice's outstanding.
  - [ ] Each line shows the billed units and rate.
- **Related:** JRY-48, SSOT-17
- **Verified:** API (the UI "Download CSV" calls the same endpoint), code read
- **Status on updated code (merge 83000607, 6 Dec 2026):** **Still open** — The INV-1003 CSV still repeats Outstanding per line (£7.40 twice), and has no invoice number, PO, billed minutes or rate. Lines show "Actual 0m, Short (-30)" for a 60-minute billed line.

### JRY-118 — Report funding usage from invoices, not from editable visit amounts
- **Severity:** Medium
- **Journey stage:** funding usage
- **Where:** `funding-usage.service.ts`
- **Current behaviour:** Funding usage says `clientCharge.total 50.4, invoiced 50.4`, `billableHours 4`; the locked invoice is £49.20 for 2.5 h. Post-lock edits (JRY-100) change the "invoiced" figure.
- **Root cause:** Usage reads reconciliation amounts.
- **Why it matters:** Budget monitoring disagrees with what the funder was sent.
- **Enterprise fix:** Invoiced = sum of issued invoice lines minus credits; to-invoice from approved unbilled visits.
- **Acceptance criteria:**
  - [ ] "Invoiced" equals issued invoice lines for the period.
- **Related:** JRY-100
- **Verified:** API, DB
- **Status on updated code (merge 83000607, 6 Dec 2026):** **Still open** — Finley's funding usage still says `invoiced 50.4` against the £49.20 invoice. `funding-usage.service.ts` still derives "invoiced" from reconciliation amounts. New post-lock drift is now blocked by JRY-100.

### JRY-119 — Show the carer's real pay basis, and apply verified mileage rates
- **Severity:** Low
- **Journey stage:** carer pay / mileage
- **Where:** reconciliation detail `carerPay`; `mileage-rates` (CAR_VAN 0.55/0.25, "HMRC approved amounts not verified")
- **Current behaviour:** VIS-…-0014 pay £12.71 (manual) shows formula "1 hrs × £15.25/hr = £15.25". 10 miles added → £5.50 at 55p although the card has a 45p mileage rule; reimbursement above 45p is "NOT_VERIFIED" tax treatment (environment data). Mileage accepted between two visits for the same person ("no travel between them").
- **Root cause:** Breakdown not regenerated for manual amounts; seeded rates unverified.
- **Why it matters:** Carers and payroll see different numbers; taxable excess mileage.
- **Enterprise fix:** Show the manual amount and reason as the pay basis; require verified HMRC rates before mileage pays out; validate mileage against the travel leg.
- **Acceptance criteria:**
  - [ ] The breakdown matches the paid amount.
- **Related:** —
- **Verified:** API, DB
- **Status on updated code (merge 83000607, 6 Dec 2026):** **Still open** (partly re-tested) — The CAR_VAN mileage rate is still 0.55/0.25 with "HMRC approved amounts not verified" (`approvedAmountsVerified:false`). I did not re-test the manual-pay breakdown.

### JRY-120 — Confirm money actions and report their result on the finance screens
- **Severity:** Low
- **Journey stage:** UI
- **Where:** `/billing/invoice-runs/:id`, `/billing/visit-reconciliation`, `/billing/pay-cards/:id/edit`
- **Current behaviour:** Approve, Lock, Record as sent act on one click with no confirmation; no toast for create run, approve, lock, record payment or manual charge; after Lock the export status reads "Exported" although nothing was exported; the send dialog on a sent run says "Approve/lock the run first"; console error on the pay card editor: nested `<button>` ("cannot be a descendant of <button>").
- **Root cause:** Missing confirm/feedback patterns.
- **Why it matters:** Irreversible financial steps without confirmation.
- **Enterprise fix:** Confirmation dialogs stating the consequence; result toasts; accurate status labels.
- **Acceptance criteria:**
  - [ ] Lock and send ask for confirmation and report the result.
- **Related:** JRY-68
- **Verified:** UI, console
- **Status on updated code (merge 83000607, 6 Dec 2026):** **Still open** — In the UI, Approve, Lock and "Record as sent" each acted on one click: no confirmation dialog and no toast (network: `/approve` 201, `/lock`, `/send`). After Lock the run reads "Locked · Exported" although nothing was exported. I did not see the pay-card nested `<button>` console error this time (no console errors on the editor).

---

### JRY-121 — Never let a delivered visit be reopened or cancelled by a later allocation change
- **Severity:** Critical
- **Journey stage:** allocation confirmation after delivery → cancellation
- **Where:** `POST /scheduled-jobs/:id/allocations/:allocationId/confirm`; `careflow-api/src/job-allocations/job-allocations.service.ts:490-523` (`syncJobAllocationStatus` recalculates status from the allocation count with no guard for closed jobs); Visit plan → Changes for specific dates → **Cancel visits** dialog; `visit-plan-date-changes.service.ts:388-392` (cancellable = job status in `CANCELLABLE_JOB_STATUSES`)
- **Current behaviour:** Double-up visit `9c7d0405-d05d-4d6b-8549-d9e84fd22c9e` (Evening 6 Dec, 2 carers required) was checked in and completed by Amina at 15:13–15:14 (job `COMPLETED`, visit `COMPLETED`, ECM `COMPLETED_WITH_EXCEPTION`). At 15:18 the office confirmed Amina's still-pending allocation (201 "Allocation confirmed"). Audit row `job_allocation_confirmed`: `previousJobStatus: COMPLETED → newJobStatus: NEEDS_ATTENTION` (1 of 2 carers). The job was back on the rota as an open visit. In the UI, the **Cancel visits** dialog then listed "Sun 06/12/2026 Evening 18:00–18:30 Amina Yusuf" as cancellable; I cancelled it as "Our agency / Rota / scheduling error" and the API accepted it. DB now: job `CANCELLED`, visit `CANCELLED`, ECM lifecycle `CLOSED`, `ScheduledJobCancellation` NO_CHARGE, while the allocation still carries `actualStart 15:13:42 / actualEnd 15:14:09`. The family portal `completed-visits` went from listing this visit to `[]`. ECM Live (UI) still lists the cancelled visit with check-in/out times as "Closed", and its Early-arrival / Short-visit exceptions stay open and "Overdue" in the exception queue with "Carers · No carers allocated".
- **Root cause:** Job status is a derived value that several writers recompute independently (allocation sync, completion, cancellation) with no state machine and no terminal-state protection; the cancellable list trusts the recomputed status.
- **Why it matters:** The legal record of care delivered (CQC Reg 17 good governance — accurate, complete, contemporaneous records) is overwritten; the carer's attended time can drop out of pay (NMW/HMRC risk); the commissioner/family loses evidence of a visit that happened.
- **Enterprise fix:** One visit/job state machine; terminal states (completed, missed, cancelled) can only change through an explicit, permissioned "reopen/correct" command with reason and audit; allocation changes on a closed job are refused; cancellation is refused for any visit with attendance evidence.
- **Acceptance criteria:**
  - [ ] Confirming, adding or removing an allocation on a completed job is refused (or leaves the job completed).
  - [ ] A visit with a check-in never appears in the cancellable list and the cancel endpoint rejects it.
  - [ ] Correcting a delivered visit requires a reopen command with reason, recorded in audit.
- **Related:** JMAP-21, JRY-123, JRY-124
- **Verified:** UI (Cancel visits dialog listed the delivered visit; toast "visit cancelled"), API (confirm 201), DB (AuditLog, ScheduledJob, ScheduledVisit, EcmVisitEvaluation, JobAllocation, ScheduledJobCancellation), portal API; code read
- **Status on updated code (merge 83000607, 6 Dec 2026):** **Still open** — Job `737c0664` was COMPLETED (visit COMPLETED, Chloe attended 16:37). At 17:47:55 I confirmed her still-pending allocation `d28da53e`: - The API returned 201 "Allocation confirmed", and the embedded job still read `COMPLETED`. - The DB job flipped to **`ALLOCATED`** while the visit stayed `COMPLETED`. `syncJobAllocationStatus` (`job-allocations.service.ts:490-523`, unchanged) has no terminal-state guard, and `ALLOCATED` is in `CANCELLABLE_JOB_STATUSES`.

### JRY-122 — Never let a two-carer visit start or close with one carer without an exception and an alert
- **Severity:** Critical
- **Journey stage:** two-carer (double-up) allocation, delivery and call monitoring
- **Where:** Evening slot `requiredCarers: 2`, job `9c7d0405-…`; `POST /employee-app/visits/:jobId/check-in`, `/complete`; `EcmVisitEvaluation`, `EcmException`; UI ECM live → Exception queue; UI Visit plan slot card; `careflow-api/src/employee-app/employee-app-visits.controller.ts:180-198` (co-carer presence "does not block lead task completion")
- **Current behaviour:** Only Amina was allocated (1/2). Visit plan card: "Amina Yusuf (Lead) · 2 carers needed". Office notifications at allocation: only "Allocation needs confirmation" (no under-staffing alert). Amina's app: `requiredCarers 2`, `coCarers` = only herself, no warning that the second carer is missing. She checked in at 15:13 (visit due 18:00; accepted, `withinArea true`) and completed at 15:14 with `fully_delivered`. Result: job/visit `COMPLETED`; ECM exceptions only `EARLY_ARRIVAL` and `SHORT_VISIT`; `operationalExceptionCodes []`. No "second carer absent" code exists in ecm / visit-attendance / employee-app (searched). UI ECM card: "Carers · Amina Yusuf (lead)" — nothing shows 1 of 2. Portal completed visits listed it as `COMPLETED` by Amina.
- **Root cause:** Required carers is a planning number only; attendance, ECM evaluation and closure work per carer, not per team.
- **Why it matters:** Double-ups exist because the person needs two people to move safely (hoist, moving-and-handling plan, LOLER/PUWER). One carer alone risks injury to both; the provider may still bill two carers. CQC Reg 12 (safe care and treatment); commissioner billing integrity.
- **Enterprise fix:** Team attendance in ECM: a visit needing N carers is "short-staffed" until N carers check in within tolerance; urgent exception and office alert when the window starts with fewer than N; lead records the second carer's arrival or an authorised reason before two-person tasks; closing short-staffed needs a reason and goes to review; billing uses verified carer attendance.
- **Acceptance criteria:**
  - [ ] Allocating fewer carers than required is flagged on the rota and alerted before the visit.
  - [ ] Checking in alone on a two-carer visit warns the carer and raises an office exception.
  - [ ] Completing with fewer carers than required needs a reason and creates an ECM exception "short-staffed double-up".
  - [ ] ECM and portal show "1 of 2 carers attended".
- **Related:** SSOT-23, JRY-40
- **Verified:** carer API, DB (ScheduledJob, ScheduledVisit, EcmVisitEvaluation, EcmException, Notification), UI (ECM exception queue card, visit plan slot), portal API; code read
- **Status on updated code (merge 83000607, 6 Dec 2026):** **Still open** — New double-up extra `dca382f7` (requiredCarers 2, only Chloe): - The extra-visit dialog path saved it with no under-staffing warning. - Chloe's app showed `requiredCarers 2` with `coCarers` = only herself and no warning. - Check-in at 17:50 (99 min early) was accepted. Complete at 17:50:57 (`fully_delivered`) gave job/visit `COMPLETED`. - ECM `COMPLETED_WITH_EXCEPTION` with only `EARLY_ARRIVAL` and `SHORT_VISIT` exceptions, `operationalExceptionCodes []`, no "short-staffed" exception. - The portal `completed-visits` lists it as COMPLETED by "Chloe Mensah".

### JRY-123 — Make an allocation awaiting confirmation not count as staffed, block it from delivery, escalate it before the visit, and give carers accept/decline
- **Severity:** High
- **Journey stage:** allocation / carer acceptance
- **Where:** `POST /scheduled-jobs/:id/allocate`, `/allocations/:allocationId/confirm`; `job-allocations.service.ts:87-91` (`ACTIVE_STATUSES` includes `PENDING_CONFIRMATION`), `:490-523`, `:925-942` (carer push sent while still pending); employee-app controllers (no accept/decline route); UI `/scheduling/visits/737c0664-…`
- **Current behaviour:** Allocating Chloe to today's 15:30 visit `737c0664` returned "Allocation created — confirmation required" (`COMPLIANCE_WARNING: Employee has 20 compliance item(s) requiring attention`). Immediately: job `ALLOCATED`, visit `NEEDS_ATTENTION`, allocation `PENDING_CONFIRMATION` with `scheduledVisitId null`. Chloe got the in-app notice "You have been allocated to "Afternoon — Edith" (15:30–16:00)" and the visit is in her app schedule. UI visit page header: **Planned**, "Carers: Chloe Mensah (1/1)"; "Pending confirmation" only appears in the details card lower down. Portal dashboard lists "Chloe Mensah" as the carer, status `NEEDS_ATTENTION`. On job `9c7d0405`, Amina (pending) checked in and completed; the office confirmed afterwards (accepted — and that broke the record, JRY-121). No job or alert looks for unconfirmed allocations approaching start; the carer app has no accept or decline endpoint.
- **Root cause:** "Requires confirmation" (an office override of check warnings) is treated as active by every reader; carer acceptance is not modelled; job and visit statuses are written by different code paths.
- **Why it matters:** A compliance warning (e.g. expired DBS or right to work — CQC Reg 19, Immigration Act) is meant to stop deployment until a manager decides; here the carer is told to go and the decision becomes a formality after the event. The rota shows covered visits nobody agreed to.
- **Enterprise fix:** Allocation lifecycle `PROPOSED → OFFICE_APPROVED → CARER_ACCEPTED / DECLINED`; only approved and accepted counts as covered; carer is notified only after approval; accept/decline in the app with reason; unconfirmed allocations escalate at configurable lead times and cannot check in; confirming after delivery is refused.
- **Acceptance criteria:**
  - [ ] A pending allocation leaves the job "needs attention" on rota, board and portal.
  - [ ] The carer is not pushed or shown the visit until it is approved.
  - [ ] Check-in on an unapproved allocation is refused.
  - [ ] An unconfirmed allocation N hours before start raises an office alert.
  - [ ] Carers can accept or decline; a decline frees the visit and alerts the coordinator.
- **Related:** JRY-67, JMAP-21, JRY-121
- **Verified:** API, DB (JobAllocation, ScheduledJob, ScheduledVisit, NotificationRecipient), carer API, UI visit page, portal API; code read
- **Status on updated code (merge 83000607, 6 Dec 2026):** **Still open** — Code unchanged: - `ACTIVE_STATUSES` still includes `PENDING_CONFIRMATION`. - Late-alert, start-reminder and ECM jobs still treat pending allocations as active. - No accept/decline route exists in the employee-app controllers.

### JRY-124 — Do not let "provider unable to staff" be recorded as a planned cancellation; treat it as unmet need
- **Severity:** High
- **Journey stage:** cancellation by the office
- **Where:** `POST /service-users/:id/visit-plans/:planId/date-changes/cancel` (UI: Cancel visits → "Our agency" → "Provider unable to staff"); `careflow-api/src/scheduled-jobs-housekeeping/visit-cancellation-policy.util.ts:10-14`; `visit-cancellation-validation.util.ts`
- **Current behaviour:** I cancelled four Afternoon visits (8, 9, 10 and 30 Dec) as AGENCY / `PROVIDER_UNABLE_TO_STAFF` with only `welfareChecked: true` (without it: 400 "Welfare check confirmation is required…"). `familyNotified false`, `commissionerNotified false` accepted. Result: 3 jobs `CANCELLED` + a SKIP for 30 Dec, `NO_CHARGE`, no manager approval, no office or safeguarding notification, nothing on the missed-visit review list; Activity → Cancelled shows them like any planned cancellation. The family portal simply stops listing them.
- **Root cause:** Provider failure is modelled as a cancellation reason in the same catalogue as client requests; the compliance "confirmations" are self-attested tick boxes.
- **Why it matters:** Assessed care is withdrawn because the provider has no staff, yet it disappears from missed-visit and unmet-need reporting the commissioner and CQC rely on (Care Act s.18 duties sit with the council, which must be told; CQC Reg 12, Reg 17). A coordinator can clear a staffing gap by cancelling it.
- **Enterprise fix:** Provider-side non-delivery is an "unable to deliver" outcome that requires manager approval, a recorded risk assessment, actual notification of the person/family and commissioner (with a record of who and when), and counts in missed/unmet-need KPIs; cancellation reasons come from a managed catalogue with per-reason rules.
- **Acceptance criteria:**
  - [ ] Recording "unable to staff" requires a manager approver and produces a commissioner/family notification record.
  - [ ] Such visits appear in missed/unmet-need reports and on the safeguarding review list.
- **Related:** JRY-74
- **Verified:** UI (dialog options, Activity → Cancelled), API, DB (ScheduledJobCancellation, VisitPlanSlotException); code read
- **Status on updated code (merge 83000607, 6 Dec 2026):** **Still open** — I cancelled `714bb48b` (18:15 today, 0.38 h notice) as AGENCY / `PROVIDER_UNABLE_TO_STAFF` with `welfareChecked:true`, `familyNotified:false`, `commissionerNotified:false`: - The API returned 201 "1 visit cancelled". - `ScheduledJobCancellation a402e2e6`: `NO_CHARGE`, no approver. - No notification was created for it; the only notifications in that window were other testers' and ECM ones. - Same behaviour as the original finding (API only; the original also used the UI dialog).

### JRY-125 — When a visit is cancelled for hospital admission, record the admission and deal with every visit it affects
- **Severity:** High
- **Journey stage:** cancellation on the person's behalf
- **Where:** UI Visit plan → Cancel visits ("Service user or family" → "Client hospital admission"); `POST …/date-changes/cancel`
- **Current behaviour:** I selected only Midday 8 Dec and reason "Client hospital admission" (15:12). Toast: "1 visit cancelled — 1 cancelled on the rota. Other visits are not affected." Billing: "No charge · 45.3h notice". No absence/hospital record was created (`ServiceUserAbsence` count 0), the Morning and Evening visits on 8 Dec and all later days stayed on the rota with carers, and nothing prompted the user to record the admission or pause the plan.
- **Root cause:** Hospital admission is only a reason code on a single-visit cancellation, not an event on the person that drives the plan (absence / pause).
- **Why it matters:** Carers are sent to an empty home (wasted cost, possible needless police welfare calls), the person's status is wrong for safeguarding and discharge planning, and charges/funding for the admission period are wrong.
- **Enterprise fix:** Choosing "hospital admission" opens the absence flow (admitted from, expected return, ward/contact) which pauses all visits in the period with one impact preview, notifies carers and the commissioner, and sets a review/discharge task.
- **Acceptance criteria:**
  - [ ] Selecting hospital admission requires or creates an absence record for the person.
  - [ ] All visits in the absence period are shown for cancellation in one step.
- **Related:** SSOT-37
- **Verified:** UI (dialog, toast), DB (ScheduledJobCancellation, absence count, remaining jobs)
- **Status on updated code (merge 83000607, 6 Dec 2026):** **Still open** — I cancelled 12 Dec Midday as SERVICE_USER / `CLIENT_HOSPITAL_ADMISSION` and got 201 "1 visit cancelled". `ServiceUserAbsence` count for Edith is still 0, and 12 Dec Morning, Afternoon and Evening stay on the rota. The original toast and dialog wording were not re-checked (no UI tab).


### JRY-126 — Check extra visits like any other allocation, including real travel time, and place them in the carer's run
- **Severity:** High
- **Journey stage:** extra visit → allocation, runs and travel
- **Where:** UI Visit plan → **Add extra visits**; `POST …/date-changes/extra`; `visit-plan-date-changes.service.ts` (no call to `evaluateAllocationRuleHits` / `resolveVisitCarerAssignment`; carer status set directly); allocation rule `time_between_jobs` = 15 min (`dom-care-allocation-rules.util.ts:83`); `POST /schedule-timelines/travel-legs`; rota board `/scheduling/schedule-jobs?date=2026-12-07`
- **Current behaviour:** In the UI I added an extra visit on 7 Dec 14:30–15:00 for Edith (Greenwich, SE10) with Chloe. The dialog showed no warning. Chloe's next visit is Michael Patel at 15:00 in Southall (UB1). `travel-legs` for the two addresses: **34.99 km, 75 min**. The allocation was saved `CONFIRMED` + lead immediately, with no compliance warning (manual allocate of the same carer gives `COMPLIANCE_WARNING` → pending) and no travel-gap warning (even the fixed 15-min rule would have fired on a manual allocation). The extra job has `scheduleRunId null` and sits outside Chloe's published run. Only afterwards the rota board shows a tooltip on Michael's visit: "Not enough travel time from the previous visit". The same was true for the first extra visit and its edit (Amina added `CONFIRMED`).
- **Root cause:** The extra-visit path writes allocations itself instead of using the allocation service; travel feasibility is computed for display only, and the allocation rule is a fixed gap rather than routed travel time.
- **Why it matters:** Impossible schedules are published: one person's visit is cut short or the next is late (CQC Reg 12; commissioner contract minimum durations); compliance warnings are bypassed (CQC Reg 19).
- **Enterprise fix:** Every carer assignment (generate, extra, edit, sync, manual) goes through one allocation command with the same checks; travel check uses routed travel time between consecutive visits against a tolerance; extra visits join the carer's run in time order.
- **Acceptance criteria:**
  - [ ] Adding an extra visit with a carer who cannot travel in time shows the shortfall and requires an override reason.
  - [ ] A carer with compliance warnings added through an extra visit gets the same pending/approval outcome as manual allocation.
  - [ ] Extra visits appear in the carer's run with travel legs.
- **Related:** JMAP-02, JMAP-22
- **Verified:** UI (Add extra visits dialog, rota board tooltip), API (travel-legs, day-runs), DB (JobAllocation status, scheduleRunId); code read
- **Status on updated code (merge 83000607, 6 Dec 2026):** **Still open** — Extra visit `dca382f7` with Chloe was saved with her allocation: - `CONFIRMED`, `isLeadCarer`, `warningTypes null`, `scheduleRunId null`; - result `carerWarnings []`, `carerApprovals []`.

### JRY-127 — Send late-visit alerts to the people configured for the branch, by the channels configured
- **Severity:** High
- **Journey stage:** late visit monitoring
- **Where:** Settings → Dom Care Settings → **Late Visit Alert Settings** (per-branch "Alert By Email / Alert By Notification — Select Employee"; Email YES, Notification YES, 20 minutes); `careflow-api/src/visit-attendance/late-visit-alert.job.ts:154-227, 271-287`; `ecm/ecm-alert.service.ts:307-308`
- **Current behaviour:** Visit `737c0664` (Afternoon 15:30, Chloe pending, no check-in). Settings: late alert required, 20 minutes, Email YES, Text NO, Notification YES; the Greenwich branch row has empty "Select Employee" lists. At 15:50:00 the job wrote `LateVisitAlertLog` (`channels {email:true, notification:true}`, `recipientCount 11`), a notification "Late visit not started — Edith AgentC-Test" of type `SCHEDULE_UNALLOCATED_VISIT` to 11 users (admin, branch.admin, company.admin, coordinator, manager, master.alloc, om/ops/rm/sa.greenwich, staff.alloc — every office role in the organisation, not branch-filtered), and a `VISIT_LATE` carer push. The "email" was only a log line: `WARN [LateVisitAlertJob] [ECM late alert EMAIL channel enabled] Afternoon — Edith … now 20+ minutes late.` No email was attempted. The alert's link `/ecm/live?tab=exceptions&period=today&jobId=737c0664…` opened an exception queue that did **not** contain this visit (no ECM exception exists for a no-show until 60 min — see JRY-129); it showed only the cancelled Evening visit. There is one alert only: no repeat or escalation followed (next signal was "Potential missed" at 16:30).
- **Root cause:** The job reads only the org-wide flags; `domLateVisitZoneAlerts` (per-branch recipients) is not referenced outside settings code; "email" and "text" channels are a `logger.warn` (`[ECM late alert EMAIL channel enabled] …`), although `mail/mail.service.ts` exists — so this is not the missing local mail configuration; recipients are every user with an office role in the organisation; the notification type is `SCHEDULE_UNALLOCATED_VISIT` (also used for "Early arrival", "Short visit", "Allocation needs confirmation").
- **Why it matters:** The branch on-call coordinator may never be told; other branches' staff get noise and alert fatigue; settings promise email that is never sent. A late visit unanswered becomes a missed visit (CQC Reg 12).
- **Enterprise fix:** Alert routing by branch (and on-call rota) from the configured recipients, real delivery through the mail/SMS services with delivery evidence, escalation if not acknowledged, distinct notification types per event.
- **Acceptance criteria:**
  - [ ] A late visit in Greenwich notifies exactly the Greenwich recipients configured in settings.
  - [ ] When Email is on, an email is queued/sent and recorded; when it cannot be sent, the failure is visible.
  - [ ] Unacknowledged late alerts escalate.
- **Related:** JMAP-30
- **Verified:** UI (settings page), DB (LateVisitAlertLog, NotificationRecipient), API log; code read
- **Status on updated code (merge 83000607, 6 Dec 2026):** **Still open** — Code unchanged: `domLateVisitZoneAlerts` is read only by the settings service and DTO, and the email/SMS channels are still `logger.warn` (`late-visit-alert.job.ts:229-232`). The log in my window shows `[ECM alert EMAIL channel] …` warn lines for every ECM alert and no mail send. Live late-alert result for `91ffa1f2`: see the addendum below.

### JRY-128 — Tell the coordinator why plan carers were not put on generated visits, and treat "no working pattern" as missing data
- **Severity:** High
- **Journey stage:** rota generation from an active visit plan
- **Where:** `POST /service-users/:id/visit-plans/:planId/generate-schedule`, `GET …/generate-schedule-preview`; UI Visit plan → Step 5 **Regenerate rota**; `careflow-api/src/service-user-visit-plans/visit-plan-slot-carer-sync.util.ts:318-338` (`targetEmployeeIdsForVisit`) and `:378-389` (warnings produced only when the pattern is *not* respected)
- **Current behaviour:** Every slot of plan `893936b3` names Amina or Chloe (`assignedEmployeeIds` + LEAD carer rows); `respectWorkingPatternOnSync: true` (default). Generate 6–12 Dec (15:05): `visitsCreated 26, visitsWithPatternWarnings 0, patternWarnings [], rotaConflictWarnings []`, preview `visitsSkippedOffPattern 0`. DB: all 26 jobs `NEEDS_ATTENTION` with **no allocations**. Both carers have no working-pattern rows, which the filter treats as "not available" and drops silently. UI re-check at 16:38 (Regenerate rota 06–07 Dec): preview "2 new visits to create · 4 already on the rota · 2 not created — cancelled"; toast "Rota regenerated — 0 visits created; 6 existing visits synced", Morning/Afternoon still without carers and no reason given. The rota board lists them under "Unassigned — 5 jobs need carers" with no explanation.
- **Root cause:** The pattern filter discards carers without recording why; missing working pattern = unavailable; preview and generate count differently.
- **Why it matters:** The coordinator is told the package is generated with no warnings while every visit is unstaffed; missed care follows unless someone inspects the board (CQC Reg 9, Reg 12).
- **Enterprise fix:** Generation returns per-visit outcomes (allocated / carer dropped + reason) and the UI shows them; "working pattern not set" is a data gap (warning or block by rule), never silent removal; one calculation for preview and generate.
- **Acceptance criteria:**
  - [ ] A plan carer filtered out of a generated visit produces a warning naming carer, date and reason, shown in the toast/result.
  - [ ] A carer with no working pattern is reported as "working pattern not set".
  - [ ] Preview counts equal the generate result.
- **Related:** JMAP-02, JRY-75, JRY-132
- **Verified:** UI (regenerate preview dialog, toast, rota board), API, DB (JobAllocation empty), code read
- **Status on updated code (merge 83000607, 6 Dec 2026):** **Still open** — On the updated code, preview 6–13 Dec gave `visitsToCreate 6, visitsSkippedOffPattern 0`. Generate gave `visitsCreated 4, visitsWithPatternWarnings 0, patternWarnings []`. All four 13 Dec jobs are `NEEDS_ATTENTION` with **no allocations**, although every slot names Amina or Chloe in `assignedEmployeeIds`. Both carers still have 0 `EmployeeWorkingPattern` rows, and the drop is silent.

### JRY-129 — Run one missed-visit process: classify a no-show as late when it is late, confirm what happened before the safeguarding decision, and close the visit properly
- **Severity:** High
- **Journey stage:** late → missed visit end to end
- **Where:** `late-visit-alert` job (every 5 min), `ecm-missed-visit` job (`ecm/ecm-missed-visit.job.ts:46-48`: hard-coded 30-min cutoff, 12-h lookback), `ecm/ecm-timing.util.ts:115-125` (`classifyArrival` returns `NOT_ASSESSED` whenever there is no check-in), `:198-222` (`classifyMissed`), Safeguarding → "Missed visits to review", `GET/POST /safeguarding/missed-visits/:jobId/decision`, `safeguarding.service.ts:283-310` (list = end time passed with no check-in)
- **Current behaviour (visit `737c0664`, 15:30–16:00, Chloe pending, no check-in):**
  - 15:16 carer push "starting soon" (`VISIT_START_REMINDER`) to Chloe although her allocation was unconfirmed.
  - 15:36, 16:00 ECM evaluation: `lifecycleStatus ASSIGNED`, `arrivalClassification NOT_ASSESSED`, `missedClassification NONE` — the configured `lateArrivalToleranceMinutes 15` and `veryLateThresholdMinutes 30` never apply to a carer who has not arrived. ECM Live (UI, 15:38) showed the visit as "Assigned".
  - 15:50 late alert (JRY-127), 11 recipients.
  - 16:00 the visit appears in Safeguarding → "Missed visits to review" ("Time passed – no check-in · Not marked missed yet – check with the carer"), and "Missed visit: safeguarding decision needed" goes to 4 users. The list shows "Chloe Mensah" without saying her allocation was never confirmed.
  - 16:01 in the UI I clicked **No concern → Confirm**: no note, no welfare outcome, no confirmation of what happened to the person was asked for; recorded `decision NOT_REQUIRED, note null` in job metadata (audit `safeguarding_updated`). The job stayed `ALLOCATED`, visit `NEEDS_ATTENTION`.
  - 16:30 (60 min) ECM sets `POTENTIAL_MISSED`, creates an exception and notifies 11 users "Potential missed visit — Edith" — **after** the safeguarding decision had already been taken.
  - Nothing ever set the visit to missed; no task to arrange a replacement visit or contact the person/family. Family portal: the visit simply disappeared from upcoming visits after its start time and never showed late or missed (evidence for JRY-74).
  - 16:37 Chloe could still check in (37 min after the planned end; allocation still pending) — accepted, classified `VERY_LATE_ARRIVAL`, and the potential-missed exception closed.
- **Root cause:** Three independent mechanisms (late alert setting, ECM thresholds, safeguarding list rule) each with their own clock; ECM only classifies arrival after a check-in; the safeguarding decision is a single click detached from the operational outcome; no owner/state for "missed – being resolved".
- **Why it matters:** The first hour of a missed visit is when the person may be on the floor, without medication or food. Office staff get four different signals at four different times, the safeguarding decision is made before the facts are known, and nothing makes sure the person is reached or the care is replaced (CQC Reg 12, Reg 13; commissioner missed-visit reporting).
- **Enterprise fix:** One missed-visit workflow driven by ECM thresholds: late (no check-in past tolerance) → very late → missed, each with a state, an owner, escalation timers and a required action (contact carer, contact person/family, send replacement, record welfare outcome); the safeguarding decision is a step inside that workflow after the welfare outcome is known, with a required rationale; the visit ends in a definite outcome (delivered late / missed with reason / cancelled), which the family portal shows.
- **Acceptance criteria:**
  - [ ] A no-show past the late tolerance is classified late in ECM and visible on the live board as late.
  - [ ] A missed visit cannot be marked "no safeguarding concern" without a recorded welfare outcome and rationale.
  - [ ] The office sees one escalating case per missed visit, not separate unordered notifications.
  - [ ] Every missed visit ends with an outcome and, where needed, a replacement visit or documented reason.
- **Related:** JRY-52, JRY-74, JRY-40, JRY-127
- **Verified:** UI (ECM live, Safeguarding list and decision), API (`GET …/decision` returned `NOT_REQUIRED, note null`), DB (EcmVisitEvaluation, EcmException, LateVisitAlertLog, CarerVisitPushReceipt, NotificationRecipient, job metadata, AuditLog), API log (late-alert EMAIL warn line), portal API, carer API; code read
- **Status on updated code (merge 83000607, 6 Dec 2026):** **Still open** — re-run live on the updated code (no-show visit `91ffa1f2`, 18:00–19:08 UTC): the late alert at 18:20 went to 11 organisation-wide users and the "email" was a log line only; "no safeguarding concern" was accepted at 18:31 with no note; ECM flagged "potential missed" only at 19:00, after that decision; the visit was never marked missed. The code involved is unchanged by the update.

### JRY-130 — Keep a short-notice deletion of an extra visit under the cancellation policy
- **Severity:** Medium
- **Journey stage:** extra visit delete
- **Where:** `DELETE …/date-changes/extra/:exceptionId`; UI Activity → Cancelled
- **Current behaviour:** The extra visit for 7 Dec 14:15 (job `4e6127a2`, Amina allocated) was deleted 23 h before start with reason "AgentC-Test no longer needed". It was soft-deleted (job `deletedAt` set, status left `ALLOCATED`); no `ScheduledJobCancellation`, no charge or pay decision, and it does not appear in Activity → Cancelled. A regular visit cancelled at 21 h notice on the same plan was charged 100%.
- **Root cause:** Delete is a separate path from cancel and bypasses the policy.
- **Why it matters:** Inconsistent charging and carer pay; the client-requested extra visit can be removed at the last minute with no billing or pay trail.
- **Enterprise fix:** Once an extra visit is on the rota, removing it is a cancellation with the same policy, record and notices; deletion only for entries made in error, with reason.
- **Acceptance criteria:**
  - [ ] Removing an extra visit within a charge band creates a cancellation record with charge and pay decisions.
- **Related:** JRY-108
- **Verified:** API, DB, UI (Activity → Cancelled)
- **Status on updated code (merge 83000607, 6 Dec 2026):** **Still open** — I deleted the 7 Dec 14:30 extra (Chloe `CONFIRMED`, about 20.6 h notice) with reason "ReverifyC-Test no longer needed" and got 200 "Extra visit deleted". Job `2f9320e9`: `deletedAt` set, status left `ALLOCATED`, allocation `UNALLOCATED`, **0** `ScheduledJobCancellation` rows, no charge or pay decision. The Activity → Cancelled UI was not re-checked.

### JRY-131 — Show the family what happens to visits: cancelled, unconfirmed and under-staffed, in plain words
- **Severity:** Medium
- **Journey stage:** family portal
- **Where:** `GET /portal/dashboard`, `/portal/completed-visits`
- **Current behaviour:** Portal dashboard shows raw internal statuses (`"status":"NEEDS_ATTENTION"`) and names Chloe as the carer on a visit whose allocation is only pending; the cancelled visits (7, 8, 9, 10 Dec) vanish without a cancelled entry or reason; the delivered-then-cancelled visit vanished from completed visits (JRY-121); the double-up was shown as completed with one carer.
- **Root cause:** The portal lists job rows filtered to future/completed and exposes the internal status.
- **Why it matters:** Families plan around visits and are a safety net; misleading information erodes trust and safety.
- **Enterprise fix:** Portal-specific visit states (scheduled, carer confirmed, on the way, late, missed, cancelled with reason) derived from the single state machine; show carers only when confirmed.
- **Acceptance criteria:**
  - [ ] Cancelled visits show as cancelled with a family-safe reason.
  - [ ] No internal status codes are shown.
- **Related:** JRY-74
- **Verified:** portal API
- **Status on updated code (merge 83000607, 6 Dec 2026):** **Still open** — Portal API (Edith): - The dashboard still shows raw `"status":"NEEDS_ATTENTION"` and `"PLANNED"`. - It names Amina and Chloe on `53531809`, where both allocations are pending. - Cancelled visits simply drop out: 7 Dec Midday and the 18:15 extra are absent, with no cancelled entry. - `completed-visits` shows the double-up `dca382f7` as COMPLETED with one carer.

### JRY-132 — Report generation results honestly in the plan preview
- **Severity:** Low
- **Where:** `GET …/generate-schedule-preview` vs `POST …/generate-schedule`
- **Current behaviour:** For 6–12 Dec preview said `visitsToCreate 28`; generate created 26 and skipped 2 (today's past visits). Re-running for 7–12 Dec: preview `visitsAlreadyExist 20, visitsSkippedSkip 4`, generate `visitsSkipped 20` (the 4 cancelled dates not counted). UI Regenerate rota 06–07 Dec at 16:38: preview "2 new visits to create", result toast "0 visits created; 6 existing visits synced".
- **Root cause / fix:** Preview and generate use different counting; share one calculation and the same buckets.
- **Acceptance criteria:**
  - [ ] Preview and generate report identical counts per bucket for the same range.
- **Verified:** API, UI (regenerate dialog and toast)
- **Status on updated code (merge 83000607, 6 Dec 2026):** **Still open** — For the same range 6–13 Dec: - Preview: `visitsToCreate 6`, `visitsAlreadyExist 19`, `visitsSkippedSkip 7`. - Generate: `visitsCreated 4`, `visitsSkipped 21`.

### JRY-133 — Show the address without repeating the postcode
- **Severity:** Low
- **Where:** UI visit page `/scheduling/visits/737c0664-…` → Visit details → Address
- **Current behaviour:** "AgentC-Test 3 Crooms Hill, London, SE10 8ER, SE10 8ER".
- **Fix:** Format from structured address fields once. **Acceptance:** postcode appears once.
- **Verified:** UI
- **Status on updated code (merge 83000607, 6 Dec 2026):** **Still open (API data + code; UI not re-viewed)** — `GET /scheduled-jobs/737c0664` returns `address "AgentC-Test 3 Crooms Hill, London, SE10 8ER"` and a separate `postcode "SE10 8ER"`. `CarerVisitHubPage.tsx:317` still renders `[addressLine, postcode].join(', ')`, so the postcode is still shown twice. The admin code is unchanged.

---

### Walkthrough notes (6 Dec 2026, round 10: three parallel testers)

Round 10 was run by three testers in parallel (workforce JRY-87..99, finance JRY-100..120, scheduling operations JRY-121..133), each with its own test records, its own browser tab, DB checks and the API log; findings were reviewed and de-duplicated before logging (scheduling C-06 merged into JRY-108). Spot-checked by the reviewer: JRY-87 (cross-branch employee reads), JRY-100 (lock never sets reconciliations to LOCKED), JRY-107 (four active pay cards below £12.71), JRY-121 (`syncJobAllocationStatus` has no guard for completed visits; audit shows COMPLETED → NEEDS_ATTENTION).

#### Tester A (workforce) notes
#### Evidence for existing items
- **Evidence for JRY-86:**
  - **Leaving date in the past** (Nadia, 05/12/2026, set in the UI Employment tab; toast "Employment saved.", no affected-visits preview, and the form has no leaving reason field). The Care app session ended at once (401 `APP_ACCESS_BLOCKED`; refresh 401; login 403). But all **4 future visits stayed allocated**, the status stayed Active, and the HR lifecycle stayed Pre-employment.
  - A **new allocation for 22 Dec was accepted** after the leaving date, with only a DBS warning.
  - The API log shows `VISIT_ASSIGN push … "You have been allocated to AgentA-Test visit 2026-12-22"` to the leaver.
- **Evidence for JRY-39:** in my tab, Visit page → "Manage carers" opened `/scheduling/schedule-jobs?…visitAction=allocate` and crashed with "Schedule Jobs failed to load". Console: "Maximum update depth exceeded" in `ScheduleJobAllocateDialog`. So there is still no UI path to allocate.
- **Evidence for JRY-43 / JRY-67:**
  - For the same carer at the same time, the HR list showed `readinessStatus: RED` with 20 statutory items missing, while allocation gave a yellow warning only and confirmed the visit.
  - With an expired DBS on the visit date, allocation still warns only ("DBS (EXPIRED)").
- **Evidence for JRY-38:** the future visit page (22/12/2026, never delivered) shows "Reviewed for safeguarding: no concern needed".
- **Evidence for SSOT-33:**
  - The sign-in-access response says "We've emailed … their access is ready". The log shows mail in log-only mode (`[MAIL log] to=agenta-test.nadia@example.test`, expected locally).
  - App access, office login, personal status, `Employee.isActive` and HR lifecycle are all separate, and they disagreed throughout the test.

#### Works as intended
- `GET /employees/:id` is branch-scoped (404 for other branches). Payroll employee endpoints return 404 out of scope.
- Staff Allocation (`sa.greenwich`) and Manager (`om.greenwich`) get 403 on employee writes. HR (`hr@`) gets 403 on personal-details writes.
- A leaving date in the past ends Care app access immediately: the existing access token is rejected (401 "You were signed out because this account was switched off"), refresh is refused and a new login is refused.
- `PUT /employees/:id/sign-in-access` refuses to switch access back on for a leaver ("has left (end date passed)").
- The Employment form refuses an end date before the start date ("End date must be on or after start date").
- Allocation judges compliance expiry at the visit date, not today (16 Dec no DBS warning; 18 Dec "DBS (EXPIRED)").
- HR deployment Red hard-blocks new allocations with a clear message.
- The compliance expiry reminder job runs hourly at :20 and reaches the branch managers. The stage is claimed once per record and expiry date (`compliance_reminders` row SENT, no duplicate).
- Status set to Inactive frees the carer's future visits (5 of 5) and ends sign-ins. The trigger UX is the problem (JRY-92).
- Supervision due dates for a new starter are generated from the start date (induction check-in +7 days, supervision +3 months, appraisal +12 months shown as SCHEDULED).

#### Not tested
- The full recruitment ATS flow (vacancy → candidate → checks → clear → convert): JRY-99 is a code read.
- An incident-based suspension end to end: it needs an incident under investigation. Suspension findings in JRY-95 are partly code read.
- Pay effects for a leaver: my carer had no delivered visits.
- Soft delete through the UI: no screen in `careflow-admin` calls `DELETE /employees/:id` (`useDeleteEmployee` has no caller), so the delete was done through the API.

#### Test data created (all mine)
- **Employees:**
  - AgentA-Test Nadia Onboard `3255afcd-e859-467b-bec7-4d54de67364b`. Greenwich carer. End date 05/12/2026. HR profile Active (Paused)/Red. **Soft-deleted** 15:25 UTC. 32 compliance rows (21 created by me, 11 by the ensure-checklist side-effect). Reminder `7d3e9793`.
  - AgentA-Test Marcus Merton `ccaf7b38-47e2-41e6-99bc-155358f4fed3`. Merton carer. Status Inactive (set cross-branch by rm.greenwich). Address and NI changed by rm.greenwich. 1 DBS record. Portal account created by the cross-branch test, now disabled.
- **Service user:** AgentA-Test Visit Person `7c351f63-26ee-4858-8b03-4056e11591df` (Greenwich).
- **Visits:**
  - `15f598fd…` (10 Dec)
  - `efa64799…` (16 Dec)
  - `6390b5d7…` (18 Dec)
  - `b3c00534…` (20 Dec)
  - `2ab55df2…` (22 Dec)
  All are now unallocated (freed by the deactivate and delete tests).
- **Care app test password:** stored only in `scratchpad\agent-a-test.env`, never printed.

#### Tester B (finance) notes
#### Evidence for existing items
- Evidence for SSOT-17: sent INV-1002 bill-to changed to PO "AGB-PO-0002-NEW" and "99 AgentB Moved Street" after send.
- Evidence for JMAP-28: one user created, calculated, approved, locked and sent INV-1002 within 70 seconds (audit trail).
- Evidence for JRY-40: check-in accepted 231 min before the planned start.
- Evidence for JRY-46: manual client charge saved with "Notes (optional)" empty.
- Evidence for JRY-75 / SSOT-10: 4 h/week plan generated against 1 h/week authorisation without a funding exception; timebank measures the plan, not the authorisation.

#### Works as intended
- Funding-contracts summary flags "Purchase order expired"; reconciliation raised PO_EXPIRED as a blocking exception.
- Per-funder pricing for VIS-…-0013 (council £24 × 80%, family £30 × 20%) matches the cards.
- Rota cancellation policy computed on the server (17.82 h, 100%, "commissioned — finance to confirm").
- Amount endpoint refuses changes once a visit is on an approved or locked run.
- Run-level over-allocation refused ("Allocation exceeds outstanding invoice balance (£29.20)").
- Carer check-in to a future-day visit refused (VISIT_FUTURE_READ_ONLY).
- No API errors or Prisma errors in the log for my window; email channel warnings are expected (mail not configured).

#### Not tested / limits
- Late-cancellation invoice line and its funder split: not calculated live (7–13 Dec run would also pull AgentC's charged cancellation "Midday — Edith"); covered by code read (JRY-109).
- Payroll runs and NMW period check: payroll not configured (JRY-61); not created to avoid claiming other testers' visits.
- Employee payouts: not exercised (depends on payroll runs).
- Funder, charge cards, person, funding lines and visit plan were set up through the API, not the UI forms. Editing approved times has no UI control in the reconciliation dialog (API only).

#### Test data created (all AgentB-Test)
- Funder AgentB-Test Borough Council `0fcf0732-ec0f-4cc9-8dd0-0e331c08afee`
- Charge cards AGENTB-TEST-LA-2026 `d427b911-…` (£24/h), AGENTB-TEST-PVT-2026 `fbaa7eeb-…` (£30/h)
- Service user Finley AgentB-Test `6c610a51-a296-423a-ac48-cc646359f3d3`; funding lines `676e3bbd-…` (council 80%), `d87f5dbf-…` (family 20%)
- Visit plan `c0f23744-…`; jobs `bbfa652f-…` (BED, completed), `ac9b5f8c-…` (Afternoon, moved to 16:00, completed), `154aa462-…` (Morning 7 Dec, cancelled with charge), `05d7407a-…` (Midday 7 Dec, allocated to Liam)
- Reconciliations `4f04cfeb-…` (0013), `917d6df4-…` (0014)
- Invoice run INV-1002 `7d68f343-41db-42ae-a4e4-f3ad80a25872` (sent, paid); payments `8434a6b2-…` (£20), `b2aa1d33-…` (£29.20)
- Disruption decision `ede2f8d7-…` (NEEDS_DECISION)

#### Tester C (scheduling) notes
#### Evidence for existing items
- **Evidence for JRY-39:** "Manage carers" on the visit page of the partly-staffed double-up `9c7d0405` opens Schedule Jobs and the page fails ("Schedule Jobs failed to load"); console: `Maximum update depth exceeded` in `ScheduleJobAllocateDialog` (DialogOverlay setRef loop). Reproduced twice. UI allocation for double-ups is unusable, so I allocated via the API.
- **Evidence for JRY-77:** cancellation (`cancelJob`), extra-visit add/edit/delete only attempt an FCM push (log "FCM skipped") and write no in-app notification, whereas allocation writes one ("New schedule allocation"); Chloe's 7 Dec Midday visit just disappeared from her app schedule.
- **Evidence for JRY-40:** a check-in 2 h 47 min before the scheduled start of a double-up was accepted and the visit completed in 27 seconds as `fully_delivered`.
- **Evidence for JRY-74:** see JRY-131 (cancelled visits not shown to the family).
- **Evidence for SSOT-12:** the Visit plan page first said "Planned from visit pattern: 14h / week … 3h 30m remaining", then (after rota generation) "Planned (busiest week): 17h 30m … matches" for the same pattern — coverage hours vs carer hours.
- **Evidence for JMAP-02:** extra-visit path assigns carers `CONFIRMED` without compliance checks (JRY-126).

#### Works as intended
- Cancelling with "Other" and no description → 400 "Describe who cancelled when "Other" is selected".
- Agency "unable to staff" without welfare tick → 400 (tick is self-attested though, JRY-124).
- Overriding the suggested billing decision without notes → 400 "Billing notes are required…".
- Cancel preview: notice-hours bands (21.3 h → CHARGE 100%; agency → NO_CHARGE; hospital → NO_CHARGE via exemption) match Settings → Job Cancellation; cancellations store a policy snapshot.
- Cancelled dates (on and beyond the rota horizon) are kept as SKIP exceptions and are **not** recreated by re-generation (preview `visitsSkippedSkip 4`; rolling rota uses the same `generateSchedule`).
- Activity → Cancelled lists who asked, reason, billing, notice and "Not on the rota yet" for future dates.
- Extra visit edit moved time and swapped carer; removed carer's allocation set `UNALLOCATED`; delete took the job off the rota.
- Lead carer endpoint set Amina as lead on the double-up ("Amina Yusuf is now the lead carer"); allocate-team made Chloe lead.
- Rota board flags "Not enough travel time from the previous visit" (display only, see JRY-126).

#### Could not test / limits
- Carer decline: no endpoint exists in the carer app (reported in JRY-123).
- Real push/email/SMS delivery: FCM service account and mail are not configured locally (expected); conclusions on email are from code, where the channel is log-only regardless of configuration.
- Invoice/pay run effects of the cancellations were checked only at the cancellation record level (no invoice run started on shared data).
- Visit-plan "Manage carers" UI path crashed (JRY-39), so allocation, team allocation, lead carer and confirmation were done via the API.

#### Test data created (all AgentC-Test)
- Service user Edith AgentC-Test `db8a6d3c-7a9c-40a5-afba-006895a2bad8` (address "AgentC-Test 3 Crooms Hill", SE10 8ER), portal account `agentc-test.edith@example.test` (password in `scratchpad\agent-c-test.env`).
- Visit plan `893936b3-1368-4b2b-b453-579c43887d4c` (ACTIVE), rota 6–12 Dec (26 jobs) + extra visits `4e6127a2` (deleted), `2f9320e9` (7 Dec 14:30, Chloe).
- Allocations of Amina/Chloe on Edith's jobs only (6 Dec Afternoon Chloe — delivered late at 16:37 after the missed-visit test; 7 Dec Evening team Amina+Chloe pending; 8 Dec Midday Chloe cancelled); cancellations on 7, 8 (×2), 9, 10, 30 Dec and the 6 Dec Evening; safeguarding missed-visit decision "No concern" on job `737c0664`.
- Reviewer note: the 6 Dec Evening visit was completed 3 h early on purpose (carer API) to test the double-up path; the cancellation of that delivered visit (JRY-121) was deliberate to prove the defect.


### JRY-134 — Check every new medicine against the person's allergies by drug class, show the warning in the office and in the Care app, and block or require a recorded override
- **Severity:** Critical
- **Journey stage:** medication prescribing → eMAR → administration
- **Where:** Meds → Allergies (UI) and Meds → Add medication (UI); `POST /service-users/:id/medications`; `GET /employee-app/visits/:jobId/medication`; `careflow-api/src/service-user-medications/service-user-medications.service.ts:69-80` (`buildAllergyWarnings`), `:337`, `:463`; `careflow-api/src/employee-app/employee-app-visits.service.ts:7264-7283`; `careflow-admin/src/features/service-users/medication/AddMedicationDialog.tsx:444-466` (the success path ignores `meta.allergyWarnings`)
- **Current behaviour:**
  - I ticked **Penicillin** on Meds → Allergies. The UI showed "Allergy linked" and this text: "…Medicine warnings check every allergy on that list". Row `ServiceUserAllergy 74cace67-…`.
  - I added **Amoxicillin** (a penicillin) in the UI. Toast: "Medication added — Saved with 2 administration times (one MAR row per time for carers)." There was no warning (`ServiceUserMedication d986bfa1-…`). Adding **Flucloxacillin** (API) also gave no warning.
  - I added **Phenoxymethylpenicillin** (API, the same endpoint the UI uses). The server did compute `"Possible interaction with recorded allergy: \"Penicillin\""`, but only in the response `meta` and in audit metadata (`AuditLog medication_created cfc6c008-…`). The admin dialog never reads `meta.allergyWarnings`, and the Records list shows no flag on that row.
  - Care app: the visit medication list showed Amoxicillin with `"allergyWarning":false,"relatedAllergy":null` under an "ALLERGIES: Penicillin" banner. Amina recorded it **Given** at 17:30 (`administrationId 44c98994-…`). No `allergyAcknowledged` was asked for and nothing was raised to the office.
- **Root cause:** The cross-check is a case-insensitive substring test between the medicine name and the allergy name (`n.includes(an) || an.includes(n)`), with no drug-class or ingredient knowledge. The result is advisory metadata that no client shows. The Care app repeats the same substring logic (`m.medicationName.toLowerCase().includes(a)`).
- **Why it matters:** Giving a penicillin to a person with a recorded penicillin allergy is a recognised cause of anaphylaxis and death. It breaches CQC Regulation 12 (safe care and treatment, proper and safe management of medicines). The screen copy tells staff that a check exists, which gives false assurance.
- **Enterprise fix:**
  - Code allergies and medicines against the UK dictionary (dm+d / SNOMED CT substance and class hierarchy; see JRY-60).
  - Run the check on the server at prescribe, edit, pack-add and administration time.
  - A hit returns a structured, severity-graded conflict. The office must either cancel or record a clinician-authorised override (who authorised it, the reason, and the source document).
  - The Care app shows a blocking alert and requires `allergyAcknowledged` plus office contact before a dose can be recorded as Given.
  - Every hit and override is audited and appears on a medication-safety queue.
- **Acceptance criteria:**
  - [ ] With Penicillin recorded, adding Amoxicillin, Flucloxacillin, Co-amoxiclav or Phenoxymethylpenicillin shows a blocking conflict in the admin dialog, and saving needs a recorded override.
  - [ ] The Care app returns `allergyWarning: true` for those medicines and refuses `outcomeCode G` without `allergyAcknowledged: true`.
  - [ ] An override or acknowledgement creates an office alert and an audit entry naming the people involved.
- **Related:** SSOT-26 (allergy severity), JRY-60 (US dictionary), SSOT-31
- **Verified:** UI (allergy tick, add medication, toast, Records list), network (`medication-schedule-preview`, create), DB (`ServiceUserAllergy`, `ServiceUserMedication`, `AuditLog` metadata), carer API (medication list, administration), code read — tested on old API code (before the 47-commit update)
- **Status on updated code (merge 83000607, 6 Dec 2026):** **Still open** — re-confirmed live by tester D on the updated code.
- **Status on fix branch `fix-mar-append-only` (careflow-api `da639e6b` + `4381ee4f`, admin `16417e91` + `f8747591`; not merged; tested on API :3800, DB `careadmin_fixes`, 9 Dec 2026):** **Fixed on the branch, awaiting merge**:
  - Penicillin allergy recorded for Doris:
    - Amoxicillin returned 409 `MEDICATION_ALLERGY_CONFLICT` (Penicillins) with `canOverride: true` for the admin.
    - Cefalexin is a "possible cross-sensitivity".
    - Paracetamol saved.
    - Amoxicillin with a manager reason saved, and the reason is in the `medication_created` audit.
  - A Care Coordinator (no `service_users.medications.allergy_override`) is refused with "A manager can prescribe it". Renaming a medicine to Co-amoxiclav is refused; a notes-only edit is not.
  - WARN mode saves the medicine with the warning.
  - The carer MAR shows "Allergy: recorded Penicillin allergy (Penicillins)" for Co-amoxiclav. The client-detail list and blister packs use the same matcher.
  - Admin: the add, blister-pack and edit dialogs show the conflict and ask a permitted user for a reason (component tests). The setting is in Dom Care › Medication recording.
  - The admin dialog was not checked in a browser, because sign-in to the fix admin (:5198) was not done in this session.

### JRY-135 — Let the office confirm a DNACPR / ReSPECT decision, and show the confirmed decision to carers on the visit screen
- **Severity:** Critical
- **Journey stage:** legal and critical alerts → carer at point of care
- **Where:** Service user → Documents (UI); `PATCH /service-users/:id/documents/legal`; `careflow-api/src/service-user-documents/dto/patch-service-user-legal-documents.dto.ts` (only `dnacprInPlace` and `dnacprStartDate`); `careflow-admin/src/features/service-users/components/ServiceUserDocumentsTab.tsx` (the only screen with DNACPR controls, rendered nowhere); `careflow-api/src/employee-app/employee-app-cpr-status.util.ts`; visit overview `employee-app-visits.service.ts` (`loadOverviewExtras`, no CPR status)
- **Current behaviour:**
  - Documents tab (UI): "DNAR / DNACPR status confirmed — UNKNOWN — Confirm whether a DNAR/DNACPR order is in place — even if none exists." The tab has no control to confirm it. The component that has the switch and the "DNAR status confirmed" select (`ServiceUserDocumentsTab`) is not used by any route, and `usePatchServiceUserLegalDocuments` has no other caller.
  - API: `PATCH …/documents/legal {"dnacprStatusConfirmation":"IN_PLACE"}` gives **400** "property dnacprStatusConfirmation should not exist". No code writes `dnacprStatusConfirmation`. In the DB, all 3 legal-document rows in the organisation are `UNKNOWN` (with `dnacprInPlace: true`).
  - With the API I set `dnacprInPlace: true`, start date 20/11/2026. Results:
    - **Admin:** the header shows a red **DNACPR** badge, and the Care plan "Safety information" panel shows "HIGH. DNACPR in place".
    - **Care app:** Alerts shows "DNACPR / ReSPECT reported — document not verified … Check the current document / contact the office" (tier IMPORTANT, not CRITICAL), and client detail `cprStatus.id = dnacpr_reported_unverified`.
    - **Visit screen:** the visit detail (`GET /employee-app/visits/:jobId`) has no CPR status. Its "Unresponsive / collapse" protocol tells the carer to "Check DNACPR / ReSPECT on the care plan before starting CPR".
- **Root cause:** The confirmation enum was added to the schema and the carer logic, but no write path (DTO, service, or mounted UI) was ever built. The office screen that had the controls was orphaned when Documents moved to the document-store page.
- **Why it matters:** No DNACPR can ever reach carers as verified. Office and carers see different statements about the same decision. In a collapse the carer has to look for the decision in a care plan instead of seeing it on the visit. A wrong resuscitation decision is the gravest possible outcome (Reg 12, Reg 9; NICE NG142 / ReSPECT).
- **Enterprise fix:** Build the `ResuscitationDecision` record from SSOT-27:
  - A typed record (type, status, document, decision date, review date, clinician), created and confirmed from the Documents page with the uploaded form.
  - A server endpoint with permission and audit.
  - The visit screen and collapse protocol show the live, verified status and the form's location.
  - The admin badge comes from the same verified status.
- **Acceptance criteria:**
  - [ ] An office user can confirm "DNACPR in place", "No DNACPR" or "Unknown" from the Documents page, with a document link. The change is audited.
  - [ ] After confirmation the Care app shows `dnacpr_verified` on Alerts **and** on the visit screen, including in the collapse protocol.
  - [ ] The admin header badge and the safety panel show the same verified or unverified wording as the Care app.
- **Related:** SSOT-27
- **Verified:** UI (Documents page text, header badge, care plan safety panel), API (400 on confirmation, PATCH legal), DB (`ServiceUserLegalDocument` groupBy), carer API (alerts, client detail, visit detail), code read — tested on old API code (before the 47-commit update)
- **Status on updated code (merge 83000607, 6 Dec 2026):** **Still open** — re-confirmed live by tester D on the updated code.

### JRY-136 — Grade pressure ulcers in the body map and route category 3–4 ulcers and worsening wounds to safeguarding, incidents and CQC notification
- **Severity:** High
- **Journey stage:** skin integrity → body map → escalation
- **Where:** `POST /employee-app/visits/:jobId/body-map/wizard/records`, `POST …/records/:recordId/reviews`; Body map page (UI); `careflow-api/src/body-map/body-map-safeguarding.util.ts` (trigger only for INJURY/SAFEGUARDING records); `careflow-api/src/body-map/dto/body-map-assessments.dto.ts` (pressure assessment has no category); `careflow-api/src/cqc-notifications/cqc-notifications.service.ts:944` and `cqc-notification-links.util.ts:51` (CQC candidates come only from `Incident.categoryDetails.pressureUlcerGrade`)
- **Current behaviour:**
  - As Amina (checked in) I recorded a PRESSURE / pressure_ulcer record on the sacrum: "full-thickness skin loss, fat visible, slough … looks like category 3", risk URGENT, non-blanching, skin broken, cause not known, manager informed "No" (`BodyMapRecord 1078dbc6-…`).
  - The wizard and the DTOs have no category or stage field. Adding `woundAssessment` (size, exudate) was refused: "Wound assessment applies only to WOUND records".
  - Result: `safeguardingTriggered: false`, status AWAITING_REVIEW, no notification. The only alert was `MISSING_CARE_PLAN_LINK` (MEDIUM): "Wound/pressure record not linked to a care plan".
  - Next, a carer review: `conditionStatus: WORSENING`, "now 4cm x 3cm, bone may be visible - possible category 4", `escalationRequired: true` (`BodyMapReview b2645fbc-…`). No notification and no new alert followed.
  - `GET /cqc-notifications/candidates` contains nothing for this person, and no incident was created.
  - UI: the record shows "AWAITING REVIEW · URGENT risk · Manager review", with no escalation, incident, safeguarding or CQC prompt.
- **Root cause:** The body map and the incident/CQC module are separate. Pressure grading exists only on incidents, the safeguarding rule ignores PRESSURE and WOUND records, and `escalationRequired` on a review has no consumer.
- **Why it matters:** CQC must be notified of serious injuries, including category 3/4 pressure ulcers acquired in care (Reg 18, Care Quality Commission (Registration) Regulations 2009). Many local authorities require a safeguarding consideration for category 3/4 ulcers. Today a worsening category 4 ulcer reported by a carer leaves no trace outside the body map.
- **Enterprise fix:**
  - Add an NPIAP/EPUAP category (1, 2, 3, 4, unstageable, deep tissue injury) to pressure records and reviews, with structured size and progression for pressure ulcers.
  - A category ≥3, or any upward change, on a server-side rule: raises an office alert to the branch clinical lead, proposes an incident pre-filled with `pressureUlcerGrade`, and adds a CQC notification candidate and a safeguarding screening task.
  - `escalationRequired` on a review creates a notification and a task.
- **Acceptance criteria:**
  - [ ] A carer can record "Category 3" on a sacral pressure ulcer. The office receives an alert within one minute, and the record appears in CQC candidates and in the safeguarding screening queue.
  - [ ] A review with `WORSENING` or `escalationRequired: true` creates a notification to the manager on duty.
  - [ ] Size and progression can be recorded for PRESSURE records.
- **Related:** JRY-70 (carer concern without alert), JRY-82 (no escalation of deterioration)
- **Verified:** carer API (wizard, review), DB (`BodyMapRecord`, `BodyMapReview`, `BodyMapAlert`, `Notification`), API (CQC candidates), UI (body map record panel), API log (no body-map line), code read — tested on old API code (before the 47-commit update)
- **Status on updated code (merge 83000607, 6 Dec 2026):** **Still open** — re-confirmed live by tester D on the updated code.

### JRY-137 — Record the real author on every carer-entered clinical record and audit entry
- **Severity:** High
- **Journey stage:** carer records → legal record and audit
- **Where:** `BodyMapRecord.createdById`, `BodyMapAuditLog.actorUserId`, `BodyMapReview.reviewedById`; `employee-app-visits.service.ts:2373` (`this.bodyMap.uploadPhoto(undefined, …)`); `CarePlanVersionAcknowledgement.acknowledgedById`; `careflow-api/src/employee-app/employee-app-client-detail.service.ts:1126-1180`
- **Current behaviour:**
  - Body map record `1078dbc6-…` (recorded by Amina in the Care app) has `createdById: null` and `noticedByName: null`. Its audit rows CREATE and PRESSURE_ASSESSMENT have `actorUserId: null`. The UI audit trail reads "CREATE · System · 06/12/2026 17:28". The author survives only as `observationDetails.recordedByEmployeeId` inside JSON.
  - The worsening review has `reviewedById: null`. The photo upload passes `undefined` as the actor.
  - Care plan acknowledgement: the row stores `acknowledgedById 4aa2fefd-…`, which is an `EmployeePortalAccount` id, not a `User`. The API log shows `ERROR [AuditLog] Audit entry not written (CARE_PLAN/care_plan_acknowledged … user 4aa2fefd-…): the user no longer exists`. In the DB, `AuditLog` has 0 rows with action `care_plan_acknowledged` across the whole organisation.
- **Root cause:** Care app identities (`EmployeePortalAccount` / `Employee`) are not `User` rows. Shared services that expect a `User` id either receive null or fail the foreign key, and the audit writer drops the entry.
- **Why it matters:** Clinical records must say who recorded what and when (CQC Reg 17, good governance and records; NMC/CQC record-keeping). A pressure-ulcer record attributed to "System" cannot be relied on in a safeguarding enquiry or at an inquest. Proof that carers read the care plan is missing from the audit.
- **Enterprise fix:**
  - Use one actor model, covering office users and Care app accounts (SSOT-33). Every clinical table stores `recordedByEmployeeId` / `actorId` with type.
  - The audit service accepts both actor types and never drops an entry silently: failures alert and are retried.
- **Acceptance criteria:**
  - [ ] A body map record, review and photo from the Care app show the carer's name in the admin audit trail and in typed columns.
  - [ ] `care_plan_acknowledged` audit rows exist for every acknowledgement.
  - [ ] No `Audit entry not written` lines appear for Care app actions.
- **Related:** SSOT-33, JMAP-31
- **Verified:** DB (`BodyMapRecord`, `BodyMapAuditLog`, `BodyMapReview`, `CarePlanVersionAcknowledgement`, `AuditLog` count, id lookup across tables), UI (body map audit trail), API log (ERROR line), code read — tested on old API code (before the 47-commit update)
- **Status on updated code (merge 83000607, 6 Dec 2026):** **Still open** — Body map record `05069c96` created by Chloe through the Care-app wizard on `917c6df4`: - `createdById null`, `noticedByName null`; marker `createdById null`. - `BodyMapAuditLog` CREATE / ADD_PHOTO / ADD_REVIEW all have `actorUserId null`. - Review: `reviewedById null`. Photo: `uploadedById null`.

### JRY-138 — Store the body side a carer chose, and accept only the view codes the API advertises
- **Severity:** Medium
- **Journey stage:** body map recording
- **Where:** `careflow-api/src/employee-app/body-map/employee-app-body-map-wizard.util.ts:6-17` (`recordViewToApiBodyView`, case-sensitive); wizard lookups `bodyViews: ["FRONT","BACK",…]`
- **Current behaviour:** I sent the marker with `recordView: "BACK"`, one of the values the wizard lookup returns, for a sacral ulcer. The marker was stored with `bodyView: "FRONT"`, and the admin record reads "Location: Lower back — Sacrum (front) · Pin #1". The function compares only lower-case strings and falls back to FRONT for anything else.
- **Root cause:** The mapping is case-sensitive and defaults to FRONT instead of rejecting unknown values. The lookup advertises upper-case enum values.
- **Why it matters:** A pressure ulcer pinned on the wrong side of the body map misleads the next carer and the district nurse, and spoils wound progression comparison.
- **Enterprise fix:** Validate `recordView` against one shared enum (case-insensitive), reject unknown values with 400, and remove the silent FRONT fallback. Add a contract test between the lookup values and the accepted values.
- **Acceptance criteria:**
  - [ ] `recordView: "BACK"` or `"back"` stores `bodyView: BACK`. An unknown value returns 400.
- **Related:** —
- **Verified:** carer API (response `markers[0].bodyView`), UI (record panel), code read. The mobile app may send lower case; the defect is in the API contract. — tested on old API code (before the 47-commit update)
- **Status on updated code (merge 83000607, 6 Dec 2026):** **Still open** — I sent the wizard marker with `recordView "BACK"` and `canvasView "BACK"`, one of the advertised `bodyViews ["FRONT","BACK",…]`. It was stored as `bodyView FRONT`.

### JRY-139 — Hold risks in a reviewable register with reminders, one review date, and no past dates at creation
- **Severity:** High
- **Journey stage:** risk assessment → review
- **Where:** Initial assessment → Manager review → Risk matrix (§13.7) (UI); `POST /service-users/:id/initial-assessments/:submissionId/risk-records`; `careflow-api/src/initial-assessments/initial-assessment-risk-generation.util.ts:134-196`; `review-reminders/review-reminders.ts`; `ReviewReminderSubject` enum (only `CARE_PLAN` and `ASSESSMENT`)
- **Current behaviour:**
  - Risks exist only as rows inside an initial assessment submission. To record a new falls risk for an existing client, the office has to open an assessment; there is no standalone risk register.
  - UI: I added Falls (MEDIUM/MEDIUM) and Moving & handling (HIGH/HIGH) through "Add risk". The form has no field for controls, review date or owner when creating, and dates are filled from settings (`riskReviewDays` HIGH 14, MEDIUM 30).
  - Through the same endpoint I created a home-environment risk with `reviewDate: 2026-11-30`, already past, and it was accepted (`9b806dea-…`).
  - Nothing tracks risk review dates: no job, reminder subject or queue reads `InitialAssessmentRiskRecord.reviewDate`.
  - Waterlow 21 gave three different review dates for the same risk: risk row 20/12/2026 (14 days), Waterlow `nextReviewDate` 05/01/2027 (30 days), and the on-screen guidance "7 days when the score is 15 or more".
  - Header and Care plan page: "Risk Profile (0 risks · 0 open actions)" shown directly under a Safety information panel that lists three HIGH risks.
- **Root cause:** Risk is modelled as an assessment output with a date column and no lifecycle. Review scheduling for Waterlow, the risk matrix and care plans is implemented three times.
- **Why it matters:** Risk assessments that are never reviewed are a common CQC "Safe" breach (Reg 12(2)(a)-(b)). Overdue reviews go unnoticed, and staff see contradictory risk counts.
- **Enterprise fix:**
  - Build the person-level risk register from SSOT-32: type, tool score, level, controls, owner, review date and status, reviewed on its own, with history.
  - One review-date policy per risk, derived from the scoring tool and level.
  - Risk reviews join the review-reminder framework (due soon / overdue to owner and manager).
  - Review dates in the past are refused at creation.
- **Acceptance criteria:**
  - [ ] An office user can add or update a risk for an existing client without opening a new assessment.
  - [ ] A risk whose review date passes appears in a review queue and triggers DUE_SOON/OVERDUE reminders.
  - [ ] Waterlow ≥15 produces one review date (7 days by default) shared by the risk and the Waterlow record.
  - [ ] Risk counts agree on every screen.
- **Related:** SSOT-32 (evidence), JRY-80 pattern (settings with partial effect)
- **Verified:** UI (risk matrix, add risk, care plan page text), API (create with past date), DB (`InitialAssessmentRiskRecord`, submission metadata), code read (no reminder subject) — tested on old API code (before the 47-commit update)
- **Status on updated code (merge 83000607, 6 Dec 2026):** **Still open** — `POST …/initial-assessments/822ae94b…/risk-records` CHOKING HIGH with `reviewDate 2026-11-25` (in the past) returned 201 (`b54b2b25`). `ReviewReminderSubject` is still only `CARE_PLAN | ASSESSMENT`. There is still no standalone risk register (the initial-assessments diff is branch scope only). The Waterlow three-dates issue and the "0 risks" label were not re-viewed (UI).

### JRY-140 — Recalculate the Waterlow recommendation and review date when the score changes
- **Severity:** High
- **Journey stage:** risk assessment scoring (Waterlow)
- **Where:** Initial assessment → Waterlow tab (UI); `careflow-admin/src/features/service-users/initial-assessment/utils/waterlow-scoring.ts:637-657` (`waterlowFollowUpPrefill` fills only blank fields)
- **Current behaviour:**
  - I scored Female (2), 81+ (5), BMI <20 (3), poor appetite (1), thin skin + previous ulcer (3), chair-bound (5), incontinent of urine (1), weight loss 0.5–5 kg (1).
  - The screen showed "TOTAL SCORE Very high risk (20+) 21", "Care plan required (10+)", "Manager review suggested (15+)".
  - The **Recommendation** box read "Minimal risk (0–9): Follow agency policy." and the saved metadata holds `"score":21,"recommendation":"Minimal risk (0–9): Follow agency policy.","nextReviewDate":"2027-01-05"`. That is 30 days, although the page says 7 days at 15+.
  - The prefill ran when the first option scored 2 and never updated.
  - Also: gender (Female) and age (88) are already on the profile but were not prefilled.
- **Root cause:** The follow-up prefill uses "fill if blank" semantics, so it captures the band at the first non-zero score.
- **Why it matters:** The legal record states the person is at minimal risk with a monthly review when they are at very high risk with weekly review. Equipment and care decisions may follow the stated recommendation.
- **Enterprise fix:**
  - Treat the recommendation and review date as derived values that are recomputed on every score change, until a user edits them. Mark user-edited values and warn when they contradict the band.
  - Compute the score, band and review date on the server at save.
  - Prefill gender and age from the profile.
- **Acceptance criteria:**
  - [ ] Scoring from 0 to 21 leaves the recommendation reading "Very high risk (20+)" and the review date at assessment date + 7 days.
  - [ ] The server rejects or flags a saved Waterlow whose recommendation band does not match its score.
- **Related:** JRY-139
- **Verified:** UI (Waterlow tab text), DB (`InitialAssessmentSubmission.metadata.waterlow`), code read — tested on old API code (before the 47-commit update)
- **Status on updated code (merge 83000607, 6 Dec 2026):** **Still open (code read; original was UI)** — `waterlowFollowUpPrefill` (admin `waterlow-scoring.ts:640-657`, admin unchanged) still fills the recommendation and next review date only when blank. The API has no Waterlow validation at save (no Waterlow logic in the diff). I could not re-run the scoring sequence in the UI (no tab).

### JRY-141 — Show carers every open risk that affects the visit, including home environment, fire, choking and medication
- **Severity:** Medium
- **Journey stage:** risks → Care app pre-visit briefing
- **Where:** `careflow-api/src/employee-app/employee-app-visits.service.ts:6718-6740` (`loadOverviewExtras` risk filter); `employee-app-client-detail.service.ts:115-130`; `employee-app-ia-source.util.ts:43` (`CARER_VISIBLE_RISK_WHERE`)
- **Current behaviour:**
  - The visit "Pre-visit safety briefing" lists only the FALLS, HYDRATION, SKIN_INTEGRITY, MOVING_HANDLING and LONE_WORKER risk types. HOME_ENVIRONMENT (my "loose rugs … oxygen concentrator in use"), FIRE, CHOKING, MEDICATION, SAFEGUARDING and INFECTION_CONTROL never appear there. The Alerts tab shows all types.
  - Every risk is hidden from carers until the assessment is reviewed. Visits were already running for this person (`safetyBriefing.risks: []` on 6 Dec), and nothing tells the carer that risks exist but are not yet approved.
- **Root cause:** A hard-coded allow-list of risk types, plus all-or-nothing gating on assessment review.
- **Why it matters:** Choking and oxygen/fire risks are the ones a carer needs before entering the home (Reg 12; HSE lone-working duties).
- **Enterprise fix:** The briefing shows every open, carer-relevant risk, using a per-type "carer-facing" flag held in the register rather than in code. Unreviewed risks are shown as "reported, awaiting review" instead of being hidden.
- **Acceptance criteria:**
  - [ ] An open CHOKING or HOME_ENVIRONMENT risk appears in the visit briefing.
  - [ ] An unreviewed high risk shows with an "awaiting review" label.
- **Related:** SSOT-32, JRY-30
- **Verified:** carer API (visit detail `safetyBriefing`), DB (risk rows), code read — tested on old API code (before the 47-commit update)
- **Status on updated code (merge 83000607, 6 Dec 2026):** **Still open** — Amina's carer view of Winifred's 7 Dec Evening visit `b2e9248e` shows `safetyBriefing.risks: []`, while 5 OPEN risks exist: SKIN_INTEGRITY HIGH, FALLS, MOVING_HANDLING HIGH, HOME_ENVIRONMENT HIGH and the new CHOKING HIGH. The assessment is still IN_PROGRESS, and nothing tells the carer that risks are awaiting review. The type allow-list is unchanged in code.

### JRY-142 — Do not publish a care plan with empty required content or a past review date, and show carers the summary the office wrote
- **Severity:** High
- **Journey stage:** care plan publish → carer acknowledgement
- **Where:** Care plan → Falls (UI) → Publish dialog; `POST /service-users/:id/care-plans/:formId/publish`; `GET /employee-app/clients/:id/care-plan/:instanceId`; `careflow-api/src/employee-app/employee-app-care-plan-detail.util.ts:121-127` (`__meta.*` keys hidden from carers); compose evidence label `careflow-api/src/service-user-care-plans/compose/area-care-plans.compose.ts:63-76`
- **Current behaviour:**
  - v1 was published with the required "Please support my transfers as follows *" and "Person-centred details about me *" empty. The dialog said "No blocking gaps · 1 warning".
  - The office-written "Care plan summary" ("frame within reach, check pendant every visit") was stored as `__meta.carePlanSummary`.
  - Amina's Care app showed `sections: []` and `summary: "Falls"`, yet she was asked to acknowledge, and did acknowledge, v1 (`acknowledgedAt 17:23:34`).
  - Next review date 30/11/2026, already past, was accepted. The plan was "Review overdue" from the moment it was published (`nextReviewDueAt 2026-11-30`), and v2 kept the same past date.
  - After I filled the transfer field, the v2 publish dialog still listed it as a gap ("1 warning — Please support my transfers as follows"), so the gap list is stale.
  - The Sources panel says "Initial Assessment — Submitted assessment on file" while the assessment is IN_PROGRESS. When `submittedAt` is null the label falls back to "Submitted assessment on file".
- **Root cause:** Gaps are computed in the browser at compose time and trusted by the server (JMAP-03). Required fields are not validated on publish, summary fields are kept as internal metadata, and the review date is not validated.
- **Why it matters:** Carers sign that they have read a plan that tells them nothing, and the office believes the summary reached them. Plans published already overdue defeat the review process (Reg 9, Reg 17).
- **Enterprise fix:**
  - The server validates required fields and the review date (must be in the future, within the policy interval) at publish.
  - Gaps are recomputed on the server.
  - The care plan summary is a carer-facing field shown first in the Care app.
  - A plan with no carer-facing content cannot request acknowledgement.
  - The evidence label shows the true assessment status.
- **Acceptance criteria:**
  - [ ] Publishing with an empty required field, or a review date in the past, returns 400 naming the field.
  - [ ] The Care app shows the care plan summary.
  - [ ] Evidence for an in-progress assessment reads "In progress — not submitted".
- **Related:** JMAP-03 (evidence: client-trusted gaps, compose from in-progress assessment), JRY-58
- **Verified:** UI (publish dialog text, view page), DB (`ServiceUserCarePlanInstance`, `PublishedVersion.valuesJson`, acknowledgements), carer API (care plan list and detail, acknowledge), code read — tested on old API code (before the 47-commit update)
- **Status on updated code (merge 83000607, 6 Dec 2026):** **Still open (partly re-tested)** — The Care app (Amina, `GET /employee-app/clients/…/care-plan/580d6f1f…`) still gives `summary "Falls"`, not the office-written care plan summary. Instance `nextReviewDueAt` is still `2026-11-30` (past). The publish code still trusts client `gapsJson` and checks neither required fields nor the review date (`service-user-care-plans.service.ts` publish, unchanged apart from scope). A fresh publish could not be attempted: "Save a draft before publishing", and saving a draft needs the UI.

### JRY-143 — Show the office who has acknowledged each care plan version, and what changed between versions
- **Severity:** Medium
- **Journey stage:** care plan versioning → governance
- **Where:** Care plan view → Version history (UI); `CarePlanVersionAcknowledgement` (no admin read endpoint; only `employee-app-client-detail.service.ts` and `care-plan-carer-notification.service.ts` touch it)
- **Current behaviour:**
  - Versioning itself works: v1 was superseded at v2's publish time, and a new acknowledgement row was created for Amina on v2 (`acknowledgedAt null`) while v1's stayed acknowledged.
  - In the admin, Version history lists only "v2 Current · 06/12/2026 · Falls / v1 · 06/12/2026 · Falls". It does not show who published, approval, acknowledgements, or a diff. The view page says "What changed in this version: Falls".
  - No admin screen or API lists acknowledgements. In the Care app a carer sees only the current version's status, not which version they acknowledged before.
- **Root cause:** Acknowledgement rows were built for the Care app only. The change summary defaults to the form name.
- **Why it matters:** A manager cannot evidence that staff read the current plan, or chase those who have not (Reg 17, staff awareness of changed needs).
- **Enterprise fix:**
  - Add a version panel showing: publisher, approver, a required "what changed" summary, a field-level diff, and a per-carer acknowledgement table (notified, acknowledged, overdue).
  - Chase carers who have not acknowledged before their next visit.
- **Acceptance criteria:**
  - [ ] The office can see, per version, which allocated carers have and have not acknowledged it.
  - [ ] Publishing v2 needs a change summary that is shown to carers.
- **Related:** JMAP-03, JRY-137
- **Verified:** UI (version history, view page), DB (acknowledgement rows), code read (no admin endpoint) — tested on old API code (before the 47-commit update)
- **Status on updated code (merge 83000607, 6 Dec 2026):** **Still open (code read)** — `CarePlanVersionAcknowledgement` is still read only by `employee-app-client-detail.service.ts` and `care-plan-carer-notification.service.ts`. No admin endpoint or screen lists acknowledgements; the only admin reference is the publish dialog text.

### JRY-144 — Warn when a medicine's dose times match no visit, and stop counting those doses as due on the MAR
- **Severity:** High
- **Journey stage:** prescribing → visit attachment → MAR
- **Where:** Meds → Add medication (UI); `careflow-api/src/employee-app/employee-app-visits.service.ts:7047-7060` (doses attach only when `dueTime` falls inside the visit clock window); `POST /service-users/:id/medication-schedule-preview`
- **Current behaviour:**
  - The Add medication dialog defaults to time slots Morning 08:00 / Evening 18:00. The person's visits are 10:00 and 19:30.
  - Saving Amoxicillin at 08:00/18:00 showed the toast "Saved with 2 administration times (one MAR row per time for carers)". No dose reached any visit (Care app `medsTotal: 0`).
  - The Records list showed only a small status pill, "Not linked with any visit".
  - The weekly MAR (`GET …/medication-chart/regular?dateFrom=2026-12-06&dateTo=2026-12-12`) shows Flucloxacillin and Phenoxymethylpenicillin 08:00 as **Due** on every day, although no carer will ever see them.
  - In the dialog the schedule preview failed with "Could not load schedule preview". The network call `POST …/medication-schedule-preview` returned 400 "property dose should not exist" (a mismatch between the admin and API contracts).
- **Root cause:** Medicine schedules and visit times are matched by clock window at read time, not checked when the prescription is saved. The preview DTO and the admin payload disagree.
- **Why it matters:** A prescribed medicine can silently go ungiven for days while the save message promises carers will see it (Reg 12 medicines).
- **Enterprise fix:**
  - On save, validate every dose time against the active visit plan.
  - A dose with no covering visit needs an explicit choice: move the time to a visit, add a visit, or mark it as given by family or self. This creates an office exception until resolved.
  - Fix the preview contract and show the dose-to-visit mapping before saving.
- **Acceptance criteria:**
  - [ ] Saving a dose time outside every visit window shows a blocking prompt listing the uncovered doses.
  - [ ] The schedule preview returns 200 for the dialog's payload and shows which visit each dose attaches to.
- **Related:** SSOT-36
- **Verified:** UI (dialog, toast, Records list, preview error), network (400 body), carer API (`medsTotal 0`), API (MAR chart), code read — tested on old API code (before the 47-commit update)
- **Status on updated code (merge 83000607, 6 Dec 2026):** **Still open** — `POST /service-users/:id/medication-schedule-preview` with a schedule item containing `dose` (as the admin dialog sends it) still returns 400 "property dose should not exist"; without `dose` it returns 200. The weekly MAR for 7–8 Dec still shows Flucloxacillin and Phenoxymethylpenicillin at 08:00 (and Co-amoxiclav at 19:30) as `Due` on every day.
- **Status on fix branch `fix-mar-append-only` (careflow-api `9865da62`, admin `bb5a8d91`; not merged; tested on API :3800, DB `careadmin_fixes`, 9 Dec 2026):** **Fixed on the branch, awaiting merge**:
  - The schedule preview now accepts the dialog's payload, including `dose`, and returns 200. Its item DTO reuses the save DTO's. For Doris (visits 08:00–09:30 and 17:00–18:30) it shows "08:30 → morning visit 08:00–09:30" and "13:00 → no visit on every day".
  - Saving Lisinopril at 13:00 returns 409 `MEDICATION_DOSE_NOT_ON_A_VISIT` ("No visit covers 13:00 (every day)…"). It saves with `doseCoverageResolution` FAMILY_OR_SELF and a note, which are kept on the medicine and in the audit.
  - Adding a 22:00 time through `POST …/medications/:id/schedules` is refused the same way.
  - The weekly MAR (7–13 Dec) shows Amlodipine and Metformin as **NV "No visit"** on 12–13 Dec, because the rota has no visits those days, and Lisinopril 13:00 as **FS "Family / self"**. These cells are not counted as due, missed or in completion; today's count is `summary.notOnVisit`.
  - The setting is `marUncoveredDoseMode` (BLOCK default, WARN). The admin dialogs ask how uncovered doses will be given.
  - Decisions D18–D21 are in `docs/fix-batches/DECISIONS.md` on the branch.
  - Not built: an office alert for "visit to be added". It was requested from the notification session, which now owns the medication alert hook.

### JRY-145 — Make stopping a medicine a confirmed clinical action with a reason, and keep doses already given visible on the open visit
- **Severity:** Medium
- **Journey stage:** stopping a medicine mid-course
- **Where:** Meds → Edit medication → Workflow → "Stop (end today)" (UI); `medication_status_changed` audit; Care app visit medication
- **Current behaviour:**
  - "Stop (end today)" ended Amoxicillin at once, with no confirmation dialog and no reason, prescriber or source field (`status ENDED, statusEndReason "MANUAL"`, 17:30:48).
  - Good: future doses left the 7 Dec visits, and the MAR kept the 6 Dec 19:30 **G**.
  - But on the visit that was still in progress, where Amina had given the dose 30 seconds earlier, the medication tab dropped from `medsLabel 1/1` to `0/0` and the given dose vanished from her screen.
  - The MAR also shows the 10:00 dose on 6 Dec as **Due**, although the medicine was only prescribed at 17:11 that day, which lowers compliance to 25%.
- **Root cause:** Stop is a status flip with no clinical metadata. Visit medication sections filter on `status: ACTIVE` instead of "due or recorded on this visit". Date-only start dates make earlier doses that day due.
- **Why it matters:** A medicine stop needs an authorising clinician and a reason (NICE SC1). A carer who no longer sees the dose they gave may record it again elsewhere, and false "due" doses pollute MAR audits.
- **Enterprise fix:**
  - Stop asks for a reason (catalogue), who authorised it (GP, pharmacist, hospital), the source document, and an effective date-time, with an impact preview of the visits and packs affected.
  - The visit medication list always includes doses already recorded on that visit.
  - The start time controls the first due dose.
- **Acceptance criteria:**
  - [ ] Stop cannot be saved without a reason and an authoriser.
  - [ ] A dose recorded on a visit stays listed on that visit after the medicine is stopped.
  - [ ] A medicine started at 17:11 has no 10:00 dose due that day.
- **Related:** JRY-78 (MAR integrity), JRY-59 (date-only)
- **Verified:** UI (workflow button, no dialog), DB (`ServiceUserMedication` status, schedules, events, audit), carer API (before and after stop), API (MAR chart) — tested on old API code (before the 47-commit update)
- **Status on updated code (merge 83000607, 6 Dec 2026):** **Still open** — `PATCH /service-users/<Edith>/medications/9c860b32…/status {"status":"ENDED"}` succeeded with no reason or authoriser (`statusEndReason "MANUAL"`). On the still-open visit `917c6df4`, where the dose had just been recorded G, the carer MAR dropped from `medsLabel 1/1` to `0/0` and the Metformin row disappeared.
- **Status on fix branch `fix-mar-append-only` (careflow-api `be028d18`, admin `4d4090eb`; not merged; tested on API :3800, DB `careadmin_fixes`, 9 Dec 2026):** **Fixed on the branch, awaiting merge**:
  - Stopping Doris's Metformin with no details returns 400 "Stopping a medicine needs a reason, who authorised it (role and name)". Restarting is refused the same way.
  - With PRESCRIBER_STOPPED, GP "Dr A Patel" and source "GP phone call 9 Dec", it is stopped and a row is written to the append-only `MedicationStatusChange` history. A database trigger blocked an update to that row.
  - `GET …/status-impact` listed 5 visit doses in the next 7 days.
  - On carer3's open visit, where Metformin was already recorded, the medicine stays listed with `medicationStatus: ENDED`, the "Stopped" tag and its recorded dose. Correcting that record still works.
  - Recording a new dose on the cancelled Amlodipine returns 409 `MEDICATION_NOT_ACTIVE`.
  - Ramipril added today with no start date starts today. Its 08:30 dose shows N/A today and due tomorrow, and 17:15 is due today (`firstDoseTime`).
  - Admin: the Pause / Stop / Cancel / Reactivate buttons open a dialog with the impact, reason, authoriser, source and effective time, plus the earlier changes (component tests).
  - The setting is `marStatusChangeDetailsRequired`. Decisions D22–D24 are on the branch.

### JRY-146 — Give medication reviews a screen, a reviewer and reminders, or remove the settings and dashboard figures that imply them
- **Severity:** Medium
- **Journey stage:** medication reviews
- **Where:** `service-users/:id/medication-reviews` (API); Settings → Reviews "Medication review due soon within" (UI); `careflow-api/src/dashboard/medication-overview.service.ts:270`; admin has no caller of `medication-reviews` (the Meds "Review queue" tab is a queue of MAR events)
- **Current behaviour:**
  - No admin screen can record or list a structured medication review.
  - Through the API I created one (`22fb08ee-…`) with `nextReviewDate 2026-12-01`, already past, and it was accepted, with `reviewedById null`.
  - The settings value and dashboard "due soon" counts read a table that office staff cannot fill.
- **Root cause:** The backend was built without the UI. Settings exist with no workflow behind them.
- **Why it matters:** Regular medication review is NICE SC1 guidance, and CQC expects evidence of it. The dashboard can say "0 due" because none can be entered.
- **Enterprise fix:** Add a Meds → Reviews tab: reviewer (clinician), purpose, findings, changes made (linked to medication changes), and next review date (future only). The next review date feeds the review-reminder framework.
- **Acceptance criteria:**
  - [ ] An office user can record and list medication reviews in the UI. A past next-review date is refused.
  - [ ] An overdue medication review triggers a reminder.
- **Related:** JRY-80, JRY-94 (settings with no code behind them)
- **Verified:** API (create), code read (no admin caller), UI (settings label) — tested on old API code (before the 47-commit update)
- **Status on updated code (merge 83000607, 6 Dec 2026):** **Still open** — `POST /service-users/<Winifred>/medication-reviews` with `nextReviewDate 2026-11-20` (in the past) returned 201 (`d90eaf55`) with `reviewedById null`. There is still no admin caller of `medication-reviews`.
- **Status on fix branch `fix-mar-append-only` (careflow-api `fced3dbf`, admin `6615492f`; not merged; tested on API :3800, DB `careadmin_fixes`, 9 Dec 2026):** **Fixed on the branch, awaiting merge**:
  - The repro, a review dated 15 Nov with next review 20 Nov, now returns 400 "The next review must be in the future". A review with no reviewer is refused because the reviewer role and name are required.
  - Doris's review by a pharmacist on 9 Dec, with findings, changes and Metformin linked, saved with its next review on 20 Dec. A GP review on 1 Dec with no next date got 30 May 2027 (180-day default).
  - The `medication-review-reminders` job sent 2 reminders: "Medication review overdue — Winifred AgentD-Test" (WARNING, 4 recipients) and "Medication review due soon — Doris Clarke" (INFO). A second run sent none (`alreadySent: 2`).
  - Admin: a new Meds › Medication reviews view, with the list, the next-review status and a form to record a review. The old tab is renamed "MAR review queue". The settings are on Reviews & reminders.
  - Decisions D25 and D26 are on the branch.
  - Not built: a reminder for people on medicines who have never had a review. There is no due date to anchor it to; it is logged as a dashboard follow-up.

### JRY-147 — Record stock movements from deliveries and administrations, or remove the stock page
- **Severity:** Medium
- **Journey stage:** medicine stock
- **Where:** `/medication/stock` (UI "Stock movements"); `MedicationStockRecord` (readers: `medication-overview.service.ts:307`, `medication-reports.service.ts:124`; no writer anywhere)
- **Current behaviour:**
  - The page says "Medication received, used, adjusted and wasted, so counts can be checked against the MAR", and shows 0 Added / 0 Used / 0 Adjusted / 0 Wasted, "No stock movements recorded in this period", after a Given dose at 17:30.
  - The DB has 0 `MedicationStockRecord` rows across the whole organisation. No code creates one, and administrations never decrement stock.
- **Root cause:** A read-only report over a table that has no write path.
- **Why it matters:** Stock reconciliation is how a provider detects missed, double or diverted doses (Reg 12; controlled drugs). The page implies a control that does not exist.
- **Enterprise fix:** Deliveries create "received" movements, each Given or partially given administration creates "used" movements by dose quantity, and adjustments and waste need a reason and a witness. Show a running balance per medicine with a discrepancy alert.
- **Acceptance criteria:**
  - [ ] Recording a delivery of 14 and one Given dose shows +14 / −1 and a balance of 13.
- **Related:** JRY-81 (CD register), JRY-80 pattern
- **Verified:** UI (page text), DB (counts), code read — tested on old API code (before the 47-commit update)
- **Status on updated code (merge 83000607, 6 Dec 2026):** **Still open** — `MedicationStockRecord` count is still **0** after new Given doses at 17:57. No `medicationStockRecord.create/upsert/createMany` exists anywhere in `src`.

### JRY-148 — Check photo consent against the person's recorded consent before a carer photographs their body
- **Severity:** Medium
- **Journey stage:** body map photos
- **Where:** `POST /employee-app/visits/:jobId/body-map/records/:recordId/photos` (`consentStatus` supplied by the carer); wizard `photoConsent: null`; IA question "Will photographs of my skin, wounds or pressure areas be needed?" (unanswered)
- **Current behaviour:** With no standing photo consent recorded (`photoConsent: null`) and the IA consent question unanswered, Amina uploaded a sacrum photo by sending `consentStatus: GRANTED` (`BodyMapPhoto ca1201e4-…`). It was accepted, with no actor recorded (see JRY-137).
- **Root cause:** Consent is a value the uploader asserts on each request and is not checked against the consent record.
- **Why it matters:** Intimate photographs are special-category data and need recorded consent or a best-interests decision (UK GDPR Art. 9; MCA 2005; Reg 11).
- **Enterprise fix:** Refuse a photo upload unless the person has a current photo consent, or a recorded best-interests decision, covering body or wound photos. Record who took the photo and keep the consent reference on the photo.
- **Acceptance criteria:**
  - [ ] Upload returns 403 when no photo consent is on record, whatever `consentStatus` the client sends.
- **Related:** QM-GOV-19 (photo storage)
- **Verified:** carer API (upload 201), DB, code read — tested on old API code (before the 47-commit update)
- **Status on updated code (merge 83000607, 6 Dec 2026):** **Still open** — The wizard reports `photoConsent: null`, but a photo upload with `consentStatus: GRANTED` was accepted with 201 (`f135c6b8`) and `uploadedById null`. Change since the original: the returned URL is now a signed private URL (`/files/private/body-map/photos/<uuid>.png?exp=…&sig=…`, commit `7f32bb19`/`56edd545` family), so the QM-GOV-19 part (public photo URL) looks addressed. Consent is still not checked.

---

### JRY-149 — Never let a user, or a mislabelled notification type, silence missed-visit safeguarding and late-visit alerts
- **Severity:** Critical
- **Journey stage:** Communications: notifications centre and notification preferences
- **Where:** `careflow-api/src/notifications/notifications.service.ts:65-76` (preference lookup), `:130-146` (send refused); `src/safeguarding/safeguarding-missed-visit-alerts.service.ts:84,94-97`; `src/visit-attendance/late-visit-alert.job.ts:194`; `src/ecm/ecm-alert.service.ts:274`; `src/job-allocations/schedule-allocation-notification.hook.ts:304`; `src/schedule-lifecycle-impact/schedule-lifecycle-notification.hook.ts:110`; admin bell → "Notification preferences" (`careflow-admin/src/features/notifications/components/NotificationPreferencesPanel.tsx:78-118`)
- **Current behaviour:**
  - The bell in the admin UI (tab-6, 17:23) listed "Missed visit: safeguarding decision needed — Edith AgentC-Test's visit … has passed with no check-in. Decide whether to raise a safeguarding concern." and "Late visit not started — Doris … 20+ minutes late". In the DB both are stored as `type = SCHEDULE_UNALLOCATED_VISIT`, severity WARNING (CRITICAL when ECM-confirmed). Six different producers (missed-visit safeguarding prompt, late-visit job, ECM alerts, allocation hook, lifecycle impact, office test alerts) all use that one type.
  - The preferences panel lets every user switch off in-app notifications per type, labelled from the enum ("Schedule unallocated visit"). Switching that one row off silently stops the safeguarding decision prompt, late alerts and ECM alerts too. No type is protected; `SECURITY_ALERT` and `INCIDENT_REPORTED` can also be turned off.
  - `notifyUsers` drops opted-out recipients, and if nobody is left it throws `BadRequestException('No recipients have in-app notifications enabled for this type')`. It also throws `'One or more recipient user ids are invalid'` if **any one** recipient is inactive or deleted, which loses the alert for all the other recipients.
  - The missed-visit safeguarding service catches that error, logs it at **DEBUG** ("e.g. everyone has these alerts switched off; still marked below so it is not retried"), and marks the visit as alerted. The decision prompt is lost for good and nothing records it.
  - `notification_preferences` has 0 rows today, so this has not happened yet, but one click by each manager is enough.
- **Root cause:** Notification types describe where a message came from (and one is reused for unrelated safety events), not what it means clinically. Delivery treats every type as optional and personal, with no mandatory class, no escalation when nobody receives it, and an all-or-nothing recipient check.
- **Why it matters:** CQC Reg 12 (safe care) and Reg 13 (safeguarding). A missed visit with no check-in is a possible neglect event. The design lets the prompt to decide on safeguarding disappear without anyone being told, and it leaves no audit trail that can be defended.
- **Enterprise fix:**
  - Give each safety event its own type (MISSED_VISIT_SAFEGUARDING, VISIT_LATE, ECM_ALERT, UNALLOCATED_VISIT, …) with a **criticality class** in the type catalogue: mandatory (cannot be muted, only the sound can), default-on, or optional.
  - Resolve recipients by role and branch from configuration (JRY-127). Skip inactive users one at a time instead of failing the whole send. If no eligible recipient is left for a mandatory type, escalate to the next tier (registered manager, then on-call) and raise a system exception that someone can see.
  - Record each delivery attempt (recipient, outcome, reason) in the delivery log. Never mark a source event as "alerted" when nobody received it.
  - Show the preferences screen in plain words, with mandatory types shown locked and explained.
- **Acceptance criteria:**
  - [ ] Missed-visit safeguarding prompts, late-visit alerts and ECM alerts have distinct types; none uses SCHEDULE_UNALLOCATED_VISIT.
  - [ ] A user cannot switch off in-app delivery of a mandatory type (API returns 400, UI shows it locked).
  - [ ] One inactive user in a recipient list does not stop delivery to the others (test).
  - [ ] When no recipient is eligible for a mandatory alert, it escalates and an exception appears on the dashboard; the source record is not marked alerted.
- **Related:** JRY-127, JRY-129, JRY-70 (alerts not reaching anyone), QM-OPS-08
- **Verified:** UI (bell contents, preferences panel code), DB (`notification.type/severity` for the late and safeguarding titles; `notification_preferences` count 0), API (`GET /notification-preferences`), code read (all producers, `notifyUsers`, safeguarding catch).
- **Status on updated code (merge 83000607, 6 Dec 2026):** **Still open** — Today's notifications created after 17:45 UTC are still all `type = SCHEDULE_UNALLOCATED_VISIT`, including ECM "Short visit" and "Early arrival" alerts, and at 18:20 UTC "Late visit not started — Edith AgentC-Test … 20+ minutes late". `safeguarding-missed-visit-alerts.service.ts:84` and `late-visit-alert.job.ts:194` still use that type. `notifyUsers` still throws on any invalid recipient (`notifications.service.ts:136`) or when nobody has the type enabled (`:145`). The notifications module is unchanged.

### JRY-150 — Provide subject access, rectification, restriction, erasure and retention for people and staff
- **Severity:** Critical
- **Journey stage:** Data subject rights and privacy
- **Where:** `careflow-api/src/service-user-privacy/*` (controller has only communication needs, sharing, consents, exceptions); `DELETE /service-users/:id` (soft delete, `service-users.service.ts:1003`); Settings → General → Privacy (`GeneralSettingsPrivacyPanel.tsx`); RBAC level / role "Privacy Officer"
- **Current behaviour:**
  - Service user profile → "Consent and Privacy" (UI, Iris AgentE-Test) shows Consent record, Information and communication needs, Who we may share information with, and Shared without consent. There is **no** subject access export, rectification request log, restriction flag, erasure or anonymisation action, or retention schedule. `grep` across `src/` and `schema.prisma` finds no SAR, export-everything, anonymise or erasure code. The only retention job is for survey answers (`survey-distribution.job.ts`, `runRetention`).
  - Deleting a person is a soft delete with a reason. The record, documents (still public on disk, see JRY-151), visits, notes, MAR and audit rows are kept forever, and nothing records why they are kept or until when. Status "Deceased" or "Discharged" changes nothing about retention.
  - The seeded **Privacy Officer** role has 18 permissions: `audit_logs.read`, notifications, compliance types (create/delete), `lookups.manage`, `settings.company.update`, `task_catalogue.manage`. It has **no** `service_users.read`, no privacy settings permission and no export. A privacy officer cannot open a person's record, so cannot answer a SAR in the product.
  - Nothing exists for employees either (no export of an employee's HR file, no retention after leaving).
- **Root cause:** Privacy was built as consent and sharing capture on the care record. Data-subject rights and records retention were never modelled as a capability, with no request entity, no data map across schemas and no retention policy engine.
- **Why it matters:** UK GDPR Art. 15–18 and 30, with a one-month SAR deadline; Data Protection Act 2018; NHS Records Management Code of Practice (adult social care records: 8 years after care ends, or after death). CQC Reg 17 (records). Families and former staff routinely ask for their records. Today a provider has to collect them by hand across 100+ tables and cannot show the request was answered on time or in full.
- **Enterprise fix:**
  - `DataSubjectRequest` entity: type (access, rectification, erasure, restriction, objection, portability), subject (service user, contact, employee, candidate, portal user), identity verification, received date, statutory clock with extensions, owner, outcome, and a disclosure record (links to QM-DPC-04).
  - A registered **data map**: each module declares the personal data it holds about a subject kind (visits, notes, MAR, observations, body map and photos, documents and files, assessments, incidents, safeguarding, complaints, surveys, portal account and activity, carer-app records, audit and data-access rows, emails and texts sent). A SAR export (PDF bundle plus machine-readable JSON, with redaction workflow for third-party data) is built from this map, so a new module cannot be left out.
  - Restriction flag that blocks processing other than storage, shown on every screen and in the carer app.
  - Retention schedules per record class and trigger (care ended, death, employment ended, candidate not hired), with legal-hold override and a scheduled job that anonymises or destroys records and logs evidence of destruction.
  - Make "Privacy Officer" a real role: SAR queue, read access to the person's whole record (audited), the privacy settings, and the retention report.
- **Acceptance criteria:**
  - [ ] Office staff can log a SAR for a person and produce one export containing every module registered in the data map (test fails if a module holding `serviceUserId` is not registered).
  - [ ] The SAR, its export and its delivery are in the audit log and the person's disclosure history.
  - [ ] A restricted person cannot be scheduled, messaged or surveyed.
  - [ ] Records past retention are anonymised by a job, with a destruction certificate. Legal hold stops it.
  - [ ] The Privacy Officer role can complete a SAR end to end without Admin rights.
- **Related:** QM-GOV-23 (same gap, quality records only), QM-DPC-04, QM-DPC-08, JRY-54 (death not acted on)
- **Verified:** UI (Consent and Privacy tab, status options, Privacy settings panel), DB (Privacy Officer role permissions), code read (privacy controller, service-users soft delete, grep for SAR/erasure/retention).
- **Status on updated code (merge 83000607, 6 Dec 2026):** **Still open** — The update has no SAR, erasure, anonymisation or retention code (grep of `src` and the schema finds only unrelated survey benchmark matches). The Privacy Officer role still has 18 permissions and none of `service_users.read`, a privacy permission or an export permission.

### JRY-151 — Serve person and staff documents only through an authorised, audited endpoint that honours the document's access level and deletion
- **Severity:** High
- **Journey stage:** Documents
- **Where:** `careflow-api/src/service-user-documents/service-user-document-store.service.ts:132` (`/uploads/...` URL), `:413-430` (soft delete leaves file), `:457-498` (download checks neither access level nor branch); `src/employee-documents/employee-documents.controller.ts:84`, `employee-documents.service.ts:155-180`; admin `ServiceUserDocumentStorePanel.tsx:181-184` ("Open" uses `window.open` on the public URL), `EmployeeDocumentsSection.tsx:324` ("View" likewise)
- **Current behaviour:**
  - Uploaded "AgentE-Test LPA H&W" to Iris in the UI with **Access level = Manager only** (doc `b80f3a63-…`, stored `/uploads/service-users/documents/store/doc-1796577231829-403469828.pdf`).
  - `curl` with **no token**: `http://localhost:3000/uploads/…pdf` → 200 `application/pdf`, `Cache-Control: public, max-age=86400`, `Access-Control-Allow-Origin: *`. Through the admin proxy `/api/uploads/…` → 200 as well.
  - Through the authenticated download endpoint, the Manager-only document downloaded with 200 as **Staff Allocation** (`sa.greenwich`), **Care Coordinator** (`coordinator@`) and a **Branch Admin of another branch** (`branch.admin@`, ALF Private). `accessLevel` is never checked: its only use outside validation is the carer app filter (`employee-app-client-detail.service.ts:467`).
  - "Open" in the document store and "View" on employee documents open the public URL directly, so that viewing is **not audited**. Only "Download" writes the DataAccessLog and AuditLog rows (3 downloads logged at 17:14:28–30; my iframe and curl opens are absent).
  - Deleted documents keep being served. After `DELETE …/document-store/ea56094a-…` ("Document removed") and `DELETE /employees/…/documents/bb80712b-…` ("Document deleted"), both public URLs still return 200. Deletion only sets `deletedAt`, and the file stays on disk at a public path.
- **Root cause:** Document records hold a public static path, and the UI opens that path. Authorisation, the access-level model and deletion all live on the metadata row, but the file itself is served by the generic `/uploads` static mount, which knows none of them.
- **Why it matters:** DNACPR, LPA, MCA and DoLS documents and staff ID and right-to-work documents are special-category data. UK GDPR Art. 5(1)(f) and 32. CQC Reg 17. The access level the screen offers ("Manager only") is a control that does nothing, and anyone with a copied link can still get a document after it is deleted.
- **Enterprise fix:** Store files outside any static root, keyed by an opaque id. Serve them only through `GET /documents/:id/content`, which checks permission, branch scope (JRY-85/87) and the record's access level against the reader's role, logs a VIEW or DOWNLOAD data-access row, and returns `nosniff`, `Content-Disposition` and a restrictive CSP. Or issue short-lived signed URLs from that endpoint. Make "Open" and "View" use it. On delete, move the file to quarantine and purge it after the retention period (JRY-150). Migrate existing `fileUrl` values and remove the `/uploads` mount for these folders.
- **Acceptance criteria:**
  - [ ] No person or employee document is reachable without a valid token (a test walks every stored `fileUrl`).
  - [ ] A Manager-only document returns 403 to Staff Allocation and Care Coordinator roles and to other branches.
  - [ ] Opening or viewing a document writes a data-access row.
  - [ ] A deleted document returns 404 from every route.
- **Related:** QM-GOV-19 (same public mount for governance files), QM-SEC-03, JRY-85, JRY-87, QM-DPC-06
- **Verified:** UI (upload with Manager only, Open/Download menu), network (201 response with `fileUrl`), curl without auth, API as three other roles, DB (DataAccessLog/AuditLog rows for Iris), code read.
- **Status on updated code (merge 83000607, 6 Dec 2026):** **Partly fixed** — **Fixed by `7f32bb19` and `56edd545`:** - The **old** files are no longer public: `/uploads/service-users/documents/store/doc-1796577231829-403469828.pdf`, E's deleted `.html` and the deleted staff file `uploads/employees/documents/1796577305188-864496324.html` now return 404 on :3000, on `/files/uploads/…` and through the :5173 `/api` proxy. - A **new** Manager-only document I uploaded to Iris (`7ae20fd7…`, stored under a UUID name) and a new staff document on Owen (`ee258638…`) also return 404 on their unsigned `/uploads/…` path. API responses now carry signed links (`/files/private/…?exp=&sig=`, about 1 h) served with `Cache-Control: private, no-store` and `nosniff`, as `application/octet-stream`; an HTML file is no longer rendered. - Another branch's admin (`branch.admin@`) gets 404 on the store list and on the download.

### JRY-152 — Record every read of special-category care records, not only the profile and medicines
- **Severity:** High
- **Journey stage:** Audit trail
- **Where:** `GET /service-users/:id` is documented "Service user detail (sensitive — audit logged)" (`service-users.controller.ts:91`) and logs `logDataAccess` plus `SERVICE_USER_PROFILE_VIEWED`. Sub-record controllers for observations, communication notes, medical conditions, contacts, privacy and care plans do not.
- **Current behaviour:** As Super Admin I called `GET /service-users/7572…/{observations,communication-notes,medical-conditions,contacts,privacy,care-plans,medications}` at 17:17:41. DataAccessLog gained **one** row (`ServiceUserMedication VIEW`). The other six reads left no trace. The document store listing and the public-URL "Open" (JRY-151) are not logged either. Only 25 services call `logDataAccess` at all.
- **Root cause:** Read logging is opt-in, added per service by hand, rather than a cross-cutting policy driven by data classification.
- **Why it matters:** UK GDPR Art. 5(2) accountability and Art. 32. NHS DSPT asks for access to care records to be logged and monitored. Without read logs, inappropriate browsing of a person's health conditions or safeguarding notes cannot be detected or investigated, and a SAR (JRY-150) cannot answer "who has seen my record".
- **Enterprise fix:** Classify each endpoint or model (special-category, personal, operational) in one registry. Add a global interceptor that writes a DataAccessLog row (subject id, record type, access type, purpose and branch) for every classified read, batched to avoid noise, with a test that fails when a classified route has no audit. Add per-person "who accessed this record" reporting and anomaly alerts (QM-SEC-10).
- **Acceptance criteria:**
  - [ ] Every GET under `/service-users/:id/**` and `/employees/:id/**` that returns personal data writes one data-access row per request.
  - [ ] A "Record access" view on the person shows who read what and when.
- **Related:** QM-GOV-20 (same, quality module), QM-SEC-10
- **Verified:** API calls and DB (DataAccessLog before and after), code read (grep `logDataAccess`).
- **Status on updated code (merge 83000607, 6 Dec 2026):** **Still open** — As Super Admin I called `GET /service-users/<Iris>/{observations,communication-notes,medical-conditions,contacts,privacy,care-plans,medications}`. It wrote exactly one DataAccessLog row (`ServiceUserMedication VIEW`), the same as before.

### JRY-153 — Let the audit log be filtered by person, employee and user, and keep noise out of it
- **Severity:** High
- **Journey stage:** Audit trail (`/admin/audit`)
- **Where:** `careflow-admin` audit page (filters: search, From, To, IP, module, event type); `careflow-api/src/audit-logs/audit-logs.service.ts:504-523`
- **Current behaviour:**
  - UI: the page offers no service user, employee or "who" filter. Typing "Iris" in the search box sent `GET /audit-logs?search=Iris` → `total: 0`, and the table showed only headers with **no empty-state message**, although the visible rows read "Service User Document Record Deleted for Iris AgentE-Test". Search matches action, module, description, recordType and IP only. Names are added when the page is read, so they cannot be searched.
  - The API already supports `serviceUserId` (returned all 11 of Iris's rows) and `userId`, but the UI does not expose them. Employees have no equivalent: `recordId=<employee>` returns only rows whose record is the employee itself, and the "Employee Document Deleted" row has an empty Item and no employee name.
  - 459 of 1,168 audit rows (39%) are `notification_socket_connected` or `…disconnected`, shown as UPDATE "Notification Socket Disconnected" between real events.
  - Times display correctly in UK time (17:17 for 17:17Z).
- **Root cause:** The viewer was built around module and event type. Subject linkage is a JSON `metadata.serviceUserId` added inconsistently, with no employee subject at all. Transport events are written to the same business audit table.
- **Why it matters:** CQC Reg 17 and UK GDPR accountability. Investigating a complaint, a safeguarding allegation or a SAR starts from "everything that happened to this person or by this member of staff". Today that cannot be done from the screen.
- **Enterprise fix:** Add first-class `subjectType`/`subjectId` columns (service user, employee, contact, portal user), filled by every `logAudit` call and backfilled from metadata. Add UI filters for person, employee and acting user (pickers, branch-scoped, QM-SEC-02). Store a denormalised display name for searching. Show an empty state. Move socket and session telemetry to a separate operational log.
- **Acceptance criteria:**
  - [ ] Choosing a person or employee in the viewer shows every row about them, including sub-records and documents.
  - [ ] Socket connect and disconnect events no longer appear in the business audit log.
  - [ ] An empty result says so.
- **Related:** QM-SEC-02, QM-DPC-01, QM-OPS-16
- **Verified:** UI (filters, search, rows), network (`search=Iris` → 0), API (`serviceUserId` filter → 11), DB (grouped action counts), code read.
- **Status on updated code (merge 83000607, 6 Dec 2026):** **Still open** — `GET /audit-logs?search=Iris` returns `total: 0`, while `serviceUserId=<Iris>` returns 26. `employeeId=` is rejected ("property employeeId should not exist"). `AuditLogPage.tsx` is unchanged since 18 Nov: it still has no person, employee or user filter and no empty state. Socket connect/disconnect rows are 548 of 1,633 (34%) audit rows, and still being written (10 of 222 since 17:45).

### JRY-154 — End idle sessions and cap session length for office users
- **Severity:** High
- **Journey stage:** Accounts and sessions
- **Where:** `careflow-admin/src/features/auth/components/SessionRefresh.tsx:15-60` (refresh on a timer, on tab focus and on reconnect, "so a long idle period can recover on its own"); `careflow-api/src/auth/auth.service.ts:1059,1074,1089` (each refresh issues a new 7-day refresh token)
- **Current behaviour:** The access token lasts 15 minutes, but the admin app refreshes it in the background on an interval whether or not the user is doing anything. Each refresh issues a **new** 7-day refresh token, so a session never ends while the tab stays open, and an idle tab picks up again after up to 7 days. There is no idle timeout, no absolute session lifetime, and no re-authentication for sensitive actions such as exports or role changes (grep finds no idle or inactivity code in either repo). Unsaved work is not lost when the token expires; that part works.
- **Root cause:** The session design keeps the app working on refresh tokens alone. No session policy (idle or absolute) is modelled on the server.
- **Why it matters:** Office PCs in care branches are shared. An unlocked browser gives full access to special-category records with no limit. NHS DSPT, Cyber Essentials and enterprise buyers expect idle lock (typically 15–30 minutes) and an absolute lifetime. UK GDPR Art. 32.
- **Enterprise fix:** Store a server-side session (the `sid` already exists) with `lastActivityAt` and an absolute expiry. Refresh is refused after the organisation's idle limit or absolute limit (configurable per role, stricter for admin and export roles). The client refreshes only on user activity, warns before the idle timeout ("you'll be signed out in 2 minutes; save your work"), keeps drafts in local state, and asks for the password again for sensitive actions.
- **Acceptance criteria:**
  - [ ] With no user activity for the configured idle period, the next API call returns 401 and the app shows the sign-in screen without losing the draft.
  - [ ] No session lasts longer than the absolute limit, whatever the refreshes.
  - [ ] The limits are set in organisation security settings and audited.
- **Related:** QM-SEC-08 (token storage), QM-SEC-04
- **Verified:** code read (both repos), API (login and refresh behaviour, token rotation seen in the `refresh_token_used` audit count of 101).
- **Status on updated code (merge 83000607, 6 Dec 2026):** **Still open** — Logged in as `sa.greenwich`, then called `POST /auth/refresh`. It returned a **new** refresh token with 7.00 days from now, on the same `sid`. There is no idle or absolute limit; auth and `SessionRefresh.tsx` are unchanged.

### JRY-155 — Make the privacy settings act, or remove them
- **Severity:** High
- **Journey stage:** Data subject rights and privacy: linked settings
- **Where:** Settings → General → Privacy (`careflow-admin/src/features/settings/components/GeneralSettingsPrivacyPanel.tsx:99-160`); API `organisation-general-settings.service.ts:213-216,556-561`; `privacy-settings.util.ts`
- **Current behaviour:** The panel offers "Access non active Service Users for [60] Days", "Send privacy officer notification by: Internal system message / Email", and "Who can view information flagged as sensitive?" (Carer/Domestic by default). The values are saved and parsed, but **no code reads them**: `grep` for `nonActiveServiceUserDays`, `sensitiveViewerRoles` and `notifyInternalMessage` finds only the settings DTO, service and util. Non-active service users stay fully readable forever, nothing is "flagged as sensitive" anywhere, and no privacy-officer notification exists.
- **Root cause:** Settings were added from a legacy product screen without the behaviour behind them.
- **Why it matters:** An administrator configuring data minimisation (UK GDPR Art. 5(1)(c)) believes access to discharged people's records ends after 60 days, and that sensitive information is limited by role. Neither is true, and that is worse than having no setting.
- **Enterprise fix:** Implement them as part of JRY-150 and JRY-152: (a) read access to non-active people ends after N days except for roles with an explicit "archived records" permission, audited; (b) a real "sensitive" classification on fields and records, enforced by the API and the carer app; (c) privacy-officer events (SAR received, sharing without consent recorded, breach logged) delivered through the notification pipeline. Until then, remove the panel.
- **Acceptance criteria:**
  - [ ] A Care Coordinator cannot open a person discharged more than N days ago (403 with a clear message); a permitted role can, and it is audited.
  - [ ] Recording "Shared without consent" notifies the privacy officer by the configured channels.
- **Related:** JRY-80, JRY-82, JRY-94 (settings with no code)
- **Verified:** UI (panel), code read (grep).
- **Status on updated code (merge 83000607, 6 Dec 2026):** **Still open** — `nonActiveServiceUserDays`, `sensitiveViewerRoles` and `notifyInternalMessage` are still referenced only in `privacy-settings.util.ts`. No consumer was added.

### JRY-156 — Tell the administrator when a staff login was created without its access level, and do not tell the new user they have it
- **Severity:** Medium
- **Journey stage:** Accounts: giving staff an office login
- **Where:** Employee → Personal Details → Sign-in access (`StaffSignInAccessSection.tsx`); `careflow-api/src/employee-employment/rbac-employment-sync.service.ts:113-121`; `staff-access.service.ts:328-350`
- **Current behaviour:** For Owen AgentE-Test (RBAC level "Privacy Officer") I clicked Switch on → "Switch on and email the link". The response said "We’ve emailed Owen a link to choose a password." The API log shows `WARN [RbacEmploymentSyncService] RBAC sync skipped (admin_level_role_needs_manual_grant)`, and the user was created with `roles: []`. The welcome email (in the log) says "Access level: Privacy Officer". After a password was set, the section showed **"Office login (website) — On"** with no warning, and `GET /auth/me` as Owen returned `roles: [], permissions: []`. The reason ("an administrator must give it in Office users") is written only to the server log. Earlier, Save on the Employment tab without Work area or Role showed inline errors, and the first Switch on attempt returned 400 "Choose an RBAC level on the Employment tab first", which appeared only as a toast. Both are fine.
- **Root cause:** The anti-escalation skip is reported as a log warning, not returned in the access result or stored as pending work.
- **Why it matters:** New staff sign in to an empty application, and the email they receive states access they do not have. Admins have no list of pending grants, which slows onboarding and invites ad-hoc over-granting.
- **Enterprise fix:** Return the sync outcome in `SignInAccessResult` and show it on the card ("Office login on, but no access yet: Privacy Officer is an admin-level role, give it in Office users [link]"). Create a pending-grant task for users holding `roles.manage`. Word the welcome email from the roles actually granted.
- **Acceptance criteria:**
  - [ ] When the sync is skipped, the card shows a warning with a link and the email does not claim the level.
  - [ ] A pending-grant list shows logins with no roles.
- **Related:** QM-SEC-01, QM-GOV-04
- **Verified:** UI (sign-in access card text), network (PUT 400 then 200 bodies), API log (WARN line, mail log), API (`/auth/me`).
- **Status on updated code (merge 83000607, 6 Dec 2026):** **Still open** — I switched Owen's office login back on (`PUT …/sign-in-access {"website":true}`). The response was 200 "The office login is back on. Owen can sign in with the password they already have.", with `website.roles: []` and no warning. The log shows `WARN [RbacEmploymentSyncService] RBAC sync skipped (admin_level_role_needs_manual_grant)` at 22:56:37. Owen's `GET /auth/me` returned `roles: [], permissions: []`. I switched the login off again afterwards.

### JRY-157 — Do not show "Given" for survey contact when the person never agreed
- **Severity:** Medium
- **Journey stage:** Data subject rights and privacy: consent record; Communications: surveys
- **Where:** `careflow-api/src/service-user-privacy/service-user-privacy.service.ts:303-312`
- **Current behaviour:** Iris AgentE-Test, a new person with nothing recorded, shows in Consent and Privacy → Consent record: "Being contacted about surveys | **Given** | No limits recorded. | Survey contact preferences | —". The answer is `GIVEN` whenever no opt-out row exists. The same module's sharing categories define SURVEYS as "Agreed to be asked to take part in our surveys", so the product's own wording treats it as an agreement.
- **Root cause:** An opt-out model (no objection recorded) is shown on the consent record with consent wording.
- **Why it matters:** The consent record is evidence. Showing consent that was never given misleads staff and inspectors, and a person or family who later objects can show the record is wrong (UK GDPR Art. 7(1) demonstrability; PECR for email and text invitations). Surveys are lawfully sent under legitimate interests with a right to object, but the record must say so.
- **Enterprise fix:** Show the lawful basis honestly: "Not asked — surveys sent under legitimate interests; may object" until a choice is recorded. Add "ask" and "record answer" actions. Electronic channels follow PECR rules, consent or soft opt-in, recorded per channel.
- **Acceptance criteria:**
  - [ ] A person with no survey preference shows "Not asked" (or the basis), never "Given".
  - [ ] Recording a choice keeps history like other consents.
- **Related:** —
- **Verified:** UI (Consent and Privacy tab), code read.
- **Status on updated code (merge 83000607, 6 Dec 2026):** **Still open** — My brand-new person Rita Reverify1-Test, with nothing recorded, shows `survey-contact` "Being contacted about surveys" `answer: "GIVEN"`, "No limits recorded." (`service-user-privacy.service.ts:303-312` unchanged).

### JRY-158 — Send flash message alerts only to staff who look after that person's branch
- **Severity:** Medium
- **Journey stage:** Communications: flash messages
- **Where:** `careflow-api/src/service-user-flash-messages/flash-message-notification.hook.ts:33-45,60-110`
- **Current behaviour:** In the UI (profile → Flash message → Add) I saved "AgentE-Test flash: key safe code changed, ask office" for Iris (Greenwich). PUT 200, but the dialog stayed open with no confirmation. The notification "Flash message set — Iris AgentE-Test" went to `om.greenwich`, `ops.greenwich`, `company.admin` **and `manager@careadmin.local`, whose only branch is Croydon Transport**. `managerUserIds()` selects every Admin and Manager in the organisation with no branch filter. No carer allocated to the person is notified (the hook only reaches key worker, named nurse and managers), so carers learn of a flash message only when they open the visit.
- **Root cause:** Recipient resolution by global role, not by branch responsibility. The same pattern appears in several hooks.
- **Why it matters:** UK GDPR Art. 5(1)(f) (need to know): another branch's manager learns a person's name and that a safety message exists. Meanwhile the carers who need the message most, for example about a changed key safe, are not told before they arrive.
- **Enterprise fix:** One recipient resolver for the whole product (role plus branch scope plus relationship to the person; JRY-127). For flash messages, notify the branch team and push to carers allocated in the message's validity window (respecting JRY-149 criticality). Show a confirmation and close the dialog on save.
- **Acceptance criteria:**
  - [ ] No user without scope over the person's branch receives a notification about them (test across all hooks).
  - [ ] Carers with visits while the flash message is active receive it in the carer app.
- **Related:** JRY-85, JRY-127, JRY-77
- **Verified:** UI (flash dialog), network (PUT 200, no toast), DB (notification recipients and their branches), code read.
- **Status on updated code (merge 83000607, 6 Dec 2026):** **Still open, now worse in practice** — I set a flash message on my Merton person Rita (PUT 200). The notification "Flash message set — Rita Reverify1-Test" went to `om.greenwich` and `ops.greenwich` (Greenwich only), `company.admin` and `manager@` (Croydon Transport only). None of them works in Merton, and the Greenwich users now get 404 when they open her record. Only the controller got the scope guard; `flash-message-notification.hook.ts` is unchanged.

### JRY-159 — Record export of personal data from list screens
- **Severity:** Medium
- **Journey stage:** Data subject rights / audit trail
- **Where:** `/service-users` "Export CSV" (`careflow-admin/src/features/service-users/pages/ServiceUsersPage.tsx:489-500`, `utils/service-users-list-export.ts:25-45`); `careflow-api/src/audit-logs/audit-logs.service.ts:433` (`logExport`, called only by platform costs and schedule reports)
- **Current behaviour:** I clicked "Export CSV" on the service users list (17:25). The file is built in the browser (name, date of birth, status, care type, funding, risk level, key worker, named nurse, flash and absence flags…). No API request was made, `export_logs` stayed at **0 rows** and no audit row was written. Only 2 of the product's many exports call `logExport`.
- **Root cause:** Client-side exports bypass the server, and export logging is opt-in per feature.
- **Why it matters:** Bulk extracts are the most common route of data loss. UK GDPR Art. 5(2) and 32; NHS DSPT asks for exports to be recorded and reviewed.
- **Enterprise fix:** Generate every export of personal data on the server through one export service that checks a dedicated `*.export` permission, applies branch scope, writes an ExportLog row (who, what, filters, row count, purpose), and watermarks the file. Show exports in the audit viewer.
- **Acceptance criteria:**
  - [ ] Every export button calls a server endpoint that writes an export log row (a test lists the export buttons).
  - [ ] Users without the export permission do not see the button.
- **Related:** QM-SEC-10, JRY-152
- **Verified:** UI (button, no toast), network (no export request), DB (`export_logs` count before and after), code read.
- **Status on updated code (merge 83000607, 6 Dec 2026):** **Still open** — Code read. The admin export (`service-users-list-export.ts`, unchanged since 18 Nov) still builds the CSV in the browser as a `Blob`, with no API call. `logExport` is still called only by platform costs and schedule reports. I did not click Export in the UI, because that downloads a file.

### JRY-160 — Reject unsupported uploads with a clear message, not "File is required" or a 500
- **Severity:** Low
- **Journey stage:** Documents
- **Where:** `service-user-document-store.controller.ts:52-55,121` (file filter returns false, then "File is required"); `employee-documents.controller.ts:66-84` (filter false, then `file.filename` on undefined)
- **Current behaviour:** API upload of `note.txt` (text/plain) to the person's document store → 400 "File is required". The same file to `POST /employees/:id/documents` → **500** `{"message":"Cannot read properties of undefined (reading 'filename')"}`, logged as `ERROR [HttpExceptionFilter] TypeError …` at 22:15:04 and 22:15:11 local. The admin UI blocks these types itself ("Choose a PDF, Word, JPEG or PNG file."), so office users do not see it, but integrations, the carer app and scripts do. Size limit works: 11 MB → 400 "File too large".
- **Root cause:** The multer filter rejects silently, and handlers assume the file exists.
- **Why it matters:** Misleading errors and raw stack messages in responses (QM-SEC-07).
- **Enterprise fix:** Part of the platform upload service (QM-SEC-03): typed rejection "This file type is not accepted: allowed PDF, JPEG, PNG, WebP" as 415, with no handler running on a missing file.
- **Acceptance criteria:**
  - [ ] Unsupported type → 415 with allowed types listed, on every upload endpoint (parameterised test).
- **Related:** QM-SEC-03, QM-SEC-07
- **Verified:** API (curl), API log, UI (client-side rejection text).
- **Status on updated code (merge 83000607, 6 Dec 2026):** **Still open** — A `text/plain` upload to the person document store returns 400 "File is required". The same file to `POST /employees/:id/documents` returns **500** "Cannot read properties of undefined (reading 'filename')", logged as `ERROR [HttpExceptionFilter] TypeError` at 22:55:22. The staff document upload also still accepts an HTML file declared as `application/pdf` (stored as `….html`). It is now served as octet-stream with nosniff, so it no longer runs in the admin origin. I deleted it afterwards.

### JRY-161 — Record emails written to the log as "not sent", not "SENT"
- **Severity:** Low
- **Journey stage:** Communications: email when mail is not configured
- **Where:** `careflow-api/src/mail/mail.service.ts:385-390` (log mode returns a message id); Message delivery page (`/message-delivery`); `staff-access.service.ts:337`
- **Current behaviour:** Locally `MAIL_MODE=log` (expected; production validation refuses log mode, `config/mail-from.validation.spec.ts:37`). The welcome email to Owen was only written to the API log (`[MAIL log] to=agente-test.owen@example.test …`, with the full set-password link in a DEBUG line). Yet the UI said "We’ve emailed Owen a link", the delivery log row is `channel EMAIL, outcome **SENT**`, and the Message delivery page header says "Everything is sent to everyone as normal." By contrast, the text-message test says "written to the log only: no text provider is set up".
- **Root cause:** Log mode is treated as a successful send.
- **Why it matters:** In any non-production environment (training, UAT, demo) staff are told people were emailed when they were not, and the delivery log that is meant to be evidence is wrong. Low, because production cannot run in log mode.
- **Enterprise fix:** Return `outcome: LOGGED_ONLY` from log mode, record it as such, show a banner on Message delivery ("Email is not connected: messages are written to the server log only"), and word user messages accordingly. Never write one-time links to logs, even at DEBUG.
- **Acceptance criteria:**
  - [ ] In log mode, the delivery log shows "Logged only" and the staff-access message says the email was not sent.
- **Related:** —
- **Verified:** UI (staff-access message, Message delivery page), API (`/message-delivery/log`), API log, code read.
- **Status on updated code (merge 83000607, 6 Dec 2026):** **Still open** — I switched on Kofi's Care app access, and the response said "We've emailed Reverify1-Test Kofi a link…". The log shows only `[MAIL log] to=reverify1-test.kofi@example.test`, yet `/message-delivery/log` records `EMAIL staff-welcome-app outcome "SENT"`. The DEBUG mail body still contains the full `…/app/set-password?token=…` link. I switched access off again afterwards.

---

### JRY-162 — Report lost and declined enquiries by reason and period, from the server summary
- **Severity:** Medium
- **Journey stage:** enquiry outcome / management reporting
- **Where:** `/crm` board (`careflow-admin/src/features/crm/pages/EnquiryBoardPage.tsx:45-57, 356-372`); `GET /crm/enquiries/summary` (`careflow-api/src/crm/crm.service.ts:398-431`); `useEnquirySummary` (`careflow-admin/src/features/crm/hooks/useCrm.ts:33-38`) is never used.
- **Current behaviour:**
  - I marked my referral ENQ-2026-0002 Lost with "We had no capacity" (UI, `POST …/move` 201). The board shows only Total / Open / Won / Win rate "50% · 1 won · 1 lost" / Follow-ups due. It never shows lost reasons anywhere.
  - The API summary does compute `lostByReason`, but the board ignores the API and works out its own figures in the browser from the list (`pipelineSummary(rows)`). `useEnquirySummary` is dead code; nothing calls it.
  - Neither the API nor the board has a date range. Win rate and lost counts are all-time only, so nobody can answer "why did we lose referrals last quarter" or "how many did we turn down for no capacity this month".
  - There is no stage or outcome for "waiting list", and no way to tell a provider decline ("We had no capacity", "We could not meet the care needs") from a person's or commissioner's choice ("Chose another provider", "Funding declined"). Both land in one LOST bucket.
- **Root cause:** Pipeline reporting is a client-side count of board cards, not a reporting query. Outcome reasons are one flat enum with no "who declined" dimension and no time dimension.
- **Why it matters:** Unmet need and provider declines ("no capacity") are capacity-planning and commissioning evidence. Councils ask for them in contract monitoring, and CQC Well-led asks how the service knows its capacity. They cannot be reported.
- **Enterprise fix:** Put a CRM reporting endpoint behind the board, with a period, branch, kind (enquiry/referral) and source filter. It returns conversion by stage, lost by reason, and declined-by-provider vs withdrawn-by-person vs funding-declined, plus time-to-decision. Show it on the board and in Reports with a CSV export. Add a governed "waiting list / unable to place now" outcome with a review date (see JRY-164).
- **Acceptance criteria:**
  - [ ] The CRM board shows lost counts by reason for a chosen period and branch, and the figures equal a DB count for the same filters.
  - [ ] Provider declines are reported separately from the person's or funder's decisions.
- **Related:** SSOT-19
- **Verified:** UI (board text after the move), network (`/move` 201), DB (`lostReasonCode=NO_CAPACITY`), code read.
- **Status on updated code (merge 83000607, 6 Dec 2026):** **Still open** — The board still computes its figures in the browser (`pipelineSummary`; `useEnquirySummary` unused) with no period filter. The board now reads "Win rate 100% · 5 won · 0 lost" after my referral was moved LOST → WON. `/crm/enquiries/summary` still accepts only `locationId`.
- **Status on batch 4 code (merge e97220b8, 7 Dec 2026):** **Still open** — Board still "WIN RATE 100% · 5 won · 0 lost" from `pipelineSummary(rows)` in the browser (`EnquiryBoardPage.tsx:47, 251`); `useEnquirySummary` still unused; `GET /crm/enquiries/summary?from=2026-12-01&to=2026-12-07` → 400 "property from should not exist". No provider-decline vs person-choice split. Repro steps: `coordination/jry-batch4-reverify.md`.

### JRY-163 — Answer the referrer when a professional referral is declined or closed
- **Severity:** High
- **Journey stage:** referral decision
- **Where:** `POST /crm/enquiries/:id/move` (`careflow-api/src/crm/crm.service.ts:747-801`); referral detail page "Mark as lost" panel.
- **Current behaviour:** My REFERRAL ENQ-2026-0002 is from "AgentF-Test Royal Borough of Greenwich ASC", with referrer email agentf-sw@example.test and reference AGF-REF-001. I marked it Lost with "We had no capacity". The only effects are `stage=LOST`, `lostReasonCode=NO_CAPACITY`, one event "Moved to LOST — We had no capacity" and an audit row.
  - Nothing is sent to the referrer, and no reply is drafted.
  - There is no task to inform the commissioner.
  - The UI does not offer or remind about a response, and has no field for "referrer informed on / how".
  - The only decline-reply path is in the referral mailbox (`referral-automation.service.ts:902-912`), and it works the other way round: an email decline sets the enquiry LOST. A referral typed in, phoned in or reopened in the CRM never gets an answer.
- **Root cause:** The referral outcome is a Kanban move. It is not a case decision with a required notification to the referring organisation.
- **Why it matters:** Commissioners and hospital discharge teams need a timely yes or no to place the person elsewhere. A silent decline delays care and hospital discharge (Care Act s.2 and s.4 duties sit with the council; provider frameworks require response SLAs). It also leaves no evidence of the response if the decision is challenged.
- **Enterprise fix:** Make the decision on a referral one command. It records the decision, the reason, and who told the referrer, when and how. It generates a decline or acknowledgement message from a template, in the thread when there is one, otherwise to the referrer's email, and keeps it held for manager approval when settings require. It creates a task if the referrer has not been told within the SLA. Report "declined, referrer not yet informed".
- **Acceptance criteria:**
  - [ ] Closing a REFERRAL as Lost or declined requires either a sent or recorded response to the referrer or a reason why not, and the response is on the referral timeline.
  - [ ] A referral closed without a response appears on a "referrer not informed" list after the configured SLA.
- **Related:** JRY-05, JMAP-15
- **Verified:** UI, network, DB (enquiry and events), code read.
- **Status on updated code (merge 83000607, 6 Dec 2026):** **Still open** — I marked my REFERRAL ENQ-2026-0006 (referrer "ReverifyB-Test Borough ASC") Lost with NO_CAPACITY. The only effect was the event "Moved to LOST — We had no capacity": no message to the referrer, no task, no notification (DB count 0). No commit touched `move`.
- **Status on batch 4 code (merge e97220b8, 7 Dec 2026):** **Still open** — Marking ENQ-2026-0008 (REFERRAL, referrer r4-dc@example.test) Lost "We had no capacity" in the UI: the panel asks only for a reason and details; the only effects are event "Moved to LOST — We had no capacity" and audit `enquiry_stage_changed`. No message, task or notification. Repro steps: `coordination/jry-batch4-reverify.md`.

### JRY-164 — Stop quoting, admitting and "winning" an enquiry that was closed as lost, and clear the lost reason on reopen
- **Severity:** High
- **Journey stage:** enquiry outcome → quote → admission
- **Where:** `quotations.service.ts:1208-1260` (`create`: no stage check); `:2925-2975` (`createServiceUserFromQuote`); `crm.service.ts:965-1060` (`activateServiceUser` sets WON with no LOST check); detail page actions on a Lost enquiry.
- **Current behaviour:**
  - After ENQ-2026-0002 was Lost ("We had no capacity"), the detail page still offered "Start full initial assessment", "Create quotation", "Mark as won" and "Create service user".
  - Through the API I created quotation EQ-2026-0004 V1 on the Lost enquiry, approved it, recorded it as sent by post, and recorded it as accepted. The enquiry stayed **LOST** throughout, with an open sent quote.
  - `POST …/versions/9a5cc1c3…/service-user` then created ACTIVE service user `cb6ee557-7fdc-4a4d-af5d-1e0988284be3` and moved the enquiry to WON. The DB now holds `stage=WON, lostReasonCode=NO_CAPACITY`.
  - `GET /crm/enquiries/summary` now reports `won:3, lost:0, winRate:100`. The original "no capacity" decline has disappeared from reporting, and the won record still carries a lost reason.
  - Nothing asked for a reason to reopen, and there is no "reopened" event.
- **Root cause:** Stage is a free label with no invariants (SSOT-19). Quote and admission commands do not check the enquiry's lifecycle, and `move`/`activate` never clear `lostReasonCode`.
- **Why it matters:** A person the provider declined for lack of capacity can be admitted by a side route, with nobody checking capacity. Lost and declined history, which is evidence of unmet need, is silently rewritten.
- **Enterprise fix:**
  - Quote, assessment and admission commands refuse a LOST enquiry.
  - Reopening is an explicit command with a reason and a manager role. It clears or archives the lost outcome into history and records "Reopened from Lost: <reason>".
  - Reports count outcomes from the event history, so a later change does not erase an earlier decision.
- **Acceptance criteria:**
  - [ ] Creating a quotation or a service user on a LOST enquiry returns 409 with "Reopen the enquiry first".
  - [ ] Reopening needs a reason, writes an event, and a WON enquiry never carries a lost reason.
- **Related:** SSOT-19 (stage movable at will; this adds the quote and admission paths and the stale reason)
- **Verified:** UI (actions offered on the Lost referral), API (quote create, approve, send, accept, service-user all 201), DB, code read.
- **Status on updated code (merge 83000607, 6 Dec 2026):** **Still open** — On LOST ENQ-2026-0006, `POST …/quotations` returned 201 (EQ-2026-0007 created). `move` to WON returned 201. The DB now holds `stage WON, lostReasonCode NO_CAPACITY`, with events Lost → Quote created → Won and no reopen reason.
- **Status on batch 4 code (merge e97220b8, 7 Dec 2026):** **Partly fixed** (RP-05 `93aba9c8`, RP-06 `9ad32766`, RP-10) — Now refused on a Lost enquiry: `/move` to NEW → 409 `ENQUIRY_LOST_REOPEN`; `/move` to WON → 400; convert → 409; quote acceptance → 409 "This enquiry is lost. Reopen it before recording…". Reopen needs `crm.enquiries.reopen` (coordinator → 403), reason ≥ 10 (om.greenwich "short" → 400); a proper reopen cleared `lostReasonCode` and wrote audit `enquiry_reopened` with old values and the reason. Still failing: Repro steps: `coordination/jry-batch4-reverify.md`.

### JRY-165 — Keep personal data of enquiries that do not convert only as long as needed, then erase or anonymise it
- **Severity:** Medium
- **Journey stage:** enquiry outcome (data retention)
- **Where:** `crm.service.ts:1296-1321` (`remove` is a soft delete); no retention job in `careflow-api/src/jobs/job-catalogue.ts` (retention there applies to job-run rows only); `Enquiry` model (`schema.prisma:17134-17214`).
- **Current behaviour:**
  - A lost enquiry keeps its full name, date of birth, address, the referrer's and family's names, phones and emails, care needs text, events and referral attachments indefinitely. Nothing has an expiry date.
  - "Delete" only sets `deletedAt`/`isActive=false`; the data stays in the table.
  - There is no retention setting for non-converted enquiries, no anonymisation, and no erasure-request path.
  - The `ReferralEmail` rows (thread, extraction, AI text) are also kept.
- **Root cause:** There is no retention schedule for the CRM domain.
- **Why it matters:** UK GDPR Art. 5(1)(e) (storage limitation) and Art. 17 (erasure). Health data about people who never became clients has no lawful basis to be kept indefinitely.
- **Enterprise fix:** A retention policy per record class: for example, non-converted enquiries and referral emails anonymised N months after close, a configurable N, and a legal-hold flag. Run a scheduled anonymisation job that writes an audit entry. Add an erasure-request workflow. Keep only de-identified outcome facts for reporting (JRY-162).
- **Acceptance criteria:**
  - [ ] A lost enquiry older than the configured period has no direct identifiers left, and its outcome still counts in reports.
  - [ ] An erasure request removes the person's data from the enquiry, events, attachments and referral email, with an audit record.
- **Related:** none found in the logs
- **Verified:** DB (lost enquiry intact), code read.
- **Status on updated code (merge 83000607, 6 Dec 2026):** **Still open** (code read and DB) — There is still no retention or anonymisation job for enquiries or referral emails, and delete is still a soft delete.
- **Status on batch 4 code (merge e97220b8, 7 Dec 2026):** **Still open** (code read and DB) — No retention or anonymisation job in `jobs/job-catalogue.ts` for enquiries or referral emails; `CrmService.remove` still soft-deletes (`deletedAt`, `isActive false`). Repro steps: `coordination/jry-batch4-reverify.md`.

### JRY-166 — Allow only one accepted quotation per enquiry
- **Severity:** High
- **Journey stage:** quote acceptance → admission
- **Where:** `quotations.service.ts:2340-2400` (`recordResponse` ACCEPTED supersedes only versions of the same quotation); `create` (`:1208-1230`) only flips `isCurrent` on older quotations.
- **Current behaviour:** On my enquiry ENQ-2026-0003 (`a7d22bb8`):
  - EQ-2026-0002 V1 (£28/h, 3.5 h, £98/wk) was sent, then revised to V2 (£30/h, two visits, 8.75 h, £262.50/wk) and sent. V1 became SUPERSEDED, and accepting V1 was correctly refused: `409 "A response cannot be recorded on a superseded quotation"`. The UI hides the response form on V1 ("Replaced by a newer version").
  - I then created a second quotation, EQ-2026-0003 V1 (£25/h, weekday lunch, £62.50/wk), approved it and recorded it as sent, while EQ-2026-0002 V2 was still out with the family.
  - I accepted EQ-2026-0002 V2 in the UI (`POST …/responses` from the Responses tab), then accepted EQ-2026-0003 V1 (API, 201 "Response recorded").
  - The DB now has **two ACCEPTED versions** on one enquiry: £262.50/wk (`isCurrent=false`) and £62.50/wk (`isCurrent=true`).
  - Neither page warns that another quotation is open or accepted. The conversion page for EQ-2026-0002 V2 ("Create service user") made service user `e8ba2dcb` from the *non-current* quotation without mentioning the other accepted one.
  - Converting the second accepted quote into a care package was refused only by an unrelated hours check: "Weekly contracted hours must match the service user's current hours (8.75h)".
- **Root cause:** Acceptance and supersession are scoped to one quotation, not to the enquiry. `isCurrent` is a display flag that no command enforces.
- **Why it matters:** The contract with the client is ambiguous. Two accepted prices exist for one person (£262.50 and £62.50 a week). Billing and any future quote-to-billing carry-over can pick the wrong one, and the client can dispute charges.
- **Enterprise fix:** An enquiry may have at most one ACCEPTED version (a partial unique index or a transactional check). Accepting one version supersedes or withdraws every other open quotation on the enquiry, with an event. Show "Another quotation (EQ-…) is open with the client" on the quote and conversion pages. Conversion uses only the enquiry's single accepted version.
- **Acceptance criteria:**
  - [ ] Recording acceptance on a second quotation of the same enquiry is refused, or withdraws the first with a confirmation and an event.
  - [ ] Every other open quotation becomes Superseded or Withdrawn when one is accepted.
- **Related:** SSOT-13, SSOT-14, JMAP-11
- **Verified:** UI (V1 superseded view, V2 accept, conversion page), API, DB (version statuses), code read.
- **Status on updated code (merge 83000607, 6 Dec 2026):** **Still open, and worse** — On ENQ-2026-0005, EQ-2026-0005 V1 (£91/wk) and EQ-2026-0006 V1 (£50/wk) were both accepted. - After conversion, I revised EQ-2026-0005 to V2 (£105/wk) and recorded it as sent and accepted. V1 stayed ACCEPTED (not superseded), so the enquiry now has **three** ACCEPTED versions. - Conversion from EQ-2026-0005 V1 silently carried that version into billing, with no mention of the other accepted quote.
- **Status on batch 4 code (merge e97220b8, 7 Dec 2026):** **Fixed** (RP-06 `9ad32766`, data fix `3e6e0523`) — On ENQ-2026-0007 I accepted EQ-2026-0008 V1 (UI), then created, approved, sent and accepted EQ-2026-0009 V1 (API create/approve/send, UI accept). Result: EQ-2026-0008 V1 **SUPERSEDED**, EQ-2026-0009 V1 ACCEPTED, `Enquiry.acceptedQuotationVersionId = b3a77e5f-…`, EQ-2026-0009 the current quotation, timeline "Accepted quote superseded — EQ-2026-0008 V1 replaced by EQ-2026-0009 V1". Converting from the superseded version → 409. Remaining UX gap (not a criterion failure): the Responses tab of EQ-2026-0009 gave no warning that recording Accepted would replace an accepted quote; it was replaced without a confirmation.

### JRY-167 — Match phone numbers whatever their formatting in duplicate detection
- **Severity:** Medium
- **Journey stage:** enquiry (duplicate detection)
- **Where:** `crm.service.ts:447-519` (`duplicates`: DB pre-filter `contactPhone: { contains: phoneTail }` on the raw stored string); `DuplicateWarning.tsx`.
- **Current behaviour:**
  - Enquiry ENQ-2026-0003 stores `contactPhone "07700 900123"`, with a space, as typed in the form. `GET /crm/enquiries/duplicates?phone=07700900123` does **not** return ENQ-2026-0003, because the tail "0900123" is not a substring of "07700 900123".
  - The same query did return service user Margaret Hughes, another branch, whose mobile is stored without spaces. The match depends on how someone typed the number, not on the number.
  - The name and DOB match worked in the UI: typing "AgentF-Test / Quoteperson / 21/07/1938" showed "This person may already be on the system — ENQ-2026-0003 (Won), AgentF-Test Quoteperson · born 21/07/1938", and the form allowed saving (ENQ-2026-0004 created).
  - "Quote-person" (hyphen), "AgentF" (shortened first name) and DOB 22/07 (one-day typo) all returned nothing.
  - The postcode is never sent to the check.
- **Root cause:** Phone numbers are stored as free text and compared by substring before normalisation, and only exact equality is used for names.
- **Why it matters:** Duplicate records split care history (SSOT-03). This defect makes the phone route unreliable even for identical numbers.
- **Enterprise fix:** Store E.164-normalised phone numbers in a separate column (indexed) and compare normalised values. Include postcode and normalised or phonetic names in the person-match service (JMAP-10).
- **Acceptance criteria:**
  - [ ] An enquiry with phone "07700 900123" is found by "07700900123", "+44 7700 900123" and "07700-900123".
- **Related:** SSOT-03, JMAP-10 (the name/DOB rules and advisory-only behaviour are logged there; the formatting defect is new)
- **Verified:** UI (warning shown), API (duplicates queries), DB (stored phones), code read.
- **Status on updated code (merge 83000607, 6 Dec 2026):** **Still open** — ENQ-2026-0005 stores `contactPhone "07700 900456"`. `/crm/enquiries/duplicates?phone=` with "07700900456", "+447700900456", "07700-900456" and even "07700 900456" itself all returned no enquiry. The tail "0900456" is never a substring of the stored text with the space.
- **Status on batch 4 code (merge e97220b8, 7 Dec 2026):** **Still open** — ENQ-2026-0008 `contactPhone "07700 900888"` (open, CONTACTED): `/crm/enquiries/duplicates?phone=` with `07700900888`, `07700-900888` and `07700 900888` all return `enquiries: []`. Name + DOB does match. Repro: create a referral with a spaced phone, query duplicates as above. Repro steps: `coordination/jry-batch4-reverify.md`.

### JRY-168 — Count a visit once, from one definition, on every home-dashboard tile, and judge "on time" against the tolerance
- **Severity:** High
- **Journey stage:** management reporting (home / call monitoring)
- **Where:** Home "Right now" tiles (`HomeOverview.tsx:447-449` for "Visits needing carers"); `GET /ecm/visits/live-dashboard` (`ecm-visits.service.ts:1630-1658` `isCompletedEvaluation` / `completionPunctuality`, `:1660-1720` summary); `GET /dashboard/operations-overview` (`operations-overview.service.ts:145-163`); `GET /schedule-timelines/jobs/day-timeline`.
- **Current behaviour (6 Dec, All locations, about 17:20 UTC):**

  | Figure on screen | Shown | Recomputed from DB / API | Query |
  |---|---|---|---|
  | Visits today (Right now) | 27 | 26 not cancelled (4 COMPLETED, 21 ALLOCATED, 1 NEEDS_ATTENTION) + 1 CANCELLED; operations-overview says `visitsToday: 26` | `scheduledJob.groupBy status where scheduledStartDateTime in [2026-12-06Z, 2026-12-07Z)` |
  | "5 done" | 5 | 4 COMPLETED jobs; the 5th is job `9c7d0405` (Edith AgentC-Test 18:00), status **CANCELLED**, counted done because it has a check-out | live-dashboard `visits[]` with buckets |
  | "80% on time" | 80% | 4 of 5 counted on time, including Margaret (`7decfe66`, checked in 00:12 for 08:00, **467 min early**), Finley (`bbfa652f`, 231 min early) and the cancelled Edith visit (166 min early). Against the configured early tolerance (10 min) at most 1 of 4 completed visits is on time | `startVarianceMinutes` in the live response |
  | Visits needing carers (today) | 2 | 1 open under-staffed visit (`8faf26bb`, NEEDS_ATTENTION). The 2nd is the CANCELLED `9c7d0405`, flagged `underAllocated/needsCover`. operations-overview says `unfilledToday: 1` | day-timeline jobs filtered `underAllocated \|\| needsCover` |
  | Visits needing attention (Care Operations) | 457 | operations-overview `cover.needsAttention` 420 (NEEDS_ATTENTION in the next 28 days); the tile uses housekeeping `jobs-needing-attention` total. Two "needs attention" figures, two definitions, same label | `GET /dashboard/operations-overview`, `GET /scheduled-jobs-housekeeping/jobs-needing-attention` |

  - `completionPunctuality` treats `EARLY_ARRIVAL` as on time whatever its size. The code comment says "Early counts as on time". A visit "done" 8 hours early therefore raises the on-time percentage.
- **Root cause:** Each tile computes its own figure from a different source (live ECM evaluations, the day timeline, a raw SQL overview, the housekeeping list), each with its own status rules. There is no shared visit-outcome definition, and punctuality ignores the early-arrival tolerance.
- **Why it matters:** Managers and commissioners read these as delivery KPIs. Counting cancelled and wildly early visits as delivered on time overstates performance and hides visits that may not have happened as planned (CQC Safe / Well-led; council ECM contract KPIs).
- **Enterprise fix:** One visit-outcome service (planned / delivered / cancelled / missed / unfilled, with ECM punctuality judged against the resolved early and late tolerances) used by every tile, report and export. Early beyond tolerance is its own class, "early (exception)", and is not on time. Every tile links to the list that produces its number.
- **Acceptance criteria:**
  - [ ] For a day, "Visits today", "done", "needing carers" and the operations overview agree with one DB query.
  - [ ] A visit started more than the early tolerance before plan is not counted on time.
  - [ ] A cancelled visit is never counted as done or as needing a carer.
- **Related:** JRY-121 (the delivered-then-cancelled job is the cause of the 5th "done"), JRY-40 (client-side timing)
- **Verified:** UI (home text), network (live-dashboard, operations-overview, day-timeline responses), DB, code read.
- **Status on updated code (merge 83000607, 6 Dec 2026):** **Still open** — `completionPunctuality` still treats any early arrival as on time (`ecm-visits.service.ts:1639`). Live dashboard now reports `completed 12, completedOnTime 10, 90.9%`, including my visits started 9 min to 5 h early.
- **Status on batch 4 code (merge e97220b8, 7 Dec 2026):** **Still open** (code read) — `ecm/ecm-visits.service.ts:1639-1646` still "Early counts as on time" (`EARLY_ARRIVAL` → on time). No batch 4 change. Repro steps: `coordination/jry-batch4-reverify.md`.

### JRY-169 — Show past undelivered visits as missed, not "Pending", in the weekly overview, and apply the branch filter
- **Severity:** Medium
- **Journey stage:** management reporting (home)
- **Where:** Home "Weekly Visits Overview" (`careflow-admin/src/features/home/pages/HomePage.tsx:80-110`).
- **Current behaviour:**
  - The widget shows "30/11/2026 – 06/12/2026: 47 Total, 4 Completed, 43 Pending".
  - DB for the same week: 4 COMPLETED, 1 CANCELLED, 1 NEEDS_ATTENTION, 41 ALLOCATED. Twenty of those are on **5 Dec** with no check-in at all. ECM for 5 Dec reports `potentialMissed: 20, confirmedMissed: 0`.
  - "Pending" = total − completed, so it includes a cancelled visit and 20 visits from yesterday that never happened. These disappear from "Missed visits today" at midnight and appear nowhere as missed on the home page.
  - The widget calls `day-timeline?date=…&limit=200` per day with no `locationId`. It ignores the header branch filter (HomePage does not use `useGlobalLocationScope`) and undercounts any day with more than 200 visits, because it uses `jobs.length` instead of `meta.total`.
- **Root cause:** A client-side aggregate with no outcome model (JRY-168), no scope parameter, and pagination treated as the full set.
- **Why it matters:** Twenty undelivered visits in one day read as "pending". Missed care is under-reported on the main screen.
- **Enterprise fix:** Serve the weekly figures from the visit-outcome service (JRY-168), scoped by the header branch, with past visits classified as delivered, missed, cancelled or unresolved. Never page-limit a total.
- **Acceptance criteria:**
  - [ ] Past visits with no attendance appear as missed or unresolved, never as pending.
  - [ ] Choosing a branch changes the weekly figures, and they match the DB for that branch.
- **Related:** JRY-129
- **Verified:** UI, network, DB, code read.
- **Status on updated code (merge 83000607, 6 Dec 2026):** **Still open** (code read only; I did not load the home page) — `HomePage.tsx:94` still calls `getJobsDayTimeline(date, { limit: 200 })` per day, with no `useGlobalLocationScope`. No commit touched it.
- **Status on batch 4 code (merge e97220b8, 7 Dec 2026):** **Still open** (code read) — `HomePage.tsx:94` still `getJobsDayTimeline(date, { limit: 200 })` with no branch scope. Repro steps: `coordination/jry-batch4-reverify.md`.

### JRY-170 — Make the branch filter work on scheduling reports and keep branch users inside their branch
- **Severity:** High
- **Journey stage:** management reporting (scheduling reports / capacity)
- **Where:** `/scheduling/report` (`SchedulingReportPage.tsx:150-165` sends the header `locationId`); `careflow-api/src/scheduling/schedule-report-query.util.ts:40-64` (`locationId` filters `scheduleArea.locationId`); `schedule-reports.service.ts:445-520` (`employeeCapacity`: employees never filtered by branch or by the actor's scope).
- **Current behaviour:**
  - All 173 jobs for 7–13 Dec have `scheduleAreaId = null`. Their service users are in Greenwich (54), Haringey (64), Merton (40) and `ca3bf765` (15).
  - `GET /schedule-reports/scheduled-jobs-status?dateFrom=2026-12-07&dateTo=2026-12-13&locationId=<Greenwich>` returns `countsByStatus: {}`, `total: 0`.
  - `employee-capacity` with `locationId` Greenwich or Merton returns all 9 staff (including the Merton employee) with **0 hours each**. Without a filter it returns Eleanor 29.5, Sophie 27, Amina 21.5, and so on.
  - Choosing a branch in the header therefore empties every scheduling report.
  - Logged in as `om.greenwich@careadmin.local` (assigned only to Greenwich; the service-user list shows 14), `scheduled-jobs-status` for the same week returns 167 jobs, including Michael Patel (Merton), Robert Chen and Enid Morrison (Haringey) and Fatima Al-Rashid. `employee-capacity` returns all 9 staff, including the Merton employee.
- **Root cause:** Report branch scoping uses the schedule area's branch instead of the service user's or the visit's branch. Report services take `userId` but apply no organisation-scope `where`. Employee rows are never scoped.
- **Why it matters:**
  - Wrong figures whenever a branch is chosen.
  - A branch manager can read other branches' clients' names and visit times: a UK GDPR Art. 5(1)(f) / Art. 32 breach of need-to-know.
- **Enterprise fix:** One scope builder for reports: the visit's branch is derived from the service user (SSOT-21), and the actor's assigned branches are always intersected with the requested branch. Scope employees by employment branch. Add contract tests per report for "branch user sees only their branch".
- **Acceptance criteria:**
  - [ ] With branch X selected, every scheduling report equals a DB count of visits whose service user is in X.
  - [ ] A branch-assigned user never receives rows for another branch's service users or staff from any `/schedule-reports/*` endpoint.
- **Related:** JRY-85, JRY-87 (same pattern on sub-records), SSOT-21
- **Verified:** API (as admin and as om.greenwich), DB (jobs by service-user branch and area), code read. UI: the report page passes the header branch (code read). I did not switch the shared header branch selector, because it is persisted in shared localStorage and would change other testers' tabs.
- **Status on updated code (merge 83000607, 6 Dec 2026):** **Still open** — `scheduled-jobs-status` 7–13 Dec with `locationId` Greenwich gave `total 0`. - As `om.greenwich` with no filter it gave 169 jobs, including Michael Patel (28), Robert Chen (21), Enid Morrison (10) and Fatima Al-Rashid (15). - `employee-capacity` for om.greenwich still lists all staff.
- **Status on batch 4 code (merge e97220b8, 7 Dec 2026):** **Still open** — For 14–20 Dec, Greenwich service users have 53 jobs (DB, by service-user branch). `GET /schedule-reports/scheduled-jobs-status?dateFrom=2026-12-14&dateTo=2026-12-20&locationId=1df48044-…` → `total 0`. As om.greenwich with no filter → 148 jobs (`UNALLOCATED 1, ALLOCATED 9, NEEDS_ATTENTION 138`), i.e. every branch (DB: Greenwich 53, others 12 + 61 + 36). Repro steps: `coordination/jry-batch4-reverify.md`.

### JRY-171 — Plan capacity from demand and availability, not only allocated hours
- **Severity:** Medium
- **Journey stage:** capacity / waiting list
- **Where:** `GET /schedule-reports/employee-capacity` (`schedule-reports.service.ts:445-540`); home "Capacity" card; `operations-overview` `cover`.
- **Current behaviour:**
  - The only "capacity" report lists each carer's allocated hours per weekday next to contracted hours.
  - It has no unallocated demand, no availability or working-pattern hours, no absence, and no branch or skills breakdown.
  - For 7–13 Dec the DB has 173 visits, 231 required carer-hours and about 154 allocated. Every Saturday and Sunday visit (19 + 14) is uncovered. The capacity report shows Saturday and Sunday as 0 for every carer and gives no hint that 33 weekend visits need staff.
  - For ranges over 7 days, `weeklyHours` is the total for the whole range (up to 31 days) under a "weekly" label, and the weekday columns add up across weeks.
  - The home card says "55 visits needing a carer this week · 179 visits scheduled" but cannot show hours short or who could cover.
  - No waiting-list or "accepted but not yet startable" capacity view connects to the CRM "We had no capacity" outcome (JRY-162).
- **Root cause:** No capacity model joins demand (visits, packages, the waiting list) to supply (contracts, availability, absence, skills, travel).
- **Why it matters:** Providers accept packages they cannot staff, or decline ones they could. Weekend gaps found late lead to missed care.
- **Enterprise fix:** A capacity report by branch and week: demand hours (allocated / unallocated / waiting list), supply hours (contracted, available, on leave), gap by day and time band and by skill, with a drill-down to unallocated visits. Feed it into the referral decision (JRY-163).
- **Acceptance criteria:**
  - [ ] For a chosen week and branch the report shows unallocated hours by day equal to a DB query, and available carer hours net of absence.
  - [ ] Multi-week ranges show per-week figures, not a sum labelled "weekly".
- **Related:** JRY-128
- **Verified:** API, DB (jobs and allocations next week), code read.
- **Status on updated code (merge 83000607, 6 Dec 2026):** **Still open** (API and code) — No commit touched schedule-reports. `employee-capacity` still returns only allocated vs contracted hours per weekday, with no demand, unallocated hours or absence.
- **Status on batch 4 code (merge e97220b8, 7 Dec 2026):** **Still open** (API) — `employee-capacity` for 14–20 Dec still returns per-carer allocated vs contracted hours only; no demand, unallocated hours or absence. Repro steps: `coordination/jry-batch4-reverify.md`.

### JRY-172 — Audit and record real report exports, and stop logging fake ones
- **Severity:** Medium
- **Journey stage:** management reporting (exports)
- **Where:** `SchedulingReportPage.tsx:175-195` (CSV built in the browser from paged JSON with `export` off); `schedule-reports.service.ts:99-160` (`export=true` writes `SCHEDULE_REPORT_EXPORTED` and `logExport(CSV, fileName "…-report.json", note "JSON export placeholder; file generation pending")`); `schedule-report-export.hook.ts` (returns `supported:false`); API log `[ScheduleReportExportHook] [TODO] Schedule report export (EMPLOYEE_CAPACITY, CSV, 9 rows) — file generation not implemented`.
- **Current behaviour:**
  - The CSV download staff actually use is built in the browser from the same JSON pages. It calls the API without `export=true`, so a real download of client names and visit times is audited only as a VIEW, never as an export.
  - When `export=true` is sent, no file is produced, yet an export of N records is written to the export audit log.
  - The CSV rows are the JSON rows, so the screen and the export match. However, both inherit the branch defects in JRY-170.
- **Root cause:** Server export is a stub, and the UI works around it in the browser.
- **Why it matters:** UK GDPR accountability (Art. 5(2), Art. 30). Exports of personal data must be traceable, and the current log both misses real exports and records exports that never happened.
- **Enterprise fix:** Generate CSV/Excel on the server, using the same query and scope as the screen, with a signed download. Log each export once with the row count and filters. Remove the client-side export and the placeholder log.
- **Acceptance criteria:**
  - [ ] Every CSV or Excel download of a scheduling report creates one export audit row with the user, filters and row count, and its contents equal the on-screen rows for the same filters.
  - [ ] `export=true` either returns a file or is rejected; it never logs an export that did not happen.
- **Related:** JMAP-31
- **Verified:** API, log, code read.
- **Status on updated code (merge 83000607, 6 Dec 2026):** **Still open** — `employee-capacity?export=true` returned JSON with no file. The log shows `[ScheduleReportExportHook] [TODO] Schedule report export (EMPLOYEE_CAPACITY, CSV, 10 rows) — file generation not implemented`, and the placeholder export audit is still written (`schedule-reports.service.ts`).
- **Status on batch 4 code (merge e97220b8, 7 Dec 2026):** **Still open** — `employee-capacity?…&export=true` → 200 JSON, no file (`supported: true` but no file). No batch 4 change to the export hook. Repro steps: `coordination/jry-batch4-reverify.md`.

### JRY-173 — Use one meaning of "active service users" across dashboards and billing
- **Severity:** Low
- **Journey stage:** management reporting
- **Where:** `GET /billing/funding-contracts/summary` (`activeServiceUsers`); home "Service users on the books"; home Money "Service users not ready to invoice".
- **Current behaviour:**
  - The funding summary returns `activeServiceUsers: 28, missingFundingContracts: 27`. The DB has 26 ACTIVE, 1 PRE_ADMISSION, 1 PENDING and 1 DECEASED non-deleted service users. "Active" therefore includes Pre-admission and Pending, and the home Money card counts a pre-admission prospect and an unconfirmed duplicate as "not ready to invoice".
  - With the Greenwich filter it returns `activeServiceUsers: 14` (DB: 12 ACTIVE + 1 PRE_ADMISSION + 1 PENDING in Greenwich, deceased excluded).
- **Root cause:** Each figure applies its own status filter, and the label does not match it.
- **Why it matters:** Finance chases funding for people who are not receiving care. Counts differ between screens.
- **Enterprise fix:** Shared, named cohorts (receiving care, prospects, ended) defined once and used by every count, with labels that say which cohort is meant.
- **Acceptance criteria:**
  - [ ] "Active" on any screen equals the DB count of ACTIVE service users for the same branch.
- **Related:** SSOT-18
- **Verified:** API (with and without branch), DB, UI (home text).
- **Status on updated code (merge 83000607, 6 Dec 2026):** **Still open** — `/billing/funding-contracts/summary` gives `activeServiceUsers 31`, while the DB has 29 Active + 1 Pending + 1 Pre-admission (1 Deceased excluded). Pending and Pre-admission are still counted as "active".
- **Status on batch 4 code (merge e97220b8, 7 Dec 2026):** **Still open** — `/billing/funding-contracts/summary` → `activeServiceUsers 39`; DB non-deleted: ACTIVE 36, PRE_ADMISSION 2, PENDING 1, DECEASED 1. Pre-admission and Pending are counted as active. Repro steps: `coordination/jry-batch4-reverify.md`.

---

### JRY-174 — Guard every route that takes a person id, not only those under /service-users, and widen the route meta-test to match
- **Severity:** High
- **Journey stage:** cross-stage (access control, funding hours)
- **Where:** `src/service-user-hours/service-user-hours.controller.ts` (`GET timebank/:serviceUserId`, `…/balance`), `src/service-user-visit-plans/service-user-over-care.controller.ts` (`…/over-care`); `src/common/scope/record-scope.routes.spec.ts` (covers only `/service-users`, `/crm`, `/referral-mailbox`, `/billing`)
- **Current behaviour:** `om.greenwich` (Greenwich only) gets 404 on every `/service-users/<Doris>/…` route. But `GET /service-user-hours/timebank/7c121efa…` returns 200 with "Doris Clarke", "SU-TEST-P01", location "Merton - Merton", weekly hours 10.5, start date, the charge-timebank setting and 79 weeks of delivered and banked minutes. `…/balance` (earned 49,230 min) and `…/over-care?weekStart=2026-11-30` also return 200. `rm.greenwich` gets 200 on the same routes for my Merton person `033b9f24…`.
- **Root cause:** The new `RecordScopeGuard` was applied by controller under the `service-users/:id` prefix. The meta-test that should catch an unguarded person route only scans four prefixes, so person-id routes in other modules (timebank, over-care, and the incident candour routes `incidents/:id/candour/:serviceUserId/*`) are outside its net.
- **Why it matters:** This is the same need-to-know breach as JRY-85, on funding and care-hours data (UK GDPR Art. 5(1)(f), Art. 32). It also shows the guard depends on route naming, so any new module can reopen the gap.
- **Enterprise fix:** Apply `@ServiceUserScope('serviceUserId')` (and the guard) to every route whose parameters name a person, whatever its prefix. Change the meta-test to select routes by parameter name (`:serviceUserId`, `:employeeId`, and `:id` on person and employee controllers) across the whole application, not by path prefix.
- **Acceptance criteria:**
  - [ ] `GET /service-user-hours/timebank/<other-branch person>` (and `/balance`, `/over-care`) returns 404 to a branch-limited user.
  - [ ] The meta-test fails when any route in the application with a `:serviceUserId` or `:employeeId` parameter lacks a scope rule.
- **Related:** JRY-85, JRY-87, RP-45 (`fb8266da`)
- **Verified:** API (two branch roles, my own Merton person and a read of Doris), code read (controllers, meta-test scope).
- **Found by:** re-verification on the updated code (merge 83000607)

### JRY-175 — Revoke signed document links when a document is deleted or its access level excludes the reader
- **Severity:** Medium
- **Journey stage:** Documents
- **Where:** `src/common/media/private-media.util.ts` / `private-media.interceptor.ts` (HMAC over path and expiry only); `/files/private/*path`
- **Current behaviour:** The signed link binds only the file path and expiry (about 1 h). It names no user, document id or deletion state. After `DELETE …/document-store/7ae20fd7…` and `DELETE /employees/…/documents/ee258638…`, the links issued minutes earlier still served the files without a token (200 on :3000 and :5173). The store listing issues these links to roles that the document's access level excludes. Fetching a link writes no data-access row.
- **Root cause:** The signed links are a transport fix laid over the old public-path model. The checks still live on the metadata rows (permission, deletion, access level), and the file endpoint does not consult them.
- **Why it matters:** A deleted or restricted document (LPA, DNACPR, staff ID) can still be retrieved by anyone holding a recent link, for up to an hour, and with no trace (UK GDPR Art. 5(1)(f), 32; CQC Reg 17). This is the remaining part of JRY-151, logged separately because the mechanism is new in this update.
- **Enterprise fix:** Bind each link to the document id and the reader (a claim in the signature). On fetch, resolve the record, refuse it if deleted or if the access level excludes the reader, and write a VIEW data-access row. Filter or redact restricted documents in the listing for roles below the access level. Move deleted files to quarantine.
- **Acceptance criteria:**
  - [ ] A signed link for a deleted document returns 404 immediately.
  - [ ] Staff Allocation and Care Coordinator users are not given links to Manager-only documents and get 403 on `/download`.
  - [ ] Each signed-link fetch writes a data-access row naming the user.
- **Related:** JRY-151, QM-SEC-03, QM-GOV-19
- **Verified:** API (upload, list as three roles, curl without token before and after delete), DB (DataAccessLog), filesystem, code read (commit `7f32bb19` description).
- **Found by:** re-verification on the updated code (merge 83000607)

### JRY-176 — Re-price a visit's charge when the payer set-up it was priced on was incomplete, instead of re-sharing the frozen partial total
- **Severity:** High
- **Journey stage:** visit completion → reconciliation → invoice (split funding)
- **Where:** `visit-reconciliations.service.ts:3803-3809` (`freezeBillable` once `visitCompleted && billableAmount != null`), `:4292-4318` (the repair runs only when the stored total equals the primary card's gross); 2aefe66b ("a stored … charge that differs from the live per-funder total is shared in those proportions")
- **Current behaviour:**
  - Rowan ReverifyB-Test is funded council 70% (card £23.33/h) and family 30%. The family line had no card when VIS-L06-20261206-0015 and 0016 were completed. Evaluation stored `billableAmount £8.17`, the council's share only (23.33 × 0.5 h × 70%), with CHARGE_CARD_MISSING, status PENDING_REVIEW.
  - I then attached the family card (£30/h). Automatic re-evaluation kept £8.17 and re-shared it in proportion: council £5.27, family £2.90. The correct shares are £8.17 and £4.50 (total £12.67).
  - Only a forced "Recalculate amounts" fixed 0016 (to £12.67).
  - For 0015, the office's later time change to 60 min left the amount at £8.17. After approval, INV-1003 billed 60 minutes as council £5.27 + family £2.90 = £8.17. The correct amount is £25.33.
  - Nothing on screen says the charge is a frozen partial figure: the list shows "£8.17 · Pay over charge −£7.08".
- **Root cause:** The "freeze on completion" rule treats the first stored figure as final even when it was produced with a blocking pricing exception. RP-28's proportional re-share then spreads an incomplete total across payers. A bill-window change does not re-price.
- **Why it matters:** The council and the family are invoiced amounts that match neither the contract nor the delivered time. The family is under-billed and the provider loses income. The figures look authoritative in the run and on the invoice.
- **Enterprise fix:** Freeze a charge only when it was priced with no pricing exception (complete card for every payer in force). A pricing exception leaves the charge unpriced (null) until resolved. Any change to the bill window or the payer set-up re-prices an unlocked visit from each payer's card. A stored figure is kept only for a documented manual override.
- **Acceptance criteria:**
  - [ ] A visit priced while a payer's card was missing is re-priced from every payer's card when the card is added, without a forced recalculation.
  - [ ] Changing an unlocked visit's billable minutes re-prices its charge and shares in the same write.
  - [ ] Shares on an invoice line always equal each payer's card price × split for the billed minutes, unless a manual override with a reason exists.
- **Related:** JRY-104, JRY-109, SSOT-14
- **Verified:** API (recalculate result `billableBefore 8.17 → billableAfter 12.67`), DB (`VisitReconciliation`, `VisitChargeShare`, `InvoiceRunLine` on INV-1003), UI (reconciliation list amounts), code read
- **Found by:** re-verification on the updated code (merge 83000607)

### JRY-177 — Detect and carry a re-quoted price after conversion; never report "Billing matches quote" against a superseded acceptance
- **Severity:** High
- **Journey stage:** quote → service user → billing (price change after start)
- **Where:** `GET /service-users/:id/quote-billing-check` and `POST /service-users/:id/quote-billing/apply` (`quote-billing-carry-over.service.ts:775-790`: the check uses the version recorded at carry-over; `applyInTx` returns OTHER_VERSION_APPLIED); Funding tab "Billing matches quote" panel
- **Current behaviour:**
  - After converting EQ-2026-0005 V1 (£26/h, £91/wk) to service user `d5073e98`, I revised the quote. V2 at £30/h (£105/wk) was approved, recorded as sent and recorded as accepted.
  - `quote-billing-check` still returns `status MATCHES` against "EQ-2026-0005 V1 · £91.00 a week", with every quoted visit at £13.00 billed £13.00.
  - The Funding tab shows "Billing matches quote — Accepted quote EQ-2026-0005 V1 · £91.00 a week" and does not mention V2.
  - `quote-billing/apply` (default, and with `quotationVersionId` of V2) returns 409 "Billing was already carried over from a different version of the quote. Price changes go through a re-quote or a charge card amendment". The re-quote is exactly what was done, and nothing picks it up.
  - The person keeps being billed £26/h against an accepted £30/h contract (and V1 is still ACCEPTED, JRY-166).
- **Root cause:** Carry-over is a one-time copy keyed to the first accepted version. The parity check compares billing with that copy, not with the enquiry's current accepted terms. There is no amendment path from a newer accepted version to the card and funding lines.
- **Why it matters:** The client agreed a new price that is never billed. Or, in the other direction, a reduced price agreed with a family keeps being over-charged (consumer law, Care Act charging transparency). The screen tells staff all is well.
- **Enterprise fix:**
  - Accepting a new version on an enquiry with a converted person creates a "billing amendment pending" item. The check compares against the latest accepted version and reports DIFFERS, naming the version.
  - Apply carries the new version as an effective-dated amendment: a new card version from the agreed start date, and funding split changes and agreed charges with end dates on the old ones. This needs finance approval and an audit entry.
  - The earlier acceptance is superseded (JRY-166).
- **Acceptance criteria:**
  - [ ] After a newer version is accepted, the check reports DIFFERS and names it, and the Funding tab never says "matches" against a superseded version.
  - [ ] Apply with the newer version creates dated card and funding changes, and visits from the effective date bill at the new price.
- **Related:** JRY-166, SSOT-13, SSOT-14, JMAP-11
- **Verified:** API (check and apply responses), DB (version statuses, carry-over row), UI (Funding tab text), code read
- **Found by:** re-verification on the updated code (merge 83000607)

### JRY-178 — Measure an extra visit's time tolerance against the extra visit's own start time, so office staff can staff it
- **Severity:** High
- **Journey stage:** extra visit → manual allocation (including the second carer of a double-up)
- **Where:** `POST /scheduled-jobs/:id/allocate` and `allocate-team`; `job-allocations/allocation-checks.service.ts:507-530` (`visit_time_tolerance` uses `visit.visitPlanSlot.plannedStartTime`); `visit-plan-date-changes.service.ts:1334-1343` (the extra-visit host slot is created with `plannedStartTime: round.windowStart`)
- **Current behaviour:** I added extra visits on Edith's plan for today at 19:30 (`dca382f7`, 2 carers) and 18:15 (`714bb48b`, 2 carers). Their host slots `EVENING__X` / `__X2` / `__X3` all store `plannedStartTime "17:00"`, which is the Evening round's window start, not the visit time. Manual allocation then hard-blocks every carer:
  - Amina on the 19:30 visit: `VISIT_TIME_TOLERANCE` "Visit starts 150 min from the planned time 17:00 (tolerance 30 min)", `hardBlock: true`.
  - Liam on the 18:15 visit: "Visit starts 75 min from the planned time 17:00", `hardBlock: true`.

  `force` cannot override a hard block. As a result, an extra visit can only get carers through the extra-visit dialog itself, which skips all allocation checks (JRY-126). A double-up extra created with one carer can never have its second carer added from the rota, and an extra created with no carer cannot be staffed at all except by editing the extra.
- **Root cause:** The extra-visit host slot reuses the round window as its "planned time". The tolerance rule reads the slot's planned time instead of the visit's own planned start (held on the exception or the job).
- **Why it matters:** Under-staffed double-ups (JRY-122) cannot be corrected by the office. Coordinators are pushed to delete and recreate visits, or to use the unchecked extra path, to get carers on. Either way two-person moving-and-handling visits may go ahead with one carer (CQC Reg 12).
- **Enterprise fix:** The visit's own planned start (from the exception or job) is the tolerance reference for every visit. Host slots for extras store the actual planned time, or the tolerance check ignores host-slot windows. Add a contract test: allocating to an extra visit at its own time raises no tolerance warning.
- **Acceptance criteria:**
  - [ ] Allocating an eligible carer to a 19:30 extra visit raises no `VISIT_TIME_TOLERANCE` warning.
  - [ ] The second carer can be added to a double-up extra visit from the rota or visit page.
- **Related:** JRY-126, JRY-122, JMAP-02
- **Verified:** API (allocate 400 bodies), DB (`VisitPlanSlot` planned times), code read
- **Found by:** re-verification on the updated code (merge 83000607)

### Walkthrough notes (6 Dec 2026, round 11 and re-verification)

Round 11 was run by three parallel testers: clinical records (JRY-134..148), information governance, documents and communications (JRY-149..161), and CRM and reporting (JRY-162..173). Part-way through, the running API was found to be 47 commits behind its local `main` (fixes merged by the referral-to-paying journey session). The work-log branch was brought up to `main` (merge `83000607`), and three re-verifiers re-ran JRY-85..133, the round 11 findings and selected earlier items live on the updated code. Each re-verified item carries a "Status on updated code (merge 83000607, 6 Dec 2026)" line. Re-verifier 3 could not open a browser tab (the shared pane was full), so its re-checks of JRY-121..133, D items and spot checks used the API, carer and portal APIs, DB, log and code only. The re-verifiers also found JRY-174..178; their R2-02 duplicated JRY-69 and is recorded there. Reviewer spot checks: JRY-134 (allergy check is a name substring match, `employee-app-visits.service.ts` ~7266), JRY-151 (a care document fetched with no login returned 200 on the old code; the public path is gone on the updated code).

#### Tester D (clinical) notes
#### Evidence for existing items
- **Evidence for QM-GOV-19:** body-map photos are served without authentication. `GET http://localhost:3000/uploads/body-map/photos/1796578161652-124968395.png` → 200 image/png, and also through `:5173/api/uploads/…`. The file name is `Date.now()-random`.
- **Evidence for SSOT-26:** the allergy tick stores no severity or reaction (`comment: "Recorded from the Meds tab"`), so JRY-134 cannot grade a hit.
- **Evidence for SSOT-27:** see JRY-135. The confirmation enum has no writer; the header badge and the carer label disagree.
- **Evidence for SSOT-32:** see JRY-139 ("Risk Profile (0 risks)" beside three HIGH risks; risks exist only inside an assessment).
- **Evidence for JMAP-03:** v1 and v2 published with empty required fields, "No blocking gaps", and a stale gap list; the evidence label says "Submitted" for an IN_PROGRESS assessment (JRY-142). `approvalJson: null` on both versions.
- **Evidence for JRY-30:** the Documents page says "Blocks care plan approval — REQUIRED BEFORE CARE: Service agreement / Consent to care / MCA — MISSING", but the visit plan activated, 15 visits were generated, a carer checked in, and a care plan was published.
- **Evidence for JRY-40:** check-in accepted 122 minutes early (office notification "Early arrival — Winnie … 122 min early").
- **Evidence for SSOT-33:** the carer's acting id is an `EmployeePortalAccount` id, which breaks the audit (JRY-137).

#### Works as intended
- Care plan versioning: v2 supersedes v1 (`supersededAt` set), the published v1 values are unchanged while a draft is edited, and each version gets its own acknowledgement row. The Care app reports `reviewStatus: overdue` from `nextReviewDueAt`.
- Care plan review reminders: daily job (`care-plan-review-reminders`, 06:00 UTC), with claim-first `ReviewReminderLog` rows (DUE_SOON / OVERDUE_n) and branch managers as recipients. My plan appears in `GET /service-user-care-plans/review-queue` as overdue.
- Waterlow arithmetic and banding are correct (21 = very high). "Sync from flags" creates a SKIN_INTEGRITY risk (HIGH/HIGH) for Waterlow ≥15.
- Stopping a medicine removes its future doses from later visits and keeps the MAR history (6 Dec 19:30 G retained).
- The allergy banner ("ALLERGIES: Penicillin") shows on the carer's visit header and medication tab, and in the Alerts list as CRITICAL.
- The safeguarding checklist is mandatory for unexplained injuries (`body-map.service.ts:573`, code read).
- Patch-site validation requires old-patch removal, disposal, next change and rotation confirmation for patch sites (`body-map-patch-safety.util.ts`, code read only).
- The care plan publish push was not delivered because no device token exists (`NO_DEVICE_TOKEN` WARN). This is expected locally (Firebase not configured).

#### Not tested
- Blister packs, pack deliveries and supply cycles (no packs exist in the organisation, and time ran out). The stock gap is covered by JRY-147.
- Patch rotation end to end (no PATCH-type medicine created). Code read only.
- Assessment submission and manager review, so the risks were never shown to carers after review (JRY-141 is partly a code read).
- DNACPR shown to carers as verified: impossible to reach (JRY-135).
- Family portal view of allergies, alerts and body map (portal account is Doris's only).

#### Test data created (all AgentD-Test)
- **Service user:** Winifred AgentD-Test "Winnie" `0eb8eb6a-fce4-4794-a841-9a0750321c0c` (UI). Address "AgentD-Test 12 Maze Hill".
- **Visit plan:** `a823b93c-8beb-4010-a9aa-cfac2a7ab1b9` (ACTIVE, API). 15 jobs, 6–13 Dec.
- **Allocations:** Amina on jobs `11117f26-…` (6 Dec 19:30, checked in 17:27 and **left in progress**, not completed), `bf996d3e-…` and `b2e9248e-…`.
- **Allergy:** Penicillin `74cace67-…`.
- **Medicines:**
  - Amoxicillin `d986bfa1-…`: UI, times edited to 10:00/19:30, Given once, then **stopped**.
  - Flucloxacillin `…`: API, active, 08:00.
  - Phenoxymethylpenicillin `cfc6c008-…`: API, active, 08:00.
- **Medication review:** `22fb08ee-…` (API).
- **Legal document:** `dnacprInPlace: true`, start 20/11/2026 (API). Row `b824ecba-…`.
- **Initial assessment:** submission `822ae94b-0abc-4a9b-88ca-af9b406d1c6a` (IN_PROGRESS; Waterlow 21).
- **Risk records:**
  - Waterlow auto `5f0d3133-…`
  - Falls (UI)
  - Moving & handling (UI)
  - Home environment `9b806dea-…` (API, past review date)
- **Care plan:** Falls instance `580d6f1f-…`, v1 `c680667f-…` and v2 `3f7de1a8-…`. Amina acknowledged v1 only.
- **Body map:**
  - Record `1078dbc6-…` (sacral pressure ulcer, Care app)
  - Review `b2645fbc-…`
  - Photo `ca1201e4-…` (1×1 px test image)
- **Clean-up needed:** job `11117f26-…` is still checked in (in progress); complete or reset it as needed.

#### Re-check on updated API code (after the 47-commit update, API back 17:45 UTC)
- **JRY-134 still present (tested on updated API code):** I added Co-amoxiclav `fc3869f6-f896-4de3-90a6-33bd1b40de94` (Evening 19:30) for the penicillin-allergic person: 201 with no warning. The Care app for job `b2e9248e-…` (7 Dec Evening) shows `"name":"Co-amoxiclav","allergyWarning":false`. `buildAllergyWarnings` is still a substring test, and `AddMedicationDialog.tsx` still never reads `allergyWarnings`.
- **JRY-135 still present (tested on updated API code):** `PATCH /service-users/:id/documents/legal {"dnacprStatusConfirmation":"IN_PLACE"}` still returns 400 "property dnacprStatusConfirmation should not exist". The visit service still has no CPR status.
- **JRY-136 still present (code read on updated code):** `body-map-assessments.dto.ts` still has no pressure ulcer category or grade field.
- Not re-run on the updated code: JRY-137 to JRY-148.
- Extra test data: Co-amoxiclav `fc3869f6-…` (active, 19:30).

#### Tester E (governance) notes
#### Evidence for existing items
- **Evidence for QM-SEC-03 (confirmed live, admin origin):** an `.html` uploaded to Iris's document store with `Content-Type: application/pdf` was stored as `doc-1796577282914-849733739.html` and served by the Vite `/api` proxy at `http://localhost:5173/api/uploads/…html` as `text/html`. Loaded in an iframe in tab-6, its script ran (title set to "AgentE-Test-XSS-probe") **in the admin origin** and could read the `care-admin-auth` localStorage key. The same happens on the employee document store (`1796577305188-864496324.html`). An `.exe`-content file named `.pdf` and an HTML file renamed `.pdf` were also accepted (no content check). QM-SEC-03's hypothetical "/api proxy" case is the default local configuration (`VITE_API_BASE_URL=/api`).
- **Evidence for QM-SEC-04:** 10 wrong passwords on my own test login `agente-test.owen@example.test` → 10 × 401 "Invalid credentials", then the correct password → 201. No lockout or delay. 10 `security_events` rows `failed_login MEDIUM` and 10 `login_history` rows were written, but nothing aggregated or alerted.
- **Evidence for QM-GOV-19:** the public static mount also serves care-record legal documents (LPA, DNACPR) and staff documents, not only governance files (see JRY-151).
- **Evidence for JRY-85 / JRY-87:** `branch.admin@careadmin.local` (ALF Private only) downloaded a Greenwich person's Manager-only document via `GET /service-users/7572…/document-store/b80f…/download` → 200.
- **Evidence for JRY-47 / quality-log note on `DELETE /audit-logs`:** the audit viewer shows a "Clear log" button to Super Admin; `audit_logs.delete` is held by Super Admin and Admin. Not pressed; it is guarded by `ALLOW_FINANCIAL_TEST_RESET`.
- **Evidence for QM-UX-08 / accessibility:** in the notifications panel every item's two action buttons have no accessible name (`aria-label` empty).

#### Works as intended
- Switching off an office login (UI inline confirmation) signed the user out at once: the old access token got 401 "You were signed out because this account was switched off" (`APP_ACCESS_BLOCKED`), the refresh token got 401, and a new login got 401.
- Forgot password returns the same response for unknown and switched-off accounts (no enumeration), and no reset mail was sent to the switched-off account.
- Expiry of the 15-minute access token does not lose unsaved work: the app refreshes in the background (but see JRY-154).
- Document store: 10 MB limit enforced ("File too large"); access level cannot be set lower than the type's default; uploads, downloads and deletions are audited; deletion is a soft delete with an audit snapshot.
- The person's profile read is audited (DataAccessLog VIEW plus `service_user_profile_viewed`).
- Audit viewer times are shown in UK time correctly.
- Production refuses `MAIL_MODE=log` (env validation).
- The survey eligibility code considers care ended, death and opt-outs. No survey is live locally (all drafts, 0 recipients), so the minute job sent nothing. There are no recipient rows for the one deceased person.

#### Not tested / limits
- Live survey distribution (all surveys are drafts; publishing one would message other people's records), so consent and deceased handling in sending is code-read only.
- Communication notes: not exercised in the UI (time); branch scope is already JRY-85.
- MFA: none exists server-side (QM-SEC-04); not re-tested.
- Deleting in the document store UI uses the browser's native `confirm()`, which the Browser pane cannot answer, so the two deletions were done through the same API endpoints the UI calls.
- The document date I typed (01/12/2026) was saved as 2026-12-06. I could not confirm whether the date field ignored typed input or I mis-entered it, so I have not reported it.
- Reviewer note: the first document's title "AgentE-Test-LPA-HWAgentE-Test LPA H&W test document" is my error (the field was pre-filled with the file name and I typed after it).
- Reviewer note: clicking "Export CSV" in the Browser pane may have saved a CSV of the service user list (fictional data) to the default download folder.

#### Test data created (all AgentE-Test)
- Service user **Iris AgentE-Test** `7572adc8-881d-4669-b076-49489e2b71f5` (Greenwich, Active; created via `POST /service-users` because the UI has no direct create path). Flash message "AgentE-Test flash: key safe code changed, ask office".
- Documents on Iris: `b80f3a63-…` (PDF, Manager only), `b6e6e1c8-…` (HTML renamed .pdf), `aaf079df-…` (exe content as .pdf), `ea56094a-…` (.html, deleted; file still on disk).
- Employee **Owen AgentE-Test** `c0c250af-7344-4918-80e7-0bd7b2fbf29c` (created via API; employment set via API: Administration / Privacy Officer / Greenwich, start 1 Dec 2026). Office user `f0ea9d93-…` (switched off at the end, roles none). Password in `scratchpad\agent-e-test.env`. 10 failed logins and 2 successful logins recorded against it.
- Employee document `bb80712b-…` (.html, deleted; file still on disk at `uploads/employees/documents/1796577305188-864496324.html`).
- Helper scripts in `scratchpad\E\` (owen.mjs, setpw.mjs, q-*.js, files/).

#### Tester F (CRM and reporting) notes
#### Evidence for existing items
- **SSOT-03 / JMAP-10:** after the enquiry-level warning, the duplicate enquiry ENQ-2026-0004 saved. "Create service user" opened `/service-users/add?enquiryId=…`, which shows no duplicate warning even with the same name, DOB and NHS number 943 476 5919. `POST /service-users` created `9bfc8b9b` with the same name, DOB and NHS number as `e8ba2dcb` (201). Another tester's record "Iris AgentE-Test" (`7572adc8`) also holds NHS 9434765919. Three service users share one NHS number.
- **SSOT-03 / SSOT-29:** `PATCH /service-users/9bfc8b9b… {"nhsNumber":"1234567890"}` was accepted (fails Modulus 11). `"943 476 5919"` is stored with spaces, unnormalised.
- **JRY-02:** the enquiry and referral form has no NHS number field, so NHS-number matching is impossible at intake.
- **JRY-54:** home "Visits needing carers" counts today's 17:00 visit `8faf26bb` for Margaret Okafor-Test, who is DECEASED.
- **JRY-129:** 20 visits on 5 Dec stay ALLOCATED, with `potentialMissed: 20, confirmedMissed: 0` a day later, and the scheduled-jobs-status report lists them as Allocated.
- **JRY-21 / JRY-48:** the quote client preview shows "Prepared for AgentF-Test Quoteperson" (not the daughter who enquired) and ISO dates ("Issue date 2026-12-06") while the rest of the UI uses dd/mm/yyyy.
- **JRY-16 / JMAP-11:** quote V1 was approved with only a typed hourly rate and no "Who pays" step completed. The banner said "Everything is filled in. Ready to approve." The maker approved their own quote (JRY-20).
- **JRY-24:** a service user created from the quote has no title or gender, which `POST /service-users` requires.
- Low, not raised as a finding: the new-enquiry form silently defaults "How received" to Phone and "Source" to Self/Local Authority when staff leave them blank (`EnquiryForm.tsx:112`). Reports then show intake channels nobody chose.

#### Works as intended
- An issued quote cannot be edited. Revise creates V2 as a draft copy, and a second revision is refused while V2 is open.
- Sending V2 supersedes V1 with an event "EQ-2026-0002 V1 replaced by V2". Accepting superseded V1 is refused on the server (409), and the UI hides the response form for it.
- Version compare shows every price, hours and visit change from V1 to V2 correctly (+£164.50/wk, rate £28→£30, 3.5 h→8.75 h).
- Lost requires a reason, and "Other" requires detail (server-side).
- The duplicate warning at enquiry entry finds an exact name+DOB match among enquiries and service users.
- The scheduled-jobs-status report (no branch filter) equals the DB for 30 Nov–6 Dec: 41 ALLOCATED, 4 COMPLETED, 1 NEEDS_ATTENTION, cancelled excluded by default.
- The employee-capacity allocated hours (no filter) match the DB allocations for 7–13 Dec within rounding (about 152 h).

#### Not tested / limits
- Quote-to-billing carry-over after conversion and "change the package price → quote / funding / charge card": the API on this environment lacks the endpoints the UI calls (environment note above). SSOT-13/14 behaviour is unchanged from the log: the converted service user `e8ba2dcb` has no funding line and no charge card.
- I did not toggle the header "All locations" selector in the UI, because it is persisted in shared localStorage. Branch effects were tested by API with the same `locationId` the UI sends.
- Employee reports (`/employee/reports`), the ECM reports page and the billing summaries beyond the funding and reconciliation summaries were not recomputed.
- The quote "Add visit" dialog could not be completed in the hidden pane (animation did not run). V2's visit changes were saved by API `PATCH` and approved and sent in the UI.

#### Test data created (all AgentF-Test)
- Enquiry ENQ-2026-0002 `28e2a88a-965c-4401-a989-5f2905943453` (referral; Lost, then WON via JRY-164), quotation EQ-2026-0004 (`44118508…`, V1 `9a5cc1c3…`, accepted), service user `cb6ee557-7fdc-4a4d-af5d-1e0988284be3` (AgentF-Test Lostref, ACTIVE).
- Enquiry ENQ-2026-0003 `a7d22bb8-88d6-4e82-8bcb-7b9727e5a253`; quotation EQ-2026-0002 (`fdd2409f…`: V1 `f48d4ce4…` SUPERSEDED, V2 `12c41a70…` ACCEPTED); quotation EQ-2026-0003 (`833d03f0…`, V1 `8bf0bd6e…` ACCEPTED); service user `e8ba2dcb-ed35-4f2c-b2be-2805aedf2922` (AgentF-Test Quoteperson, ACTIVE, NHS 9434765919); draft visit plan `17328220-8b12-4d08-b597-7f229091855d`.
- Enquiry ENQ-2026-0004 `807f5c0b-73cc-4acf-bd4a-766f43a29ff6` (duplicate test, NEW).
- Service user `9bfc8b9b-e82c-4773-b8ff-c8af91bbd2a1` (duplicate AgentF-Test Quoteperson, PENDING, NHS "943 476 5919").


### JRY-179 — Let a carer raise an SOS whenever they are on shift, including after clock-out and between visits
- **Severity:** Critical
- **Journey stage:** lone-worker safety (carer app)
- **Where:** `POST /employee-app/visits/:jobId/sos`, the only SOS route (`employee-app-visits.controller.ts:114`); `employee-app-visits.service.ts:598-604` (`isVisitClosedForCarerSos` → `VISIT_COMPLETED`); `guards/employee-app-future-visit-read-only.guard.ts` (SOS exempted only from the future-day guard)
- **Current behaviour:** After clocking out of extra visit `3679a1a1` (22:15 slot, completed 19:14), Amina sent `POST …/3679a1a1…/sos` with `{"message":"AgentG-Test SOS after clock-out: followed to car"}`. The API refused it: `409 {"message":"Visit is already closed","code":"VISIT_COMPLETED"}`. No ECM exception, notification or log line was created. There is no SOS route that is not tied to a visit (`grep "@Post(.*sos"` finds only `:jobId/sos`). A carer walking to the car, driving between calls, or at a home whose visit was cancelled or completed has no SOS at all. The app is told SOS is "Rejected when the visit is completed, cancelled, called off, or missed" (controller description).
- **Root cause:** SOS is modelled as a property of a visit (an ECM exception that needs `scheduledJobId`), not as a staff-safety event of a worker on shift.
- **Why it matters:** Lone-worker risk peaks when arriving and leaving: at the door, on the street at night, in the car. The Health and Safety at Work etc. Act 1974 s.2 and the Management of Health and Safety at Work Regulations 1999 reg.3 require employers to assess and control lone-working risk. A panic button that goes quiet the moment the carer clocks out fails that duty, and the carer is not told it will fail.
- **Enterprise fix:** A worker-level SOS (`POST /employee-app/sos`) that works whenever the carer is on shift or travelling: before the first call, between calls, after the last call until a configurable "home safe" time. It carries the last known location and the current or last visit as optional context. Staff-safety alerts get their own model (not an ECM visit exception), with their own routing, SLA and escalation (see JRY-180). The visit route stays as a convenience that creates the same staff-safety alert.
- **Acceptance criteria:**
  - [ ] SOS after clock-out on a completed visit creates an alert and notifies the on-call responder.
  - [ ] SOS with no visit (travel) creates an alert with the carer's location and the last and next visit.
  - [ ] The app never gets a "visit closed" refusal for an SOS.
- **Related:** JRY-180, JRY-127
- **Verified:** carer API (409 response), DB (no `EcmException`/`Notification` row), API log (no alert line), code read

### JRY-180 — Route SOS to the on-call responder by a real channel, escalate it when nobody acknowledges, and treat "unsafe situation" as a staff-safety alert
- **Severity:** Critical
- **Journey stage:** lone-worker safety (office response)
- **Where:** `employee-app-sos.service.ts:124` (`slaTargetsForCriticality('PRIORITY')`), `ecm/ecm-alert.service.ts:206-321` (`routeChannels`), `:23-31` and `:362` (`managerUserIds` = every user with an office role, organisation-wide), `:307-312` (email/SMS = `logger.warn`), `:177-204` (`refreshOverdueFlags` only sets a flag); `ecm/office-test-alerts.service.ts:28` (test SOS uses `TIME_CRITICAL`); `employee-app-visits.service.ts:842-858` (`loadOfficeContact` = company profile); `on-call/*` (not referenced by any alert code); UI ECM live → Exception queue
- **Current behaviour:**
  - SOS `f6da09df` (19:15:27, "man at door is aggressive, I am locked in the bathroom") went in-app only to 11 users: admin, rm/om/sa/ops.greenwich, company.admin, master.alloc, branch.admin, staff.alloc, manager, coordinator. That is every office user in the organisation, all branches, none of them chosen as on call. The on-call rota has **0** `OnCallShift` rows, and the alert code never reads it.
  - The "email" was only a log line: `WARN [EcmAlertService] [ECM alert EMAIL channel] Amina Yusuf raised an SOS during Night — Gwen …`, then `ECM alert routed … channels={"notification":true,"email":true,"text":false} recipients=11`. SMS is off because SOS reuses the **late-visit** alert settings (`domLateVisitAlertText=false`). No push or SMS reaches a manager's phone.
  - SLA: `responseTargetMinutes 5`, `escalationDeadlineAt` +10 min (PRIORITY). The office "Test office alerts" catalogue says SOS is `TIME_CRITICAL` (0 minutes).
  - Escalation, observed live:
    - The deadline for `f6da09df` passed at 19:25:27. At 19:28:40 the row still had `overdue:false` and the same 3 `SECURITY_ALERT` notifications existed; nothing else had been sent and nobody else was told.
    - `overdue` became `true` only at 19:28:51, after I opened the ECM queue in the UI: `listOpen` runs `refreshOverdueFlags`.
    - The card then showed an "Overdue" tag, and nothing else changed.
    - The SOS was first acknowledged at 19:29:08, 13 min 41 s after it was raised, when I pressed **Acknowledge**. One click acknowledged both open SOS alerts (`PATCH …/9b7f5d15…/acknowledge` and `…/f6da09df…/acknowledge`, both 200).
    - The carer push "Office acknowledged your SOS" was skipped: `WARN [FcmPushService] FCM not ready — skip send`. Firebase is not configured locally, so this one part is environmental.
  - In the app, "office contact" is the organisation's company-profile record: `{"name":"all_for_care","phoneNumber":"079030 68899"}`. That is a slug, not a person, with one number for all branches and no out-of-hours number.
  - A voice note uploaded for the SOS (`23c8b118`, `entryType: sos`) created no notification. The office learns of it only if the card is open and polling.
  - "Unable to start — **Unsafe situation**" (`dbf48997`, "relative is drunk and threatening, I have left the property and am in my car") got the STANDARD SLA (10/20 min). Its notification type was `SCHEDULE_UNALLOCATED_VISIT`, and the visit was closed as `COMPLETED`. Nothing follows up on the carer's own safety.
- **Root cause:** Staff-safety alerts reuse the visit-exception pipeline. Recipients come from role membership, not from an on-call rota or branch. Channels come from late-visit settings. External channels are stubs. Overdue is a passive flag with no escalation tier.
- **Why it matters:** An SOS is a possible assault in progress. Eleven people across the country each see an in-app bell, and nobody's phone rings. Nobody is accountable and nothing escalates. HSWA 1974 s.2, MHSW Regs 1999 reg.3, and BS 8484 (lone-worker device service) expectations of a defined responder and escalation path are not met.
- **Enterprise fix:**
  - A staff-safety alert service. Recipients are the branch on-call responder from the on-call rota, then the deputy, then the registered manager.
  - Delivery by push and SMS (or voice call), with delivery receipts.
  - A time-critical SLA: acknowledge within 1–2 minutes, otherwise escalate automatically to the next tier, then repeat.
  - A configurable "call 999" prompt.
  - The carer's app shows who acknowledged.
  - The app's office contact is the on-call number for the carer's branch, at the current time.
  - Voice notes and later SOS messages re-notify the responder.
  - "Unsafe situation" and "left the property under threat" raise the same staff-safety alert, as well as recording care not delivered.
- **Acceptance criteria:**
  - [ ] With an on-call shift for Greenwich, an SOS reaches only that responder (and their escalation chain) by push and SMS, with a delivery record.
  - [ ] An SOS not acknowledged within the configured time escalates to the next person and is visibly escalated in the UI.
  - [ ] The app's office contact shows the on-call name and number for the branch, at the time of the request.
  - [ ] Unable-to-start "Unsafe situation" creates a staff-safety alert with the same routing.
- **Related:** JRY-127 (late-alert channels are stubs; same pattern), JRY-149 (mislabelled notification types), JRY-70
- **Verified:** carer API, DB (`Notification` + recipients, `EcmException`, `OnCallShift` count 0, `organisationGeneralSettings`), API log lines quoted, UI (ECM live → "Carer SOS — staff safety", "3 alerts"), code read

### JRY-181 — Never close an SOS that nobody acknowledged and nobody acted on
- **Severity:** High
- **Journey stage:** lone-worker safety (office response)
- **Where:** `PATCH /ecm/exceptions/:id/resolve` and `/close` (`ecm/ecm-visits.controller.ts:432-452`); `ecm/ecm-exceptions.service.ts:969-1001` (`resolve` accepts an SOS outcome with no acknowledgement); compare `closeSos` `:1003-1020` ("Acknowledge the SOS before closing", action required); UI visit page `/scheduling/visits/135183b3…` SOS panel
- **Current behaviour:** As `om.greenwich` (Operations Manager) I called `PATCH /ecm/exceptions/6dbe5702…/resolve {"reasonCode":"SOS_UNABLE_TO_CONTACT"}`, then `/close {}`. Both returned 200. The SOS went `ALERT_GENERATED → RESOLVED → CLOSED` with `acknowledgedAt: null`, no action code and no note. The ECM audit shows only `Exception resolved: CARER_SOS (SOS_UNABLE_TO_CONTACT)` and `Exception closed`. The visit page now lists that SOS as "Amina Yusuf · 19:16 · **Unable to contact**", closed, while the carer's message said she was locked in a bathroom. The carer got no "Office acknowledged your SOS" message, because only `acknowledge` sends it.
- **Root cause:** The SOS-specific guard lives only in `closeSos`. The generic resolve/close endpoints serve every exception kind and do not apply SOS rules. "Unable to contact" is offered as a closing outcome, where it should be an escalation trigger.
- **Why it matters:** A carer in danger can be "closed" without anyone speaking to them, with an outcome that should have triggered escalation (police welfare check). It also leaves a misleading record for any later inquiry (RIDDOR, HSE, coroner).
- **Enterprise fix:** One state machine for staff-safety alerts. Generic `resolve`/`close` refuse `CARER_SOS`. Closing needs an acknowledgement, a recorded action and an outcome. "Unable to contact" is not a closing outcome: it escalates (next tier, welfare check, 999 guidance). The carer confirms "I'm safe" in the app, or a manager closes with a reason.
- **Acceptance criteria:**
  - [ ] `PATCH /ecm/exceptions/:id/resolve` on a CARER_SOS returns 409.
  - [ ] An SOS cannot reach CLOSED without `acknowledgedAt`, an action and an outcome.
  - [ ] "Unable to contact" keeps the alert open and escalates.
- **Related:** JRY-180, JRY-85/JRY-87 pattern (these exception endpoints by id do not call `assertJobAccessible`, unlike the grant endpoints at `:340`)
- **Verified:** API as om.greenwich, DB (`EcmException` 6dbe5702 lifecycle CLOSED, acknowledgedAt null), `EcmAuditEvent` rows, UI visit page text, code read

### JRY-182 — Make SOS replays idempotent for as long as the phone can be offline
- **Severity:** Medium
- **Journey stage:** lone-worker safety / offline sync
- **Where:** `employee-app-sos.service.ts:21` (`IDEMPOTENCY_WINDOW_MS = 30_000`), `:162-176`; DTO text "Same key within 30s returns the existing alert (double-tap guard)"
- **Current behaviour:** I sent SOS `G-sos-1` at 19:15:27. Re-sent at 19:15:53 (26 s), it returned the same alert `f6da09df` (correct). Re-sent with the **same key** at 19:16:18 (51 s), it created a second alert `6dbe5702` with the same message, plus 11 more `SECURITY_ALERT` notifications. The office queue showed "Carer SOS — staff safety · 3 alerts". The same key from device B (another sign-in of the same carer) within the window was correctly de-duplicated.
- **Root cause:** Idempotency is a 30-second double-tap guard over recent rows, not a stored key per carer. A phone that queues an SOS offline and retries on reconnect, after more than 30 s, creates a new alert each time.
- **Why it matters:** Duplicates split the response: one alert is acknowledged, a duplicate looks unanswered, or (JRY-181) a duplicate is closed "Unable to contact" while the real one is open. It adds alert fatigue in the very channel that must never be ignored.
- **Enterprise fix:** A unique `(employeeId, idempotencyKey)` constraint on staff-safety alerts, kept for at least the offline-retention period (24 h, as for clock events). Repeats return the original alert and add a "re-sent at" entry, not a new alert. A different key within a short time from the same carer is shown as an update to the open alert.
- **Acceptance criteria:**
  - [ ] Re-sending the same SOS key after 5 minutes returns the original alert id and creates no new notification.
  - [ ] A second, different SOS while one is open is grouped under the open alert and re-notifies the responder.
- **Related:** JRY-180, JRY-187
- **Verified:** carer API (ids above), DB (`EcmException` ×3, `Notification` count), UI ECM queue ("3 alerts"), code read

### JRY-183 — Never hard-delete SOS alerts, attendance, MAR or observations when an office user "resets" a visit
- **Severity:** Critical
- **Journey stage:** visit delivery record / office correction
- **Where:** UI visit page button **Reset to planned**; `POST /scheduled-jobs-housekeeping/jobs/:id/reset-delivery` (`scheduled-jobs-housekeeping.controller.ts:260-274`, permission `scheduled_jobs_housekeeping.complete`); `scheduled-jobs-housekeeping.service.ts:~2230-2300` (`deleteMany` on `visitTimelineEvent`, `ecmException`, `visitAttendanceEvent` "incl. SOS", `ecmNotificationEvidence`, `lateVisitAlertLog`, `medicationAdministrationEvent`, `serviceUserObservation`, `bodyMapRecord`, `visitCareConsent`, `visitReconciliation`)
- **Current behaviour:**
  - I ran this on my own visit `135183b3` in the UI (visit page → **Reset to planned**). The dialog says: "This wipes clock-in/out, SOS, and this visit's tasks, MAR, observations, body map, log, consent, and pay/charge — even if the visit was completed". I gave the reason "AgentG-Test: carer clocked into the wrong visit" and confirmed with **Reset visit**.
    - Before the reset, the visit held 5 ECM exceptions: 3 `CARER_SOS` (two acknowledged, one closed), `MOCK_LOCATION` and `EARLY_ARRIVAL`. It also held 1 attendance event and 4 timeline events, including the high-priority "Gwen fell, check hip" handover and a concern.
    - After the reset there were **0** ECM exceptions, 0 attendance events and 0 timeline events.
  - The ECM queue no longer shows "Carer SOS — staff safety" at all.
  - What remains is fragments:
    - 15 orphaned `EcmAuditEvent` rows that point at exception ids that no longer exist.
    - 3 `SECURITY_ALERT` notifications whose record is gone.
    - The SOS voice note `23c8b118`, linked to a deleted SOS.
    - One `AuditLog` row `scheduled_job_delivery_reset`, whose `oldValues` hold only `{"status":"IN_PROGRESS","visitStatuses":["STARTED"]}` and nothing of what was erased.
  - By design (the API description): "hard-deletes attendance events (incl. SOS), tasks, MAR, observations, body maps and the visit reconciliation". Eight roles hold the permission: Super Admin, Admin, Manager, Care Coordinator, **Staff Allocation**, Branch Admin, Master Staff Allocation, Registered Manager. A free-text `reason` is the only control. (the API description): "hard-deletes attendance events (incl. SOS), tasks, MAR, observations, body maps and the visit reconciliation". Eight roles hold the permission: Super Admin, Admin, Manager, Care Coordinator, **Staff Allocation**, Branch Admin, Master Staff Allocation, Registered Manager. A free-text `reason` is the only control.
- **Root cause:** A developer "reset" tool for test data is exposed as an office action on live visits, and it deletes the regulated record instead of correcting it.
- **Why it matters:** SOS alerts, MAR entries, observations and body maps are the legal care and safety record (CQC Reg 17 good governance; medicines records under Reg 12; UK GDPR Art. 5(1)(d) accuracy and integrity; potential evidence for HSE/police/coroner). A scheduler can erase a carer's SOS and every dose given on that visit.
- **Enterprise fix:** Remove hard delete from office paths. Corrections are append-only: void or supersede with a reason, keeping the original record visible and audited. Staff-safety alerts and MAR are never voidable from a visit reset. Keep a sandbox-only data reset behind an environment gate (JMAP-33).
- **Acceptance criteria:**
  - [ ] Resetting a visit with an SOS, MAR or observation leaves those rows in place, marked as voided by the reset with user, time and reason.
  - [ ] Staff Allocation and Care Coordinator roles cannot void clinical or safety records.
  - [ ] The ECM queue and visit page still show the SOS after a reset.
- **Related:** JMAP-33 (destructive dev tools), QM-GOV-21 (hard deletes in quality records), JMAP-31
- **Verified:** UI (reset dialog text, ECM queue before and after), DB counts before and after, `AuditLog` row, role-permission query, code read
- **Status on security hotfix code (merge 5d00f9bd, 7 Dec 2026):** **Fixed** — re-checked live on visit `4970cb05` (Night (extra) — Gwen AgentG-Test): Staff Allocation now gets 403 on preview and reset; a reset with no reason, or under 20 characters, is refused (400); the preview lists what will be superseded and what is kept (SOS and welfare alerts are never superseded). After the reset, all 3 monitoring exceptions are still there, closed and linked to the reset (`supersededByResetId`), both visit log entries remain, a `VisitDeliveryReset` row records the reason and the person, and the audit shows `scheduled_job_delivery_reset`. Fixed by RP-92 (`visit-delivery-reset.service.ts`). The re-opened past visit then raised a fresh "potential missed" alert, which is expected.
### JRY-184 — Refuse a clock-in while the carer is still clocked in elsewhere, on the server
- **Severity:** High
- **Journey stage:** visit delivery / call monitoring / lone-worker location
- **Where:** `POST /employee-app/visits/:jobId/check-in` (`employee-app-visits.service.ts:1338-1560`, no active-visit check); compare `requestCheckInMethod` `:606-660` which calls `assertNoOtherSameDayActiveVisit` (comment: "Mirrors the app active-visit gate"); UI ECM live, visit pages
- **Current behaviour:** Amina was clocked in at Winnifred AgentD-Test's visit `11117f26` (since 17:27, never clocked out). The server then accepted her clock-in at Gwen's Night visit `135183b3` (19:12:22) and at extra visit `4970cb05` (19:16:45). DB: three `JobAllocation` rows for the same carer with `actualStartDateTime` set and `actualEndDateTime` null. At the same time, `POST …/85c92210…/check-in-method-request` refused with `409 "Another visit is already active. Resume that visit before clocking in (Evening)." code OTHER_VISIT_ACTIVE`. So the rule exists, but only on the manual-request path and in the app. No ECM exception, notification or UI warning says the carer is "in" two or three homes. Each ECM card and visit page shows its own visit as normal.
- **Root cause:** The one-active-visit rule is enforced in the client and on a side route, not in the server's clock-in command.
- **Why it matters:** Two simultaneous visits are double-paid and double-billed time (commissioner ECM evidence), and the location of a lone worker becomes ambiguous: which home is she in if she raises an SOS or stops responding? A modified, old or offline-replaying app bypasses the rule.
- **Enterprise fix:** The server's clock-in refuses `OTHER_VISIT_ACTIVE` (with the open visit's id) unless the other visit is auto-closed by an explicit, audited "I forgot to clock out" step: the carer gives the real end time, and an exception goes to the office. Offline clock-ins that arrive overlapping an open visit are accepted as evidence but raise an "overlapping attendance" exception, are held from pay and billing, and are shown on both visits.
- **Acceptance criteria:**
  - [ ] A clock-in while another visit of the same carer is open returns 409 `OTHER_VISIT_ACTIVE`.
  - [ ] Overlapping attendance synced from offline raises an ECM exception shown on both visit cards.
  - [ ] Pay and invoice never count overlapping minutes twice.
- **Related:** JMAP-32, JRY-40, JRY-193 (no clock-out)
- **Verified:** carer API (201 check-ins, 409 on the request route), DB (open allocations), UI (ECM cards for both visits, no warning), code read

### JRY-185 — Detect conflicting completions from two phones instead of letting the last one silently win
- **Severity:** High
- **Journey stage:** offline sync / visit completion
- **Where:** `POST /employee-app/visits/:jobId/complete` (`employee-app-visits.service.ts:2612-2700`: "already completed" short-circuit only when the new status is also COMPLETED; otherwise `housekeeping.completeJob` re-runs); UI visit page Overview and Log
- **Current behaviour:** Visit `3679a1a1`. At 19:13:59 device A completed it `fully_delivered` (key `G-co-V2-A`, all leaving-safe checks ticked). At 19:14:13 device B (a second sign-in of the same carer) sent `partially_met`, "person declined wash" (key `G-co-V2-B2`). Both returned 201. Final state: visit `PARTIALLY_COMPLETED`, end 19:14:13. DB has **two** `CHECK_OUT` attendance events. The office visit page shows one "Clocked out 19:14", status "Partially completed", and no sign that the visit had been recorded as fully delivered, or of the conflict. The reverse order (partial then full) also re-runs completion, because only COMPLETED→COMPLETED is treated as a repeat. Device B's earlier `not_met` attempt was refused only because of JRY-192.
- **Root cause:** Completion is a last-writer-wins update. Idempotency is per key, so two devices with two keys are two independent commands, with no version or precondition check on the visit state.
- **Why it matters:** The delivered-care record, pay and invoice can change after the fact because a second phone synced late. Neither the carer nor the office is told. This is record integrity under CQC Reg 17 and the basis of commissioner billing.
- **Enterprise fix:** Completion carries the visit version (or the check-in event id) it was based on. A second completion on a closed visit is stored as a conflicting submission and raises a "conflicting completion" exception for office review. It never overwrites. The office sees both submissions side by side and chooses, with an audit trail.
- **Acceptance criteria:**
  - [ ] A second completion with a different outcome on a completed visit returns 409 `VISIT_ALREADY_COMPLETED_DIFFERENTLY` (or is queued as a conflict) and does not change the status.
  - [ ] The office visit page lists both submissions and the exception.
- **Related:** JRY-121 (later actions reopening a delivered visit), JMAP-21 (single state machine)
- **Verified:** carer API (two sign-ins), DB (`ScheduledVisit`, `VisitAttendanceEvent` ×2 CHECK_OUT), UI visit page Overview + Log text, code read

### JRY-186 — Judge every device timestamp the same way, keep what the phone said, and show the date when it is not today
- **Severity:** High
- **Journey stage:** offline sync / clinical record
- **Where:** `employee-app-device-time.util.ts` (`resolveDeviceEventTime`: >2 min ahead or >24 h old → server time, silently); `visit-timeline.util.ts:205-218` (`parseOccurredAt`: any parseable time accepted, used by notes, handover, concerns, co-carer presence, timeline); `employee-app-visits.service.ts:2615-2623` (clock-out device time replaced before it is stored); `GET /dashboard/handover-report`; UI visit page "Notes from this visit"
- **Current behaviour:**
  - Clock-in on `3679a1a1` with `deviceRecordedAt 2026-12-03T22:15Z` (3 days old) was stored at server time 19:13:38. The response said "checkedInLabel 19:13" and nothing told the carer or the office. The old device time is kept only in `VisitAttendanceEvent.deviceCapturedAt`.
  - Clock-out with `actualEndDateTime/deviceRecordedAt 2026-12-09T22:45Z` (3 days ahead) became 19:13:59. The `CHECK_OUT` event has `deviceCapturedAt: null`, so the phone's claim is lost entirely. Visit duration was "0 min" with no "device clock wrong" or "synced late" flag.
  - On visit `135183b3`, a **high-priority handover** ("Gwen fell, check hip — Outstanding action: Call GP") with `deviceRecordedAt 2027-03-01T09:00Z` and a concern with `2026-10-01T09:00Z` were accepted as is. The carer Log lists them at "10:00" and "09:00", and the office visit page shows "Amina Yusuf · 09:00" and "· 10:00" with no date, before the clock-in at 19:12.
  - The office **handover report** (`/dashboard/handover-report`, last 12 h) lists four of my entries but **not** the high-priority handover or the concern, because their times fall outside the window.
- **Root cause:** Two different time policies (clamp for clock events, trust anything for log entries), no `deviceTime`/`serverReceivedAt` pair on every record, and no "clock skew" exception.
- **Why it matters:** A fall with an outstanding "call GP" action never reaches the office handover report. Clinical entries get impossible times (before the visit existed, or months ahead), which undermines the record (CQC Reg 17, NMC/record-keeping standards) and any later investigation. Silent replacement of clock times hides wrong-clock or tampered phones from ECM.
- **Enterprise fix:** One device-time policy for every carer write. Always store `deviceRecordedAt` and `serverReceivedAt`. Accept the device time only within the visit window plus tolerance and not ahead of the server. Otherwise store the server time, flag `DEVICE_CLOCK_SKEW` or `SYNCED_LATE`, and raise an ECM exception for clock events. Reports and handover feeds order by server receipt for anything flagged. The UI shows the date whenever it differs from the visit day.
- **Acceptance criteria:**
  - [ ] A handover with a device time 3 months ahead appears in the handover report, flagged "device clock wrong".
  - [ ] A clock-out with a future device time keeps the device value in the event and raises an exception.
  - [ ] Log entries outside the visit window show their date and a skew badge in the office UI.
- **Related:** JRY-40 (client timing trusted), JMAP-24
- **Verified:** carer API, DB (`VisitAttendanceEvent.deviceCapturedAt`), `/dashboard/handover-report` response, UI visit page text, code read

### JRY-187 — Return the original result when the phone replays a write, on every carer endpoint
- **Severity:** Medium
- **Journey stage:** offline sync
- **Where:** `check-in` (`employee-app-visits.service.ts:1359-1370`, the "already checked in" check runs before any idempotency lookup); `unable-to-start`; `complete` (`:2639-2662`); `sos` (JRY-182); notes/handover (`findIdempotentReplay`)
- **Current behaviour:**
  - Check-in replayed with the **same** key `G-ci-K1` returned `409 ALREADY_CHECKED_IN`, exactly as a different key `G-ci-K2` did. A phone whose first response was lost cannot tell "my clock-in was saved" from "someone else's clock-in exists".
  - Unable-to-start replayed with the same key `G-uts-1` returned `409 VISIT_COMPLETED`.
  - Complete replayed returns 200 "Visit already completed" whatever the key, even when the content differs (JRY-185).
  - Notes and handover do replay by key.
  - Each endpoint has its own rule, so the app must special-case each error.
- **Root cause:** Idempotency is implemented ad hoc per endpoint (metadata map, 30-s window, status checks) instead of one idempotency store applied before business validation.
- **Why it matters:** Offline-first apps retry. Wrong replay semantics produce false "failed" banners (the carer re-does the action, or worse, assumes an SOS or clock-in failed) and duplicate or conflicting records.
- **Enterprise fix:** One idempotency layer for all carer writes: key per carer and endpoint, request hash stored with the original response for at least the offline window. Same key and same body returns the original response with `replayed: true`. Same key and a different body returns 422. A different key that conflicts with state returns a typed conflict carrying the existing record id.
- **Acceptance criteria:**
  - [ ] Replaying any carer write with the same key and body returns the original status and body.
  - [ ] Contract tests cover check-in, complete, unable-to-start, SOS, MAR, observations and notes.
- **Related:** JMAP-32 (`clientEventId` not unique), JRY-182, JRY-185
- **Verified:** carer API responses quoted, code read

### JRY-188 — Keep every visit note in the visit log; never let a second note replace the first
- **Severity:** High
- **Journey stage:** visit notes / record of care
- **Where:** `employee-app-visits.service.ts:4497-4570` (`createLogNote` upserts one timeline event per carer: `sourceId: perCarerLogSourceId(VISIT_NOTE_TIMELINE_SOURCE_ID …)` = `'visit_note'`); `visit-timeline.types.ts:38`; UI visit page → Log; `/dashboard/handover-report`; `previousVisitNotes`
- **Current behaviour:** On `3679a1a1` Amina saved note 1 "AgentG-Test note before check-in" (entry `7b31103c`, timeline item `8945dc66`), then note 2 "AgentG-Test note after clock-out" (entry `8f22ff28`). Note 2 came back with the **same** timeline item id `8945dc66`. The carer Log, the office visit Log tab ("Same activity timeline the carer sees") and the handover report now show only note 2. Note 1 survives only inside `ScheduledJob.metadata.employeeApp.notes`, which no screen shows.
- **Root cause:** The visit-note timeline row is keyed per visit and carer (a singleton), like the handover, so each new note overwrites the previous row's text and time.
- **Why it matters:** Carers write several notes during a visit (for example "refused breakfast" at 08:05, then "took meds late" at 08:20). The office, the next carer and inspectors see only the last one. That loses care record content (CQC Reg 17(2)(c), contemporaneous records).
- **Enterprise fix:** Each note is its own immutable record and timeline row, keyed by `logEntryId`. Edits create a new version linked to the original. The visit Log, previous-visit notes and handover report list every note.
- **Acceptance criteria:**
  - [ ] Two notes on one visit show as two rows in the carer Log, the office Log and the handover report.
  - [ ] Editing a note keeps the earlier text in its history.
- **Related:** JRY-78 (MAR overwrite, same pattern), JRY-137
- **Verified:** carer API (same `timelineItem.id` returned), `GET /employee-app/visits/:id/log`, UI Log tab text, handover report response, code read

### JRY-189 — Show the last delivered visit's handover to the next carer before clock-in, and track its acknowledgement there
- **Severity:** High
- **Journey stage:** handover between carers
- **Where:** `employee-app-visits.service.ts:4764-4775` (`saveHandover` writes `lastHandover` onto the **same** visit's metadata), `:6834-6861` (overview `lastHandover` reads the current visit's own metadata), `:5488-5524` (`acknowledgeHandover` acknowledges on the current visit); `visit-timeline.service.ts:183-225` (`previousVisitNotes` = nearest earlier **scheduled** visit with any note, including office job notes, delivered or not)
- **Current behaviour:**
  - The handover saved on `3679a1a1` ("…device B: wash declined", requiresAck) appears as "Last handover" on **`3679a1a1` itself**: `{"message":"AgentG-Test handover written before check-in\n\nAgentG-Test device B: wash declined","requiresAck":true,…}`.
  - The next visit for Gwen (`4970cb05`, 23:15) has `lastHandover: null`. The "requires acknowledgement" banner is therefore shown to the writer, not to the next carer.
  - The next carer sees only `previousVisitNotes`. That is picked by scheduled start, not by delivery. Tomorrow's Midday visit (`9ef10c9e`) shows as "notes from the last visit" the office's extra-visit reason ("AgentG-Test extra visit for carer-app robustness tests", from job `4970cb05`, a visit that had not happened), and not the delivered visit's handover.
  - A handover can also be saved before clock-in (19:13:25, before the 19:13:38 clock-in). The office Log shows it first, with no flag (evidence for JMAP-32).
  - The office sees handovers in the visit Log and the handover report (works), subject to JRY-186 and JRY-188.
- **Root cause:** Handover is stored as a field of the writer's visit. "Previous visit" is computed by schedule order over any visit with any text, not as "the last delivered visit for this person".
- **Why it matters:** Handover is how a fall, a refusal or a medication problem reaches the next carer. Here the next carer gets either nothing or an office scheduling note, and the acknowledgement the system asks for is meaningless. Continuity of care: CQC Reg 12 (safe care) and Reg 17 (records).
- **Enterprise fix:** A handover is a record about the person, created on a delivered visit, addressed to the next delivered visit (any carer). It is shown on the next visit's overview **before clock-in**, with acknowledgement by that visit's carer (stored on the handover, with who and when). High-priority or outstanding-action handovers stay open until actioned and are visible to the office. Office job notes and undelivered or cancelled visits are excluded from "last visit notes".
- **Acceptance criteria:**
  - [ ] A handover saved on visit N appears as "Last handover" on visit N+1 (the next delivered or due visit for the person), not on N.
  - [ ] The next carer's acknowledgement is stored on the handover and shown to the office.
  - [ ] Undelivered visits and office scheduling reasons never replace the last delivered visit's handover.
  - [ ] Handover before clock-in is refused or flagged.
- **Related:** JMAP-32, JRY-35 (internal notes shown to others), JRY-188
- **Verified:** carer API (`GET …/details` on four visits), code read, UI visit Log

### JRY-190 — Judge location by its accuracy and refuse a mocked GPS clock-in, instead of reporting "0 m from the address"
- **Severity:** High
- **Journey stage:** call monitoring / location integrity
- **Where:** `employee-app-visits.service.ts:7512-7570` (`evaluateGeofence` uses the point only, ignores `accuracyMeters`), `:754` (`maxLocationAccuracyMeters: 50` hard-coded and sent to the app, never checked by the server), `:1384-1395` (mock location does not block); `ecm/ecm-evaluation.service.ts:324-331` (`LOW_GPS_ACCURACY` code only, never an exception); UI ECM queue card "CLOCK-IN LOCATION … 0 m from visit address"
- **Current behaviour:** Clock-in on `135183b3` with `accuracyMeters: 5000` and `isMockedLocation: true` was accepted: `withinArea: true, distanceMeters: 0`. ECM: `operationalExceptionCodes ["MOCK_LOCATION","LOW_GPS_ACCURACY"]`. Only a `MOCK_LOCATION` exception was raised: STANDARD, 10/20 min, notification type `SCHEDULE_UNALLOCATED_VISIT`. Nothing for the 5 km accuracy. The office card shows "Amina Yusuf · Boating Lake Kiosk, Greenwich … **0 m from visit address**" with a Mock Location tag. The visit page says "The phone reported a fake (mock) location, so this visit's location can't be trusted", but the 5 km uncertainty is shown nowhere. The app is told the maximum accuracy is 50 m, but the server accepts 5000 m. Coordinates in Paris (48.8566, 2.3522) were correctly refused (`Check-in is outside the allowed geofence…`, also when a reason was given), because the organisation restricts outside-area clock-ins.
- **Root cause:** Geofencing treats the reported point as exact. Accuracy and mock flags are recorded as evidence but take no part in the decision. The accuracy threshold is a constant in the response, not a setting enforced by the server.
- **Why it matters:** A 5 km circle reported as "within 250 m" is not verification. With a mocked location it is the standard way to fake attendance. Commissioner ECM evidence and lone-worker location both depend on it.
- **Enterprise fix:** A server-side location verdict that uses accuracy: `VERIFIED` only if distance plus accuracy is within the radius and the reading is not mocked. Otherwise `UNVERIFIED`, with the reason (low accuracy, mocked, no fix). GPS clock-in refuses mocked locations or routes them to the office-grant path. The accuracy limit is an organisation setting, used by both app and server. ECM raises `LOW_GPS_ACCURACY` as an exception and the UI shows "± 5 km" next to the distance.
- **Acceptance criteria:**
  - [ ] A GPS clock-in with accuracy over the configured limit is not "within area"; it is unverified, with an exception shown on the card.
  - [ ] A mocked GPS clock-in is refused, or needs an office grant.
  - [ ] The office card shows accuracy next to distance.
- **Related:** JRY-40 (fail-open location). **Evidence for JRY-40:** GPS clock-in on `4970cb05` with **no coordinates at all** (the home has coordinates) → `201 withinArea true, distanceMeters null`, no ECM exception (`operationalExceptionCodes []`). So leaving out latitude and longitude bypasses the "restrict outside geofence" setting that refused Paris.
- **Verified:** carer API, DB (`VisitAttendanceEvent`, `EcmVisitEvaluation`, `EcmException`, `Notification`), UI ECM card and visit page text, code read

### JRY-191 — Record a double-up partner's arrival only from that partner's own clock-in, or audit it with a server time
- **Severity:** Medium
- **Journey stage:** two-carer visit delivery
- **Where:** `POST /employee-app/visits/:jobId/co-carers/:employeeId/presence` (`employee-app-visits.service.ts:~3415-3500`; `at` taken through `parseOccurredAt` with no clamp; no check-in requirement; stored only in job metadata)
- **Current behaviour:** I made extra visit `6e398681` a double-up (`requiredCarers 2`, Amina only). Not clocked in, visit not started, Amina sent `{"present":true,"at":"2026-11-01T08:00:00.000Z"}`. Response 201 "Co-carer marked arrived". Details now show `coCarers[0].present: true, arrivedAt: "2026-11-01T08:00:00.000Z"`, five weeks before the visit existed. Marking a carer who is not on the visit is refused (404 "Co-carer is not allocated to this visit", correct). By the code, any allocated carer may mark any other allocated carer present or left at any claimed time. No location is captured, and no attendance event or audit row is written. A second carer could not be used live, because the brief allows writes only to Amina.
- **Root cause:** Partner presence is a convenience flag in JSON metadata, set by either carer, with a client time.
- **Why it matters:** "Partner present" is what the two-person task UI relies on (hoist, transfers). One carer can declare a partner present who never came. Combined with JRY-122, a double-up can be delivered alone with the record saying otherwise.
- **Enterprise fix:** Partner presence comes from the partner's own clock-in. A carer may only report "partner not arrived" or "partner left", which raises an exception. Any manual presence mark is an audited attendance event with server time and location, and never satisfies the two-carer requirement on its own.
- **Acceptance criteria:**
  - [ ] Presence cannot be marked on a visit the caller is not clocked in to.
  - [ ] An `at` outside the visit window is refused.
  - [ ] Two-person tasks unlock only when both carers have clocked in.
- **Related:** JRY-122
- **Verified:** carer API (201 and 404 responses, details payload), code read

### JRY-192 — Let the carer app record "care not delivered" (not_met) with a structured reason
- **Severity:** Medium
- **Journey stage:** visit completion
- **Where:** `employee-app-visits.service.ts:~2690-2705` (the `housekeeping.completeJob` call passes no `missedReasonCode`); `employee-app-contract.util.ts:24` (`not_met` → MISSED); `scheduled-jobs-housekeeping.service.ts:1056-1063`; `EmployeeAppVisitCompleteDto` (no missed-reason field)
- **Current behaviour:** `POST …/3679a1a1…/complete {"visitOutcome":"not_met","notes":"…person refused…"}` returned `400 "A structured missed reason is required when marking a visit as did not attend."` The carer DTO has no field to send one, and the service does not pass one on, so `not_met` can never succeed from the app, although the contract offers it.
- **Root cause:** The office "did not attend" validation was added to the shared completion path without extending the carer contract.
- **Why it matters:** A carer who attended but could deliver no care cannot record it truthfully. They will pick "partially met" or unable-to-start instead. That distorts missed-care reporting to commissioners and the safeguarding missed-visit process.
- **Enterprise fix:** Add `missedReasonCode` (from the managed catalogue) and notes to the carer completion contract. Advertise the catalogue in `completion-options`. Pass it through. Add a contract test for every outcome the app is offered.
- **Acceptance criteria:**
  - [ ] `not_met` with a catalogue reason completes the visit as not delivered, with the reason on the visit.
  - [ ] Every outcome listed in `completion-options` can be submitted successfully in a contract test.
- **Related:** JRY-129, JRY-53
- **Verified:** carer API response, code read

### JRY-193 — Treat a carer still "clocked in" after the visit as a welfare check, not only a missing clock-out
- **Severity:** High
- **Journey stage:** lone-worker safety / call monitoring
- **Where:** `ecm/ecm-missing-checkout.job.ts` (every 15 min; raises `MISSING_CHECKOUT` once, at the job's evaluation criticality, then skips the visit); `ecm/ecm-exceptions.service.ts:172-182`; `ecm/ecm-urgent-alert.util.ts` (MISSING_CHECKOUT is not urgent); `ecm/office-test-alerts.service.ts:39` (`criticality: 'STANDARD'`)
- **Current behaviour:**
  - Amina clocked in at 17:27 to Winnifred AgentD-Test's 19:30–20:00 visit `11117f26` and never clocked out. I left it alone and only read it.
    - At 20:00:00 the scan (`ECM missing-checkout scan: evaluated 1/1 stuck visit(s)`) raised `MISSING_CHECKOUT` `6eef3bcd`. That is exactly at the planned end, with no tolerance, and with STANDARD 10 min response.
    - It sent one notification: `SCHEDULE_UNALLOCATED_VISIT`, severity **WARNING**, "Missing check-out — Winnie", to all 11 office users.
    - The 20:15 scan did nothing more, which matches the code's skip rule.
    - At 20:16:31 the exception was still `ALERT_GENERATED`, unacknowledged. Amina was still "clocked in", 2 h 49 min after her clock-in.
    - Nothing prompted the carer and nothing escalated. The notification does not suggest that the carer, rather than the record, may need checking on.
  - The only earlier case in the database, `7bb2bc65` (Edith AgentC-Test, planned end 16:00), was raised once at 16:37. It produced one notification: type `SCHEDULE_UNALLOCATED_VISIT`, severity WARNING, "Missing check-out — Edith AgentC-Test". There was no repeat and no escalation, and nobody acknowledged it before it was closed.
  - The code works the same way:
    - Once the planned end has passed, the 15-minute scan raises one `MISSING_CHECKOUT` exception at STANDARD (10/20 min).
    - It is notified only when the organisation's late-visit notification flag is on, and then to every office user.
    - After that, the job skips the visit ("each stuck visit is evaluated once").
    - Nothing prompts the carer, nothing escalates, and nothing links this to her later visits.
  - Meanwhile the same carer clocked in to two more visits (JRY-184). Nothing anywhere says she may still be at the first address, or may not be safe.
- **Root cause:** A clock-out that never comes is modelled as a data-quality exception about the visit, not as a possible incident involving the worker.
- **Why it matters:** For a lone worker, "never clocked out and not seen since" can mean collapse, assault or a road accident. Overnight, nobody in the office watches the in-app list, and SOS routing (JRY-180) has no on-call target either.
- **Enterprise fix:** A lone-worker welfare timer per carer on shift. When the planned end plus tolerance passes without clock-out (or the next visit is not started), prompt the carer ("Are you OK? Clock out / extend"). Then alert the on-call responder with escalation, as for SOS. Close it only when the carer confirms they are safe or a manager records contact. Overnight and live-in shifts use scheduled check-in calls.
- **Acceptance criteria:**
  - [ ] 15 minutes after planned end with no clock-out, the carer gets a prompt. At 30 minutes, the on-call responder is alerted by push or SMS, and escalation follows.
  - [ ] The alert closes only on carer confirmation or a recorded contact.
- **Related:** JRY-180, JRY-184, JRY-127
- **Verified:** DB (read only on `11117f26` and `7bb2bc65`; `EcmException`, `Notification`), API log (scan lines 20:00 and 20:15), code read

### JRY-194 — Remove a phone's push token when its sign-in ends
- **Severity:** Medium
- **Journey stage:** carer app session and device security
- **Where:** `employee-app-auth.service.ts:240-250` (`logout` deletes the token only if the app sends it in the body); `auth/sign-in-sessions/sign-in-sessions.service.ts:53-62` (`endAllSignInSessions`: password change, account switched off, suspension, office "end sessions" revoke sessions only); `notifications/fcm-push.service.ts:61-81` (`upsertToken` keyed by token, not by session), `:186-189` (send goes to every token of the employee)
- **Current behaviour:** Device B registered `PUT /employee-app/device-token {"token":"AgentG-Test-fcm-token-deviceB-0001"}` and then logged out without a body. B's session became `revokedAt 19:18:25, SIGNED_OUT`. Its access token got `401 "You have been signed out."` and its refresh token got `SIGNED_OUT` (correct). But the `EmployeeDeviceToken` row stays on Amina's employee record, so every later push goes to the signed-out phone. The same holds by code for password change and reset, account switched off, suspension and office "end sessions": none removes device tokens. Push bodies name the person and the visit (for example "Late visit not started — Edith AgentC-Test"). Re-registering a token by another carer moves it to that carer (upsert by token). That is correct for a handed-over phone, but it is not tied to a sign-in either. Firebase is not configured locally, so actual delivery could not be observed.
- **Root cause:** Push tokens belong to the employee, not to the sign-in session, so ending a session does not end push delivery.
- **Why it matters:** A lost, stolen or shared phone keeps showing service users' names, visits and addresses after the office has signed it out or the password was changed (UK GDPR Art. 5(1)(f), Art. 32).
- **Enterprise fix:** Store the push token on the `AuthSession` (or link it with a session id). Revoking a session, by any reason, deletes its token. Sends go only to tokens of active sessions. Logout always removes the current device's token server-side.
- **Acceptance criteria:**
  - [ ] After logout (with or without a body), password change, switch-off or suspension, the device's token row is gone, or inactive and not used for sends.
  - [ ] A push to the carer after the office ends their sessions is delivered to no device.
- **Related:** JRY-154 (session controls for office users)
- **Verified:** carer API, DB (`AuthSession`, `EmployeeDeviceToken`), code read. Password change was **not** exercised live, because changing Amina's shared password would break the other testers' scripts.

---

### JRY-195 — Restore the visits a hospital stay called off when the person comes home early, and make the return prompt say what it will actually do
- **Severity:** Critical
- **Journey stage:** service-user absence → discharge
- **Where:**
  - Person → Record Absences → Edit Absence → "Re-apply rota impact…" → dialog "Generate rota from return date?"
  - Code: `careflow-admin/src/features/service-users/components/ServiceUserAbsencesTab.tsx:223-236, 569`
  - Endpoints: `PATCH /service-users/:id/absences/:absenceId`, `GET …/absences/:absenceId/return-impact-preview`, `POST …/visit-plans/:planId/generate-schedule`
  - Server: `service-user-absences.service.ts:288-426` only cancels; it never reinstates.
- **Current behaviour:**
  1. **Admission (UI, 19:10).** I recorded an open-ended "Hospitalised" absence from 09/12/2026. All 24 visits from 9 to 20 Dec went to `CALLED_OFF`.
  2. **Discharge (UI).** I edited the absence to end on **12/12/2026**. The edit dialog said: "No cancellable visits found in this date range; visit-plan skip dates will still be synced."
  3. **Return prompt.** After saving, the UI showed "Generate rota from return date? Would create 10 visit(s) from 12/12/2026". The preview response was `visitsToCreate:10, visitsAlreadyExist:16`.
  4. **Generate.** I clicked **Generate 28 days**. The response was `visitsCreated:38, visitsSkipped:16`.
  5. **Result in the DB.** The skip dates were cut back to 9–12 Dec (8 rows). The **16 visits from 13 to 20 Dec stayed `CALLED_OFF`** (for example `2bbf0cc0` 13 Dec 09:00 and `4dbfb150` 20 Dec 18:00). New visits start on 21 Dec.
  6. **Result in the UI.** The person's Visits tab lists 17 Dec Morning as "Closed". Nothing on the page says the plan expects a visit that day.
  7. **Net effect:** a person discharged on 12 Dec has **no care from 13 to 20 Dec**. No exception or alert is raised.
  8. **Preview mismatch.** The prompt said 10 visits would be created; 38 were created.
- **Root cause:**
  - The absence is applied one way only. On create or extend, jobs are cancelled. On shorten or delete, only the plan's SKIP exceptions are removed (`removeAutoSkipExceptionsForAbsence`).
  - Jobs that were called off are never reinstated.
  - Rota generation treats an existing called-off job in the same slot as "already exists" and skips it.
  - The return preview counts only new jobs beyond the existing ones, so it neither counts nor mentions the called-off ones.
- **Why it matters:**
  - Discharge home is the highest-risk point of a hospital stay. Missed care after discharge risks falls, missed medicines, dehydration and readmission.
  - This breaches Regulation 12 (safe care) and Regulation 9 (person-centred care).
  - It also sets up a failed-discharge safeguarding referral against the provider.
- **Enterprise fix:**
  - Hold the stay as one care-pause record that owns its effects, with the called-off job ids linked by pause id (SSOT-37).
  - When the pause ends or is shortened, reinstate (un-call-off) the linked jobs in the released period. Run allocation checks and re-offer the original carers.
  - Show one impact preview that lists the visits to reinstate, the visits to create, and the carers affected.
  - Make the preview and the result come from the same calculation.
- **Acceptance criteria:**
  - [ ] Shortening a hospital absence restores every visit it called off after the new end date, and shows the count first.
  - [ ] Deleting an absence restores every visit it called off.
  - [ ] The return preview counts reinstated and created visits, and matches what generation then does.
  - [ ] No planned slot in the plan's active period is left without a scheduled or reinstated visit after a discharge.
- **Related:** SSOT-37 (code-read, "Absence end does not reinstate jobs"; this item confirms it live and adds the misleading prompt), JRY-125
- **Verified:** UI (edit dialog text, return prompt, Visits tab), network (`return-impact-preview` and `generate-schedule` responses), DB (job statuses, 8 remaining skip exceptions), code (`service-user-absences.service.ts`, `ServiceUserAbsencesTab.tsx`)

### JRY-196 — Record a hospital admission as a no-charge cancellation with a reason, charge decision and notifications, the same way on every route
- **Severity:** High
- **Journey stage:** service-user absence → visits and billing
- **Where:**
  - Code: `schedule-lifecycle-impact.util.ts:228-237` (`resolveServiceUserAbsenceJobOutcome`), `schedule-lifecycle-impact.service.ts:510-575, 686-748` (`cancelJobInTransaction`)
  - Compared with: `scheduled-jobs-housekeeping/visit-cancellation-reason.util.ts:25-31` (`CLIENT_HOSPITAL_ADMISSION` → `CANCELLED`, `NO_CHARGE`) and `visit-cancellation-validation.util.ts:23-35`
- **Current behaviour:**
  - The UI offers Absence Type "Unplanned Absence" + Reason "Hospitalised" (an emergency admission).
  - The rule returns `CALLED_OFF` for every UNPLANNED absence before it checks the hospital reason. All 24 jobs became **`CALLED_OFF`**, and their notes were set to the absence text.
  - **No `ScheduledJobCancellation` row was written** (count 0). So there is no reason code, no charge decision, and no welfare-checked, family-notified or commissioner-notified flags.
  - On the per-visit route, "Client hospital admission" gives `CANCELLED` with `NO_CHARGE` and a full cancellation record.
  - On that route, a `CALLED_OFF` outcome requires a welfare check ("Welfare check confirmation is required when recording a call-off or missed visit"). The absence route skips that check.
  - The organisation setting `domCancellationHospitalExemption` ("emergency hospital admission is never charged") is never consulted on the absence route.
- **Root cause:** Two code paths record the same event. The absence path writes job statuses directly and bypasses the cancellation service, its reason catalogue and its policy engine.
- **Why it matters:**
  - Reports and dashboards count these visits as call-offs, which look like provider failures.
  - Charge and pay decisions are missing, so the funder and carer outcome is decided by default, not by policy.
  - The commissioner is not told. Many council contracts require notice of a hospital admission.
- **Enterprise fix:** One cancellation service with reason `CLIENT_HOSPITAL_ADMISSION`, used by both routes. Each affected visit gets a cancellation record carrying the charge decision from the funder contract and policy, plus the family and commissioner notification steps. The outcome must not depend on the planned/unplanned flag.
- **Acceptance criteria:**
  - [ ] A hospital absence cancels visits as `CANCELLED` with reason `CLIENT_HOSPITAL_ADMISSION` and a stored charge decision.
  - [ ] Each visit cancelled by an absence has a cancellation record linked to the absence.
  - [ ] The hospital exemption setting and the funder's rules decide the charge (see JRY-208).
- **Related:** JRY-125, JRY-110, SSOT-37
- **Verified:** UI (Unplanned + Hospitalised), DB (24 jobs `CALLED_OFF`; `scheduledJobCancellation` count 0), code

### JRY-197 — Hold an open-ended hospital stay as a paused package with an expected return and a review date, not a year of skip dates
- **Severity:** High
- **Journey stage:** service-user absence
- **Where:** `visit-plan-absence-sync.util.ts` (`syncVisitPlanSkipExceptionsForAbsence`); person header; visit plan status
- **Current behaviour:**
  - The absence from 09/12/2026 with **no end date** created **732 SKIP exceptions** (9 Dec 2026 to 9 Dec 2027, two slots a day).
  - The coordinator notification said: "24 visits were cancelled or called off; 732 visit-plan skip dates added".
  - The visit plan stayed `ACTIVE`, and the person stayed Active. The person header shows no "in hospital" state.
  - No expected-return date or review date is asked for.
  - After 12 months the skips run out and visits regenerate with no prompt.
- **Root cause:** An open-ended absence is turned into dated per-slot exceptions over a fixed horizon. It is not modelled as a lifecycle pause (SSOT-37).
- **Why it matters:**
  - Nobody is prompted to chase the ward, so stays drift with no review.
  - The person's status is wrong for safeguarding and capacity planning.
  - 700+ rows are written per absence and must all be unwound.
  - Care can restart unannounced a year later.
- **Enterprise fix:**
  - A hospital stay sets the package to paused (ON_HOLD) with an expected return date, a ward contact and a review-due date.
  - A job chases overdue reviews.
  - The package resumes only through an explicit return or discharge action (JRY-195).
- **Acceptance criteria:**
  - [ ] An open-ended hospital absence creates no per-day skip rows; it pauses the plan with a review date.
  - [ ] The person header and lists show "In hospital since …".
  - [ ] A reminder fires when the review date passes with no update.
- **Related:** SSOT-37, SSOT-18
- **Verified:** UI (dialog with no end date), DB (732 exceptions, plan ACTIVE), notification row text

### JRY-198 — Start a reassessment and care-plan review when a person is discharged from hospital
- **Severity:** High
- **Journey stage:** discharge
- **Where:**
  - `service-user-absences.service.ts` (no reassessment hook)
  - `surveys/survey-event-triggers.service.ts:475-480` (`HOSPITAL_DISCHARGE` trigger)
  - `ServiceUserAbsencesTab.tsx` (no review step)
- **Current behaviour:**
  - Ending the absence (discharge on 12/12) offered only "Generate rota from return date?".
  - No reassessment, care-plan review or risk-review task was created. The visit plan is unchanged.
  - The only automatic reaction to a hospital discharge in the code is a **satisfaction survey trigger** (`HOSPITAL_DISCHARGE`).
  - The incident for the same fall (INC-2026-000002, suspected fractured hip) had a corrective measure "reassess falls risk on discharge". That measure is not linked to the absence and cannot be triggered by it.
- **Root cause:** The absence has no lifecycle link to assessment or care planning. Discharge is not modelled as an event.
- **Why it matters:**
  - Needs usually change after an admission: mobility, a new hoist, new medicines.
  - Restarting the old plan unchanged risks unsafe moving and handling and wrong medicines. This is a Regulation 9 and Regulation 12 issue.
  - CQC expects needs to be reassessed after a significant change.
- **Enterprise fix:** Discharge (end of the care pause) creates a reassessment task due within a configurable time (for example 72 hours). It flags the care plan and risk assessments for review, and shows a "post-discharge" banner to carers until the review is signed off. Medication reconciliation against the discharge letter is part of the task.
- **Acceptance criteria:**
  - [ ] Ending a hospital absence creates a reassessment/review task with an owner and a due date.
  - [ ] Visits after discharge show carers that a review is pending.
  - [ ] Open incident actions for the same person can be linked to the discharge task.
- **Related:** SSOT-31, SSOT-37
- **Verified:** UI (discharge flow), DB (no task or review rows), code (survey trigger)

### JRY-199 — Show hospital days on the MAR as "Hospitalised", not as doses due
- **Severity:** Medium
- **Journey stage:** service-user absence → medication
- **Where:** `GET /service-users/:id/medication-chart/regular?month=2026-12`; MAR legend code `H` "Hospitalised"
- **Current behaviour:**
  - With the hospital absence 9–12 Dec in place, the MAR for "AgentH-Test Warfarin 1mg" (18:00) shows `cellState:"due"`, "Due" for 9, 10, 11 and 12 Dec.
  - The legend has `H — Hospitalised` (`requiresReview:false`), but the absence never applies it.
- **Root cause:** The MAR grid is built from the medication schedule only. It does not read `ServiceUserAbsence`.
- **Why it matters:**
  - Once the dates pass, these doses count as missed. That inflates MAR exception figures and medication audit evidence, and may trigger missed-medication escalations for a person in hospital.
- **Enterprise fix:** The MAR grid and completion statistics read the care-pause record and mark doses inside it as `H` automatically (overridable), with the absence as the source.
- **Acceptance criteria:**
  - [ ] Doses on days covered by a hospital absence show "Hospitalised" and are excluded from due and missed counts.
- **Related:** JRY-144, QM-INT-04
- **Verified:** API (MAR grid response), DB (absence row)

### JRY-200 — Open the hospital-absence flow when an incident records that the person was admitted to hospital
- **Severity:** High
- **Journey stage:** incident → service-user absence
- **Where:** `/incidents/raise` "Hospital outcome → Admitted to hospital? Yes"; `incidents.service.ts` (`admittedToHospital` is used only by CQC candidates and the candour hint)
- **Current behaviour:**
  - I raised INC-2026-000002 in the UI: a fall, "Admitted to hospital: Yes". The success page said "Incident reported successfully. The appropriate manager has been notified."
  - No absence was created (the absence count stayed 1, the earlier one from 9 Dec).
  - The visits for 7 Dec 09:00 and 18:00 and 8 Dec stayed on the rota, including 8 Dec 18:00 allocated to Chloe (`1d490004`).
  - Neither the incident page nor the success page suggests recording the admission.
- **Root cause:** Hospital admission is a field on the incident. It is not an event that drives the person's care pause.
- **Why it matters:**
  - Carers are sent to an empty house the next morning. They may then raise a missed-visit or welfare escalation, or call the police.
  - The office must remember to re-key the same fact in a second module.
- **Enterprise fix:**
  - "Admitted to hospital = Yes" on a service-user incident opens (or requires a decision on) the hospital-stay flow, prefilled with the date, hospital and incident link.
  - The incident shows the linked stay.
- **Acceptance criteria:**
  - [ ] Saving an incident with "Admitted to hospital: Yes" prompts the hospital absence, prefilled.
  - [ ] The absence and the incident link to each other.
- **Related:** JRY-125 (same root cause on the per-visit cancellation route), SSOT-37
- **Verified:** UI (raise form, success page), network (`POST /api/incidents` 201, `admittedToHospital:true`), DB (absence count, jobs)

### JRY-201 — Do not let closing an incident lock out its open Duty of Candour steps and corrective actions
- **Severity:** Critical
- **Journey stage:** incident → closure
- **Where:**
  - `IncidentNextStepBar.tsx:205-224` (close dialog)
  - `incidents.service.ts:5114-5226` (`assertClosable`, `assertCandourClosable`)
  - `assertIncidentEditable` on every candour and action write
- **Current behaviour:**
  1. **Close dialog (UI).** INC-2026-000002 (High) was in Awaiting Closure, with one **mandatory overdue** action, one **non-mandatory** open action, and Duty of Candour "Yes" with no step done. **Close incident** showed:
     - "1 mandatory corrective measure is not complete. Closing now overrides it…"
     - "Duty of Candour isn't complete for Hazel AgentH-Test. Closing now is recorded on the timeline with your reason; **finish the steps as soon as you can**."
     - The non-mandatory open action was not mentioned.
  2. **Close.** With a reason, the incident closed (`POST …/status` 201, `CLOSED`).
  3. **Candour after closure.** `POST /incidents/:id/candour/:suId/told` returned **400 "This incident is closed. Reopen it to make changes."**
  4. **Action after closure.** `POST /incidents/actions/:id/complete` returned the same 400.
  5. **Stranded actions.** Both actions stay `NOT_STARTED`; the mandatory one shows `displayStatus:"OVERDUE"`.
     - They remain overdue for ever.
     - Analytics still counts them, because `overdueActions` in `incident-analytics.service.ts:225` is not filtered by incident status.
  6. **No notification.** Nobody was notified of the closure or the override.
- **Root cause:**
  - Closure is a hard read-only state that covers dependent obligations which have their own life after closure: candour letters, the results of enquiries, and long-running actions.
  - Overrides are allowed, but the obligations are then frozen.
  - Non-mandatory actions are ignored by the closure checks.
- **Why it matters:**
  - Regulation 20 requires the in-person notification, the written follow-up and sharing the results. The product tells the manager to "finish as soon as you can" and then makes that impossible without reopening. A Reg 20 failure is a CQC offence with a fixed penalty.
  - Open actions are lost from every worklist, so the "lessons learned" loop never completes.
- **Enterprise fix:**
  - Keep Duty of Candour and corrective actions as obligations that stay editable after closure, under their own permissions and audit.
  - Either block closure while a Reg 20 step is missing (with an explicit registered-manager override that schedules the remaining steps), or let closure stand while obligations continue.
  - List every open action, mandatory or not, in the close dialog. Require each one to be completed, cancelled or carried to an action plan.
  - Exclude or flag actions on closed incidents in analytics.
- **Acceptance criteria:**
  - [ ] After an override close, the candour steps can still be recorded and the actions can still be completed (API and UI).
  - [ ] The close dialog lists all open actions, and closing requires a decision for each.
  - [ ] Overdue counts never include actions that can no longer be completed.
- **Related:** QM-JRN-04, QM-GOV-02, QM-INT-03
- **Verified:** UI (close dialog text, Closed page "read-only"), network (status 201), API (400 on candour and action after close), DB (status history), code

### JRY-202 — Give Duty of Candour a statutory clock, reminders and a letter, on by default
- **Severity:** High
- **Journey stage:** incident → Duty of Candour
- **Where:**
  - `OrganisationGeneralSettings.incidentCandourOverdueDays` (null in this database)
  - `incident-candour.util.ts:198-210` (`candourOverdue`), `incident-candour.service.ts:244-260`
  - Incident page tab "Duty of Candour"
- **Current behaviour:**
  - **Prompt and decision (works).** The Review step correctly said "Likely Duty of Candour: High severity, admitted to hospital. Decide with a health professional." I recorded Yes, harm "Change to the structure of the body", and a health professional.
  - **What the tab shows.** Three steps (Told in person / Written follow-up / Results shared) with **no due date or countdown**.
    - The written follow-up asks for an uploaded copy. The product does not produce an apology letter or template.
  - **Overdue rule.** It covers step 1 only, and only when `incidentCandourOverdueDays` is set. That setting is `null`, so **nothing is ever overdue**.
  - **No reminders.** No reminder or notification job exists for candour.
- **Root cause:** Candour is modelled as a checklist with an optional single threshold. The legal timescales are not encoded, and no scheduler or document generation exists.
- **Why it matters:**
  - Regulation 20 requires notification "as soon as reasonably practicable" and a written follow-up. CQC expects evidence of timeliness.
  - With the default configuration, a provider gets no warning at all. Failing to comply is a prosecutable offence.
- **Enterprise fix:**
  - Ship a default candour policy: step 1 due within N days of the duty starting, written follow-up within 10 working days, results when the enquiries conclude. Make it configurable per organisation, but never off by default.
  - Add reminders and escalation to the registered manager.
  - Generate the apology letter from a governed template, with the facts, enquiries and apology prefilled, store it as the 20(6) copy, and record how it was sent.
- **Acceptance criteria:**
  - [ ] A "Yes" decision shows due dates for every step, and overdue steps alert the owner and the registered manager.
  - [ ] A new organisation has the candour timescales active with no configuration.
  - [ ] The written follow-up can be generated from a template and is stored as the copy.
- **Related:** QM-INT-03, QM-DPC-07, JRY-80 (pattern: settings without behaviour)
- **Verified:** UI (Review and Duty of Candour tab text), DB (setting null), code

### JRY-203 — Support RIDDOR for staff injuries: a decision, the 7-day incapacity test, a 15-day clock and a submission record
- **Severity:** High
- **Journey stage:** incident → regulatory outputs (staff)
- **Where:**
  - `IncidentReviewSection.tsx:49-51` (hidden "External notification required?"), `IncidentExternalBody.bodyType` ("HSE" free entry)
  - `docs/PRODUCT_GAPS_FROM_POLICY_AUDIT.md:51` (#25)
- **Current behaviour:**
  - I raised INC-2026-000004: Accident → Manual Handling, affected = staff member Chloe Mensah, "GP signed her off for 3 weeks". It was raised through the API with the same payload shape as the office form.
  - Its Review step (UI) shows the same four questions and "Duty of Candour: Not applicable — no service user was affected". It has **no RIDDOR question, no over-7-day incapacity test and no 15-day deadline**.
  - The page contains neither "RIDDOR" nor "HSE".
  - Code search finds RIDDOR only in a comment and an HSE hint label.
  - Nothing links the incident to an employee absence (the absence model has no work-injury type and no incident link).
- **Root cause:** Regulatory reporting is modelled only for CQC, and as a detached suggestion (QM-JRN-04). Staff-injury reporting duties were never modelled.
- **Why it matters:** RIDDOR 2013 requires over-7-day incapacitation injuries to be reported to HSE within 15 days. Failing to report is a criminal offence for the employer. Inspectors and insurers ask for the RIDDOR log.
- **Enterprise fix:**
  - Add a RIDDOR obligation type in the same notification-obligation engine as CQC (QM-NOT-01).
  - It is suggested by rules: staff injury, absence over 7 days (from the linked employee absence with a work-injury reason), specified injuries, dangerous occurrences.
  - It carries its clock and reminders, records the HSE reference and submission date, and lists the cases in a RIDDOR log.
- **Acceptance criteria:**
  - [ ] A staff-injury incident linked to more than 7 days' work-injury absence creates a RIDDOR obligation due 15 days after the incident.
  - [ ] Submission records the HSE reference, and the obligation closes.
  - [ ] A RIDDOR register report exists.
- **Related:** QM-JRN-04, QM-NOT-01, PRODUCT_GAPS #25
- **Verified:** UI (Review step text for INC-2026-000004), API (raise), code (grep)

### JRY-204 — Link a medication-error incident to the MAR entry, flag the entry for correction, and prompt clinical advice
- **Severity:** High
- **Journey stage:** incident → medication error
- **Where:**
  - `/incidents/raise` "Medication details" (`IncidentCategoryDetailsFields.tsx:370-451`), `incident-category-details.util.ts:136-143`
  - `IncidentRelatedCareRecord.externalId` (not validated, `incident-care.service.ts:701-735`)
  - `POST /service-users/:id/medication-events`
- **Current behaviour:**
  1. **Setup.** I added "AgentH-Test Warfarin 1mg", 3 tablets at 18:00. I then recorded a MAR entry on behalf of Chloe: `08135daf…`, status **G "Given"**, `doseGiven:"5 tablets"` against `doseSnapshot:"3 tablets"`. It was accepted with no warning.
  2. **Raise (UI).** INC-2026-000003 (Medication Incident → Wrong Dose). The form offers the person's medicines, scheduled and actual dose, and "MAR entry affected? Yes/No". **No MAR entry can be selected.**
  3. **What is saved.** The incident stores `medicationId` plus `marEntryAffected:true` only.
  4. **MAR entry afterwards.** It is still "Given": `managerReviewedAt:null`, no correction or incident link, no discrepancy flag.
  5. **No clinical prompt.** Neither the incident nor the MAR prompts contacting the GP, a pharmacist or NHS 111. This was an anticoagulant overdose.
  6. **Not a CQC candidate.** The incident does not appear in the CQC candidates.
- **Root cause:**
  - Incident and eMAR are separate modules with no foreign link.
  - The MAR accepts a dose that differs from the prescribed dose without a check.
  - Clinical escalation rules exist for neither the incident category nor the MAR.
- **Why it matters:**
  - The legal MAR shows a correct "Given" for an overdose.
  - Auditors cannot reconcile medication incidents with MAR exceptions.
  - A warfarin overdose needs same-day clinical advice. That is a Regulation 12 (proper and safe management of medicines) and NICE SC1 issue.
- **Enterprise fix:**
  - The medication incident picks the specific MAR entry (or entries).
  - Linking marks the entry "under incident" and requires a documented correction or annotation, keeping the original.
  - The MAR flags any `doseGiven` that differs from the prescribed dose and opens an incident prompt.
  - A rule table (drug class, error type) drives an escalation task to "seek GP/111/pharmacist advice", with the outcome recorded.
  - Validate `externalId` against the person's records.
- **Acceptance criteria:**
  - [ ] A medication incident can be linked to a MAR entry, and the MAR shows the link.
  - [ ] Recording a dose different from the prescription warns and requires a reason or an incident.
  - [ ] A wrong-dose incident on a high-risk medicine creates a clinical-advice task with an outcome.
- **Related:** QM-INT-04, JRY-80, JRY-78
- **Verified:** UI (raise form fields, incident page "MAR entry affected: Yes"), API, DB (MAR event fields, incident `categoryDetails`), code


### JRY-205 — Return the schedule impact of an absence to the screen instead of dropping it in the response envelope
- **Severity:** Medium
- **Journey stage:** service-user absence
- **Where:**
  - `common/interceptors/response.interceptor.ts:36-42` (rebuilds `{message, data, meta}` and drops other keys)
  - `service-user-absences.service.ts:266-270` (returns `scheduleImpact` beside `data`)
  - `ServiceUserAbsencesTab.tsx:215-251`
- **Current behaviour:**
  - Saving the absence that called off 24 visits showed the toast **"Absence recorded — Absences have been saved."**
  - The UI code would say "24 visits updated on the rota; 732 visit-plan skip dates added", but the network response (`POST …/absences` 201) has **no `scheduleImpact`** field. The interceptor dropped it.
  - The same happens on edit ("Absence updated").
- **Root cause:** The global response envelope keeps only `message`, `data` and `meta`. Services that return sibling keys lose them silently.
- **Why it matters:** The office is not told that 24 visits and two carers' allocations were just removed. Errors (wrong dates, a missing end date) go unnoticed.
- **Enterprise fix:**
  - Put impact results inside `data` (or `meta`) by contract.
  - Add a typed response DTO and an e2e test that the toast data arrives.
  - Audit other endpoints that return sibling keys.
- **Acceptance criteria:**
  - [ ] The absence create and update responses include the jobs cancelled and the skip dates added, and the toast shows them.
- **Related:** JRY-68, JRY-70 (pattern: misleading success messages)
- **Verified:** UI (toast), network (response body), code

### JRY-206 — Notify the right people at each incident step: action assigned, action overdue, closed with override, reopened
- **Severity:** Medium
- **Journey stage:** incident lifecycle
- **Where:** `notification` rows for INC-2026-000002 from 19:17 to 19:30 UTC; `incidents.service.ts`
- **Current behaviour:**
  - The only notifications were "Accident reported — INC-2026-000002" (`INCIDENT_REPORTED`, 4 recipients) and "Escalation required — Hazel AgentH-Test" after the review answer.
  - **No notification** was sent when:
    - a mandatory action was assigned to Sophie Langley (already overdue);
    - a second action was assigned to Eleanor Briggs;
    - the incident was closed with an override of mandatory actions and candour;
    - the incident was reopened.
  - No notification type exists for incident actions, and no overdue-action job exists.
  - The reporter (Chloe) is never told the outcome.
- **Root cause:** Notification hooks exist only at raise and escalation. Actions have no assignee channel (QM-GOV-03), and closure overrides are only audit-logged.
- **Why it matters:**
  - Actions with owners and due dates do nothing if the owner never hears of them.
  - A closure that overrides statutory steps should reach the registered manager.
- **Enterprise fix:** An event-driven notification map per incident transition (assigned, due soon, overdue, closed, override used, reopened), with recipients configured by role and branch, delivered in-app and by email or push, plus a daily overdue digest.
- **Acceptance criteria:**
  - [ ] Assigning an action notifies the assignee; an overdue action notifies the assignee and the owner.
  - [ ] An override close notifies the registered manager with the reason.
- **Related:** QM-GOV-03, QM-JRN-05, QM-AUD-11
- **Verified:** DB (notification rows), UI (assignment), code

### JRY-207 — Refuse a corrective-measure due date in the past
- **Severity:** Low
- **Journey stage:** incident → corrective measures
- **Where:** Add corrective measure dialog; `POST /incidents/:id/actions`
- **Current behaviour:** I entered due date 01/12/2026 on 6 Dec. There was no warning. The action was created as `displayStatus:"OVERDUE"`, `isOverdue:true` from the start (`a0db4113…`).
- **Root cause:** There is no date validation against today on create.
- **Why it matters:** Typing errors create instantly overdue actions that skew overdue figures. It suggests the measure was planned late.
- **Enterprise fix:** Validate that `dueDate ≥ today` on create (allow a past date only with a reason when recording historic actions).
- **Acceptance criteria:**
  - [ ] Creating an action with a past due date is rejected or needs a stated reason.
- **Related:** QM-JRN-14
- **Verified:** UI, network response

### JRY-208 — Apply the funder's hospital-stay rules: retainer or hold period, carer pay protection and commissioner notice
- **Severity:** Medium
- **Journey stage:** service-user absence → billing and pay
- **Where:** `Funder`, `ServiceUserFunding` (no retainer or hold fields; a schema search for "retain" finds nothing); absence flow
- **Current behaviour:**
  - The 24 visits called off by the hospital absence produce no charge and no pay. They have no cancellation records, so neither invoice nor timebank logic picks them up.
  - The product cannot express the common council terms "pay a retainer for the first N days of an admission" or "hold the package for up to N weeks". Nor can it express a provider policy of protecting carers' pay for short-notice call-offs.
  - The commissioner is not told about the admission.
- **Root cause:** Funder contracts have no absence or hold terms, and the absence flow does not reach billing.
- **Why it matters:**
  - Lost retainer income where contracts allow it.
  - Packages can be lost because the hold period was not tracked.
  - Carers lose expected pay with no decision recorded (JRY-108).
- **Enterprise fix:**
  - Add contract terms on the funder agreement: a retainer percentage and maximum days, a hold period, and a notification requirement.
  - The care pause applies them to create retainer charge lines, set a hold-expiry review, and send commissioner notice.
  - Pay rules decide carer pay for call-offs.
- **Acceptance criteria:**
  - [ ] A funder with a 7-day 100% retainer produces retainer charge lines for the first 7 days of a hospital stay.
  - [ ] Package-hold expiry raises a review task.
- **Related:** JRY-108, JRY-110, JRY-196
- **Verified:** DB (no cancellation rows, schema search), code

### JRY-209 — Fix the incident close dialog's wording and the review section's invalid markup
- **Severity:** Low
- **Journey stage:** incident closure / review
- **Where:** `IncidentNextStepBar.tsx:224`; `IncidentReviewSection.tsx` (severity legend)
- **Current behaviour:**
  - The close-reason field in "Close with items still open" uses the **reopen** placeholder "e.g. new information from the family, action not effective".
  - The console logs "In HTML, <div> cannot be a descendant of <p>" on every incident page. A `Badge` (div) sits inside the severity legend `<p>`.
- **Root cause:** A shared reason input is reused without context-specific copy. `Badge` renders a block element.
- **Why it matters:** Managers write closure reasons against a misleading prompt, and those reasons become regulatory evidence. The invalid DOM is an accessibility and hydration risk.
- **Enterprise fix:** Use a context-specific placeholder ("why you are closing with these items open"); render `Badge` as inline (span) or change the legend element.
- **Acceptance criteria:**
  - [ ] The close dialog shows close-specific guidance.
  - [ ] No DOM-nesting errors on the incident page.
- **Related:** QM-UX
- **Verified:** UI (dialog DOM), console

---

### JRY-210 — Price sleeping and waking nights from a night rate that actually applies to the visit
- **Severity:** High
- **Journey stage:** night care, pay and charge
- **Where:** visit plan "Night type" (`/service-users/:id/visit-plan` → Add visit — Night); `billing-cards.service.ts:1091` `resolveForEmployee` (one card per carer, chosen without looking at the visit); `visit-reconciliation.util.ts:898-921` (pay) and `:1142-1163` (charge) return `null` when the card has no `SLEEP_IN` / `WAKING_NIGHT` rule; `visit-reconciliations.service.ts:4255-4264` and `:4386-4396` raise `RATE_MISSING`.
- **Current behaviour:**
  - The visit editor says, for a sleeping night, "Ends the next morning. The carer may sleep. Paid and charged at the fixed sleep-in rate." and, for a waking night, "Paid and charged per hour at the waking night rate." The plan saved `nightDuty` SLEEPING_NIGHT (slot `d85f9055`) and WAKING_NIGHT (slot `07508e6e`), and every generated job carries it in `metadata.nightDuty`.
  - **No pay card and no charge card in the organisation has a night rule.** DB: pay rule types in use are PER_VISIT_FEE, TRAVEL_TIME, PREMIUM, WAITING_TIME, UPLIFT, FIXED, DEDUCTION, HOURLY, MILEAGE; charge methods in use are HOURLY_PRO_RATA and FIXED_VISIT only.
  - The seeded card "Sleep-in & Waking Night" (`PAY-NGT-2026`, ORGANISATION_DEFAULT, label "Night visits") holds `FIXED ANY £62.50 "Sleep-in shift fee"`, `HOURLY ANY £12.21 "Sleep-in awake"`, `HOURLY ANY £14.75 "Waking night hourly"`: these are day-visit rule types, so the night pricing branch never reads them.
  - The card is also never chosen for a night visit: `GET /billing/pay-cards/resolve/{Amina}` and `/{Chloe}` both return `MATCHED PAY-INT-2026 Internal Staff Pay` (HOURLY weekday/Saturday/Sunday only). Pay cards are resolved per carer, not per visit type, so a day carer doing a night is always priced on her day card.
  - Running the shipped pricing code (`dist/src/billing/visit-reconciliation.util.js`) for Chloe's 6 Dec waking night (22:00–07:00) on PAY-INT-2026: `calculatePayableAmount(..., 'WAKING_NIGHT')` → **null**. The same 9 hours as an ordinary visit → £118.70. Nora's charge card (`CHG-PVT-PREM-2026`, ORGANISATION_DEFAULT) also has no night rule, so the charge is null as well.
  - Result: every sleeping and waking night planned on this system lands in the finance exception queue with "No sleeping night rate on this pay card…" for pay and for charge; nobody is warned when the night visit is planned, activated or allocated.
- **Root cause:** Night duty is priced only from dedicated `SLEEP_IN`/`WAKING_NIGHT` rules on whichever card applies to the carer and the person; card selection ignores the type of visit; nothing checks at plan time that a night rate exists; seed data models night pay with day-visit rule types.
- **Why it matters:** Carers doing nights are not paid until finance hand-prices each one; families and commissioners are not invoiced. The screen promises a rate that does not exist.
- **Enterprise fix:** Resolve the night rate per visit: the carer's card must carry a night rate, or a night-duty card is selected by visit type, with a defined precedence. Block activation of a plan with a night visit (and allocation of a carer to one) when no pay or charge night rate resolves, naming the missing card. Migrate seeded night cards to `SLEEP_IN` / `WAKING_NIGHT` rule types.
- **Acceptance criteria:**
  - [ ] Activating a plan with a sleeping or waking night is refused, with the card named, when no night pay or charge rate resolves for the visit date.
  - [ ] A completed sleeping night with a resolvable rate is priced without manual intervention.
  - [ ] The "Sleep-in & Waking Night" card prices night visits for the carers it is meant for.
- **Related:** JRY-107 (rates below NMW on the same cards), JRY-61
- **Verified:** UI (visit editor text), API (resolve endpoints), DB (rule types, job metadata), shipped code executed, code read
- **Tested on batch 4 code (20:25 UTC):** still open. `resolve` for Chloe → PAY-INT-2026. The new care-start gate (`care-start-readiness.service.ts`) checks that *a* charge card applies, not that it has a night rate, and does not check pay at all. Note: `quote-billing-carry-over.util.ts:218-302` does create SLEEP_IN / WAKING_NIGHT *charge* rules for people converted from a quote with night patterns, so the charge side is covered only on that path; pay never is.

### JRY-211 — Record sleep-in disturbances and pay for the time actually worked during a sleep-in
- **Severity:** High
- **Journey stage:** night care, carer app and pay
- **Where:** carer app `employee-app-visits.controller.ts` (no endpoint for night wake-ups/disturbances); `pay-overnight.util.ts:23` `calculateSleepInPay` (awake minutes, minimum call-out, conversion to waking night) has **no caller**; `visit-reconciliation.util.ts:898-908` pays `rule.amount` for any SLEEPING_NIGHT.
- **Current behaviour:**
  - Carer app visit detail for Nora's night shows "Waking night" / "Sleeping night" tags and the 22:00–07:00 window, but there is no way to log being woken, how long, or why. The only "disturbed" value is a sleep-quality observation about the person (`observation-sleep.catalog.ts`).
  - Shipped pricing: a sleeping night pays the flat allowance whatever happened. With a `SLEEP_IN £62.50` rule, a carer who left at midnight after 2 hours is paid £62.50; a carer up for 4 hours with the person is also paid £62.50.
  - `calculateSleepInPay` and `calculateWakingNightPay`, `calculateLiveInDayPay`, `calculateOnCallStandby` exist but nothing calls them.
- **Root cause:** Sleep-in was modelled as a flat fee; the disturbance model was written as a helper but never wired to a carer record, the reconciliation or the charge.
- **Why it matters:** Time a sleep-in carer is awake and working must be paid (and at least NMW, see JRY-212). Commissioners usually pay a disturbance supplement; without a record the provider cannot evidence or bill it, and frequent disturbances (a sign the person needs a waking night) are invisible to the care review (Reg 9, 12).
- **Enterprise fix:** Carer app records each disturbance (start, end, reason, task) during a sleeping night; reconciliation pays allowance + awake time (with minimum call-out) from the card, converts to waking night when the rule says so, and charges disturbances per contract; repeated disturbances raise a review prompt on the care plan.
- **Acceptance criteria:**
  - [ ] A carer can log disturbances on a sleeping night and the office sees them.
  - [ ] Pay = allowance + awake minutes priced by the card; charge follows the contract.
  - [ ] A sleeping night with more than the configured awake time prompts a care review.
- **Related:** JRY-210, JRY-212
- **Verified:** carer API (visit detail), shipped code executed, code read (grep: no caller)

### JRY-212 — Apply the minimum-wage rules for sleep-ins and live-in work, not the whole shift as working time
- **Severity:** High
- **Journey stage:** pay, NMW check
- **Where:** `payroll-runs.service.ts:168-176` (hours for NMW = `visitReconciliation.payableMinutes` for every VISIT_PAY line); `nmw-period.util.ts:178-197` `nmwTreatment` (no night-duty case); `pay-items.util.ts:47-56` LIVE_IN pay item `includesInNmwPay: true, countsAsNmwHours: false`.
- **Current behaviour:**
  - A sleeping night is a VISIT_PAY line whose 540 payable minutes are counted as NMW working time. A £62.50 sleep-in therefore reads as £6.94/h and is reported as an NMW shortfall (and topped up), although under *Royal Mencap Society v Tomlinson-Blake* [2021] UKSC 8 time asleep on a sleep-in is not time work for NMW; only time awake for the purpose of working counts. That awake time is not recorded at all (JRY-211), so the real NMW position cannot be computed.
  - Live-in pay entered as a pay item counts as NMW pay but adds no NMW hours. Live-in work is "unmeasured work" for NMW and needs a daily average agreement (hours) to be checked; as built, live-in pay inflates the pay side of the period with no hours, which can hide a shortfall on the carer's visit hours in the same period.
- **Root cause:** The NMW engine treats every visit minute the same and has no notion of sleep-in time or unmeasured work.
- **Why it matters:** HMRC enforcement either way: false shortfalls lead to wrong top-ups; hidden shortfalls are underpayment. Naming scheme exposure.
- **Enterprise fix:** Classify night-duty minutes: sleeping-night minutes are "available, asleep" (excluded from NMW hours) except recorded awake minutes; waking-night minutes are working time. Live-in pay requires a recorded daily average agreement whose hours count. Show the classification on the NMW report.
- **Acceptance criteria:**
  - [ ] A sleep-in with no disturbance adds 0 NMW hours; recorded awake minutes are counted.
  - [ ] Live-in pay cannot be paid without an hours agreement, and those hours count for NMW.
- **Related:** JRY-107, JRY-61, JRY-211, JRY-215
- **Verified:** code read (payroll and NMW utilities)

### JRY-213 — Price night shifts that cross into or out of a bank holiday by the hours worked on each day
- **Severity:** High
- **Journey stage:** bank holidays, pay and charge
- **Where:** `visit-reconciliation.util.ts:1027-1074` `pickNightDutyPayRule` ("The allowance of the local day the shift starts on (PC-19)"), `:918-921` waking night = one hourly rate × all minutes; charge `:1076-1121` and `:1153-1163` the same.
- **Current behaviour (shipped code executed, Europe/London, England calendar 25 and 28 Dec, rules WAKING_NIGHT ANY £14.75 and BANK_HOLIDAY £22.00):**
  - Waking night Sun 27 Dec 22:00 → Mon 28 Dec 07:00 (7 of 9 hours on the substitute Boxing Day bank holiday): **£132.75** (9 h × £14.75). Banded by day it would be £183.50.
  - Waking night Mon 28 Dec 22:00 → Tue 29 Dec 07:00 (2 hours on the holiday): **£198.00** (9 h × £22.00). Banded: £74.25 + … = £147.25.
  - Charge rules WAKING_NIGHT ANY £25 / BANK_HOLIDAY £40 for 27→28 Dec: **£225** (no enhancement for the 7 holiday hours).
  - Nora's real rota has exactly these shifts: waking night `f0a5cd1b` (27→28 Dec, Chloe) and sleeping nights `1a2338ac` (25→26 Dec) and `450f44bb` (28→29 Dec, Amina).
  - Ordinary hourly visits are priced by time band and day (the BANDED_HOURLY path splits at midnight), so the same 9 hours entered as a normal visit are paid correctly per day.
- **Root cause:** Night duty bypasses the banded pricing engine and takes one rate for the shift from its start day.
- **Why it matters:** Carers working Christmas and bank-holiday nights are underpaid, or overpaid on the night after; charges miss contractual enhancements. Pay and charge cannot be explained line by line to a carer or commissioner.
- **Enterprise fix:** Price waking nights through the banded engine (per-minute day type and band); for sleep-ins, apply a defined, configurable rule (e.g. the day with most hours, or the holiday rate if any part falls on it) shown on the card, and show the split on the reconciliation.
- **Acceptance criteria:**
  - [ ] A waking night crossing midnight into a bank holiday pays and charges the holiday hours at the holiday rate.
  - [ ] The reconciliation shows the per-day split for every night shift.
  - [ ] The sleep-in holiday rule is configurable and visible on the card.
- **Related:** JRY-210, JRY-214
- **Verified:** shipped code executed (`I/price.cjs`), DB (rota), code read

### JRY-214 — Keep the bank-holiday calendar complete ahead of the rota, and price charges from the same calendar as pay
- **Severity:** High
- **Journey stage:** bank holidays
- **Where:** Billing → Bank holidays (`/billing?tab=bank-holidays`); `bank-holidays.service.ts:181` `importFromGovUk` (manual only, no scheduled job); `visit-reconciliations.service.ts:4221-4229` (charge holiday set loaded from the **pay** window, default region only); `calculateBillableAmount` window has no `calendar` (`visit-reconciliation.util.ts:1123-1137`), `pickNightDutyChargeRule` takes no calendar.
- **Current behaviour:**
  - DB `BankHoliday` for 2026–2027: only the 8 England & Wales 2026 dates (incl. 25 Dec and "Boxing Day (substitute)" 28 Dec). **No 2027 dates in any nation; no Scotland or Northern Ireland dates at all.** The screen says: "England & Wales 2027: No dates are recorded for 2027 … Visits on a missing date are paid as an ordinary day."
  - The rota already contains 2027 visits (e.g. Nora `6ffafa8b` 1 Jan 2027 22:00, `9129dfc4` 2 Jan; Arthur's 1 Jan request; Doris's 1–3 Jan). Nothing alerts finance or payroll; the only signal is the banner on this settings tab.
  - The banner is not what the code does: for a pay card with holiday rates, `calendarHoldForPay` (R-27) **holds** pay with a reason instead of paying an ordinary day. Charges are not held: `resolveSpecialDay` falls back to the fixed dates 25/26 Dec and 1 Jan, so New Year's Day 2027 is charged as a holiday, but Good Friday 26 Mar, Easter Monday 29 Mar, 3 May, 31 May, 30 Aug and the 27/28 Dec 2027 substitutes would be charged as ordinary days.
  - The page's "When a holiday falls on a weekend" policy and organisation special days are "carer pay only; client charges are not changed by it" — so pay and charge can disagree about the same day (e.g. policy "substitute weekday only": carer paid ordinary on Sat 26 Dec 2026, client charged Boxing Day rate by fixed date).
- **Root cause:** The calendar is reference data imported by hand; there is no horizon check against the rota; charges use a separate, simpler holiday resolution than pay.
- **Why it matters:** Wrong pay and invoices for the highest-rate days of the year; carers' pay silently held from 1 Jan; disputes with commissioners whose contracts follow the published calendar.
- **Enterprise fix:** Scheduled import from GOV.UK for all nations with an alert when any nation lacks dates within the rota horizon + 13 months; one calendar service used by pay and charge (with the contract's own holiday policy for charges); fix the banner text to state the actual behaviour (pay held, charge …).
- **Acceptance criteria:**
  - [ ] The calendar always covers the rota horizon; a gap raises a task to finance before any visit falls in it.
  - [ ] Pay and charge classify every day from the same calendar service.
  - [ ] The banner describes what happens to pay and to charges on a missing date.
- **Related:** JRY-213, JRY-84 (bank holidays held separately in billing)
- **Verified:** UI (bank holidays tab text), DB (BankHoliday rows, 2027 jobs), code read

### JRY-215 — Make live-in care a scheduled, monitored and paid service, not a profile form
- **Severity:** Critical
- **Journey stage:** live-in care
- **Where:** Profile → "Live in Service Profile" (`/service-users/:id/profile?tab=livein`), `service-user-live-in-profiles.service.ts`; `ServiceUserLiveInProfile` (schema `:6534`); no other module reads the profile except preferred/blocked carers in `allocation-checks.service.ts:421-466`.
- **Current behaviour:**
  - I created Lionel AgentI-Test's live-in profile in the UI: enabled, service type "Live-in care", level A, scan type NFC, 1 carer, start 07/12/2026, review 07/03/2027, status ACTIVE. Toast "Saved — Live-in profile updated."; DB `67a9173f` status ACTIVE; audit `live_in_profile_created`.
  - The profile went ACTIVE with **no carer, no visit plan (0 plans, 0 jobs), no funding, no address, no contract document, no resident contact**. Nothing warned and nothing was created.
  - The form has no fields for the carer's working pattern: rotation (e.g. 2 weeks on / 1 off), daily break (my instruction "2h daily break 14:00–16:00" can only be free text), days off and who covers them, handover days, night wake-ups. There is no live-in rota, so call monitoring has nothing to monitor (no check-in per day, no presence/handover check, no missed-handover alert).
  - Pay: the seeded "Live-in Carer Package" card `PAY-LIV-2026` holds `FIXED ANY £650 "Live-in weekly rate"` and `HOURLY ANY £14 "Live-in day off cover"` — a FIXED rule is a per-visit fee, not a weekly live-in rate; `LIVE_IN_DAILY/WEEKLY` rates are only read by manual pay items (`pay-items.util.ts:47-56`); `calculateLiveInDayPay` (handover day, weekly cap) has no caller.
  - Charge: `CHG-LIV-PKG-2026` matches only a funding line named exactly "Live-in" (CARE_PACKAGE key), unrelated to the profile.
- **Root cause:** Live-in was built as a parallel profile (SSOT-noted) without scheduling, monitoring or finance integration.
- **Why it matters:** A person can be shown as receiving ACTIVE live-in care while no carer is planned, present or monitored, and nobody is alerted: a direct risk to a person who depends on 24-hour presence (Reg 12 safe care, Reg 18 staffing; Care Act duty to meet assessed needs). Carer breaks and rest (Working Time Regulations) cannot be planned or evidenced.
- **Enterprise fix:** A live-in service line generates a live-in rota (placements with carer, start/end, handover, daily break windows with cover, days off with cover visits) from the agreed pattern; activation requires a funded agreement, address and a carer for the first placement; call monitoring expects a daily presence confirmation and handover check-in/out, alerting when missing; pay and charge are priced per placement day from LIVE_IN rates with NMW daily-average agreement (JRY-212).
- **Acceptance criteria:**
  - [ ] A live-in service cannot be ACTIVE without a carer placement covering its start date.
  - [ ] Breaks and days off are planned with cover and appear on the rota and in the carer app.
  - [ ] A missing daily presence or handover raises an alert to the branch.
  - [ ] Live-in days are priced automatically for pay and charge.
- **Related:** SSOT (parallel DOM Care / live-in profiles, preferred/blocked carers), JRY-30, JRY-212
- **Verified:** UI (form and toast), DB (profile, 0 jobs/plans, audit), code read
- **Tested on batch 4 code (UI, 20:27 UTC):** still open, and now inconsistent with the new care-start gate. Lionel's live-in profile went ACTIVE → PAUSED → ACTIVE through "Workflow status → Apply status" ("Status updated" twice) with no initial assessment, no funding line and no charge card. The same person's peer Edna (same state) is refused for a visit plan on batch 4: `POST /service-users/deb61381…/visit-plans/56342d87…/activate` → 409 `CARE_START_NOT_READY` "3 required checks are not met (Initial assessment…; Funding line in force…; Charge card…)". The live-in path bypasses the gate entirely.

### JRY-216 — Support a household visit that serves two people, or remove the household charge level
- **Severity:** High
- **Journey stage:** group / household visits
- **Where:** `ScheduledJob.serviceUserId` (single person per visit, schema `ScheduledJob`); `billing-cards.service.ts:2064` and `quote-billing-carry-over.service.ts:275` hard-code `householdKey: null`; `charge-card-assignment.util.ts:156-161` matches GROUP_HOUSEHOLD only on that key; UI `/billing/charge-cards/new` → Attach to "Group / household" → "Household identifier * — Exact match value"; `ChargeCardAssignDialog.tsx:92` "Service type and household cards are used for automatic matching only".
- **Current behaviour:**
  - I created charge card **AGENTI-TEST-HH** "AgentI-Test Household Nights" (ACTIVE, Group / household, identifier "AgentI-Test household 1", weekday £30/h, sleeping night £120) in the UI. The list shows "Household: AgentI-Test household 1 — Attached 0".
  - There is no household field on a service user, so nothing can ever match: `householdKey` is `null` in every resolution path. Arthur AgentI-Test resolves to `CHG-PVT-PREM-2026` (organisation default).
  - A visit belongs to one person. To serve Arthur and Edna (same home) the office must create two visits; the allocate dialog then shows every carer as "Already booked" for the overlapping time (seen on Arthur's 08:00–09:00 plan visit), so one carer cannot be put on both; the person is charged twice for one carer's time, and MAR/notes cannot be recorded per person on one visit. The portal can only show each family a separate visit.
- **Root cause:** No household/group entity; the charge level was added to the enum and UI without a data source.
- **Why it matters:** Couples and shared households are common in domiciliary care; the product cannot schedule, charge (split or joint rate) or record them correctly, and a configured household card silently never applies (pattern of JRY-80/82/94: settings with no code behind them).
- **Enterprise fix:** Add a household (people at one address with a household reference) and a shared visit with per-person participation (tasks, MAR, notes, outcome per person, one carer time record); charge per the contract (joint rate or split) and show each family their own part. Until then remove GROUP_HOUSEHOLD from the card form.
- **Acceptance criteria:**
  - [ ] One visit can serve two people at one address, with per-person records and one carer allocation.
  - [ ] A household charge card applies to the members of that household.
  - [ ] Each family sees only their person's part in the portal.
- **Related:** JRY-80, JRY-82, JRY-94 (settings with no code behind them), JRY-49
- **Verified:** UI (card form, list), API (charge card resolve), DB/schema, code read
- **Tested on batch 4 code:** still open. The resolver was rewritten, but `householdKey: null` is still hard-coded (`charge-card-assignment.util.ts:310`, `quote-billing-carry-over.service.ts:275`); Arthur still resolves to `CHG-PVT-PREM-2026`. Edna's 08:00 plan (`56342d87`, API) duplicates Arthur's visit for the same home.

### JRY-217 — Scope the Hours approvals queue and its decisions to the user's branches
- **Severity:** High
- **Journey stage:** hours approvals
- **Where:** `employee-hours-approvals.controller.ts:46-50` `list(@Query('status'))` (no user passed), `:224-259` approve / reject-preview / reject (no branch check); `employee-hours-approvals.service.ts:1771` `list` (no location filter).
- **Current behaviour:**
  - As `om.greenwich` (Manager, Greenwich only): `GET /service-users/7c121efa…` (Doris, Merton) → **404 "Service user not found"**, but `GET /hours-approvals?status=PENDING` → **all 101 pending requests**, including Doris Clarke (Merton, 23), Fatima Al-Rashid (Transport branch, 33), David Thompson, James Okafor and Enid Morrison (Haringey) with names, visit dates and times. Same result for `coordinator`.
  - `GET /hours-approvals/79c1da13…/reject-preview` (Doris's request) as om.greenwich → **200**. Approve and reject have the same (absent) scope check, so a branch manager can decide another branch's funding exceptions (I did not do this on Doris's records).
- **Root cause:** The queue was built as an organisation-wide list; no `OrgScope` filter on list or decision endpoints.
- **Why it matters:** Personal data of people outside the user's branch (UK GDPR data minimisation, confidentiality) and decisions about their care taken by managers with no responsibility for them.
- **Enterprise fix:** Filter the list by the user's branches (via the service user's or employee's location) and enforce the same scope on every `:id` endpoint; return 404 outside scope.
- **Acceptance criteria:**
  - [ ] A branch user sees only requests for people and carers in their branches.
  - [ ] Approve, reject, cancel and reject-preview return 404 outside scope.
- **Related:** JRY-85, JRY-87, JRY-170
- **Verified:** API as om.greenwich, coordinator and admin; code read
- **Tested on batch 4 code:** still open — om.greenwich `GET /hours-approvals?status=PENDING` → 114 rows across Merton, Haringey, Transport and Greenwich.

### JRY-218 — Show the approver the week as it will be after the decision, and record that figure
- **Severity:** Medium
- **Journey stage:** hours approvals
- **Where:** `/hours-approvals` rows for SERVICE_USER_VISIT_OVER_HOURS; `EmployeeHoursApproval.projectedWeeklyHours`.
- **Current behaviour:** Arthur AgentI-Test (3 h a week, 1 h every morning) got one request per withheld visit, each reading "3h · 4h that week · +1h". I approved 10 Dec (UI, Super Admin) and om.greenwich approved 11 Dec (API). The week of 7 Dec now has 5 h, yet after reload the 13 Dec row still reads "4h that week +1h", and the approval row for 11 Dec stores `projectedWeeklyHours: 4`. An approver clearing a week's requests one by one never sees the cumulative total.
- **Root cause:** Projection is computed once at request time per visit and not recalculated against other decisions in the same week.
- **Why it matters:** Managers approve more commissioned-hours overrun than they think; the audit record states the wrong basis for the decision (funding disputes with the commissioner).
- **Enterprise fix:** Group requests by person and week; show the week as it stands with approved and pending items; recalculate on every decision and store the figure at decision time.
- **Acceptance criteria:**
  - [ ] After approving one visit, the remaining requests for that week show the new total.
  - [ ] The stored decision records the week's hours at the moment of decision.
- **Related:** JRY-75, JRY-113
- **Verified:** UI (row text before/after), API, DB


### JRY-219 — Check working-time rest when a carer is allocated a night after a day shift
- **Severity:** High
- **Journey stage:** night care allocation
- **Where:** `allocation-checks.service.ts` (no rest-period rule; grep for daily/weekly rest, 48-hour opt-out finds nothing in allocation, visit plans or hours approvals; only `optOutReceivedOn` is stored on employment)
- **Current behaviour:** Approving Amina's over-hours request (UI, 19:29 UTC) allocated her, CONFIRMED with `warningTypes: null`, to Nora's sleeping night Wed 9 Dec 22:00–Thu 10 Dec 07:00. Her rota that day: 08:00–09:30 Robert Chen, 13:00–14:00 Fatima, 20:00–21:30 James Okafor, then the sleep-in, then **Thu 10 Dec 08:00–09:30 Robert Chen** — one hour after the night ends. Same pattern 11→12 Dec. The allocate dialog showed only "Over weekly hours", "Not working Mon…" and booked hours.
- **Root cause:** Allocation checks cover conflicts, compliance and weekly hours, not Working Time Regulations rest.
- **Why it matters:** WTR 1998 requires 11 consecutive hours' daily rest (compensatory rest for night/shift work) and 24 h weekly rest; a sleep-in is working time for WTR. Fatigued carers on morning medication rounds are a safety risk (Reg 12, Reg 18).
- **Enterprise fix:** Allocation rule (warning or block, configurable, with override reason) for daily and weekly rest and night-worker limits, counting sleep-ins as working time; record compensatory rest; report breaches.
- **Acceptance criteria:**
  - [ ] Allocating a shift that leaves less than the configured rest after a night warns or blocks with the gap shown.
  - [ ] Overrides are audited with a reason.
- **Related:** JRY-126
- **Verified:** UI (approve), DB (allocations), code read/grep

### JRY-220 — Tell the coordinator when a plan carer is not put on a night visit, and include it in the hours request
- **Severity:** Medium — reported as **Evidence for JRY-128**
- Evidence for JRY-128: Nora's sleeping night Mon 7 Dec 22:00 (`2a3c2685`) was generated NEEDS_ATTENTION with no carer, although Amina is the plan carer for Mondays; it is not in her over-hours request (withheld list: 9, 11, 12, 19, 26 Dec, 2 Jan) and no notice explains it (her day that day ends 21:30–22:00 at Gwen AgentG-Test). After the request was approved every other night was staffed; 7 Dec stays unstaffed, tonight+1, with nothing in Hours approvals.
- **Verified:** DB (job, approval payload), UI (request shows "6 visits held back")
- **Note:** tester I classes this as further evidence for JRY-128 (generation drops plan carers silently); fix the two together.
### JRY-221 — Count commissioned sleep-ins as nights, not as hours against the weekly hours gate
- **Severity:** Medium
- **Journey stage:** night care planning
- **Where:** visit plan summary "Includes up to 6 sleep-in nights a week — their full hours count towards the weekly contracted hours."; `visit-plan-weekly-hours.*`
- **Current behaviour:** Nora's 6 sleep-ins × 9 h were counted as 54 commissioned hours; the plan showed "9h over weekly contract" until I cut nights. With the weekly-hours gate (JRY-75) this means a person commissioned "4 nights + 3 h day care" can have planned visits withheld because sleep-ins consume the hours.
- **Root cause:** One unit (hours) for all commissioned care; no commissioned-nights quantity.
- **Why it matters:** Commissioners buy sleep-ins as nights at a night rate; mixing units produces false over-commission exceptions and withheld care.
- **Enterprise fix:** Commissioned quantity per service type (hours, sleep-in nights, waking-night hours, live-in days), checked separately.
- **Acceptance criteria:**
  - [ ] Sleep-in nights are compared with commissioned nights, not with weekly hours.
- **Related:** JRY-75, SSOT-10
- **Verified:** UI (plan summary text), code read

### JRY-222 — Expire stale hours requests visibly and audit the expiry
- **Severity:** Medium
- **Journey stage:** hours approvals
- **Where:** `employee-hours-approvals.service.ts:1067-1101` `expireStaleRequests` (status update only; no audit, no notification); runs on opening Hours approvals (`POST /hours-approvals/check-within-limit`), on approve, and from the 17:00 rolling-rota job.
- **Current behaviour:** (see addendum below for the live test on Arthur's 6 Dec 21:10 extra visit request)
- **Root cause:** Expiry is housekeeping, not a decision.
- **Why it matters:** When an over-hours visit request expires, the person did not get the visit; nobody decided that and nobody is told. CQC expects missed care to be recorded and reviewed.
- **Enterprise fix:** Escalate pending requests before the visit start (configurable lead time) to the next approver; on expiry record an audited "not decided in time" outcome, create a missed-care record for planned visits and notify the requester and branch manager.
- **Acceptance criteria:**
  - [ ] A request still pending N hours before the visit escalates.
  - [ ] Expiry is audited and creates a missed-care record for planned visits.
- **Related:** JRY-75, JRY-129
- **Verified:** code read; live test below

### JRY-223 — Use the right words for plan visits in Hours approvals and rota messages
- **Severity:** Low
- **Journey stage:** hours approvals
- **Current behaviour:** Approving a *visit plan* visit shows the toast "Extra visit approved and added to the rota"; the reject dialog for it is titled "Reject extra visit?" and says "The extra visit … will not be added"; the extra-visit over-hours dialog lists "Arthur AgentI-Test — over **their** weekly hours" (a service user, worded as a carer); approving a carer's held nights says "Extra hours approved"; the rota toast said "12 visits created; 1 existing visits synced" when Arthur had no visits before.
- **Root cause:** Shared dialog copy across request types.
- **Why it matters:** Approvers misunderstand that they are refusing planned, assessed care, not an optional extra.
- **Enterprise fix:** Type-specific wording that states the consequence ("Arthur will have no morning visit on 12 Dec").
- **Acceptance criteria:**
  - [ ] Each request type's dialogs and toasts name what is being approved or refused and the consequence.
- **Related:** JRY-68
- **Verified:** UI

---

### Walkthrough notes (7 Dec 2026, round 12)

Round 12 was run by three parallel testers on the updated code (merge `83000607`): carer app robustness and lone-worker safety (JRY-179..194), incidents to closure and hospital stays (JRY-195..209), and night care, live-in care, household visits and the hours-approvals queue (JRY-210..223). Batch 4 (readiness, conversion, stages, onboarding) was re-verified against 48 front-door items: 4 fixed, 9 partly fixed, 35 still open, each with a "Status on batch 4 code (merge e97220b8, 7 Dec 2026)" line; it added JRY-224..227. Tester I's late finding on overnight visits after midnight is JRY-228. Testing the medication fix branch (`fix-mar-append-only`, 9 Dec 2026) added JRY-229..232. Reproduction steps for every open item are in `C:\Users\DELL\Documents\careflow-sigi\coordination\jry-batch4-reverify.md`. Two findings duplicated existing items and were merged there: recording a death through an incident or an absence (JRY-54) and dropping planned care when an over-hours request is rejected or expires (JRY-75). Reviewer spot checks: JRY-183 ("Reset to planned" hard-deletes ECM exceptions including SOS, `scheduled-jobs-housekeeping.service.ts:2240`; the reset visit had 0 exceptions and 0 timeline events afterwards) and JRY-195 (person Hazel AgentH-Test: absence ends 12 Dec but every visit 13–20 Dec is still CALLED_OFF). Batch 4 (readiness, conversion, stages, onboarding) was merged into the running API after this round (merge `e97220b8`).

#### Tester G (carer app) notes
#### Evidence for existing items (one line each)
- **Evidence for JRY-40:** a GPS clock-in with no latitude/longitude at all (`4970cb05`) returned `withinArea: true, distanceMeters: null` and raised no exception. Clock-in with `timingStatus:"on_time"` was accepted 3 h early. Details in JRY-190.
- **Evidence for JMAP-32:** a visit note and a handover were accepted on `3679a1a1` before clock-in (19:13:25 against a 19:13:38 clock-in). A visit note and a concern were accepted after clock-out (19:14:29). A pulse observation (`241b8001`, 19:32) was accepted on the same visit after it was completed. The office Log shows them without any flag. So JMAP-32's "require check-in" also needs "refuse writes after clock-out, except a timed late entry with a reason".
- **Evidence for JRY-70:** the concern saved after clock-out returned `"officeNotified": true`, but no `Notification` row exists for it, and none exists for the concern on `135183b3` either.
- **Evidence for JRY-38:** visit `135183b3` showed "Reviewed for safeguarding: no concern needed" while it carried three open SOS alerts and a concern. So did my brand-new, undelivered visit `dd79a763`.
- **Evidence for JRY-149 / JRY-127:** "Mock location flagged", "Unable to start visit" and "Missing check-out" notifications all use type `SCHEDULE_UNALLOCATED_VISIT` and go to all 11 office users across the organisation.
- **Evidence for JRY-85/JRY-87 (branch scope):** `PATCH /ecm/exceptions/:id/acknowledge|resolve|close|close-sos` act on an exception id without `assertJobAccessible`, unlike the grant endpoints in the same controller (`ecm-visits.controller.ts:340`). Code read only.

#### Works as intended
- Session per phone: logging out device B revoked only B's session (`AuthSession` 00e31b35 `SIGNED_OUT`). Device A kept working. B's old access token got `401 "You have been signed out." code SIGNED_OUT`, and its refresh token was refused with the same code.
- By code, a password change or reset (`auth.service.ts:704-718`, `users.service.ts:220-227`, `staff-access.service.ts:468-475`), account switch-off and office "end sessions" revoke every Care app session of that carer. This was not exercised live, so the other testers' logins kept working.
- The future-day guard blocks writes on tomorrow's visits and exempts SOS.
- Same-key SOS within 30 s, including from a second sign-in, returned the existing alert.
- Paris coordinates were refused by the geofence, also when a reason was given.
- A co-carer who is not allocated cannot be marked present (404).
- Completing a visit that was never clocked in is refused ("Actual start and end times are required…"). The first error shown, though, is "Write why you clocked out early", which is misleading but minor.
- The manual check-in grant needs an office user with `ecm.exceptions.manage`, a catalogue reason and a note. It is limited to that carer, visit and day, consumed on use, and written to the ECM audit (`visit-check-in-method-grant.service.ts:277-375`). By code only: Amina could not request a grant live because her other open visit blocked her (JRY-184).
- NFC check-in looks the tag up only among the visit client's own active tags (`resolveCheckInNfcTag`). A tag from another home is refused with `NFC_TAG_NOT_RECOGNISED` and raises `NFC_TAG_MISMATCH`. By code only: NFC is switched off for the organisation, so it could not be exercised without changing org settings.
- The SOS card shows the SOS location separately from the clock-in location, with a map link. Acknowledge works from the card and is audited (`EXCEPTION_ACKNOWLEDGED`).
- The handover report (`/dashboard/handover-report`) lists carer handovers, notes and unable-to-start notes for the office, subject to JRY-186 and JRY-188.

#### Could not test (and why)
- **No carer UI:** every carer step went through the API.
- **NFC check-in with a real tag:** NFC is disabled for the organisation (`domCheckInNfcEnabled=false`), and the brief forbids changing org settings. No NFC tags exist in the database.
- **Manual check-in grant end to end:** the request was refused with `OTHER_VISIT_ACTIVE` because Amina's clock-in on tester D's visit was still open. I did not close another tester's visit.
- **Password change for Amina:** this would break the other testers' seeded logins, so I covered it by code read.
- **Push delivery (SOS acknowledgement, signed-out phone):** Firebase is not configured locally ("FCM not ready — skip send"), which is expected.
- **Screenshots:** the shared Browser pane was hidden, so screenshots timed out. UI evidence is page text, the accessibility tree and network requests from my tab.

#### Test data created (all `AgentG-Test`)
- Service user **Gwen AgentG-Test** `2d10652c-8b00-4695-83ea-cf4bcaab272d` (created in the UI). Greenwich branch, address "AgentG-Test 7 Park Vista, London", lat 51.4810 / lon -0.0005.
- Visit plan `2fed1d6b-24b1-4b58-b422-bd6ad03d77f6` (ACTIVE, API). Rota 6–8 Dec: 12 jobs.
- Extra visits on 6 Dec:
  - `3679a1a1` 22:15: clocked in, completed twice, now PARTIALLY_COMPLETED.
  - `4970cb05` 23:15: no-GPS clock-in, then unable to start.
  - `85c92210` 22:50: untouched.
  - `6e398681` 23:50: made a double-up, presence marked.
- Night 6 Dec `135183b3`: clock-in with mock location, 3 SOS alerts (one closed "Unable to contact" by om.greenwich, two acknowledged by Super Admin), then **reset to planned** in the UI. It is now ALLOCATED with nothing recorded.
- Allocations of Amina (confirmed) on 6 Dec Night and the extras, and on 7 Dec Midday, Afternoon and Night. The 6 Dec Evening `dd79a763`, 7 Dec Morning and Evening, and all of 8 Dec are unallocated.
- Device token row `AgentG-Test-fcm-token-deviceB-0001` on Amina (still present: JRY-194). Sign-in sessions `AgentG-Test-A` (active) and `AgentG-Test-B` (signed out).
- SOS voice note `23c8b118` (64-byte test file).
- Helper scripts are in `scratchpad\G\`.

#### Tester H (incidents and hospital stays) notes
#### Evidence for existing items
- **Evidence for JRY-77:** after the absence called off Chloe's 9–11 Dec visits, her Care-app schedule for 9 Dec simply omits them. `GET /employee-app/visits/b12725b3…` returns **403 "You are not allocated to this visit"** rather than "cancelled — client in hospital". The only notice is an FCM push (not configured locally; `cancelJobInTransaction` also sends it inside the transaction, before commit).
- **Evidence for JRY-125:** the per-visit route gives `CANCELLED`/`NO_CHARGE`; the absence route gives `CALLED_OFF` with no record (see JRY-196).
- **Evidence for QM-JRN-04:** after INC-2026-000002 was closed, it is still listed in `GET /cqc-notifications/candidates` as SERIOUS_INJURY "Admitted to hospital". No CQC decision was requested at any step of the incident workflow or the close dialog.
- **Evidence for QM-NOT-10:** one death incident (INC-2026-000005) gives two candidates, DEATH and SERIOUS_INJURY.
- **Evidence for JRY-57:** the incident form branch picker shows "Greenwich", while the incident page shows "Greenwich council - Greenwich".
- **Evidence for QM-GOV-03:** incident actions assigned to office staff get no notification (JRY-206).

#### Works as intended
- **Absence add dialog:** a live impact preview ("24 scheduled visits would be cancelled or called off"); adds plan skip dates; carers' allocations on affected visits are set `CANCELLED`; one coordinator notification "Rota updated — client absence" with counts and reason.
- **Incident raise form:** the branch is defaulted from the person, the person's medicines are offered for medication incidents, and the success page shows the reference.
- **Review step:** the severity confirmation is recorded with name and time. Answering "escalation required" raised an "Escalation required" notification.
- **Duty of Candour decision:**
  - The prompt is correct ("High severity, admitted to hospital").
  - Harm types follow Reg 20(9).
  - A health professional is required.
  - Not applicable is shown automatically for a staff-only incident.
- **Workflow guards:** status moves are enforced (Under Review → Under Investigation → Actions Required → Awaiting Closure → Closed). Closing with a mandatory action open or candour incomplete requires a reason, and the status history keeps every transition with its reason.
- **Reopen:** requires a reason, sets `reopenCount:1`, clears `closedAt` and returns to Under Review.
- **CQC candidates:** a candidate is raised for the admitted-to-hospital fall (SERIOUS_INJURY).
- **API log:** no ERROR, Prisma or 5xx lines for my requests in 00:05–00:35 local time.

#### Reviewer errors (mine, not defects)
- **Fall incident fields:**
  - INC-2026-000002 has `occurredAt` 19:17 (the form default "now") rather than 18:30. I did not change the time on the successful attempt.
  - "What was done" and "Who was informed" are empty because I did not re-select them after my first form attempt was lost. I lost that attempt by pressing Space while focus was not on the radio, which followed a toast link to ECM live.
- **Prefilled fields that I typed into:**
  - The action title "OtherAgentH-Test…": the dialog prefills the title with the type label, and I typed after it.
  - The medication incident scheduled dose "3 tablets3 tablets": the field was prefilled from the medicine, and I typed after it.
- **API instead of UI.** The investigation details, the second action, the outcome, the staff-injury incident (INC-2026-000004) and the death incident (INC-2026-000005) were entered through the API to save time. All other incident and absence steps were done in the UI.

#### Not tested
- The family portal view of a hospital stay. My person has no portal account, and Doris's is read-only for me. Code-read: `service-user-portal` has no reference to absences (see JRY-131).
- Preparing and submitting a CQC notification from the candidate (fully covered by QM-NOT-*).
- A local authority safeguarding referral from an incident through to a due clock (QM-JRN-16 covers the clock).
- Pay effects on carers of called-off visits (JRY-108).

#### Test data created (all AgentH-Test)
- **Service user:** Hazel AgentH-Test `b0d758f0-9529-4fa8-9d5c-c083e14c09c0` (Greenwich), created through `POST /service-users`.
- **Visit plan and visits:**
  - Visit plan `53cce725-2d02-4091-8b60-8e89dcc9d6ef` (ACTIVE; Morning 09:00–09:45, Evening 18:00–18:30).
  - 66 visits, 7 Dec 2026 to 8 Jan 2027.
  - Chloe Mensah is allocated to `1d490004` (8 Dec 18:00). Her allocations on `b12725b3`, `77463542`, `ec7643df` and `68ec812a` are cancelled by the absence.
- **Absence:** `a6d8f93a-3832-4a83-a782-9086bb488f2a` (Hospitalised, Unplanned, 9–12 Dec). The 24 visits on 9–20 Dec are `CALLED_OFF`; 8 skip exceptions remain.
- **Medication and MAR:**
  - Medication "AgentH-Test Warfarin 1mg" `94f93759-9170-4e8e-9dff-8fb8dbdb10f5`.
  - MAR event `08135daf-9017-466a-93b3-e5e429778992` (Given, 5 tablets).
- **Incidents:**
  - INC-2026-000002 `e3df1a89-1086-4e81-9079-21b565c18287`: fall. Reopened, now Under Review. Investigation complete. Actions `a0db4113…` (mandatory, overdue) and `4c904b76…`. Candour Yes, in progress.
  - INC-2026-000003 `6f4b3507-961a-45e0-9926-541defecf1d2`: medication, wrong dose. Reported.
  - INC-2026-000004 `797f54b1-24c6-4165-909c-7fef86e0c872`: staff manual-handling injury, Chloe. Under Review.
  - INC-2026-000005 `aa63f21f-8e5b-4eca-b093-38b2e7fcee80`: death, Critical. Reported. **This is fictional; Hazel's record is still Active.**
- **Helper scripts:** `C:\Users\DELL\AppData\Local\Temp\claude\s\903016106359\scratchpad\H\`

#### Tester I (nights, live-in, hours approvals) notes
#### Works as intended
- Night visits: the visit editor offers Normal / Waking / Sleeping night for Night-slot and past-midnight visits; the slot stores `nightDuty`, generated jobs end the next morning (22:00Z → 07:00Z, 540 min) and carry `metadata.nightDuty` and `isOvernight: true`.
- Carer app: home list and visit detail show "Waking night" / "Sleeping night" tags, `isOvernight: true` and the 22:00–07:00 window across midnight (`GET /employee-app/home?date=2026-12-06`, `GET /employee-app/visits/:jobId`).
- Hours approvals: a Care Coordinator cannot approve (`403 Insufficient permissions`); a rejection requires a reason; approving a plan visit creates the job on the rota (`8d5153bb`, `327e8ad9`) and writes an audit entry with `createdJobId`; approving a carer's held nights allocates the carer to all six withheld nights.
- Reconciliation raises an explicit RATE_MISSING exception with an actionable message when a night rate is missing, rather than pricing silently (code read).
- Bank holidays tab clearly reports incomplete calendars per nation and year.
- Live-in profile: status transitions validated (ACTIVE requires enabled), created/viewed audited.

#### Not tested / limits
- Check-in and completion of the waking night across midnight and its reconciliation (scheduled 22:00 London; see addendum if present).
- Portal view for my people: no portal account exists for them, and I did not create one.
- Scotland/NI pay cards (no dates exist to test).

#### Test data created (all AgentI-Test)
- Service users (API `POST /service-users`, Greenwich; the add form has unlabelled fields, JRY-08): Nora `49fb6670-e0af-48cc-9ae2-ab5d844a1354`, Arthur `e97577db-3973-44d7-ba79-d4562f63dfd1`, Edna `deb61381-7cc9-4579-a161-92964934b9cc`, Lionel `c5c8c0a8-4a11-46ab-941a-6a54cf907dcd`.
- Nora visit plan `d597d3e8-67bf-4fd1-93eb-dffaf9bde7b7` (UI, ACTIVE, 54 h): sleeping night Mon/Wed/Fri/Sat 22:00–07:00 (slot `d85f9055`, Amina) and waking night Sun (slot `07508e6e`, Chloe); 20 jobs 6 Dec–3 Jan.
- Arthur visit plan `9656c68e-65eb-4ae5-9ac8-5b216032db91` (UI, ACTIVE, 3 h): morning 08:00–09:00 daily, no carer; 12 + 2 approved jobs; 15 SERVICE_USER_VISIT_OVER_HOURS requests (10 Dec approved by me, 11 Dec approved by om.greenwich, 12 Dec rejected, rest pending); extra visit 6 Dec 20:30–21:00 (created) and 6 Dec 21:10–00:10 (pending request, expiry test).
- Hours request `7141363d-6f0e-47ac-83f1-2b9842867155` (Amina over hours for Nora) approved in UI → Amina allocated to 9, 11, 12, 19, 26 Dec, 2 Jan nights.
- Lionel live-in profile `67a9173f-b756-4809-be1a-42656987aad2` (UI, ACTIVE).
- Charge card AGENTI-TEST-HH "AgentI-Test Household Nights" (UI, ACTIVE, Group / household "AgentI-Test household 1"; matches nobody).
- Scripts and query files in `scratchpad\I\`.


### JRY-224 — Refuse to start an assessment on a lost enquiry, and keep declined referrals out of onboarding
- **Severity:** High
- **Journey stage:** enquiry outcome → pre-admission → onboarding
- **Where:** `POST /crm/enquiries/:id/initial-assessment` (`CrmService` start initial assessment via `EnquiryConversionService`); `OnboardingService` / `deriveOnboarding` (`src/care-start-readiness/onboarding.util.ts`); `GET /onboarding/queue`; admin enquiry detail actions on a Lost enquiry.
- **Current behaviour:** ENQ-2026-0008 was Lost "We had no capacity". The Lost page still offered "Start full initial assessment"; `POST …/initial-assessment {}` as Super Admin returned 201 and created Pre-admission person `77796306-…` with a draft IA, and set `Enquiry.convertedServiceUserId` while `stage` stayed LOST. The new onboarding queue (`GET /onboarding/queue?locationId=<Greenwich>`) then listed "Reverify4-Test Lostperson" with steps "Enquiry — From ENQ-2026-0008 — DONE" and "Converted — Enquiry linked — DONE", stage Assessment. A referral the provider declined for lack of capacity appears as a person being onboarded, with a current step and blockers.
- **Root cause:** Start initial assessment is not covered by the enquiry stage policy (RP-05 refuses move/convert/accept on Lost, but not this person-making command), and `deriveOnboarding` marks ENQUIRY/CONVERTED done from the link alone, without reading the enquiry's outcome.
- **Why it matters:** declined people get pre-admission records, a draft clinical assessment and onboarding tasks with no capacity decision; the queue overstates the onboarding pipeline; personal data of a declined referral is spread to a new record (UK GDPR minimisation).
- **Enterprise fix:** the start-assessment command goes through the same stage policy as conversion (409 `ENQUIRY_LOST_REOPEN` on Lost, and on Won use the existing person); the onboarding derivation reads the source enquiry's stage and excludes or flags people whose enquiry is Lost; the admin hides person-making and quote actions on a Lost enquiry and shows Reopen.
- **Acceptance criteria:**
  - [ ] `POST /crm/enquiries/:id/initial-assessment` on a Lost enquiry returns 409 and creates nothing.
  - [ ] A person whose source enquiry is Lost never appears in `/onboarding/queue` as onboarding.
  - [ ] The Lost enquiry page offers no Start assessment / Create quotation / Create service user.
- **Related:** JRY-164, JRY-06, RP-05, RP-16
- **Verified:** UI (actions on the Lost page), API (201), DB (`convertedServiceUserId` on a LOST enquiry), API (onboarding queue row).
- **Found by:** re-verification on batch 4 code (merge e97220b8); repro steps in `coordination/jry-batch4-reverify.md`

### JRY-225 — Show no onboarding stage for people who have died or left
- **Severity:** Medium
- **Journey stage:** onboarding tracker / CRM board
- **Where:** `GET /service-users/:id/onboarding`; enquiry presenter `onboarding` on Won cards (`EnquiryBoardPage` "Onboarding: …"); `deriveOnboarding`.
- **Current behaviour:** Margaret Okafor-Test `a00a72ff-…` (DECEASED, death 05/12/2026) — Won card ENQ-2026-0001 on `/crm` shows "Onboarding: Assessment · 0d"; `GET /service-users/a00a72ff-…/onboarding` returns `stage ASSESSMENT, complete false` with blockers. Same for my Reverify4-Test Journeyperson after recording death. The queue itself excludes Deceased, so the card/record and the queue disagree.
- **Root cause:** the status exclusion (Deceased, Discharged, Inactive) is applied in the queue query, not in the stage derivation used by the per-person endpoint and the enquiry presenter.
- **Why it matters:** staff are prompted to "Start the initial assessment" / "Add the funding line" for a person who has died; distressing and wasteful, and contradicts JRY-54's need for one lifecycle.
- **Enterprise fix:** `deriveOnboarding` returns a terminal state ("Ended: deceased / discharged") for those statuses, used by every caller; the card shows "Care ended".
- **Acceptance criteria:**
  - [ ] A Deceased or Discharged person's onboarding endpoint returns an ended state with no blockers, and their Won card shows no onboarding step.
- **Related:** RP-16, JRY-54, SSOT-18
- **Verified:** UI (board card text), API (onboarding endpoint), DB (status).
- **Found by:** re-verification on batch 4 code (merge e97220b8); repro steps in `coordination/jry-batch4-reverify.md`

### JRY-226 — Make "complete" and the current stage of onboarding agree
- **Severity:** Low
- **Journey stage:** onboarding tracker
- **Where:** `GET /service-users/:id/onboarding` (`deriveOnboarding`).
- **Current behaviour:** AgentF-Test Lostref `cb6ee557-…` (ACTIVE, care started before `enforceFrom`) returns `complete: true` together with `stage ASSESSMENT` and the Assessment step `state CURRENT` ("No initial assessment"). Its Won card says "Care started" while the record API says the current step is Assessment.
- **Root cause:** "finished onboarding" (established before the policy) is set as a flag without moving the stage or step states to done.
- **Why it matters:** two screens can render different answers from one response; the stepper may show a current blocker for someone whose onboarding is finished.
- **Enterprise fix:** when complete, the derivation sets stage `ACTIVE`/`COMPLETE`, no step CURRENT, and gaps as warnings.
- **Acceptance criteria:**
  - [ ] Whenever `complete` is true no step has state CURRENT and the stage is the final one.
- **Related:** RP-16
- **Verified:** API.
- **Found by:** re-verification on batch 4 code (merge e97220b8); repro steps in `coordination/jry-batch4-reverify.md`

### JRY-227 — Name the person in full when conversion's care-start check refuses
- **Severity:** Low
- **Journey stage:** conversion
- **Where:** admin `ConvertEnquiryDialog` → `CareStartBlockedDialog` title; API `notReadyMessage` personName for a person not yet created.
- **Current behaviour:** Convert dialog with "Make them active now" → dialog "Not ready to make **Reverify4-Test** active" (first name only) and button "Override and make Reverify4-Test active"; the same check from the record says "Not ready to make **Reverify4-Test Journeyperson** active".
- **Root cause:** the name for a not-yet-created person is taken from the enquiry's first name only.
- **Why it matters:** inconsistent and, with common first names, ambiguous on an override that is audited.
- **Enterprise fix:** use the full display name from the enquiry (first + last) when no person exists yet.
- **Acceptance criteria:**
  - [ ] Conversion and record refusals name the person identically.
- **Related:** RP-61
- **Verified:** UI.
- **Found by:** re-verification on batch 4 code (merge e97220b8); repro steps in `coordination/jry-batch4-reverify.md`


### JRY-228 — Keep an overnight visit in progress on the carer's Today screen after midnight
- **Severity:** High
- **Journey stage:** night care, carer app check-out
- **Where:** `GET /employee-app/home` (`employee-app-home.service.ts:~330`, allocations filtered by `scheduledStartDateTime: { gte: start, lte: end }` of the requested day; `activeVisit` is chosen only from that list)
- **Current behaviour (tested on batch 4 code):** Chloe checked in to Nora's waking night (6 Dec 22:00–07:00) at 23:25. At 00:01 London on 7 Dec, `GET /employee-app/home` (today) and `?date=2026-12-07` both returned **`activeVisit: null`** and a visit list without Nora (Sarah Williams 09:00, Michael Patel 15:00, Edith 18:00, Fatima 20:30). Only `?date=2026-12-06` (yesterday) still showed Nora as `in_progress`. A carer opening the app after midnight is shown no visit in progress and has to know to go back a day to clock out, take MAR, log notes or raise an SOS from the visit.
- **Root cause:** The home screen is built from visits that *start* on the selected day; an in-progress visit is not carried over.
- **Why it matters:** On every night shift the carer loses the visit screen for 7 of 9 hours: notes, medication, observations and the in-visit SOS are not where the carer looks; check-out is missed or done late, which feeds false missed/late alerts and wrong pay (Reg 12, Reg 17 records).
- **Enterprise fix:** `activeVisit` = any allocation of this carer that is checked in and not checked out, whatever its start date; the Today list includes visits that overlap the day, not only those that start on it.
- **Acceptance criteria:**
  - [ ] After midnight, the in-progress night visit is the active visit on Today.
  - [ ] Today lists every visit overlapping the day, including ones that started yesterday.
- **Related:** JRY-210, JRY-42
- **Verified:** carer API (home for 6 and 7 Dec, before and after midnight), code read

### JRY-229 — Alert the office for every controlled-drug dose, not once per visit
- **Severity:** Medium
- **Journey stage:** visit delivery (eMAR), controlled drugs
- **Where:** `src/medications/medication-notification.hook.ts`, the controlled-drug notification and its de-duplication key (the notification session's area, NTF)
- **Current behaviour (fix branch, 9 Dec 2026):** three Codeine 30 mg doses in one visit for Doris raised "Controlled medication given — Doris" once, and "PRN given over limit — Doris" twice. Only one alert said the medicine is a controlled drug.
- **Root cause (corrected by the notification session):** there is no de-duplication. Each dose raised exactly one alert, titled by its most serious part. The over-limit title did not say "controlled", so two controlled-drug doses looked like ordinary PRN alerts.
- **Why it matters:** a controlled-drug register is reviewed dose by dose. A manager reading alerts sees one dose where three were given.
- **Enterprise fix:** key the controlled-drug alert on the MAR event id. Group several doses into one alert only if the alert lists each dose.
- **Acceptance criteria:**
  - [ ] Three controlled doses in one visit produce three alerts, or one alert listing all three.
- **Related:** JRY-81, NTF-034
- **Verified:** DB notification rows on `careadmin_fixes`. Passed to the notification session on 9 Dec 2026.
- **Status (9 Dec 2026):** **Fixed on the notification branch, awaiting merge** (`claude/bold-pike-e6c330` `d7c0dbc6`, stacked on `fix-mar-append-only`; merge that first). Every medication alert title now says "(controlled drug)" when it applies. A routine controlled-drug dose given is INFO. A controlled PRN over-limit dose is CRITICAL. There is still one alert per dose. Tested in `medication-notification.hook.spec.ts` (the three-dose case).

### JRY-230 — Give each medicine a stock unit so liquids and patches can be balanced
- **Severity:** Medium
- **Journey stage:** medication supply
- **Where:** `src/medications/medication-stock-ledger.util.ts` `parseDoseQuantity` (fix branch); `MedicationStockRecord.unit` exists but nothing sets it
- **Current behaviour:**
  - A dose of "5ml" is counted as 5 against stock.
  - A delivery of "1 bottle" entered as quantity 1 would go negative after the first dose.
  - Ranges such as "1-2 tablets" are left uncounted.
- **Root cause:** the medicine has no stock unit (tablet, ml, patch, puff), so doses and deliveries cannot be put in the same unit.
- **Why it matters:** liquid controlled drugs (Oramorph) need a running ml balance. Today they would raise false discrepancies, or none.
- **Enterprise fix:**
  - Give each medicine record a stock unit, taken from dm+d once medicines are coded (JRY-60).
  - Enter deliveries and doses in that unit.
  - Have the ledger refuse a dose given in another unit.
- **Acceptance criteria:**
  - [ ] An Oramorph 10 mg/5 ml record with stock unit ml balances a 100 ml delivery against 5 ml doses.
- **Related:** JRY-60, JRY-81
- **Verified:** code read; unit test `medication-stock-ledger.util.spec.ts`

### JRY-231 — Use only the medicine's time-critical flag on the carer's client screen
- **Severity:** Low
- **Journey stage:** carer app, client detail
- **Where:** `src/employee-app/employee-app-client-detail.service.ts` (`/insulin|lantus/i.test(m.medicationName)`)
- **Current behaviour:** the carer's client screen marks any medicine named "insulin" or "lantus" as time-critical, even when the office has not set the flag. The visit MAR and the office use only `timeCritical`.
- **Root cause:** a name check added as a safety net on one screen.
- **Why it matters:** the carer and the office see different time-critical lists. The dose-window check (JRY-79) uses the flag, so an unflagged insulin is not window-checked.
- **Enterprise fix:**
  - Make the office flag the single source.
  - When a medicine is added or imported, suggest the flag for known time-critical classes (insulin, Parkinson's medicines).
  - Report active medicines whose class suggests the flag but which are not flagged.
- **Acceptance criteria:**
  - [ ] Every carer screen and the dose-window check use the same time-critical value.
- **Related:** JRY-79
- **Verified:** code read

### JRY-232 — Save a blister pack's medicines in one step
- **Severity:** Medium
- **Journey stage:** medication set-up
- **Where:** `careflow-admin/src/features/service-users/medication/AddMedicationDialog.tsx` `saveBlisterPack` (one `POST /service-users/:id/medications` per item)
- **Current behaviour:** each pack item is saved separately. If one is refused (for example an allergy conflict, JRY-134), the items before it are already in the pack. On the fix branch, the dialog now says which item was not added.
- **Root cause:** the API has no pack-level create.
- **Why it matters:** a partly saved pack does not match the pharmacy's pack, and the carer's compartments are wrong until someone notices.
- **Enterprise fix:** `POST /service-users/:id/medication-packs/:packId/items` takes every item in one transaction, and runs the allergy and PRN checks on each item before anything is saved.
- **Acceptance criteria:**
  - [ ] A pack with one conflicting item saves nothing until the conflict is overridden or removed.
- **Related:** JRY-134
- **Verified:** code read


---

---

## SSOT — single source of truth review

_Code review by a subagent, 6 Dec 2026. JRY-17, JRY-22 and JRY-23 confirm SSOT-13/14 and the contact findings live._

# Referral-to-care journey — Single Source of Truth (SSOT) review

### Overview

**How a person's facts move today.** A referral reaches CareFlow by three unconnected routes: (1) the referral mailbox, where the extraction step stores everything Claude read as JSON on `ReferralEmail.extraction` (`careflow-api/prisma/schema.prisma:18663`) and `enquiryFromReferral` turns it into a CRM `Enquiry`. Most of the structured facts end up as free text in `Enquiry.needs` (`careflow-api/src/referral-mailbox/referral-to-enquiry.util.ts:44-140`). (2) A manual CRM enquiry or referral (`Enquiry`, `schema.prisma:17134`). (3) A `ServiceUserReferral` with a `CareQuotation`, recorded against a service user that already exists (`schema.prisma:16328`, `:16419`; `careflow-api/src/service-user-referrals/service-user-referrals.service.ts:220`, `:626`). The CRM quote has its own versioned model (`EnquiryQuotation*`, `schema.prisma:17373-17660`), and the enquiry still carries the old quote fields (`Enquiry.quoteWeeklyAmount/quoteHourlyRate`, `:17183-17184`).

**Conversion is a field copy, not a hand-over of ownership.** `CrmService.createServiceUserFromEnquiry` copies name, DOB, branch, funding route, address line, postcode and lat/lng, plus one contact (`careflow-api/src/crm/crm.service.ts:856-905`, `:907-963`). `activateServiceUser` fills blanks on an existing pre-admission record from the enquiry (`:965-1085`). `syncPreAdmissionServiceUser` pushes enquiry edits one way, and only while the service user's status is `PRE_ADMISSION` (`:1215-1268`). The conversion endpoint behind `/crm/$enquiryId/quotes/$quotationId/$versionId/service-user` (`careflow-api/src/crm/quotations/quotations.controller.ts:440-462`) calls `activateServiceUser` and then, in a separate transaction, `convertToCarePackage`. That second step builds a DRAFT `ServiceUserVisitPlan` from the quote's visit patterns (`careflow-api/src/crm/quotations/quotations.service.ts:2925-3175`). Nothing is created from the quote's rates, funding split, activities or care types except text in notes.

**After conversion, the service user's facts live in many parallel stores.** These include `ServiceUser` columns (`:3566-3716`), a single-row `ServiceUserAddress` (`:4872`), `ServiceUserContact` (`:4838`), EAV `ServiceUserReference` rows for demographics and "About me" (`careflow-api/src/service-user-portal/portal-profile-refs.util.ts:1-15`), `ServiceUserDomCare` (`:5851`), the legacy `ServiceUserInitialAssessment` row (`:6424`), IA answers (`InitialAssessmentAnswer`, `:4329`), `ServiceUserLiveInProfile` (`:6518`), funding lines (`:3474`), legal and clinical records (`:5323-5600`) and medication packs (`:6900`). Several ad-hoc sync helpers copy between them: IA→DOM Care/Address/Meds/LPA contact (`careflow-api/src/initial-assessments/initial-assessments.service.ts:922-1180`), DOM Care↔visit plans for weekly hours (`careflow-api/src/service-user-dom-care/service-user-weekly-hours-sync.util.ts:19-111`), and IA key-safe proposal on review (`initial-assessments.service.ts:1679-1730`). There is no event bus: `@OnEvent`/`emit` are not used in `src` (grep). So any propagation that exists is inline code in whichever service did the write.

**Delivery and money chain.** Visit plan slots generate `ScheduledJob` + `ScheduledVisit` rows. These copy times, duration, required carers, the address string, postcode and a job name that embeds the client's name (`careflow-api/src/service-user-visit-plans/service-user-visit-plans.service.ts:3447-3475`). Allocations (`JobAllocation`, `:8524`) carry their own planned and actual times. Attendance is merged into `VisitAttendanceVerification` (`:8677`). `VisitReconciliation` holds one row per visit × carer (`:10522`, unique `scheduledVisitId, jobAllocationId`), with approved pay and bill windows and a frozen `pricingSnapshot`. Invoice runs bill every reconciliation row (`careflow-api/src/billing/invoice-runs.service.ts:2298`). The payroll stack is well controlled by claim keys (`docs/careflow-payroll-remediation/07-financial-architecture.md`). Invoice documents, however, do not snapshot the bill-to, and the bill-to is resolved live (`invoice-runs.service.ts:1740-1795`).

**Summary — fact | copies | authoritative today | should be | risk**

| Fact | Copies (model.field) | Authoritative today | Should be | Risk |
|---|---|---|---|---|
| Name / DOB | `Enquiry.firstName/lastName/dateOfBirth` (17145-17147), `ServiceUser.firstName/lastName/dateOfBirth` (3571-3575), `ScheduledJob.jobName` (8174), `ReferralEmail.extraction` JSON | Enquiry until PRE_ADMISSION ends, then ServiceUser; the enquiry keeps a stale, editable copy | `Person` master (ServiceUser, created at enquiry time as a prospect); enquiry references it | High |
| Preferred name | `ServiceUser.preferredName` (3574), `ServiceUserInitialAssessment.likesToBeKnownAs` (6428), IA answer | None (two editable fields) | ServiceUser only; IA answer is evidence | Medium |
| NHS number | `ServiceUser.nhsNumber` (3591), `MedicationPack.nhsNumber` (6918), pack snapshot, extraction JSON | Each screen its own | ServiceUser (validated, unique); pack snapshot copied from it at publish | High |
| Demographics (ethnicity, language, religion, sexual orientation, date of death) | `ServiceUserReference` EAV text, `ServiceUser.dateOfDeath` (3577), `CommunicationNeeds.interpreterLanguage` (5508), unused lookups `ServiceUserEthnicity/Language/SexualOrientation` (3309-3400) | EAV free text | Typed FK columns to lookups | Medium |
| Home address / geo | `Enquiry.addressLine/postcode/lat/lng` (17166-17170), `ServiceUserAddress.*` (4872-4895), `ScheduledJob.address/postcode/lat/lng` (8182-8185), `CareQuotation.payerAddress` | ServiceUserAddress (single row, no history), but the enquiry back-fills coords | Effective-dated `ServiceUserAddress` history with a geocode status; jobs reference it | Critical |
| Postcode meaning | `ServiceUserAddress.postcode` = area, `.secondaryPostcode` = home (4881-4887) | Ambiguous | `homePostcode` plus a derived area FK | High |
| Key safe / door code | `ServiceUserAddress.keySafeNumber` (4895), `ServiceUserDomCare.doorCode` (5856), `ServiceUserInitialAssessment.doorCode` (6429), IA answer (encrypted) | Address (designed), but DOM Care is still writable | Address only, encrypted, never audited in clear | High |
| Access instructions / risks | `Address.accessInstructions/accessMethod` (4891-4894), `DomCare.accessInstruction/accessRisks` (5854-5855), `ServiceUserInitialAssessment.access*` (6430-6431), IA answers | Address (carer app), but IA drafts overwrite it | Address; IA proposes, reviewer applies | Critical |
| Contacts / NOK / GP / LPA | `ServiceUserContact` (4838), `Enquiry.contact*` (17148-17152), `ServiceUserLegalAuthority.holderName/holderContact` (5463), `LegalDocument.lpa*` (5438), `MedicationPack.gpName/gpSurgery` (6916-6917), `SpecialistPathwayProfessional` (16770), `ServiceUserFunding.billingContact*` (3495-3504), quote payer fields | Several | `Party` (person/organisation) with role links | High |
| Branch | `ServiceUser.locationId` (3599), `serviceUserAreaId` (3600)→`ScheduleArea.locationId` (7907), `ServiceUserAssignment.locationId` (4935), `Enquiry.locationId` (17182), `EnquiryQuotationVersion.locationId` (17416), `ServiceUserReferral.locationId` (16352), `ReferralEmail.locationId`, `ScheduledJob.scheduleAreaId` | ServiceUser.locationId (may disagree with the area) | One branch FK on the person, effective-dated; everything else derived | High |
| Registered manager | `ScheduleArea.registeredManagers String[]` (7939), `ReferralBranchCoverage.replyManagerName` (18776), `ReferralAutomationSettings.copyRepliesTo` default (18726) | Free-text names | FK to User with role on branch | Medium |
| Funding type | `Enquiry.fundingType` enum (17171), `Enquiry.fundingTypeId` (route, 17173), `Enquiry.funderName` (17174), `ServiceUserReferral.fundingTypeId` (billing type, 16360), `EnquiryQuotationVersion.fundingCategory` (17426), `EnquiryQuotationFunding.payerType` (17541), `CareQuotation.payerType` (16434), `ServiceUser.fundingTypeId` (3585), `ServiceUserFunding.fundingTypeId/fundingRouteId` (3477-3480) | Funding line (billing), SU mirror (display) | Funding lines only; everything else derived | High |
| Funding split / PO / payer | `EnquiryQuotationFunding.*` (17538-17556), `ServiceUserFunding.splitPercent/purchaseOrderNumber/billing*` (3490-3504), `Funder.address*` (3442-3447) | Funding line, but the quote split is never converted | Funding lines created from the accepted quote; invoice snapshot | Critical |
| Rates | `Enquiry.quoteHourlyRate` (17184), `CareQuotationLine.hourlyRate` (16495), `EnquiryQuotationVersion.hourlyRate/rates/chargeCardId` (17428-17432), `QuoteStandardRate` (18750), `ServiceUserFunding.hourlyRate` (3488), `ChargeCard` rules, `VisitReconciliation.pricingSnapshot` | Charge cards at invoicing; the quote is hand-typed | Charge card version agreed on the quote and pinned on the funding line | Critical |
| Commissioned weekly hours | `ServiceUserReferral.requestedHoursPerWeek` (16357), `Enquiry.hoursPerWeek` (17175), `CareQuotation.weeklyHours` (16454), `EnquiryQuotationVersion.weeklyCoverageMinutes/weeklyCarerMinutes` (17447-17448), `ServiceUserDomCare.weeklyContractedHours` String (5858), `ServiceUserVisitPlan.weeklyContractedHours` String (6127), `ServiceUserFunding.authorisedWeeklyHours` Float (3494) | DOM Care or the newest plan, depending on the screen; history taken from the audit log | Effective-dated `CommissionedPackage` on the funding line (carer-hours and coverage-hours) | Critical |
| Number of carers | `EnquiryQuotationVisitPattern.carersPerVisit` (17512), `DomCare.numberOfCarers` (5860), `ServiceUserInitialAssessment.numberOfCarers` (6427), `LiveInProfile.numberOfCarers` (6527), `ServiceUserVisitPlan.numberOfCarers` (6128), `VisitPlanSlot.requiredCarers` (6201), `VisitPlanSlotCarerAssignment.requiredCarers` (6252), `ScheduledJob.requiredCarers` (8179), `ScheduledVisit.requiredCarers` (8348), `TaskCatalogueTask.requiresMultipleCarers` | Slot (scheduling), task flag (carer app) | Slot per day, validated against task and M&H needs | High |
| Visit times | Slot (6197-6211), `ScheduledJob.scheduled*` (8175-8177), `ScheduledVisit.scheduled*` (8342-8343), `JobAllocation.scheduled*` (8530-8532) | Job (rota), slot (future) | Slot = intent; job = instance with an explicit override flag | High |
| Actual times | `ScheduledVisit.actual*` (8344-8345), `JobAllocation.actual*` (8536-8540), `VisitAttendanceVerification`, `VisitReconciliation.actual*/approved*` (10531-10538) | Verification (new) with fallbacks | Verification only; others are projections | Medium |
| Status / lifecycle | `Enquiry.stage` (17137), quote status, `ServiceUser.statusId/isActive/serviceEndDate/dateOfDeath`, `ServiceUserVisitPlan.status`, `ServiceUserAbsence`, `LiveInProfile.status`, slot exceptions, job cancellation | Each record its own; no propagation from SU status | Person lifecycle state machine driving plans, jobs, portal, billing | Critical |
| Allergies | `ServiceUserAllergy` (5112), orphan `MedicationAllergy` (6876), referral text, care plan composed copy | ServiceUserAllergy (structured severity lost) | ServiceUserAllergy with reaction/severity/verification | High |
| DNACPR / ReSPECT | `LegalDocument.dnacprInPlace` + `dnacprStatusConfirmation` (5441-5442), IA answer, documents store, referral text, care plan copy | Legal document (designed) | One typed record with status, document, review date | High |
| Risk | `ServiceUser.riskLevelId` (3586), `InitialAssessmentRiskRecord` (4500), `SpecialistPathwayRisk` (16730), `CarePlanRiskLink.riskSnapshotJson` | Manual risk level unrelated to risk records | Person risk register; level derived | Medium |
| Carer identity | `Employee` (1258), `EmployeePersonalDetail.email/firstName` (1803-1807), `EmployeePortalAccount.email/userId` (1767-1778), `User.email/firstName` (573-579) | Personal detail (HR) vs account emails | Employee → Person; logins reference it | Medium |
| Carer skills used for allocation | `EmployeeSkill` (1983), certifications, learning, `TaskCatalogueTask.competency/competencyGated`, keyword match on care plan form names | Keyword heuristics | Typed competency requirement on task/slot matched to evidence | Medium |

Counts: Critical 8 · High 19 · Medium 12 · Low 1 (40 items).

---

#### SSOT-01 — Make the person a single master record from first contact instead of copying enquiry fields at conversion
- **Severity:** High
- **Journey stage:** conversion
- **Where:** `careflow-api/prisma/schema.prisma:17134-17200`, `careflow-api/prisma/schema.prisma:3566-3600`, `careflow-api/src/crm/crm.service.ts:607-745`, `careflow-api/src/crm/crm.service.ts:856-905`, `careflow-api/src/crm/crm.service.ts:965-1085`, `careflow-api/src/crm/crm.service.ts:1215-1268`, `careflow-admin/src/features/crm/pages/QuoteServiceUserPage.tsx:358`, `careflow-admin/src/features/crm/pages/QuoteServiceUserPage.tsx:567`
- **Current behaviour:**
  - `Enquiry` holds its own `firstName/lastName/dateOfBirth/addressLine/postcode/lat/lng/locationId/fundingTypeId`. `createServiceUserFromEnquiry` copies them into a new `ServiceUser` (`crm.service.ts:870-899`).
  - After the copy, the enquiry stays fully editable. `update()` accepts every person field (`:629-634`) whatever the stage or conversion state.
  - `syncPreAdmissionServiceUser` copies changed enquiry fields to the service user only while its status code is `PRE_ADMISSION` (`:1228`). Once the person is ACTIVE, an enquiry edit changes only the enquiry.
  - Edits on the service user never flow back to the enquiry.
  - `activateServiceUser` fills service-user blanks from the enquiry's possibly stale copy (`su.dateOfBirth ?? before.dateOfBirth`, `su.fundingTypeId ?? before.fundingTypeId`, `:990-994`). It also re-runs `copyEnquiryContact` (`:1022`).
  - The conversion page mixes the two sources: it shows the enquiry name in the header (`QuoteServiceUserPage.tsx:358`) and `su?.dateOfBirth ?? enquiry.dateOfBirth` (`:567`).
  - Divergence scenario: name corrected on the active service user from "Jon" to "John"; the CRM board, quote PDF and email still say "Jon". The reverse also happens: an office user fixes the DOB on the enquiry after activation, and the care record keeps the wrong DOB with no warning.
- **Root cause:** The CRM was built as a separate pipeline entity that owns a copy of the person. "Conversion" means "create a second record and copy", with no rule for which record owns each attribute afterwards.
- **Why it matters:**
  - Identity mismatches between quote, contract and care record weaken the evidence trail. CQC Regulation 17 expects accurate records.
  - Quotes and invoices can name the wrong person.
  - Staff cannot tell which record is right.
- **Enterprise fix:**
  - Create the `ServiceUser` (status PROSPECT) when the enquiry is created. Make `Enquiry` a pipeline record with `personId` FK and no person columns.
  - Migration: for existing enquiries with `convertedServiceUserId`, point `personId` at that record. For the others, create PROSPECT persons and move the fields. Then drop the person columns, or keep them as read-only `snapshotAtReceipt` JSON for evidence of what was referred.
  - The CRM UI reads and writes person fields through the service-user API.
  - Rename "convert" to "admit" (a status transition, not a copy).
  - Tests: edit on either screen shows on both; no person columns are writable on `/crm/:id`.
- **Acceptance criteria:**
  - [ ] Changing a name on the service-user profile changes the name on the CRM board, quote preview and quote email for that enquiry.
  - [ ] `PATCH /crm/:id` rejects person attributes (name, DOB, address, branch, funding) once an enquiry has a person, or no such fields exist.
  - [ ] Admission changes status only; no attribute is copied.
- **Related:** SSOT-02, SSOT-03, SSOT-04, SSOT-19
- **Verified:** code-read + traced

#### SSOT-02 — Carry the structured referral facts into the person's structured records instead of flattening them into `needs` text
- **Severity:** High
- **Journey stage:** referral
- **Where:** `careflow-api/src/referral-mailbox/referral-extraction.service.ts:100-260`, `careflow-api/src/referral-mailbox/referral-to-enquiry.util.ts:44-140`, `careflow-api/src/crm/crm.service.ts:907-963`, `careflow-api/prisma/schema.prisma:18663`
- **Current behaviour:**
  - The extraction schema captures:
    - `person.nhsNumber` and `person.phone` (`referral-extraction.service.ts:155-156`, `:243-244`)
    - everyone involved: NOK, GP, social worker, LPA (`:108-112`)
    - allergies, resuscitation, access, medication support, transfers, equipment, capacity and safeguarding (`referral-to-enquiry.util.ts:61-78`)
  - `enquiryFromReferral` keeps only name, DOB, one contact, address line, postcode, funding type, funder name, hours, visits per day and start date (`:87-140`). Everything else is concatenated into the free-text `needs` (≤10,000 chars, `:85`).
  - The NHS number is dropped completely: `Enquiry` has no NHS field (`schema.prisma:17134-17200`).
  - For a professional referral, the referrer becomes the enquiry contact (`:94-104`). `copyEnquiryContact` then makes them the service user's first contact with `isPrimary: existing.length === 0` (`crm.service.ts:950`). The actual next of kin named in the referral is never created.
  - The structured data survives only in `ReferralEmail.extraction` JSON, which nothing downstream reads.
- **Root cause:** The enquiry is the only target the referral pipeline can write to, and it has no structured slots for clinical, legal or contact facts. The service user's structured records (allergies, legal documents, contacts) are not reachable from the CRM.
- **Why it matters:**
  - Allergy or DNACPR information supplied by the NHS on referral has to be re-typed from a text blob, or it is lost.
  - A social worker becomes the "primary contact" who gets updates.
  - The NHS number must be re-keyed, a known source of wrong-patient errors.
- **Enterprise fix:**
  - Create a `ReferralFact` staging model per extracted fact (type, value, source, confidence, status PROPOSED/ACCEPTED/REJECTED, target record id).
  - Show an admission review screen where a manager accepts each fact into its owning record: allergy, legal document, contact with role, NHS number, GP.
  - Keep `needs` for narrative only.
  - Link facts to `ReferralEmail` for provenance.
  - Map the referrer to a `Party` with role REFERRER, not a personal contact.
  - Tests: extraction fixture → proposals → acceptance creates `ServiceUserAllergy`, `ServiceUserContact (NOK)` and `nhsNumber`.
- **Acceptance criteria:**
  - [ ] An NHS number in a referral email appears as a proposed value on admission and lands in `ServiceUser.nhsNumber` when accepted.
  - [ ] Named NOK/GP/LPA appear as proposed contacts with the right relationship; the referrer is never `isPrimary`.
  - [ ] Allergies and resuscitation status arrive as proposals against the allergy list and the legal-document record, with the source email linked.
- **Related:** SSOT-01, SSOT-26, SSOT-27, SSOT-28, SSOT-29
- **Verified:** code-read + traced

#### SSOT-03 — Enforce person identity matching at enquiry and admission
- **Severity:** High
- **Journey stage:** enquiry
- **Where:** `careflow-api/src/crm/crm.service.ts:447-519`, `careflow-api/src/crm/crm.service.ts:856-905`, `careflow-api/prisma/schema.prisma:3591`
- **Current behaviour:**
  - `duplicates()` is advisory only and has four gaps:
    - It is scoped to the actor's branches (`:467`, `:493`), so a person known to another branch is invisible.
    - It does not use the NHS number.
    - It compares the enquiry's `contactPhone`, which is the family's or referrer's number, with the service user's own `phone/mobile` (`:493-497`).
    - It matches names only by case-insensitive equality.
  - `createServiceUserFromEnquiry` creates a new service user without calling any match (`:868-880`).
  - `ServiceUser.nhsNumber` has no uniqueness constraint (`schema.prisma:3591`).
  - Scenario: a returning client is re-referred through the mailbox to a different branch. A second `ServiceUser` is created with a fresh address, contacts and funding. Medication history, allergies and DNACPR stay on the old record.
- **Root cause:** The schema has no identity model: no person index, no canonical identifiers, no merge process.
- **Why it matters:**
  - Duplicate care records split clinical history: allergies and DNACPR sit on the old record.
  - Two service users can be billed for one person.
- **Enterprise fix:**
  - Normalised NHS number with check-digit validation and a partial unique index (where not null and not deleted).
  - A person-match service (NHS number exact; DOB plus fuzzy name; postcode) called on enquiry create and blocking on admission, with an override that requires a reason.
  - Cross-branch match results shown with limited data (exists / which branch), respecting scope.
  - A `ServiceUserMerge` tool with an audit trail.
- **Acceptance criteria:**
  - [ ] Two active service users with the same NHS number cannot exist.
  - [ ] Admitting an enquiry whose NHS number or DOB+name matches an existing person requires choosing "link existing" or a reasoned override.
  - [ ] Duplicate checks compare like-for-like fields (person phone with person phone).
- **Related:** SSOT-01, SSOT-02
- **Verified:** code-read

#### SSOT-04 — Stop stale enquiry coordinates being attached to the service user's address, and keep an address history
- **Severity:** Critical
- **Journey stage:** service-user record
- **Where:** `careflow-api/src/crm/crm.service.ts:1000-1020`, `careflow-api/src/service-user-addresses/service-user-addresses.service.ts:30-105`, `careflow-api/prisma/schema.prisma:4872-4895`, `careflow-api/src/billing/travel-gap-settings.store.ts:91`
- **Current behaviour:**
  - `activateServiceUser` handles a service-user address with `latitude == null` and an enquiry with coordinates by copying the enquiry's lat/lng onto the service-user address (`crm.service.ts:1014-1019`). It never checks that the address lines match.
  - So if the office typed a new home address on the pre-admission record (no geocode), activation gives it the enquiry's old house coordinates.
  - `ServiceUserAddress.upsert` ignores `latitude: null` / `longitude: null` (`service-user-addresses.service.ts:48-53`), so coordinates can never be cleared. Editing `addressLine1`/`postcode` without new coordinates keeps the old position.
  - The address is one row per person (`serviceUserId @unique`, `schema.prisma:4874`), overwritten in place. There is no history and no effective date for a move.
  - Coordinates feed travel distance (`travel-gap-settings.store.ts:91`), the carer app (`employee-app-visits.service.ts:5982`) and ECM geofence checks (inferred: the ECM check-in compares against service-user coordinates).
- **Root cause:**
  - Geo position is a loose pair of columns, not a derived attribute of a verified address.
  - Merge code treats "missing" as "take any other copy".
  - Address is a mutable singleton instead of a dated fact.
- **Why it matters:**
  - Carers can be geofenced to the wrong house: false "not at location" alerts, or genuine absences accepted.
  - Mileage and travel pay or charges are computed from the wrong point (money wrong).
  - After a move, past visits re-read the new address.
- **Enterprise fix:**
  - `ServiceUserAddress` becomes effective-dated (`validFrom/validTo`, type HOME/CORRESPONDENCE/TEMPORARY), with `geocodeStatus` (VERIFIED/APPROXIMATE/NONE), `geocodedFromHash` (hash of the address lines) and `geocodedAt`.
  - Coordinates are only valid when the hash matches the lines. Saving changed lines clears coordinates and triggers a re-geocode job.
  - Remove the enquiry coordinate back-fill.
  - Jobs and reconciliation reference the address version in force on the visit date.
  - Migration: move each existing row to a version with `validFrom = createdAt`; compute hashes; flag rows whose coordinates are more than X m from a fresh geocode.
- **Acceptance criteria:**
  - [ ] Changing a home address line clears or re-derives coordinates in the same request; old coordinates never remain against new lines.
  - [ ] Admission never writes coordinates from the enquiry onto an address with different lines.
  - [ ] A move dated 1 March leaves February visits pointing at the old address.
- **Related:** SSOT-05, SSOT-06
- **Verified:** code-read + traced (ECM consumer inferred)

#### SSOT-05 — Give "postcode" one meaning: separate the home postcode from the monitoring-area assignment
- **Severity:** High
- **Journey stage:** service-user record
- **Where:** `careflow-api/prisma/schema.prisma:4881-4887`, `careflow-admin/src/features/service-users/components/ServiceUserPersonalDetailsForm.tsx:87-88`, `careflow-admin/src/features/service-users/components/ServiceUserHomeAndAccessSection.tsx:100`, `careflow-admin/src/features/service-users/components/ServiceUserHomeAndAccessSection.tsx:174-184`, `careflow-admin/src/features/crm/pages/QuoteServiceUserPage.tsx:527`, `careflow-api/src/crm/crm.service.ts:893`, `careflow-api/src/service-user-visit-plans/service-user-visit-plans.service.ts:3458`
- **Current behaviour:**
  - The schema documents `postcode` as the "main postcode — typically from the assigned service-user area" and `secondaryPostcode` as the "home / searched street address" (`schema.prisma:4881-4887`). The admin form labels match (`ServiceUserPersonalDetailsForm.tsx:87-88`), and the address-search widget writes the home postcode into `secondaryPostcode` (`HomeAndAccessSection.tsx:174-184`).
  - Conversion writes the enquiry's home postcode into `postcode`, the area slot (`crm.service.ts:893`, `:1008`, `:1256`).
  - Job generation stamps `ScheduledJob.postcode = address.postcode` and builds the address string from `addressLine1, addressLine2, town, postcode`, so `secondaryPostcode` is left out (`service-user-visit-plans.service.ts:3458-3468`).
  - Display code guesses with `secondaryPostcode || postcode` (`QuoteServiceUserPage.tsx:527`).
  - Scenario: area postcode "CR0 1AA" (monitoring patch), home "CR0 9ZZ". Rota and route optimisation use the patch centroid; the carer sees a mixed address line.
- **Root cause:** An area assignment (a scheduling concept) was stored in the address's postcode column, and the real postcode was pushed into a "secondary" column.
- **Why it matters:**
  - Routing, travel time and mileage are computed against the wrong postcode.
  - Letters, invoices and portal show an inconsistent address.
  - Area assignment can silently disagree with where the person lives.
- **Enterprise fix:**
  - Rename to `ServiceUserAddress.postcode` (home, the only postcode).
  - Derive `serviceUserAreaId` from `ServiceUserAreaPostcode` by the home postcode, with a manual override flag and reason.
  - Migration: where `secondaryPostcode` is set, move it to `postcode` and keep the old area postcode only as the area FK. Remove `secondaryPostcode`.
  - Update every reader (jobs, travel, portal, carer app).
- **Acceptance criteria:**
  - [ ] Only one postcode column exists on the address; jobs, invoices and the carer app all show it.
  - [ ] Area assignment is an FK derived from the home postcode, and any override is visible.
- **Related:** SSOT-04, SSOT-06, SSOT-21
- **Verified:** code-read + traced

#### SSOT-06 — Stop copying address, postcode and client name onto every generated job
- **Severity:** High
- **Journey stage:** scheduling
- **Where:** `careflow-api/prisma/schema.prisma:8174`, `careflow-api/prisma/schema.prisma:8182-8185`, `careflow-api/src/service-user-visit-plans/service-user-visit-plans.service.ts:3447-3468`, `careflow-api/src/service-user-visit-plans/service-user-visit-plans.service.ts:3524-3530`, `careflow-api/src/service-user-visit-plans/service-user-visit-plans.service.ts:4016-4022`, `careflow-api/src/service-user-visit-plans/visit-plan-date-changes.service.ts:1424`, `careflow-api/src/scheduling/schedule-timeline.mapper.ts:150-162`, `careflow-api/src/scheduling/schedule-timeline.mapper.ts:280-292`
- **Current behaviour:**
  - Each generate path copies onto `ScheduledJob`:
    - `jobName` = slot label + `su.preferredName ?? su.firstName` (`:3452`)
    - `address` as one string, and `postcode` (`:3458-3468`)
  - The `latitude/longitude` columns on the job are not filled by these paths.
  - No code refreshes them when the address or name changes. `service-user-addresses.service.ts` touches only `ServiceUserAddress`.
  - The rota timeline returns both the job's frozen `postcode/address` (`schedule-timeline.mapper.ts:289-290`) and the live service-user address (`:150-162`).
  - Scenario: a client moves; 8 weeks of generated jobs keep the old address on the rota card while the client panel shows the new one. A client changes preferred name, and jobs keep the old name in the rota and in reports that read `jobName` (`service-user-visit-plans.service.ts:3892`).
- **Root cause:** Denormalisation for list performance, with no ownership or refresh rule.
- **Why it matters:**
  - Carers sent to an old address.
  - A deadname or old name kept in operational records.
  - Reports disagree with the profile.
- **Enterprise fix:**
  - Remove `address/postcode/latitude/longitude` from `ScheduledJob`, or turn them into a projection maintained by an `AddressChanged` domain event for future non-started jobs only.
  - Make `jobName` computed at read time (slot label + current display name).
  - Use a transactional outbox (`DomainEvent` table + worker) for events.
  - Tests: an address change updates future job projections and leaves started or completed jobs alone.
- **Acceptance criteria:**
  - [ ] After an address change, every future unstarted job shows the new address within one minute; completed jobs keep the address version they were delivered at (SSOT-04).
  - [ ] No stored job name contains a person's name.
- **Related:** SSOT-04, SSOT-05, SSOT-24
- **Verified:** code-read + traced

#### SSOT-07 — Stop draft initial-assessment answers writing straight into live, carer-facing records
- **Severity:** Critical
- **Journey stage:** assessment
- **Where:** `careflow-api/src/initial-assessments/initial-assessments.service.ts:880-915`, `careflow-api/src/initial-assessments/initial-assessments.service.ts:917-991`, `careflow-api/src/initial-assessments/initial-assessments.service.ts:993-1180`, `careflow-api/src/initial-assessments/initial-assessment-dom-care-sync.util.ts:68-80`, `careflow-api/src/initial-assessments/initial-assessment-key-safe.util.ts:1-5`, `careflow-api/src/employee-app/employee-app-access.util.ts:39-50`
- **Current behaviour:**
  - On every answers save (draft included), changed answers are written through to:
    - `ServiceUserDomCare.careInstructions/numberOfCarers/staffGenderPreference/accommodationType`
    - `ServiceUserAddress.accessInstructions` (`initial-assessments.service.ts:934-985`)
    - the Meds-tab support profile (`:1121`)
    - the LPA contact (`:1038`)
    - About Me (`:1174-1180`)
  - The writes use `this.prisma` outside the answers transaction. Failures are logged and swallowed (`:986-990`).
  - `Address.accessInstructions` is exactly what the carer app shows (`employee-app-access.util.ts:39-50`).
  - The key-safe code follows a different, correct policy: the IA answer is a proposal applied only on manager review, never over a different value (`initial-assessment-key-safe.util.ts:1-5`, `initial-assessments.service.ts:1679-1730`).
  - Scenario: a reassessor half-types "use back door — dog loose" into a draft on an active client, then abandons the draft. Carers now see that text on every visit. Another assessor's draft changes `numberOfCarers` to 1 on a double-up client.
- **Root cause:**
  - Each linked field got its own one-way "keep in step" helper.
  - There is no distinction between an assessment's observations (evidence, dated, reviewable) and the operational master.
  - There is no domain rule for when assessment data may change live care.
- **Why it matters:**
  - Unreviewed, possibly wrong safety information reaches carers.
  - Changes bypass manager approval, the same approval the system requires for key-safe codes and weekly hours.
  - Silent failures leave the stores half-updated.
- **Enterprise fix:**
  - Treat all IA-linked fields like the key safe: on save, record `AssessmentProposal(field, proposedValue, currentMasterValue, submissionId)`. Apply on review in the review transaction, with per-field accept/reject and conflict tasks.
  - Prefill flows master → IA only.
  - Write through only for an initial assessment on a PRE_ADMISSION person with no live care, as policy-configurable behaviour.
  - Tests: a draft save changes no live table; review applies only accepted fields atomically.
- **Acceptance criteria:**
  - [ ] Saving IA answers on any submission not in REVIEWED changes no row in `ServiceUserDomCare`, `ServiceUserAddress`, `MedicationSupportProfile`, `ServiceUserContact` or `ServiceUserReference`.
  - [ ] Review shows a diff per linked field and applies accepted values in the same transaction as the status change, or nothing.
- **Related:** SSOT-08, SSOT-09, SSOT-23, SSOT-28
- **Verified:** code-read + traced

#### SSOT-08 — Keep the key-safe code in one encrypted place and keep it out of the audit log
- **Severity:** High
- **Journey stage:** service-user record
- **Where:** `careflow-api/prisma/schema.prisma:4895`, `careflow-api/prisma/schema.prisma:5856`, `careflow-api/prisma/schema.prisma:6429`, `careflow-api/src/service-user-addresses/service-user-addresses.service.ts:41`, `careflow-api/src/service-user-addresses/service-user-addresses.service.ts:88-98`, `careflow-api/src/common/utils/audit-snapshot.util.ts:2-5`, `careflow-api/src/service-user-dom-care/service-user-dom-care.service.ts:333-381`, `careflow-api/src/service-user-initial-assessment/service-user-initial-assessment.service.ts:165-221`, `careflow-api/src/initial-assessments/initial-assessments.service.ts:1690-1715`
- **Current behaviour:**
  - The code exists in four places: `ServiceUserAddress.keySafeNumber` (the declared master, `initial-assessment-key-safe.util.ts:1-5`), `ServiceUserDomCare.doorCode`, `ServiceUserInitialAssessment.doorCode`, and the IA answer (encrypted with `decryptSecureText`, `initial-assessments.service.ts:1692`).
  - DOM Care and the legacy IA endpoint still accept and store `doorCode` (`service-user-dom-care.service.ts:337-381`, `service-user-initial-assessment.service.ts:165-221`). Their own comment says the field is "only ever cleared now", yet `doorCode: doorCode` is written on create and update.
  - The address stores the master code in plain text (`service-user-addresses.service.ts:41`).
  - The address audit writes `oldValues: auditSnapshot(before)` and `newValues: auditSnapshot(updated)` (`:94-95`). `auditSnapshot` is a plain JSON clone with no redaction (`audit-snapshot.util.ts:2-5`), so every key-safe change is stored in clear in the audit log. That contradicts the IA rule "Codes are never written to audit values" (`initial-assessments.service.ts:1676-1677`).
- **Root cause:** Old storage was never retired when a master was chosen, and there is no field-level classification that the audit layer honours.
- **Why it matters:**
  - Home-entry codes for vulnerable people are readable by anyone with audit-log access and are copied into backups. This is a security and GDPR risk.
  - Stale codes in DOM Care can be surfaced by old clients or exports.
- **Enterprise fix:**
  - Drop `ServiceUserDomCare.doorCode` and `ServiceUserInitialAssessment.doorCode` after migrating any non-empty value as a proposal against the address (conflict → task).
  - Encrypt `keySafeNumber` at rest with the same secure-text helper and restrict it to a dedicated permission.
  - Add a `@sensitive` field registry used by `auditSnapshot` to redact values (record "changed" only).
  - Scrub historical audit rows with a one-off migration.
- **Acceptance criteria:**
  - [ ] Only `ServiceUserAddress` stores a key-safe code, encrypted at rest.
  - [ ] No audit-log row contains a key-safe code value (a historical scrub verified by query).
  - [ ] DOM Care and the legacy IA endpoints reject `doorCode`.
- **Related:** SSOT-07, SSOT-09
- **Verified:** code-read + traced

#### SSOT-09 — Collapse the three access-instruction stores into the home-access record
- **Severity:** High
- **Journey stage:** service-user record
- **Where:** `careflow-api/prisma/schema.prisma:4891-4894`, `careflow-api/prisma/schema.prisma:5854-5855`, `careflow-api/prisma/schema.prisma:6430-6431`, `careflow-api/src/employee-app/employee-app-access.util.ts:39-50`, `careflow-api/src/initial-assessments/initial-assessments.service.ts:966-985`
- **Current behaviour:**
  - Access is held in three places:
    - `ServiceUserAddress.accessMethod/keySafeLocation/accessInstructions`
    - `ServiceUserDomCare.accessInstruction/accessRisks`
    - `ServiceUserInitialAssessment.accessInstruction/accessRisks`
  - The carer app reads only the address fields (`employee-app-access.util.ts:39-50`, the comment says "office address fields only, no static copy").
  - The IA sync writes `accessInstructions` to the address (`:966-985`), but `accessRisks` (dog, hazards) to nothing that carers see.
  - The DOM Care tab still edits `accessInstruction`/`accessRisks`.
  - Scenario: the office records "aggressive dog — knock and wait" under DOM Care access risks; carers never see it.
- **Root cause:** Each feature added its own access fields; the carer-facing master was chosen later without retiring the others.
- **Why it matters:** Lone-worker safety. Hazards recorded in one tab are invisible to the people at risk.
- **Enterprise fix:**
  - One `HomeAccess` record (method, key safe location, encrypted code, instructions, hazards[], last verified) attached to the address version.
  - Migrate DOM Care and legacy IA values as proposals; remove the columns.
  - The IA proposes changes (SSOT-07).
  - The carer app and run sheets read hazards.
- **Acceptance criteria:**
  - [ ] Access risks entered anywhere in the admin appear in the carer app's access panel.
  - [ ] `ServiceUserDomCare` and `ServiceUserInitialAssessment` have no access columns.
- **Related:** SSOT-07, SSOT-08
- **Verified:** code-read

#### SSOT-10 — Model commissioned hours once, effective-dated and typed, instead of as seven loosely synced copies
- **Severity:** Critical
- **Journey stage:** cross-stage
- **Where:** `careflow-api/prisma/schema.prisma:16357`, `careflow-api/prisma/schema.prisma:17175`, `careflow-api/prisma/schema.prisma:16454`, `careflow-api/prisma/schema.prisma:17447-17448`, `careflow-api/prisma/schema.prisma:5858`, `careflow-api/prisma/schema.prisma:6127`, `careflow-api/prisma/schema.prisma:3494`, `careflow-api/src/service-user-dom-care/service-user-weekly-hours-sync.util.ts:8-12`, `careflow-api/src/service-user-dom-care/service-user-weekly-hours-sync.util.ts:19-111`, `careflow-api/src/service-user-dom-care/service-user-weekly-hours-sync.util.ts:118-140`, `careflow-api/src/service-user-hours/service-user-hours.service.ts:132-165`, `careflow-api/src/service-user-hours/service-user-timebank.service.ts:338-343`, `careflow-api/src/crm/quotations/quotations.service.ts:3087-3112`
- **Current behaviour:**
  - Weekly hours live as:
    - Decimal: `requestedHoursPerWeek` on referral, `CareQuotation.weeklyHours`
    - Float: `Enquiry.hoursPerWeek`, `Funding.authorisedWeeklyHours`
    - Int minutes: quote `weeklyCoverageMinutes`/`weeklyCarerMinutes`
    - String: `DomCare.weeklyContractedHours`, `VisitPlan.weeklyContractedHours`
  - `syncServiceUserWeeklyHours` copies DOM Care ↔ every open plan, DRAFT included (`OPEN_VISIT_PLAN_STATUSES`, `:8-12`). A DRAFT package made from a new accepted quote for 20 h is therefore overwritten with the old 14 h the next time DOM Care is saved, or overwrites DOM Care when it is saved.
  - Clearing a value is not copied (`:16-17`), so the copies can diverge.
  - `authorisedWeeklyHours` on funding lines is never synced.
  - Readers disagree on precedence:
    - The hours report uses ACTIVE plan → DOM Care → funding (`service-user-hours.service.ts:132-165`).
    - The weekly-hours limit and the timebank use DOM Care → newest open plan (`service-user-weekly-hours-sync.util.ts:118-140`, `service-user-timebank.service.ts:338-343`).
  - Quote → package uses coverage minutes, falling back to `duration × daysOfWeek.length` without frequency (`quotations.service.ts:3087-3099`). A fortnightly pattern is therefore counted weekly in the fallback.
- **Root cause:** No domain concept of a commissioned package (who commissioned what, from when, in which unit). Each module kept its own number; synchronisation was bolted on afterwards.
- **Why it matters:**
  - Over/under-delivery, timebank and over-care charges, and funder utilisation are calculated from different numbers on different screens.
  - Councils audit delivered against commissioned hours.
  - Invoices draw on timebank (SSOT-11).
- **Enterprise fix:**
  - Model `CommissionedPackage(serviceUserFundingId, validFrom, validTo, carerMinutesPerWeek, coverageMinutesPerWeek, source QUOTE|COMMISSIONER|REVIEW, sourceRef, approvedBy)` as the single master.
  - The visit plan references the package version it implements and shows its own planned minutes as derived. DOM Care drops its column. Enquiry and referral keep "requested hours" as request-only, labelled as such.
  - The approval workflow (`employee-hours-approvals`) creates new package versions.
  - Migration: build v1 from the current DOM Care value with `validFrom = serviceStartDate`, then add later versions from audit history once (SSOT-11).
- **Acceptance criteria:**
  - [ ] Exactly one table holds commissioned hours, typed numeric, with an effective date range.
  - [ ] Hours report, weekly limit, timebank and funding-usage all read the version in force for the week shown, and agree.
  - [ ] Saving DOM Care or a draft plan never changes another package's hours.
- **Related:** SSOT-11, SSOT-12, SSOT-14
- **Verified:** code-read + traced

#### SSOT-11 — Stop reconstructing historical commissioned hours from the audit log for timebank and invoice charges
- **Severity:** Critical
- **Journey stage:** billing
- **Where:** `careflow-api/src/service-user-hours/service-user-timebank.service.ts:442-456`, `careflow-api/src/service-user-hours/service-user-timebank.service.ts:510-520`, `careflow-api/src/service-user-hours/service-user-timebank.service.ts:576-588`, `careflow-api/src/billing/invoice-timebank.service.ts`, `careflow-api/src/initial-assessments/initial-assessments.service.ts:956-966`
- **Current behaviour:**
  - To know what the weekly hours were in a past week, the timebank reads `auditLog` rows with `recordType 'ServiceUserDomCare'` (`:442-456`). It parses `weeklyContractedHours` out of `oldValues/newValues` JSON (`jsonHours`, `:576-588`) and uses the audit `createdAt` as the effective time (`:512-517`).
  - Any write to DOM Care that does not put `weeklyContractedHours` into audit values is invisible to this history. That includes plain DOM Care edits whose audit omits it, and the IA sync audit, which logs only `metadata.fields` (`initial-assessments.service.ts:956-966`) (inferred for the plain edits).
  - A change agreed with the commissioner to take effect from the 1st, but keyed in on the 10th, takes effect from the 10th.
  - Timebank weeks drive `ServiceUserTimebankCharge` lines on invoices (`schema.prisma:3744`; `invoice-timebank.service.ts`).
- **Root cause:** No effective-dated hours model (SSOT-10), so the audit trail was repurposed as a temporal database.
- **Why it matters:**
  - Money is wrong on timebank and over-care invoice lines whenever hours change mid-period.
  - Purging or retaining audit logs changes invoices.
  - Audit logs are not designed as business data: format changes break billing.
- **Enterprise fix:**
  - Replace with `CommissionedPackage` versions (SSOT-10) whose `validFrom` is the commissioner's effective date.
  - Timebank and invoice read versions by week.
  - One-off backfill from audit rows, reviewed by finance.
  - Add a guard test that no billing code reads `auditLog`.
- **Acceptance criteria:**
  - [ ] No billing or timebank code path queries `auditLog`.
  - [ ] A backdated hours change (effective earlier than entry) is reflected in the weeks it covers, with a re-calculation prompt for unlocked invoices only.
- **Related:** SSOT-10, SSOT-12
- **Verified:** code-read + traced

#### SSOT-12 — Define one billable/deliverable unit (coverage hours vs carer hours) and use it end to end
- **Severity:** High
- **Journey stage:** cross-stage
- **Where:** `careflow-api/prisma/schema.prisma:17447-17448`, `careflow-api/src/crm/quotations/quotations.service.ts:3087-3108`, `careflow-api/src/service-user-hours/service-user-hours.service.ts:333-360`, `careflow-api/src/billing/invoice-runs.service.ts:2298-2470`, `careflow-api/prisma/schema.prisma:10621`, `careflow-api/src/billing/funding-usage.util.ts:55-70`
- **Current behaviour:**
  - The quote computes both coverage minutes and carer minutes (`schema.prisma:17447-17448`). The care package takes coverage minutes as contracted hours (`quotations.service.ts:3087-3099`) and `numberOfCarers = max(carersPerVisit)` (`:3106`).
  - The service-user hours report keeps the max billable minutes per visit for multi-carer visits ("Multi-carer visits share a scheduledVisitId — keep the max", `service-user-hours.service.ts:333`), which is coverage.
  - The invoice run creates a line per `VisitReconciliation`, which is one per visit × carer (`@@unique([scheduledVisitId, jobAllocationId])`, `schema.prisma:10621`; loop at `invoice-runs.service.ts:2298`). That is carer time.
  - Funding usage multiplies `authorisedWeeklyHours × hourlyRate` without stating which unit (`funding-usage.util.ts:61-66`).
  - Scenario: 7 × 30-min double-up visits. Contracted 3.5 h, hours report 3.5 h delivered, invoice 7 h. The funder's authorised hours could be either.
- **Root cause:** The unit of commissioning, delivery and charge was never modelled. Each module chose implicitly.
- **Why it matters:**
  - Double-up packages are either over-billed or reported as over-delivered.
  - Commissioner disputes.
  - Timebank and over-care maths is wrong.
- **Enterprise fix:**
  - Add `unit` (CARER_HOURS | COVERAGE_HOURS) on the commissioned package (SSOT-10) and on the charge card rule.
  - The invoice groups reconciliations per visit when the unit is COVERAGE.
  - Reports show both, labelled.
  - The quote → package step copies both minute totals.
  - Tests with a double-up fixture across report, invoice and funding usage.
- **Acceptance criteria:**
  - [ ] A double-up visit produces the same hours in the hours report, timebank and invoice when the unit is the same, and each screen states the unit.
  - [ ] Care packages created from quotes record both coverage and carer minutes.
- **Related:** SSOT-10, SSOT-13, SSOT-23
- **Verified:** code-read + traced

#### SSOT-13 — Carry the accepted quote's prices into the billing rate source instead of re-pricing from unrelated charge cards
- **Severity:** Critical
- **Journey stage:** quote
- **Where:** `careflow-api/prisma/schema.prisma:17244-17248`, `careflow-api/prisma/schema.prisma:17427-17432`, `careflow-api/prisma/schema.prisma:18750-18766`, `careflow-api/src/crm/quotations/quote-pricing.util.ts:163-175`, `careflow-api/src/crm/quotations/quote-pricing.util.ts:456`, `careflow-api/src/referral-mailbox/referral-pricing.util.ts:1-8`, `careflow-api/src/crm/quotations/quotations.service.ts:2925-3175`, `careflow-api/src/billing/multi-funder-charge.util.ts:193-196`, `careflow-api/src/billing/charge-card-assignment.util.ts:6-15`
- **Current behaviour:**
  - The quotation header comment says "Prices come from the CLIENT charge cards … never pay cards" (`schema.prisma:17244-17248`). The version model says the opposite, "quotes are priced by hand from this (charge cards are not used)" (`:17429-17430`), and `quote-pricing.util.ts` uses `ctx.hourlyRate` and typed `rates` (`:456`). `chargeCardId` (`:17428`) is unused (grep: no use in `quotations.service.ts`).
  - Automated quotes use a separate `QuoteStandardRate` table per branch (`:18750`; `referral-pricing.util.ts:1-8`).
  - On acceptance, conversion creates no charge card, no funding-line rate and no card assignment (`quotations.service.ts:2925-3175`; grep shows no `chargeCard`/`serviceUserFunding` write in `src/crm`).
  - Invoices are priced from whichever charge card resolves: funding line default → funder default (`multi-funder-charge.util.ts:193-196`), or the assignment-level hierarchy (`charge-card-assignment.util.ts:6-15`).
  - Scenario: the client signs a quote at £28/h, weekend +10%. The branch's default card is £31/h, weekend +25%. The first invoice bills £31/h with no exception, because a card exists.
- **Root cause:** Three independent private-price sources (quote fields, `QuoteStandardRate`, `ChargeCard`) with no link. The accepted contract price is not a billing artefact.
- **Why it matters:**
  - The client is charged a different price from the signed agreement: money wrong, a consumer-law risk, and complaints.
  - Finance cannot prove which price was agreed.
- **Enterprise fix:**
  - Make `ChargeCard` (versioned) the only price catalogue. `QuoteStandardRate` becomes "branch default private card".
  - A quote either references a card version or creates a client-specific card version from its typed rates when it leaves DRAFT. The version id goes into `pricingSnapshot`.
  - On admission, create the funding line with `defaultChargeCardId` = that card version, plus a guard: an invoice line priced by a different card than the accepted quote's raises a `RATE_MISMATCH` finance exception until approved.
  - Migration: for accepted quotes with packages, create client cards from snapshots.
- **Acceptance criteria:**
  - [ ] Every accepted quote references a charge card version.
  - [ ] The first invoice after admission prices visits with that card version, or shows a RATE_MISMATCH exception.
  - [ ] `QuoteStandardRate` no longer exists as a separate price table.
- **Related:** SSOT-14, SSOT-16, SSOT-17
- **Verified:** code-read + traced

#### SSOT-14 — Turn the accepted quote's funding split into the service user's funding lines at admission
- **Severity:** Critical
- **Journey stage:** conversion
- **Where:** `careflow-api/prisma/schema.prisma:17538-17556`, `careflow-api/prisma/schema.prisma:3474-3520`, `careflow-api/src/crm/quotations/quotations.service.ts:635-693`, `careflow-api/src/crm/quotations/quotations.service.ts:2925-2972`, `careflow-admin/src/features/crm/pages/QuoteServiceUserPage.tsx:469-474`, `careflow-api/src/billing/visit-reconciliation.util.ts:269-275`
- **Current behaviour:**
  - `EnquiryQuotationFunding` records each payer (type, funder, reference, method FIXED/PERCENTAGE/PER_VISIT, amount, status) (`schema.prisma:17538-17556`).
  - The conversion checklist shows "Funding: Confirmed" when every third-party quote row is CONFIRMED (`quotations.service.ts:675-684`; `QuoteServiceUserPage.tsx:469-474`).
  - `createServiceUserFromQuote` creates no `ServiceUserFunding` lines; only `ServiceUser.fundingTypeId` is copied from the enquiry (`crm.service.ts:875`).
  - The first reconciliation therefore raises `FUNDING_SETUP_INCOMPLETE` ("No funding set up — add who pays on the Funding tab", `visit-reconciliation.util.ts:269-275`), and someone re-keys the split by hand. The quote method set (FIXED £/week, PER_VISIT) has no equivalent on the funding line, which supports `splitPercent`, `contributionAmount` and `weeklyBudget` (`schema.prisma:3487-3491`).
- **Root cause:** Quote funding and service-user funding were designed separately, with incompatible methods and no conversion step.
- **Why it matters:**
  - Mixed LA/private packages are billed to the wrong payer, or not billed, until re-keyed.
  - The "Confirmed" tick is misleading.
  - Contribution amounts agreed with families can be mis-entered.
- **Enterprise fix:**
  - Align the method vocabulary: one `FundingShare` value object used by both quote and funding line.
  - Admission creates funding lines (status from the quote row, funder FK, reference, PO, split, start = proposed start) in the same transaction as activation.
  - The checklist reads the person's funding lines.
  - Tests: a mixed quote creates two lines whose split equals the quote's `weeklyAmount` shares.
- **Acceptance criteria:**
  - [ ] Admitting from a quote with LA 70% / private 30% creates two active funding lines with those shares and the quote's references.
  - [ ] The conversion checklist "Funding" reflects `ServiceUserFunding`, not quote rows.
- **Related:** SSOT-13, SSOT-15
- **Verified:** code-read + traced

#### SSOT-15 — Reduce the funding classification to one vocabulary owned by the funding line
- **Severity:** High
- **Journey stage:** cross-stage
- **Where:** `careflow-api/prisma/schema.prisma:17124-17132`, `careflow-api/prisma/schema.prisma:17171-17174`, `careflow-api/prisma/schema.prisma:16360-16362`, `careflow-api/prisma/schema.prisma:17426`, `careflow-api/prisma/schema.prisma:17541`, `careflow-api/prisma/schema.prisma:16434`, `careflow-api/prisma/schema.prisma:3358-3374`, `careflow-api/prisma/schema.prisma:3585`, `careflow-api/prisma/schema.prisma:3477-3480`, `careflow-api/src/service-user-funding/service-user-funding.service.ts:150-160`, `careflow-api/src/service-users/service-users.service.ts:898-907`, `careflow-api/src/referral-mailbox/referral-to-enquiry.util.ts:27-40`
- **Current behaviour:** "How is this person funded" is held as:
  - `Enquiry.fundingType` enum `EnquiryFundingType` (set by the mailbox, `referral-to-enquiry.util.ts:27-40`)
  - `Enquiry.fundingTypeId` → `ServiceUserFundingType` (route)
  - `Enquiry.funderName` free text
  - `ServiceUserReferral.fundingTypeId` → `FundingType` (billing type, `service-user-referrals.service.ts:1019-1025`) plus `funderId`
  - quote `fundingCategory` enum and `EnquiryQuotationFunding.payerType` enum
  - `CareQuotation.payerType` enum
  - `ServiceUser.fundingTypeId` → route, overwritten from `currentFunding.fundingRouteId` (`service-user-funding.service.ts:150-160`) and editable on personal details only while the main line has no route (`service-users.service.ts:898-907`)
  - `ServiceUserFunding.fundingTypeId` (billing type) plus `fundingRouteId`
  - The main line is flagged twice: `ServiceUserFunding.isPrimary` (`:3506`) and `ServiceUser.currentFundingId` (`:3605`).
  - `Enquiry.funderName` text never becomes a `Funder` FK.
- **Root cause:** Each module invented its own funding enum before the funding-line model matured. Mirrors were added for display convenience.
- **Why it matters:**
  - Reports by funding type differ by screen.
  - The mailbox's LA/NHS classification cannot drive the funding line.
  - Two "primary" flags can disagree.
- **Enterprise fix:**
  - Keep `FundingType` (billing type) and `ServiceUserFundingType` (route) as the only lookups. Enquiry, quote and referral reference them by FK; enums are migrated by mapping.
  - `funderName` → `funderId` with a "new funder" proposal flow.
  - Drop `ServiceUser.fundingTypeId` and derive it from the current line. Drop `isPrimary` in favour of `currentFundingId`, or the reverse; keep one.
- **Acceptance criteria:**
  - [ ] No funding enum remains on Enquiry, EnquiryQuotation or CareQuotation; all use lookup FKs.
  - [ ] The person's funding type shown anywhere equals the current funding line's route.
  - [ ] Exactly one field identifies the main funding line.
- **Related:** SSOT-14, SSOT-16
- **Verified:** code-read + traced

#### SSOT-16 — Use one mechanism for charge-card assignment
- **Severity:** High
- **Journey stage:** billing
- **Where:** `careflow-api/src/billing/charge-card-assignment.util.ts:6-15`, `careflow-api/src/billing/charge-card-assignment.util.ts:28-36`, `careflow-api/prisma/schema.prisma:3451`, `careflow-api/prisma/schema.prisma:3512`, `careflow-api/prisma/schema.prisma:3606`, `careflow-api/src/billing/multi-funder-charge.util.ts:193-196`, `careflow-api/src/billing/billing-cards.service.ts:1805-1867`
- **Current behaviour:**
  - Assignment works in two ways:
    - `ChargeCard.assignmentLevel/assignmentTargetId/Key` with a priority list (FUNDING_CONTRACT 1 … ORGANISATION_DEFAULT 8, `charge-card-assignment.util.ts:6-15`)
    - `defaultChargeCardId` columns on `Funder`, `ServiceUserFunding` and `ServiceUser`, bulk-set by `billing-cards.service.ts:1805-1867`
  - The multi-funder path uses only `funding.defaultChargeCardId ?? funder.defaultChargeCardId` (`multi-funder-charge.util.ts:195`). It ignores the service-user default and every assignment-level card.
  - Scenario: finance assigns a SERVICE_USER-level card via the card's attach-to; a split-funded client still bills from the funder default.
- **Root cause:** A rule-based assignment model was added beside the original FK defaults without retiring them or centralising resolution.
- **Why it matters:** Different code paths price the same visit with different cards: money wrong, and the result is hard to explain.
- **Enterprise fix:**
  - One `resolveChargeCard(context, date)` service implementing a single precedence and returning the source.
  - Keep either assignments or FK defaults (prefer assignment rows with effective dates).
  - Every pricing path (single, multi-funder, cancellations, timebank) calls it.
  - Property tests over the precedence matrix.
- **Acceptance criteria:**
  - [ ] A single function resolves the charge card for all invoice line types, and `chargeCardSource` records which rule won.
  - [ ] The schema has one assignment mechanism.
- **Related:** SSOT-13, SSOT-15
- **Verified:** code-read

#### SSOT-17 — Snapshot bill-to, PO, funding reference and person details on issued invoices
- **Severity:** Critical
- **Journey stage:** billing
- **Where:** `careflow-api/prisma/schema.prisma:11317-11344`, `careflow-api/src/billing/invoice-runs.service.ts:1725-1796`, `careflow-api/src/billing/invoice-bill-to.util.ts:42-62`
- **Current behaviour:**
  - `InvoiceDocument` stores the number, date, due date and `paymentTerms` only (`schema.prisma:11317-11344`).
  - The bill-to is computed each time the run is read: funder name/address/contact plus the funding line's billing contact/address, PO and funding reference (`invoice-runs.service.ts:1740-1795`, `resolveInvoiceBillTo`).
  - The service user's name and address are read live by the same means (inferred from the absence of snapshot columns).
  - Scenario: an invoice is sent in March with PO 123. In April the council issues PO 456 and the funding line is updated. Re-downloading the March invoice shows PO 456 and the new billing address. The VAT-style legal document has changed after issue.
- **Root cause:** Invoices are treated as views over current master data rather than as issued legal documents.
- **Why it matters:**
  - An issued invoice must be immutable: remittance matching, disputes, HMRC/audit.
  - Councils reject invoices with mismatched POs.
- **Enterprise fix:**
  - At lock/send, persist `InvoiceDocument.billToSnapshot` (JSON: payer name, address, contact, PO, funding ref), `serviceUserSnapshot` (name, address, NHS/LA ref) and `lineSnapshot`, plus a rendered PDF hash.
  - Rendering reads only snapshots for locked or sent documents.
  - Corrections go through credit notes.
  - Migration: snapshot every currently locked document with today's values, flagged `snapshotBackfilled`.
- **Acceptance criteria:**
  - [ ] Changing a funder address or PO after send does not change the content or hash of a sent invoice.
  - [ ] Only credit notes or re-issues can alter billed details.
- **Related:** SSOT-13, SSOT-14
- **Verified:** code-read (person fields inferred)

#### SSOT-18 — Make the person's lifecycle status drive plans, jobs, portal and billing
- **Severity:** Critical
- **Journey stage:** service-user record
- **Where:** `careflow-api/src/service-users/service-users.service.ts:1131-1158`, `careflow-api/src/service-users/service-users.service.ts:1160-1185`, `careflow-api/src/service-users/service-users.service.ts:870-940`, `careflow-api/src/service-users/service-users.service.ts:1074-1105`, `careflow-api/src/service-users/service-user-active-flag.util.ts:8-26`, `careflow-api/src/service-user-visit-plans/service-user-visit-plans.service.ts:3162-3165`
- **Current behaviour:**
  - `updateStatus` and `update` set `statusId` (and `dateOfDeath` via references) and then run `keepDeathAndStatusInStep`, which only reconciles Deceased with the date of death and the `isActive` flag (`:1131-1158`).
  - Moving to DECEASED, DISCHARGED or INACTIVE cancels no future jobs, ends no visit plan, disables no portal account and stops no billing. Those effects exist only on soft delete (`:1074-1105`).
  - `serviceEndDate` is a plain column (`:886-887`), and nothing enforces it.
  - Job generation does not check the person's status or `isActive`. It even loads the service user without a `deletedAt` filter (`service-user-visit-plans.service.ts:3162-3165`).
  - `isActive` is a stored derivative of status (`service-user-active-flag.util.ts:16-26`). `PRE_ADMISSION` counts as active (`:8-12`), so prospects show in "active" lists.
  - Scenario: a client dies on Monday; the office records the date of death. Tuesday-to-Sunday visits stay allocated, carers attend, the rota bulk-generate creates next week, and the family portal stays live.
- **Root cause:**
  - Status is a lookup value with no state machine and no domain events.
  - Lifecycle consequences were implemented ad hoc in one caller (delete).
  - `isActive` duplicates status.
- **Why it matters:**
  - Visits to deceased or discharged people cause distress, waste, and possible charges to estates or commissioners.
  - A regulatory and reputational risk.
- **Enterprise fix:**
  - Introduce a `ServiceUserLifecycle` state machine (PROSPECT → PRE_ADMISSION → ACTIVE ⇄ ON_HOLD → DISCHARGED | DECEASED). Transitions are commands with an effective date and reason.
  - Each transition emits an outbox event. Handlers:
    - cancel future unstarted jobs with reason codes (via `ScheduleLifecycleImpactService`)
    - end or suspend plans
    - disable the portal
    - set funding line end dates (proposed)
    - stop generation
  - Generation and allocation check lifecycle.
  - Replace `isActive` with a computed view or generated column.
  - Tests per transition.
- **Acceptance criteria:**
  - [ ] Setting DECEASED or DISCHARGED with an effective date cancels future unstarted jobs from that date, ends open plans and disables portal access, all audited.
  - [ ] Generation refuses to create jobs for a person not ACTIVE/ON_HOLD on the job date.
  - [ ] `isActive` cannot disagree with status.
- **Related:** SSOT-19, SSOT-37
- **Verified:** code-read + traced

#### SSOT-19 — Derive the enquiry stage from the pipeline facts instead of storing an independently movable stage
- **Severity:** High
- **Journey stage:** enquiry
- **Where:** `careflow-api/src/crm/crm-workflow.util.ts:16-23`, `careflow-api/src/crm/crm.service.ts:747-801`, `careflow-api/src/crm/crm.service.ts:1148-1170`, `careflow-api/src/crm/quotations/quotations.service.ts:1278-1290`, `careflow-api/src/crm/quotations/quotations.service.ts:1779-1790`
- **Current behaviour:**
  - `canMove` lets any stage move to any open stage, WON or LOST, and lets a WON/LOST enquiry reopen (`crm-workflow.util.ts:16-23`).
  - `move()` changes only `stage` (`crm.service.ts:771-780`):
    - WON can be set with no service user.
    - LOST can be set while a pre-admission service user created for the assessment remains, still counting as active (SSOT-18).
    - A WON enquiry with an ACTIVE service user can reopen to NEW and be edited (SSOT-01).
  - Quote actions also move stages automatically (`quotations.service.ts:1278-1290`, `:1779-1790`). Stage is therefore part derived, part manual, with no invariants.
- **Root cause:** A Kanban column is used as the lifecycle record, without links to the facts that define it (quote accepted, person admitted).
- **Why it matters:**
  - Conversion rates and pipeline reports are wrong.
  - Lost enquiries leave orphan prospects on operational lists.
  - Reopened won enquiries diverge from the live care record.
- **Enterprise fix:**
  - Stage is derived from facts:
    - WON ⇔ linked person admitted
    - OFFER ⇔ a sent, unexpired quote
    - LOST ⇔ explicit close with a reason
  - Manual moves are allowed only among the open stages.
  - Closing LOST with a linked pre-admission person prompts an archive or discharge of the prospect.
  - Reopening a WON enquiry is not allowed: create a new enquiry linked to the same person.
- **Acceptance criteria:**
  - [ ] An enquiry cannot be WON without an admitted person, or LOST while its linked prospect is still PRE_ADMISSION without a decision.
  - [ ] A WON enquiry cannot be reopened.
- **Related:** SSOT-01, SSOT-18, SSOT-20
- **Verified:** code-read

#### SSOT-20 — Retire the second referral and quotation domain (ServiceUserReferral / CareQuotation) and the legacy enquiry quote fields
- **Severity:** High
- **Journey stage:** quote
- **Where:** `careflow-api/prisma/schema.prisma:16328-16550`, `careflow-api/prisma/schema.prisma:17183-17188`, `careflow-api/src/service-user-referrals/service-user-referrals.service.ts:220`, `careflow-api/src/service-user-referrals/service-user-referrals.service.ts:626`, `careflow-api/src/service-user-referrals/service-user-referrals.controller.ts:39`, `careflow-api/src/crm/crm.service.ts:629-634`, `careflow-admin/src/features/service-users/referrals/referrals.api.ts`
- **Current behaviour:** Three referral representations and three quote representations are live.
  - Referral representations:
    - `ServiceUserReferral` (needs an existing service user, `serviceUserId` required, `schema.prisma:16332`) with its own status, priority, funding, branch, requested hours and events
    - CRM `Enquiry` with `kind = REFERRAL`
    - `ReferralEmail`
  - Quote representations:
    - `CareQuotation` revisions (`:16419`) with `visitPlanId`
    - `EnquiryQuotation` versions with `convertedVisitPlanId`
    - `Enquiry.quoteWeeklyAmount/quoteHourlyRate/quoteSentAt/quoteNotes`, still writable through `PATCH /crm/:id` (`crm.service.ts:629-634`)
  - Nothing links a `ServiceUserReferral` to an `Enquiry`. A visit plan's origin is held two ways: `CareQuotation.visitPlanId` (forward pointer only) and `ServiceUserVisitPlan.sourceEnquiryQuotationVersionId` (`schema.prisma:6152-6153`).
  - Both UIs are reachable: the service-user profile Referrals tab and the CRM.
- **Root cause:** The CRM was built as a replacement without migrating or retiring the earlier per-service-user referral and quote module.
- **Why it matters:**
  - Staff can record the same referral twice with different statuses.
  - Reporting (referral volumes, conversion, quote values) is split.
  - Quote history is in two places.
- **Enterprise fix:**
  - Migrate `ServiceUserReferral` → `Enquiry(kind REFERRAL, personId)`, `CareQuotation` → `EnquiryQuotation` versions, and `Enquiry.quote*` → legacy-flagged quotation versions.
  - Replace the profile Referrals tab with a read-only "pipeline history" that lists enquiries for the person.
  - Drop the tables after a read-only grace period.
- **Acceptance criteria:**
  - [ ] There is one model for referrals and one for quotations.
  - [ ] `PATCH /crm/:id` no longer accepts quote amounts.
  - [ ] The profile shows the person's enquiries and quotes from the CRM tables.
- **Related:** SSOT-01, SSOT-19, SSOT-39
- **Verified:** code-read

#### SSOT-21 — Hold branch ownership once, derive the rest, and model the branch and its registered manager properly
- **Severity:** High
- **Journey stage:** cross-stage
- **Where:** `careflow-api/prisma/schema.prisma:3599-3600`, `careflow-api/prisma/schema.prisma:4930-4945`, `careflow-api/prisma/schema.prisma:3017-3040`, `careflow-api/prisma/schema.prisma:7894-7939`, `careflow-api/prisma/schema.prisma:18769-18780`, `careflow-api/prisma/schema.prisma:18726`, `careflow-api/src/service-users/service-users.service.ts:909-921`, `careflow-api/src/crm/crm.service.ts:1245-1249`, `careflow-api/src/service-user-visit-plans/service-user-visit-plans.service.ts:3450`
- **Current behaviour:**
  - Branch is held as:
    - `ServiceUser.locationId`, plus `serviceUserAreaId` whose `ScheduleArea.locationId` can point elsewhere; `update()` sets location from the area only when the area is provided (`service-users.service.ts:909-921`)
    - `ServiceUserAssignment.locationId`
    - `Enquiry.locationId`, `EnquiryQuotationVersion.locationId`, `ServiceUserReferral.locationId`, `ReferralEmail.locationId`
    - `ScheduledJob.scheduleAreaId` taken from the generate DTO (`service-user-visit-plans.service.ts:3450`), not from the person
  - `syncPreAdmissionServiceUser` rewrites `locationId` on all assignments with `updateMany` (`crm.service.ts:1245-1249`), so assignment history is erased.
  - "Branch" itself is two models:
    - `Location` (lookups: only a name, `schema.prisma:3017`)
    - `ScheduleArea` (address, CQC location id, `registeredManagers String[]`, `localAuthority`, `schema.prisma:7894-7939`); many ScheduleAreas can share a Location
  - Registered managers are free-text names. Referral replies use another free-text manager (`ReferralBranchCoverage.replyManagerName`, `:18776`).
  - A real email address is hard-coded as the default `copyRepliesTo` (`:18726`).
- **Root cause:** An organisational hierarchy (organisation → branch/CQC location → area) was never modelled as one tree. Scoping uses `Location`, CQC uses `ScheduleArea`.
- **Why it matters:**
  - Branch scoping (who can see whom), CQC notifications and registered-manager accountability can point at different branches for the same person.
  - Moving a client between branches leaves jobs in the old area.
- **Enterprise fix:**
  - One `Branch` entity (CQC location) with `registeredManagerUserIds` (FK to User via a role assignment, effective-dated) and a child `Area`.
  - The person has an effective-dated `branchId` (history table); area is derived from the home postcode (SSOT-05).
  - Enquiry and quote reference the person's branch at creation and keep it as a snapshot field labelled "received by branch".
  - Jobs derive the area from the person on the visit date.
  - Remove `ServiceUserAssignment.locationId`.
  - Move `copyRepliesTo` defaults to configuration.
- **Acceptance criteria:**
  - [ ] A person's current branch is defined in one place, with history.
  - [ ] Area and job area are derived and cannot disagree with it.
  - [ ] Registered managers are user references with dates; referral replies sign with the current registered manager of the branch.
- **Related:** SSOT-05, SSOT-22
- **Verified:** code-read + traced

#### SSOT-22 — Make ServiceUserAssignment a real history, or remove it
- **Severity:** Medium
- **Journey stage:** service-user record
- **Where:** `careflow-api/prisma/schema.prisma:4930-4957`, `careflow-api/prisma/schema.prisma:3599-3602`, `careflow-api/src/service-users/service-users.service.ts:942-973`
- **Current behaviour:** `ServiceUser.keyWorkerId/namedNurseId/locationId` and `ServiceUserAssignment.keyWorkerId/namedNurseId/locationId/startDate/endDate` hold the same facts. On update, the latest assignment row is updated in place (`service-users.service.ts:948-961`); start and end dates are never set. The table looks like a history but holds only the current value.
- **Root cause:** A history table was added without the write discipline (close the old row, open a new one).
- **Why it matters:** "Who was this person's key worker on date X" cannot be answered, which matters for complaints, safeguarding and supervision.
- **Enterprise fix:** Make assignments append-only (end the current row and insert a new one with `startDate`), and drop the columns on `ServiceUser`, or make them a cached projection of the open row. Backfill `startDate` from `createdAt`.
- **Acceptance criteria:**
  - [ ] Changing the key worker creates a new assignment row and closes the previous one.
  - [ ] The current key worker is read from the open row.
- **Related:** SSOT-21
- **Verified:** code-read

#### SSOT-23 — Hold number-of-carers and double-up requirements once, at slot or day level, validated against tasks and moving-and-handling needs
- **Severity:** High
- **Journey stage:** visit plan
- **Where:** `careflow-api/prisma/schema.prisma:17512`, `careflow-api/prisma/schema.prisma:5860`, `careflow-api/prisma/schema.prisma:6427`, `careflow-api/prisma/schema.prisma:6527`, `careflow-api/prisma/schema.prisma:6128`, `careflow-api/prisma/schema.prisma:6201`, `careflow-api/prisma/schema.prisma:6252`, `careflow-api/prisma/schema.prisma:8179`, `careflow-api/prisma/schema.prisma:8348`, `careflow-api/src/employee-app/employee-app-multi-carer.util.ts:156-165`, `careflow-api/src/initial-assessments/initial-assessments.service.ts:939-941`, `careflow-api/src/crm/quotations/quotations.service.ts:3106-3109`
- **Current behaviour:**
  - "How many carers" exists in nine places: quote pattern, DOM Care, legacy IA row, live-in profile, visit plan, slot, slot-carer row (per day), job, visit.
  - The carer app's two-person flag comes from `TaskCatalogueTask.requiresMultipleCarers` (`employee-app-multi-carer.util.ts:156`), independently of `requiredCarers`.
  - The IA sync writes `DomCare.numberOfCarers` (`initial-assessments.service.ts:939-941`). Scheduling uses slot/job `requiredCarers` (inferred: no reader of `DomCare.numberOfCarers` in allocation; grep shows allocation reads `requiredCarers`).
  - Quote → plan sets the plan-level `numberOfCarers = max(carersPerVisit)` (`quotations.service.ts:3106`).
  - Scenario: the assessment finds hoist transfers need 2 carers (an M&H risk). DOM Care shows 2; the slot stays at 1. A single carer is sent, and the carer app then flags a two-person task on a one-carer visit.
- **Root cause:** Requirement and allocation counts were added per feature. Nothing validates that the operational number (slot) meets the assessed need (task or M&H).
- **Why it matters:** Single-handed hoisting is a serious injury risk and a common CQC enforcement finding.
- **Enterprise fix:**
  - The slot (per day) is the operational master.
  - Plan-level, DOM Care, legacy IA and live-in counts are removed or derived.
  - A validation rule blocks activating a plan, or raises an exception, when any task due in the slot window has `requiresMultipleCarers` or the M&H assessment requires 2 while `requiredCarers < 2`.
  - Changes to the slot's `requiredCarers` propagate to future jobs (SSOT-24).
- **Acceptance criteria:**
  - [ ] A plan cannot be activated with a two-person task scheduled into a one-carer slot without a recorded override.
  - [ ] Only slots, jobs and allocations carry carer counts.
- **Related:** SSOT-07, SSOT-12, SSOT-24
- **Verified:** code-read (allocation consumer inferred)

#### SSOT-24 — Make generated jobs follow the visit plan, with explicit overrides, instead of free-floating copies
- **Severity:** High
- **Journey stage:** scheduling
- **Where:** `careflow-api/src/service-user-visit-plans/service-user-visit-plans.service.ts:3447-3475`, `careflow-api/src/schedule-lifecycle-impact/schedule-lifecycle-impact.service.ts:252-368`, `careflow-api/src/service-user-visit-plans/visit-plan-amendment-impact.service.ts:38-130`, `careflow-api/docs/VISIT_PLAN_REAL_WORLD_SCENARIOS.md:184-186`, `careflow-api/docs/VISIT_PLAN_REAL_WORLD_SCENARIOS.md:628-635`, `careflow-api/prisma/schema.prisma:8167-8180`, `careflow-api/prisma/schema.prisma:8338-8351`
- **Current behaviour:**
  - Generation copies start, end, duration and required carers from the slot into `ScheduledJob`. Most of these are copied again into `ScheduledVisit` (`schema.prisma:8342-8348`).
  - The amendment-impact path only reschedules times (`schedule-lifecycle-impact.service.ts:296-320`, which updates `scheduledStartDateTime`/end on job and visit).
  - Changes to slot `requiredCarers` or duration, or a newly added SKIP exception, do not touch existing jobs. The project's own docs confirm this ("SKIP exception added | No effect on existing jobs", `VISIT_PLAN_REAL_WORLD_SCENARIOS.md:628`).
  - Job and visit hold parallel `status`, `requiredCarers` and times, which can be edited separately.
- **Root cause:** Jobs are materialised copies with no link to "which plan version and which overrides". The visit layer duplicates the job layer.
- **Why it matters:**
  - The rota does not reflect the care plan.
  - Commissioners are billed for visits the plan no longer includes, or visits are under-staffed.
- **Enterprise fix:**
  - The job stores `visitPlanSlotId` + `planVersion` + `overrides` (JSON of fields the rota changed, with who and why). Unoverridden fields are resolved from the slot version at read time, or refreshed by a `VisitPlanAmended` event for future unstarted jobs.
  - Merge `ScheduledVisit` into `ScheduledJob` (or make it the per-carer delivery record only).
  - The SKIP exception emits a cancellation proposal for any existing job.
- **Acceptance criteria:**
  - [ ] Changing a slot's required carers or duration updates every future unstarted, non-overridden job, after preview.
  - [ ] Adding a SKIP exception offers to cancel the matching existing job.
  - [ ] Job and visit can no longer hold different scheduled times.
- **Related:** SSOT-06, SSOT-23, SSOT-25
- **Verified:** code-read + traced

#### SSOT-25 — Make attendance verification the only source of actual times
- **Severity:** Medium
- **Journey stage:** visit delivery
- **Where:** `careflow-api/prisma/schema.prisma:8344-8345`, `careflow-api/prisma/schema.prisma:8536-8540`, `careflow-api/prisma/schema.prisma:8677`, `careflow-api/prisma/schema.prisma:10531-10538`, `careflow-api/src/billing/visit-reconciliations.service.ts:582-700`, `careflow-api/docs/careflow-payroll-remediation/07-financial-architecture.md:88-96`
- **Current behaviour:**
  - Actual start and end exist on `ScheduledVisit`, on `JobAllocation` (carer-specific, "null = fall back to visit actual"), in `VisitAttendanceVerification`, and as copies on `VisitReconciliation`.
  - Reconciliation picks the allocation actuals, else the visit actuals (`visit-reconciliations.service.ts:625-638`).
  - The financial architecture doc says "Evidence written before this sprint is still read from the visit" (`07-financial-architecture.md:96`).
  - About 30 services read `actualStartDateTime` (grep).
- **Root cause:** Attendance evolved from visit-level to carer-level to evidence-merge without retiring the earlier stores.
- **Why it matters:**
  - Pay, bill, ECM and reports can use different "actual" times for the same carer.
  - Disputes are hard to resolve.
- **Enterprise fix:**
  - `VisitAttendanceVerification` (versioned, per visit × carer) is the master.
  - Visit and allocation actuals become projections maintained only by the merge service (DB trigger or service-only write), or are removed.
  - Backfill verification rows from legacy visit actuals once, then remove the fallback.
- **Acceptance criteria:**
  - [ ] Only the attendance merge writes actual times.
  - [ ] Reconciliation reads verification only; the legacy fallback is removed after backfill.
- **Related:** SSOT-24
- **Verified:** code-read

#### SSOT-26 — Remove the orphan MedicationAllergy table and keep allergy severity and reaction structured
- **Severity:** High
- **Journey stage:** service-user record
- **Where:** `careflow-api/prisma/schema.prisma:5112-5133`, `careflow-api/prisma/schema.prisma:6876-6898`, `careflow-api/src/medication-allergies/medication-allergies.service.ts:13-45`, `careflow-api/src/referral-mailbox/referral-to-enquiry.util.ts:70`
- **Current behaviour:**
  - `MedicationAllergy` (with `reaction`, `severity`) is still in the schema and still a relation on `ServiceUser`. The service now maps the Meds tab onto `ServiceUserAllergy` (`medication-allergies.service.ts:41-45`). It folds reaction and severity into the free-text `comment` ("Reaction: …. Severity: …", `:33-39`) and returns `reaction: null, severity: null` (`:20-21`).
  - `ServiceUserAllergy` has no severity or reaction columns (`schema.prisma:5112-5120`).
  - Grep finds no writer of `medicationAllergy.`, so any rows that existed before the change are stranded (inferred: no data migration seen).
  - Referral allergies arrive only as text in `Enquiry.needs` (`referral-to-enquiry.util.ts:70`).
- **Root cause:** Consolidation was done in the service layer without a schema and data migration.
- **Why it matters:**
  - Severity (anaphylaxis vs intolerance) cannot drive alerts or eMAR checks.
  - Historical allergy rows can be invisible to carers.
  - Wrong medication outcome risk.
- **Enterprise fix:**
  - Add `reaction`, `severity` (coded), `verificationStatus`, `source` and `recordedAt` to `ServiceUserAllergy`.
  - Migrate `MedicationAllergy` rows (dedupe by catalogue/name), then drop the table.
  - eMAR and allergy cross-checks use severity.
  - Referral allergy facts become proposals (SSOT-02).
- **Acceptance criteria:**
  - [ ] The `MedicationAllergy` table no longer exists; all its rows are present in `ServiceUserAllergy`.
  - [ ] Severity and reaction are structured fields visible in the carer app and the medication screens.
- **Related:** SSOT-02, SSOT-31
- **Verified:** code-read (stranded rows inferred)

#### SSOT-27 — Hold DNACPR / ReSPECT as one typed, reviewable record
- **Severity:** High
- **Journey stage:** service-user record
- **Where:** `careflow-api/prisma/schema.prisma:5438-5455`, `careflow-api/src/employee-app/employee-app-cpr-status.util.ts:1-80`, `careflow-api/src/service-user-documents/service-user-documents.service.ts`, `careflow-api/src/referral-mailbox/referral-to-enquiry.util.ts:71`, `careflow-api/src/service-user-care-plans/compose/final-days-care-plan-field-mappings.ts`
- **Current behaviour:**
  - `ServiceUserLegalDocument` holds both a boolean `dnacprInPlace` and an enum `dnacprStatusConfirmation` (`schema.prisma:5441-5442`). They can contradict each other: the carer util has an explicit 'inconsistent' state (`employee-app-cpr-status.util.ts:49-54`).
  - IA answers are a second source, used for "reported" or "conflict" states (`:28-32`).
  - DNACPR documents are also handled in the document store (`service-user-documents.service.ts`, 20 references).
  - Care-plan compose copies the status into final-days and advance-care-plan forms.
  - Referral resuscitation info is text (`referral-to-enquiry.util.ts:71`).
  - There is no review or expiry date and no ReSPECT-specific fields (the grep for "respect" finds only an unrelated column).
- **Root cause:** A boolean was extended with a confirmation enum instead of replaced. Other features copy the value instead of referencing it.
- **Why it matters:** The wrong resuscitation decision is the gravest possible care outcome. Contradictory sources at the point of care are unacceptable.
- **Enterprise fix:**
  - `ResuscitationDecision(type DNACPR|RESPECT|FOR_CPR, status, documentId, decisionDate, reviewDate, madeBy, location, supersededById)` with history.
  - Remove `dnacprInPlace`.
  - The IA, referral and documents feed proposals.
  - Care plans reference the decision and never copy it.
  - Review reminders.
- **Acceptance criteria:**
  - [ ] One record per decision with history; no boolean mirror.
  - [ ] Care plans display the live decision, and a superseded decision is marked as such everywhere.
- **Related:** SSOT-02, SSOT-31
- **Verified:** code-read

#### SSOT-28 — Represent LPA and legal authority once, linked to the contact
- **Severity:** High
- **Journey stage:** service-user record
- **Where:** `careflow-api/prisma/schema.prisma:5438-5455`, `careflow-api/prisma/schema.prisma:5463-5500`, `careflow-api/prisma/schema.prisma:4838-4870`, `careflow-api/src/initial-assessments/initial-assessment-lpa-contact-sync.util.ts:1-60`, `careflow-api/src/initial-assessments/initial-assessments.service.ts:998-1080`
- **Current behaviour:**
  - LPA is held in three places:
    - `ServiceUserLegalDocument.lpaStatusConfirmation` plus certificate URLs
    - `ServiceUserLegalAuthority`, with `holderName/holderRelationship/holderContact` as free-text copies, not an FK to a contact
    - `ServiceUserContact` with relationship `POWER_OF_ATTORNEY`, which the IA sync creates or fills (`initial-assessment-lpa-contact-sync.util.ts:4-7`, `:46-51`)
  - The IA never writes `ServiceUserLegalAuthority`, the record that has coverage rules (`schema.prisma:5460-5462`).
  - Scenario: an attorney's phone changes on Contacts; the legal authority still shows the old number, and the legal-document flag still says "unknown".
- **Root cause:** Contacts, legal documents and legal authorities were built separately. The IA sync targets the simplest one.
- **Why it matters:**
  - Staff may take decisions from the wrong person, or fail to consult a valid attorney (Mental Capacity Act).
  - Consent evidence is split.
- **Enterprise fix:**
  - `ServiceUserLegalAuthority.holderContactId` FK to `ServiceUserContact` (or `Party`). Contact details are read from the contact.
  - The legal-document LPA flags are derived from authorities.
  - The IA LPA answers create proposals for a `LegalAuthority` (REPORTED) linked to a contact.
- **Acceptance criteria:**
  - [ ] An attorney's contact details are stored once and shown identically on Contacts and Legal authorities.
  - [ ] LPA status on the legal-document panel is computed from authority rows.
- **Related:** SSOT-07, SSOT-40
- **Verified:** code-read

#### SSOT-29 — Keep GP and NHS number on the person and copy them onto medication packs only at publish
- **Severity:** High
- **Journey stage:** service-user record
- **Where:** `careflow-api/prisma/schema.prisma:6916-6918`, `careflow-api/prisma/schema.prisma:6994-6996`, `careflow-api/src/medication-packs/medication-packs.service.ts:141-143`, `careflow-api/src/medication-packs/medication-packs.service.ts:180-182`, `careflow-api/src/medication-packs/medication-pack-manifest-pdf.util.ts:24`, `careflow-api/src/employee-app/employee-app-client-profile.util.ts:60-75`, `careflow-api/src/employee-app/employee-app-client-detail.service.ts:322-325`, `careflow-api/prisma/schema.prisma:16770`
- **Current behaviour:**
  - `MedicationPack.gpName/gpSurgery/nhsNumber/pharmacyName` are typed from the DTO on create and update (`medication-packs.service.ts:141-143`, `:180-182`). They are not defaulted from or validated against `ServiceUser.nhsNumber` or the GP contact.
  - The manifest PDF prints the pack's own NHS number (`medication-pack-manifest-pdf.util.ts:24`).
  - The carer app treats the GP contact as "the one place the person's GP is kept" (`employee-app-client-profile.util.ts:72`), but falls back to the pack's GP when no GP contact exists (`employee-app-client-detail.service.ts:322-323`).
  - Specialist pathways keep their own professionals list (`schema.prisma:16770`).
- **Root cause:** No canonical professional or identifier model, so each feature captured what it needed for its own printout.
- **Why it matters:**
  - A mis-typed NHS number on a MAR manifest is a patient-identification error.
  - GP details diverge between the carer view and medication paperwork.
- **Enterprise fix:**
  - The pack takes identifiers from the person at publish (snapshot on `MedicationPackContentsSnapshot`, which is legitimate), with no free-text entry.
  - The GP is a `Party` (organisation + clinician) linked to the person by role. The pack and pathway reference it.
  - Validate NHS numbers with the modulus-11 check.
- **Acceptance criteria:**
  - [ ] A pack's NHS number always equals the person's NHS number at publish time.
  - [ ] The GP shown in the carer app and on pack paperwork is the same record.
- **Related:** SSOT-02, SSOT-03, SSOT-40
- **Verified:** code-read + traced

#### SSOT-30 — Store demographic identity as typed columns tied to the existing lookups, not EAV free text
- **Severity:** Medium
- **Journey stage:** service-user record
- **Where:** `careflow-api/src/service-user-portal/portal-profile-refs.util.ts:1-60`, `careflow-api/src/service-users/service-users.service.ts:794-843`, `careflow-api/src/service-users/service-user-date-of-death.util.ts:1-3`, `careflow-api/prisma/schema.prisma:3309-3400`, `careflow-api/prisma/schema.prisma:3577`, `careflow-api/prisma/schema.prisma:5508`, `careflow-api/prisma/schema.prisma:6428`
- **Current behaviour:**
  - Ethnicity, language, religion, sexual orientation, disability, maternity, place of birth, maiden name, preferred contact method and date of death are `ServiceUserReference` rows with free-text `referenceValue` (`portal-profile-refs.util.ts:1-15`).
  - Lookup tables `ServiceUserEthnicity`, `ServiceUserLanguage`, `ServiceUserSexualOrientation` and `ServiceUserSex` exist (`schema.prisma:3309-3400`). Employees reference `ServiceUserEthnicity` by FK (`schema.prisma:1838`), but the service user does not.
  - Date of death is stored twice: column and reference, kept in step by `syncReferences` (`service-users.service.ts:835-842`).
  - The interpreter language is a separate free-text field (`schema.prisma:5508`).
  - Preferred name is duplicated by `ServiceUserInitialAssessment.likesToBeKnownAs` (`:6428`).
- **Root cause:** A generic key-value store was used to add profile fields quickly.
- **Why it matters:**
  - Equality monitoring, AIS (accessible information) reporting and survey eligibility rely on unreliable free text.
  - Matching (SSOT-03) is weaker.
- **Enterprise fix:** Typed nullable FK columns on `ServiceUser` for each lookup. Migrate references by name match, with an unmatched report. Remove the date-of-death reference. Remove `likesToBeKnownAs`.
- **Acceptance criteria:**
  - [ ] Ethnicity, language, sexual orientation, sex and religion are FK columns.
  - [ ] No profile demographic is stored in `ServiceUserReference`.
- **Related:** SSOT-01, SSOT-03
- **Verified:** code-read

#### SSOT-31 — Make care plans reference master facts and flag staleness on change, not only on recompose or reassessment
- **Severity:** Medium
- **Journey stage:** care plan
- **Where:** `careflow-api/src/service-user-care-plans/compose/compose-context.loader.ts:480-650`, `careflow-api/src/service-user-care-plans/compose/compose-delta.util.ts:9-33`, `careflow-api/prisma/schema.prisma:4728-4760`, `careflow-api/src/initial-assessments/care-plan-reassessment.service.ts`
- **Current behaviour:**
  - Compose loads live service-user facts (address, key safe, allergies, DNACPR, medication) and writes them into draft form answers. These become published form values (`compose-context.loader.ts:491`, `:640`).
  - Divergence from the published plan is only computed when someone runs compose again (`computeComposeDeltas`).
  - `CarePlanReassessmentFlag` is raised only by a new initial assessment (`schema.prisma:4728-4750`).
  - Scenario: a new penicillin allergy is added on the profile. The published medication care plan still lists "No known allergies" until a manager recomposes.
- **Root cause:** The care plan is a document of copied values with no subscription to the facts it contains.
- **Why it matters:** Care plans that disagree with the record are a common CQC "safe" finding, and carers may follow the plan.
- **Enterprise fix:**
  - Mark composed fields as `boundFact(type, id)` in the draft and published JSON.
  - On fact change events (allergy, medication, legal, address, M&H), raise `CarePlanReviewFlag(reason FACT_CHANGED)` for plans bound to that fact.
  - Display the bound live value beside the published text, with a "changed since publish" marker.
- **Acceptance criteria:**
  - [ ] Adding or ending an allergy or medication flags every published care plan that contains that fact within one minute.
  - [ ] The carer view shows that the plan needs review.
- **Related:** SSOT-26, SSOT-27
- **Verified:** code-read

#### SSOT-32 — Hold one person-level risk register and derive the overall risk level from it
- **Severity:** Medium
- **Journey stage:** assessment
- **Where:** `careflow-api/prisma/schema.prisma:3586`, `careflow-api/prisma/schema.prisma:3539-3550`, `careflow-api/prisma/schema.prisma:4500-4530`, `careflow-api/prisma/schema.prisma:16730`, `careflow-api/prisma/schema.prisma:4762-4785`, `careflow-api/src/service-users/service-users.service.ts:905-906`
- **Current behaviour:**
  - `ServiceUser.riskLevelId` is set by hand on personal details (`service-users.service.ts:905-906`) and has no link to risk records.
  - Risk records belong to an assessment submission (`InitialAssessmentRiskRecord.submissionId`), with supersede flags across submissions.
  - Pathways have their own `SpecialistPathwayRisk`.
  - Care plans keep `riskSnapshotJson` (a legitimate snapshot).
  - Referral risks are text.
- **Root cause:** Risk is treated as an assessment output rather than a living person-level register.
- **Why it matters:** The headline risk level on lists and rotas can show "Low" while open high risks exist, which misleads allocation and supervision.
- **Enterprise fix:** A `PersonRisk` register (type, level, controls, owner, review date, status, sources[] linking IA, pathway, incident). Assessments and pathways propose risks into it. `riskLevel` is computed (max open residual) with a manual override that requires a reason.
- **Acceptance criteria:**
  - [ ] The headline risk level equals the highest open residual risk unless overridden with a reason.
  - [ ] Pathway and IA risks appear in one register.
- **Related:** SSOT-31
- **Verified:** code-read

#### SSOT-33 — Unify carer identity: Employee, personal detail, care-app account and office user
- **Severity:** Medium
- **Journey stage:** allocation
- **Where:** `careflow-api/prisma/schema.prisma:573-580`, `careflow-api/prisma/schema.prisma:1258-1270`, `careflow-api/prisma/schema.prisma:1764-1792`, `careflow-api/prisma/schema.prisma:1799-1822`, `careflow-api/src/employee-personal-details/employee-personal-details.service.ts:50`, `careflow-api/src/users/users.service.ts:171`
- **Current behaviour:**
  - A carer's identity is spread over four records:
    - `Employee`, which has no name or user link
    - `EmployeePersonalDetail` (`firstName/lastName/email @unique/photoUrl`)
    - `EmployeePortalAccount` (`email @unique`, `userId`)
    - `User` (`email @unique`, `firstName/lastName`)
  - Editing the personal-detail email (`employee-personal-details.service.ts:50`) does not change the care-app login email or the office user email. Grep finds no propagation.
  - Photos: `EmployeePersonalDetail.photoUrl` vs the user `profilePhotoUrl` (`employee-app-auth.service.ts:290`).
- **Root cause:** HR, office authentication and care-app authentication were built as separate identities, linked loosely afterwards.
- **Why it matters:**
  - Password resets and notifications go to old addresses.
  - Audit "who did it" maps a User to an Employee by email heuristics (inferred).
  - Leavers may keep one active login.
- **Enterprise fix:** `Employee.personId` + `Employee.userId` (one identity, `User` with multiple credentials and app audiences). The contact email has a single owner (personal detail), and login email change is an explicit verified flow. Disabling the employee disables all credentials.
- **Acceptance criteria:**
  - [ ] Each employee has at most one identity record; login emails derive from it or are changed through one verified flow.
  - [ ] Ending employment disables both office and care-app access.
- **Related:** SSOT-34
- **Verified:** code-read

#### SSOT-34 — Replace keyword-inferred skills with typed competency requirements matched to carer evidence
- **Severity:** Medium
- **Journey stage:** allocation
- **Where:** `careflow-api/src/job-allocations/allocation-rule-hits.util.ts:233-249`, `careflow-api/src/service-user-visit-plans/visit-plan-carer-suggest.util.ts:63-93`, `careflow-api/prisma/schema.prisma:1983-2005`, `careflow-api/src/service-user-visit-tasks/service-user-visit-tasks.service.ts:628-631`
- **Current behaviour:**
  - The required skills for a visit are keywords derived from the names of the care-plan forms linked to the slot ("medication", "falls", "dementia"; `allocation-rule-hits.util.ts:233-249`, `visit-plan-carer-suggest.util.ts:63-87`).
  - `TaskCatalogueTask.competency/competencyGated` exist and are returned to the UI (`service-user-visit-tasks.service.ts:628`) but are not used in allocation checks (grep).
  - Carer evidence is spread over `EmployeeSkill`, certifications, learning completions and compliance.
- **Root cause:** No competency catalogue shared by tasks and staff evidence.
- **Why it matters:** Carers without PEG, insulin or catheter competency can be allocated delegated healthcare tasks. Renaming a form changes allocation behaviour.
- **Enterprise fix:** A `Competency` catalogue. Tasks and slots reference required competencies. Staff competency status is derived from learning, certification and sign-off with expiry. Allocation checks the competency set for the tasks due in the visit window.
- **Acceptance criteria:**
  - [ ] Allocating a carer lacking a required, unexpired competency for a task due in the visit raises the configured block or warning.
  - [ ] Renaming a care-plan form does not change allocation results.
- **Related:** SSOT-33, SSOT-23
- **Verified:** code-read

#### SSOT-35 — Consolidate preferred/blocked carers, care instructions and slot carer assignments
- **Severity:** Medium
- **Journey stage:** allocation
- **Where:** `careflow-api/prisma/schema.prisma:5879-5910`, `careflow-api/prisma/schema.prisma:6557-6590`, `careflow-api/prisma/schema.prisma:5857`, `careflow-api/prisma/schema.prisma:6434`, `careflow-api/prisma/schema.prisma:6528`, `careflow-api/prisma/schema.prisma:6221`, `careflow-api/prisma/schema.prisma:6245-6265`, `careflow-api/src/job-allocations/allocation-checks.service.ts:396-436`, `careflow-api/src/crm/quotations/quotations.service.ts:3060`
- **Current behaviour:**
  - Preferred and blocked carers exist separately for DOM Care and for live-in; allocation checks both (`allocation-checks.service.ts:396-436`).
  - Care instructions exist in DOM Care, the legacy IA row and the live-in profile.
  - A slot holds carers both as an array `VisitPlanSlot.assignedEmployeeIds` and as rows in `VisitPlanSlotCarerAssignment` (per day, role, times). Quote conversion fills the array (`quotations.service.ts:3060`).
- **Root cause:** Domiciliary and live-in services were modelled as parallel profiles instead of one person with service lines.
- **Why it matters:** A carer blocked under DOM Care can be offered on a live-in package if only one list is updated. Instructions diverge.
- **Enterprise fix:** One `CarerPreference(personId, employeeId, kind PREFERRED|BLOCKED, reason, scope service line)`. One `CareInstructions` record. Remove `assignedEmployeeIds` in favour of assignment rows.
- **Acceptance criteria:**
  - [ ] A blocked carer is blocked for every service line unless scoped.
  - [ ] The slot carer list exists only as rows.
- **Related:** SSOT-23
- **Verified:** code-read

#### SSOT-36 — Normalise medication dose, frequency and end-state between the medication and its schedules
- **Severity:** Medium
- **Journey stage:** visit delivery
- **Where:** `careflow-api/prisma/schema.prisma:7125-7165`, `careflow-api/prisma/schema.prisma:7240-7262`, `careflow-api/src/medication-charts/medication-chart-rounds.util.ts:175-192`, `careflow-api/src/medication-charts/medication-charts.service.ts:499`, `careflow-api/prisma/schema.prisma:6203`, `careflow-api/prisma/schema.prisma:6366`
- **Current behaviour:**
  - `ServiceUserMedication` has `dose/startDate/endDate/frequencyId/frequencyText`, and each `MedicationSchedule` has its own `dose/startDate/endDate/frequencyId/frequencyText`.
  - "Ended" is expressed four ways: `status`, `statusEndedAt`, `endDate`, `isActive`.
  - Schedule `dueVisitName` is stored text (`medication-charts.service.ts:499`), separate from the visit plan's `medicationRoundCode` (`schema.prisma:6203`). Visit tasks are keyed by `medicationRoundCode` strings (`:6366`).
  - Renaming a round leaves stored labels and task keys behind.
- **Root cause:** Schedule rows were added for multi-time dosing by copying header fields rather than splitting header and dosing responsibilities.
- **Why it matters:** The eMAR can show a dose or end date that differs from the prescription header, a medication-error risk.
- **Enterprise fix:**
  - Header: drug, route, form, prescriber, start and end, status.
  - Schedule: time, dose, days. No duplicate fields.
  - One end-state (status plus endedAt).
  - Rounds referenced by FK, not code or text.
- **Acceptance criteria:**
  - [ ] Dose and frequency are stored at one level only.
  - [ ] An ended medication cannot have active schedules or chart rows.
  - [ ] Round references are FKs.
- **Related:** SSOT-31
- **Verified:** code-read

#### SSOT-37 — Represent "care paused" (hospital, holiday, suspension) as one dated fact that drives the plan and the rota
- **Severity:** Medium
- **Journey stage:** cross-stage
- **Where:** `careflow-api/prisma/schema.prisma:5822-5850`, `careflow-api/prisma/schema.prisma:6121-6140`, `careflow-api/prisma/schema.prisma:6269-6290`, `careflow-api/prisma/schema.prisma:8458-8475`, `careflow-api/prisma/schema.prisma:6532`, `careflow-api/docs/SCHEDULE_LIFECYCLE_IMPACT_ROADMAP.md:31-38`
- **Current behaviour:**
  - A pause is held in five ways:
    - `ServiceUserAbsence` (hospital), which cancels jobs via `ScheduleLifecycleImpactService`
    - visit plan `SUSPENDED` with `expectedResumeAt`
    - a service-user status such as "On hold" (lookup)
    - slot `SKIP` exceptions (auto-created from absences)
    - job cancellations with `CLIENT_HOSPITAL_ADMISSION`
  - Plus the live-in profile status.
  - Absence end does not reinstate jobs: "Re-instate on absence end ⏳" (`SCHEDULE_LIFECYCLE_IMPACT_ROADMAP.md:37`). The status lookup is not linked to absences.
- **Root cause:** Each layer records the same real-world event in its own vocabulary, with one-way propagation.
- **Why it matters:** The client shows "Active" while in hospital; visits are not restored on discharge home; billing of retainers is inconsistent.
- **Enterprise fix:** `CarePause(personId, type, from, to, expectedReturn, reason)` as master. Plan suspension, SKIP exceptions and cancellations are its effects, each linked by `pauseId`. Ending the pause offers to reinstate or regenerate. Lifecycle status ON_HOLD is derived (SSOT-18).
- **Acceptance criteria:**
  - [ ] Recording a hospital admission sets the person ON_HOLD, suspends the plan for the dates and cancels the jobs, all linked to one pause id.
  - [ ] Ending it offers to restore the affected jobs.
- **Related:** SSOT-18
- **Verified:** code-read

#### SSOT-38 — Derive the profile photo from the photo gallery instead of a cached URL column
- **Severity:** Low
- **Journey stage:** service-user record
- **Where:** `careflow-api/prisma/schema.prisma:3587`, `careflow-api/prisma/schema.prisma:4958-4975`, `careflow-api/src/service-user-photos/service-user-photos.service.ts:99`, `careflow-api/src/service-user-photos/service-user-photos.service.ts:162`, `careflow-api/src/service-user-portal/service-user-portal.service.ts:96`
- **Current behaviour:**
  - `ServiceUser.profilePhotoUrl` is written by the photo service (`:99`, `:162`) alongside `ServiceUserPhoto.isProfilePhoto`.
  - The portal prefers the photo row and falls back to the column (`service-user-portal.service.ts:96`). Other readers use only the column.
  - `ServiceUserInitialAssessment.assessmentPictureUrl` is a third image.
- **Root cause:** A cached pointer, plus a flag, for the same fact.
- **Why it matters:** Wrong or old photos used for identification at the door.
- **Enterprise fix:** Keep `ServiceUser.profilePhotoId` FK only, and make all readers resolve through it.
- **Acceptance criteria:**
  - [ ] One field identifies the profile photo, and every surface shows the same image.
- **Related:** —
- **Verified:** code-read

#### SSOT-39 — Remove the writable legacy quote fields from the enquiry
- **Severity:** Medium
- **Journey stage:** quote
- **Where:** `careflow-api/prisma/schema.prisma:17183-17188`, `careflow-api/src/crm/crm.service.ts:629-634`, `careflow-api/src/crm/crm.service.ts:700-712`, `careflow-api/src/crm/quotations/quotations.service.ts:3175-3245`
- **Current behaviour:**
  - `Enquiry.quoteWeeklyAmount/quoteHourlyRate/quoteSentAt/quoteNotes` are still accepted by `update()` (`crm.service.ts:629-634`) and emit a "Quote recorded" event (`:700-712`), even when a versioned `EnquiryQuotation` exists.
  - The reconcile tool exists only for enquiries with no quotation record (`quotations.service.ts:3183-3190`).
- **Root cause:** The versioned quote model was introduced without making the legacy fields read-only.
- **Why it matters:** Two prices can sit on one enquiry, and reports can pick either.
- **Enterprise fix:** Make the fields read-only (reject them in the DTO), migrate them to legacy quotation versions (SSOT-20), then drop them.
- **Acceptance criteria:**
  - [ ] `PATCH /crm/:id` rejects `quote*` fields.
  - [ ] The CRM shows a price only from quotation versions.
- **Related:** SSOT-20
- **Verified:** code-read

#### SSOT-40 — Model contacts and payers as parties with roles instead of repeated name/phone/address text
- **Severity:** Medium
- **Journey stage:** service-user record
- **Where:** `careflow-api/prisma/schema.prisma:4838-4870`, `careflow-api/prisma/schema.prisma:3495-3504`, `careflow-api/prisma/schema.prisma:16434-16439`, `careflow-api/prisma/schema.prisma:17541-17543`, `careflow-api/prisma/schema.prisma:3817-3836`, `careflow-api/prisma/schema.prisma:5468-5470`
- **Current behaviour:** The same real people and organisations are re-entered as text in six places, with no link between them:
  - `ServiceUserContact` (one free-text `address`)
  - funding-line `billingContactName/Email/Phone/Address*`
  - `CareQuotation.payerName/Email/Phone/Address`
  - `EnquiryQuotationFunding.payerName`
  - `ServiceUserLegalAuthority.holderName/holderContact`
  - `Enquiry.contact*`
  - `ServiceUserPortalAccount` is one login per service user with its own `email`, not linked to any contact, so the family member who logs in is unknown.
  - Scenario: a daughter is the payer, the NOK, the attorney and the portal user. Her phone changes, and three of four copies stay old.
- **Root cause:** No party model; each feature captured "who" as text.
- **Why it matters:**
  - Invoices and quotes go to stale addresses.
  - Consent and portal access cannot be tied to a verified person.
  - GDPR subject-access and erasure across copies is impractical.
- **Enterprise fix:**
  - `Party` (person or organisation, contact points, address).
  - `PersonPartyRole(role NOK|EMERGENCY|PAYER|ATTORNEY|GP|SOCIAL_WORKER|PORTAL_USER, validFrom/To)`.
  - Funding, quote, legal authority and portal reference a party. Invoice snapshots copy it at issue (SSOT-17).
  - Portal accounts become per-party.
- **Acceptance criteria:**
  - [ ] Changing a party's phone or address updates every role that references it, except issued invoices.
  - [ ] Each portal login is tied to a named party with a role and consent basis.
- **Related:** SSOT-02, SSOT-17, SSOT-28, SSOT-29
- **Verified:** code-read

### Out of scope / noticed elsewhere

- **Two payroll run stacks.** The visit `PayrollRun/PayrollRunLine` (billing schema, `schema.prisma:10801-10917`) and `UkPayrollRun/UkPayrollInputLine` (payroll schema, `:12073-12430`) are bridged by claim keys. This is well controlled for double-payment (`docs/careflow-payroll-remediation/07-financial-architecture.md`), but two "pay run" concepts confuse users and reports. Not logged as an SSOT violation, because claim keys keep a single owner per earning.
- **Pre-admission prospects count as active.** `isActiveForStatus` treats `PRE_ADMISSION` as active (`careflow-api/src/service-users/service-user-active-flag.util.ts:8-12`), so prospects appear in active lists and rota pickers. Folded into SSOT-18/19.
- **Hard-coded reply copy address.** `ReferralAutomationSettings.copyRepliesTo` has a real person's email as the schema default (`schema.prisma:18726`); it belongs in configuration or seed data, not schema defaults. Noted under SSOT-21.
- **No outbox or event infrastructure anywhere.** `@OnEvent`/`emit` are not used in `careflow-api/src` (grep). Most enterprise fixes above (SSOT-04/06/18/24/31) need a transactional outbox (`DomainEvent` table + worker, idempotent handlers). This is a platform prerequisite worth its own item in the architecture review.
- **Visit-plan generation reads the person without a `deletedAt` filter** (`service-user-visit-plans.service.ts:3162-3165`). Soft delete ends plans, so the impact is limited today; it should still be fixed with SSOT-18.
- **Duplicate check limit.** `duplicates()` returns at most 5 matches from `take: 20` per entity (`crm.service.ts:477`, `:500`), so a common name can hide the real match. Covered by SSOT-03.

---

## JMAP — journey structure in code

_Code review by a subagent, 6 Dec 2026. Live walkthrough confirmations: JMAP-04 (several conversion routes, seen as JRY-06), JMAP-08 (funding not carried, seen as JRY-22), JMAP-14/15 (no timers or handoffs, seen as JRY-05/JRY-19). Lead check on JMAP-12: `careflow-api/prisma/schema.prisma:18726` defaults `copyRepliesTo` to `["suzettethomas@allforcare.co.uk"]` and `referral-automation.service.ts:794` adds it to every reply — confirmed._

# JMAP: map and critique of the referral-to-care journey

### Overview

**How it works today, in brief.** The journey runs on loosely coupled state machines:
- `ReferralEmail` (`careflow-api/prisma/schema.prisma:18624`)
- `Enquiry.stage` (`:17045`)
- `EnquiryQuoteStatus` (`:17251`, transitions in `careflow-api/src/crm/quotations/quote-workflow.util.ts:4-34`)
- `ServiceUser.statusId` lookup (`:3581`)
- `InitialAssessmentStatus` (`:290`)
- care plan `approvalStatus` / `status` / `lifecycleStatus` (`:546`, `:555`, `:565`)
- `VisitPlanStatus` (`:5913`)
- `ScheduledJobStatus` / `ScheduledVisitStatus` (`:8091`, `:8115`)
- `AllocationStatus` (`:8514`)
- `VisitReconciliationStatus` (`:10470`)
- `InvoiceRunStatus`

Each machine is guarded inside its own service, and almost nothing checks state across modules. The only hard links between stages are:
- A quote must be ACCEPTED before the service user is created from it (`careflow-api/src/crm/quotations/quotations.service.ts:2934`).
- A plan must be ACTIVE before it generates visits (`careflow-api/src/service-user-visit-plans/service-user-visit-plans.service.ts:3092`).
- A reconciliation must be APPROVED_FOR_INVOICE or APPROVED_FOR_BOTH before it is invoiced (`careflow-api/src/billing/invoice-runs.service.ts:69-72`).

Assessment, care plan, risk, funding and compliance are advisory panels, not gates. "Readiness" logic exists, `evaluateCareActivation` (`careflow-api/src/initial-assessments/initial-assessment-care-activation.util.ts:35-46`), but only the assessment summary displays it (`careflow-api/src/initial-assessments/initial-assessments.service.ts:2392`).

Abbreviations: `api/` = `careflow-api/`, `adm/` = `careflow-admin/src/`. Where a claim was traced by a sub-reader and spot-checked by me, it is marked "code-read + traced". Where only the sub-reader traced it, it is marked "code-read (delegated)".

---

### UI test script: one new person from referral to a completed first visit and an invoice line

**Assumes:** the local DB was seeded with `SEED_SAMPLE_PEOPLE=true`. The local `api/.env` has it on at line 95, and the flag is read at `api/prisma/seed.ts:78-93`. Without it you get no carers and no rate cards; see P7.

#### Prerequisites (check before starting)

**P1. Login**
- Use the super admin from `api/prisma/seed.ts:1726-1764` (defaults are `ADMIN_SEED_EMAIL` / `ADMIN_SEED_PASSWORD` in that file).
- `ensureSuperAdminAllPermissions` grants every permission (`api/prisma/seeds/demo-office-users.seed.ts:250-273`, called at `seed.ts:2981`). So no permission set-up is needed.

**P2. Branch**
- Use **"Greenwich council - Greenwich"** (`api/prisma/seeds/schedule-areas.seed.ts:99-103`; `api/prisma/seeds/greenwich-branch-users.seed.ts:10`).
- It is the only branch that has seeded carers with app logins.

**P3. Carer**
- Use `carer1.greenwich@careadmin.local`. The portal account is created at `greenwich-branch-users.seed.ts:298-323` and the password is in the same seed file.
- Contracted hours are 37.5 (`:282`), so the carer passes the "no contracted hours" hard block (`api/src/job-allocations/allocation-checks.service.ts:314-375`).

**P4. Rate cards**
- The org-default charge card `CHG-STD-UK-2026` and pay card `PAY-STD-UK-2026` exist (`api/prisma/seed-data/charge-card-presets.ts:55-237`, `pay-card-presets.ts:17-151`).
- Confirm them at `/billing?tab=charge-cards` and on the pay cards tab (route `adm/router.tsx:2624-2641`).

**P5. Funder billing readiness (must do)**
- Seeded funders have no default charge card and no billing contact (`api/prisma/seed.ts:2017-2035`).
- Go to `/settings?tab=funders` (route `adm/router.tsx:2471-2500`, panel `adm/features/settings/components/FundersSettingsPanel.tsx`).
- Edit **"Private/Self-Funded"** (or Croydon Council): set *Default charge card* = `CHG-STD-UK-2026` and fill a *Billing contact*.
- If you skip this, every reconciliation gets `FUNDING_SETUP_INCOMPLETE`, which blocks invoicing (`api/src/billing/funding-contract.util.ts:48-79`; `api/src/billing/visit-reconciliation.util.ts:270-296`). The org-default charge card does **not** satisfy funding readiness.

**P6. AI key**
- `AI_API_KEY` is not set locally, so referral emails cannot be read (`api/src/referral-mailbox/referral-extraction.service.ts:495-496`).
- Use manual entry (step 1a).
- The inbox path (1b) dead-ends locally; see JMAP-27.

**P7. Fresh DB without sample data:** you would also need to create:
- a pay card and a charge card (`/billing/pay-cards/new`, `/billing/charge-cards/new`; `adm/router.tsx:2643`, `:2657`);
- a carer via `/employee/add`, with employment contracted hours and a portal account (`PUT /employees/:id/portal-account`, `api/src/employees/employees.controller.ts:107`). The DTO has no password field, so the password can only be set through `POST /employee-app/auth/forgot-password` → `reset-password`, which is email-dependent.

#### Steps

**1a. Manual referral**
- On `/crm`, click **New referral** (`adm/features/crm/pages/EnquiryBoardPage.tsx:329-331`). This opens `/crm/new?kind=REFERRAL` (`adm/router.tsx:3158-3166`).
- Minimum valid fields (`adm/features/crm/components/EnquiryForm.tsx:289-308`):
  - First = `Test`, Last = `Journey<yyyymmdd>`
  - Date of birth (optional, but fill it to exercise dedupe)
  - Receiving branch = Greenwich
  - Referring organisation = `Greenwich Council`
  - **Hours per week = `7`**. It must be at least the quote's weekly hours (see step 3), and UI min is 0.5.
  - Postcode `SE10 0AA` (optional; it gives the address for the service user).
- Save. This calls `POST /crm/enquiries` (`api/src/crm/crm.controller.ts:97`, service `api/src/crm/crm.service.ts:521`).
- The DuplicateWarning only advises; it does not block (JMAP-10).

**1b. (Inbox path, for reference only)**
- On `/crm/referral-inbox`, click **Add a mailbox** and choose a webhook mailbox (`POST /referral-mailbox/mailboxes/webhook`, `api/src/referral-mailbox/referral-mailbox.controller.ts:223`).
- Then **Add a test referral** (`POST /referral-mailbox/test-email`, `:314`).
- Without `AI_API_KEY` the email ends up FAILED. **Create enquiry** then returns 400 "This email has not been read yet" (`api/src/referral-mailbox/referral-mailbox.service.ts:1300-1301`). There is no UI or API way to turn an unread email into an enquiry.

**2. Enquiry detail `/crm/$enquiryId`** (`adm/router.tsx:3151-3156`)
- Optional: change the stage to Contacted / Assessment (`POST /crm/enquiries/:id/move`, `crm.controller.ts:120`).
- Recommended: click the button in **Full initial assessment** (`adm/features/crm/components/EnquiryInitialAssessment.tsx:69-90`). This calls `POST /crm/enquiries/:id/initial-assessment` (`crm.controller.ts:144`), which creates a PRE_ADMISSION service user and a draft initial assessment (`crm.service.ts:1107-1131`).

**3. Quote**
- Click **Create quotation**. This opens `/crm/$enquiryId/quotes/new` (`adm/router.tsx:3181-3186`).
- Minimum fields (`adm/features/crm/pages/QuotationEditorPage.tsx:193-244`; `components/quote-editor/VisitPatternBuilder.tsx:58-70`):
  - Branch = Greenwich; Valid until = default (+30 days)
  - One visit: Label `Morning`, **all 7 days**, Start `HH:MM` (pick a time later today, or see step 9), Duration `60`, Carers 1
  - Hourly rate `25`; no funding lines (private)
- Click **Save draft** → **Review & Send** section → **Approve** (`adm/features/crm/components/quote-editor/QuoteReviewPanels.tsx:510-514`).
- Click **Send to client** → pick *External email* or *Post* → **Record send** (`:218-223`).
- Click **Record response** → type *Accepted* → **Record response** (`:565-600`). This redirects to the service-user page.
- Weekly hours (7 × 60 min = 7 h) must not exceed the enquiry's hours per week (`QuotationEditorPage.tsx:206`).

**4. Create service user** at `/crm/$enquiryId/quotes/$quotationId/$versionId/service-user` (`adm/router.tsx:3198-3203`)
- Tick **"Also create the draft care package from this quote"** (`adm/features/crm/pages/QuoteServiceUserPage.tsx:929-940`).
- Click **Create service user**, or **Make service user active** if step 2 made a pre-admission service user (`:881`, `:975`).
- This calls `POST .../versions/:v/service-user` (`api/src/crm/quotations/quotations.controller.ts:440-441`). Result: an ACTIVE service user plus a DRAFT visit plan (`quotations.service.ts:2925-2971`, `:3100`).
- Check the response: `carePackage.error` is shown as a soft message if the plan failed (JMAP-06).

**5. Service-user record** at `/service-users/$serviceUserId?tab=...` (`adm/router.tsx:1526-1538`)
- `tab=personal`: add title and gender. The quote path does not require them, unlike `/service-users/add` (JMAP-04).
- `tab=funding` (`adm/features/service-users/.../ServiceUserFundingTab.tsx`): **Add funding**. This calls `POST /service-users/:id/funding`.
  - Funding type = Private / self-funded
  - Funder = the funder prepared in P5
  - Status ACTIVE; Primary
  - Start date ≤ first visit date
- Then **Approve** (`PATCH .../funding/:id/approve`).
- Quote funding and rates are **not** copied over (JMAP-08).

**6. Initial assessment.** The system does not need this step to schedule, but the tester should run it to prove that (JMAP-01).
- Go to `/service-users/$id/initial-assessment` (`adm/router.tsx:1289-1297`). Fill the required sections, then **Submit** (`PATCH .../initial-assessments/:sid/submit`, `api/src/initial-assessments/initial-assessments.controller.ts:206`).
- Go to `/initial-assessments/review-queue` (`adm/router.tsx:1505-1510`). Tick *approve care start*, then **Mark reviewed** (`adm/.../InitialAssessmentManagerReviewPanel.tsx:109`, `:147`).
- Approving care start auto-creates a **second** DRAFT visit plan (JMAP-17). Keep using the plan made from the quote.

**7. Care plan** (also not needed by the system)
- Go to `/service-users/$id/care-plan` (`adm/router.tsx:1299`), open a form, fill it, then **Publish care plan** (`adm/.../CarePlanPublishDialog.tsx:55`).
- No approval is needed, because `carePlanApprovalRequired` defaults to false (`api/prisma/schema.prisma:1074`).

**8. Tasks planner**
- Go to `/service-users/$id/tasks-planner` (`adm/router.tsx:1348-1356`). Add one catalogue task to the Q1 / Morning slot and save (`PUT /service-users/:id/visit-tasks`).

**9. Visit plan** at `/service-users/$id/visit-plan` (`adm/router.tsx:1358-1387`)
- Open the DRAFT plan "Draft created from accepted quotation ...".
- Optional: assign `carer1.greenwich` on slot `Q1`. This auto-allocates as CONFIRMED during generation (JMAP-02).
- Click **Activate authorised package** (`adm/features/service-users/visit-plan/ServiceUserVisitPlanTab.tsx:1514-1526`).
- Click **Regenerate rota** (`:1669-1680`), From = today, To = today+6 (31 days at most, `service-user-visit-plans.service.ts:3101-3105`), then confirm the preview.
- Visits whose start time has passed are skipped (`:3365`). If the slot time has passed today, use **Backfill visits** (`ServiceUserVisitPlanTab.tsx:1742-1758`).

**10. Allocate** (only if no carer was put on the slot)
- Go to `/scheduling/schedule-jobs` (`adm/router.tsx:1551`) and find the job for the service user.
- Open the allocate dialog, pick `carer1.greenwich`, and save. This calls `POST /scheduled-jobs/:id/allocate` (`api/src/job-allocations/scheduled-job-allocations.controller.ts:32`).
- If warnings appear, the allocation becomes PENDING_CONFIRMATION. Confirm it, which calls `POST .../allocations/:id/confirm` (`:110`).

**11. Deliver the visit**
- **Admin (office evidence):** go to `/scheduling/visits/$jobId` (`adm/router.tsx:1562`) and click **Record visit outcome** (`adm/features/scheduling/.../ScheduleVisitWorkspaceContent.tsx:980-982`). The dialog is `ScheduleJobCompleteDialog.tsx:644`.
  - Status = Completed
  - Actual start and end = the planned times. Keep within 15 minutes, or a timing reason is required (`api/src/scheduled-jobs-housekeeping/scheduled-jobs-housekeeping.service.ts:1227-1271`).
  - Click Save (`:1179`). This calls `PATCH /scheduled-jobs-housekeeping/jobs/:id/complete`.
- **Carer-app only (GPS / NFC evidence): not possible in the admin UI.** API sequence, using a carer JWT; an office JWT is rejected (`api/src/employee-app/guards/employee-app-auth.guard.ts:11-13`):
  1. `POST /employee-app/auth/login` `{email,password}`, then use `data.accessToken`.
  2. `GET /employee-app/schedule`, then `GET /employee-app/visits/:jobId/details`.
  3. `POST /employee-app/visits/:jobId/check-in` `{"method":"GPS","latitude":51.48,"longitude":0.0,"accuracyMeters":10,"isMockedLocation":false,"identityConfirmed":true,"deviceRecordedAt":"<ISO>","idempotencyKey":"ci-1","timingStatus":"on_time"}`
  4. `GET .../tasks`, then `PUT .../tasks/:assignmentId` `{"outcome":"COMPLETED","deviceRecordedAt":"<ISO>","idempotencyKey":"t-1"}`
  5. `POST .../complete` `{"visitOutcome":"fully_delivered","leavingSafeChecks":{"requiredTasksComplete":true,"medicationRecorded":true,"personSafeComfortable":true,"homeSecure":true},"actualEndDateTime":"<ISO>","deviceRecordedAt":"<ISO>","idempotencyKey":"co-1"}`
  - Writes are refused for visits on a future day (`api/src/employee-app/guards/employee-app-future-visit-read-only.guard.ts:40-61`).

**12. Call monitoring**
- On `/ecm/live` (`adm/router.tsx:2791-2797`), check the visit shows. Office completion shows "Manual" evidence.
- ECM does not feed billing (JMAP-24).

**13. Reconciliation**
- Go to `/billing/visit-reconciliation` (`adm/router.tsx:2699-2715`).
- With P4 and P5 done, the row should be **APPROVED_FOR_BOTH** automatically (`api/src/billing/visit-reconciliations.service.ts:4464-4465`).
- Otherwise click **Approve — All (pay & bill)**, with manager override if a blocking exception is shown (`adm/.../BillingVisitReconciliationPanel.tsx:102-106`).

**14. Invoice**
- Go to `/billing/invoice-runs` (`adm/router.tsx:2753`) and click **New invoice run**. Choose Weekly, with a **7-day** period that covers the visit date. A 6–8 day period selects only WEEKLY-billed service users, which is the default (`api/src/billing/invoice-runs.service.ts:83-101`).
- Then **Calculate** → **Approve** → **Lock** (`adm/.../BillingInvoiceRunsPanel.tsx:346-375`).
- Open `/billing/invoice-runs/$invoiceRunId` (`adm/router.tsx:2760`). Expect one line for the service user.

**15. Payroll inputs** (optional)
- `/billing/payroll-runs` (`adm/router.tsx:2717-2722`) picks up APPROVED_FOR_PAY or APPROVED_FOR_BOTH reconciliations.

#### Not doable in the admin UI at all, and the alternative

| Step | Alternative |
|---|---|
| GPS / NFC check-in and carer welfare answers | Carer app only. Use the employee-app API above. The office alternative gives MANUAL_OFFICE evidence. |
| Reading a referral email without an AI key | None. Use manual entry. |
| Setting a carer portal password | Reset-password email flow only. |
| Admin-triggered rolling-rota run | `POST /system-jobs/:name/run` (`api/src/jobs/system-jobs.controller.ts:72`; also `/system-jobs` UI at `adm/router.tsx:2395`). |
| Bulk completion of many visits | `/scripts/visit-completion` (`adm/router.tsx:2918`; no route guard, see JMAP-33). |

---

### Stage-by-stage map

**1. Referral via mailbox**
- **Admin UI:** `/crm/referral-inbox`, `ReferralInboxPage.tsx` (`adm/router.tsx:3141`).
- **API endpoints:**
  - `referral-mailbox.controller.ts`: list `:195`, emails `:328`, check `:307`, test-email `:314`, enquiry `:370`, dismiss `:382`, reply `:180`.
  - Public inbound `POST referral-mailbox/inbound/:mailboxId/:token` (`:431-435`).
- **Models written:** `ReferralEmail`, attachments on **local disk** (`referral-mailbox.service.ts:56`, `:857-874`), `EnquiryEvent`, `Enquiry`, `EnquiryQuotation*`.
- **States and enforcement:** `ReferralEmailStatus` RECEIVED / READ / FAILED / NOT_A_REFERRAL / ENQUIRY_CREATED / DISMISSED / FOLLOW_UP (`schema:18624`). Enforced by service checks only.
- **What moves it on:**
  - Cron `*/2` `referral-mailbox-check` (`referral-mailbox.service.ts:632-651`) → screen (`:934`) → AI extract (`:1031`) → automation (`referral-automation.service.ts:315`).
  - Automation auto-creates the enquiry (`:521-554`), an **auto-approved** quote (`:582-600`, `:141`) and an **auto-reply** (`:686-698`). All three are on by default (`schema:18716-18728`).
- **Permissions:** `crm.read` / `crm.manage`.
- **Audit:** enquiry create is audited through `crm.create`. Email status changes and replies are **not audited** (JMAP-31).

**1. Manual referral**
- **Admin UI:** `/crm/new`, `EnquiryForm.tsx`.
- **API:** `POST /crm/enquiries` (`crm.controller.ts:97`); duplicates `GET :83`.
- **Models:** `Enquiry`, `EnquiryEvent`, `EnquiryNumberSequence` (`crm.service.ts:527-604`).
- **States:** `EnquiryStage` NEW..LOST. `canMove` allows any move (`api/src/crm/crm-workflow.util.ts:17-24`).
- **Required fields:** API needs only first and last name plus a branch (`crm.service.ts:525`). The UI also requires hours and the referring organisation.
- **Permissions:** `crm.manage`.
- **Audit:** `ENQUIRY_CREATED` (`crm.service.ts:588`).

**2. Enquiry and "qualification"**
- **Admin UI:** `/crm/$id` (`EnquiryDetailPage.tsx`).
- **API:** move `:120`, notes `:172`, initial-assessment `:144`, pre-admission `:154`, activate-service-user `:163`, link-service-user `:132`.
- **Models:** `Enquiry`; optionally `ServiceUser` (PRE_ADMISSION) plus `InitialAssessmentSubmission`.
- **States:** there is **no qualification state**. Stages are free-moving, and WON needs nothing (`crm-workflow.util.ts:17-24`).
- **Required fields:** a LOST reason only (`crm.service.ts:758-765`).
- **What moves it on:** manual. `nextFollowUpAt` is stored but no job reads it (JMAP-14).
- **Permissions:** `crm.manage`.
- **Audit:** move, link, activate (`crm.service.ts:782`, `:836`, `:1022-1080`).

**3. Quote (versions)**
- **Admin UI:** `/crm/$id/quotes/...` (`QuotationEditorPage.tsx`).
- **API:** `quotations.controller.ts`: create, submit, approve `:178`, send, responses, revise, compare, pdf.
- **Models:** `EnquiryQuotation`, `EnquiryQuotationVersion` (`schema:17404`), communications.
- **States:**
  - `QUOTE_TRANSITIONS` (`quote-workflow.util.ts:4-34`), enforced in the service (`quotations.service.ts:1413-1431`). DRAFT→APPROVED is allowed directly.
  - Expiry is applied **lazily on read** (`:698-720`).
- **Required fields:** issue checks for branch, visits, valid-until and pricing (`:1434-1470`).
- **Permissions:** `crm.manage` covers everything, approve included.
- **Audit:** status changes audited through `statusChange`.

**4. Conversion**
- **Admin UI:** three paths:
  - `/crm/.../service-user` (`QuoteServiceUserPage`);
  - "Mark as won" (`MarkWonDialog.tsx:45`);
  - `/service-users/add` with `enquiryId` (`AddServiceUserPage.tsx:850-858`).
- **API:**
  - `POST .../versions/:v/service-user` (`quotations.controller.ts:440`) → `crm.activateServiceUser` (`crm.service.ts:965`) + `convertToCarePackage` (`quotations.service.ts:2982`);
  - `POST /crm/enquiries/:id/activate-service-user` (`crm.controller.ts:163`);
  - `POST /service-users` + `link-service-user`.
- **Models:** `ServiceUser`, `ServiceUserAssignment`, `ServiceUserAddress`, `ServiceUserContact`, `ServiceUserVisitPlan` (DRAFT), `Enquiry.convertedServiceUserId`.
- **States:** service-user status lookup ACTIVE / PRE_ADMISSION. The quote must be ACCEPTED on path 1 only.
- **Required fields:** path 1 needs a branch only. Path 3 needs status, title, gender, DOB and branch (`api/src/service-users/dto/create-service-user.dto.ts:36-154`).
- **What moves it on:** manual. The plan is created without any assessment.
- **Permissions:** `crm.manage` + `service_users.create`.
- **Audit:** `SERVICE_USER_CREATED`, `ENQUIRY_CONVERTED`, `ENQUIRY_QUOTE_CONVERTED`.

**5. Initial assessment**
- **Admin UI:** `/service-users/$id/initial-assessment`; legacy `/service-users/initial-assessment-checklist` (`adm/router.tsx:1147-1165`); review queue `/initial-assessments/review-queue`.
- **API:** `initial-assessments.controller.ts:117-317`; legacy `api/src/service-user-initial-assessment` (`:81-100`); forms `api/src/service-user-assessments`.
- **Models:** `InitialAssessmentSubmission` (`:4285`), `ServiceUserInitialAssessment` (`:6424`), `ServiceUserAssessmentCompletion` (`:4557`).
- **States:** DRAFT→IN_PROGRESS→SUBMITTED→REVIEWED / ARCHIVED, enforced in the service (`initial-assessment-status-transition.util.ts:11-42`).
- **Required fields:** submit validation, with `skipIncompleteValidation` (`initial-assessments.service.ts:1370-1399`).
- **What moves it on:** a review with `approvedForCareStart` auto-creates a DRAFT visit plan (`:1663`, `:2025-2044`).
- **Notifications:** submit and review (`initial-assessment-notification.hook.ts:48-163`).
- **Permissions:** `service_users.initial_assessment.*`.
- **Audit:** audited.

**6. Care plan**
- **Admin UI:** `/service-users/$id/care-plan[/forms/$formId]`; `/care-plans/reviews`.
- **API:** `service-user-care-plans.controller.ts:233-351`.
- **Models:** `ServiceUserCarePlanInstance` / `Draft` / `PublishedVersion` (`:4603`, `:4786`, `:4810`).
- **States:** approval is enforced **only if** `carePlanApprovalRequired`, which defaults to false (`service-user-care-plans.service.ts:321-326`, `:779-783`).
- **Required fields:** blocking gaps are client-supplied (`:351`, `:785`).
- **Notifications:** carers are notified on publish. **Approvers get no notification** on submit (`:433-469`).
- **Permissions:** publish needs only `service_users.update` (`controller.ts:349`).
- **Audit:** the publish audit is outside the transaction (`:920`).

**7. Tasks planner and visit plan**
- **Admin UI:** `/service-users/$id/tasks-planner`, `/service-users/$id/visit-plan`.
- **API:** visit-plans controller `:99-289`; visit-tasks controller `:21-40`.
- **Models:** `ServiceUserVisitPlan` (`:6121`), slots, carer assignments, `ServiceUserVisitTaskAssignment` (`:6363`).
- **States:** DRAFT / ACTIVE / SUSPENDED / ENDED, with service guards (`service.ts:2540`, `:2665`, `:2854`, `:3092`).
- **Required fields:** weekly hours must match the service user's hours (`:1584-1589`); at least one enabled slot to activate.
- **What moves it on:** manual activate and generate; the rolling-rota cron.
- **Permissions:** `visit_plan.*`, `scheduling.generate_from_visit_plan`.
- **Audit:** plan create / activate / generate (`:1634`, `:2612`, `:3691`). Task changes are **not audited** (`service-user-visit-tasks.service.ts:225`).

**8. Scheduling**
- **Admin UI:** `/scheduling/schedule-jobs`, `/scheduling/bulk-generate-rota`, `/scheduling/build`, `/scheduling/templates` (placeholder).
- **API:** `generateSchedule` (`service.ts:3069`), bulk (`visit-plan-bulk-schedule.controller.ts:33`), `schedules/build` (`schedules.controller.ts:60`).
- **Models:** `ScheduleBatch`, `ScheduledJob` (`:8167`), `ScheduledVisit` (`:8338`), `JobAllocation` (`:8524`).
- **States:** job status is derived (`api/src/scheduling/scheduling-job-status.util.ts:5-39`). `PATCH .../status` is **unguarded** (`scheduled-jobs.service.ts:456-492`).
- **What moves it on:** cron `rolling-rota` (`visit-plan-rolling-rota.job.ts:75`) and manual buttons.
- **Notifications:** FCM push for new jobs (`service.ts:3716-3718`).
- **Audit:** one summary per generate run.

**9. Allocation**
- **Admin UI:** Schedule Jobs allocate dialog; visit hub.
- **API:** `scheduled-job-allocations.controller.ts:32-110`.
- **Models:** `JobAllocation`.
- **States:** PENDING_CONFIRMATION→CONFIRMED (`job-allocations.service.ts:1350`).
- **Checks:** `runAllChecks` (`allocation-checks.service.ts:130-681`). These are **skipped by generate** (`service.ts:3628-3642`).
- **Notifications:** VISIT_ASSIGN push, sent before commit (`job-allocations.service.ts:934-952`).
- **Audit:** manual paths audited (`:883-922`). Generate and sync paths are not.

**10. Visit delivery**
- **Where:** carer app; admin "Record visit".
- **API:** `employee-app-visits.controller.ts:142-533`; housekeeping complete `scheduled-jobs-housekeeping.controller.ts:189`.
- **Models:** `ScheduledVisit`, `JobAllocation`, `VisitAttendanceEvent` (`:8633`), `ScheduledVisitTaskCompletion`, `MedicationAdministrationEvent`.
- **States:** check-in refuses closed visits (`employee-app-visits.service.ts:1344-1371`). Admin complete can set any status (`housekeeping.service.ts:1018-1053`).
- **What moves it on:** carer action → `ensureForCompletedJobSafe` (`:1514`).
- **Notifications:** pushes and late alerts.
- **Audit:** `SCHEDULED_JOB_COMPLETED`. **No AuditLog for check-in.**

**11. Call monitoring (ECM)**
- **Admin UI:** `/ecm/live`, `/ecm/reports`.
- **API:** `ecm-visits.controller.ts:168-455`.
- **Models:** `EcmVisitEvaluation` (derived cache), exceptions.
- **States:** never changes visit status (`docs/VISIT_ECM.md:100`).
- **What moves it on:** crons `*/5` missed, `*/15` missing checkout, `*/5` late alert.
- **Notifications:** in-app to office.
- **Audit:** `EcmAuditService`.

**12. Payroll inputs**
- **Admin UI:** `/employee/timesheets` (ECM table), `/billing/payroll-runs`.
- **API:** `api/src/billing/payroll-runs.controller.ts:21-176`.
- **Models:** `VisitReconciliation`, `PayrollRunLine` (`claimKey @unique`).
- **States:** maker-checker on approve (`payroll-runs.service.ts:2383`).
- **Audit:** `auditRun`.

**13. Billing**
- **Admin UI:** `/billing/visit-reconciliation`, `/billing/invoice-runs`.
- **API:** `visit-reconciliations.controller.ts:195`; `invoice-runs.controller.ts:131-167`.
- **Models:** `VisitReconciliation` (unique visit + allocation, `:10621`), `InvoiceRun`, lines (`:11382`).
- **States:**
  - A reconciliation auto-approves when it has no exceptions.
  - The invoice `CALCULATING` state has **no recovery** (`invoice-runs.service.ts:2215-2218`, `:63-67`).
  - Approve accepts EXCEPTION_FOUND (`:2555-2557`).
- **What moves it on:** manual run buttons. `EmployeePayoutAutoJob` is monthly.
- **Audit:** `InvoiceRunAuditEvent`.

**14. Service-user record**
- **Admin UI:** `/service-users/$id?tab=` (`adm/features/service-users/service-user-profile-tabs.ts:55-78`); documents, alerts and medication sub-routes (`adm/router.tsx:1234-1488`).
- **API:** `service-users`, `service-user-contacts`, `service-user-funding`, `service-user-documents`, `medications` controllers.
- **States:** the status lookup is not wired to any downstream gate (JMAP-20).

**Background jobs in the journey** (all via `JobRunner`: `JobRun @@unique(jobName, periodKey)`, heartbeat, no auto-retry, failures recorded but not alerted; `api/src/jobs/job-runner.service.ts:157-316`)

| Job | Schedule | Where |
|---|---|---|
| `referral-mailbox-check` | `*/2` | `referral-mailbox.service.ts:632` |
| `rolling-rota` | hourly, gated to the configured hour | `visit-plan-rolling-rota.job.ts:75` |
| `visit-plan-scheduled-end` | 00:30 | `visit-plan-scheduled-end.job.ts:19` |
| `over-care-review` | | |
| `assessment-review-reminders` | `25 * * * *` | `service-user-assessments/assessment-review-reminders.job.ts:24` |
| `care-plan-review-reminders` | 06:00 | `service-user-care-plans/care-plan-review-reminders.job.ts:17` |
| `late-visit-alert` | `*/5` | |
| `visit-start-reminder` | `*/2` | |
| `ecm-missed-visit` | `*/5` | |
| `ecm-missing-checkout` | `*/15` | |
| `employee-payout-auto` | hourly | |

With `CRON_MODE=external`, all in-process handlers are no-ops (`job-runner.service.ts:534-558`).

---

### Items

#### JMAP-01 — Enforce a server-side care-start gate before plan activation and visit generation
- **Severity:** Critical
- **Journey stage:** cross-stage
- **Where:** `careflow-api/src/service-user-visit-plans/service-user-visit-plans.service.ts:2532-2560`, `:3069-3092`, `careflow-api/src/service-user-visit-plans/visit-plan-rolling-rota.job.ts:131-147`, `careflow-api/src/initial-assessments/initial-assessment-care-activation.util.ts:35-46`, `careflow-api/src/initial-assessments/initial-assessments.service.ts:2392`, `careflow-api/src/crm/quotations/quotations.service.ts:3100`, `careflow-admin/src/features/service-users/visit-plan/ServiceUserVisitPlanTab.tsx:1514-1526`
- **Current behaviour:**
  - Activation checks only the plan status (DRAFT or SUSPENDED) and that at least one slot is enabled (`:2540-2546`). It reads nothing about assessment, care plan, risk assessment, funding or consent.
  - `generateSchedule` checks only that the plan is ACTIVE (`:3092`).
  - The quote conversion creates a DRAFT plan before any assessment exists (`quotations.service.ts:3100`).
  - The hourly rolling rota then generates visits for every ACTIVE plan that passes `assessVisitPlanReadiness`. That check looks only at slot times, days and carers (`visit-plan-readiness.util.ts:94-112`).
  - `evaluateCareActivation` already computes blockers such as "Assessment must be manager-reviewed before care package activation" and `careActivationBlocked`, but only the assessment summary uses it.
  - The admin "Activate authorised package" button is disabled only while a publish is in progress.
  - Making the person an active service user (`crm.service.ts:965-1085`) ignores the status of the pre-admission assessment.
  - I verified the activate and generate code myself.
- **Root cause:** each module owns its own status. There is no service-user "care episode" aggregate or readiness service that other modules must consult. The readiness logic was built as display-only UI support.
- **Why it matters:**
  - Carers can be sent to a person whose needs, risks (moving and handling, medication, key safe) and consent were never assessed or approved.
  - That breaches CQC Regulation 9 (person-centred care) and Regulation 12 (safe care: assessing risks), and can directly cause harm.
  - An inspector will ask for evidence that care cannot start without an approved assessment and care plan.
- **Enterprise fix:**
  - Add a `CareReadinessService` in its own module. Its inputs:
    - latest IA status = REVIEWED with `approvedForCareStart`, and not `careActivationBlocked`;
    - a published, ACTIVE care plan for every required form (`CarePlanRequiredAssessment`, `schema:9592`);
    - risk assessments completed for flagged risks;
    - active funding with billing readiness;
    - a service start date;
    - service-user status ACTIVE.
  - Return typed blockers, each with a code and an optional manager-override permission (`care_start.override`) that requires a reason and is audited.
  - Call it from `activate`, `generateSchedule`, `bulkGenerate`, rolling rota, `recordCalendarOutcome`, extra and special visits, and manual `ScheduledJobsService.create`.
  - Persist the readiness snapshot on activation (`VisitPlanStatusEvent`).
  - The UI renders the same blocker list and disables actions.
  - Add an emergency or hospital-discharge pathway: a time-boxed override with a mandatory reassessment due within 72 hours, tracked by a job.
- **Acceptance criteria:**
  - [ ] `POST .../visit-plans/:id/activate` returns 409 with blocker codes when the assessment is not REVIEWED / approved for care start, or no care plan is published.
  - [ ] Rolling rota and bulk generate skip blocked plans and report them in the `JobRun` summary.
  - [ ] An override requires `care_start.override` and a reason, and writes an `AuditLog` row with the blockers it overrode.
  - [ ] An e2e test: conversion → activate with no assessment fails; after IA review and care plan publish it succeeds.
- **Related:** JMAP-03, JMAP-17, JMAP-02, JMAP-20
- **Verified:** code-read + traced
- **Status on batch 4 code (merge e97220b8, 7 Dec 2026):** **Partly fixed** (RP-12) — Server-side gate is enforced on person activation, conversion, package activation, rota generation and scheduled-job create; overrides need `service_users.care_start.override`, a 20-character reason, and are audited. Still failing the JMAP-01 criterion "409 when … no care plan is published": the care plan gate defaults to WARN, so my package was activated and rostered with "No published care plan" (the override covered only ASSESSMENT and FUNDING). ON_HOLD / PENDING are still rostered (RP-12 "Left"). Repro steps: `coordination/jry-batch4-reverify.md`.

#### JMAP-02 — Run full allocation compliance on visit-plan generation and carer sync
- **Severity:** Critical
- **Journey stage:** allocation
- **Where:** `careflow-api/src/service-user-visit-plans/service-user-visit-plans.service.ts:3625-3642`, `careflow-api/src/service-user-visit-plans/visit-plan-slot-carer-sync.util.ts:340-435`, `:510-707`, `careflow-api/src/job-allocations/allocation-checks.service.ts:130-681`, `careflow-api/src/special-visits/special-visits.service.ts:86-235`
- **Current behaviour:**
  - Carers on a plan slot are written as `AllocationStatus.CONFIRMED` with `requiresConfirmation: false` (verified at `:3628-3642`).
  - The sync path filters only on:
    - working pattern;
    - rota overlap;
    - DONT_ALLOW rules (leave, holiday, travel, medication, skills);
    - hours holds.
  - It does not run any of these checks:
    - compliance and mandatory training (`AllocationComplianceService`, used only by `suggestCarers` at `:761`);
    - HR deployment status (Red / leaver);
    - blocked-carer lists;
    - gender preference;
    - employee active / inactive.
  - Slot carer assignment in `create` and `update` is not validated either (`:1569-1840`).
  - Special visits check only that the employee is not deleted and the hours (`special-visits.service.ts:92-147`).
  - `api/src/employee-certifications` is not referenced by any allocation code.
- **Root cause:** allocation rules live in `AllocationChecksService`, behind the manual allocate endpoint. They are not a domain service that every write to `JobAllocation` must go through. Generation writes `JobAllocation` rows directly.
- **Why it matters:**
  - A carer without valid DBS, medication or moving-and-handling training, a leaver, or a carer the service user has blocked can be confirmed onto a visit and sent push notifications.
  - That breaches Regulation 18 (staffing) and Regulation 19 (fit and proper persons).
  - Manual allocation looks compliant, so the gap is invisible to reviewers.
- **Enterprise fix:**
  - Make `AllocationPolicyService.evaluate(employee, job, context)` the only way to create or modify a `JobAllocation`. Use a repository wrapper, and add lint or arch tests that forbid `tx.jobAllocation.create` outside it.
  - Generate and sync call it in batch mode. Hard blocks leave the slot unallocated with a NEEDS_ATTENTION reason recorded on the job. Warnings create PENDING_CONFIRMATION.
  - Validate slot assignments when the plan is saved, and show the results in the UI.
  - Bring `employee-certifications` under the compliance requirements, or retire it.
  - Add a nightly job that re-checks future allocations against compliance expiry.
- **Acceptance criteria:**
  - [ ] Generating with a slot carer whose blocking compliance requirement has expired creates the job UNALLOCATED / NEEDS_ATTENTION, with a reason and no CONFIRMED allocation.
  - [ ] A carer on the service user's blocked list is never allocated by generate or sync.
  - [ ] A test fails if any module other than the policy service writes `jobAllocation.create` or `createMany`.
- **Related:** JMAP-21, JMAP-22
- **Verified:** code-read + traced
- **Status on batch 4 code (merge e97220b8, 7 Dec 2026):** **Still open** (code read, as originally) — Generation still writes `jobAllocation.create` with `status CONFIRMED, requiresConfirmation false, fromVisitPlan true` (`service-user-visit-plans.service.ts:3796-3809`) without `AllocationComplianceService`; compliance is evaluated only in `suggestCarers` (`:765`). `visit-plan-slot-carer-sync.util.ts` unchanged in batch 4. Repro steps: `coordination/jry-batch4-reverify.md`.

#### JMAP-03 — Make care-plan approval mandatory and server-validated before publish
- **Severity:** High
- **Journey stage:** care plan
- **Where:** `careflow-api/prisma/schema.prisma:1074`, `careflow-api/src/service-user-care-plans/service-user-care-plans.service.ts:321-326`, `:779-790`, `:351`, `:920`, `careflow-api/src/service-user-care-plans/service-user-care-plans.controller.ts:349-351`, `careflow-api/src/service-user-care-plans/compose/compose-ia-eligibility.util.ts:14-18`
- **Current behaviour:**
  - `carePlanApprovalRequired Boolean @default(false)`. When it is false, publish skips the approval transition (verified at `:779-783`).
  - Publish needs only `service_users.update`.
  - Blocking gaps are counted from `draft.gapsJson`, which the client sends (`dto.gaps`). A client that omits gaps skips the acknowledgement (inferred).
  - Compose prefills from IN_PROGRESS assessments.
  - The publish audit is written after the transaction.
  - Submit-for-approval notifies no approver. There is no queue for PENDING_APPROVAL drafts.
- **Root cause:** approval was added as an optional overlay on the original publish flow. Gap detection is computed in the browser and trusted by the server.
- **Why it matters:**
  - Care plans reach carers without clinical sign-off.
  - Segregation of duties (`approveDraft` blocks self-approval, `:485-487`) is bypassed whenever the flag is off.
- **Enterprise fix:**
  - Make approval mandatory (remove the flag, or default it to true and permit per-form exemptions only with audit).
  - Compute gaps on the server from the form schema and the compose context.
  - Require `service_users.care_plan.publish`, separate from update.
  - Move the audit into the transaction.
  - Add a PENDING_APPROVAL queue with SLA and notifications.
  - Block publish when the source assessment is not REVIEWED.
- **Acceptance criteria:**
  - [ ] Publishing a DRAFT (unapproved) draft returns 400 regardless of settings.
  - [ ] Gaps are recomputed on the server; a request without `gaps` still requires acknowledgement when blocking gaps exist.
  - [ ] Submitting for approval creates notifications for holders of `care_plan.approve` in the branch.
- **Related:** JMAP-01, JMAP-15
- **Verified:** code-read + traced

#### JMAP-04 — Collapse the three conversion paths into one governed service-user admission
- **Severity:** High
- **Journey stage:** conversion
- **Where:** `careflow-api/src/crm/crm.controller.ts:163-170`, `careflow-api/src/crm/crm.service.ts:965-1105`, `careflow-api/src/crm/crm-workflow.util.ts:17-24`, `careflow-api/src/crm/quotations/quotations.service.ts:2925-2971`, `careflow-admin/src/features/crm/components/MarkWonDialog.tsx:38-49`, `:105-115`, `careflow-admin/src/features/service-users/pages/AddServiceUserPage.tsx:360-379`, `:850-858`
- **Current behaviour:** there are three ways to turn an enquiry into a service user, with different rules:
  1. **Quote path.** The quote must be ACCEPTED. The person becomes an ACTIVE service user with only a branch required; title, gender and NHS number are just listed as "Missing".
  2. **"Mark as won → Yes, create service user".** Calls `POST /crm/enquiries/:id/activate-service-user` and creates an **ACTIVE** service user with **no quote, no acceptance and no assessment** (`crm.service.ts:1087-1105`).
  3. **`/service-users/add?enquiryId=`.** Any status the user picks, and requires title, gender, DOB and status. It then links the service user and marks the enquiry WON (`linkServiceUser`, `crm.service.ts:803-854`).
- **Also:**
  - `move` allows WON from any stage with no service user, and reopening a WON enquiry while its service user stays ACTIVE (`crm-workflow.util.ts:17-24`).
  - `Enquiry.convertedServiceUserId` is not unique (`schema:17134+60`), so two enquiries can claim one service user.
- **Root cause:** there is no single "admission" use case. Conversion is spread across CRM, quotations and the service-users module, each with its own validation, and the UI exposes all of them.
- **Why it matters:**
  - Commercial governance (quote approval, price agreed, signed agreement) and clinical pre-admission can be bypassed with one click.
  - Data quality differs by path: the quote path yields service users missing mandatory demographics used later by eMAR, invoices and statutory returns.
  - Reports of conversion rate and win reasons are unreliable.
- **Enterprise fix:**
  - Introduce an `AdmissionService.admit(enquiryId, {quoteVersionId?, overrideReason?})`. It:
    - requires an accepted quote, or an audited override permission `crm.admit_without_quote`;
    - requires a minimum demographic set enforced by one DTO;
    - is idempotent per enquiry (see JMAP-05);
    - optionally creates the draft package.
  - `move(WON)` delegates to it.
  - `/service-users/add` becomes "admit without enquiry", which creates an enquiry record retrospectively so every service user has an intake trail.
  - Add a unique partial index on `Enquiry.convertedServiceUserId`.
  - Forbid reopening a WON enquiry with an ACTIVE service user unless the user discharges or unlinks.
- **Acceptance criteria:**
  - [ ] `POST /crm/enquiries/:id/activate-service-user` without an accepted quote returns 409 unless the caller has the override permission and gives a reason (audited).
  - [ ] All three UI entry points call the same endpoint and enforce the same required fields.
  - [ ] Moving an enquiry to WON without a service user is rejected.
- **Related:** JMAP-05, JMAP-07, JMAP-09, JMAP-16
- **Verified:** code-read + traced

#### JMAP-05 — Make enquiry creation and service-user conversion idempotent under concurrency
- **Severity:** High
- **Journey stage:** conversion
- **Where:** `careflow-api/src/crm/crm.service.ts:205-209`, `:972-1012`, `:1148-1160`, `careflow-api/src/referral-mailbox/referral-mailbox.service.ts:1296-1310`, `careflow-api/src/referral-mailbox/referral-automation.service.ts:291-304`, `:518-555`
- **Current behaviour:**
  - `activateServiceUser` and `linkPreAdmissionServiceUser` read the enquiry with a plain `findFirst` (`getInScope`, `:205-209`) inside a READ COMMITTED transaction, test `convertedServiceUserId`, then create a service user. There is no row lock, conditional update or unique constraint.
  - So two concurrent "Create service user" or "Start assessment" requests (double-click, two tabs, retry after timeout) can each create a service user. The second overwrites `convertedServiceUserId`, leaving an orphan ACTIVE service user (inferred from code).
  - Referral `createEnquiry` does the same check-then-create on `row.enquiryId` (`:1299-1309`).
  - The automation's auto-create runs from the 2-minute check, "Read again" and boot recovery (`:977-1012`). It is only deduplicated by an **in-memory** `Set` (`referral-automation.service.ts:298`, `:313`), which does not hold across API instances.
  - The manual "Create enquiry" and the automation can therefore race and create two enquiries for one email.
  - The UI only disables buttons while a request is pending (`careflow-admin/src/features/crm/pages/ReferralInboxPage.tsx:447`).
  - `convertToCarePackage` does claim correctly (`quotations.service.ts:3016-3023`). That shows the intended pattern, applied in one place only.
- **Root cause:** there is no idempotency convention (idempotency key or conditional claim) for side-effecting commands, and in-process state is used as a lock.
- **Why it matters:** duplicate service users split records: care notes, medication and billing land on different IDs. Duplicate enquiries skew the pipeline and can produce two replies or quotes to the referrer.
- **Enterprise fix:**
  - Use `SELECT ... FOR UPDATE` on the enquiry, or a conditional `updateMany({where:{id, convertedServiceUserId:null}})` claim, before creating the service user.
  - Add a unique partial index on `Enquiry.convertedServiceUserId`.
  - Use a conditional claim on `ReferralEmail.enquiryId` (`updateMany where enquiryId null`) before `crm.create`, inside one transaction (pass `tx` to `crm.create`).
  - Replace the `running` Set with a DB claim column (`processingUntil`) like `checkLockedUntil`.
  - Accept an `Idempotency-Key` header on conversion endpoints.
- **Acceptance criteria:**
  - [ ] Ten parallel `POST .../service-user` calls for one version produce exactly one service user and nine responses with the same id.
  - [ ] Parallel manual and automatic enquiry creation for one email produces one enquiry.
  - [ ] Two API instances processing the same email do not create two enquiries (integration test with two app instances).
- **Related:** JMAP-04, JMAP-06, JMAP-10
- **Verified:** code-read + traced (race inferred from absence of locks)

#### JMAP-06 — Make quote conversion atomic and fix the stuck-claim dead end
- **Severity:** High
- **Journey stage:** conversion
- **Where:** `careflow-api/src/crm/quotations/quotations.service.ts:2938-2971`, `:3016-3023`, `:3100-3160`
- **Current behaviour:** `createServiceUserFromQuote` runs as three separate units:
  1. `crm.activateServiceUser` (its own transaction);
  2. `convertToCarePackage`, which claims the version (`convertedAt`), calls `visitPlans.create` in its own transaction, then
  3. a **third** transaction that links the plan to the version and sets `convertedVisitPlanId`.
- **Failure handling:**
  - The rollback (`:3115-3120`) only runs if `visitPlans.create` throws.
  - If step 3 fails, the plan exists with no source link, and the version stays `convertedAt != null, convertedVisitPlanId = null`.
  - Every later attempt then fails at the claim with "The care package is already being created — reload in a moment" (`:3020-3023`). This is a **permanent dead end**, and no UI path clears it.
  - Care-package failures are swallowed into `carePackage.error` while the service user stays created (`:2950-2966`).
  - Weekly hours are derived from the patterns and must match the service user's hours (`service-user-visit-plans.service.ts:1584-1589`), so a mismatch is a common soft failure.
- **Root cause:** cross-module writes do not share a transaction (services take no `tx` parameter), and claim state has no expiry.
- **Why it matters:** staff end up with half-converted records and must create plans by hand (retyping the visit pattern) or ask engineering to clear the DB.
- **Enterprise fix:**
  - Let `VisitPlansService.create` accept `tx`, and run claim, create and link in one transaction.
  - Alternatively, use an outbox / saga with compensations and a claim timeout (`convertingUntil`).
  - Return a typed partial-success response and show a "Retry care package" action.
  - Add a repair job that clears claims older than N minutes with no plan.
- **Acceptance criteria:**
  - [ ] When the link step fails (fault injection), no plan exists and the version is claimable again.
  - [ ] A claim older than 5 minutes with no `convertedVisitPlanId` is released automatically.
- **Related:** JMAP-05, JMAP-08
- **Verified:** code-read + traced

#### JMAP-07 — Move manual service-user admission orchestration from the browser to one API command
- **Severity:** High
- **Journey stage:** conversion
- **Where:** `careflow-admin/src/features/service-users/pages/AddServiceUserPage.tsx:721-873`, `careflow-api/src/service-users/service-users.service.ts:692-790`
- **Current behaviour:** the page fires up to nine sequential API calls:
  1. create the service user;
  2. address;
  3. dom-care carer preferences (`:768-771`);
  4. photo;
  5. portal account;
  6. referral (`:791-799`);
  7. charge card;
  8. funding (`:800-850`);
  9. enquiry link (`:852-858`).
- Each failure after the first only shows a toast, e.g. "Service user created, but the charge rates could not be saved". The service user is left partly configured. Blocked carers may be missing, which is a safeguarding preference. The enquiry may stay unlinked, so it shows open in the CRM.
- **Root cause:** the API exposes only fine-grained resources, with no aggregate "admit" command, so business transactions are composed in the client.
- **Why it matters:**
  - Partial admissions are silent data-quality failures.
  - A missing blocked-carer list can lead to a prohibited carer being sent (generate does not check blocked lists; JMAP-02).
  - Funding gaps surface only at invoicing.
- **Enterprise fix:**
  - Add `POST /service-users/admissions`, taking the full aggregate payload, in a single transaction (photo upload as a follow-up with a pre-signed URL).
  - Validate everything on the server, and make it idempotent by client key.
  - Refactor the page to one call.
- **Acceptance criteria:**
  - [ ] A failure in the funding portion rolls back the service user (integration test).
  - [ ] The network tab shows one mutating request for a full admission.
- **Related:** JMAP-04, JMAP-08
- **Verified:** code-read

#### JMAP-08 — Carry quote funding, rates and activities into the service-user record
- **Severity:** High
- **Journey stage:** conversion
- **Where:** `careflow-api/src/crm/quotations/quotations.service.ts:2982-3110` (no `serviceUserFunding` or `chargeCard` writes anywhere in the file; confirmed by grep), `:3046-3051`, `careflow-api/src/billing/visit-reconciliation.util.ts:262-296`, `careflow-api/src/billing/funding-contract.util.ts:48-79`
- **Current behaviour:**
  - Conversion copies name, DOB, branch, funding type, address and one contact (`crm.service.ts:856-963`), plus slots from the patterns.
  - Funding lines, funders, confirmed funder shares (`POST .../fundings/:f/confirm`), the agreed hourly rate and extras are **not** copied to `ServiceUserFunding` or a charge card.
  - Quote "activities" become free text in slot notes (`:3046-3051`), not `ServiceUserVisitTaskAssignment`.
  - Staff retype funding on the Funding tab and tasks in the Tasks planner.
  - If they forget, every visit gets `FUNDING_SETUP_INCOMPLETE` or `CHARGE_CARD_MISSING` and is held out of invoicing until someone notices.
  - The invoiced rate can differ from the price the client accepted, because the card resolves by priority (contract > service user > funder > org default) and ignores the quote.
- **Root cause:** the quote is modelled as a CRM document, not as the commercial contract that seeds billing. No mapping exists between the `EnquiryQuotation` funding model and `ServiceUserFunding` / `ChargeCard`.
- **Why it matters:**
  - Clients can be billed at a rate other than the one agreed. That is a consumer-law and CQC Regulation 19-ish transparency risk, and money goes wrong.
  - Re-keying is error-prone.
- **Enterprise fix:**
  - On conversion, create `ServiceUserFunding` rows per quote funding line (status PENDING until the funder confirms), and a `FUNDING_CONTRACT`-level charge card snapshotting the accepted rates, linked to `sourceQuotationVersionId`.
  - Map activities to task-catalogue entries, with a reconciliation UI for unmatched ones.
  - Show a diff on the service user when the quote is revised.
- **Acceptance criteria:**
  - [ ] After conversion of a private quote at £25/h, the service user has an ACTIVE primary funding line and a charge card at £25/h, and the first reconciliation has no funding exceptions.
  - [ ] Quote activities appear as visit tasks on the matching slot.
- **Related:** JMAP-06, JMAP-25
- **Verified:** code-read + traced

#### JMAP-09 — Retire the parallel referral and quotation models
- **Severity:** Medium
- **Journey stage:** referral
- **Where:** `careflow-api/src/service-user-referrals/service-user-referrals.controller.ts:39-200`, `careflow-api/prisma/schema.prisma:16315-16419` (`ServiceUserReferral`, `ReferralStatus`, `CareQuotation`, `CareQuotationStatus`), `careflow-api/src/crm/crm.service.ts:521`, `careflow-admin/src/features/service-users/referrals/referrals.api.ts:232-274`, `careflow-admin/src/features/crm/components/QuoteSummaryCard.tsx:290`, `careflow-admin/src/features/service-users/pages/AddServiceUserPage.tsx:791-799`
- **Current behaviour:** a referral can live in three places:
  - `ReferralEmail` (mailbox);
  - `Enquiry` with `kind=REFERRAL` (CRM);
  - `ServiceUserReferral` (service-user "Referral & Quotes" tab, and the optional referral section of `/service-users/add`). This one has its own status machine (NEW / UNDER_REVIEW / ASSESSMENT_BOOKED / ...) and its own `CareQuotation` model, with a different pricing util (`referral-workflow.util.ts`).
- The CRM still shows "Review legacy quote".
- None of these models references the others. Re-referral of an existing service user goes to `ServiceUserReferral` and never appears in the CRM pipeline.
- **Root cause:** the CRM was built beside the earlier service-user referral feature, with no migration or deprecation.
- **Why it matters:**
  - Reporting (referral volumes, response times, conversion) is split.
  - Staff do not know which to use.
  - Quotes exist in two incompatible shapes.
- **Enterprise fix:**
  - Make `Enquiry` the single intake record, including re-referrals of existing service users (`Enquiry.serviceUserId` for re-referral).
  - Migrate `ServiceUserReferral` and `CareQuotation` into `Enquiry` / `EnquiryQuotation`, make the old endpoints read-only, then remove them.
  - The service-user tab shows that person's enquiries.
- **Acceptance criteria:**
  - [ ] A data migration moves all `ServiceUserReferral` rows into `Enquiry` with history.
  - [ ] `POST service-users/:id/referrals` and `/quotations` return 410 after migration.
- **Related:** JMAP-04, JMAP-10
- **Verified:** code-read

#### JMAP-10 — Build a real person-matching (dedupe) service across intake and admission
- **Severity:** High
- **Journey stage:** referral
- **Where:** `careflow-api/src/referral-mailbox/referral-automation.service.ts:927-960`, `careflow-api/src/crm/crm.service.ts:447-517`, `careflow-api/src/service-users/service-users.service.ts:692-790`, `careflow-api/prisma/schema.prisma:3566-3610` (`nhsNumber String?` is not unique)
- **Current behaviour:**
  - **Mailbox:** matches on exact case-insensitive first and last name, **and** DOB or postcode (`:933-946`). Limited to `take:10` enquiries and 10 service users with that exact name. NHS number is extracted (`ReferralInboxPage.tsx:156`) but never used for matching.
    - "Jon/John", hyphenated names, typos or a married name defeat it.
    - The DOB comparison on a service user with no DOB fails silently.
    - It matches open enquiries across **all branches**, with no scope (system actor).
  - **CRM `duplicates`:** name+DOB (a null DOB on either side counts as a match) or the last 7 digits of the phone number. It is advisory only; the UI warns and does not block.
  - **`ServiceUsersService.create`:** has no duplicate check at all.
  - `nhsNumber` has no unique constraint.
- **Root cause:** dedupe is reimplemented per entry point with ad-hoc rules, and there is no master person index.
- **Why it matters:**
  - The same person referred twice (hospital and social worker, which is common) gets two enquiries and possibly two service-user records. That splits the medication and care history: a clinical safety risk.
  - It also risks double billing.
- **Enterprise fix:**
  - Add a `PersonMatchService` with weighted deterministic and probabilistic matching: NHS number (validated by Modulus 11), DOB, normalised name (phonetic, e.g. Double Metaphone), postcode, phone.
  - Use it from mailbox, CRM create, admission and service-user create.
  - Above the threshold, a block requires an explicit "not the same person" decision, which is recorded.
  - Add a unique partial index on normalised `nhsNumber` for non-deleted service users.
  - Provide a merge tool for service users and enquiries, with audit.
- **Acceptance criteria:**
  - [ ] Creating a service user with an NHS number already on another active service user returns 409.
  - [ ] A referral for "Jon Smith, DOB X" matches existing service user "John Smith, DOB X" with score ≥ threshold, and staff must resolve it.
  - [ ] A merge moves enquiries, contacts and documents, and writes an audit entry.
- **Related:** JMAP-05, JMAP-09
- **Verified:** code-read + traced

#### JMAP-11 — Stop auto-approving and auto-sending quotes at placeholder rates
- **Severity:** High
- **Journey stage:** quote
- **Where:** `careflow-api/prisma/schema.prisma:18716-18728`, `careflow-api/src/referral-mailbox/referral-automation.service.ts:99-147`, `:582-600`, `:686-698`, `careflow-api/docs/REFERRAL_AUTOMATION_REVIEW.md` ("Still open" §2)
- **Current behaviour:**
  - `autoCreateEnquiry`, `autoReply` and `autoQuote` all default to `true`.
  - For a private referral with timed visits, the automation calls `quotations.createApprovedFromReferral(...)` with the note "Approved automatically" (`:141-146`). The quote is approved without any human.
  - It is then attached to an AI-drafted reply that is sent automatically for YES / POSSIBLY / NEED_INFO decisions (`:686-698`).
  - The team's own review notes that the standard private rates "are still placeholders (£28.50 an hour...) Every automatic quote uses them".
- **Root cause:** the automation reuses the quotation module through a privileged "approved" constructor that bypasses the workflow (`QUOTE_TRANSITIONS`) and segregation of duties. The defaults favour automation over control.
- **Why it matters:**
  - Prices are offered to commissioners and families without approval. That is a commercial and contractual commitment, and a reputational risk.
  - AI-drafted text goes out under a manager's name.
- **Enterprise fix:**
  - Default `autoReply` and `autoQuote` to false.
  - Automatic quotes are created as DRAFT / PENDING_APPROVAL, and the reply waits for an approver.
  - Remove `createApprovedFromReferral`, or require a configured "auto-approval policy": rate-card version, maximum weekly value, named approver, all audited.
  - Block automation while rates are flagged as placeholders.
- **Acceptance criteria:**
  - [ ] A fresh install sends no reply and creates no APPROVED quote without a human action.
  - [ ] Any automatically created quote is in PENDING_APPROVAL with an audit row naming the policy.
- **Related:** JMAP-12, JMAP-13
- **Verified:** code-read + traced

#### JMAP-12 — Remove the hard-coded personal Bcc address from referral replies
- **Severity:** Critical
- **Journey stage:** referral
- **Where:** `careflow-api/prisma/schema.prisma` (`ReferralAutomationSettings.copyRepliesTo String[] @default(["suzettethomas@allforcare.co.uk"])`, about line 18725), `careflow-api/src/referral-mailbox/referral-automation.service.ts:749-840` (sendReply)
- **Current behaviour:** the schema default copies every referral reply (Bcc, or Cc while testing) to a named individual at one provider. These replies contain the person's name, needs, risks and quote. Any new tenant or environment that creates the settings row inherits that address unless someone changes it.
- **Root cause:** customer-specific configuration is baked into the shared schema as a default.
- **Why it matters:**
  - Special-category health data is disclosed to a third party for every other organisation using CareFlow. That is a UK GDPR Article 9 breach and a reportable incident.
  - In an enterprise sale this fails security review on sight.
- **Enterprise fix:**
  - Migration: set the default to `[]`, and null the value for every tenant whose organisation is not the owner of that address.
  - Move per-organisation settings into tenant-scoped configuration seeded per customer.
  - Add a CI check that forbids email literals in `schema.prisma` defaults.
  - Assess past sends for a breach.
- **Acceptance criteria:**
  - [ ] A new settings row has empty `copyRepliesTo`.
  - [ ] A grep test fails if `schema.prisma` contains `@` inside `@default(` strings.
- **Related:** JMAP-11
- **Verified:** code-read

#### JMAP-13 — Separate quote preparation from approval (maker-checker)
- **Severity:** Medium
- **Journey stage:** quote
- **Where:** `careflow-api/src/crm/quotations/quotations.service.ts:1486-1548`, `careflow-api/src/crm/quotations/quote-workflow.util.ts:8`, `careflow-api/src/crm/quotations/quotations.controller.ts:178-179`, `careflow-admin/src/features/crm/components/quote-editor/QuoteReviewPanels.tsx:510-514`
- **Current behaviour:**
  - DRAFT→APPROVED is a permitted transition ("by a manager directly"), but the only permission checked is `crm.manage`, the same permission that edits and sends.
  - There is no check that the approver differs from the preparer or submitter.
  - The Approve button is not disabled when the issues list is non-empty; the server does reject that case.
- **Root cause:** the approval step has no dedicated permission and no segregation rule. Compare care plans (`approveDraft` self-check) and payroll (`payroll-runs.service.ts:2383`).
- **Why it matters:** one coordinator can price, approve and send a contract. That is a commercial control gap.
- **Enterprise fix:**
  - Add a `crm.quote.approve` permission.
  - Reject approval by `submittedForApprovalById` or by the last editor.
  - Add a configurable value threshold above which approval is mandatory (no DRAFT→APPROVED).
  - Disable the UI button based on issues.
- **Acceptance criteria:**
  - [ ] The preparer approving their own quote gets 403.
  - [ ] A quote above the threshold cannot skip PENDING_APPROVAL.
- **Related:** JMAP-11
- **Verified:** code-read

#### JMAP-14 — Add SLAs and timers across intake, assessment and first visit
- **Severity:** High
- **Journey stage:** cross-stage
- **Where:** `careflow-api/src/referral-mailbox/referral-to-enquiry.util.ts:67`, `careflow-api/src/referral-mailbox/referral-automation.service.ts:540`, `:969-978`, `careflow-api/src/crm/quotations/quotations.service.ts:698-720`, `careflow-api/src/service-user-visit-plans/service-user-visit-plans.service.ts:3044`, `careflow-api/src/initial-assessments/initial-assessments.service.ts:3552-3609`
- **Current behaviour:**
  - The referral "respond by" deadline is extracted only into free text in `needs` ("Reply needed by: ...").
  - `nextFollowUpAt` is set (`followUpDate`) but no job reads it. A grep of `@Cron` in crm and referral-mailbox found only the mailbox check.
  - Quote expiry happens only when someone opens the enquiry (`expireOverdue` is called on read).
  - The following have no timer at all:
    - time from referral to first contact;
    - time from acceptance to assessment;
    - time from assessment submission to review (the queue just sorts by `submittedAt`, `take:200`);
    - time from activation to first visit.
  - Visit plan `reviewDueAt` is stored and shown, but nothing reads it.
- **Root cause:** there is no SLA or timer framework. Dates are stored as attributes, not as tracked obligations.
- **Why it matters:**
  - Hospital-discharge referrals usually need same-day answers.
  - Commissioners measure response times.
  - CQC expects timely assessment and review.
  - Missed deadlines are invisible until a complaint arrives.
- **Enterprise fix:**
  - Add an `SlaObligation` model: subject (enquiry, IA, plan), kind, dueAt, breachedAt, satisfiedAt, owner.
  - Policies are configured per organisation, e.g. referral first response 4 h urgent / 1 working day routine; assessment within 5 days of acceptance; first visit before the requested start; plan review at 6 weeks.
  - A `JobRunner` job, `sla-escalation`, runs every 5 minutes and sends notifications and escalations.
  - Parse `respondBy` into a datetime.
  - Expire quotes in a nightly job.
  - Add dashboard tiles.
- **Acceptance criteria:**
  - [ ] An urgent enquiry not contacted within the configured window raises a notification to the branch manager and shows as breached.
  - [ ] Quotes past `validUntil` are EXPIRED by the nightly job without anyone opening them.
  - [ ] Overdue `reviewDueAt` plans appear in a review queue and trigger reminders.
- **Related:** JMAP-15
- **Verified:** code-read + traced

#### JMAP-15 — Add role handoffs and notifications between journey stages
- **Severity:** High
- **Journey stage:** cross-stage
- **Where:** `careflow-api/src/crm/crm.service.ts` (no notification calls; grep "otif" finds none), `careflow-api/src/crm/quotations/quotations.service.ts` (none), `careflow-api/src/service-user-care-plans/service-user-care-plans.service.ts:433-469`, `careflow-api/src/initial-assessments/initial-assessments.service.ts:1663-1666`, `:2025-2044`
- **Current behaviour:** no notification or task is raised when:
  - an enquiry is created (manually or automatically) for a branch;
  - an owner is assigned;
  - a quote is submitted for approval;
  - a quote is accepted;
  - a service user is admitted ("book the assessment");
  - a care plan is submitted for approval;
  - an IA review auto-creates a draft visit plan ("rota team: build the package");
  - a plan is activated ("scheduler: allocate").
- Only IA submit and review, care-plan publish (to carers) and allocations notify anyone.
- **Root cause:** each module has no domain events. Notifications are hand-wired hooks in a few modules.
- **Why it matters:** the journey depends on people polling lists. Packages stall between coordinator, assessor, care-planner and scheduler.
- **Enterprise fix:**
  - Publish domain events (`EnquiryCreated`, `QuoteSubmitted`, `QuoteAccepted`, `ServiceUserAdmitted`, `AssessmentReviewed`, `CarePlanSubmitted`, `VisitPlanActivated`) through an outbox table.
  - A workflow subscriber creates role-targeted `Task` items (assign, due date from the SLA) and notifications, scoped by branch.
  - Add a "My work" inbox in the admin UI.
- **Acceptance criteria:**
  - [ ] Accepting a quote creates an "Arrange initial assessment" task for the branch assessor role, with a due date.
  - [ ] Submitting a care plan for approval notifies users with `care_plan.approve` in that branch.
- **Related:** JMAP-14, JMAP-03
- **Verified:** code-read

#### JMAP-16 — Model qualification and couple enquiry stages to real events
- **Severity:** Medium
- **Journey stage:** enquiry
- **Where:** `careflow-api/src/crm/crm-workflow.util.ts:4-24`, `careflow-api/src/crm/crm.service.ts:747-800`, `careflow-admin/src/features/crm/pages/EnquiryDetailPage.tsx:538-617`
- **Current behaviour:**
  - The stages are NEW / CONTACTED / ASSESSMENT / OFFER / WON / LOST, and any open stage can move to any other.
  - There is no qualification step: no capacity, eligibility, area or funding-confirmed checklist. The mailbox automation computes these checks (`referral-automation.service.ts:331-500`), but manual enquiries never get them.
  - ASSESSMENT is not linked to an IA existing.
  - OFFER is not linked to a quote being issued, and WON is not linked to a service user existing.
- **Root cause:** stages are labels, not states derived from facts.
- **Why it matters:** pipeline reports are meaningless, and staff can skip qualification entirely.
- **Enterprise fix:**
  - Add a qualification checklist entity, shared with the automation checks (area, capacity, funding, risks, decision YES / NO / NEED_INFO).
  - Derive or guard stages: CONTACTED requires a contact event; ASSESSMENT requires an IA started; OFFER requires an issued quote; WON requires admission.
  - Allow manual override with a reason.
- **Acceptance criteria:**
  - [ ] Moving to OFFER without an issued quote is rejected, or requires an override reason.
  - [ ] Manual enquiries show the same checks as mailbox enquiries.
- **Related:** JMAP-04
- **Verified:** code-read

#### JMAP-17 — Prevent parallel draft visit plans from quote and assessment
- **Severity:** High
- **Journey stage:** visit plan
- **Where:** `careflow-api/src/crm/quotations/quotations.service.ts:3100-3110`, `careflow-api/src/initial-assessments/initial-assessments.service.ts:1663-1666`, `:2025-2044`, `careflow-api/src/service-user-visit-plans/service-user-visit-plans.service.ts:2562-2570`, `:2997-3044`
- **Current behaviour:**
  - The quote conversion creates DRAFT plan A.
  - The IA review with `approvedForCareStart` automatically creates DRAFT plan B (`createVisitPlanDraftAfterReview`). Its duplicate check matches only `sourceSubmissionId`, so plan A does not stop it.
  - `createDraftFromAssessment` does not check the assessment status (`:3004-3012`).
  - Activating either plan silently ends any other ACTIVE plan (`:2562-2570`).
  - Plan A has the commercially agreed pattern; plan B has assessment preferred times and DOM-care hours. Nothing reconciles them.
  - Errors in the automatic draft are swallowed as "skipped".
- **Root cause:** there is no single "care package" lifecycle per service user. Each upstream module creates plans independently.
- **Why it matters:** the scheduler may activate the wrong one, so the person receives visits that differ from both the assessed need and the agreed contract.
- **Enterprise fix:**
  - One package per service-user episode. The IA review **updates** the existing draft with a proposed-change diff for the coordinator to accept, instead of creating a new plan.
  - Add a uniqueness rule: at most one DRAFT per service user per source episode.
  - `createDraftFromAssessment` requires REVIEWED.
- **Acceptance criteria:**
  - [ ] After quote conversion and IA review, the service user has exactly one DRAFT plan, with a pending "assessment changes" diff.
  - [ ] `from-assessment` on a non-REVIEWED submission returns 409.
- **Related:** JMAP-01, JMAP-06
- **Verified:** code-read (delegated) + spot-check of `quotations.service.ts:3100`

#### JMAP-18 — Consolidate the three initial-assessment implementations
- **Severity:** High
- **Journey stage:** assessment
- **Where:** `careflow-api/src/service-user-initial-assessment/service-user-initial-assessment.service.ts:165-221`, `careflow-api/src/initial-assessments/initial-assessments.service.ts:1692`, `careflow-api/prisma/schema.prisma:4285`, `:6424`, `:4557`, `:9760`, `:9803`, `careflow-admin/src/router.tsx:1147-1165`
- **Current behaviour:** three stores exist:
  - **Enterprise IA** (`InitialAssessmentSubmission`): has a workflow.
  - **Legacy single-row** `ServiceUserInitialAssessment`: no status, still routed as "Initial Assessment (Legacy)", and stores `doorCode` as **plain text**. The enterprise IA encrypts it with `decryptSecureText`.
  - **Form-builder** completions.
- There are also three review queues (IA review, scheduled reassessment, care-plan review), and orphaned `PathwayChecklist` / `PathwayAction` settings that nothing reads.
- **Root cause:** new implementations were added without retiring the old ones.
- **Why it matters:**
  - Key-safe codes are stored unencrypted. That is a physical-security risk to vulnerable people.
  - Assessors may fill in the legacy page, which no gate or summary reads.
- **Enterprise fix:**
  - Migrate legacy rows into enterprise IA history, with codes encrypted.
  - Remove the legacy route and endpoints.
  - Either wire pathway checklists into readiness (JMAP-01) or delete them.
- **Acceptance criteria:**
  - [ ] No plaintext `doorCode` column has data after migration, and the column is dropped.
  - [ ] `/service-users/initial-assessment-checklist` is removed from the router and sidebar.
- **Related:** JMAP-01, JMAP-19
- **Verified:** code-read (delegated)

#### JMAP-19 — Harden assessment review: segregation, races, reopen and delete
- **Severity:** Medium
- **Journey stage:** assessment
- **Where:** `careflow-api/src/initial-assessments/initial-assessments.service.ts:1599-1643`, `:2063-2069`, `:628-641`, `careflow-api/src/initial-assessments/initial-assessment-notification.hook.ts:116-117`
- **Current behaviour:**
  - The reviewer can be the submitter; the notification hook even special-cases self-review.
  - The status check happens before the transaction, and the update is unconditional, so two reviews can race.
  - Reopening to IN_PROGRESS keeps `approvedForCareStart` in metadata.
  - Soft delete has no status check, so a REVIEWED assessment that a plan was built from can be deleted.
- **Root cause:** the workflow guards do not use optimistic concurrency, and approval metadata lives in free JSON rather than state.
- **Why it matters:** clinical sign-off can be self-granted, and stale approvals survive edits.
- **Enterprise fix:**
  - Block review by the submitter (configurable for single-manager branches, with audit).
  - Use conditional `updateMany` on status.
  - Clear approval fields on reopen.
  - Forbid deleting SUBMITTED or REVIEWED assessments: archive instead.
- **Acceptance criteria:**
  - [ ] The submitter reviewing gets 403.
  - [ ] Reopening clears `approvedForCareStart`.
  - [ ] DELETE of a REVIEWED assessment returns 409.
- **Related:** JMAP-18, JMAP-01
- **Verified:** code-read (delegated)

#### JMAP-20 — Cancel future rota when a service user or plan ends, and use service-user status downstream
- **Severity:** High
- **Journey stage:** scheduling
- **Where:** `careflow-api/src/schedule-lifecycle-impact/schedule-lifecycle-impact.service.ts:671`, `careflow-api/src/service-user-visit-plans/service-user-visit-plans.service.ts:2494-2530`, `:3162-3165`, `careflow-api/src/service-user-visit-plans/visit-plan-bulk-schedule.service.ts:195-197`
- **Current behaviour:**
  - `cancelFutureServiceUserJobs` has no callers.
  - The `visit-plan-scheduled-end` job ends plans but does not cancel their future visits (inferred: it only updates the plan and writes an audit entry).
  - Single generate loads the service user without an `isActive` or status filter. Only bulk and rolling generation filter `isActive`.
  - Discharging or deactivating a service user leaves future visits allocated and carers notified (inferred).
- **Root cause:** service-user lifecycle changes do not publish events that scheduling subscribes to.
- **Why it matters:**
  - Carers attend deceased or discharged people, or people in hospital.
  - Those visits may reconcile and invoice: money goes wrong.
- **Enterprise fix:**
  - A `ServiceUserStatusChanged` / `VisitPlanEnded` event drives `cancelFuture...` with reason codes, carer pushes and an audit trail.
  - Generate rejects inactive service users.
  - Add a daily integrity job listing future jobs for inactive service users and ended plans.
- **Acceptance criteria:**
  - [ ] Ending a plan with an `effectiveTo` date cancels its jobs after that date and notifies the allocated carers.
  - [ ] Setting a service user to Discharged cancels future jobs, and generate returns 409 for them.
- **Related:** JMAP-01
- **Verified:** code-read (delegated)

#### JMAP-21 — Replace per-endpoint status writes with a single visit and job state machine
- **Severity:** Medium
- **Journey stage:** scheduling
- **Where:** `careflow-api/src/scheduled-jobs/scheduled-jobs.service.ts:288`, `:456-492`, `careflow-api/src/scheduled-jobs/dto/update-scheduled-job-status.dto.ts:7`, `careflow-api/src/scheduled-visits/scheduled-visits.service.ts:339-377`, `careflow-api/src/scheduled-jobs-housekeeping/scheduled-jobs-housekeeping.service.ts:1031-1053`
- **Current behaviour:**
  - `PATCH scheduled-jobs/:id/status` and the visit equivalent accept any enum value (`IsEnum` only). `PATCH :id` can also set the status.
  - Admin `completeJob` can set any visit status, including re-opening COMPLETED to PLANNED or STARTED, and only refuses CANCELLED and CALLED_OFF.
  - Transitions are therefore enforced only by the DB enum on these paths, while the carer app has its own guards.
- **Root cause:** there is no central transition table for job and visit status. Status is both derived (`deriveJobStatusFromVisits`) and directly writable.
- **Why it matters:**
  - Completed, invoiced visits can be reopened. A locked-invoice check exists only for reinstate.
  - Audit and ECM evidence become inconsistent.
- **Enterprise fix:**
  - Add a `VisitStateMachine` with allowed transitions and per-transition permissions and evidence requirements.
  - Remove raw status PATCHes.
  - Block changes when the reconciliation is approved or invoiced, unless done through an amendment workflow that creates credit or rebill lines.
- **Acceptance criteria:**
  - [ ] `PATCH /scheduled-jobs/:id/status {COMPLETED}` on an UNALLOCATED job returns 400.
  - [ ] Reopening a visit whose reconciliation is on a locked invoice returns 409.
- **Related:** JMAP-28
- **Verified:** code-read (delegated)

#### JMAP-22 — Stop the UI auto-forcing allocation warnings and close the remaining check gaps
- **Severity:** Medium
- **Journey stage:** allocation
- **Where:** `careflow-admin/src/features/scheduling/components/ScheduleJobsBulkAllocateDialog.tsx:99-109`, `careflow-admin/src/features/scheduling/hooks/useScheduleJobsPageActions.ts:426-446`, `careflow-admin/src/features/scheduling/components/ScheduleRunsPanel.tsx:228`, `:281`, `careflow-api/src/job-allocations/job-allocations.service.ts:186-199`, `:569-584`, `:934-952`, `careflow-api/src/job-allocations/allocation-rule-hits.util.ts:412-419`
- **Current behaviour:**
  - Bulk allocate always sends `force:true`. Drag-drop silently retries with `force:true` when the warnings are not hard blocks. Run sync also forces.
  - So the "requires confirmation" path is effectively bypassed from the UI, and allocations go straight to ALLOCATED.
  - The error text says "Use force=true to create pending confirmation", but force actually produces ALLOCATED.
  - Gender preference is a warning only.
  - Bulk allocate does remove-then-add in the client, with a best-effort rollback.
  - The allocation push is sent with `void` inside the transaction, before commit.
- **Root cause:** the allocation policy result is not surfaced to users as a decision. The client treats warnings as an obstacle to dismiss.
- **Why it matters:** carers are deployed against preferences and soft rules without anyone making a recorded decision.
- **Enterprise fix:**
  - The UI shows warnings and requires an explicit per-warning acknowledgement, which the server records.
  - `force` requires a reason and a permission.
  - Make gender preference a configurable hard rule per service user ("must" vs "prefer").
  - Move bulk allocation to a server-side transactional endpoint.
  - Send pushes after commit through the outbox.
- **Acceptance criteria:**
  - [ ] Bulk allocation with warnings produces PENDING_CONFIRMATION rows unless the user acknowledges each warning.
  - [ ] No push is sent for an allocation whose transaction rolls back (test).
- **Related:** JMAP-02
- **Verified:** code-read (delegated)

#### JMAP-23 — Make visit generation idempotent with database constraints and locks
- **Severity:** High
- **Journey stage:** scheduling
- **Where:** `careflow-api/src/service-user-visit-plans/service-user-visit-plans.service.ts:3198`, `:3355-3362`, `careflow-api/prisma/schema.prisma:8338-8384`, `careflow-api/src/scheduled-jobs/scheduled-jobs.service.ts:566-604`, `careflow-api/src/schedule-runs/schedule-runs.service.ts:431-444`
- **Current behaviour:**
  - Generation looks for an existing visit per slot and date with a plain read inside a READ COMMITTED transaction. There is no unique constraint on `(visitPlanSlotId, date)` and no advisory lock.
  - Single generate, bulk generate, rolling rota and hours-approval generation can overlap and both insert (inferred).
  - Rota build with `jobs[]` has no dedupe at all.
  - `syncCarer` unallocates and allocates in separate transactions per visit, so a failure leaves visits uncovered.
  - Bulk generate commits per plan, so partial success is possible and is reported.
- **Root cause:** idempotency relies on application reads, not on schema invariants.
- **Why it matters:** duplicate visits mean two carers dispatched or double pay, and potentially double billing.
- **Enterprise fix:**
  - Add a unique partial index on `ScheduledVisit(visitPlanSlotId, occurrenceDate)` where active (add an `occurrenceDate` column).
  - Generate uses `INSERT ... ON CONFLICT DO NOTHING` semantics.
  - Take `pg_advisory_xact_lock(hash(planId))` during generate.
  - Run `syncCarer` in one transaction per visit pair.
  - Add an idempotency key on rota build.
- **Acceptance criteria:**
  - [ ] Two concurrent generate calls for the same plan and range create each visit once (integration test).
  - [ ] Posting the same rota build twice does not duplicate jobs.
- **Related:** JMAP-21
- **Verified:** code-read (delegated); race inferred

#### JMAP-24 — Make call-monitoring evidence part of visit closure and billing
- **Severity:** High
- **Journey stage:** call monitoring
- **Where:** `careflow-api/docs/VISIT_ECM.md:100`, `careflow-api/src/ecm/ecm-missed-triage.service.ts:39-49`, `careflow-api/src/ecm/ecm-alert.service.ts:177`, `careflow-api/src/scheduled-jobs-housekeeping/scheduled-jobs-housekeeping.service.ts:520-578`, `:1517-1536`, `careflow-api/src/billing/visit-reconciliations.service.ts` (no ECM reference)
- **Current behaviour:**
  - ECM never changes visit status. CONFIRMED_MISSED triage does not set the visit to MISSED (inferred).
  - Overdue escalation is recalculated only when someone reads the exceptions list or health (no cron).
  - When the office records a completion, the system writes `MANUAL_OFFICE` CHECK_IN and CHECK_OUT events automatically. That suppresses `MISSING_CHECK_IN` / `MISSING_CHECK_OUT` reconciliation exceptions, so a visit with no carer-device evidence auto-approves for pay and bill when there are no other exceptions.
  - Billing never reads `EcmVisitEvaluation`.
- **Root cause:** ECM was built as a monitoring overlay ("derived cache"), not as the evidence source of record for delivery.
- **Why it matters:**
  - Visits can be paid and invoiced on office assertion alone, with no exception raised. Local authority contracts usually require ECM-verified time.
  - Missed visits confirmed by the office remain "planned" or "unallocated" in the rota.
- **Enterprise fix:**
  - Add an evidence-level field on the reconciliation (DEVICE_VERIFIED / OFFICE_ASSERTED / CARER_REPORTED). Funder contract rules decide whether OFFICE_ASSERTED needs approval. Raise an `UNVERIFIED_ATTENDANCE` exception.
  - CONFIRMED_MISSED triage transitions the visit to MISSED through the state machine (JMAP-21).
  - Add an escalation cron.
- **Acceptance criteria:**
  - [ ] An office-completed visit for a funder requiring ECM goes to PENDING_REVIEW with `UNVERIFIED_ATTENDANCE`.
  - [ ] Confirming a missed visit in ECM sets the visit to MISSED and excludes it from billing.
  - [ ] Overdue ECM exceptions escalate without anyone opening the page.
- **Related:** JMAP-21, JMAP-28
- **Verified:** code-read (delegated)

#### JMAP-25 — Check billing readiness at admission and activation, not after delivery
- **Severity:** Medium
- **Journey stage:** billing
- **Where:** `careflow-api/src/billing/funding-contract.util.ts:6-12`, `:48-79`, `careflow-api/src/billing/visit-reconciliation.util.ts:262-296`, `careflow-api/prisma/seed.ts:2017-2035`
- **Current behaviour:**
  - Funding readiness needs: a funder; a charge card on the funding line or the funder (the org default does not count); a billing contact; and a valid PO.
  - It is first evaluated **after** a visit is completed. Until then nothing warns.
  - Funding status UNKNOWN and PENDING count as billable.
  - Seeded funders have no card and no billing contact, so every visit on a fresh install is blocked from invoicing until fixed.
- **Root cause:** billing set-up is not part of the admission or activation readiness model (JMAP-01).
- **Why it matters:** revenue is delayed, finance gets exception backlogs, and "pending" funding gets billed.
- **Enterprise fix:**
  - Include billing readiness in `CareReadinessService`, as a warning at admission and a block at activation (configurable).
  - Treat PENDING and UNKNOWN as non-billable until confirmed.
  - Seed or setup checklist items for the funder card and billing contact.
- **Acceptance criteria:**
  - [ ] Activating a plan for a service user whose funding is not ready shows the readiness issues and, if the policy is "block", returns 409.
  - [ ] Funding in PENDING does not produce invoice lines.
- **Related:** JMAP-01, JMAP-08
- **Verified:** code-read + traced

#### JMAP-26 — Recover invoice runs stuck in CALCULATING
- **Severity:** High
- **Journey stage:** billing
- **Where:** `careflow-api/src/billing/invoice-runs.service.ts:63-67`, `:2206-2218`, `:2508-2536`, `careflow-api/src/billing/payroll-runs.service.ts:740-797`
- **Current behaviour:**
  - `calculate` sets status CALCULATING with an unconditional update before any work, with no try/catch.
  - CALCULATING is not in `MUTABLE_STATUSES`, so if anything throws afterwards (a timeout, a bad rate, a lost DB connection), the run can never be recalculated, approved or deleted through the API (verified).
  - Payroll handles the same case correctly with an optimistic claim and reset on error.
- **Root cause:** inconsistent run-processing patterns between the billing services, and no shared "run processor".
- **Why it matters:** invoicing for the period is blocked until engineering edits the DB, which delays cash flow.
- **Enterprise fix:**
  - Use an optimistic claim (`updateMany where status in MUTABLE`), a try/finally that restores the previous status and records the error on the run, and a staleness timeout.
  - Extract a shared `RunProcessor` used by invoice and payroll.
- **Acceptance criteria:**
  - [ ] Fault injection during calculate leaves the run in its prior status, with `lastError` set.
  - [ ] Two concurrent calculate calls: one gets 409.
- **Related:** JMAP-27, JMAP-28
- **Verified:** code-read + traced

#### JMAP-27 — Give the referral inbox a manual path when AI reading fails
- **Severity:** Medium
- **Journey stage:** referral
- **Where:** `careflow-api/src/referral-mailbox/referral-mailbox.service.ts:1296-1301`, `:1031-1095`, `careflow-api/src/referral-mailbox/referral-extraction.service.ts:495-496`
- **Current behaviour:**
  - `createEnquiry` requires `row.extraction`; otherwise it returns 400 "This email has not been read yet. Use 'Read again' first."
  - With no `AI_API_KEY`, or when the AI provider declines or is down, reads FAIL. Declines are never retried (`:1077`).
  - There is no way to create an enquiry from the email with staff-typed data and attachments linked. Staff must retype everything in `/crm/new`, and the email stays unlinked.
- **Root cause:** the inbox was designed around AI extraction as a precondition, not as an accelerator.
- **Why it matters:**
  - A provider outage or missing key halts intake from the inbox entirely.
  - Referral attachments (discharge summaries) are not attached to the manually created enquiry.
- **Enterprise fix:**
  - Allow `createEnquiry` without extraction: open the enquiry form prefilled from headers and body, then link the email and attachments to the new enquiry.
  - Show AI status prominently.
  - Add a health check alerting when reads are failing.
- **Acceptance criteria:**
  - [ ] With no AI key, staff can create an enquiry from an email, and the email shows ENQUIRY_CREATED with attachments visible on the enquiry.
- **Related:** JMAP-29
- **Verified:** code-read + traced

#### JMAP-28 — Add maker-checker and atomic claims to invoice approval and calculation
- **Severity:** High
- **Journey stage:** billing
- **Where:** `careflow-api/src/billing/invoice-runs.service.ts:2228-2245`, `:2552-2580`, `:2803-2837`
- **Current behaviour:**
  - `approve` accepts READY_FOR_REVIEW **or EXCEPTION_FOUND**. It has no check that the approver differs from the creator or calculator, and the update is unconditional, outside a transaction (verified).
  - The cross-run `claimedElsewhere` read in calculate has no lock. Two runs calculated concurrently can both include the same reconciliation (inferred).
  - Lock claims only `includedInInvoiceRunId: null` rows, so the second run keeps duplicate lines on screen (inferred).
- **Root cause:** invoice runs lack the DB-level claim (`PayrollRunLine.claimKey @unique`) and the segregation that payroll has.
- **Why it matters:**
  - Invoices with unresolved exceptions can be approved by the person who built them.
  - Double billing is possible: money goes wrong, with commissioner disputes.
- **Enterprise fix:**
  - Add a `claimKey @unique` on invoice lines, keyed by reconciliation + funding + line type.
  - Approval requires zero blocking exceptions, or an explicit override per exception; a different user; and an optimistic transaction.
  - Lock re-validates that every line is still claimable.
- **Acceptance criteria:**
  - [ ] Approving an EXCEPTION_FOUND run without per-exception override returns 400.
  - [ ] The creator approving gets 403.
  - [ ] Two concurrent calculations never put the same reconciliation on two runs (DB constraint test).
- **Related:** JMAP-26
- **Verified:** code-read + traced (race inferred)

#### JMAP-29 — Move referral attachments to shared object storage and make ingestion atomic
- **Severity:** Medium
- **Journey stage:** referral
- **Where:** `careflow-api/src/referral-mailbox/referral-mailbox.service.ts:56-61`, `:787-839`, `:853-890`
- **Current behaviour:**
  - Attachments are written to the local filesystem (`uploadPath(REFERRAL_UPLOAD_AREA)`) **before** the `ReferralEmail` row is created.
  - Inbound-webhook dedupe is a `findUnique` then `create`. A provider retrying a POST concurrently hits the `@@unique([mailboxId, providerMessageId])` P2002, which is not caught: the request returns 500 and leaves orphan files.
  - On a multi-instance deployment, attachments saved on one node cannot be served by another (inferred; depends on whether `uploadPath` is a shared mount).
- **Root cause:** file storage is not abstracted behind the platform's files service, and there is no upsert or conflict handling.
- **Why it matters:**
  - Referral documents (clinical) can be lost or unavailable.
  - Webhook providers retry on 500, which amplifies the problem.
- **Enterprise fix:**
  - Store attachments through the shared files module (blob storage, encrypted at rest, retention policy).
  - Create the row first, then upload.
  - Treat P2002 on ingest as success (idempotent 200).
- **Acceptance criteria:**
  - [ ] Two identical inbound POSTs in parallel yield one row and two 200 responses.
  - [ ] Attachments are retrievable from any API instance.
- **Related:** JMAP-27
- **Verified:** code-read

#### JMAP-30 — Alert on background-job failures and use a real system actor
- **Severity:** Medium
- **Journey stage:** cross-stage
- **Where:** `careflow-api/src/jobs/job-runner.service.ts:117-124`, `:263-290`, `:534-558`, `careflow-api/src/message-delivery/message-kinds.ts:103`, `careflow-api/src/service-user-visit-plans/visit-plan-rolling-rota.job.ts:99-107`, `careflow-api/src/referral-mailbox/referral-automation.service.ts:962-969`
- **Current behaviour:**
  - Job failures are recorded on `JobRun` and never rethrown. The "System job failures" email is marked `toBuild`, so no alert is sent (inferred).
  - Nothing retries until the next period, apart from a manual "run now".
  - Rolling rota attributes its audit to the **oldest active user**.
  - The referral automation acts as the manager who connected the mailbox, with `roles: []` and `permissions: []` and no branch restriction. It does not check that this user is still active.
  - With `CRON_MODE=external`, all in-process jobs depend on Azure triggers being configured.
- **Root cause:** there is no first-class system principal and no operational alerting.
- **Why it matters:**
  - A failed rolling rota means no visits generated for tomorrow, and nobody is told.
  - Audit trails attribute automated actions to real people (an accountability and GDPR accuracy issue).
- **Enterprise fix:**
  - Create a dedicated `system` user or principal per job, with audit `actorKind=system`.
  - Send failure alerts (email or Teams, plus an admin banner) from `JobRunner`.
  - Add retry with backoff for transient failures.
  - Add a health endpoint that reports overdue jobs.
- **Acceptance criteria:**
  - [ ] A failing rolling-rota run sends an alert to configured recipients within 5 minutes.
  - [ ] Automated audit rows show `actorKind=system` and the job name, not a human user.
- **Related:** JMAP-31
- **Verified:** code-read (delegated) + code-read of `systemActor`

#### JMAP-31 — Close the audit gaps along the journey
- **Severity:** Medium
- **Journey stage:** cross-stage
- **Where:** `careflow-api/src/referral-mailbox/referral-mailbox.service.ts:1296-1321`, `careflow-api/src/referral-mailbox/referral-automation.service.ts:528-575`, `careflow-api/src/service-user-visit-tasks/service-user-visit-tasks.service.ts:219-225`, `careflow-api/src/task-catalogue/task-catalogue.service.ts:82`, `:121`, `:184`, `careflow-api/src/special-visits/special-visits.service.ts:86-235`, `careflow-api/src/service-user-visit-plans/visit-plan-slot-carer-sync.util.ts:648-700`, `careflow-api/src/employee-app/employee-app-visits.service.ts:1338-1577`, `careflow-api/src/service-user-care-plans/service-user-care-plans.service.ts:920`
- **Current behaviour:** the following write no `AuditLog`:
  - referral email → enquiry links, dismissals and automatic replies (only `EnquiryEvent` with `userId: null`);
  - visit-task replace (`void meta`);
  - task catalogue changes;
  - special visits;
  - generated and plan-synced allocations (only one summary per run, with no carer IDs);
  - carer check-in;
  - generated jobs and visits (no per-record created entries).
- The care-plan publish audit sits outside the transaction.
- **Root cause:** audit is opt-in per method, with no enforcement.
- **Why it matters:**
  - You cannot reconstruct who changed what a carer must do (tasks) or who was sent to a visit. Investigations and CQC Regulation 17 (good governance) need this.
- **Enterprise fix:**
  - Add a Prisma middleware or extension that records an audit row for every write on designated models, plus explicit business events.
  - Every audited write happens in the same transaction.
  - Add tests that assert audit rows for each journey command.
- **Acceptance criteria:**
  - [ ] Replacing visit tasks writes an audit row with before and after.
  - [ ] Each generated allocation has an audit row with the employee and job.
  - [ ] Dismissing a referral email writes an audit row.
- **Related:** JMAP-30
- **Verified:** code-read (delegated) + code-read (referral)

#### JMAP-32 — Tighten carer-app delivery rules and atomicity
- **Severity:** Medium
- **Journey stage:** visit delivery
- **Where:** `careflow-api/src/employee-app/employee-app-visits.service.ts:1431-1527`, `:2612-2862`, `:3609`, `:3762`, `careflow-api/prisma/schema.prisma:8661`
- **Current behaviour:**
  - Tasks, MAR and notes can be recorded without checking in. `NOT_CHECKED_IN` applies only to consent, area presence, body map and similar.
  - Check-in and complete commit the visit status in a transaction, then write attendance events, NFC scans, the timeline, ECM evaluation and the allocation end time **outside** it.
  - `VisitAttendanceEvent.clientEventId` is indexed but not unique.
  - A failure after commit leaves a started or completed visit without its evidence events.
- **Root cause:** evidence side effects are fire-and-forget, with no outbox.
- **Why it matters:**
  - MAR entries can exist for visits that never started.
  - The evidence trail used for ECM, pay and disputes can be incomplete.
- **Enterprise fix:**
  - Require check-in (or an office grant) before recording tasks or MAR, except for an explicit "remote administration" type.
  - Put evidence events in the same transaction, or write them through an outbox.
  - Add a unique constraint on `clientEventId` per employee.
- **Acceptance criteria:**
  - [ ] `PUT .../tasks/:id` before check-in returns 409 `NOT_CHECKED_IN`.
  - [ ] Fault injection after the visit update leaves no STARTED visit without a CHECK_IN event.
- **Related:** JMAP-24
- **Verified:** code-read (delegated)

#### JMAP-33 — Gate destructive dev and script tools by environment and permission
- **Severity:** Medium
- **Journey stage:** cross-stage
- **Where:** `careflow-api/src/service-user-visit-plans/visit-plan-governance.controller.ts:22-29`, `careflow-api/src/service-user-visit-plans/service-user-visit-plans.controller.ts:39-48`, `careflow-admin/src/router.tsx:2912-2918`, `careflow-api/src/common/guards/dev-tools.guard.ts`
- **Current behaviour:**
  - `POST /visit-plans/dev/clear-visit-plans-and-rota` clears every visit plan and the whole rota, gated only by permission. No environment flag applies. `DevToolsGuard` exists but no controller uses it.
  - The `/scripts/visit-creation` and `/scripts/visit-completion` admin routes have no route-level guard. They bulk-complete visits through housekeeping endpoints.
- **Root cause:** test tooling ships in production code paths without environment gating.
- **Why it matters:** one mistaken call destroys the operational rota, or bulk-completes visits that then pay and invoice.
- **Enterprise fix:**
  - Apply `DevToolsGuard` (`ENABLE_DEV_TOOLS` plus non-production) to all `dev/*` endpoints.
  - Hide the script routes unless dev tools are enabled.
  - Require a dedicated permission.
- **Acceptance criteria:**
  - [ ] In production mode, the `dev/*` endpoints return 404.
  - [ ] The `/scripts/*` routes are absent when dev tools are disabled.
- **Related:** —
- **Verified:** code-read (delegated)

#### JMAP-34 — Stop swallowing assessment creation failure when starting an initial assessment from the CRM
- **Severity:** Low
- **Journey stage:** enquiry
- **Where:** `careflow-api/src/crm/crm.service.ts:1107-1131`
- **Current behaviour:**
  - `startInitialAssessment` creates and links a PRE_ADMISSION service user in one transaction. It then calls `createSubmission` separately, and an empty `catch {}` discards any error.
  - The response says "Pre-admission service user created" even when no assessment exists. A repeat call returns "already has a service user" and still creates no assessment.
- **Root cause:** cross-module writes are not transactional, and errors are suppressed.
- **Why it matters:** the assessor finds no draft and the cause is invisible. This is minor, but it adds to stalled intake.
- **Enterprise fix:**
  - Create the submission in the same transaction (pass `tx`), or return a typed partial result.
  - On repeat calls, create the missing draft.
- **Acceptance criteria:**
  - [ ] If the template is missing, the endpoint returns an error and no orphan pre-admission service user remains, or it returns `assessmentCreated:false` with the reason.
- **Related:** JMAP-06
- **Verified:** code-read

#### JMAP-35 — Scope visit generation and job mutations by branch
- **Severity:** Medium
- **Journey stage:** scheduling
- **Where:** `careflow-api/src/service-user-visit-plans/service-user-visit-plans.controller.ts:48`, `:289`, `careflow-api/src/service-user-visit-plans/visit-plan-bulk-schedule.service.ts:188-227`, `careflow-api/src/scheduled-jobs/scheduled-jobs.controller.ts:51-82`, `careflow-api/src/schedule-runs/schedule-runs.controller.ts:121`
- **Current behaviour:**
  - Only `clear` calls `orgScope.assertServiceUserInScope`. Generate, activate and update do not.
  - Bulk `loadActivePlans` has no organisation-scope filter.
  - Scheduled-job mutations and `syncCarer` pass no actor, so there is no scope check.
  - A branch-scoped user could generate or modify rota for another branch (inferred).
- **Root cause:** scope enforcement is applied per method instead of by a guard or interceptor bound to the resource.
- **Why it matters:** cross-branch data access and changes. Branch isolation is an enterprise requirement.
- **Enterprise fix:**
  - Add a resource-scope guard that resolves the service user / job → location and checks it against the token scope on every route.
  - Make bulk queries scope-filtered.
- **Acceptance criteria:**
  - [ ] A Greenwich-only user calling generate on a Croydon service user gets 403.
- **Related:** —
- **Verified:** code-read (delegated)

### Out of scope / noticed elsewhere
- The super admin ends up with every permission, including `EXPLICIT_GRANT_PERMISSIONS` such as `billing.payroll_runs.approve` and `payroll.runs.close`. `ensureSuperAdminAllPermissions` grants them after the role seeding excluded them (`careflow-api/prisma/seeds/demo-office-users.seed.ts:250-273`; `careflow-api/prisma/seed.ts:739-756`, `:2981`).
- `/billing` has no route permission guard; it only redirects (`careflow-admin/src/router.tsx:2624-2641`).
- Invoice cadence pitfall: a period length other than 6–8 or 28–31 days applies no frequency filter (`careflow-api/src/billing/invoice-runs.service.ts:83-101`). This is surprising for testers.
- A care-plan review reminder job has no enable toggle and ignores `reminderHour` (`careflow-api/src/service-user-care-plans/care-plan-review-reminders.job.ts:17`).
- `api/src/employee-allocations` is equipment allocation, but it is named like carer allocation. It confuses navigation (`/employee/allocations`, `careflow-admin/src/router.tsx:1798-1803`).
- Scheduling "templates" are a placeholder page with no model (`careflow-admin/src/features/scheduling/pages/ScheduleTemplatesPage.tsx:6-24`), even though `ScheduleBuildSource.TEMPLATE` exists (`schema:7846`).
- The AI referral reply uses a default branch name, "Allfor Care", when no coverage row matches (`careflow-api/src/referral-mailbox/referral-automation.service.ts:650`). Customer-specific text sits in shared code, the same class of issue as JMAP-12.
