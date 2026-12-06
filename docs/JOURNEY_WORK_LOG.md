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
| **JRY** | 22 | 62 | 39 | 10 | 133 |
| **SSOT** | 8 | 19 | 12 | 1 | 40 |
| **JMAP** | 3 | 17 | 14 | 1 | 35 |
| **All** | 33 | 98 | 65 | 12 | 208 |

Walkthrough (6 Dec 2026), one fictional referral end to end: referral → enquiry → assessment booking → quote → acceptance → service user → initial assessment → visit plan activation → rota generation → allocation (UI crashed; done via the same API the dialog calls) → carer check-in and completion (carer API, seeded carer) → call-monitoring alerts → visit reconciliation → invoice run. Round 3 added care plan → carer tasks, medication → MAR, incident → CQC candidate, payroll set-up and recording a death (JRY-54..61). Round 4 added carer sickness and holidays against allocations, pre-employment compliance at allocation, and reconciliation approval and override (JRY-62..69). Round 5 added a carer safeguarding concern and the family portal (JRY-70..74). Round 6 added a live package change: amendment, weekly-hours gate and carer notice (JRY-75..77). Round 7 added carer medication recording (eMAR) for scheduled, PRN and controlled medicines (JRY-78..81). Round 8 added carer observations and complaints (JRY-82..84). Round 9 added access control for carers and branch-scoped office staff, and clock-out gates (JRY-85). Round 10 added leavers (JRY-86) and three parallel testers: workforce (JRY-87..99), finance (JRY-100..120) and scheduling operations (JRY-121..133).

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

### JRY-132 — Report generation results honestly in the plan preview
- **Severity:** Low
- **Where:** `GET …/generate-schedule-preview` vs `POST …/generate-schedule`
- **Current behaviour:** For 6–12 Dec preview said `visitsToCreate 28`; generate created 26 and skipped 2 (today's past visits). Re-running for 7–12 Dec: preview `visitsAlreadyExist 20, visitsSkippedSkip 4`, generate `visitsSkipped 20` (the 4 cancelled dates not counted). UI Regenerate rota 06–07 Dec at 16:38: preview "2 new visits to create", result toast "0 visits created; 6 existing visits synced".
- **Root cause / fix:** Preview and generate use different counting; share one calculation and the same buckets.
- **Acceptance criteria:**
  - [ ] Preview and generate report identical counts per bucket for the same range.
- **Verified:** API, UI (regenerate dialog and toast)

### JRY-133 — Show the address without repeating the postcode
- **Severity:** Low
- **Where:** UI visit page `/scheduling/visits/737c0664-…` → Visit details → Address
- **Current behaviour:** "AgentC-Test 3 Crooms Hill, London, SE10 8ER, SE10 8ER".
- **Fix:** Format from structured address fields once. **Acceptance:** postcode appears once.
- **Verified:** UI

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
