# Referral → paying service user: end-to-end journey and code review

Started 6 Dec 2026. A detailed review of every step from a referral arriving to the person being a paying service
user (first invoice issued and payment allocated). It was reviewed through three lenses in parallel:

- **user journey**: screens, navigation, handoffs and dead ends;
- **backend correctness**: state machines, data integrity, money, concurrency;
- **security, data protection, audit and tests**.

The findings were then merged and duplicates removed. The most severe claims were re-checked by hand against the
code (marked **Verified by hand**). Everything else was confirmed in code by the reviewing agent; items marked
**[Inference]** were not traced end to end.

Paths: `api/` = `careflow-api/src`, `admin/` = `careflow-admin/src`, `schema` = `careflow-api/prisma/schema.prisma`.
The `*-azure` copies were not reviewed.

Items already listed in `REFERRAL_AUTOMATION_REVIEW.md` (A1–A7, B1–B6, C1–C8, D1–D4) and
`careflow-admin/docs/IA_IMPROVEMENT_BACKLOG.md` (Tasks 1, 3–6) are not repeated.

Severity:
- **Critical**: money billed wrongly or lost, or personal or clinical data exposed across branches.
- **High**: wrong outcome for a person, a broken journey step, or a missing control.
- **Medium**: confusing, fragile, or wrong in some cases.
- **Low**: polish.

Each item has: where, current behaviour, root cause, enterprise fix, acceptance criteria, and source IDs from the
three lens reports (UX-n / BE-n / SEC-n, AUD-n, TEST-n, MAINT-n).

---

## Status at a glance (7 Dec 2026)

This table summarises the dated Status entries under each item in section 2. Those entries are the history and the detail: read them for how each fix works, its tests and its live checks. "Fixed" means the review's enterprise fix is in place, and "What's left" lists any follow-ups that were found. Items with no Status entry are "Not started", shown with the batch they are planned for. "Not scheduled" means the item is not yet planned into a batch. Commits are on the branch or batch named (API commit / admin commit).

| RP | Severity | Title (short) | Status | Batch or branch | Key commits | What's left |
|---|---|---|---|---|---|---|
| RP-01 | High | Two referral and quote systems | Not started | Batch 6 (one referral model) | — | All of it |
| RP-02 | High | Referral inbox not limited by branch | Fixed | `journey-access` | API `672a18d`; admin `99ae685d` | Triage role for unplaced emails (product decision) |
| RP-03 | Medium | Inbound emails trusted without sender authentication | Not started | Not scheduled | — | All of it |
| RP-04 | Medium | Referral automation duplicates and unaudited sends | Not started | Not scheduled | — | All of it |
| RP-05 | High | Enquiry stage free-form | Fixed | Batch 4 (`journey-readiness`) | API `93aba9c8`; admin `7a60e4d8` | — |
| RP-06 | High | More than one accepted quote | Fixed | Batch 4 | API `9ad32766`; admin `597e0255` | Billing a re-quote for a person already billed from an earlier version (amendment flow; see RP-19) |
| RP-07 | High | Quote approval self-service; rates unversioned | Fixed | Batch 5 (`journey-financial-controls`) | API `872d2a88`; admin `71c67d25` | — |
| RP-08 | Medium | Quote expiry, legacy quote writes, client-confirmed funding | Not started | Not scheduled | — | All of it |
| RP-09 | Medium | Booked assessment counted as assessed | Fixed | Batch 4 | API `9c8beee6`; admin `53d64667` | — |
| RP-10 | High | Five ways to convert | Fixed | Batch 4 | API `a029d92`, `4315fa53`; admin `d5fe1780`, `89836235` | — |
| RP-11 | High | Conversion can create two people | Fixed | Batch 4 | API `6497619` | — |
| RP-12 | Critical | No care-start readiness check | Fixed | Batch 4 | API `f135ef6`, `8def1b0`, `a89cf73` (+ RP-60 to RP-63); admin `3da94379`, `4939e04d`, `9a33d50e` | ON_HOLD / PENDING are still rostered; gates are not re-checked when funding ends mid-care; each evaluation loads all charge cards (cache if volumes grow) |
| RP-13 | Medium | Conversion side effects fail silently | Fixed | Batch 4 | API `55b1e366` | — |
| RP-14 | Medium | Two contradicting draft care packages | Fixed | Batch 4 | API `55b1e366`; admin `2029d3a7` | — |
| RP-15 | Medium | IA journey not linked to the enquiry; legacy IA in nav | Not started | Batch 8 (findability) | — | All of it (the origin link exists since RP-10) |
| RP-16 | High | No onboarding tracker | Fixed | Batch 4 | API `f459707c`; admin `38e4f001` | Steps after Active (first visit, first invoice, first payment) and billing frequency are not tracker steps yet |
| RP-17 | Low | Same things named differently | Not started | Batch 8 | — | All of it |
| RP-18 | Critical | Invoices use today's funding | Fixed | `journey-fixes` | API `e655cc4`, `a548503`, `f471ab5` | — |
| RP-19 | Critical | Accepted quote never reaches billing | Partly fixed | `journey-pricing` + integration | API `19d7872`, `2db2c07`, `72bb0b6`, `72607aa`, `6eb639a`; admin `9d7be114`, `0708fb57` | See "Current status" under RP-19 |
| RP-20 | High | Funding status set directly; status changed directly | Fixed | Batch 5 (`journey-financial-controls`) | API `bcce2767`; admin `35003647` | Approved lines' terms still editable without approval (RP-65) |
| RP-21 | Medium | Split percentages | Fixed | `journey-pricing` + integration | API `3b0c807`, `9b7dccc`, `2aefe66`; admin `83187195` | — |
| RP-22 | Critical | Same visit invoiced twice | Fixed | `journey-fixes` | API `55bfcdb`, `7c64e9d` | — |
| RP-23 | Critical | Exception lines become £0 lines | Fixed | `journey-fixes` | API `d16375d`; admin `be3f968f` | — |
| RP-24 | High | Invoiced visits can be re-priced | Fixed | `journey-fixes`; batch 5 backfill | API `0815bce`, `58a7021`, `9ffbcd5`, `aed07805` | — |
| RP-25 | High | Run status changes not atomic | Fixed | `journey-fixes` | API `24b7810`; admin `4414f117` | — |
| RP-26 | High | Runs sent unlocked; resend broken | Fixed | `journey-fixes` | API `24b7810`, `4387763`, `fc756eb`; admin `c2f7abd9` | — |
| RP-27 | High | Invoices cannot be corrected | Fixed | Batch 5 (`journey-financial-controls`) | API `c2157a53`; admin `0f6d7491` | Refunds of money already paid |
| RP-28 | High | Multi-funder split by name | Fixed | Integration | API `2aefe66` | — |
| RP-29 | Medium | Run silently leaves out other cadences | Partly fixed | `journey-pricing` + integration | API `6796a37`, `9a0eed8`, `0022ae8`; admin `4d0fbb74`, `fe344c23` | See "Current status" under RP-29 |
| RP-30 | Medium | Private client invoices as CSV | Not started | Batch 8 | — | All of it |
| RP-31 | Medium | Billing exceptions not fixable | Not started | Batch 8 | — | All of it |
| RP-32 | Medium | Invoice reads write; dates fixed at draft | Not started | Not scheduled | — | All of it |
| RP-33 | Low | Invoice run tidy-ups | Not started | Batch 8 | — | All of it |
| RP-34 | High | Payments allocated to a whole run | Fixed | Batch 5 (`journey-financial-controls`) | API `7b625529`; admin `dd080547` | Reminders; per-payer payment terms |
| RP-35 | High | Payment allocation race; hard delete | Fixed | Batch 5 (`journey-financial-controls`) | API `4cd4eb31`; admin `d75914fe` | — |
| RP-36 | Medium | Payments pages not in navigation | Not started | Batch 8 | — | All of it |
| RP-37 | High | No maker/checker on money | Fixed | Batch 5 (`journey-financial-controls`) | API `4eccec05`; admin `eb64dbaf` | — |
| RP-38 | Critical | IA not branch-scoped | Fixed | `journey-access` | API `ad4e356` | Other per-person modules rely on the route guard only; two-branch e2e (RP-45) |
| RP-39 | High | Service user writes and funding not branch-limited | Fixed | `journey-access` | API `a79f2d5` | Key worker / named nurse targets not branch-checked; two-branch e2e (portal-accounts list now filtered in the service) |
| RP-40 | High | Billing has no branch scope | Fixed | Integration | API `d3b29ba`, `780c38f`; admin `1d4fcab3` | — |
| RP-41 | High | Key-safe codes stored in plain text | Fixed | `journey-access` | API `0705157`; admin `eebf202f` | Legacy DOM Care / legacy IA `doorCode` still plain text; key rotation (RP-44) |
| RP-42 | High | IA pictures served publicly | Partly fixed (service user files done) | `journey-access` | API `7f32bb1` | Staff and recruitment files behind authenticated downloads; UUID filenames |
| RP-43 | High | No retention, erasure or lawful basis | Not started | Batch 7 (audit and data protection) | — | All of it |
| RP-44 | Medium | Platform hardening | Not started | Batch 7 | — | All of it |
| RP-45 | Critical | No tests prove authorisation and branch scope | Partly fixed | `journey-access` | API `fb8266d`, `efb3ff5` | See "Current status" under RP-45 |
| RP-46 | High | Lifecycle services have no service-level specs | Not started | Not scheduled | — | All of it (batch 4 added specs for every service it touched) |
| RP-47 | Medium | Very large services, duplicated logic | Not started | Not scheduled | — | All of it |
| RP-48 | Low | Dates in UTC / server time; enquiry delete leaves links | Not started | Batch 8 | — | All of it |
| RP-49 | High | Referral inbox not in the central audit log | Not started | Batch 7 | — | All of it |
| RP-50 | High | Billing audit outside the central log | Not started | Batch 7 | — | All of it |
| RP-51 | Medium | Audit log protected only in code | Not started | Batch 7 | — | All of it |
| RP-52 | Medium | Bulk approve reports skipped visits as approved | Not started | Batch 8 | — | All of it |
| RP-53 | Medium | Line-level invoice exceptions not visible | Not started | Batch 8 | — | All of it |
| RP-54 | Low | Out-of-scope "not found" still shows the header | Not started | Batch 8 | — | All of it |
| RP-55 | Medium | Two specs fail on main | Not started | Not scheduled | — | Both specs still fail (`secret-fields.spec`, `survey-audience-migration.spec`) |
| RP-56 | High | Referrer treated as family / next of kin | Fixed | Batch 4 | API `0e6f922`; admin `8fd0a17f`, `d5fe1780`, `d3c7565e` (RP-64) | — |
| RP-57 | Medium | Private payer account not editable | Not started | Not scheduled | — | All of it |
| RP-58 | High | Private payer accounts readable by ID across branches | Fixed | Integration | API `780c38f` | Edit payer action (RP-57) |
| RP-59 | Medium | Search catalogue missed care-start settings | Fixed | Batch 4 | admin `37f922b2` (regenerated again in `38e4f001`) | — |
| RP-60 | High | Edit page status change bypassed the not-ready dialog | Fixed | Batch 4 | API `dfcd11db`; admin `756a1b9a` | — |
| RP-61 | Low | Run-on refusal message | Fixed | Batch 4 | API `05a6103b`; admin `504391fe` | — |
| RP-62 | High | Charge card check passed on an organisation default | Fixed | Batch 4 | API `76796856` | Whether billing should refuse a lapsed or draft explicit card |
| RP-63 | High | Managers could not start care from the record | Fixed | Batch 4 | API `b3a9ef79`; admin `91106243` | — |
| RP-64 | Low | Professional contacts table missing fields | Fixed | Batch 4 | admin `d3c7565e` | — |
| RP-65 | High | Approved funding terms editable without approval | Not started | Not scheduled (found in batch 5) | — | All of it |
| RP-66 | High | Visit override reason, false success, bill-window charge changes | Not started | Not scheduled (found in batch 5) | — | All of it |
| RP-67 | Medium | Overlapping runs; invoice numbers at draft | Not started | Not scheduled (found in batch 5) | — | All of it |
| RP-68 | Medium | Quote rounding and VAT vs invoices | Not started | Not scheduled (found in batch 5) | — | All of it (VAT decision) |
| RP-69 | High | Four-weekly people never on a run | Not started | Not scheduled (found in batch 5) | — | All of it |
| RP-70 | Medium | Test files are never type-checked | Not started | Not scheduled (found reviewing batch 5) | Batch 5 test files fixed: API `017d1607` | The rest of the code base, and a CI check |
| RP-90 | Critical | Any coordinator could wipe every branch's rota through a dev endpoint | Fixed | Hotfix `hotfix-rota-reset` | API `ca26fe61`, `4190d8c1`, `7de36983`; admin `b6020a48`, `47075dab`, `5b81dadc` | Sibling bulk deletes listed under RP-90 (hours requests delete-all first) |
| RP-91 | Critical | A one-branch Branch Admin could take over the company by renaming a role (QA-V4-001) | Fixed | Hotfix `hotfix-roles-visit-reset` | API `f08402ef`, `acb45170`; admin `9d61a5a6`, `9999972d` | Survey owner routing and socket rooms still use role names (routing, not privilege); decide whether role permissions must nest |
| RP-92 | High | "Reset to planned" hard-deleted a visit's care evidence, SOS alerts and pay record (JRY-183) | Fixed | Hotfix `hotfix-roles-visit-reset` | API `8535e9aa`; admin `a9f51ad8`, `91cc7c82` | Single-task reset and consent delete: fixed in RP-93 / RP-94; confirm defaults (on, 72 h) |
| RP-93 | High | Resetting one visit task deleted its record and soft-deleted the visit's MAR and observations; anyone with housekeeping complete could do it | Fixed | Hotfix `hotfix-task-reset-consent` | API `4131a212`; admin `bea3fb73` | The carer app still learns of a reset task through job metadata `taskResets` (unchanged) |
| RP-94 | High | "Unmark" consent hard-deleted the visit's consent-to-care record with no reason, actor, audit or branch check | Fixed | Hotfix `hotfix-task-reset-consent` | API `4131a212`; admin `bea3fb73` | A carer re-recording consent on the same delivery still overwrites the record in place (next batch) |
| RP-95 | Medium | A carer's attendance verification was overwritten by the next delivery after a visit reset | Fixed | Hotfix `hotfix-task-reset-consent` | API `4131a212` | — |
| RP-96 | High | Tests that should have caught batch 5 and journey regressions were not running or checked behaviour that no longer exists | Fixed | Batch 5 merge | API and admin: see the RP-96 entry | `pay-card-conflicts.int-spec.ts` (payroll, already failing on main) |
| RP-97 | High | Finished work on GitHub branches never reached main (inspector read-only access, survey responses for outside people, visit medicines, staff script, calendar week view) | Fixed | Branch recovery 2026-12-10 | API and admin: see the RP-97 entry | — |

---

## 1. The journey as built

| # | Stage | Screen / route | How the user gets there | Handoff to next step | Verdict |
|---|---|---|---|---|---|
| 1a | Email referral | `/crm/referral-inbox` | Sidebar CRM › Referral inbox (also under Service Users) | "Create enquiry" → `/crm/$id` | OK |
| 1b | Manual enquiry / referral | `/crm/new`, `/crm/new?kind=REFERRAL` | Board header buttons | Opens enquiry detail. Duplicate check covers enquiries and service users. | OK |
| 1c | Per-person referral (REF-…) | Profile › "Referral & Quotes" tab | Only from inside an existing service user | **None.** Not linked to CRM, activation, funding or billing. | **BROKEN** (RP-01) |
| 2 | Enquiry board / detail | `/crm`, `/crm/$id` | Sidebar CRM › Enquiry | Stage stepper plus three separate convert actions. Cards show no quote or IA status. | FRICTION (RP-05, RP-09) |
| 2 | Quotation | `/crm/$id/quotes/...` | Enquiry header "New quote" | Send → OFFER. Accept → "Create service user" page. | OK |
| 3 | Convert to service user | Five different routes (RP-10) | Enquiry actions, quote bar, board drag to Won | Only the quote route shows a checklist. The Add-SU route returns to CRM, not the new record. | **BROKEN** |
| 4 | Initial assessment | `/service-users/initial-assessment?serviceUserId=` | Enquiry, profile, list, sidebar (which still shows "Legacy") | Activation panel → visit plan. No link back to enquiry or quote. | FRICTION (RP-15, RP-17) |
| 4 | Setup checklist | `/checklist` | Sidebar | Organisation-wide totals, not a per-person onboarding tracker | FRICTION (RP-16) |
| 5 | Funding + charge card | Profile tabs 16 and 17 of 19 | Dashboard checklist or tab strip | Nothing carried over from the accepted quote; everything re-keyed | **BROKEN** (RP-19) |
| 6 | Visit plan → rota → visits | `/service-users/$id/visit-plan`, Scheduling | Quote conversion draft, IA-review draft | Two drafts possible. Activation never checks IA, funding or charge card. | **BROKEN** (RP-12, RP-14) |
| 7 | Visit reconciliation | `/billing/visit-reconciliation` | Sidebar **Care Operations** (not Finance) | Exceptions shown as badges with no fix link | FRICTION (RP-31) |
| 7 | Invoice run | `/billing/invoice-runs[/$id]` | Sidebar Finance | Calculate → Approve → Lock → Mark sent. "Resend" always errors. Monthly runs drop weekly clients silently. | **BROKEN** (RP-26, RP-29, RP-30) |
| 7 | Service user invoices | `/billing/service-user-invoices` | **Not in sidebar or billing tabs** | — | FRICTION (RP-36) |
| 7 | Payments | `/billing/payments` | **Not in sidebar.** Only via dashboard links; a "Soon" item sits where users would look. | Allocates to a whole run, not to a person's invoice | FRICTION (RP-34, RP-36) |

### Lifecycles as actually implemented

- **Enquiry stage** (`api/crm/crm-workflow.util.ts:17-23`)
  - Any stage can move to any other stage. NEW→WON and WON→LOST are both allowed.
  - The only guard is that LOST needs a reason.
  - Five other code paths change the stage without the stage-change audit:
    - quote create (`quotations.service.ts:1278`);
    - quote send (`:1770`);
    - quote decline (`:2413`);
    - legacy reconcile (`:3197`);
    - referral reply (`referral-automation.service.ts:898`).
  - Accepting a quote does **not** set WON.
- **ServiceUserReferral** (`referral-workflow.util.ts:72-80`)
  - Open → anything except NEW. Closed → UNDER_REVIEW only.
  - No side effects, and no link to anything else.
- **EnquiryQuotationVersion** (`quote-workflow.util.ts`)
  - DRAFT→PENDING_APPROVAL or straight to APPROVED → SENT → ACCEPTED / DECLINED / CHANGES_REQUESTED / EXPIRED.
  - Transitions are atomic.
  - EXPIRED is set lazily, when the list is read.
- **Service user**
  - PRE_ADMISSION is created from the enquiry. ACTIVE is set only by `crm.service.ts activateServiceUser`, with no readiness check.
  - PRE_ADMISSION counts as `isActive` (`service-user-active-flag.util.ts:8-14`).
- **Initial assessment**
  - DRAFT → IN_PROGRESS → SUBMITTED → REVIEWED.
  - `evaluateCareActivation` is used for display only (`initial-assessments.service.ts:2392`).
- **Visit plan**
  - DRAFT/SUSPENDED → ACTIVE, and other active plans are ENDED.
  - No check on service user status, IA, funding or charge card.
- **Invoice run**
  - DRAFT → CALCULATING → EXCEPTION_FOUND / READY_FOR_REVIEW → APPROVED → LOCKED → SENT → PART_PAID / PAID.
  - Approve also accepts EXCEPTION_FOUND. `markSent` also accepts APPROVED, which skips lock.
  - DISPUTED is never written.
  - There is no void, credit note or reopen.
- **Payment**
  - Allocated to a whole invoice run, not to a per-person or per-payer invoice.

### Where users get lost (plain summary)

1. **Two referral systems.**
   - CRM enquiries are one; the "Referral & Quotes" tab on each person is a second, separate one.
   - A person converted from CRM opens their profile and sees "No referral recorded".
2. **Five ways to convert an enquiry, each with different results.**
   - One way silently drops the address and contact.
   - One creates an Active person with no quote, assessment or funding.
3. **Nothing says "this person is ready for care" or "ready to bill".**
   - Problems surface weeks later as invoice-run text exceptions, with no link to fix them.
4. **The agreed quote price never reaches billing.**
   - Funding and charge card are re-keyed by hand, so the first invoice can differ from the quote.
5. **After conversion the person drops off CRM, and no onboarding tracker replaces it.**
   - The only "checklist" is organisation-wide.
6. **The final steps are hard to find.**
   - Payments and per-person invoices have no menu entry.
   - "Resend" always errors.
   - A monthly run silently leaves out new (weekly-default) clients.

---

## 2. Findings

### A. Referral intake and the referral model

#### RP-01 — High — Two separate referral and quote systems that never meet
- **Sources:** UX-1, BE-21, MAINT-2.
- **Where:**
  - schema:16328 `ServiceUserReferral` and schema:16419 `CareQuotation` (neither has an `enquiryId`);
  - schema:17134 `Enquiry` and schema:17373 `EnquiryQuotation*`;
  - `api/service-user-referrals/*` has no reference to enquiries;
  - `admin/features/service-users/referrals/components/ServiceUserReferralsTab.tsx:593-625`.
- **Current behaviour:**
  - CRM has the full pipeline: enquiry or referral, quote versions, approval, PDF, acceptance, conversion.
  - Every service user profile also has a "Referral & Quotes" tab with its own referral statuses (NEW…WITHDRAWN) and its own quotation engine, with separate pricing (`referral-workflow.util.ts` against `quote-pricing.util.ts`).
  - Neither system reads the other. A person converted from a CRM referral with an accepted CRM quote sees "No referral recorded" and "No quotations".
  - The same person can have an ACCEPTED CRM quote at £24/h and an ACCEPTED CareQuotation at £26/h.
- **Root cause:** Two domain models were built for one business object, with no shared identity.
- **Enterprise fix:**
  - Make CRM `Enquiry` (kind REFERRAL) the only referral record, and `EnquiryQuotation` the only quote engine.
  - Record a re-referral as a new Enquiry linked to the existing service user (`existingServiceUserId`).
  - Make the profile tab a read-through view of the enquiries and quotes linked to the person, with "New referral" opening `/crm/new?serviceUserId=`.
  - Migrate `ServiceUserReferral` / `CareQuotation` rows, with their events, into Enquiry / EnquiryQuotation, then remove the old models, endpoints and screens.
- **Acceptance criteria:**
  - One table backs every referral; the old models are gone after migration, and a migration report reconciles counts and totals.
  - A converted person's profile shows their enquiry, accepted quote (version and price) and referral source.
  - "New referral" from a profile creates an enquiry that appears on the CRM board.

#### RP-02 — High — The referral inbox is not limited by branch
- **Sources:** SEC-5.
- **Where:**
  - `api/referral-mailbox/referral-mailbox.service.ts:1248-1294`: `list` (`take: 200` across all mailboxes), `get`, `attachmentFile`, `attachmentText`;
  - `readEmail`, `dismiss`, recheck, and `sendReply` (controller :180);
  - `referral-automation.service.ts:183-260` `updateSettings` (standard rates and coverage for any `locationId`).
  - **Verified by hand:** the service has no `OrgScope` / `InScope` calls.
- **Current behaviour:**
  - A branch-A coordinator with `crm.read` can read every referral email and attachment in the company: discharge summaries, diagnoses, safeguarding details.
  - A branch-A manager can send or dismiss branch-B replies and change branch-B private rates.
  - `ReferralEmail.locationId` and `ReferralMailbox.defaultLocationId` exist but are never used to control access.
- **Root cause:** The module was never brought under `OrgScopeService`.
- **Enterprise fix:**
  - Filter by `locationId ∈ scope OR mailbox.defaultLocationId ∈ scope`. Unplaced emails are visible only to company-wide users or a nominated triage role.
  - Check scope on every `:id` route.
  - Run `assertLocationAccess` for each rate and coverage row in settings.
  - Require a new organisation-level `crm.mailboxes.manage` permission to connect or remove a mailbox.
- **Acceptance criteria:**
  - A branch user sees only their branches' emails.
  - Cross-branch `:id` routes return 404.
  - Editing rates for a branch the user does not hold returns 403.
- **Status (2026-12-06):** Fixed in API commit `672a18d` (mechanism `e95be5d`, meta-test `fb8266d`) and admin commit `99ae685d` (branch `journey-access`).
  - **What changed:** `OrgScopeService.referralEmailScopeWhere` / `assertReferralEmailInScope`: an email belongs to its `locationId` or, while unplaced, its mailbox's `defaultLocationId`; unplaced emails with neither are company-wide only (no separate triage role was introduced; company-wide users are the triage group). The list is filtered with it; every `emails/:id/**` route (detail, attachment, attachment text, read again, check again, reply, create enquiry, dismiss) declares `@ReferralEmailScope` (404 across branches) and the services check again (`readEmailForUser`, `sendReplyForUser`, `processForUser`, `get/attachmentFile/attachmentText/createEnquiry/dismiss(actor, …)`). Create enquiry also checks the chosen `locationId`.
  - **Settings:** `GET /referral-mailbox/settings` shows a branch user only their branches' coverage and standard rates plus the all-branches default. `POST` refuses (403, message lists what) changes to another branch's rate or coverage, to the all-branches rate, or to the automation settings that apply to every branch; unchanged values the screen re-sends are not counted (`referral-settings-scope.util.ts`).
  - **Permission:** new organisation-level `crm.mailboxes.manage` (migration `20270302090000_referral_mailbox_manage_permission`, seed, "Manage referral mailboxes" responsibility) now guards connect (Gmail, Microsoft), add IMAP / webhook, change, folders, test, on/off, webhook address, remove, turn all off and label; given to Admin and Super Admin. Holders (or company-wide users) may also change the all-branch automation. The admin shows the Mailboxes controls only to holders (referral and recruitment inbox).
  - **Tests:** `referral-mailbox.scope.spec.ts` (14 cases) — list filter incl. no-branch and company-wide; six per-email paths 404 with nothing read or written; reply / check again 404; settings filtering; 403 for other branches' rates and coverage, all-branches rate and automation; unchanged screen save allowed; `crm.mailboxes.manage` allowed.
  - **Left:** a nominated triage role for unplaced emails (if wanted) is a product decision; the background pipeline (auto-reply, auto-enquiry) runs without a user, as before (RP-04).
- **Status update (2026-12-06, second pass):** admin commit `fb06206b`: the settings dialog offers a branch user only their own branches' rates and coverage (everything else read-only with a note) and saves only those rows.

#### RP-03 — Medium — Inbound emails trusted without sender authentication; follow-ups linked by headers alone
- **Sources:** SEC-13.
- **Where:** `connectors/inbound-webhook.ts`, `connector.types.ts:85-86`; `referral-mailbox.service.ts:893-929`; replies go to Reply-To / From (`referral-automation.service.ts:776-777`).
- **Current behaviour:**
  - No SPF, DKIM or DMARC result is read.
  - Any email whose `References` / `In-Reply-To` matches a thread is merged as a follow-up, whoever sent it. Its facts are re-extracted and the decision re-run.
  - A spoofed "hospital discharge" email can create an enquiry and an auto-approved quote.
- **Root cause:** Message identity is trusted at face value.
- **Enterprise fix:**
  - Record the authentication result for each email (Gmail, Graph, IMAP `Authentication-Results`, Brevo).
  - Allow automatic enquiry, quote or reply only for senders that pass DMARC; everything else goes to manual triage.
  - Merge facts from a follow-up automatically only when the sender matches the thread participants.
- **Acceptance criteria:**
  - A spoofed or unauthenticated email never triggers automation.
  - A follow-up from a different domain is flagged for staff, not merged.

#### RP-04 — Medium — Referral automation: duplicate enquiries possible, and an unsafe identity for automated actions
- **Sources:** BE-22, BE-23, SEC-12, AUD-4.
- **Where:**
  - `referral-automation.service.ts:291-313` (in-memory `running = new Set`);
  - `:519-553` creates the enquiry, `:658-680` writes `enquiryId` back later;
  - `:838-923` sends the reply;
  - `:962-967` `systemActor`.
- **Current behaviour:**
  - The per-email lock only works within one process. A scheduled run on one replica and "Check again" on another can both create an enquiry.
  - A crash between `crm.create` and the `enquiryId` write-back makes another enquiry on the next run.
  - After a successful provider send, a later failure clears `replyClaimedAt`, so the reply can be sent twice.
  - `recordEmailedFromMailbox` errors are swallowed. The quote PDF reaches the referrer, but the version stays APPROVED, not SENT.
  - A manual "NO" reply on an email linked to an existing enquiry can close that enquiry as LOST, with no audit. **[Inference]**
  - Automated actions run as `{permissions: [], assignedLocationIds: undefined}` for `mailbox.connectedById`, which resolves to **company-wide** scope and is recorded as that person's action, even if they have left. Auto-approved quotes record that person as the approver.
- **Root cause:** Locking is process-local, there is no outbox for external sends, and there is no service principal.
- **Enterprise fix:**
  - Claim work in the database (`processingClaimedAt` with a lease, or `pg_advisory_xact_lock`).
  - Create the enquiry and write `enquiryId` in one transaction before any external call.
  - Use an outbox for sends: record the provider message ID immediately and never release the claim after a send succeeds.
  - Add a first-class "Referral automation" system principal (`accountKind: 'system'`), scoped to the mailbox's branch, with explicit permissions. Audit it as `actorType: SYSTEM`.
  - Refuse to run when the mailbox owner is inactive.
- **Acceptance criteria:**
  - Concurrent or crash-interrupted processing produces exactly one enquiry.
  - A forced error after send never produces a second send.
  - A quote whose PDF was emailed is always SENT.
  - Automated actions show the system actor, limited to the mailbox branch.

### B. Enquiry and quotation lifecycle

#### RP-05 — High — Enquiry stage is free-form: Won without a service user, Won reopened or marked Lost while the person is Active, stage drifts from reality
- **Sources:** BE-17, UX-2, UX-9, UX-12, UX-16, SEC-20.
- **Where:**
  - `api/crm/crm-workflow.util.ts:17-23` (**verified by hand**) and `crm.service.ts:747-800`;
  - the other stage writers listed in §1;
  - admin `EnquiryBoardPage.tsx:294-297`, `EnquiryDetailPage.tsx:579, 587-595`;
  - `QuoteServiceUserPage.tsx:372`, `QuoteSummaryCard.tsx:104`.
- **Current behaviour:**
  - Any stage can move to any stage.
  - A user without `service_users.create` drags a card to Won and it moves, with no conversion and no handover.
  - Once a PRE_ADMISSION person is linked and the stage is WON, the UI treats them as "already active". It hides "Make service user active", so the person is stuck in pre-admission for good.
  - A converted enquiry can be marked Lost while carers still visit. Win-rate KPIs then disagree with the client list.
  - Starting the IA leaves the enquiry in NEW, and an accepted quote stays in "Quote sent".
  - The board shows no Accepted or IA status, and has no "Won – not converted" filter.
- **Root cause:**
  - There is no stage policy: stage is a hand-set field with several writers.
  - The UI infers that a person is active from the enquiry stage, because the Enquiry DTO does not include the service user's status.
- **Enterprise fix:**
  - Add one `EnquiryStageService.transition(enquiry, to, cause)` with a transition table and guards. It is the only writer of `stage` and always writes an event and audit row.
  - WON is allowed only through conversion (linked service user plus accepted quote, or an LA commissioning confirmation).
  - Once converted, WON is terminal. "Lost after start" becomes a service user discharge that also writes an enquiry event.
  - Reopening needs a manager and a reason.
  - Milestones move the stage: IA started or assessment booked → ASSESSMENT; quote accepted → an "Accepted, awaiting start" sub-status.
  - Return `convertedServiceUserStatus` on the Enquiry presenter, and drive `alreadyActive` / `serviceUserDue` from it.
  - A user without create permission who drops a card on Won raises a "Request conversion" task (role-tasks).
- **Acceptance criteria:**
  - `POST /crm/:id/move {stage: WON}` without conversion returns 400.
  - Moving away from WON while the linked person is ACTIVE returns 409 with guidance.
  - A grep finds no `stage:` writes outside the service, and transition tests cover every pair.
  - WON with a PRE_ADMISSION person shows "Make service user active".
  - Board chips show quote and IA status, and a filter lists won-but-not-active.

- **Status (2026-12-06, batch 4): Not fixed** — batch 4 stopped after RP-12, RP-11, RP-10 and RP-56. Groundwork now in place: the enquiry presenter returns `convertedServiceUser` (status), conversion is the only path the admin uses to reach Won, and the board no longer moves a card to Won for users who cannot convert.
- **Status (2026-12-06, batch 4, continued): Fixed** (API and admin; board chips for quote / IA status are covered by the onboarding stage on Won cards, RP-16). Migration `20270305050000_enquiry_reopen_permission`.
  - **One transition service:** `EnquiryStageService` (`src/crm/enquiry-stage.service.ts`) is the only writer of `Enquiry.stage` and `stageChangedAt`.
    - It applies the pure table in `src/crm/enquiry-stage.policy.ts`.
    - It writes with a compare-and-set on the stage it read, so a concurrent change gets 409 `ENQUIRY_STAGE_CHANGED_MEANWHILE`.
    - It always writes a "Moved to X" timeline event naming the cause, and an audit row: `enquiry_stage_changed` with `metadata.cause` (and `system: true` for automation), or `enquiry_reopened` with the reason.
    - Writers moved onto it: hand move, conversion (Won), quote created (contact made), quote sent, quote accepted, quote declined (Lost), legacy quote reconcile, and the referral reply. The referral reply had swallowed every error. It now records "Stage not updated after reply" on the timeline and logs a warning, so the already-sent reply is never retried as a second email. `canMove` (any stage to any stage) is gone.
  - **Rules:**
    - Won only through conversion: `/move` to Won → 400 `ENQUIRY_WON_NEEDS_CONVERSION`, which tells staff to use Convert or Request conversion.
    - Won is terminal: any move → 409 `ENQUIRY_WON_TERMINAL`, which tells staff to discharge the person instead.
    - A lost enquiry moves only when reopened: `/move` → 409 `ENQUIRY_LOST_REOPEN`. `POST /crm/enquiries/:id/reopen` needs `crm.enquiries.reopen` (granted to Super Admin, Admin, Registered Manager, Manager), a reason of at least 10 characters and an open stage. It clears the lost reason, and the old one is kept in the audit row's old values.
    - Lost by hand, by a declined quote or by a declined referral, always with a reason code.
    - Milestones move forward only and never out of Won or Lost. A milestone that does not apply is skipped and never fails the action behind it. The milestones: contact made (quote created, referral reply), assessment booked (enquiry `assessmentAt` set), initial assessment started (Start initial assessment), quote sent, quote accepted.
  - **Request conversion:** `POST /crm/enquiries/:id/request-conversion` (`crm.manage`) raises one `RoleTask` (`sourceType ENQUIRY_CONVERSION_REQUEST`, link `/crm/:id`, due in 2 days, at the enquiry's branch) for each active role that holds both `crm.manage` and `service_users.create`. It does this once while a request is open, writes a timeline event and audits `enquiry_conversion_requested`. Conversion marks those tasks DONE in its transaction.
  - **Admin:**
    - Board: a refused drop shows the server's reason ("Move refused: …"). Dropping on Won without `service_users.create` opens Request conversion. A lost card dropped on an open column opens Reopen (reason, stage) for managers; for others the server refuses with its reason.
    - Enquiry page: Won shows "Converted to a service user, so the stage no longer changes…" and no stage controls. Lost shows Reopen enquiry for managers. People without create permission get Request conversion instead of a disabled Mark as won.
  - **Tests:** `enquiry-stage.policy.spec.ts` (every pair of stages for every cause, with and without the reopen permission: 864 cases against an independently written rule; refusal wording; a source scan proving `enquiry-stage.service.ts` is the only file that writes `stageChangedAt` or sets `stage` on an enquiry). `crm.service.spec.ts` (lost via the service with compare-and-set, event and audit; hand moves between open stages but never to Won; Won terminal; lost needs reopen, 403 without permission, short reason 400, reopen clears the lost reason and audits; request conversion raises one task per role, only once; conversion writes Won with cause CONVERSION and closes the tasks). Admin `EnquiryBoardPage.test.tsx` +3 (refused move shows the reason; drop on Won without permission requests conversion; lost card asks to reopen with a reason).
  - **Live (API :3510) as om.greenwich**, on new enquiry "Stage Rules" (`7649016c-78ea-4ec7-bf60-6cf4f1bb9186`):
    - `/move` WON → 400 `ENQUIRY_WON_NEEDS_CONVERSION`.
    - Booking the assessment → Moved to ASSESSMENT ("Assessment booked", cause ASSESSMENT_BOOKED).
    - By hand to CONTACTED, then Lost (Price), then `/move` NEW → 409 `ENQUIRY_LOST_REOPEN`.
    - Reopen with a short reason → 400. A proper reason → ASSESSMENT, timeline "Reopened: …", audit `enquiry_reopened` with the reason.
    - Request conversion → 4 tasks (one per role that can convert).
    - Won enquiry ENQ-2026-0004 `/move` LOST → 409 `ENQUIRY_WON_TERMINAL`.
  - **Effect on staff:** nobody can drag a card to Won, out of Won, or out of Lost any more. Managers reopen lost enquiries with a reason, and coordinators without create permission request conversion.

#### RP-06 — High — More than one "accepted" quote per enquiry; quote acceptance not tied to the enquiry
- **Sources:** BE-13.
- **Where:** `quotations.service.ts:1225-1228, 1704, 2032-2049, 2377-2400`; `EnquiryQuotation.isCurrent` has no partial unique index.
- **Current behaviour:**
  - An enquiry can have several quotations, and each can be accepted.
  - An ACCEPTED V1 can be revised to V2 and accepted again, leaving two ACCEPTED versions.
  - Acceptance does not check whether the enquiry is LOST, or `validUntil`.
  - Each accepted version can create its own draft care package.
- **Root cause:** "Accepted" is stored per version, not as one agreement on the enquiry.
- **Enterprise fix:**
  - Add `Enquiry.acceptedQuotationVersionId` (unique), set atomically when a quote is accepted.
  - Acceptance supersedes every other open or accepted version across all quotations on the enquiry.
  - Revising an accepted version creates an amendment, which supersedes the old one on acceptance.
  - Enforce one current quotation with a partial unique index.
  - Refuse acceptance on a LOST enquiry.
- **Acceptance criteria:**
  - At most one ACCEPTED version per enquiry, enforced in the database.
  - Conversion uses `acceptedQuotationVersionId` only.

- **Status (2026-12-06, batch 4): Not fixed** — batch 4 stopped after RP-12, RP-11, RP-10 and RP-56.
- **Status (2026-12-06, batch 4, continued): Fixed.** Migration `20270305060000_one_accepted_quote`.
  - **The database holds the rule:**
    - `EnquiryQuotationVersion.enquiryId` is backfilled, and a `BEFORE INSERT/UPDATE` trigger fills it from the quotation, so code cannot forget or forge it.
    - Partial unique index `EnquiryQuotationVersion_one_accepted_per_enquiry` on (`enquiryId`) WHERE status = ACCEPTED.
    - `Enquiry.acceptedQuotationVersionId` is unique, with a foreign key (ON DELETE SET NULL) and backfilled. ENQ-2026-0001 now points at its accepted V2; the others have none.
    - Partial unique index `EnquiryQuotation_one_current_per_enquiry` (isCurrent, live).
    - The migration refuses to run, with a message, if existing data has two accepted versions or two current quotations on one enquiry. The integration database had none.
  - **Acceptance** (`QuotationsService.recordResponse`, ACCEPTED):
    - Takes `SELECT … FOR UPDATE` on the enquiry, so two acceptances queue.
    - Refuses a lost enquiry (409, "Reopen it before…").
    - Supersedes, in this order and in one transaction, the accepted version in force and every open version on any quotation of the enquiry (not just the same quotation). For the replaced agreement it writes the timeline event "Accepted quote superseded" ("EQ-x V1 replaced by EQ-y V2") and an audit row (`enquiry_quote_status_changed`, ACCEPTED → SUPERSEDED, `supersededBy`).
    - Then accepts this version and points the enquiry at it.
    - The quote workflow allows ACCEPTED → SUPERSEDED only for this.
  - **Readers use the pointer:**
    - Conversion (`CrmService.acceptedVersion`) converts from `acceptedQuotationVersionId`. A version asked for must be that one: 409, and a superseded one says "replaced by a later accepted quote".
    - Billing carry-over's default version is the pointer (no more ordering guesses or current-quotation preference). The Funding tab finds the enquiry by it.
    - The quote payer used for contacts comes from it.
    - The enquiry presenter returns `acceptedQuotationVersionId`, and the admin convert dialog defaults to it.
  - **Tests:** new real-database spec `src/crm/quotations/one-accepted-quote.db.spec.ts` (4, `CAREFLOW_DB_RACE=1`):
    - the trigger fills the enquiry, and the database refuses a second ACCEPTED version;
    - accepting replaces the other open quote, and a later amendment supersedes the accepted one, moves the pointer, writes one "Accepted quote superseded" event and the audit row;
    - two acceptances at the same moment leave exactly one accepted quote and the pointer on it;
    - a lost enquiry cannot accept.

    `crm.service.spec.ts` and `quote-to-billing.rp19.e2e.spec.ts` fixtures carry the pointer. The RP-11 race spec still passes (5/5).
  - **Effect on staff:** recording a second acceptance on an enquiry now replaces the first one visibly. A lost enquiry must be reopened before a quote can be accepted.
- **Status update (2026-12-07, merge to main): live data needed a correction first.**
  - **Pre-merge check on `careadmin`:** 2 enquiries had more than one ACCEPTED version, created on 2026-12-06 before this fix existed. This is the defect this item describes, found in real data. Migration `20270305060000_one_accepted_quote` would have stopped on its pre-check, as designed. It never picks the agreement in force by itself.
  - **Correction:** `prisma/scripts/data-fixes/2026-12-07-rp06-duplicate-accepted-quotes.sql`, approved by the product owner on 2026-12-07.
    - **Rule:** the version that built the care package and/or was carried into billing is the agreement in force. Every other ACCEPTED version is marked SUPERSEDED, with an "Accepted quote superseded" timeline event and an `enquiry_quote_status_changed` audit row, the same as the app now records it. The quotation holding the kept version becomes the enquiry's current quotation.
    - **ENQ-2026-0003 (AgentF-Test Quoteperson):** kept `12c41a70` (V2, £262.50 a week, built the care package). Superseded `8bf0bd6e` (accepted 6 seconds later on another quotation; drove nothing).
    - **ENQ-2026-0005 (ReverifyB-Test Quoteclient):** kept `c5697098` (£91.00 a week, built the care package and was carried into billing). Superseded `ab015576` and `6307de65` (drove nothing).
    - **Safety:** the script checks the exact reviewed state first and changes nothing if any row differs. A dry run on `careadmin`, rolled back, left 0 duplicate accepted versions and 0 duplicate current quotations, and wrote 3 audit rows.
  - **Backup taken before the correction and the batch 4 migrations:** `careflow-sigi/backups/careadmin-before-batch4-merge-2026-12-07.dump`.
  - **Other databases:** any other environment with data from before RP-06 must run the same pre-check query. If it stops, review and correct that data the same way, never by editing the migration.

#### RP-07 — High — Quote approval is self-service; private rates change with no approval or history
- **Sources:** BE-18, SEC-10 (quote part).
- **Where:**
  - `quote-workflow.util.ts:8` (DRAFT→APPROVED allowed);
  - `quotations.service.ts:1520-1548`;
  - `quotations.controller.ts:159-199` (submit and approve both need `crm.manage`);
  - auto-quotes approve themselves (`:2285-2289`);
  - `QuoteStandardRate` is edited in place (`referral-automation.service.ts:237-252`).
- **Current behaviour:**
  - A coordinator can draft, approve (including manual weekly or per-visit overrides) and send a discounted quote with no second person.
  - The standard rates behind auto-approved quotes are changed in place, with no version, approval or audit.
- **Root cause:** Approval is a status, with no authority or separation of duties behind it.
- **Enterprise fix:**
  - Add a `crm.quotes.approve` permission, and require the approver to be different from the drafter or last editor (`assertDifferentUser`).
  - Set configurable thresholds (discount %, rate below floor) for when auto-approval is allowed.
  - Record system approvals as such, only within settings limits.
  - Version standard rates with effective dates and approval, as pay cards already are (`pay-card-version.util`).
- **Acceptance criteria:**
  - Self-approval returns 403.
  - DRAFT→APPROVED needs the approver permission and the policy check.
  - A rate change is a new version that takes effect only after approval, and is audited.
- **Status (2026-12-07, batch 5): Fixed.** API `872d2a88`; admin `71c67d25`. Migration `20270306010000_quote_and_rate_approvals`.
  - **Quote approval through RP-37** (kind QUOTE, permission `crm.quotes.approve`, given by the migration to every role holding `crm.manage` that is a manager role — Super Admin, Admin, Registered Manager, Manager, or any role that also holds the care-start override; coordinators keep drafting and submitting):
    - DRAFT → APPROVED is gone from the transition table; a draft is submitted (priced and frozen) and approved by someone else.
    - Preparers who can never approve: the submitter, whoever issued (priced and froze) it, every user who created or edited the version (from the audit log) and the quotation's creator. Pressing Approve as one of them leaves it Pending approval; someone else with the permission approves it at once. "Return to draft" is a rejection with a reason by an approver, or a withdrawal by the person who asked (the version goes back to draft, snapshot cleared).
    - Snapshot: quotation number, version, frozen weekly / one-off / client liability, hourly rate, typed rates and a fingerprint of the issued pricing snapshot. Measure for the threshold: the discount below the standard rates in force for the branch (hourly rate below standard, % discount extras, £ discount extras as a share of the week); a hand-typed weekly total has no measure, so it always needs a second person when quotes do.
    - Automatic quotes from the referral inbox are submitted by the system and approved as SYSTEM **only when the policy needs no second person** for their discount; otherwise they wait in Approvals and are not attached to the automatic reply (the reply check says "waiting for approval in Finance › Approvals; not attached to the reply").
    - Cancelling a version, or another version being accepted, supersedes its waiting approval.
  - **Standard quote rates are versions** (`QuoteStandardRatesService`): version, effective date, status (ACTIVE / PENDING_APPROVAL / REJECTED / WITHDRAWN / SUPERSEDED), maker, approver, request. Saving changed rates in Referral settings creates a new version waiting for approval (RP-37 RATE_CHANGE, permission `billing.rates.approve`, measure = largest change of any rate in %); an empty rate asks to withdraw the version in force; unchanged rates change nothing. New rates take effect today or later. Readers (automatic quotes, the price answer in replies, the quote discount measure) take the version in force today: the branch's, else the all-branches one. A trigger refuses any change to a version's rates, date, branch or number, and any delete. Existing active rows became version 1 from the day they were last changed; switched-off rows became WITHDRAWN.
  - **Charge card rates are versioned like pay cards:** `ChargeCardVersion` (version, effective date, note, maker, approver, request) and `ChargeCardRule.version` / `supersededAt`; every existing card got version 1 from its own effective date. Changing the rates of a card that is not a draft or has priced anything (a visit, a payer share or an invoice line) never edits them: it asks for a new version (RP-37 RATE_CHANGE, measure = largest change of any rate in %, effective today or later and not before the current version) and the card keeps its rates until approved. On approval the current rates are marked superseded (kept) and the new ones become the next version. Only a draft card that has priced nothing has its rates replaced directly. A trigger refuses any change to, or delete of, superseded rates. Card field changes are now audited (`charge_card_updated`).
  - **Pricing reads the rates in force on the visit's day** (`chargeRulesInForce`): visit charge pricing, per-funder charge pricing and the calculation preview pick the version whose effective date is the latest on or before the visit's day (organisation timezone), so a rate change never re-prices earlier visits that are still open. GET `/billing/charge-cards/:id/versions` lists versions with their rates and any waiting change.
  - **Admin:** quote page — "Submit for approval" on a draft (plus "Approve" for a quote approver), the approval panel with who asked, Approve / Reject (reason) / Withdraw and the history, and toasts that say whether it was approved or is waiting. Charge card edit — on a card in use, "New rates take effect from" and "Why the rates change", with the explanation that the rates are never changed in place; the card shows its rate history and any change waiting for approval. Referral settings › standard rates — the date changed rates take effect and the list of changes waiting for approval or starting later.
  - Tests: `src/billing/rate-versions.rp07.spec.ts` (13: rates in force by visit day, current rates with no day, change size for card and standard rates; a card that priced visits keeps its rates and asks for a version with date, size and note; no back-dated rates; a draft card that never priced is replaced directly; a standard rate change is a new pending version and the version in force is untouched; same rates change nothing; empty asks to withdraw; DRAFT → APPROVED refused; approve asks with every preparer and the discount; a sent quote cannot be approved; an automatic quote asks as the system). `approval-db-guards.race.spec.ts` (+1, `CAREFLOW_DB_RACE=1`: a standard rate version cannot be edited or deleted but can be approved; superseded charge card rates cannot be changed or deleted). Existing CRM, referral and billing suites pass unchanged except the referral scope spec, which now passes the standard rates service.
  - Left: notes on a standard rate version cannot be changed on their own (a note change alone is not a new version); a hand-typed weekly total on a quote always counts as "no measure" (always needs the second person when quotes do).
  - **Journey work log cross-reference:** Covers JMAP-13 (quote preparation separated from approval). Covers JMAP-11 under the default policy: automatic quotes are no longer approved or sent on their own (they wait for a person unless the organisation's policy allows them within a discount threshold) and the standard rates they use are approved versions; the wider referral-automation auto-send rules in `REFERRAL_AUTOMATION_REVIEW.md` are not changed here.
  - **Live (2026-12-07):** quote EQ-2026-0002 V1 (`f5f08e23-7a4e-4f74-901f-5287dd9f21ce`, enquiry ENQ-2026-0005) drafted by admin: admin Approve → Pending approval, request `dc79e20b-7c19-4405-a1b0-55b3d42643b2`, admin approving it → 403; approved in Finance › Approvals by the test approver (clicked Approve; History shows "Approved by a second person · Batch5 Approver").
  - **QA lens (L4-M2-019/020):** quote % discounts are rounded in floating point while invoices round in Decimal (1p differences), and quote VAT is never charged on invoices. Not changed here: logged as **RP-68** with the decision needed.

#### RP-08 — Medium — Quote expiry inconsistent; legacy CareQuotation writes not atomic; third-party funding can be saved as CONFIRMED by the client
- **Sources:** BE-19, BE-20, SEC-6(2).
- **Where:**
  - `quote-workflow.util.ts:27` against `RESPONDABLE` (`:55-60`);
  - `quotations.service.ts:699-725` (lazy expiry);
  - `service-user-referrals.service.ts:372-434, 678-954` (read outside the transaction, then an unconditional update);
  - `quotation.dto.ts:253-256` → `quotations.service.ts:1137-1140`.
- **Current behaviour:**
  - EXPIRED is listed as respondable, but every response to it is refused.
  - A SENT quote past its `validUntil` can still be accepted if nobody has opened the list yet.
  - A concurrent edit and send can change a SENT CareQuotation.
  - A draft quote can store LA or CHC funding as `CONFIRMED`. That skips `confirmFunding` (reference, event, audit) and satisfies the funding prerequisite.
- **Enterprise fix:**
  - One expiry policy, run as a daily job on the UK operational date. `recordResponse` re-checks `validUntil`.
  - Guarded `updateMany where status` inside the transaction for every write.
  - Remove `status` from `QuoteFundingDto`. New lines always start PENDING_APPROVAL, and only `/confirm-funding` can confirm.
- **Acceptance criteria:**
  - Behaviour is the same whether or not the list was read.
  - The RESPONDABLE and transition tables agree (unit test).
  - Sending `status` on quote funding returns 400.

#### RP-09 — Medium — A booked assessment date counts as "assessed"
- **Sources:** UX-5.
- **Where:** `api/crm/quotations/quotations.service.ts:645-650` (**verified by hand**).
- **Current behaviour:** `assessed = iaDone || assessmentSubmissionId || assessmentAt <= now`. A booked visit that has passed shows a green "Assessment recorded" even if nobody attended and no IA exists.
- **Root cause:** A booking time is used as a stand-in for a completed assessment.
- **Enterprise fix:**
  - Count the assessment as done only when the IA is SUBMITTED or REVIEWED (configurable per organisation).
  - When the booked date has passed, show "Assessment visit date passed — record the outcome", with attended and no-show actions that write events.
- **Acceptance criteria:**
  - A past `assessmentAt` with no IA gives `done: false`.
  - The attended or no-show outcome appears on the enquiry timeline.

- **Status (2026-12-06, batch 4): Not fixed** — batch 4 stopped after RP-12, RP-11, RP-10 and RP-56.
- **Status (2026-12-06, batch 4, continued): Fixed** (API and admin). Migration `20270305070000_assessment_visit_outcome`.
  - **Assessed only from the initial assessment:** `assessmentPrerequisite` (`src/crm/quotations/assessment-prerequisite.util.ts`), used by the quote prerequisites, counts the assessment as done only when the person's initial assessment is SUBMITTED or REVIEWED. A booked visit whose time has passed no longer counts, and neither does the version's `assessmentSubmissionId` on its own. The detail gives the next step:
    - "Assessment visit date passed · record the outcome"
    - "Assessment visit attended · submit the initial assessment"
    - "Assessment visit did not happen · book it again"
    - plus the existing in-progress / submitted / reviewed wording.
  - Care-start readiness (RP-12) already read the initial assessment (REVIEWED and approved). Stage milestones read it too: submitting the initial assessment moves the person's source enquiry forward to Assessment (`ASSESSMENT_DONE`, RP-05), never back. The onboarding tracker (RP-16) reads the same status.
  - **Outcome on the booking:**
    - New fields on `Enquiry`: `assessmentOutcome` (ATTENDED / NO_SHOW), `assessmentOutcomeAt`, `assessmentOutcomeById`, `assessmentOutcomeNote`.
    - `POST /crm/enquiries/:id/assessment-outcome` (`crm.manage`, enquiry scope) works only once the visit time has passed, and not on a won or lost enquiry. It writes a timeline event ("Assessment visit attended" / "Assessment visit did not happen · … · Book the visit again") and an audit row `enquiry_assessment_outcome_recorded`.
    - Changing the visit time is a new booking and clears the outcome. The presenter returns the outcome.
  - **Admin:**
    - The enquiry's Plan › Assessment row shows "Booked / Visit attended / Visit missed".
    - After the visit time it asks "The visit time has passed: record what happened" (Attended / Did not happen, with an optional note).
    - A missed visit shows "Book it again" with a button to the booking. An attended visit says the assessment counts once the initial assessment is submitted.
  - **Decision:** what counts as assessed is fixed at SUBMITTED or REVIEWED, not configurable per organisation. Care start already requires REVIEWED with manager approval through the configurable readiness policy, so a second setting would let the two disagree.
  - **Tests:** `assessment-prerequisite.util.spec.ts` (4: a past visit is not done and asks for the outcome; attended is still not done; a no-show asks for a rebooking; submitted or reviewed is done whatever the booking says; future or no booking). `crm.service.spec.ts` RP-09 block (3: only after the visit time, with booking, event and audit; needs a booking, decided enquiries left alone; rebooking clears the outcome). Admin `AssessmentVisitOutcome.test.tsx` (3).
  - **Live (API :3510) as om.greenwich** on "Stage Rules" (`7649016c-78ea-4ec7-bf60-6cf4f1bb9186`):
    - Outcome before the visit time → 409.
    - Visit moved to the past, then NO_SHOW with "Nobody home" → recorded.
    - Rebooked for 11 Dec → outcome cleared.
  - **Effect on staff:** the quote checklist no longer shows a green "Assessment recorded" for a visit nobody attended. Staff record the visit's outcome and submit the initial assessment.

### C. Conversion to service user and readiness to start care

#### RP-10 — High — Five ways to convert an enquiry, with different rules and different data carried over
- **Sources:** UX-3, UX-22.
- **Where:**
  - admin `EnquiryDetailPage.tsx:577-616` (MarkWonDialog, and "Create service user" → `/service-users/add?enquiryId=`);
  - `QuoteServiceUserPage.tsx`;
  - `EnquiryInitialAssessment.tsx:33-45`;
  - `QuoteServiceUserPage.tsx:392-406`;
  - `AddServiceUserPage.tsx:572-585, 853-862`;
  - api `crm.service.ts:803, 856, 965`.
- **Current behaviour:**

  | Route | What it requires | What it carries over | Where it lands |
  |---|---|---|---|
  | Quote page | Accepted quote + branch | Name, DOB, branch, funding type, address with map position, contact; optional draft package | SU dashboard |
  | MarkWonDialog | Branch only. **Creates an Active person.** | Same as above, no package | SU dashboard |
  | Add Service User form | Nothing | **Name and DOB only.** Address, contact, branch and funding are re-keyed. | **Back to the CRM enquiry** |
  | Pre-admission via IA / "Add on profile" | — | — | IA page / profile |

  There is no link from the service user record back to its enquiry, quote or agreement. On the quote page, the funding row has no action.
- **Root cause:** No single conversion service; each entry point calls a different method with its own prerequisites.
- **Enterprise fix:**
  - One conversion flow, `POST /crm/:id/convert`, using the QuoteServiceUserPage checklist generalised to work without a private quote (LA-commissioned packages). Gates are policy-driven (RP-12).
  - Every entry point launches this flow.
  - The Add-SU form stops accepting `enquiryId`.
  - Every route carries the same set of fields.
  - Expose `originEnquiry {id, reference, acceptedQuote}` on the service user detail, with an "Origin" card on the record.
  - Give the funding row a `go` action.
- **Acceptance criteria:**
  - One "Convert to service user" call to action on enquiry detail, the quote bar and a board drop.
  - A test per entry point proves the same fields carry over.
  - After conversion the user always lands on the person's onboarding view (RP-16).
  - The service user record links to the source enquiry and the accepted quote PDF.

- **Status (2026-12-06, batch 4): Fixed** (API and admin). API `a029d92`; admin `d5fe1780` (the Origin card and `originEnquiry` type landed in `3da94379`). Migration `20270305030000_enquiry_commissioning`.
  - **One server conversion:** `POST /crm/enquiries/:id/convert` (`EnquiryConversionService` → `CrmService.convert`, one transaction under the enquiry lock, Idempotency-Key). Agreement = accepted quote (the version asked for, else the latest accepted) or, with no accepted quote, a commissioning confirmation (reference, commissioned by, date, note) stored on the enquiry; none → 409 `CONVERSION_NEEDS_AGREEMENT`; self/family-funded → quote required (400); Lost → 409. Person: linked Pre-admission person (fills only missing details) or a new Pre-admission person, the same field set everywhere (name, DOB, branch + branch link, funding type, address with map position, service start = asked / quote proposed / requested, contacts per RP-56, `sourceEnquiryId`). Enquiry → Won with event/audit naming the agreement; RP-19 billing carried over; `activate: true` applies RP-12 (otherwise Pre-admission and onboarding). Response includes readiness and the draft care package result (failure returned and logged, not swallowed). Mark as won and the quote endpoint run this flow with activate; `link-service-user` is removed; pre-admission / initial-assessment share the person-creation code but do not mark Won.
  - Enquiry presenter returns `convertedServiceUser {id, statusCode, statusName}` and `commissioning`; service user detail returns `originEnquiry {id, reference, kind, stage, referringOrganisation, acceptedQuote, commissioning}`.
  - **Admin:** one `ConvertEnquiryDialog` (details, agreement or commissioning form, draft care package, "Make them active now" with the RP-12 dialog) from the enquiry's Mark as won / Create service user, a board drop on Won and the quote page; lands on the person's record; MarkWonDialog and Add service user `?enquiryId=` removed; users without `service_users.create` can no longer move a card to Won. Quote page uses the person's status, not the stage (the "stuck pre-admission" UI is gone). "Origin" card on the person's dashboard.
  - **Tests:** `crm.service.spec.ts` RP-10 block (6, incl. same field set on new and linked person); admin `ConvertEnquiryDialog.test.tsx` (2), `QuoteServiceUserPage.test.tsx` updated.
  - **Live:** referral ENQ-2026-0002 "Batch Four Smoke" → convert without agreement 409; with commissioning CP-B4-001 → Pre-admission person, enquiry Won, readiness returned; same key replayed the same response; origin card data correct; convert with activate → 409 gates. ENQ-2026-0003 "Batch Four Override": om.greenwich converted with activate + override → Active, override row (ASSESSMENT, FUNDING; CONVERSION; 28 days) and both audit entries.
  - **Left:** a per-entry-point carry-over test over HTTP (the service is shared, so one service spec covers it); the funding row `go` action on the quote page; the "Request conversion" task for users without permission (RP-05).
- **Status (2026-12-07, batch 4, leftovers): Fixed.**
  - **Funding row action on the quote page:** when funding is not done, the row offers **Confirm funding** if funding on the quote is waiting for approval (it scrolls to the pending funding confirmations), or **Open Funding** once the person exists (their Funding tab, the one place funding lines are kept).
  - **HTTP-level test per entry point:** `src/crm/conversion-entry-points.http.spec.ts` (6, supertest against the real controllers, validation pipe and error filter, guards stubbed):
    - Convert (enquiry and board drop) passes agreement, activation, override, care package and the Idempotency-Key to the one flow;
    - a commissioning confirmation is accepted, and an unknown field (`stage`) is refused before the flow;
    - Mark as won uses the same flow with activation and the override;
    - the quote page's Create service user uses the same flow from that version with its care package (it now goes through `EnquiryConversionService`, RP-13);
    - Start initial assessment returns the person and the draft assessment side effect;
    - every person-making route needs `crm.manage` and `service_users.create`.

    The same field set on every route stays covered by `crm.service.spec.ts`.
  - "Request conversion" for users without create permission is done under RP-05. After conversion the person's record opens with the onboarding stepper (RP-16).
  - Admin test: `QuoteServiceUserPage.test.tsx` +2 (Open Funding goes to the person's Funding tab; Confirm funding scrolls to the pending confirmations).

#### RP-11 — High — Converting an enquiry can create two service users (no idempotency)
- **Sources:** BE-8.
- **Where:** `crm.service.ts:972-1083` (`activateServiceUser`, **verified by hand**), `:1156-1172`; `Enquiry.convertedServiceUserId` has no lock and no unique constraint.
- **Current behaviour:**
  - The code reads `convertedServiceUserId` under READ COMMITTED, creates a service user if it is null, then updates the enquiry.
  - A double click or a client retry creates two ACTIVE service users. One is orphaned but still active, so it appears on rotas and lists.
  - The same race in `startInitialAssessment` creates two PRE_ADMISSION people with two draft IAs.
- **Root cause:** Check, then create, with no row lock, conditional claim or constraint.
- **Enterprise fix:**
  - Claim first: `SELECT … FOR UPDATE` on the enquiry, or a conditional `updateMany where convertedServiceUserId IS NULL`.
  - Add a partial unique index on `Enquiry.convertedServiceUserId`, and `ServiceUser.sourceEnquiryId @unique`.
  - Accept an idempotency key on the conversion endpoints.
- **Acceptance criteria:** N concurrent conversion calls create exactly one service user, and every call returns its ID.

- **Status (2026-12-06, batch 4): Fixed.** API `6497619`. Migration `20270305010000_enquiry_conversion_idempotency`.
  - Every conversion path takes `SELECT … FOR UPDATE` on the enquiry before reading its person (`CrmService.lockInScope`), so concurrent calls run one after another and return the first person. `ServiceUser.sourceEnquiryId` (unique, backfilled from existing links) and a partial unique index on `Enquiry.convertedServiceUserId` (live rows) make a second person impossible in the database; the migration refuses to run, with a message, if two live enquiries already share a person. `Idempotency-Key` on convert / activate-service-user / initial-assessment / pre-admission: first response stored in `EnquiryConversionRequest` in the same transaction and replayed; a key reused for another enquiry or action is 409.
  - Tests: `src/crm/crm-conversion.race.spec.ts` (5; real Postgres, `CAREFLOW_DB_RACE=1`): 8 concurrent Start initial assessment / activations / a mix of paths / one key sent 8 times → one person, same id for every caller; the database refuses a second person and a second enquiry for a person. With the row lock removed, 3 of 5 fail (checked). `crm.service.spec.ts` +3.
  - Left: nothing for RP-11; `startInitialAssessment`'s draft IA is still created after the transaction (RP-13).

#### RP-12 — Critical — People are made Active and have care scheduled with no readiness check (assessment, funding, charge card, agreement)
- **Sources:** BE-9, UX-4, UX-7.
- **Where:**
  - `crm.service.ts:965-1099` (**verified by hand**: `statusId: active?.id ?? su.statusId` overwrites any status, including DECEASED or DISCHARGED);
  - `QuoteServiceUserPage.tsx:674-678` (the IA, funding and agreement rows are advisory only);
  - `service-user-visit-plans.service.ts:2532-2546`;
  - `visit-plan-readiness.util.ts:62-111`;
  - `visit-plan-bulk-schedule.service.ts:96-117`;
  - `initial-assessment-care-activation.util.ts:23-72`, used only for display;
  - `service-user-active-flag.util.ts:8-13`.
- **Current behaviour:**
  - `POST /crm/:id/activate-service-user` sets ACTIVE on an enquiry at any stage (including NEW or LOST), with no accepted quote, IA or funding.
  - It re-activates a linked person whatever their current status, deceased included.
  - With no ACTIVE status row, the person is created with `statusId null`.
  - Visit plan activation and bulk rota readiness never consider IA approval, funding or charge card.
  - PRE_ADMISSION counts as active, so pre-admission people can be rostered.
  - Gaps surface only after care is delivered, as reconciliation or invoice-run exceptions.
- **Root cause:** No shared readiness policy. Each module (CRM, visit plan, rota, billing) decides on its own, at different times.
- **Why it matters:**
  - Care can start without a manager-approved assessment (CQC Reg 9 and Reg 12 exposure).
  - Unfunded care is delivered and found weeks later, which risks bad debt.
- **Enterprise fix:**
  - One `CareStartReadiness` service, reusing `evaluateCareActivation`, `assessFundingBillingReadiness` and charge-card resolution, with organisation-configurable hard and soft gates:
    - IA REVIEWED + `approvedForCareStart`;
    - an active dated funding line ready to bill;
    - a resolvable charge card;
    - a current care plan;
    - consent or agreement for private clients.
  - Enforce it in conversion and activation, visit plan activation, bulk rota candidates and the scheduling create path.
  - Allow a manager override with a reason, recorded in the audit log.
  - Refuse activation from a terminal status; use a separate re-admission flow.
  - Leave PRE_ADMISSION out of rota generation.
  - Detect duplicates on the server when a person is created (`confirmDuplicate=true` to override).
- **Acceptance criteria:**
  - With the policy on, activation returns 409 listing the unmet gates.
  - An override needs a reason and writes an audit row.
  - A DECEASED person cannot be activated through CRM.
  - Bulk rota shows "No funding contract", "No charge card" and "IA not approved".
  - PRE_ADMISSION people are not offered for rota generation.

- **Status (2026-12-06, batch 4): Fixed** (branch `journey-readiness`). API `f135ef6`, `8def1b0`, `a89cf73`; admin `3da94379`, `4939e04d`, `9a33d50e`. Migrations `20270305000000_care_start_readiness`, `20270305000100_care_start_enforce_from`.
  - **What now happens:** one `CareStartReadinessService` (`src/care-start-readiness/`) decides whether care may start. Gates: initial assessment REVIEWED with `approvedForCareStart` (`evaluateCareActivation`); a dated funding line in force on the care-start day (later of today and service start), APPROVED/ACTIVE (PENDING/UNKNOWN do not count) and ready to bill (`assessFundingBillingReadiness`, charge card checked separately); a charge card in force that prices the visits (same order as `ChargeCardsService.resolveForServiceUser`: line, person, funder, best match); a current published, ACTIVE care plan; for private clients (private payer line, PRIVATE/SELF/FAMILY funding) a signed agreement recorded on the person (`PUT /service-users/:id/care-agreement`) or on the accepted quote.
  - **Policy:** `OrganisationGeneralSettings.careStartReadinessPolicy`, `GET/PUT /settings/care-start-readiness` (PUT: company-wide users with `settings.general.update` or `lookups.manage`, audited `care_start_readiness_policy_updated`; only fields sent change). Each gate BLOCK / WARN / OFF; default assessment, funding, charge card BLOCK; care plan, agreement WARN; override reason minimum 20 characters, override lifetime 28 days; `enforceFrom` (the migration sets it to the day it ran for the existing organisation). Admin: Settings › General › Care start readiness.
  - **Override:** permission `service_users.care_start.override` (granted to Super Admin, Admin, Registered Manager, Manager) + reason of the policy length → `CareStartReadinessOverride` row (gates covered, reason, context, expiry) + audit `care_start_readiness_overridden`, in the transaction that starts care; `POST /service-users/:id/care-start-overrides/:overrideId/revoke` (guarded on state). Without the permission 403; short reason 400; refusal is 409 `CARE_START_NOT_READY` with `readiness` and `canOverride` (the error filter now passes these, the duplicate matches and the RP-19 `blockers` through: `8def1b0`).
  - **Enforced in:** CRM conversion (all routes, see RP-10) — the person is Pre-admission until readiness passes, after the quote's billing is carried over; service user create / PATCH / PATCH status (row lock; a change to Active is checked; never Active from DECEASED/DISCHARGED; leaving DISCHARGED only via `POST /service-users/:id/readmit`, reason ≥ 10, audited `service_user_readmitted`, back to Pre-admission); visit plan activation (person locked; Pre-admission / not-receiving-care refused 409 `CARE_START_STATUS`; gates with override; plan claimed by `updateMany where status` → 409 on a concurrent change); rota: bulk candidates and bulk/rolling generation, `generateSchedule`, scheduled job create / update / build, extra visits, calendar outcomes; `ensureActiveServiceUser` refuses Pre-admission (call-off and scheduled visits too). Never-rostered statuses: Pre-admission, Deceased, Discharged, Inactive.
  - **Care already running (decision, push-back on the brief):** stopping visits already being delivered because paperwork predates the policy would put people at risk, so a person Active whose care started before `enforceFrom` keeps their visits; their unmet gates come back as `careStartWarnings` on bulk candidates (and on their card). Activation, new care packages and status changes are checked for everyone. Clearing `enforceFrom` holds the rota for everyone.
  - **Duplicates:** `POST /service-users` returns 409 `DUPLICATE_SERVICE_USER` for the same name with the same date of birth or postcode (in-scope matches listed, other branches counted only) unless `confirmDuplicate`.
  - **Admin:** dashboard "Ready to start care" card (gates, fix links, overrides, Make active / Re-admit / Record signed agreement); one blocked dialog with the manager override (status change, visit plan activation, conversion, Add service user); Add service user defaults to Pre-admission, lists duplicates for confirmation, opens the new record; bulk rota shows care-start reasons and warnings.
  - **Tests:** `care-start-readiness.util.spec.ts` (15), `care-start-readiness.service.spec.ts` (14), `service-users.care-start.spec.ts` (9), `visit-plan-care-start.spec.ts` (6), `crm.service.spec.ts` RP-12 block (5), `http-exception.filter.spec.ts` (3); admin `care-start.test.tsx` (3).
  - **Live (API :3500, careadmin_integration):** Aisha Mohammed (Pre-admission) → PATCH status Active 409 listing assessment + funding; short override 400; om.greenwich policy PUT 403; admin PUT changed only what was sent; duplicate "dorothy CLARKE" + DOB → 409 with Dorothy Clarke; bulk candidates: all 11 existing plans still ready (care started before the policy) with 1–2 care-start warnings each.
  - **Left / risks:** only Super Admin holds `service_users.status.update`, so the dashboard "Make active" and Re-admit are Super Admin only in today's roles (managers start care through conversion or care package activation, where they can override); the readiness evaluation loads all active charge cards per call (fine at current volumes; cache if it grows); `ON_HOLD`/`PENDING` are still rostered; a person's gates are not re-checked when funding ends mid-care (the rota holds only people whose care started after `enforceFrom`).
- **Current status (2026-12-07):** Fixed. Two of the 6 Dec "Left / risks" are resolved: managers start care from the record with `service_users.care_start.activate` (RP-63), and the charge card gate needs a payer-specific card (RP-62). Still left: ON_HOLD / PENDING are rostered; a person's gates are not re-checked when funding ends mid-care; each evaluation loads all active charge cards.

#### RP-13 — Medium — Conversion side effects fail silently or leave a claim stuck
- **Sources:** BE-24, BE-29.
- **Where:**
  - `quotations.service.ts:3016-3135` (claim by `convertedAt`, plan created in another transaction, link written in a third);
  - `crm.service.ts:1120-1124` (`catch {}` around draft IA creation);
  - `service-user-funding.service.ts:68-79`.
- **Current behaviour:**
  - A crash between creating the plan and linking it leaves `convertedAt` set with no `convertedVisitPlanId`. Every retry then returns 409 "already being created", and an orphan draft plan exists.
  - A pre-admission person can be created without their draft IA while the UI shows success.
- **Enterprise fix:**
  - Create the plan with a transaction-aware `visitPlans.createTx(tx, …)` and link it in the same transaction, or put a lease on the claim and recover it by `sourceEnquiryQuotationVersionId`.
  - Either return partial-success flags or move these steps to an outbox job with retries and an exception queue.
- **Acceptance criteria:**
  - An injected failure after the plan is created either rolls back or is linked on retry.
  - Every swallowed failure creates a visible task.

- **Status (2026-12-06, batch 4): Not fixed** — batch 4 stopped after RP-12, RP-11, RP-10 and RP-56.
- **Status (2026-12-07, batch 4, continued): Fixed** (with RP-14). Migration `20270305080000_onboarding_care_package_and_side_effects`.
  - **Outbox:** new table `ConversionSideEffect` (kind INITIAL_ASSESSMENT_DRAFT / CARE_PACKAGE_DRAFT, status PENDING / DONE / FAILED, attempts, lastError, resultId, nextAttemptAt; one row per conversion and kind).
    - The row is written **in the conversion's transaction**: `CrmService.convert` writes the draft care package when there is an accepted quote and a package was asked for, and Start initial assessment writes the draft initial assessment in the transaction that makes the Pre-admission person. It cannot be lost.
    - `ConversionSideEffectsService` runs it straight after the commit, from `EnquiryConversionService` (convert, Mark as won, Start initial assessment, and the quote page's Create service user, which now goes through the same flow).
    - Each attempt takes a 10-minute lease. Success → DONE with what it made. Failure → error kept and retried with back-off (1, 5, 15, 60 minutes) by the new `conversion-side-effects` job, every 2 minutes. The job is in the catalogue, Azure Functions, the deploy workflow and the README.
    - After 5 attempts → FAILED. That writes a timeline event "… not made" with the error and an audit row `conversion_side_effect_failed`.
    - `POST /crm/enquiries/:id/side-effects/:effectId/retry` (`crm.manage`, enquiry scope) runs it again on demand.
    - The conversion response returns `sideEffects` and keeps `carePackage` {visitPlanId, created, error, status}.
  - The silent `catch {}` in `startInitialAssessment` is gone: the draft assessment is the outbox side effect. An assessment started by hand meanwhile counts as done.
  - **Crash between plan and link:**
    - The plan is created with its source version (unique), so a retry finds an unlinked plan and links it ("found unlinked and linked now"). There is never a second plan.
    - The claim is a lease: one left by a stopped process is taken over after 10 minutes. It used to be 409 forever.
    - Link, event and audit are one transaction.
  - **Tests:** `conversion-side-effects.service.spec.ts` (6: recorded once per conversion and kind; runs after commit and records the result; a failure is kept and retried with back-off; FAILED after 5 attempts with event and audit, and a retry runs it; the draft assessment is not duplicated; the job runs what is due on behalf of the converter). `crm.service.spec.ts` (Start initial assessment records the side effect instead of calling the IA service). Job catalogue and registry specs (20 jobs).
  - **Found and fixed during live start-up:** importing the outbox service into CrmService made a circular import (CrmService → side effects → QuotationsService → CrmService) and Nest could not build QuotationsService. The enqueue function now lives in `conversion-side-effects.util.ts`, which imports no services. The unit specs construct services by hand, so only booting the app shows this.

### D. Assessment, care package and onboarding visibility

#### RP-14 — Medium — Two contradicting draft visit plans for the same person
- **Sources:** BE-25, UX-10.
- **Where:**
  - `quotations.service.ts:2975-3120` (`convertToCarePackage`);
  - `initial-assessments.service.ts:1663-1666, 2025-2044`;
  - `service-user-visit-plans.service.ts:2997-3033` (`createDraftFromAssessment` de-duplicates only by `sourceSubmissionId`, and needs DOM Care weekly hours, which conversion never sets).
- **Current behaviour:**
  - Quote conversion makes one draft.
  - A later IA review makes a second draft from preferred times, or silently skips it with "Weekly contracted hours must be set".
  - Nothing compares assessed hours with quoted hours. Activating the IA plan can deliver, and bill, visits the client never agreed to.
- **Enterprise fix:**
  - One onboarding care package per admission. The second source merges into it or shows a diff.
  - Conversion sets DOM Care `weeklyContractedHours` / `numberOfCarers` from the accepted quote.
  - Activation is blocked when weekly hours exceed the accepted quote, unless an override is approved.
- **Acceptance criteria:**
  - Accept quote → convert → review IA leaves exactly one DRAFT, annotated with any differences.
  - Activation above the quoted hours needs an override.

- **Status (2026-12-06, batch 4): Not fixed** — batch 4 stopped after RP-12, RP-11, RP-10 and RP-56.
- **Status (2026-12-07, batch 4, continued): Fixed** (with RP-13). Migration `20270305080000_onboarding_care_package_and_side_effects`.
  - **One onboarding package per admission, held by the database:**
    - `ServiceUserVisitPlan.onboarding` marks the draft care package an admission starts from.
    - Partial unique index `ServiceUserVisitPlan_one_onboarding_draft` (serviceUserId WHERE onboarding AND DRAFT AND live). Existing drafts made from a quote or an assessment became the onboarding draft (one person on careadmin_integration).
    - A readmission starts a new one once the previous package is active or ended.
  - **The second source merges:**
    - The accepted quote's package is created as the onboarding draft. If the initial assessment already made one, the quote adopts it: linked to the quote, weekly hours and carers from the quote, a note with the old figure, DOM Care hours synced (audited).
    - An initial assessment reviewed after the quote package exists makes no second draft. Its preferred visit times are noted on the existing draft for the manager to compare, and the review returns `visitPlanDraft: merged`.
  - **Weekly hours from the accepted quote:**
    - `quoted-hours.util.ts` is the one figure for conversion and activation: the quote's weekly coverage or, on a total-amount quote, its visits. Fortnightly and four-weekly visits count by their weekly average; one-offs are excluded. The old figure counted one-offs and treated fortnightly as weekly.
    - The quote's package is created with `hoursFromAgreement`, so its hours become the person's DOM Care hours (synced and audited). Before, it was refused when DOM Care held other hours.
  - **Above the quote:**
    - Visit plan activation compares the package's hours with the accepted quote it came from, else the person's source enquiry's accepted quote. The package's hours are the declared weekly hours or, if higher, the enabled visits' weekly minutes.
    - Above the quote → 409 `QUOTED_HOURS_EXCEEDED` (both figures, `canOverride`).
    - `quotedHoursOverrideReason` needs `service_users.care_start.override` and the care-start reason length, and is audited as `visit_plan_quoted_hours_overridden`.
    - Admin: `QuotedHoursExceededDialog` on the Visit plan tab ("This package is 12h a week; the client agreed 10h", with the manager override).
  - **Tests:**
    - `quoted-hours.util.spec.ts` (3).
    - `visit-plan-care-start.spec.ts` RP-14 block (3: within / above with both figures; visits counted when above the declared hours; override needs the permission and the reason length, and is audited).
    - Real-database `onboarding-draft.db.spec.ts` (`CAREFLOW_DB_RACE=1`): the database refuses a second DRAFT onboarding package, while an ordinary draft and an active one are allowed.
    - Admin `QuotedHoursExceededDialog.test.tsx` (3).

#### RP-15 — Medium — Assessment and care plan journey not linked back to the enquiry; legacy IA still in the nav; confusing queue names
- **Sources:** UX-19, UX-21 (part).
- **Where:** `admin/components/layout/Sidebar.tsx:258-280`; `router.tsx:1147-1170`; `InitialAssessmentCareActivationPanel.tsx:63-75`.
- **Current behaviour:**
  - "Initial Assessment (Legacy)" is still a live nav item and route.
  - "IA review queue" and "Assessment review queue" sit side by side with near-identical names.
  - The IA screens do not link back to the enquiry or quote.
- **Enterprise fix:**
  - Remove the legacy item and redirect its route.
  - Rename the queues to "Initial assessment sign-off" and "Clinical assessment reviews", or merge them with a type filter.
  - Add an origin link (RP-10).
- **Acceptance criteria:**
  - No legacy nav item or route.
  - The two queues have distinct names and tooltips.

#### RP-16 — High — No onboarding tracker per person; the only "checklist" is organisation-wide
- **Sources:** UX-14.
- **Where:**
  - `api/setup-checklist/setup-checklist.service.ts:270-430` (organisation totals);
  - `admin/features/service-users/dashboard/service-user-checklist.ts:40-150` (an unordered record checklist, where a draft IA counts as "on file");
  - `service-user-profile-tabs.ts:53-80` (Assessment, Funding, Charge card and Visits are tabs 14–18 of 19);
  - `EnquiryDetailPage.tsx:803-820`.
- **Current behaviour:**
  - After conversion, "Profile photo" carries the same weight as "Charge card".
  - There is no onboarding stage, queue or list filter.
  - CRM loses sight of the person once they are Won.
  - Nobody can answer "who is between Won and first payment, and what is blocking each one?"
- **Root cause:** Onboarding is not a defined state; readiness is spread across modules.
- **Enterprise fix:**
  - A server-derived onboarding stage, built on RP-12's readiness service: Pre-admission → Assessed → Care approved → Funded → Package active → First visit → First invoice → First payment.
  - Show it as a stepper in the record header, with a deep link for each step.
  - Add an "Onboarding" queue page under Service Users, showing blocker, owner and days in step, filterable by branch and owner.
  - Show the stage on WON CRM cards.
  - Group the onboarding tabs first for people who are not yet established.
- **Acceptance criteria:**
  - Every non-discharged person has a computed stage from the API.
  - The queue lists people with their blocker.
  - The header stepper and WON card show the stage.

- **Status (2026-12-06, batch 4): Not fixed** — batch 4 stopped after RP-12, RP-11, RP-10 and RP-56. The per-person "Ready to start care" card (RP-12) is the first block of the tracker: the stage derivation, header stepper, Onboarding queue page and WON-card stage are still to do, on top of `CareStartReadinessService.evaluateMany`.
- **Status (2026-12-07, batch 4, continued): Fixed** (API and admin; no migration).
  - **Stage derived from real records:** `deriveOnboarding` (`src/care-start-readiness/onboarding.util.ts`) builds the steps enquiry → converted → assessment → funding → charge card → care plan → active. Each step comes from the person's source enquiry, the conversion, the care-start readiness gates (RP-12, including overrides and the policy's required / recommended / off modes) and their status.
    - The stage is the first required step not done, and its blocker is that step's own detail and fix link. Conversion steps not made (RP-13 outbox, pending or failed) are added as blockers.
    - A recommended check that is not met shows as a warning and does not hold the person.
    - Days in step count from the last step known to be done (assessment reviewed or submitted, otherwise converted or created). The owner is the enquiry owner.
    - An Active person with every required check met, or whose care started before the readiness policy, has finished onboarding. Their gaps stay on their record and as rota warnings.
  - **API:**
    - `OnboardingService` (care-start readiness module, built on `CareStartReadinessService.evaluateMany`, so the tracker and the gates cannot disagree).
    - `GET /service-users/:id/onboarding` (`service_users.read`, `ServiceUserScope`, rechecked in the service).
    - `GET /onboarding/queue?locationId=&stage=&ownerId=` (`service_users.read`, `filteredInService`: limited to the user's branches, intersected with the branch asked for). It lists people not finished onboarding (not Deceased, Discharged or Inactive), longest waiting first, with counts by stage.
    - The enquiry presenter returns `onboarding {stage, stageLabel, complete, blocker, daysInStage}` for Won enquiries. Route meta-test: passes, and the pending list is still empty.
  - **Admin:**
    - **Onboarding stepper** in the person's record header, above the RP-12 "Ready to start care" card, which keeps the gate details and actions. It shows each step (done / current with blocker and fix link / overridden / warning / not checked), "At Funding for 3 days · owner …", and conversion steps not made with **Retry**.
    - **Onboarding queue page** at `/service-users/onboarding` (Service Users › People › Onboarding). It shows person and status, branch, stage, blocker, days (red from 7) and owner, filtered by the header branch picker, stage (with counts) and owner. It is in the search catalogue.
    - **Won cards** on the board show "Onboarding: Funding · 3d" (blocker on hover) or "Care started".
  - **Tests:** `onboarding.util.spec.ts` (5: stage, blocker, days and owner; override and the Active step; complete, and a failed conversion step as a blocker; added directly; established before the policy). Admin `onboarding.test.tsx` (2: stepper steps, blocker, fix link and retry; queue rows and filters for the header branch). `EnquiryBoardPage.test.tsx` (Won card stage).

#### RP-17 — Low — The same things have different names across nav and pages
- **Sources:** UX-21.
- **Where:** `nav-modules.ts`, `Sidebar.tsx:245, 579`, `router.tsx:516`, `crm-labels.ts`, `service-user-profile-tabs.ts:74`; two different "New referral" buttons (`EnquiryBoardPage.tsx:331` and `ServiceUserReferralsTab.tsx:600`).
- **Current behaviour:** "Enquiry", "Enquiries", "Enquiries & Referrals" and "Referral" mean different things on different screens.
- **Enterprise fix:**
  - One glossary constant, used by nav, breadcrumbs and page titles.
  - Resolve the profile tab name with RP-01.
- **Acceptance criteria:**
  - A test asserts that each nav label, route title and page title come from the same constant.
  - No two "New referral" buttons lead to different models.

### E. Funding and pricing to the bill

#### RP-18 — Critical — Invoices use today's funding, not the funding in force on the visit date
- **Sources:** BE-1.
- **Where:**
  - `api/billing/invoice-runs.service.ts:2323-2327` (**verified by hand**: every non-deleted funding line is loaded);
  - `billing-run.util.ts:41-64` (`buildFundingSplits` filters only `isActive && billable status`; `startDate` / `endDate` are ignored);
  - `multi-funder-charge.util.ts:165-188`.
  - The dated lookup `payFunderOn` is used for carer pay only.
- **Current behaviour:**
  - Council funding ends 31 Mar and private funding starts 1 Apr. March visits approved late go into the April run and are billed to the private payer, or priced at £0 with "No active funding contract".
  - If a new line is added before the old one is ended, the visit is billed to the wrong funder.
- **Root cause:** No single rule for "which funding applies to this day of care".
- **Enterprise fix:**
  - One `fundingAt(serviceUserId, localDay)` resolver, using the organisation's timezone, for charge-card resolution, splits, invoice lines, bill-to and payment terms.
  - Store `serviceUserFundingId` on the reconciliation at pricing time, and have invoicing reuse it.
  - Undated lines become exceptions to resolve.
- **Acceptance criteria:**
  - A visit on day D bills only lines whose [start, end] range contains D (UK local day).
  - Tests cover a funder change mid-period, a late charge, and a visit at 23:30 BST the day before funding starts.
- **Status (2026-12-06):** Fixed for invoicing (visit pricing at completion still reads today's funding — see "Left").
  - Commit: careflow-api `e655cc4` (branch `journey-fixes`).
  - What changed: one dated resolver, `invoiceFundingOn(lines, dayKey, dayOf)`, in `src/billing/funding-at-date.util.ts` beside carer pay's `payFunderOn`; both now share `lineCoversDay` (a line's start/end read as local days in the organisation timezone), so pay and invoicing agree on who funded a day. Rules: a visit on day D is billed only to lines whose dates contain D, whatever their status today (an ENDED council line still bills its March days); REJECTED never bills; a dated line that is SUSPENDED or stopped with no end date, or an undated line created after D, makes the visit an exception (`Funding on D is unclear (…) Add the dates to the funding line`); no line gives `No funding in force on D`. `invoice-runs.service.ts` uses it for visit lines (local day of `approvedBillStart`), late-cancellation lines (planned start), and passes the in-force line ids to `loadPerFunderChargeCalculation` (`fundingLineIds`); `invoice-timebank.service.ts` uses it for timebank week lines (the week's Monday). `buildFundingSplits(…, { inForce: true })` skips the today-status filter for already-resolved lines. A frozen pricing-snapshot share naming a funder not in force on the day is no longer trusted (the stored total is split between the in-force lines). Bill-to now prefers the funding line the run's lines were billed to (`fundingLinesUsedOnRun`), and invoice payment terms come from the funder the invoice bills most (falls back to the old current-funding rule for direct/family invoices).
  - Tests: `src/billing/invoice-funding-at-date.rp18.spec.ts` (13: resolver mid-period change, late charge on an ended line, 23:30 BST on 31 Mar → council and 00:30 BST on 1 Apr → private with the private start stored as local midnight, new line added before the old one ended, undated/rejected lines, no funding; calculation-level tests for the same cases through `calculateUnderLease`; snapshot share for a funder not in force; bill-to from the billed line; payment terms from the funder billed most). `funding-at-date.pc10.spec.ts` still passes (pay behaviour unchanged).
  - Left: (1) storing `serviceUserFundingId` on the reconciliation at pricing time and visit pricing (`visit-reconciliations.service` evaluate / `loadPerFunderChargeCalculation` callers there, `chargeCards.resolveForServiceUser` for late cancellations) still use today's funding and charge card — the invoice now re-resolves by day, but the stored `billableAmount` of a multi-funder visit may have been priced on today's lines; (2) the per-funder charge path is still float arithmetic (RP-28).
- **Status update (2026-12-06, after the coordinator's UI check):** Now fixed at the reconciliation step too.
  - Commits: careflow-api `a548503` (reconciliation by date, stored priced funding), `f471ab5` (payer label). Migration `20270301000600_visit_reconciliation_priced_funding`.
  - Found in UI testing: Robert Chen's funding ended 2026-12-04, but his 2026-12-05 visits showed "Approved For Both" in Visit reconciliation with no exception. The problem only showed up at invoicing ("No funding in force on 2026-12-05"), because evaluation read the client's current funding.
  - What changed:
    - `loadFundingSnapshot` in `visit-reconciliations.service.ts` now resolves funding for the visit's local day with `invoiceFundingOn`. Readiness checks use the line in force that day.
    - When the client has funding but none covers the day, the blocking FUNDING_SETUP_INCOMPLETE exception reads "No funding in force on <day> — the visit cannot be charged until the funding covers that day (Funding tab)". An approved visit therefore goes back to review.
    - The charge card is resolved from that day's line: `ChargeCardsService.resolveForServiceUser(serviceUserId, { fundingId })`. Multi-funder pricing gets `fundingLineIds` for the lines in force that day.
    - The priced line is stored as `VisitReconciliation.serviceUserFundingId`. It is part of the frozen charge (CHARGE_FIELDS, and the trigger redefined in 000600).
    - Invoicing reuses it: a visit priced on a line that no longer covers its day becomes an exception asking for re-evaluation.
    - Late-cancellation charge cards use the funding of the cancelled visit's day.
    - Run lines with no funding show "No funding on <day>" ("Funding unclear on <day>"), not "Direct / family", and are grouped apart from real direct lines.
  - Tests:
    - `visit-reconciliation-funding-at-date.rp18c.spec.ts` (5): ended-the-day-before gives the issue naming 2026-12-05; funder change at 23:30 / 00:30 BST picks the right line, and an ended line counts as active for its days; no funding keeps "No funding set up"; the charge card comes from the day's line; invoicing flags a visit priced on a line no longer in force.
    - `invoice-run-payer-label.rp18b.spec.ts` (2).
  - Existing reconciliations are re-evaluated by the existing paths (funding change, sync completed visits, evaluate). Rows already charge-locked keep their charge and get no stored funding line.
- **Current status (2026-12-07):** Fully fixed. The part left open on 6 Dec (visit pricing at completion read today's funding) was fixed at the reconciliation step (`a548503`, see the status update above): each visit is priced on the funding in force on its day, and a day with no funding is flagged. Checked in code: `visit-reconciliations.service.ts` resolves the charge card with the funding line in force on the visit's day (`resolveForServiceUser(…, { fundingId })`), and `visit-reconciliation-funding-at-date.rp18c.spec.ts` covers it.

#### RP-19 — Critical — The accepted quote's price, payers and extras never reach billing; funding and charge card are re-keyed
- **Sources:** BE-7, UX-6.
- **Where:**
  - `quotations.service.ts:2925-3169`;
  - `crm.service.ts:856-899` (copies only `fundingTypeId`);
  - schema:17538-17556 `EnquiryQuotationFunding`;
  - schema ~17429 (quote `hourlyRate`: "charge cards are not used");
  - no reference to EnquiryQuotation in billing or service-user-funding.
- **Current behaviour:**
  - The accepted version holds the rates, `chargeCardId`, payer splits, `pricingSnapshot` and extras (set-up fee, mileage, discount).
  - Conversion creates no `ServiceUserFunding`, charge card assignment or one-off charge.
  - A family who accepted £24.00/h with a 10% discount and a £50 set-up fee is invoiced at the branch standard £28.50/h, with no discount and no fee.
  - The private payer has to be re-created as a "funder".
- **Root cause:** Quote pricing and billing pricing are separate engines, with no mapping between them.
- **Enterprise fix:** On conversion, in one transaction:
  - create funding lines from `fundings[]`, with the start date from `proposedStartDate`, one payer per row, and the status carried over;
  - for PRIVATE_CLIENT, create a person or family funder with its billing contact;
  - create a client-specific, versioned charge card (or rate override) from the frozen quote rates, effective from the start date;
  - add one-off charges for the extras;
  - store `sourceQuotationVersionId` on each of these.
  - Later price changes go through re-quote or an audited charge-card amendment.
  - Show a "Billing matches quote" check on the funding tab.
- **Acceptance criteria:**
  - After conversion, a visit matching a quoted pattern is priced at the quoted amount, to the penny.
  - Funding lines and set-up fees exist and link to the version.
  - Mixed LA and private quotes give two funding lines with the matching split.
  - An end-to-end test runs from quote to invoice amount.
- **Status (2026-12-06): Partly fixed** (branch `journey-pricing`). API commits `19d7872` (carry-over + check), `6796a37` / `9a0eed8` (RP-29 part, below); admin `9d7be114`.
  - **What now happens:** converting an enquiry with an accepted quote — quote page "Create service user", Mark as won (`activateServiceUser`), and linking from the Add-service-user form (`linkServiceUser`) — calls `QuoteBillingCarryOverService.applyInTx` inside the conversion transaction, under the per-person funding advisory lock (RP-21). It creates:
    - one `ServiceUserFunding` line per payer on the accepted version plus "the client pays the rest" (`sourceQuotationPayerKey` = `funding:<id>` or `client-remainder`), start = `proposedStartDate` (else service start, else today in the org timezone), end = `proposedEndDate`; percentages carried exactly (Decimal), a £/week or £/visit amount turned into its share of the quoted week to 2 dp and flagged; splits total exactly 100; weekly amount, contribution, authorised weekly carer hours, reference and hourly rate from the quote;
    - status: the client's own share and CONFIRMED third-party funding → APPROVED (future start) / ACTIVE, with approvedAt/By = the converting user and the quote reference; PENDING_APPROVAL → PENDING for normal approval; a third party named but with no funder record is matched by exact name or left without a funder and flagged;
    - for a private client, a person/family `Funder` (`privateClientServiceUserId`, unique) with the enquiry contact as billing contact/email/phone/address, reused on re-run;
    - a service-user `ChargeCard` (`assignmentLevel SERVICE_USER`, ACTIVE, code `Q-<quote no>-V<n>`, `sourceQuotationVersionId` unique) built from the frozen snapshot rates by `buildQuoteChargeRules`: hourly, weekend/bank-holiday (hourly or %), short-visit prices as exact-length FIXED rules (each quoted length a band covers + each band limit ≤ 60 min), sleeping/waking nights, a visit's own price; priorities (bank holiday 20 > weekend 10 > any day 0) so `calculateBillableAmount` picks the rule the quote used. Set as `defaultChargeCardId` on every new line and on the person (if empty). Pre-hand-pricing quotes priced from a shared card get that card's rules copied;
    - `ServiceUserAgreedCharge` rows (new construct) for set-up fee, mileage (miles × rate), £ and % discounts, other extras, linked to the quote extra and billed to the client line (else primary);
    - a `QuoteBillingCarryOver` row (unique per version) with a summary of what was created and what needs review; one audit entry `quote_billing_carried_over`.
  - **Idempotent:** every part is keyed (line per version+payer, card per version, charge per quote extra, record per version); re-running creates only what is missing. A different version on a person already carried → 409 (amendments are RP-06's re-quote flow). Funding already recorded that would break the 100% split rule is left alone with the reason recorded; `POST /service-users/:id/quote-billing/apply` completes it later and also sets up people converted before this change.
  - **"Billing matches quote":** `GET /service-users/:id/quote-billing-check` prices every quoted visit (typical week from the snapshot, one-off dates, the next bank holiday) both with the quote's `priceOccurrence` and with `calculateBillableAmount` on the card(s) visit reconciliation would use (per-funder cards when splits apply, else `ChargeCardsService.resolveForServiceUser`), and compares payers/splits, lists agreed extras, split-coverage problems and carry-over issues. Status MATCHES / DIFFERS / NOT_CARRIED / NO_ACCEPTED_QUOTE. Shown as a panel at the top of the Funding tab with "Apply accepted quote".
  - **Migration** `20270303000000_quote_billing_carry_over` (additive): `ServiceUserFunding.sourceQuotationVersionId`/`sourceQuotationPayerKey` (+unique pair, FK SetNull), `ChargeCard.sourceQuotationVersionId` (unique, FK SetNull), `Funder.privateClientServiceUserId` (unique, FK SetNull), tables `billing.ServiceUserAgreedCharge` and `billing.QuoteBillingCarryOver`, enums AgreedChargeKind/Frequency/Status.
  - **Tests:** `src/billing/quote-billing-carry-over.util.spec.ts` (17: rules for every rate type priced back through the billing engine, what cannot be held, payer splits incl. £ contributions and >100%, extras, frequency order); `src/billing/quote-to-billing.rp19.e2e.spec.ts` (9: real `CrmService.activateServiceUser` → lines/card/funder/extras → `resolveForServiceUser` + `calculateBillableAmount` give the quoted £18.00 / £27.00 BH / £15.00 / £16.50 Sat / £52.80 double-up; mixed 60/40 via `loadPerFunderChargeCalculation` = £15 + £10 of £25; idempotency; pending funding; overlap left alone then completed by Apply; total-amount quote; second version refused; the pre-fix £21.38 for comparison), on an in-memory Prisma (`src/billing/testing/in-memory-prisma.ts`); `crm.service.spec.ts` (+1, and the link test asserts the hook). `test/payroll-int/enquiry-quotations.int-spec.ts` updated (constructor, cleanup, assertions) but **not run** (its harness uses a separate `_payroll_test` database). Admin `QuoteBillingMatchCard.test.tsx` (3). Live run against careadmin_pricing via the real services: private and mixed quotes carried, check MATCHES on 14 and 6 visits, second conversion ALREADY_APPLIED (enquiries ENQ-RP19-0119-PRI / ENQ-RP19-0119-MIX).
  - **Left / deferred:** invoice runs do not yet bill `ServiceUserAgreedCharge` rows (invoice-run code is being rewritten in another batch; the Funding tab says so) — so the set-up fee and discount reach the bill only once that is wired; RP-28 (bill-to per funder) deferred. Not representable on a charge card, and therefore reported by the check rather than guessed: total-amount (SUMMARY) quotes, a visit's own price over 60 minutes, short-visit bands over 60 minutes, two different quoted prices for the same visit length/day, cross-midnight visits on a weekend boundary (billing splits by clock time, the quote prices by start day), multi-carer visits when the organisation's multi-carer charge mode is FIXED. Audited charge-card amendment and re-quote supersession belong with RP-06. CONFIRMED funding is approved by the converting user (RP-20's maker/checker will need a decision here).
- **Status update (2026-12-06, after coordinator review): three defects found in the UI run fixed.** API `2db2c07`, `72bb0b6`, `72607aa`; admin `b21ee1bc`, `069ad4ff`, `48f8b09d`.
  - **Private payer billing contact was the referrer (bug).** On ENQ-2026-0001 (a referral) the private payer account and funding line got the referring social worker as billing contact, because the carry-over used the enquiry contact. Now the paying person or family is recorded on the quote (`EnquiryQuotationVersion.clientPayer*`: name, relationship, email/phone, invoice address) via `PUT …/versions/:versionId/client-payer` (allowed on an accepted version until billing is set up; timeline event + audit). Every conversion route refuses with 409 `QUOTE_BILLING_NOT_READY` / `CLIENT_PAYER_MISSING` (listing what is missing) and creates nothing when a client share has no complete payer; the private payer account and the client line take their contact and invoice address from that payer only. The enquiry contact is offered as a starting point only on a family/self enquiry (`suggestedClientPayer`), never on a referral. Admin: "Who pays" row on the Create service user checklist and a payer panel on the quote's Who pays step with "Record who pays"; Create is disabled while it is missing. Migration `20270303010000_quote_client_payer`.
  - **Private payer accounts listed with the organisation's funders (design).** They now belong to their person only: `GET /funders` returns organisation funders, plus that person's own account with `?serviceUserId` (branch-checked); the quote funder picker, global search, survey outside people, referral funder matching, setup-checklist counts and charge-card bulk assignment use organisation funders only; a funding line refuses another person's account and the carry-over never name-matches one. No migration (`privateClientServiceUserId` marks them). Remaining: the payer account's own details are edited through the person's funding line billing contact; an "edit payer account" action on the Funding tab would complete this.
  - **Council-funded referral silently billed 100% to the client (journey).** When the enquiry's funding route is council / NHS / direct payment / mixed and the quote has no third-party payer, `billingReadiness` carries `FUNDING_TYPE_MISMATCH` and conversion refuses (409) until the funder is on the quote or someone with `crm.manage` + `service_users.funding.approve` records why the client pays (`PUT …/client-pays-reason`; reason kept with who/when, timeline, audit). Admin: warning on the Who pays step and Create page, "Funding matches the enquiry" checklist row, "Record why the client pays" dialog. Migration `20270303020000_quote_client_pays_reason`.
  - **Tests:** `quote-billing-readiness.util.spec.ts` (4), `quotation-client-payer.spec.ts` (3), `funder-scope.spec.ts` (4), e2e +6 (referral without payer → 409 and nothing created; family enquiry still needs the payer; Self payer; council-funded referral → 409; council on quote or recorded reason → converts; another person's payer account never matched); admin `QuoteServiceUserPage.test.tsx` +3.
  - **Live (careadmin_pricing, real services):** referral ENQ-RP19-0306-PEND (LA spot purchase, accepted EQ-2026-0006 with no funder or payer) is refused 409 with FUNDING_TYPE_MISMATCH + CLIENT_PAYER_MISSING and left unconverted; ENQ-RP19-0306-FIXE refused, then after a recorded reason still refused for the payer, then converted with the payer Grace Fixed as payer account and line billing contact (not the referrer); Settings → Funders lists 5 organisation funders and none of the 6 private payer accounts; the person's own picker includes theirs.
  - **Existing data:** Margaret Okafor-Test's payer account (made before this fix) still holds the referrer's contact; correct it on her funding line or re-run on fresh data.
- **Status update (2026-12-06, integration): agreed charges are billed.** careflow-api `6eb639a`; careflow-admin `0708fb57`. Migration `20270304010000_invoice_run_agreed_charges`.
  - What now happens: invoice runs bill ACTIVE `ServiceUserAgreedCharge` rows: a one-off once on its date; a weekly / monthly £ charge (mileage = miles × rate, other extras, £ discounts) once per Monday-to-Sunday week / calendar month in force on any day (no part periods); late occurrences like late visits (unless another open run covers the day); people follow the run's cadence filter. A % discount is a negative line: that % of what the run bills the discount's payer line for the person (visits dated in its window plus recurring agreed charges; for a one-off discount, the one-off charges), rounded once (Decimal, half up). Payer = the charge's funding line or the primary line in force on the occurrence's day (dated resolver), so the single bill-to resolver addresses it; missing payer / no primary / no amount → exception line (claims nothing).
  - Never twice: each agreed-charge line claims `AGREED_CHARGE:<charge>:<occurrence>` (new InvoiceRunClaim kind) in the calculation transaction; Lock takes/releases them like visit claims. Approval moves the run's one-offs ACTIVE → INVOICED with the run (guarded updateMany; 409 and nothing approved if one changed). Test resets give invoiced one-offs back.
  - Admin: the "Invoice runs do not add these yet" note is gone; the panel says how runs bill extras and marks invoiced one-offs; Invoices tab shows "Agreed charge" / "Discount" lines.
  - Tests: `src/billing/invoice-agreed-charges.rp19b.spec.ts` (13) incl. the acceptance case: a converted quote with a £50 set-up fee and 10% weekly discount gives Set-up fee £50.00 and Discount −£4.50 (10% of £45.00) on the first weekly invoice (total £90.50), not again on recalculation or on the next week's run (which gets −£1.80 on £18.00); weekly mileage on a monthly run; late one-off; claimed elsewhere / covered by another open run; cadence; no payer → exception without claim; primary line; approve guard. Admin `QuoteBillingMatchCard.test.tsx` updated.
  - Left: % discounts do not apply to late-cancellation or timebank lines (the quote's base is visits + extras); a mixed-funding % discount applies to its own payer's share only.
- **Current status (2026-12-07):** Partly fixed. Done: payers, prices, extras and the client payer carried over in the conversion transaction (`19d7872` and follow-ups), agreed charges billed (`6eb639a`), the bill-to per funder from stored shares (RP-28), and the quote is now the one accepted version (RP-06). Left, checked in code on 7 Dec:
  1. A % discount does not apply to late-cancellation or timebank lines.
  2. A person already billed from one accepted version cannot take a later accepted version: carry-over still returns `OTHER_VERSION_APPLIED`. Now that RP-06 supersedes the old acceptance, this needs a billing amendment flow: end the old lines and card, start the new ones from the new version's start date, audited.
  3. CONFIRMED third-party funding is approved by the converting user, which is waiting on RP-20's maker/checker.
  4. Quote shapes a charge card cannot represent (total-amount quotes, visits priced over 60 minutes, and the others listed above) are reported by the check rather than guessed. That is by design, not a gap.

#### RP-20 — High — Funding status can be set directly, bypassing approval; service user status can change through a general PATCH
- **Sources:** SEC-6 (1, 3).
- **Where:**
  - `create-service-user-funding.dto.ts:36-39` → `service-user-funding.service.ts:328`;
  - `PATCH …/funding/:id/status` (service :497-537) sets any status;
  - `approveFunding` (:568) has no precondition;
  - `CreateServiceUserDto.statusId` (:128) is inherited by update and applied at service :896.
- **Current behaviour:**
  - Funding can be made ACTIVE with no `approvedById` / `approvedAt`, so the approve permission is bypassed. An ENDED line can be "approved".
  - `service_users.update` can change status, bypassing `service_users.status.update`.
- **Root cause:** Create and update DTOs are reused for lifecycle fields, and transitions are not modelled as commands.
- **Enterprise fix:**
  - Remove status fields from create and update DTOs; records start in fixed states.
  - Each transition gets a command endpoint with a transition table (`assertFundingTransition`), its own permission and maker/checker.
- **Acceptance criteria:**
  - Sending `status` / `statusId` on create or patch returns 400.
  - Funding reaches ACTIVE only via `/approve`, and the approver differs from the creator.
- **Status (2026-12-07, batch 5): Fixed.** API `bcce2767`; admin `35003647`. No migration (uses RP-37's `20270306000000_financial_approvals`).
  - **Service user status** was already closed in batch 4 and re-checked here: `UpdateServiceUserDto` refuses a different `statusId` with 400 `STATUS_CHANGE_SEPARATE` (RP-60); status moves through `PATCH /service-users/:id/status` (`service_users.status.update`), `POST …/activate` and `POST …/readmit` (`service_users.care_start.activate`, care-start checks, RP-63). The edit form sends the unchanged status back, which is accepted. Recording a date of death still sets Deceased in the same save (one fact, audited); that is deliberate and not a bypass of the status permission's purpose.
  - **Funding status is no longer a field.** `status` is gone from `CreateServiceUserFundingDto` (so from the update DTO too); with the global `forbidNonWhitelisted` pipe, sending it on create or PATCH is a 400. A new line always starts **Pending** (it was Unknown, or whatever the client sent).
  - **`PATCH …/funding/:id/status` (set any status) is removed.** Status moves only through commands with a transition table (`src/service-user-funding/funding-transitions.util.ts`):
    - approve (RP-37 maker / checker): Pending / Unknown → Approved (starts later) or Active; an Ended, Rejected, Active or Suspended line cannot be "approved" (409);
    - reject (`PATCH …/reject`, reason ≥ 5 characters, `service_users.funding.status.update`): Pending / Unknown → Rejected, no longer primary;
    - suspend (`PATCH …/suspend`, reason, same permission): Approved / Active → Suspended (not billable);
    - resume (`PATCH …/resume`): Suspended → Approved / Active **through RP-37 approval** (it makes the line billable again, so whoever suspended or last changed it cannot resume it alone);
    - end (`PATCH …/end`): anything not Ended or Rejected → Ended (an Ended line can no longer be ended again).
    - Each command is a guarded write (`updateMany where status = what was read`, 409 if someone changed it), writes the reason on the line, supersedes any waiting approval for the line, and is audited with from / to / reason. Editing or deleting a line supersedes its waiting approval too (the RP-37 snapshot check would refuse it anyway; this shows it at once).
  - **Funding carried over from an accepted quote** (`QuoteBillingCarryOverService`) no longer starts third-party lines Approved / Active on the converter's say-so. A council / NHS / other third-party line confirmed on the quote is created Pending and asked for approval in the same transaction (maker = the person converting); under the default policy someone else approves it in Approvals or on the Funding tab, and if the organisation turns the funding kind off it is applied as a single-person approval. The client's own share starts in force as before, recorded as approved by the quote version's approver (quote approval is itself maker / checker from RP-07).
  - **Admin:** the funding form no longer has a Status picker (it shows the status and says how to change it). Lines show Approve (Pending / Unknown), Reject, Suspend, Resume, End according to their status, with a reason dialog; a line waiting for approval shows "Waiting for approval (asked by …)" with Approve / Reject / Withdraw for whoever may decide. A line dropped from a mixed-funding edit is ended through End (it used to be PATCHed to ENDED). Add Service User no longer creates the first funding line as Active: it starts Pending and is approved on the Funding tab.
  - Tests: `src/service-user-funding/funding-status.rp20.spec.ts` (9: status on create / update is a 400 through the real validation pipe; the transition table for approve, reject, suspend, resume, end; the refusal wording; suspend writes the reason, audits from / to and supersedes a waiting approval; reject of an Active line is 409 with nothing written; approve of an Ended line is 409 before anything is asked; approve of a Pending line is asked with the line's preparers and the snapshot; resume is asked for approval and never written directly; the snapshot changes with any approved field). `service-users.scope.spec.ts` covers reject / suspend / resume for another branch's person (404). `quote-to-billing.rp19.e2e.spec.ts`: the council share of a mixed quote is Pending and asked for approval with the converter as maker; the client share is Approved.
  - Live data to review (not changed by any migration): funding lines that are Approved / Active with no approver recorded were made so through the removed status route or the old create path. They stay as they are (they bill today); the list for the main database is in the batch 5 report so an approver can confirm them.
  - **Live (2026-12-07, API :3500 on careadmin_integration, checked in review):** funding line `6f3f9530-62e7-4863-8056-4580c102bc4d` (Grace Okafor paying for Margaret Okafor-Test, Approved). `PATCH …/funding/:id` with `status` → 400 (the field is not accepted); `PATCH …/suspend` with no reason → 400; with a reason → Suspended. `PATCH …/resume` as admin@careadmin.local → 200 with the line still Suspended and approval request `b8c81fd6-d570-430f-b4fe-dbd0be2f94e8` (FUNDING, "Resume funding …"); admin approving it → 403 "You asked for this approval. Someone else must approve it."; approver.batch5@careadmin.local approving → APPROVED and the line back to Approved.
  - Left: changing the billing terms of a line that is already Approved / Active (funder, dates, amounts, split, card) still takes effect without approval — new item **RP-65**.
  - **Journey work log cross-reference:** SSOT-14 (accepted quote's funding split becomes funding lines) was already closed by RP-19's carry-over; the part that waited on RP-20 — council funding confirmed on the quote being approved by the converting user — is closed here (Pending + approval by someone else).
- **Status update (2026-12-07, batch 5, QA lenses):** API `5209e4db`. Migration `20270306060000_one_primary_funding`.
  - Covers L4-M5-013: the invoicing funding resolver (`invoiceFundingOn`) no longer bills a Pending or Unknown line; a visit paid by one is an exception "Funding on <day> is waiting for approval (…)", left for the next run, until someone other than the maker approves the line (consistent with the care-start rule). Suspended stays "unclear"; Rejected never bills. Spec `funding-status.rp20.spec.ts` (+2). On the main database 1 line is Pending today.
  - Covers L4-M5-006: setting the primary line now takes the person's funding lock, and a partial unique index allows one primary line per person (the migration stops with a list if anyone already has two; none on either database). `approval-db-guards.race.spec.ts` (+1).

#### RP-21 — Medium — Split percentages: totals below 100% allowed, dates ignored, the last funder absorbs any difference
- **Sources:** BE-15.
- **Where:** `api/billing/funding-contract.util.ts:14-41`; `billing-run.util.ts:66-87`.
- **Current behaviour:**
  - Council 50% plus client 30% is accepted. On a £100 visit the client is billed £50.
  - Sequential 100% lines (council to 31 Mar, private from 1 Apr) are rejected as 200%, so staff remove the percentages as a workaround.
  - The remainder is not rounded, and is held as a float.
- **Enterprise fix:**
  - Splits must total exactly 100% within every overlapping date range, checked under a per-person advisory lock.
  - Allocate with Decimal, using the largest remainder.
  - Refuse to bill when the splits for the visit date are not 100%.
- **Acceptance criteria:**
  - Overlapping lines that do not total 100% cannot be saved; sequential 100% lines can.
  - Split amounts sum to the total, to the penny.
- **Status (2026-12-06): Partly fixed — validation part done** (branch `journey-pricing`). API `3b0c807`; admin `83187195`.
  - **What now happens:** `findFundingSplitCoverageViolations` (`funding-contract.util.ts`) cuts a person's billable lines (not deleted, active, not ENDED/REJECTED/SUSPENDED) into date ranges; where 2+ lines overlap and any has a split, every line must have one and they must total exactly 100.00 (Prisma.Decimal, no tolerance). Single-line ranges are unconstrained (sole payer; lets a share be saved before its partner). Every funding change in `ServiceUserFundingService` (create, update, delete, status, approve, end) takes `pg_advisory_xact_lock(hashtext('service-user-funding:<id>'))` before writing and checks the final state in the same transaction, scoped to the changed line's old+new dates so an existing stored problem elsewhere does not block unrelated edits. Errors are 400 `FUNDING_SPLIT_COVERAGE` with per-range messages and line ids. New `PUT /service-users/:id/funding-splits` changes several splits atomically (60/40 → 70/30), `GET …/funding-splits/coverage` lists every bad range (also shown in the "Billing matches quote" panel). The old float running-total check (dates ignored, only >100% refused) is removed. The admin mixed-funding save now creates lines without a split / at 0% and sets all splits in one call.
  - **Tests:** `src/billing/funding-split-coverage.rp21.spec.ts` (17): sequential 100% allowed, 50+30 and 60+50 refused, 33.33×3 refused / 33.33+33.33+33.34 accepted, missing split, partial overlaps, scope, lock-then-write-then-check order in `createForServiceUser`, atomic split service. Live: 70/40 refused with the message, 70/30 accepted, back to 60/40.
  - **Left / deferred:** largest-remainder Decimal allocation in `billing-run.util.ts` `splitAmount` and refusing to bill a visit whose splits are not 100% (deferred to the invoicing batch — that file is off-limits here). The admin mixed-funding save is still several API calls (create/update lines, then one atomic split call); a single atomic "save mixed funding" command is the remaining improvement.
- **Status update (2026-12-06, integration): remainder fixed.** careflow-api `9b7dccc` (allocator, timebank, exact per-funder pricing, preview) and `2aefe66` (visit shares, late cancellations).
  - `allocateFundingSplits` / `allocateLargestRemainder` (`funding-split-allocation.util.ts`): Decimal, largest remainder (ties to the earlier line), shares always sum to the total to the penny. Bills only a complete split for the day (one line; or one primary and no %; or % totalling exactly 100.00); otherwise an issue naming the day, each line's % and the total → exception line on the invoice, and on the visit a blocking FUNDING_SETUP_INCOMPLETE exception at evaluation. Used for visit charge shares, late cancellations and timebank weeks; the old float `splitAmount` "last absorbs" rule is gone (it remains only as a display helper for the visit preview). Per-funder pricing is exact Decimal.
  - Tests: `src/billing/funding-split-allocation.rp21b.spec.ts` (6), `invoice-timebank.service.spec.ts` updated to Decimal.
- **Current status (2026-12-07):** Fully fixed. The parts left on 6 Dec (largest-remainder Decimal allocation, refusing to bill a split that is not 100%) were done in integration (`9b7dccc`, `2aefe66`). Checked in code: `billing-run.util.ts` allocates to the penny, and `funding-split-coverage.rp21.spec.ts` plus the allocator specs pass in the full suite run on 7 Dec.

### F. Invoicing

#### RP-22 — Critical — The same visit can be invoiced twice (overlapping runs)
- **Sources:** BE-2.
- **Where:** `invoice-runs.service.ts:2228-2272` (claim check), `:2508-2534` (write), `:2803-2821` (lock); `InvoiceRunLine @@unique([invoiceRunId, visitReconciliationId, …])` is unique within one run only.
- **Current behaviour:**
  - "Claimed elsewhere" is read outside the transaction, before a long pricing loop, and the final write does not check again.
  - `lock` sets `includedInInvoiceRunId` only where it is null. It **silently skips** visits another run already holds, but the line and `netTotal` remain.
  - A weekly run and a monthly run calculated at the same time both bill visit V, and both lock "successfully".
- **Root cause:** Ownership of a reconciliation by a run is not atomic and not enforced by the database.
- **Enterprise fix:**
  - Add `InvoiceRunVisitClaim(visitReconciliationId @unique, invoiceRunId)` (and the same for cancellations and timebank weeks), inserted in the same transaction as the lines.
  - Take an advisory lock per run and per service user.
  - Lock fails, listing the visits, if another run owns any of them.
- **Acceptance criteria:**
  - Concurrent calculations end with every visit in exactly one run.
  - A database constraint makes a double claim impossible.
- **Status (2026-12-06):** Fixed.
  - Commit: careflow-api `7c64e9d`. Migration `20270301000100_invoice_run_claims`.
  - What changed: new table `billing.InvoiceRunClaim` (enum `InvoiceRunClaimKind`: VISIT, LATE_CANCELLATION, TIMEBANK_WEEK) with unique `claimKey`, unique `visitReconciliationId`, unique `scheduledJobCancellationId` (FKs Restrict; run FK Cascade). Keys: `VISIT:<reconciliation>`, `CANCELLATION:<cancellation>`, `TIMEBANK_WEEK:<service user>:<Monday>:<n>` where n = CHARGED timebank rows already recorded for the week + 1 (a locked week can still be credited later; two open runs can never settle the same week). Claims are written in the calculation's write transaction, after `pg_advisory_xact_lock(hashtext('invoice-run-claims'))` (`src/billing/invoice-run-claims.util.ts`, `claimForRun`), and replaced with the lines on recalculation. Calculate excludes anything claimed by another run (relation filter) and, if another run claimed some visits while it was calculating, works the run out again (up to 3 attempts) or ends with 409 `InvoiceRunClaimConflictException` naming them (the run is restored per RP-25). P2002 from the unique index is reported the same way. Lock takes missing claims (runs calculated before this change), fails with 409 naming visits/cancellations/weeks owned by another run, and no longer silently skips a visit another run already has in `includedInInvoiceRunId` (`markInvoicedByRun`). Timebank "week on another open run" now reads claims. Test-reset `clearAll` deletes claims with lines. Migration backfills claims from locked runs, recorded timebank weeks and open run lines (earliest run wins; a later duplicate fails to lock until recalculated).
  - Tests: `src/billing/invoice-run-claims.rp22.spec.ts` (12: claim building incl. funder lines sharing a claim and timebank settlement numbers; second run refused with names; idempotent re-claim; race past the check refused by the unique constraint; advisory lock taken before reading; Lock marks all visits; Lock 409 on a visit claimed elsewhere and on one invoiced elsewhere; Calculate retry then success; Calculate gives up after 3 and restores). Database check run against `careadmin_journey`: a second claim with the same key is refused with P2002 on `claimKey` (rolled back).
  - Left: the timebank USED pool (hours already charged used by visits) is not claimed per pool, only per visit; two runs for the same service user at once could each use the same remaining pool hours (only possible with overlapping custom-span runs, as weekly and monthly runs split service users by cadence).
- **Status update (2026-12-06):** Backfill corrected.
  - Commit: careflow-api `55bfcdb`. Migration `20270301000400_invoice_run_claims_drop_exception_claims`.
  - Problem: step 2 of the claim backfill claimed visits from exception lines too, contradicting RP-23.
  - Migration: on runs not yet locked (DRAFT..APPROVED), deletes visit and cancellation claims with no exception-free line on that run. It also releases any charge lock held by a run that does not claim the visit.
  - Code: Lock now gives up claims the run does not bill, and the charge locks it put on those visits (`releaseUnbilledClaims`, via the database's sanctioned release path). The code can no longer leave such a claim.
  - Claim clashes now name the other run's invoice number, with a next step for where it happened (see RP-24 status update on messages).
  - Test: `invoice-run-exceptions.rp23.spec.ts`, "locking a run that still claims (and charge-locks) an exception visit gives it up through the release path".

#### RP-23 — Critical — Exception lines become £0 lines; approving and locking marks those visits as billed, so the revenue is lost
- **Sources:** BE-3.
- **Where:**
  - `invoice-runs.service.ts:2313, 2329-2346` (`amount: 0`), `:2428`;
  - `:2555-2558` (approve accepts EXCEPTION_FOUND, **verified by hand**);
  - `:2788-2820` (lock claims every line).
- **Current behaviour:**
  - A new client with no funding row (RP-19) has every visit at £0 with "No active funding contract".
  - A manager approves the run with exceptions and locks it.
  - Those visits now have `includedInInvoiceRunId` set and are never picked up again, and no trace is left.
- **Root cause:** An exception line is treated as invoiced, and approval does not separate the clean lines from the exceptions.
- **Enterprise fix:**
  - Exception lines must not claim their reconciliation and are never issued.
  - Either refuse approval while exceptions are open (an override needs a separate permission, a reason and an audit entry), or approve with the exception lines excluded, which releases them to the next run.
- **Acceptance criteria:**
  - After locking a run with exceptions, the reconciliations behind those exceptions have `includedInInvoiceRunId = null` and appear in the next run.
- **Status (2026-12-06):** Fixed (design: approve with exceptions excluded, reason required and audited).
  - Commits: careflow-api `d16375d`; careflow-admin `be3f968f`. Migration `20270301000200_invoice_run_exceptions_excluded` (audit action `EXCEPTIONS_EXCLUDED`).
  - Why this design: every exception line the code produces is a £0 line (no funding, no charge card, no billable amount, unpriced cancellation or timebank week) and the code already has a late-charge path that bills a released visit in the next run. Refusing approval while any exception is open would hold every clean invoice of every other client hostage to one client's missing funding; excluding the exception lines at approval issues the clean invoices and sends the problem visits on to the next run once fixed, with a recorded reason.
  - What changed: exception lines never claim their visit or cancellation (`claimsForRunLines(…, { claimsExceptions: false })`) at calculation or lock. `POST /billing/invoice-runs/:id/approve` takes `{ exceptionsReason }` (`ApproveInvoiceRunDto`); when the run has exception lines a reason of at least 5 characters is required (400 otherwise, nothing changes). In the approval transaction the exception lines are deleted from the run, any stale claim on those visits released, totals recomputed exactly (`sumLineAmounts`, Prisma.Decimal), the invoice document of a person whose every line was an exception removed, and `EXCEPTIONS_EXCLUDED` audited with the reason and every line (type, service user, reconciliation/cancellation id, week, visit ref, description, amount, message); the APPROVED entry carries the count and reason. Lock only claims and marks lines without an exception, so older approved runs cannot mark exception visits as invoiced. Admin: Approve on a run with exceptions (list and run page) opens a dialog explaining the lines go to the next run and asking for the reason; the audit trail shows "Exceptions left for the next run".
  - Tests: `src/billing/invoice-run-exceptions.rp23.spec.ts` (6: exception visit not claimed; approve refused without reason and rolls back; approve with reason removes the lines, recomputes 70.30 exactly, counts, documents, audit metadata; clean run approves without reason; after approve + lock the exception visit has `includedInInvoiceRunId = null` and no claim while clean visits are invoiced; legacy approved run with exception lines never marks them).
  - Left: a separate permission for approving with exceptions (maker/checker) is RP-37; per-exception "fix it" actions are RP-31.

#### RP-24 — High — Visits already invoiced can be re-priced or have their approval reset afterwards
- **Sources:** BE-4.
- **Where:**
  - `visit-reconciliations.service.ts:1658-1680` (`reEvaluateForServiceUser`, `update`), `:2748-2770` (`recalculateAmounts` with force), `:4203-4231` (repair path);
  - `service-user-funding.service.ts:68-79` (every funding change triggers re-evaluate).
  - Only `setBillableAmount` checks invoicing (`:1985-1996`).
- **Current behaviour:**
  - Locking an invoice run does not set the reconciliation to LOCKED; that status is driven by payroll.
  - A later funding change rewrites `billableAmount` on visits that are already on a SENT invoice, or drops them back to PENDING_REVIEW.
  - Funding-usage, timebank and aged-debt figures then disagree with the invoices that were issued.
- **Root cause:** "Invoiced" is not a frozen state on the charge side.
- **Enterprise fix:**
  - Add a charge-side lock on the reconciliation, set atomically when a run approves or locks the visit.
  - Every writer of billable fields refuses or skips charges that are locked.
  - Corrections go through credit notes (RP-27).
- **Acceptance criteria:** Once a run is APPROVED or later, no code path changes its reconciliations' billable fields. Tests cover funding changes, forced recalculation, bill-window edits and attendance corrections.
- **Status (2026-12-06):** Fixed.
  - Commit: careflow-api `0815bce`. Migration `20270301000300_visit_reconciliation_charge_lock`.
  - What changed: `VisitReconciliation.chargeLockedByInvoiceRunId` (FK to InvoiceRun, SetNull) and `chargeLockedAt`, set for every visit the run claims inside the approval transaction (`lockChargesOfRun`; Lock repeats it for runs approved earlier). `src/billing/charge-lock.util.ts` defines the charge columns (billable minutes/amount, bill start/end, charge card and source, overrun bill basis, currency) and the charge-approved statuses (APPROVED_FOR_INVOICE, APPROVED_FOR_BOTH, LOCKED). In `visit-reconciliations.service.ts`: `evaluateInternal` treats a locked row as frozen billable even on forced recalculation, skips the per-funder repair, and writes through `withoutChargeChanges` (charge columns dropped; pay-side status kept charge-approved: PENDING_REVIEW/REQUIRES_MANAGER_APPROVAL/REJECTED_FOR_PAY → APPROVED_FOR_INVOICE, APPROVED_FOR_PAY → APPROVED_FOR_BOTH); the evidence-changed "back to review" write, `flagPayStepFailed`, `approve`, `reject` (pay) and both overrun decisions write through it too; `update` with bill-window fields, `setBillableAmount`, `reject` with scope INVOICE and charge-only overrun decisions (including on settled visits) are refused with 409 naming the invoice (`assertChargeEditable`); a locked removed-carer row is not superseded. Funding changes reach this through `reEvaluateForServiceUser` → `evaluateInternal`, so they no longer rewrite invoiced charges. Backstop: Postgres trigger `billing.visit_reconciliation_charge_lock_guard` rejects (check_violation, `CHARGE_LOCKED: …`) any update of a locked row that changes those columns or moves status out of the charge-approved set; releasing the lock (run deleted, test reset only) is allowed. `ChargeLockable` requires the column so a row loaded without it cannot be judged unlocked by mistake. Backfill locks visits claimed by runs already APPROVED or later.
  - Tests: `src/billing/charge-lock.rp24.spec.ts` (10: an evaluation payload for a funding change / forced recalculation / attendance correction keeps the charge and maps status; unlocked untouched; status mapping; missing column refused; approve sets the lock inside the transaction; 409 for billable amount, bill window, charge rejection and charge-only overrun; pay-only edit still allowed; unlocked visit unaffected). Database check run against `careadmin_journey` in a rolled-back transaction: changing `billableAmount` of a locked row and moving it to PENDING_REVIEW are refused by the trigger; a pay change with APPROVED_FOR_INVOICE is accepted; deleting the run releases the lock.
  - Left: the bill part of `pricingSnapshot` can still be rebuilt for display by a forced evaluation of a locked visit (the invoiced figures themselves cannot change); corrections need credit notes (RP-27).
- **Status update (2026-12-06):** Trigger bypass closed; messages fixed.
  - Commits: careflow-api `58a7021` (trigger), `9ffbcd5` (messages). Migration `20270301000500_charge_lock_release_guard` (redefined again in 000600 to add `serviceUserFundingId`).
  - Found by the coordinator: `UPDATE ... SET "chargeLockedByInvoiceRunId"=null, "billableAmount"=1` succeeded, because the guard only checked rows whose new lock was still set.
  - The trigger now:
    - checks the charge columns and status on every row that was locked, whatever the new lock;
    - lets the lock change only when the run it names no longer exists (the ON DELETE SET NULL path, test reset only), or through the release path: `careflow.charge_lock_release` set to that run, for a visit that run no longer claims.
  - `prisma/scripts/verify-charge-lock-trigger.js` checks this in rolled-back transactions. Run on careadmin_journey with these results:
    - refused: clearing the lock together with a charge change; clearing it while the run exists; the release path while the run still claims the visit; the release path with a charge change;
    - accepted: the release path for an unclaimed visit, and deleting the run.
  - Spec `charge-lock-trigger.rp24b.spec.ts` (3) pins the rules in the latest trigger definition.
  - Messages: every frozen-charge and claim refusal now comes from `invoice-lock-messages.util.ts` and names the invoice (number and period). The old texts sent people to things that do not exist ("credit note instead", "unlock or remove", "Delete or re-run"). Now:
    - a frozen visit or cancellation charge says finance must correct that invoice, issuing the credit note in the accounts system, since CareAdmin has no credit notes yet, and says where to note the reason;
    - a claim clash while calculating says to calculate again;
    - a clash at lock says nothing changed and to contact CareAdmin support quoting the run and visits.
  - These refusals are 409s. Spec: `invoice-lock-messages.spec.ts` (3).
- **Status update (2026-12-07, batch 5):** JRY-100 re-check: visits billed on runs approved by older code after the first backfill had `includedInInvoiceRunId` but no charge lock, so their bill window could still be edited (200 on PAID INV-1002). Migration `20270306050000_charge_lock_backfill_issued_runs` locks every such visit to the run that already claims or included it (0 rows on careadmin_integration; 2 rows on the main database, fixed when it migrates). API `aed07805`.

#### RP-25 — High — Invoice run status changes are not atomic, and CALCULATING has no way out
- **Sources:** BE-5, SEC-9 (part).
- **Where:** `invoice-runs.service.ts:2207-2218, 2513, 2553-2572, 2777-2814, 2843-2860`; `MUTABLE_STATUSES` at :63-67.
- **Current behaviour:**
  - Each step reads the status, then does an unconditional `update({where:{id}})`.
  - A Calculate that runs at the same time as a Lock can leave a LOCKED run with its lines replaced and its status set back to READY_FOR_REVIEW.
  - Any error after CALCULATING is set (pricing, timebank, the P2002 in RP-28) leaves the run stuck in CALCULATING for good. There is no reset or delete endpoint, and its old lines keep blocking those visits.
- **Enterprise fix:**
  - One transition helper (`updateMany where status in allowedFrom`; a count of 0 gives 409) inside the side-effect transaction.
  - Run calculation as a job with a lease and an advisory lock; on failure, roll back to the previous status and record the error.
  - Write an explicit transition table.
- **Acceptance criteria:**
  - A concurrent calculate and lock give one success and one 409.
  - A forced error during calculation leaves the previous status and an error message.
  - No run stays in CALCULATING longer than its lease.
- **Status (2026-12-06):** Fixed.
  - Commits: careflow-api `24b7810`; careflow-admin `4414f117`. Migration `20270301000000_invoice_run_calculation_lease`.
  - What changed: `src/billing/invoice-run-state.util.ts` holds the explicit transition table (`INVOICE_RUN_TRANSITIONS`) and `transitionInvoiceRun` (a single `updateMany` where `status in from` [+ extra conditions], count 0 → 409 ConflictException; a transition the table forbids is a programming error). Calculate, approve, lock, mark sent and the payment status sync (`payments.service.ts`) all use it inside the transaction that does their side effects. Calculation runs under a lease: new InvoiceRun columns `calculationToken`, `calculationStartedAt`, `calculationLeaseExpiresAt`, `calculationPreviousStatus`, `lastCalculationError`, `lastCalculationErrorAt`; the lease (10 min) is renewed while the calculation works and the result (lines, claims, documents, CALCULATED audit) is written only while the token still holds the run. Any failure restores the previous status with the error recorded on the run and a `CALCULATION_FAILED` audit entry (previous lines kept). A second Calculate during a live lease gets 409; one after the lease expired releases the run (recorded) and starts. New scheduled job `invoice-run-calculation-recovery` (every 5 minutes; catalogue, Azure Functions list, deploy workflow, README updated) releases runs whose lease passed; the migration gives runs already stuck in CALCULATING an expired lease and DRAFT as the status to return to. Mark sent accepts only LOCKED (RP-26). Admin run page shows "The last calculation did not finish" with the reason; audit trail label added.
  - Tests: `src/billing/invoice-run-lifecycle.rp25.spec.ts` (16: transition table incl. SENT only from LOCKED; forbidden transition never touches the DB; 409 on stale status; two concurrent Locks → one success, one 409, lock side effects once; Approve and Lock refused while calculating; second Calculate on a live lease 409; forced error restores previous status + error + audit; a failed calculation that lost its lease does not overwrite; lease fields set at start; recovery job releases an expired lease with reason, leaves a live one, releases pre-lease stuck runs to DRAFT; Calculate takes over an expired lease; mark sent refused on APPROVED/SENT and concurrent sends give one success). `src/jobs/job-catalogue.spec.ts`, `job-handler.registry.spec.ts` updated for the 19th job.
  - Left: calculation still runs inside the HTTP request (with the lease and recovery it can no longer get stuck); moving it to a background job is an option, not needed for correctness. `functions/test/trigger.test.ts` was updated but not run (the functions package has no node_modules in the worktree).

#### RP-26 — High — Runs can be sent without being locked; "Resend" always errors; "Mark sent" emails nothing
- **Sources:** BE-6, SEC-9, UX-15.
- **Where:**
  - `invoice-runs.service.ts:2843-2852` (**verified by hand**: accepts APPROVED, but the error text says "Lock the invoice run before marking as sent");
  - lock side effects at `:2788-2829`;
  - admin `InvoiceRunDetailPage.tsx:445-455` and `BillingInvoiceRunsPanel.tsx:389-398` ("Resend" on SENT calls `markSent`).
- **Current behaviour:**
  - APPROVED→SENT skips lock. Visits and cancellations are not claimed, and `invoiceTimebank.recordOnLock` never runs, so the next run charges the same timebank hours again.
  - Lock can then never run, because it requires APPROVED.
  - "Resend" on a SENT run always fails with a confusing message.
  - "Mark sent" uses a send icon but only changes the status. Actual emailing happens per person.
- **Enterprise fix:**
  - Allow SENT only from LOCKED.
  - Split "Record as sent" (status) from "Email invoices": a bulk send to every bill-to recipient, with a real resend for selected recipients that is audited `EMAIL_SENT`, and per-recipient `lastSentAt` shown.
- **Acceptance criteria:**
  - SENT is impossible without `lockedAt`, claimed reconciliations and recorded timebank weeks.
  - No button calls `markSent` on a SENT run.
  - Resend works and is audited.
- **Status (2026-12-06):** Fixed (status rules, real resend/bulk email with audit and per-recipient last sent). Per-recipient lastSentAt is derived from the EMAIL_SENT audit trail rather than a new column.
  - Commits: careflow-api `24b7810` (SENT only from LOCKED, in the RP-25 transition table) and `fc756eb`; careflow-admin `c2f7abd9`.
  - What changed: `markSent` accepts only LOCKED (guarded transition with `lockedAt` not null), so a run cannot be issued without the lock's claims and timebank records. Single-invoice email (`emailToServiceUser`) refuses runs that are not LOCKED/SENT/PART_PAID/PAID, and only offers "mark sent" on LOCKED. New `GET /billing/invoice-runs/:id/email-recipients` (one row per service user and payer with billing contact email, amount, last sent at/to from EMAIL_SENT audit) and `POST /billing/invoice-runs/:id/email-invoices` `{ recipients?: [{ serviceUserId, funderId? | "direct" }], markSent? }` which sends or resends through the existing per-service-user email path (attachment, document `lastSentAt`, `EMAIL_SENT` audit per email), reports skipped (no email) and failed recipients without stopping, and records a Locked run as sent once at least one email went out (never calls markSent on a Sent run). Admin: the broken "Resend" (it called markSent on SENT runs) is gone; Locked/Sent/Part paid/Paid runs show "Email invoices" / "Resend invoices" opening a recipient picker (all with an email ticked, last sent shown, optional "record as sent" on Locked); "Mark sent" is now "Record as sent" (Locked only, status only); single-invoice email buttons appear only once locked.
  - Tests: `src/billing/invoice-run-email.rp26.spec.ts` (9: refuses Approved; Locked sends to all with an email, skips the rest, records sent once; Sent resends to the selected recipient and never calls markSent; one-payer recipient without funder and direct lines; unknown recipient refused before sending; one failure does not stop the others; markSent false keeps Locked; single email refused on Approved; recipients list with last sent per payer). Mark-sent rules are in `invoice-run-lifecycle.rp25.spec.ts`.
  - Left: the email body is still the CSV attachment with "Dear recipient" (RP-30); sends are sequential inside the request (fine for a run's size; a queue would be needed for very large runs).
- **Status update (2026-12-06):** Blocker fixed. Email invoices now reaches the standard council setup.
  - Commit: careflow-api `4387763`.
  - Root cause: `getServiceUserEmailPreview`, which feeds the recipient list and single and bulk email, read only `ServiceUserFunding.billingContactEmail` and never fell back to the funder. Meanwhile `invoice-bill-to.util` (the run page bill-to) used the funder's billing details when the line has none of its own.
  - Fix: one resolver, `loadBillToResolver`, behind the run page / PDF / CSV bill-to, the email preview, the recipient list and both email paths.
    - Per payer share it takes the funding line the run billed (else the line live in the period): its own billing details if any, otherwise the funder's (`resolveInvoiceBillTo`).
    - Direct / family lines use the line's own details (`resolveDirectBillTo`).
    - A recipient's email is the resolved bill-to email.
    - Exception lines are left out of email amounts; share totals are summed exactly.
  - Spec `invoice-run-recipients.rp26b.spec.ts` (4): a line without own details plus a funder with an email gives the funder's email; a line with its own contact gives the line's; direct lines; the run page and the email agree.

#### RP-27 — High — Invoices cannot be corrected (no void, credit note, adjustment or dispute)
- **Sources:** BE-12.
- **Where:**
  - `invoice-runs.controller.ts:131-188` (only create, deleteAll (test only), calculate, approve, lock, send and email);
  - `InvoiceRunLineType.ADJUSTMENT` has no writer, and nothing writes `DISPUTED`;
  - `visit-reconciliations.service.ts:1996` tells users to "Delete or re-run that invoice run", which is impossible in production.
- **Current behaviour:** A wrong rate on an approved run can only be fixed outside CareFlow, so the receivables ledger drifts.
- **Enterprise fix:**
  - Credit notes and supplementary invoices that reference the original document and lines.
  - Void before sending, with a reason, which releases the visits.
  - A DISPUTED status with a reason, which pauses reminders and is resolved by a credit or a confirmation.
  - Correct the error messages.
- **Acceptance criteria:**
  - A locked line can be corrected with a credit plus a re-bill, linked in the audit trail.
  - Totals per person and per funder net correctly.
- **Status (2026-12-07, batch 5): Fixed.** API `c2157a53`; admin `0f6d7491`. Migration `20270306040000_invoice_corrections`. Covers JRY-101 and the screen half of JRY-47.
  - **A sent invoice is never edited in place.** Every correction names one payer's invoice (RP-34) through `InvoiceCorrectionsService` (`/billing/invoices`, organisation finance scope like invoice runs):
    - **Void** (`POST /billing/invoices/:id/void`, reason ≥ 5, `billing.invoices.correct`): only on a locked run, before the invoice is emailed or the run recorded as sent, and with nothing paid or credited; otherwise 409 with the reason ("This invoice has been sent, so it cannot be voided. Issue a credit note instead."). The invoice becomes VOID with who / when / why; its visits and charged cancellations go to the next run when no other standing invoice on the run bills them (claim removed, RP-24 charge lock released through the guarded release path).
    - **Credit note** (`POST /billing/invoices/:id/credit-notes`, FULL or PARTIAL, reason): created waiting for approval and asked through RP-37 (kind CREDIT_NOTE, permission `billing.invoices.credit_approve`, threshold on the amount). The checker's approval numbers it in its own sequence (`CN-1001`, …), issues it and records approver and maker. Issued credits reduce the invoice balance through the same balance as payments (`creditedAmount`, trigger), so outstanding = total − credited − paid; credits plus payments can never exceed the total (service check and trigger `OVER_CREDIT`). A full credit with "re-bill the visits" releases their charge lock and claim so the next run bills them again at the corrected price (credit + re-bill). A credit note is never deleted or changed once decided (trigger `CREDIT_HISTORY`).
    - **Supplementary charge** (`POST …/supplementary-charges`, amount, description): a one-off agreed charge for that person and payer's funding line, linked to the original invoice (`adjustmentOfInvoiceDocumentId`), billed on the next run.
    - **Dispute** (`POST …/dispute` with reason and owner; `POST …/resolve-dispute` with how it was resolved).
    - Each is audited on the run's trail (`INVOICE_VOIDED`, `CREDIT_NOTE_ISSUED`, `INVOICE_ADJUSTED`, `INVOICE_DISPUTE`) and in the central log (`invoice_voided`, `credit_note_issued`, `invoice_adjusted`, `invoice_disputed`, `invoice_dispute_resolved`). A run's Paid / Part paid status counts credits like payments.
  - **Statements and exports:** the statement of account (RP-34) lists each invoice's issued credit notes with their numbers; `GET /billing/invoices/credit-notes/export` gives issued credit notes as CSV for the accounts system.
  - **Messages:** the frozen-charge refusal now points to the correction that exists ("correct invoice … on its invoice run page: a credit note … or a supplementary charge") instead of "CareAdmin cannot raise credit notes yet".
  - **Permissions:** `billing.invoices.correct` (every role holding `billing.invoice_runs.manage`) and `billing.invoices.credit_approve` (every role holding `billing.invoice_runs.approve`), on the Invoices and Approve money jobs.
  - **Admin:** invoice run page › "Invoices by payer and corrections": each payer's invoice with total, paid, credited, outstanding and status, its credit notes (waiting / issued with CN number), supplementary charges, void and dispute, and Credit note / Add charge / Void / Dispute / Resolve dispute buttons with plain-English explanations ("Sent: cannot be voided" when it was sent). JRY-47: the invoice run and visit reconciliation "Delete all" buttons show only in builds made for testing (`VITE_ALLOW_FINANCIAL_TEST_RESET=true`); the API was already refused outside test environments. (The pay-side "Delete all periods" on employee payouts is payroll, outside this batch.)
  - Tests: `src/billing/invoice-corrections.race.spec.ts` (3, `CAREFLOW_DB_RACE=1`): a void is refused after sending and recorded with the reason before sending; a partial credit waits, the maker cannot approve it, the checker's approval gives a `CN-` number and reduces the balance, a payment over the remaining balance is refused, paying the rest makes the invoice and run Paid; a credit over what is owed is refused, an issued credit cannot be deleted, a full credit settles the invoice. `invoice-lock-messages.spec.ts` updated.
  - Left: refunds of money already paid (a credit can only cover what is still owed; reverse the allocation first); voiding on an approved but not yet locked run (lock first).
  - **Live (2026-12-07):** void of sent INV-1001 → 409 "This invoice has been sent, so it cannot be voided. Issue a credit note instead." (the run page shows "Sent: cannot be voided"). Credit of £15.20 on INV-1002 asked by admin → waiting; approved in Finance › Approvals by the test approver (note "Checked against the visit log") → issued as **CN-1005**; INV-1002 now £115.20 total, £15.20 credited, £100.00 outstanding.
  - **UX lens (L5-M6-001/002):** Calculate, Approve / Send for approval, Lock, Record as sent and New invoice run now always show a success message or the server's refusal reason (list and run page).

#### RP-28 — High — Multi-funder invoice split matches funders by display name and parses formatted money strings
- **Sources:** BE-14.
- **Where:** `invoice-runs.service.ts:3223-3283`, used at `:2353-2368`.
- **Current behaviour:**
  - Shares come from `pricingSnapshot.funderClientCharges[].shareAmount` (a display string), with non-numeric characters stripped and matched by lower-cased funder name.
  - A renamed funder's share goes to the primary funder.
  - A collision breaks the per-run unique key; `createMany` throws and the run is stuck in CALCULATING (RP-25).
  - Up to 5p difference per visit is accepted without warning.
- **Enterprise fix:**
  - Store typed `VisitChargeShare` rows (`serviceUserFundingId`, `funderId`, Decimal amount, `chargeCardId`) when the visit is priced, and have invoicing copy them as they are.
  - Zero tolerance for differences.
- **Acceptance criteria:**
  - Renaming a funder does not change attribution.
  - The lines for a visit sum exactly to `billableAmount`.
  - No money is parsed from strings anywhere in billing.
- **Status (2026-12-06, integration):** Fixed. careflow-api `2aefe66`. Migration `20270304020000_visit_charge_shares`.
  - What changed: new table `billing.VisitChargeShare` (visit, funding line, funder, Decimal amount, charge card, split %; unique per visit+line). Evaluation (all pricing paths) writes the shares with the charge: per-funder priced → each funder's card price × %; single card → split in force by largest remainder; frozen/manual charge differing from live per-funder total → shared in those proportions. Manual billable amount (now Decimal) reshares in the same transaction keeping proportions. Charge-locked visits are never rewritten and trigger `billing.visit_charge_share_lock_guard` refuses insert/update/delete of their shares (verified on careadmin_integration in rolled-back transactions: accepted unlocked; refused CHARGE_LOCKED on insert, update, delete once locked).
  - Invoicing copies the shares as they are (line per share with its line, funder, amount, card). Zero tolerance: shares not adding up exactly to `billableAmount`, or naming a line not in force on the day, → exception asking for re-evaluation. Visits priced before shares existed: sole payer in force → whole charge; several payers → exception until re-evaluated (Recalculate amounts). The name-matching / string-parsing snapshot function and invoice-time re-pricing are removed; the visit preview no longer parses money from text. Renaming a funder changes nothing.
  - Tests: `src/billing/visit-charge-shares.rp28.spec.ts` (12: planning per-funder / proportional / single-card / incomplete / zero; trigger pinned; invoicing copies shares, rename changes nothing, 1p mismatch → exception, share on a line not in force → exception, legacy sole vs several; manual reshare keeps proportions / splits by %). rp18 / rp18c harnesses updated.
  - Left: existing unlocked multi-payer visits need one re-evaluation before invoicing.

#### RP-29 — Medium — A monthly invoice run silently leaves out people billed weekly (and the reverse)
- **Sources:** UX-11.
- **Where:** `invoice-runs.service.ts:2274-2290` (**verified by hand**); schema:3608 `invoiceBillingFrequency @default(WEEKLY)`; set only in `ServiceUserEditInvoicesPanel.tsx`.
- **Current behaviour:**
  - New people default to WEEKLY. A monthly run drops their visits before exceptions are collected, so the run looks clean.
  - The first invoice for a new client goes missing and nobody is told.
- **Enterprise fix:**
  - Set the frequency at conversion, from the quote or the funder's default.
  - Show the people left out as a run-level notice with names and count.
  - Add billing frequency to the onboarding checklist (RP-16).
- **Acceptance criteria:**
  - A monthly run with eligible weekly people shows the notice.
  - Conversion sets the frequency.
- **Status (2026-12-06): Partly fixed — conversion part done** (branch `journey-pricing`). API `6796a37`, `9a0eed8`; admin `4d0fbb74`.
  - **What now happens:** the first quote carry-over at conversion sets `ServiceUser.invoiceBillingFrequency` from (in order) the main payer's default invoice template, the main payer's card (its default card, else the card attached to that funder), the card the quote was priced from, then the branch/organisation card that would otherwise apply; WEEKLY only when none says. Value and source are kept on the carry-over summary and audit entry; re-runs never change it. Shown on the Funding tab panel ("invoiced every four weeks").
  - **Tests:** `resolveInvoiceBillingFrequency` order (util spec); e2e: organisation card MONTHLY, council template FOUR_WEEKLY, council attached card FOUR_WEEKLY with source kept on re-run. Live (careadmin_pricing): both test people got WEEKLY from the organisation card CHG-STD-UK-2026 — correct for that data, because the Croydon card CHG-LA-CROY-2026 has assignment level FUNDER but no target funder, and Croydon has no default card or invoice template. A re-run losing the recorded frequency source was found live and fixed in `9a0eed8` (which also consults funder-attached cards).
  - **Left / deferred:** the run-level "people left out of this run" notice in invoice runs (deferred to the invoicing batch); a frequency field on the quote itself (not in the quote model today); billing frequency on the onboarding checklist (RP-16).
- **Status update (2026-12-06, integration): run-level notice done.** careflow-api `0022ae8`; careflow-admin `fe344c23`. Migration `20270304030000_invoice_run_cadence_exclusions`.
  - Each calculation of a weekly/monthly run stores `InvoiceRun.cadenceExclusions` (count; per person id, name, number, invoice frequency, approved visits) for people with approved visits dated in the run's period left out for their cadence (late visits not counted; custom-span runs: cleared). Returned by `GET /billing/invoice-runs/:id`; the run page shows a notice listing them with links.
  - Tests: `src/billing/invoice-run-cadence-notice.rp29.spec.ts` (4); admin `InvoiceRunCadenceNotice.test.tsx` (2).
  - Left: frequency on the quote itself; onboarding checklist item (RP-16).
- **Current status (2026-12-07):** Partly fixed. Done: frequency set at conversion from the main payer (`6796a37`, `9a0eed8`), and the run-level "left out of this run" notice (`0022ae8`). Left:
  1. A frequency field on the quote itself (the quote model has none).
  2. Billing frequency as a step of the onboarding tracker. RP-16 tracks the steps up to Active; frequency is shown on the Funding tab, not the stepper.

#### RP-30 — Medium — Invoices to private clients are a CSV attachment with "Dear recipient"
- **Sources:** UX-8.
- **Where:** `invoice-runs.service.ts:3133-3168` (CSV from :2151); admin `InvoiceRunAuthoritySection.tsx:114-123`.
- **Current behaviour:** Self-funding families receive a spreadsheet with no payment instructions. Quotes, by contrast, have a branded PDF.
- **Enterprise fix:**
  - An invoice PDF template: company and bank details, bill-to (`invoice-bill-to.util`), visits, rates, totals, terms and reference.
  - Use the recipient's name in the greeting.
  - Store the rendered document. CSV stays optional for LA portals.
- **Acceptance criteria:**
  - "Send invoice" sends a PDF that matches the run lines and includes payment instructions.
  - The PDF can be retrieved from the person's Invoices tab.

#### RP-31 — Medium — Billing exceptions are text with no way to fix them
- **Sources:** UX-13.
- **Where:** admin `InvoiceRunAuthoritySection.tsx:173-178`, `VisitReconciliationDetailDialog.tsx:821-840`; api `invoice-runs.service.ts:2315-2345`.
- **Current behaviour:**
  - The user reads "No active funding contract" or "Charge card missing", then has to find the person, open the right tab, fix it, come back and recalculate.
  - Visit reconciliation sits under Care Operations, not Finance.
- **Root cause:** Exceptions are stored as message strings, with no code or target.
- **Enterprise fix:**
  - Store an exception `code` (reusing `FinanceExceptionCode`) plus `serviceUserId` / `funderId` on the line, and map each code to a deep link.
  - Add "Fix" and "Recalculate this person" buttons.
  - Group the exceptions summary by cause.
- **Acceptance criteria:**
  - Every exception has a working Fix link to the exact field.
  - Recalculate clears the exception without reloading the run.

#### RP-32 — Medium — Invoice reads write to the database; invoice and due dates are fixed at draft time and use UTC
- **Sources:** BE-26, BE-27.
- **Where:** `invoice-runs.service.ts:198-214, 1201-1220` (GET calls `syncInvoiceDocuments`), `:3542` (`utcDateOnly(new Date())`).
- **Current behaviour:**
  - Opening a run allocates invoice numbers and inserts documents, even for SENT or PAID runs. Two people opening it at once can trigger a P2002 500 and leave numbering gaps.
  - A run calculated on 1 May and sent on 20 May with Net 14 terms is already overdue when it is sent.
  - A person dropped from the run keeps an orphan numbered document.
  - At 00:30 BST the UTC date is the day before.
- **Enterprise fix:**
  - Run the backfill once as a migration, and keep reads free of side effects.
  - Assign numbers and set invoice and due dates when the run is locked or issued, using the UK operational day.
  - Void documents that have no lines before issue.
- **Acceptance criteria:**
  - GET endpoints write nothing (test in a read-only transaction).
  - `invoiceDate` is the issue day in Europe/London.

#### RP-33 — Low — Invoice run tidy-ups: stepper stops at "Sent", dead repricing code, zero-charge visits skipped silently
- **Sources:** UX-17, BE-31, BE-32.
- **Where:**
  - admin `InvoiceRunDetailPage.tsx:144-158`;
  - api `invoice-runs.service.ts:2395-2451` (unreachable block with `isBankHoliday: false`), `:2299-2305`.
- **Fix:**
  - Add Paid, Part-paid (with the outstanding £) and Disputed steps, linking to "Record payment".
  - Delete the dead repricing block; invoicing never reprices.
  - Skip a visit only when it has a stored `zeroReason`; otherwise raise an exception line.
- **Acceptance criteria:**
  - A PAID run shows every step complete.
  - Coverage shows no dead pricing paths.
  - An approved reconciliation with null charge fields appears as an exception.

#### RP-52 — Medium — "Bulk approve" in Visit reconciliation reports approving visits it skipped
- **Sources:** Coordinator UI check, 2026-12-06 (batch 1 verification).
- **Where:**
  - API `visit-reconciliations.service.ts` `bulkApprove` (~:2636): returns `{ approved, skipped: [{ id, reason }] }`. Visits with blocking exceptions (for example FUNDING_SETUP_INCOMPLETE), locked visits and visits needing a manager are skipped.
  - Admin `BillingVisitReconciliationPanel.tsx` `handleApproveConfirm` (~:285-300): ignores the response and toasts `Approved ${pendingApprove.ids.length} visit(s)` using the number requested.
- **Current behaviour:**
  - Selecting visits whose funding setup is incomplete and clicking "Approve all" approves none of them.
  - The office still sees "Approved N visit(s)" and no reason. They assume the visits will be invoiced, and find out only when the invoice run leaves them out.
- **Root cause:** The UI reports the request instead of the outcome, and the API's skip reasons are codes ("Blocking exceptions present: FUNDING_SETUP_INCOMPLETE") rather than what to fix.
- **Enterprise fix:**
  - The toast and a result panel report approved and skipped counts.
  - Skipped visits are grouped by reason, in plain words with the fix (for example "No funding in force on 5 Dec — add funding on the Funding tab"), each linking to the visit or to the service user's funding.
  - Skipped visits stay selected so the office can act on them.
  - The skip reasons in the API come from the exception messages, not the codes.
- **Acceptance criteria:**
  - Bulk-approving 5 visits of which 3 have funding exceptions shows "2 approved, 3 not approved" with each reason and a link.
  - The 3 stay selected.
  - No toast ever states more approvals than the API returned.

#### RP-53 — Medium — Line-level invoice exceptions are not visible in the run UI
- **Sources:** Coordinator UI check, 2026-12-06 (batch 1 verification). Related: RP-31.
- **Where:**
  - Admin `InvoiceRunDetailPage.tsx` shows an "N exceptions" chip and banner only.
  - `InvoiceRunServiceUserSection` and the line tables do not render `exceptionMessage`, although `GET /billing/invoice-runs/:id` returns it on every line.
- **Current behaviour:**
  - A run in Exception found says "3 exceptions" but not which visits or why (for example "No funding in force on 2026-12-05", or "Priced on X, which no longer covers <day>").
  - To approve with exceptions the manager must give a reason (RP-23) without being able to see what is being left out. The lines then disappear from the run, and their messages survive only in the audit metadata.
- **Root cause:** The run detail UI was built for clean runs. Exception lines are counted but never listed, and there is no exceptions view on the run.
- **Enterprise fix:**
  - An "Exceptions" section on the run lists each exception line with person, visit, day, amount and message, and a link to the visit reconciliation or the funding tab.
  - The approve-with-exceptions dialog shows the same list.
  - After approval, the audit trail entry "Exceptions left for the next run" expands to the lines recorded in its metadata.
  - Per-exception fix actions remain RP-31.
- **Acceptance criteria:**
  - A run with exception lines shows every exception message on the run page and in the approval dialog, each linking to where it is fixed.
  - After approval, the excluded lines and the reason are readable from the audit trail.

### G. Payments and receivables

#### RP-34 — High — Payments are allocated to a whole invoice run, not to one payer's invoice
- **Sources:** BE-11, UX-20.
- **Where:** schema `PaymentAllocation(paymentId, invoiceRunId)`; `InvoiceDocument @@unique([invoiceRunId, serviceUserId])` (no funder); `payments.service.ts:428-485`; admin `RecordFunderPaymentDialog.tsx:135-150`.
- **Current behaviour:**
  - A run is PAID once SUM(allocations) ≥ `netTotal`, even while one family owes money and another has paid twice.
  - Council and client shares share one invoice number.
  - Nobody can reliably say when this person became paying, and there are no per-client statements.
- **Root cause:** The invoice document (per payer, per period) is not the unit that receivables are tracked against.
- **Enterprise fix:**
  - `InvoiceDocument` becomes one per (run, service user, payer), with its own total, due date and status.
  - `PaymentAllocation` points at `invoiceDocumentId`, and the run status is derived from its documents.
  - Add a statement of account (invoices, payments, balance) on the profile Invoices tab, plus reminders.
  - Migrate existing allocations by apportioning them.
- **Acceptance criteria:**
  - Each payer gets a separate invoice number.
  - A council remittance marks only that council's documents as paid.
  - Allocating more than a document's outstanding amount fails.
  - Aged debt per payer matches the per-document balances.
- **Status (2026-12-07, batch 5): Fixed.** API `7b625529`; admin `dd080547`. Migration `20270306030000_invoice_per_payer`.
  - **One invoice per (run, person, payer):** `InvoiceDocument` has `funderId` / `payerKey` (funder id, or `direct`), its own `total` (exact sum of that payer's billable lines), and a balance derived by trigger from live allocations: `paidAmount`, `creditedAmount` (credit notes, RP-27) and `status` OPEN / PART_PAID / PAID / VOID. Unique key (run, person, payer). Each payer has its own invoice number. `syncInvoiceDocuments` keeps documents in step with the lines on a run not yet issued (new payers numbered from the sequence, vanished payers removed when nothing was paid), and never renumbers or re-totals an issued run. Approving with exceptions re-syncs documents per payer.
  - **Allocations go to one payer's invoice:** `PaymentAllocation.invoiceDocumentId` (required for a live allocation, check constraint); the API takes `invoiceDocumentId` (no longer `invoiceRunId`). A payment can pay several invoices of one run (a council remittance for several people); one live allocation per payment and invoice. The over-allocation trigger now locks the payment and that invoice and checks the invoice's outstanding (total − credited − paid); a void invoice cannot be paid. The service locks payment, invoice and run in id order.
  - **Run status derived from its invoices:** Paid when no invoice has anything outstanding, Part paid when money has been received, else Sent.
  - **Receivables per invoice:** `GET /billing/payments/outstanding-invoices` lists each payer's invoice (number, person, payer, total, paid, credited, outstanding, due date); aged debt is computed per invoice by its own due date; new `GET /billing/payments/aged-debt/by-payer` (organisation scope); new `GET /billing/payments/statement/:serviceUserId` (statement of account: each payer's invoices, payments, credits, balance; follows the person's branch scope). The run page gives each person's `payerInvoices` and shows every number.
  - **Migration:** existing documents were split per payer. Where one number covered several payers on a run not yet issued, the first payer kept it and the others got new numbers; on an issued run every payer had received that number, so each payer's document is `<number>-<n>` and records `issuedAsNumber` (shown as "issued as …"). Existing allocations are placed only when the invoice is certain (the run has one invoice, or the payment names the funder, and person, of exactly one invoice); otherwise, or when the allocations would exceed that invoice's total, the migration stops with the list (see the batch 5 report for the main database rows).
  - **Admin:** payment dialogs list and link to one payer's invoice ("INV-1002 · person · payer — £x due"); the funder payment dialog on a run finds that payer's invoice; the payment's links show the invoice number; the profile Invoices tab has a Statement of account (each payer's invoices, payments, credits, outstanding, status, balance).
  - Tests: `payment-allocation.race.spec.ts` now allocates to invoices and adds (`CAREFLOW_DB_RACE=1`): a council remittance pays only the council's invoice (Part paid) while the family invoice stays Open; more than the council invoice's outstanding is refused even with money left on the payment; both paid → invoices and run Paid. `invoice-run-exceptions.rp23.spec.ts` updated for per-payer documents.
  - Left: payment reminders by invoice; payment terms per payer (terms still come from the person's card, not the funder).
  - **Journey work log cross-reference:** Covers JRY-102 (one invoice per payer, unique key changed) and JRY-103 (council remittance pays only the council's invoice; aged debt from invoice balances). JRY-103's overpayment: money beyond an invoice's balance cannot be allocated and stays on the payment as unlinked credit ("Still to link"); a credit ledger for overpayments is not built. JRY-114 (overlapping runs, numbers taken at draft) is outside financial controls: logged as **RP-67**.
  - **QA lens (L4-M7-003):** allocations to approved or locked runs left the run Sent with nothing outstanding once recorded as sent. Invoice balances and statuses come from allocations at every allocation (trigger), and recording a run as sent now re-derives Sent / Part paid / Paid from its invoices. API `5209e4db`.
  - **Live (2026-12-07):** run `104954c4-1f65-4465-a462-5641c02b9cc8` (week ending 06 Dec, sent): INV-1001 (Croydon Council, £108) paid in full by payment `9dffcafb-74e3-4d52-bdbc-ebdd8deaaa7e` → Paid; a £50 council remittance (`50e76aa9-7614-4343-bd09-add371b97584`) on INV-1002-2 (Croydon Council's share, "issued as INV-1002") → Part paid, £79.60 outstanding, while the family's INV-1002 stayed Open; the run shows Partial paid. Seen on the run page "Invoices by payer and corrections".
  - **UX lens:** money on the payment, statement and correction screens is shown as £1,234.50 (API strings grouped; corrections section formats the same way); the Record payment dialog no longer loses what was typed on an outside click (Esc asks first).
  - **Migrating a database that already has run-level allocations (found 2026-12-07 rehearsing the main database):** the migration stops, correctly, when an allocation cannot be placed on one payer's invoice without guessing. Its message says to reverse them with `POST /billing/payments/:id/allocations/:allocationId/reverse`, but that cannot be done: the batch 5 API reads `PaymentAllocation.invoiceDocumentId`, which this same migration adds, and code before batch 5 has no reversal. The applied migration is not edited (that would change its checksum on databases that have it); instead the reversal step is a reviewed, audited script, `prisma/scripts/rp34-reverse-unplaceable-allocations.sql`, which does exactly what `reverseAllocation` does: marks each listed allocation reversed (who, when, reason; never deleted), lets the payment's matched amount follow by trigger, writes `PAYMENT_ALLOCATION_REVERSED` to the run's audit trail and to `audit.AuditLog`, and moves the run's payment status to what its live allocations give. It refuses an unknown operator, a reason under 20 characters, an id that is not a live allocation, and running once RP-34 is applied. The procedure is in the script header: back up; `migrate deploy` (stops); `migrate resolve --rolled-back 20270306030000_invoice_per_payer`; run the script with the listed ids; `migrate deploy`; allocate again per payer's invoice in Billing › Payments.
  - **Rehearsal on a copy of the main database (`careadmin_b5rehearsal`, 2026-12-07; the product owner approved the correction for the main database):** the migration stopped on exactly the three test allocations found in the batch 5 report — `3f3ca901-633c-4a69-a418-2b3f7594c804` (£20.00, AgentB-Test REM-001) and `63421aaa-fd80-4e69-92bd-f63f332457d8` (£29.20, AgentB-Test REM-002) on INV-1002 (£38.40), and `ec770367-f69e-4043-8891-abd3e2efc898` (£20.84, ReverifyB-Test REM-001) on INV-1003 (£13.44). The script reversed them (operator admin@careadmin.local), both runs went Paid → Sent, every remaining migration applied. INV-1002 split into INV-1002 (funder `0fcf0732…`, £38.40) and INV-1002-2 (a second funder `80f6d6b3…`, £10.80); INV-1003 into INV-1003 (funder `67e1a960…`, £13.44) and INV-1003-2 (direct, £7.40). Reallocated through the batch 5 API (:3510 on the copy) by each payment's own funder: REM-002 £29.20 and REM-001 £9.20 → INV-1002 (Paid); ReverifyB REM-001 £13.44 → INV-1003 (Paid). The other funder's and the family's invoices stay Open and both runs are Part paid. What the councils paid beyond their own invoice (£10.80 on AgentB REM-001, £7.40 on ReverifyB REM-001) stays on those payments as unallocated money (Partial match): it is not that payer's debt to settle, so it is refunded or held as credit by finance, never moved to another payer's invoice. A second allocation of the same payment to INV-1002 is refused (400).

#### RP-35 — High — Payment allocation race over-allocates; removal is a hard delete with no audit; money handled as floats
- **Sources:** BE-10, BE-16, SEC-11.
- **Where:**
  - `payments.service.ts:279-362` (payment read outside the transaction; `matchedAmount` written as an absolute value; `removeAllocation` has no actor and no audit; controller :71-76);
  - `:458-484`;
  - floats at `invoice-runs.service.ts:2501`, `payments.service.ts:294, 422, 439, 474`, `billing-run.util.ts:80-82`, `referral-workflow.util.ts:33-61`, and `Enquiry.quoteWeeklyAmount Float`.
- **Current behaviour:**
  - A £1,000 remittance allocated at the same moment to run A (£700) and run B (£600) passes both checks, and `matchedAmount` ends at 600 or 700.
  - Two payments to the same run can over-pay it.
  - A run can show PAID with £0.001 outstanding.
- **Enterprise fix:**
  - In one transaction, lock the payment and invoice rows in ID order, re-read the allocations, and compute with `Prisma.Decimal` or integer pence.
  - Derive `matchedAmount` with a SUM instead of storing it.
  - Make allocations reversible entries (`reversedAt` / `reversedById` / reason) rather than deletes, and audit both directions.
  - Add a lint rule banning `Number(` on money in `src/billing` and `src/crm/quotations`, and move the legacy Float fields to Decimal.
- **Acceptance criteria:**
  - A concurrent test never ends with SUM(allocations) above the payment or the invoice.
  - `matchedAmount` equals SUM(allocations).
  - `netTotal` equals SUM(lines) exactly.
- **Status (2026-12-07, batch 5): Fixed.** API `4cd4eb31`; admin `d75914fe`. Migration `20270306020000_payment_allocation_integrity`.
  - **Concurrency-safe allocation** (`PaymentsService.allocateInTx`, used by recording a payment with allocations and by adding one): in one transaction the payment and the invoice rows are locked in id order (`SELECT … FOR UPDATE`), the live allocations are re-read and both balances are checked in exact decimals; `matchedAmount` is no longer written by the service.
  - **Database guarantees** (trigger `guard_payment_allocation`): before every new allocation it locks the payment and the invoice and refuses (`OVER_ALLOCATION`, mapped to a readable 409) anything that would take the payment past its amount or the invoice past its total, or allocate a payment that is not Received; amounts must be positive (check constraint). Trigger `sync_payment_matched_amount` keeps `Payment.matchedAmount` and `matchStatus` equal to the sum of live allocations after every insert, reversal or (test-reset) delete. The migration recomputed both for existing payments.
  - **Reversal, never delete:** `DELETE /billing/payments/:id/allocations/:allocationId` is replaced by `POST …/allocations/:allocationId/reverse` with a reason (≥ 5 characters). The allocation keeps its row with `reversedAt` / `reversedById` / `reversalReason`; an allocation cannot be changed, a reversed one cannot be changed again, and deleting is refused by the database (`ALLOCATION_HISTORY`) except under the test-reset switch. Only one live allocation per payment and invoice (partial unique index), so the same pair can be allocated again after a reversal. Both directions are audited: `PAYMENT_ALLOCATED` / new `PAYMENT_ALLOCATION_REVERSED` on the run's audit trail, and `payment_allocated` / `payment_allocation_reversed` in the central audit log, in the same transaction.
  - **Exact money:** every amount in the payment and receivables code (allocation, run status sync, outstanding, aged debt, summaries) is `Prisma.Decimal`; a run is Paid only when nothing at all is outstanding (no 0.001 tolerance). A guard spec fails if `Number(`, `parseFloat(` or `.toNumber()` appears in `payments.service.ts`. The legacy enquiry quote amounts (`Enquiry.quoteWeeklyAmount`, `quoteHourlyRate`) are now `DECIMAL(12,2)` / `DECIMAL(10,2)` and are returned as exact strings ("540.00"); the migration stops with a list if any stored value has more than 2 decimal places.
  - **Migration refusals:** it stops with a clear list (nothing changed) for a payment already allocated beyond its amount, an invoice run already allocated beyond its net total, an allocation of zero or less, or an enquiry amount with more than 2 decimal places.
  - **Admin:** the payment link dialog shows "Reverse" instead of the bin, asks for the reason, and keeps reversed links on the payment (struck through, with the reason); the enquiry quote fields are typed as exact strings.
  - Tests: `src/billing/payment-allocation.race.spec.ts` (4, `CAREFLOW_DB_RACE=1`, real Postgres, cleans up with the test-reset switch): £1,000 allocated at the same moment to £700 and £600 invoices — exactly one succeeds, six rounds, `matchedAmount` = SUM every time; two £500 payments to one £700 invoice at the same moment — never over-paid, run Part paid; the database refuses an over-allocation written around the service; a reversal keeps the row, frees both balances (Paid → Sent, payment Unmatched), the row cannot be deleted, and the pair can be allocated again. `src/billing/payments.money.rp35.spec.ts` (float guard). Route meta-test pins the new reverse route as organisation-wide.
  - Left: aged debt and statements per payer are RP-34 (allocations move to one payer's invoice there).
  - **QA lens:** Covers L4-M7-001, -002 and -006 (payment read outside the transaction and an absolute `matchedAmount` written; concurrent over-allocation) and L4-M7-004 (hard delete with no actor or audit).
  - **Live (2026-12-07):** INV-1003 (`b6bf372a-f6dd-406f-b841-2c916594f54d`, £50): two payments of £50 (`12380df4-…`, `bffe65dc-…`) allocated at the same moment → one 201, the other 400 "Allocation exceeds the outstanding balance of invoice INV-1003 (£0.00)".

#### RP-36 — Medium — Payments and service user invoices pages cannot be found from the navigation
- **Sources:** UX-18.
- **Where:** `admin/components/layout/Sidebar.tsx:810-900` (**verified by hand**: no `billing/payments` or `service-user-invoices` entry); `BillingManagementPage.tsx:35-40`; routes at `router.tsx:2744, 2780`; reached only from `BillingDashboardPanel.tsx:200, 210, 317`.
- **Current behaviour:**
  - Recording a remittance, the last step of the journey, has no menu entry.
  - A planned "Client payments & Direct Debit" item with a "Soon" badge sits where users would look, which suggests payments are not supported.
- **Enterprise fix:**
  - List Finance › Billing in journey order: Visit reconciliation (also linked from Care Operations), Invoice runs, Service user invoices, Payments & credit control, Aged debt, Invoice audit trail.
  - Rename the planned item "Direct Debit collection".
- **Acceptance criteria:**
  - Every billing route is reachable in two clicks, with permission gating.
  - Nav tests cover the new entries.

#### RP-37 — High — No maker/checker anywhere on money coming in (invoice runs, funding approval, billable overrides)
- **Sources:** SEC-9, SEC-10.
- **Where:**
  - `invoice-runs.controller.ts:131-170` (one permission, `billing.invoice_runs.manage`, for every step); `assertDifferentUser` is never called in invoice runs or payments;
  - `service-user-funding.service.ts:568`;
  - `visit-reconciliations.service.ts:1979-2050` (`setBillableAmount` sets the charge **and** approves it by default);
  - payroll has database triggers protecting locked history (`migrations/20261012101000_locked_payroll_history_triggers`); invoice runs have none.
- **Current behaviour:** One person can create, calculate, approve, lock and send an invoice run, approve funding, and override and approve a client charge.
- **Enterprise fix:**
  - Separate permissions: `billing.invoice_runs.prepare` / `.approve`, `billing.visit_reconciliations.override_approve`.
  - `assertDifferentUser` on every approval.
  - Overrides above a threshold always need a second approver.
  - Add `protect_locked_invoice_run` / `_line` database triggers, mirroring payroll.
- **Acceptance criteria:**
  - Self-approval returns 403 in each flow (the Super Admin exception is documented).
  - An override leaves the visit awaiting approval.
  - A database UPDATE or DELETE on a LOCKED or SENT run or line is refused.
- **Status (2026-12-07, batch 5): Fixed.** API `4eccec05`; admin `eb64dbaf`. Migration `20270306000000_financial_approvals`. Branch `journey-financial-controls`.
  - **One mechanism for every kind of money approval** (`src/approvals/`), reused by RP-20, RP-07 and RP-27:
    - `billing.ApprovalRequest`: kind (INVOICE_RUN, FUNDING, BILLABLE_OVERRIDE, QUOTE, RATE_CHANGE, CREDIT_NOTE), the record (subject type and id), a one-line title, the amount at stake, the measure compared with the policy, a canonical snapshot of exactly what is asked for with its SHA-256, the policy line in force, the branch / person it belongs to, maker (`requestedById`) and everyone who prepared the record (`preparedByIds`), checker, decision mode (SECOND_PERSON, POLICY_SINGLE_PERSON, SYSTEM), decision reason and timestamps.
    - Database rules: at most one PENDING request per kind and record (partial unique index); a decided request names its checker, mode and time (check constraint); a second-person approval is never by the maker or anyone who prepared the record (check constraint `ApprovalRequest_checker_not_maker_check`); requests are never deleted and a decided one, or what was asked for, never changes (trigger `protect_approval_request`, open only to the test-reset switch).
    - `ApprovalsService.request()` is called inside the feature's own transaction. If the organisation's policy needs no second person for that kind and amount, the change is applied and recorded as POLICY_SINGLE_PERSON. If the actor pressed Approve, holds the kind's approve permission and prepared nothing, it is applied as SECOND_PERSON (maker = whoever prepared the record). Otherwise a PENDING request is made and the record waits. Asking again with the same values keeps the open request; changed values supersede it.
    - Deciding (`POST /approvals/:id/approve|reject|cancel`): row lock, kind permission, branch scope, checker is not the maker or a preparer (**no Super Admin exception**: an organisation with one approver turns the kind off in the policy, which is audited), and the record must still hash to the snapshot. A changed record gives 409 and the request is marked SUPERSEDED. The feature's change, the decision and the audit entries are one transaction. Follow-up work (re-pricing visits after funding) runs after commit.
    - Audit: `financial_approval_requested / _approved / _rejected / _cancelled / _superseded` in the central AuditLog (module BILLING) with the snapshot, maker, checker, mode and reason; `financial_approval_policy_updated` (module SETTINGS) with old and new policy.
    - Permissions, one per kind: `billing.invoice_runs.approve` and `billing.visit_reconciliations.override_approve` (new; given by the migration to every role that holds the matching `.manage` today, so no one who could approve before loses it, only self-approval is gone), `service_users.funding.approve` (existing). Quote, rate and credit-note permissions are added with RP-07 and RP-27. The "Approve money (second person)" job in Roles & responsibilities carries them.
    - Organisation setting `OrganisationGeneralSettings.financialApprovalPolicy`: per kind, "second person needed" and a threshold (£ for runs, funding, charge changes and credit notes; % for quotes and rate changes; empty = any amount). Default: every kind, any amount. `GET/PUT /settings/financial-approvals` (company-wide administrators, audited).
    - Branch scope through RecordScope: new kind `approvalRequest` (`OrgScopeService.assertApprovalRequestInScope`): a person's request follows the person (404 outside), a branch's follows the branch, an organisation-wide one (invoice run, rate, credit note) needs the kind's organisation permission (403). The queue and summary filter in the service. The route meta-test now covers `/approvals` (new test pins every rule); the RP-40 pending list stays empty.
  - **Invoice runs:** pressing Approve goes through the mechanism. The preparers are whoever calculated the run last and whoever created it. The snapshot is number, period, status, total, counts, a fingerprint of every line (id, amount, exception) and the reason for leaving exception lines off. Recalculating supersedes a waiting request. The approval itself (`approveRun`: exception lines off, charges frozen, one-off agreed charges invoiced, `APPROVED` run audit with the request id) runs inside the decision's transaction, with `approvedById` = the checker. `POST /billing/invoice-runs/:id/approve` accepts `.manage` (send for approval) or `.approve`; `GET /billing/invoice-runs/:id/approval` gives the requests, whether you prepared the run and whether you may approve.
  - **Issued invoices frozen in the database:** triggers `protect_issued_invoice_run` / `_line` (mirroring payroll): a LOCKED, SENT, PART_PAID, PAID or DISPUTED run cannot be deleted, reopened, or have its period, totals, counts, approval, lock or number changed; its lines cannot be added, changed or deleted. Payment progress, the sent stamp and the export status stay writable. The test reset (`DELETE /billing/invoice-runs`) now opens the reset switch inside its transaction.
  - **Funding approval:** `PATCH …/funding/:id/approve` goes through the mechanism; preparers are the line's last editor and creator. Only a Pending or Unknown line can be approved (an Ended line can no longer be "approved", 409). The snapshot is who pays, dates, amounts, split, card, reference and note; any later edit makes it stale.
  - **Visit charge changes (billable overrides):** `POST /billing/visit-reconciliations/:id/billable-amount` is a request by the person setting it. Under the default policy the visit keeps its current charge and a request waits; the checker's approval writes the amount, re-shares it between payers and (when asked) accepts the visit for invoice in the checker's name. The audit entry names maker, checker, mode and request. A conditional write refuses if the visit changed meanwhile. An invoice run treats a visit with a waiting change as an exception ("A change to this visit's charge is waiting for approval"), so it is never billed at either amount until decided.
  - **Admin:** Finance › Billing › **Approvals** (`/billing/approvals`): pending / asked by me / history, kind filter, header branch picker, amount, who asked, status and decision mode, Approve / Reject (reason of at least 5 characters) / Withdraw, and the reason you cannot approve (e.g. "You asked for this approval. Someone else must approve it."). Settings › General › **Financial approvals**: per kind, second person needed and threshold. Invoice run page: the button says "Send for approval" to someone who prepared the run (or lacks the approve permission), the approval panel shows the waiting request with Approve / Reject for a checker and the history. Visit reconciliation dialog: the charge-change request and history. Funding tab and runs list: the toast says whether it was approved or sent for approval. Search catalogue regenerated.
  - Tests: `src/approvals/approvals.service.spec.ts` (22: defaults, thresholds, validation; preparer only asks, Super Admin included; another approver applies at once; no permission only asks; no known preparer means the actor is the maker; policy off is single-person; threshold below / at; system approval only within policy; same values keep the request, changed values supersede; approver on a waiting record decides it; maker and preparer 403 on decide; permission needed; checker approves with audit and follow-up; stale record 409 and superseded; decided cannot be decided again; reject needs a reason and a checker; withdraw rules; canonical hash). `src/approvals/approval-db-guards.race.spec.ts` (4, `CAREFLOW_DB_RACE=1`, rolled back: checker = maker / preparer refused by the database, one pending per record, history cannot be deleted or rewritten, an issued run and its lines are frozen while payment progress is allowed and the reset switch opens it). Route meta-test (+1). Updated `invoice-run-exceptions.rp23.spec.ts`, `charge-lock.rp24.spec.ts`, `invoice-run-lifecycle.rp25.spec.ts` for the approval running inside the decision. Admin `ApprovalStatusPanel.test.tsx` (4).
  - Live checks: see "Batch 5 live checks" under RP-27.
  - Left: none for this item. Funding status commands are RP-20, quote approval RP-07, credit notes RP-27.
  - **Journey work log cross-reference (batch 5):** Covers JMAP-28 (maker / checker on invoice run approval; the atomic-claim half was RP-22 / RP-25). JRY-46, JRY-69 and JRY-104 are confirmed in code but go past this fix (the per-visit manager override's optional reason and false success, and bill-window edits that change the charge without approval or charge-side audit): logged as **RP-66**.
  - **QA lens (L4-M6-011):** a visit charge or payer share changed between Calculate and Approve was frozen at an amount the invoice did not show. Approval now checks every billed visit line against the visit's current payer share inside the approval transaction and refuses (409, "calculate the run again") on any difference, so the checker can never freeze a different amount. Spec `invoice-run-exceptions.rp23.spec.ts` (+1). API `5209e4db`.
  - **Live (2026-12-07, API :3510 / admin :5187 on careadmin_integration):** run INV-1005 `1fdf556b-e1bd-4a70-9a36-42ee9bfc09b1` (5 Dec, calculated by admin@careadmin.local, Super Admin): Approve gave "Sent for approval…", request `197eb626-0ad6-4ca0-9635-51e86c383800`, `canApprove=false` "You asked for this approval. Someone else must approve it."; admin's `POST /approvals/:id/approve` → 403 with the same text; the test approver `approver.batch5@careadmin.local` (Admin role, created in careadmin_integration only for this check) approved → APPROVED, SECOND_PERSON. om.greenwich: `/approvals` 200 with no requests (organisation-wide kinds hidden), run approval state 403. The visit override `POST /billing/visit-reconciliations/:id/approve` with `managerOverride` returned 201 while the visits stayed Pending review — the JRY-69 false success, logged in RP-66.

### H. Access control and data protection

#### RP-38 — Critical — Initial assessments have no branch scoping (cross-branch access to clinical data)
- **Sources:** SEC-1.
- **Where:**
  - `api/initial-assessments/initial-assessments.controller.ts:60-628` (about 40 routes; only `JwtAuthGuard, PermissionsGuard`);
  - `initial-assessments.service.ts` (4,143 lines, **verified by hand**: zero scope calls);
  - `service-user-initial-assessment.controller.ts:81-118`.
  - Only the admin list (`initial-assessments-list.service.ts:51`) is scoped.
- **Current behaviour:** Anyone with `service_users.read` can, for **any** service user ID:
  - read answers and clinical, risk and capacity data;
  - download the PDF and the CQC evidence pack;
  - download attachments and recordings;
  - call `reveal-secure`;
  - edit answers and run AI fill.
  - This breaches UK GDPR Art. 5(1)(f) and Art. 9.
- **Root cause:** Scope is enforced service by service, with no route-level mechanism, and this module was never brought onto it.
- **Enterprise fix:**
  - A declarative `@ServiceUserScope({param})` guard on the `PayrollScopeGuard` pattern, resolving the person's home branch and assignments via `assertServiceUserInScope`.
  - Apply it at class level to every `service-users/:id/**` controller.
  - Pass `RequestUser` into the services and check again there, for defence in depth.
  - Add the meta-test in RP-45.
- **Acceptance criteria:**
  - A branch-limited user gets 404 on every IA route for a person outside their branches.
  - Company-wide users are unaffected.
- **Status (2026-12-06):** Fixed in API commit `ad4e356` (mechanism `e95be5d`, meta-test `fb8266d`).
  - **Mechanism:** one declarative route rule, `@RecordScope(...)` with shortcuts `@ServiceUserScope`, `@EnquiryScope`, `@ReferralEmailScope`, `@OrganisationScope`, `@ScopedInService` (`src/common/scope/record-scope.decorator.ts`), enforced by `RecordScopeGuard` listed after `JwtAuthGuard, PermissionsGuard` and backed by `OrgScopeService` (company-wide users pass; branch users get 404; a branch role with no branches sees nothing; carer and portal sessions are refused). Rule kinds: serviceUser, enquiry, referralEmail, location, serviceUserArea, branchList, organisation, filteredInService. The `PayrollScopeGuard` pattern is generalised; RP-40 adds billing kinds to the same guard.
  - **Applied:** at class level to every `service-users/:id/**` controller (initial assessments and the legacy IA record, plus medications, MAR, packs, schedules, supply, reviews, documents and the document store, contacts, care plans, visit plans and date changes, privacy, body map, calendar, absences, allergies, assignments, communication notes, dom care, flash message, inventory, live-in profile, NFC tags, observations, photo, referrals, visit tasks, medical history/conditions/alerts/monitoring/usual parameters/adjustments/safety summary). Multer uploads run after the guard, so nothing is written for an out-of-scope person.
  - **Defence in depth:** `InitialAssessmentsService` (all ~35 public methods), the conversation-files service (recordings, attachment download), AI fill and the legacy IA service now take `RequestUser` and assert the person's branch themselves. The manager review queue is limited to the user's branches (home or assignment) and ignores a requested branch they do not hold.
  - **Tests:** `record-scope.guard.spec.ts` (17), `initial-assessments.scope.spec.ts` (26: every IA path incl. PDF/HTML/CQC exports, attachments, reveal-secure, AI fill, transcription check 404 before the assessment is read; own branch allowed; company-wide unaffected; review queue filtering; legacy IA).
  - **Left:** service-level re-checks for the other per-person modules (medications etc.) rely on the route guard only; the two-branch e2e fixture from RP-45 is not built.
- **Status update (2026-12-06, second pass):** service-level re-checks extended in API commit `7801d5d`.
  - **Added:** body map (special-category: injury records and photos; also reached from the Care app, incidents and the cross-person queue/analytics/governance routes outside `service-users/:id`): every `/body-map/records/:recordId/**`, `/body-map/markers/:markerId` and `/body-map/audit/:recordId` route runs `RecordScopeGuard` (new `bodyMapRecord` / `bodyMapMarker` rules), creating a record checks the person in the body, and the review queue, analytics and governance alerts are filtered in `BodyMapService`. An alert could be dismissed by id through any person's route; it is now matched to that person (404 otherwise). Care plan and assessment review queues (cross-person lists of special-category data; also called by the set-up checklist and reminder jobs) are filtered in the services. Cross-person methods take `RequestUser`, or `null` for an organisation-level system caller, through `OrgScopeService.serviceUserAudienceWhere`.
  - **Modules that rely on the route guard only, and why that is safe:** medications, MAR / medication events, medication packs, deliveries, schedules, schedule preview, supply, reviews, support profile and charts; medication and general allergies; documents and the document store; contacts; communication notes; privacy; dom care; flash message; inventory; live-in profile; NFC tags; observations; photo; absences; assignments; calendar; visit tasks; care plan instances (per-person routes) and assessment links; referrals (already re-checks), visit plans and date changes (already re-check in the controller), medical history/conditions/alerts/monitoring/usual parameters/adjustments/safety summary (already re-check through `medical-access.util`). Each of these services is called only from its own `service-users/:id/**` controller, which declares `@ServiceUserScope` and is held to it by the RP-45 meta-test; the only other callers are system flows with no user (visit plans from quotations / IA / referral automation / absences, acting on a person those flows already scoped) and the service user portal (allergies, for the signed-in person's own record). So there is no path into them that skips the guard. A module gains a service-level check when it gains such a path.
  - **Tests:** `body-map.scope.spec.ts` (7).
- **Current status (2026-12-07):** Fixed, with the follow-ups listed under Left (service-level re-checks for other per-person modules; the two-branch e2e fixture, RP-45). Unchanged since 6 Dec.

#### RP-39 — High — Service user writes and funding are not limited by branch; a branch user can move another branch's person into their own branch
- **Sources:** SEC-2, SEC-3.
- **Where:**
  - `service-users.service.ts:692, 845, 158-166, 1003, 1157, 1192` (only `list` and `getById` are scoped);
  - `service-user-funding.controller.ts:38-141`;
  - `service-user-funding.service.ts:86-90` (**verified by hand**: no scope calls).
- **Current behaviour:**
  - `PATCH /service-users/<other-branch id> {locationId: <mine>}` succeeds, and the person then appears in every scoped read.
  - Delete, status, NHS number and funding create, approve and end also work across branches, and each funding change re-prices visits.
- **Enterprise fix:**
  - Pass `RequestUser` into every write.
  - Run `assertServiceUserInScope` on the current record, and `assertLocationAccess` on any target `locationId` / `serviceUserAreaId`.
  - Apply the RP-38 guard.
- **Acceptance criteria:**
  - Cross-branch write, read or funding calls return 404.
  - Re-pointing to a branch outside the user's scope returns 403 or 404.
  - Two-branch e2e tests cover these.
- **Status (2026-12-06):** Fixed in API commit `a79f2d5`.
  - **What changed:** service user detail, update, delete, status, NHS / social services refs and portal-account routes, and every funding route, declare `@ServiceUserScope('id')` (404 across branches). Create and update also declare target rules for `locationId` and `serviceUserAreaId` (the area's schedule-area branch), so moving a person into or out of a branch the user does not hold is 404; leaving a person with no branch is 403 for a branch user; a one-branch user's new people default to their branch and a several-branch user must choose.
  - **Defence in depth:** `ServiceUsersService.create/update/softDelete/updateStatus/patchFundingRefs` and every `ServiceUserFundingService` read/write take `RequestUser` and run the same `OrgScopeService` checks.
  - **Tests:** `service-users.scope.spec.ts` (21): cross-branch writes and funding 404 with nothing written; re-pointing to another branch or area 404; clearing the branch 403; create defaults and limits; company-wide unaffected.
  - **Left:** `GET /service-users/portal-accounts` (no record id) is not branch-filtered; key worker / named nurse targets are not branch-checked; the two-branch e2e tests are not built.
- **Status update (2026-12-06, second pass):** remaining items fixed in API commit `6460e82`.
  - `GET /service-users/portal-accounts` lists only people in the user's branches (home or assignment); the summary counts are filtered the same way.
  - Key worker and named nurse must be allowed to work in the person's branch by the carer-suggestion / allocation rule (`buildEmployeeEmploymentLocationWhere`: all zones, home branch or a floor branch; the person's branches are home plus active assignments). Checked on create and whenever the key worker, named nurse or branch changes; 400 with a plain message otherwise.
  - **Tests:** `service-users.scope.spec.ts` (+5).
- **Current status (2026-12-07):** Fixed, with the follow-ups listed under Left. Checked 7 Dec: `GET /service-users/portal-accounts` is declared `ScopedInService` (the service filters by branch), so the first Left item is closed. Key worker / named nurse branch checks and the two-branch e2e remain.

#### RP-40 — High — Invoice runs, payments and funding contracts have no branch scope; the branch filter is optional and chosen by the client
- **Sources:** SEC-4, MAINT-3.
- **Where:**
  - `billing/invoice-runs.controller.ts:42-200` (**verified by hand**: no scope guard);
  - `list` filters only `if (query?.locationId)` (service :146-159);
  - `GET /billing/invoice-runs/service-user/:id` needs only `service_users.read`;
  - `payments.controller.ts`, `funding-contracts.controller.ts`.
  - Compare `visit-reconciliations.controller.ts:30-31`, which is scoped correctly.
- **Current behaviour:** A branch user leaves out `locationId` and sees every branch's invoices, receivables and aged debt.
- **Root cause:** Branch scope is enforced four different ways across the codebase (in services, by a guard, by a client parameter, or not at all).
- **Enterprise fix:**
  - Put a `FinanceScopeGuard` (the generalised `PayrollScopeGuard`) on these controllers, with an organisation default.
  - `branchList` on lists (locationId required and checked), and a `serviceUser` rule on per-person routes.
  - Invoice runs are organisation-wide records. Branch users get only branch-filtered line views, unless they hold `billing.scope.organisation`.
- **Acceptance criteria:**
  - A branch-limited user without organisation finance scope gets 403 on run detail, export, approve, lock and send.
  - That user must give a branch they hold on list calls.
  - That user gets 404 on another branch's per-person invoices.
- **Status (2026-12-06):** Not in this batch (billing is being changed on another branch). How to apply the shared mechanism: list `RecordScopeGuard` after `JwtAuthGuard, PermissionsGuard` on the billing controllers; use `@OrganisationScope('billing.scope.organisation')` on run detail/export/calculate/approve/lock/send, `@RecordScope({ kind: 'branchList' })` on lists, `@ServiceUserScope('serviceUserId')` on per-person invoices and charge-card resolution, and add billing kinds (invoice run, payment) to `RecordScopeGuard.check` backed by `OrgScopeService` assertions the services also call. The RP-45 meta-test lists the 29 billing record routes as "RP-40 pending" and fails as soon as one gains a rule without being removed from the list, or a new billing record route appears without one.
- **Status (2026-12-06, integration):** Fixed. careflow-api `d3b29ba` (with the mechanism in `780c38f`); careflow-admin `1d4fcab3`. Migration `20270304000000_billing_scope_organisation_permission`.
  - Decisions: an invoice run has no branch and bills people of every branch, so the run and everything done to it (detail, export, calculate, approve, lock, send, email recipients, email invoices, service-user email preview/send, create, test reset) is `@OrganisationScope('billing.scope.organisation')` (403). Payments and aged debt are organisation-wide too (a remittance covers several branches; allocations go to runs). Organisation configuration is readable by every branch and changed only organisation-wide: organisation funders, organisation/funder/package/service-type/household charge cards (`billing.scope.organisation`), role/employment/worker/client-funder/organisation pay cards, mileage rates, wage types (`payroll.scope.organisation`), bank holidays (either). Records owned by a person (their charge card, funding-line card, payer-account card, per-person invoices, charge-card resolution) follow the person (404); branch cards follow the branch; individual pay cards and funder pay assignments follow the carer.
  - Lists: run list, draft summary and per-person invoice overview are `branchList` (organisation permission satisfies it). A branch user without the permission must name one of their branches (403 without, 404 for another) — checked again in `InvoiceRunsService` — and each row then shows that branch's share of the run (people, payers, exact total, exceptions, invoice numbers, paid; `branchLocationId` set). The client-chosen optional `locationId` no longer decides what is visible. Funding contracts, charge-card and pay-card lists filter by scope in the services (`@ScopedInService` with a written reason); create/re-attach of a card is checked against the new owner in the service.
  - Permission: `billing.scope.organisation` created and granted to Super Admin, Admin and Master Staff Allocation (company-wide today); seed grants it to Admin; the "Invoices & funder billing" job in Roles & responsibilities carries it as `scope` (like the pay jobs carry `payroll.scope.organisation`). Branch roles (Manager, Branch Admin, …) do not get it: they lose run detail/actions, payments and organisation configuration writes unless an administrator gives them the job.
  - Meta-test: "RP-40 pending" list is **empty**; a new test fails if any `/billing` or `/funders` route (lists included) has no scope rule, and one pins the invoice-run/payment/per-person rules.
  - Admin: Invoice runs list explains the branch share and hides View/Calculate/Approve/Lock/Email/New run for users without organisation billing scope; Payments page explains it needs organisation-wide access; dashboard skips the payments summary (`useOrganisationBillingScope`).
  - Tests: `src/billing/billing-scope.rp40.spec.ts` (18), `role-responsibilities.catalog.spec.ts` (+1), route meta-test (12), admin `useOrganisationBillingScope.test.tsx` (2).
  - Live (API :3500 on careadmin_integration, 2026-12-06): om.greenwich (Manager, Greenwich): `GET /billing/invoice-runs` 403 "Choose one of your branches", with own branch 200, with ALF Private 404; run detail / create 403; payments and aged debt 403; per-person invoices and charge-card resolution 200 for a Greenwich person, 404 for another branch's; organisation charge card read 200 / PATCH 403; bank holidays read 200 / POST 403; funding contracts 200, with another branch 404. admin@careadmin.local: run list, aged debt 200. RP-58 on the same run: organisation funder GET 200 / PATCH 403 / POST 403 for om.greenwich; `/funders?serviceUserId=<other branch person>` 404. (No private payer accounts exist in careadmin_integration yet, so the payer-account 404 is covered by the spec, not live.)
  - Left: payments are not split per branch (a branch view of receivables would need per-person payment allocation, RP-34); `funding-types` (outside `/billing`) not reviewed.

#### RP-41 — High — Key-safe codes are decrypted from the encrypted IA field and stored and served in plain text
- **Sources:** SEC-7.
- **Where:**
  - `initial-assessments.service.ts:1680-1714` (**verified by hand**: plain-text upsert into `ServiceUserAddress.keySafeNumber`);
  - `service-users/mappers/service-user.mapper.ts:188, 309` return it to anyone with `service_users.read`.
- **Current behaviour:**
  - Review cancels out the IA's encrypted, audited `reveal-secure` field.
  - Combined with RP-38 and RP-39, staff in any branch can read the door codes of vulnerable people.
- **Enterprise fix:**
  - Encrypt `keySafeNumber` (`encryptFieldValue`) and mask it in responses.
  - Add `POST …/address/key-safe/reveal` with a dedicated permission and `logDataAccess`. The carer app keeps its own visit-time access path.
  - Migrate existing values.
- **Acceptance criteria:**
  - The database holds `enc:v1:` values.
  - The detail response is masked.
  - Every reveal is logged.
- **Status (2026-12-06):** Fixed in API commit `0705157` and admin commit `eebf202f`.
  - **At rest:** `ServiceUserAddress.keySafeNumber` is written as `enc:v1:` by Home & access saves, the portal and the IA review sync (which now decrypts the master before comparing). Existing plain-text values are encrypted by an idempotent, guarded, batched backfill that runs at API start-up and as `npm run security:encrypt-key-safe-codes` (the key is app configuration, so not SQL).
  - **In responses:** `keySafeNumber` is on the response safety net's secret list (stripped at any depth, every endpoint); service user detail, address and portal responses carry `keySafeNumberMasked` ("••••") and `hasKeySafeNumber`. Care plans no longer print the code. Audit snapshots record "[recorded]".
  - **Reveal:** `POST /service-users/:id/address/key-safe/reveal` (returns `keySafeCode`) needs the new `service_users.key_safe.reveal` (migration `20270302110000_key_safe_reveal_permission`, given to every role that can already change addresses; seed; "See key-safe codes" responsibility), is branch-scoped, and writes a data access log plus a `service_user_key_safe_revealed` audit entry.
  - **Carer path:** the Care app visit `keySafe.code` and client `access.keySafeCode` decrypt in `employee-app-access.util.ts`. DOM Care tab gets `doorCodeDiffersFromKeySafe` from the server; the reconciliation report decrypts.
  - **Admin:** Home & access shows "•••• saved — type to replace" with Reveal and "Remove saved code"; a save without a new code leaves the stored code alone; dashboards show the masked code with Reveal (permission-gated); portal profile never pre-fills the code.
  - **Tests:** `key-safe.spec.ts` (10).
  - **Left:** the legacy DOM Care `doorCode` and `ServiceUserInitialAssessment.doorCode` still hold the old code in plain text (shown behind an eye toggle); they should be encrypted or cleared after reconciliation. Key rotation / per-purpose keys remain RP-44.
- **Status update (2026-12-06, second pass):** legacy door codes fixed in API commit `ce6f3b9` and admin commit `779d2036`.
  - `ServiceUserDomCare.doorCode` and `ServiceUserInitialAssessment.doorCode` are written encrypted; the start-up backfill / `npm run security:encrypt-key-safe-codes` now encrypts all three access-code columns. Responses carry `doorCodeMasked` / `hasDoorCode`; `doorCode` is on the response safety net's secret list (so the legacy assessment audit snapshot no longer records it). `POST /service-users/:id/dom-care/door-code/reveal` and `POST /service-users/:id/initial-assessment/door-code/reveal` need `service_users.key_safe.reveal`, are branch-scoped and write a data access log plus a `service_user_door_code_revealed` audit entry. The Care app never read these columns. The admin DOM Care and legacy assessment tabs show the masked code with Reveal.
  - **Tests:** `door-code.spec.ts` (6).
  - **Left:** key rotation / per-purpose keys remain RP-44.

#### RP-42 — High — Service user IA pictures are served publicly (no auth, any origin, cached for 24 hours)
- **Sources:** SEC-8.
- **Where:** `service-user-initial-assessment.controller.ts:13-15, 60-70`; `main.ts:39-67` (**verified by hand**: `/uploads/` is served with `Access-Control-Allow-Origin: *` and `Cache-Control: public, max-age=86400`; the deny-list does not include `service-users/`).
- **Current behaviour:** Anyone holding the URL can fetch photos of people or their homes without signing in.
- **Enterprise fix:**
  - Move every service user file to private storage, served by a scoped endpoint with `Cache-Control: private, no-store`.
  - Replace the path deny-list with an allow-list (for example, the company logo only).
  - Use UUID filenames.
- **Acceptance criteria:**
  - `GET /uploads/service-users/...` returns 404.
  - A test of static serving asserts the allow-list.
- **Status (2026-12-06):** Fixed for service user files in API commit `7f32bb1`; staff and recruitment files remain on an explicit pending list.
  - **What changed:** static `/uploads` and `/files/uploads` now follow an allow-list (`private-media.util.ts`, `public-uploads.middleware.ts`, also enforced in `FilesController`): `company/`, `care-pathway/`, `gallery-images/` are public; `employees/` and `recruitment/` are listed as still public pending their own move; everything else is 404 after decoding/normalising (encoding, case and `..` tricks refused). The old deny-list is gone.
  - **Service user files** (`service-users/**`, `body-map/**`, `employee-app-observations/**`, `employee-app-incidents/**`) are reached only through short-lived signed links `/files/private/<path>?exp=&sig=` (HMAC over path+expiry, ~1 h, bound to the file), written into API responses by `PrivateMediaInterceptor` in place of the stored `/uploads/...` value, so only a caller who passed the route's permission and branch scope receives one; links sent back in request bodies are turned back into the stored path. Served with `Cache-Control: private, no-store`, `nosniff`, no wildcard CORS; bad/expired/missing link = 404. This follows the repo's existing signed-link pattern (body map videos, learning files) so <img> tags in the admin, portal and Care app keep working without changes.
  - **Stored paths:** files stay where they are; migration `20270302100000_service_user_files_private_paths` normalises any stored absolute or `/files/uploads/` form to `/uploads/...` for every service user file column.
  - **Tests:** `private-media.spec.ts` (28): allow-list incl. traversal/encoding/case tricks; link binding, expiry, forgery and area limits; response signing / request unsigning; private stream headers and 404s.
  - **Left:** UUID filenames (moot for access now that names are not public, but still recommended); `employees/` and `recruitment/` (CVs, staff documents) should move behind authenticated downloads in their own change; a long-lived offline cache in the Care app would hold expired links (re-fetch needed).
- **Status update (2026-12-06, second pass):** fully fixed in API commit `56edd54` and admin commit `fc207725`.
  - `employees/` and `recruitment/` are private too; the allow-list now holds only `company/`, `care-pathway/`, `gallery-images/` and the "pending" list is gone. Staff and candidate files are reached only through signed links in authorised responses.
  - The routes that hand out staff file links check branch as well as permission: new `employee` and `employeeDocument` rules (`OrgScopeService.assertEmployeeInScope`, the same rule employee records already use) on `employees/:id/documents|compliance|personal-details|skills|certifications|reviews`, `hr/employees/:employeeId/documents` and `hr/documents/:id`; the HR expiring-documents list is filtered to staff of the user's branches. Candidate routes keep the recruitment scope the service already applies (hiring-manager scope, `loadScoped` / `candidateScopeWhere`).
  - New uploads in every private area (service user, body map, staff, recruitment, Care app documents) get a random UUID name with a cleaned extension (`uuidUploadFileName`); existing files keep their names.
  - The admin employee form accepts the signed link for an existing photo.
  - **Tests:** `private-media.spec.ts`, `record-scope.guard.spec.ts`, `upload-path.util.spec.ts`, `hr-documents.scope.spec.ts`.
  - **Left:** a staff avatar link in a long-open admin session expires after about an hour until the page reloads `/auth/me`.
- **Current status (2026-12-07):** Partly fixed. Service user files are behind authenticated downloads. Staff (`employees/`) and recruitment files are still on the explicit pending list. Unchanged since 6 Dec.

#### RP-43 — High — No retention, erasure or lawful-basis capture in the referral journey; AI processing not minimised
- **Sources:** SEC-16.
- **Where:**
  - `referral-mailbox.service.ts:853-883` (no purge, including NOT_A_REFERRAL and DISMISSED emails);
  - `crm.service.ts:1296` (LOST enquiries are only soft-deleted);
  - schema:17134-17218 (no consent or lawful-basis field);
  - `referral-extraction.service.ts:503-518` (every email is screened by Claude, and full bodies are sent without redaction);
  - list `:1248` returns full payloads.
- **Enterprise fix:**
  - A retention engine for enquiries and referrals, reusing the survey retention model, with legal hold.
  - Subject-access and erasure workflows covering Enquiry, ReferralEmail, attachments, quotes and the AI extraction JSON.
  - Capture lawful basis and consent source on the enquiry.
  - Redact known identifiers before AI calls, and record the purpose of each call.
  - Return summary fields only from list endpoints.
- **Acceptance criteria:**
  - A scheduled purge writes count-only audit rows.
  - Erasure covers every journey table.
  - An enquiry cannot be created without a lawful basis.
  - A redaction unit test passes.

#### RP-44 — Medium — Platform hardening along the journey
- **Sources:** SEC-14, SEC-15, SEC-17, SEC-18, SEC-19.
- **CSV formula injection:**
  - `invoice-run-export.util.ts:114-118` does not neutralise a leading `= + - @ \t \r`. Names arrive from inbound emails, and the CSV is emailed to clients.
  - Fix: prefix such cells with `'` in a shared CSV and XLSX utility.
  - Done when: `=HYPERLINK(...)` is exported inert.
- **Field-encryption key:**
  - `common/utils/field-encryption.util.ts:5-16` falls back to a hard-coded key outside production, has no key ID (so no rotation), and uses one key for OAuth tokens, mailbox passwords and clinical secrets.
  - Fix: Key Vault envelope encryption, an `enc:v2:<kid>:` format, a key per purpose, and fail-closed except for local dev.
  - Done when: startup fails without a key outside dev, and rotation re-encrypts every row.
- **PDF renderer:**
  - `html-to-pdf.util.ts:40-46, 71` runs Chromium with `--no-sandbox`, JavaScript on and no request interception. If escaping ever slips, this allows SSRF.
  - Fix: JavaScript off, `data:`-only request interception, and a sandboxed Chromium.
  - Done when: `<img src="http://169.254.169.254">` makes no request.
- **Headers and attachments:**
  - There is no helmet, nosniff or CSP. Referral attachments are served `inline` with the sender's MIME type (`referral-mailbox.controller.ts:341-353`), and there is no antivirus scanning.
  - Fix: helmet everywhere; an attachment type allow-list; `Content-Disposition: attachment`, `nosniff` and `CSP: sandbox`; antivirus scanning on ingest.
  - Done when: headers appear on every response, and non-allowed types are forced to download.
- **Admin tokens and fake controls:**
  - `admin/features/auth/store.ts:1068-1078` keeps access and refresh tokens in localStorage.
  - 2FA and the IP allow-list are browser-only simulations (`simulatedClientIp`); the API has no such code.
  - Fix: an HttpOnly refresh cookie with the access token held in memory; real server-side TOTP or WebAuthn and IP policy, or remove the simulated UI.
  - Done when: no tokens are in localStorage, and 2FA and IP rules are enforced by the API.

### I. Audit

#### RP-49 — High — The referral inbox and automation write nothing to the central audit log
- **Sources:** AUD-1.
- **Where:** `referral-mailbox.service.ts` and `referral-automation.service.ts` have zero `logAudit` calls.
- **Not audited:** mailbox connect, disable and remove; webhook secret; automation settings (including standard rates and coverage); replies sent; dismissals; enquiry creation from an email; attachment reads.
- **Enterprise fix:**
  - New actions (`REFERRAL_MAILBOX_CONNECTED|REMOVED|SETTINGS_CHANGED`, `REFERRAL_REPLY_SENT`, `REFERRAL_EMAIL_DISMISSED`, `QUOTE_STANDARD_RATE_CHANGED`), written in the same transaction as the change.
  - `logDataAccess` on email and attachment reads.
- **Acceptance criteria:**
  - Each action writes one immutable row with old and new values.
  - Attachment views appear in the data-access logs.

#### RP-50 — High — Billing audit lives outside the central log, is not atomic, and misses some events
- **Sources:** AUD-2, AUD-5.
- **Where:**
  - Invoice runs and payments write only to `InvoiceRunAuditEvent` (`invoice-run-audit.util.ts:68-92`).
  - `approve` (:2563-2576) and `markSent` (:2861-2875) write the audit event outside the transaction.
  - `removeAllocation` is not audited.
  - Exports never call `logExport`.
  - Funding contracts are not audited.
  - `confirmFunding` logs the generic `ENQUIRY_QUOTE_UPDATED`.
- **Enterprise fix:**
  - Write the state change and the audit row in one transaction.
  - Mirror financial events into AuditLog.
  - Call `logExport` on every export or email.
  - Give each journey event its own action (`ENQUIRY_QUOTE_FUNDING_CONFIRMED`, `…_ACCEPTED`, `…_SENT`).
- **Acceptance criteria:**
  - A fault-injection test shows that if the audit write fails, the status change is rolled back.
  - Filtering by `module=BILLING` shows the full lifecycle.

#### RP-51 — Medium — The audit log is protected only in application code
- **Sources:** AUD-3.
- **Where:**
  - `audit-logs.controller.ts:37-45` (`DELETE /audit-logs` → `deleteMany({})`, guarded only by an environment flag);
  - no database trigger or REVOKE on `audit."AuditLog"`;
  - `AuditLog.user onDelete: SetNull` (schema:2748).
- **Enterprise fix:**
  - A database trigger that refuses UPDATE or DELETE, bypassable only by a migration role.
  - Remove the endpoint from production builds.
  - Snapshot the actor on each row, with an FK set to `Restrict`.
  - A hash chain plus a daily export to immutable storage.
- **Acceptance criteria:**
  - A direct SQL DELETE on AuditLog fails.
  - The endpoint is absent in production.
  - A chain verification job passes.

### J. Tests and maintainability

#### RP-45 — Critical — No tests prove authorisation or branch scope across the journey
- **Sources:** TEST-1.
- **What exists:** `permissions.guard.spec.ts` (guard logic) and CRM scope tests in `crm.service.spec.ts:213-231`.
- **What is missing:** No test enumerates routes, and there are no scope tests for IA, funding, billing, the inbox or service user writes. That is why RP-38 to RP-40 went unnoticed.
- **Enterprise fix:**
  - A meta-test using `DiscoveryService` that asserts every route has auth, a permission decorator unless `@Public`, and a declared scope rule when it has an `:id` / `:serviceUserId` / `:enquiryId` parameter.
  - Plus a two-branch e2e fixture that attacks every route.
- **Acceptance criteria:**
  - The meta-test fails on the current code until RP-38 to RP-40 are fixed.
  - It runs in CI.
- **Status (2026-12-06):** Partly fixed in API commits `fb8266d` and `efb3ff5` (meta-test); two-branch e2e fixture not built.
  - **What changed:** `src/common/scope/record-scope.routes.spec.ts` loads every `*.controller.ts` and reads Nest's route metadata (same metadata the router uses; no app boot or DB). It asserts: every route under `/service-users`, `/crm`, `/referral-mailbox`, `/billing` has `JwtAuthGuard`, `PermissionsGuard` and a permission decorator unless `@Public` or in `AUTH_EXEMPT` with a reason (two OAuth callbacks, inbound webhook); every such route with `:id` / `:serviceUserId` / `:enquiryId` declares a scope rule and lists the guard that enforces it; `RecordScopeGuard` always follows auth and permissions; every route in the app is guarded or `@Public` (signed-link downloads, health probes and the webhook listed with reasons). 29 billing record routes are listed "RP-40 pending"; the list may only hold billing routes that still exist and still lack a rule. On the code before this batch the scope assertion reported 380 unscoped routes.
  - **Runs in CI** with `npm test` (plain Jest spec).
  - **Left:** the two-branch e2e fixture attacking every route.
- **Current status (2026-12-07):** Partly fixed. The route meta-test (`src/common/scope/record-scope.routes.spec.ts`) holds every route to a declared rule. The pending list is empty, and batch 4's new routes (activate, reopen, request conversion, assessment outcome, side-effect retry, onboarding, onboarding queue) all declare one. Per-module guard specs exist for RP-58 / RP-40. Left: the two-branch e2e fixture that attacks every route with a user from another branch. No such fixture exists in `src/` (checked 7 Dec).

#### RP-46 — High — The services behind the journey's lifecycles have no service-level specs
- **Sources:** TEST-2, TEST-3.

  | Service | Lines | Service-level specs |
  |---|---|---|
  | `QuotationsService` | 3,247 | none (util specs only) |
  | `InvoiceRunsService` | 3,926 | `invoice-runs.bill-to.spec.ts` (2 tests) only |
  | `PaymentsService` | 610 | none |
  | `ServiceUserFundingService` | 731 | none |
  | `ReferralAutomationService` | 978 | none |
  | `ReferralMailboxService` | 1,322 | none |
  | `ServiceUserReferralsService`, `FundersService`, `ServiceUserInitialAssessmentService` | — | none |

  - Admin: the 28 Playwright files have no enquiry → quote → convert → invoice → payment journey.
  - Admin: vitest has 5 CRM tests, and its billing tests cover only the pay side.
- **Enterprise fix:**
  - Service-level specs, using the Prisma test harness, for every lifecycle transition: happy path, invalid transition, wrong user (maker/checker), wrong branch, audit written, and concurrency.
  - A Playwright journey spec: referral webhook fixture → enquiry → quote approved by a second user → send → accept → convert → funding approve → visits → invoice run approved by a second user → lock → send → allocate payment.
  - Seed it with two users in two branches.
- **Acceptance criteria:**
  - Every transition in §1 has the six spec cases.
  - The journey spec runs in CI.

#### RP-47 — Medium — Very large services and duplicated logic
- **Sources:** MAINT-1, MAINT-4, MAINT-5.
- **Large services (lines):**
  - `visit-reconciliations.service.ts` 5,394;
  - `initial-assessments.service.ts` 4,143;
  - `invoice-runs.service.ts` 3,926;
  - `quotations.service.ts` 3,247.
- **Duplication:** paid-share maths appears twice in invoice-runs (`paidByFunderUnscoped` at :1312 and :3715).
- **Scalability:**
  - `serviceUserIdsForLocation` builds an `IN (...)` list of every ID.
  - The invoice-run list loads every line.
  - `calculate` loads every other run's lines.
- **Fake controls:** a local "audit" buffer kept in localStorage (`admin/features/auth/audit.ts:11-28`).
- **Enterprise fix:**
  - Split the services by command (lifecycle commands, query projections, export, email).
  - One `ReceivablesCalculator`.
  - Relational filters and aggregate queries.
  - Remove the fake controls.
- **Acceptance criteria:**
  - No service over about 1,500 lines.
  - One paid-share implementation, with a spec.
  - Query plans stay bounded at 5,000 service users and 100 runs.

#### RP-48 — Low — Dates on referrals and quotes use UTC or server-local time; deleting an enquiry leaves live quotes and follow-ups
- **Sources:** BE-30, BE-33.
- **Where:**
  - `referral-to-enquiry.util.ts:98`;
  - `crm.service.ts:528`, `quotations.service.ts:1218` (`getFullYear()`);
  - `referral-automation.service.ts:971-977`;
  - `crm.service.ts:1296-1321`.
- **Fix:**
  - Use `operationalTodayIso` / `operationalDayBounds` for every business date.
  - Refuse to delete WON enquiries or enquiries with issued quotes (archive them instead); otherwise cancel open versions and follow-ups, with a reason.
- **Acceptance criteria:**
  - Tests at 23:30 UTC during BST pass.
  - No open follow-up or SENT quote belongs to a deleted enquiry.

---

### K. Found while fixing (2026-12-06)

#### RP-54 — Low — The "not found" view for an out-of-scope service user still renders the person header
- **Where:** admin service user pages (e.g. `/service-users/<id>/view` for a person outside the user's branches).
- **Current behaviour:** the API now answers 404 and the page says "Service user not found", but the person header still renders with the placeholder name "Service user" and a red "DOB —", as if a record had loaded.
- **Enterprise fix:** when the detail query fails with 404 (or 403), render a dedicated not-found state (no person header, no tabs, a link back to the list) shared by every service user route.
- **Acceptance criteria:** a branch user opening another branch's person sees only the not-found state; no person chrome is shown.
- **Status (2026-12-06):** Not fixed (logged only).

#### RP-55 — Medium — Two specs fail on main
- **Where:** `src/surveys/survey-audience-migration.spec.ts` (expects `audienceServiceUserIds String[] @default([]) @db.Uuid` on the `Survey` model; the schema no longer matches) and `src/common/security/secret-fields.spec.ts` ("every credential-looking column … is stripped": `CqcMockInspectionTemplate.contentHash` and `QualityAuditTemplate.contentHash` look like secrets to the schema guard).
- **Current behaviour:** both fail identically on `main` and on every branch, so the suite is never green and new failures are easy to miss.
- **Enterprise fix:** bring the survey migration test in line with the current schema (or the schema with the migration), and decide whether `contentHash` is a credential: if not, teach the guard to exclude content digests explicitly with a reason; if so, add it to `SECRET_FIELD_NAMES`.
- **Acceptance criteria:** `npx jest` is green on main.
- **Status (2026-12-06):** Not fixed (logged only; not caused by the branch-access batch).

#### RP-56 — High — On a referral, the referring professional is treated as the person's family or next of kin
- **Where:** admin `QuoteServiceUserPage.tsx` checklist "People › Family or next of kin"; API conversion (`crm.service.ts` `createServiceUserFromEnquiry` / `activateServiceUser`, which copy "one contact" from the enquiry).
- **Current behaviour:** for ENQ-RP19-0306-PEND (kind REFERRAL), the Create service user checklist shows "Family or next of kin: Priya Shah (social worker) · priya.shah@council.example.test" as done. The enquiry's contact on a referral is the referrer, so conversion copies a council social worker onto the person's record as their family contact. Seen while verifying the RP-19 payer fix on 2026-12-06.
- **Root cause:** the enquiry has one generic contact; conversion maps it to the person's family contact whatever the enquiry kind and the contact's role.
- **Why it matters:** wrong next of kin in a care record (consent, emergencies, safeguarding and CQC record accuracy), and the professional receives family communications.
- **Enterprise fix:** keep the referrer as a professional contact (referring organisation, role, reference) separate from the person's family/next of kin. On conversion, a REFERRAL's referrer goes to professional contacts; the family/next-of-kin row stays missing until a real family contact is recorded (from the quote's payer when relationship is family, or entered). Part of the single conversion flow (RP-10).
- **Acceptance criteria:** converting a referral never creates a family/next-of-kin contact from the referrer; the referrer appears under professional contacts with organisation and role; the checklist shows family/next of kin as missing until one is recorded.
- **Status (2026-12-06):** Not fixed (logged; goes with RP-10).

- **Status (2026-12-06, batch 4): Fixed.** API `0e6f922`; admin `8fd0a17f`, `d5fe1780`. Migration `20270305020000_professional_contacts`.
  - `ServiceUserContact.isProfessional`, `organisation`, `role`, `professionalReference`, `sourceEnquiryId`. Conversion: a REFERRAL's contact becomes a professional contact (GP / Social worker / Other from the role) with the referral's organisation, role and reference, never primary or family; an ENQUIRY's contact is family (primary if first); the accepted quote's payer is added as family when their relationship is family (not Self, not professional). The migration corrected existing data (Priya Shah on Margaret Okafor-Test is now professional, not primary, with RBG Adult Social Care / Social worker / ASC-77812). Contacts tab lists flagged professionals under Professional Contacts with organisation, role and reference fields; the quote page never counts a referral's contact as family.
  - Tests: `crm.service.spec.ts` +2; admin quote page test (referral contact not family), ConvertEnquiryDialog test (referrer shown as professional). Live: ENQ-2026-0002's referrer Sam Worker → professional, not primary, organisation/role/reference carried.

#### RP-57 — Medium — A private payer account's own details cannot be edited in the UI
- **Where:** API `funders` (private payer accounts scoped to their person since the RP-19 follow-up); admin Settings › Funders (now organisation funders only), person Funding tab.
- **Current behaviour:** private payer accounts ("<payer> (paying for <person>)") are rightly hidden from Settings › Funders, but no screen edits the account itself (name, billing contact, address). Staff can only change the billing contact on the funding line.
- **Root cause:** the only funder editor is the organisation Settings list.
- **Enterprise fix:** an "Edit payer" action on the person's Funding tab for their own payer account (permission-checked, branch-scoped, audited), which updates the account and every open funding line that uses it.
- **Acceptance criteria:** a coordinator can correct a private payer's name, email and invoice address from the person's Funding tab; the change is audited and used by the next invoice.
- **Status (2026-12-06):** Not fixed (logged).

#### RP-58 — High — Private payer accounts can be read and changed by ID from any branch
- **Where:** API `src/funders/funders.controller.ts` (`GET /funders/:id`, `PATCH /funders/:id`, `DELETE /funders/:id`) and `funders.service.ts` `getById` / `update` (no actor, no scope check).
- **Current behaviour:** since the RP-19 follow-up, a funder can be a private payer account belonging to one person (`privateClientServiceUserId`), holding a family member's name, email and invoice address. The list hides them, but the by-ID routes do not check the person's branch, so anyone with `funders.read` / `funders.update` in any branch can read or edit another person's payer by ID. Found on 2026-12-06 when merging the quote-to-billing batch onto the branch-access batch: neither branch had both the payer accounts and the scope tools, so neither could catch it.
- **Root cause:** funders were organisation records with no branch scope; the RP-19 follow-up turned some of them into personal data without giving the by-ID routes a person scope.
- **Enterprise fix:** a `funder` RecordScope rule: organisation funders follow the organisation rule for writes (as RP-40 decides for organisation configuration), private payer accounts resolve to their person and use the service-user branch check (404 outside scope); the service re-checks with the actor (defence in depth); `GET /funders?serviceUserId=` also declares the service-user rule on the query parameter.
- **Acceptance criteria:** a branch user gets 404 for another branch's person's payer account on GET/PATCH/DELETE; organisation funders behave as decided in RP-40; the route meta-test covers `/funders/:id`.
- **Status (2026-12-06):** Not fixed (logged; first item for the integration branch, with RP-40).
- **Status (2026-12-06, integration):** Fixed. careflow-api `780c38f` (branch `journey-integration`).
  - What changed: `GET/PATCH/DELETE /funders/:id` declare a `funder` record-scope rule (`FunderScope('read'|'write')`, RecordScopeGuard after JwtAuthGuard and PermissionsGuard) and `FundersService.getById/update/remove` re-check with the actor (`OrgScopeService.assertFunderInScope`). A private payer account resolves to its person and uses the service-user branch check: 404 outside the person's branches on read and write, also for holders of `billing.scope.organisation` (it is personal data). An organisation funder is organisation configuration (RP-40 decision): readable by every branch, created/changed/deleted only by company-wide users or holders of `billing.scope.organisation` (403). `POST /funders` is organisation-wide (it only creates organisation funders). `GET /funders?serviceUserId=` declares `{ kind: 'serviceUser', source: 'query', optional: true }` (the service check stays).
  - Shared mechanism extended (used by RP-40): rule kinds `funder`, `chargeCard`, `payCard`, `employeeFunderPayAssignment`, `organisationReference`; `organisation` accepts several permissions; `branchList` can be satisfied by an organisation-scope permission; `OrgScopeService` gains record-owner assertions (person / branch / member of staff / organisation).
  - Tests: `src/funders/funders.rp58.spec.ts` (13: route rules; guard 404 for another branch's payer on read and write, own branch allowed, org scope does not open personal payers, org funder read yes / write 403 / write with permission, company-wide no lookup, unknown id 404; service re-checks: getById, update (nothing written), update of org funder 403, remove, create). Meta-test now covers `/funders` and asserts DELETE/GET/PATCH `/funders/:id` are held to it.
  - Left: the "Edit payer" action on the Funding tab (RP-57).

### Batch 4 verification defects (found by the coordinator re-checking batch 4 live on 2026-12-06)

#### RP-59 — Medium — The admin search catalogue missed the new Care start readiness settings, so the admin suite failed
- **Where:** admin `src/features/search/catalog.generated.ts` (generated by `scripts/generate-search-catalog.mjs`), checked by `src/features/search/search.test.ts`; `src/features/settings/components/GeneralSettingsCareStartPanel.tsx`.
- **Problem:** batch 4 added Settings › General › Care start readiness (RP-12) without regenerating the catalogue. `npx vitest run` failed ("catalogue … is up to date"), and staff typing "care start", "override" or "rota" into search found nothing. The batch 4 report had run only a subset of the admin suite. The "Checks apply to care that started from" row also sat in the "Manager override" card, so search filed it under the wrong heading, and on the page it looked like an override setting rather than the rule for people already receiving care.
- **Fix:** catalogue regenerated (tab "Care start readiness" plus three settings). The start-date row moved into its own "People already receiving care" card, so it is grouped correctly in search and on the page. The per-gate rows take their labels from the API, so search finds them through the tab name rather than one entry per gate.
- **Status (2026-12-06, batch 4): Fixed.** Admin `37f922b2`. Full admin suite: 390 files, 2547 tests pass. From now on every report runs the full suite.

#### RP-60 — High — Changing the status on the edit page skipped the not-ready dialog and failed the whole details save
- **Where:** admin `ServiceUserPersonalDetailsForm.tsx` (Status select sent with "Save personal details"); API `ServiceUsersService.update` (PATCH `/service-users/:id` changed the status when `statusId` differed).
- **Problem:** on `/service-users/:id` (Personal Details), setting Status to Active and saving got a 409. The UI only showed a red "Save failed" toast with the gates run together. There was no gate list and no manager override, and every other change on the form was lost with it. The same route also let anyone with `service_users.update` change a person's status to anything (except Active, which was checked), so the dedicated status permission meant nothing on this path.
- **Root cause:** status was edited as one more field of the details form, so one generic save carried a care-start decision with its own permission, checks, override and audit.
- **Fix (decision: split the status change into its own explicit action, which is clearest for staff):**
  - The edit form shows the status read-only with a **Change status** button, and the note "Changed on its own, not by saving these details." The details save never sends the status, so it always saves the other fields.
  - **Change status** opens `ServiceUserStatusChangeDialog` (admin `care-start/`):
    - It lists the statuses this user may choose. Active needs `service_users.care_start.activate`; any other status needs `service_users.status.update`. Deceased is never offered, because it is set by entering the date of death.
    - Before you submit, it warns how many required checks are not met.
    - A refusal opens the same `CareStartBlockedDialog` as the dashboard card: summary, gate list with fix links, and the manager override with reason. The override retries the same action.
    - For a discharged person it shows the re-admission form (reason of at least 10 characters) instead of a status list.
  - API: PATCH `/service-users/:id` refuses a *different* status with 400 `STATUS_CHANGE_SEPARATE` ("The status is not changed by saving the person's details. Use Change status (or Make active / Re-admit) on their record."), and nothing is written. The same status sent back unchanged is ignored. `UpdateServiceUserDto` no longer accepts `overrideReason` or `confirmDuplicate`, which belong to create and the status routes. A date of death still sets Deceased in the same save, because that is one fact.
- **Status (2026-12-06, batch 4): Fixed.** API `dfcd11db`; admin `756a1b9a`.
  - **Tests:** `service-users.care-start.spec.ts` (the general PATCH test now proves a different status is refused with nothing written and the same status is ignored). Admin `ServiceUserStatusChangeDialog.test.tsx` (3: a manager who can start care is offered Active only, the refusal opens the shared dialog and the override retries with the reason; a user with any-status rights changes to On hold through PATCH /status and is never offered Deceased; a discharged person is re-admitted with a reason).
  - **Live:** as om.greenwich on admin :5187 (own dev server, proxying to API :3510), Aisha Mohammed (`a8cd3808-2b3b-4877-99dc-2b04883da956`) › Personal Details › Change status › Active. The dialog warned "3 required care-start checks are not met". Make active opened "Not ready to make Aisha Mohammed active", headed "3 required checks are not met; 1 recommended check is also open.", with the gate list and override box. Closing it, then Save personal details → "Personal details saved". API: om PATCH `/service-users/6d6821f3-…` with a new `statusId` → 400 `STATUS_CHANGE_SEPARATE`.

#### RP-61 — Low — The care-start refusal message ran the checks together, and the dialog repeated it above the same list
- **Where:** API `src/care-start-readiness/care-start-readiness.service.ts` (`notReady`, `assertCanRoster`), `src/scheduled-jobs/scheduled-jobs.service.ts` (`createJobsFromBuild`); admin `CareStartBlockedDialog.tsx`.
- **Problem:** the 409 `message` joined each unmet check with a space, so a toast read "…care start approved: No initial assessment Funding line in force…". It did not name the person. The blocked dialog put that run-on sentence in its header, directly above the gate list that already showed the same checks.
- **Fix:**
  - API: `notReadyMessage(result, action)` writes one sentence. It names the person (the result now carries `personName`), the action, and how many required checks are not met, with each check separated by "; " and no doubled full stops. Example: "Cannot make Aisha Mohammed active yet: 2 required checks are not met (Initial assessment reviewed and care start approved: No initial assessment; Funding line in force and ready to bill: No funding line in force on 6 Dec 2026)."
  - The rota refusals (`assertCanRoster`, a schedule build) use `rosterRefusalMessage` and are separated the same way.
  - Admin: the dialog header shows a short summary worked out from the readiness, e.g. "2 required checks are not met; 1 recommended check is also open.". The gates appear only in the list. Terminal-status and status refusals still show the server message, because they have no list.
- **Status (2026-12-06, batch 4): Fixed.** API `05a6103b`; admin `504391fe`. Tests: `care-start-readiness.util.spec.ts` +3 (sentence with name, count and separators; wording for each action and the no-name fallback; rota reasons separated); admin `care-start.test.tsx` (dialog shows the summary, not the server sentence).

#### RP-62 — High — The charge card check passed on an organisation-wide card that was never set up for the person's funder
- **Where:** API `src/care-start-readiness/care-start-readiness.util.ts` (CHARGE_CARD gate, `resolveReadinessChargeCard`), `src/billing/billing-cards.service.ts` (`resolveForServiceUser`), `src/billing/charge-card-assignment.util.ts`.
- **Problem:** "Verify Conversion" (`75d8dff8-4371-4e98-a40a-1c95d1326b7f`) came from a council-commissioned referral (enquiry type LOCAL_AUTHORITY), has no funding line and no card of their own, yet showed CHARGE_CARD met with "Priced by Private Client — Premium". The gate fell back to the best-matching assignment, which matched the organisation default card (every person matches one). That says nothing about whether the council's visits will be priced at the council's rates. The readiness code also re-implemented billing's card-choice order instead of using billing's own.
- **Root cause:** the gate asked "does any card match?", not "has someone set up pricing for the payer in force?". The card-choice order existed twice, in billing and in readiness.
- **Fix:**
  - **One card-choice order:** `resolveChargeCardForPayer` in `charge-card-assignment.util.ts` (funding line's card → person's card → funder's card → best match by level) is now used by both `ChargeCardsService.resolveForServiceUser` (billing behaviour unchanged, and it now only loads every card when no explicit card decides) and the readiness gate. It also reports `payerSpecific`: true when the card is explicit or matched at a level that names this payer (funding contract, person, funder, or the line's package). It is false for a general card (organisation default, branch, service type, household). `describeChargeCardSource` puts the source into words.
  - **The gate:** met only when *every* payer in force has a payer-specific card that is ACTIVE and in force on the care-start day. With no funding line, the person is the payer, unless a third party is expected to pay. "Expected" means the person's funding type; else the source enquiry's funding type (lookup billing type, then the legacy field); else who commissioned the referral (LOCAL_AUTHORITY → council, NHS → NHS; a hospital referral says nothing about the payer). This is the RP-19 `FUNDING_TYPE_MISMATCH` rule applied before a line exists. In that case the gate is not met and points to the Funding tab.
  - **The detail says why**, for example "No funding line in force on 6 Dec 2026, and the referral was commissioned by a council or the NHS, so a third party pays: there is no funder to price visits for yet (add the funding line, then the card agreed with the funder)". Other examples: "Greenwich Council: only the general card "Private Client — Premium" (organisation default) would apply; it is not set for this funder, so assign the card agreed for the funding line, the person or the funder", and when met, "Priced for each payer: Greenwich Council: Greenwich LA rates (attached to this funder)".
- **Decision:** an explicit card that is not ACTIVE or not in force does not count for readiness, and the next card in the order is tried. Billing has always used an explicit card as set, and that is unchanged here. Should billing refuse a lapsed explicit card? That is a billing decision, logged under Left.
- **Status (2026-12-06, batch 4): Fixed.** API `76796856`.
  - **Tests:** new `src/billing/charge-card-assignment.util.spec.ts` (4: explicit order, funder-attached card beats the organisation default and is payer-specific, general cards are found but not payer-specific, an unusable explicit card falls through, NONE). `care-start-readiness.util.spec.ts` RP-62 block (6: council line with only an organisation default not met, with the exact detail; funder-attached and line cards met and named; every payer needs its own card; council-commissioned referral with no line not met; council funding type with no line not met; private person met by their own card, not by a general card). Existing source expectations renamed to billing's names (`EXPLICIT_FUNDING`, …).
  - **Live (API :3510, careadmin_integration):** Verify Conversion → CHARGE_CARD not met with the council-commissioned detail above (was met by "Private Client — Premium"). The six seeded Active people with no funding line now show the charge card as not met ("only the general card … organisation default"). Their care started before the policy, so their visits continue, and the gap is shown as a warning on their card and in bulk rota.
  - **Effect on staff:** a person priced only by an organisation default or branch card can no longer be made active, have a care package activated or be rostered without a manager override, until a card is set on the funding line, the person or the funder.
  - **Left:** whether billing itself should refuse a lapsed or draft explicit card (today it prices with it).

#### RP-63 — High — Managers could not start care from the person's record
- **Where:** API `service-users.controller.ts` (PATCH `/:id/status` and POST `/:id/readmit` needed `service_users.status.update`); admin `CareStartReadinessCard.tsx`.
- **Problem:** only Super Admin holds `service_users.status.update`. So the dashboard "Make active" and "Re-admit" buttons were hidden from Registered Managers and Managers, who hold `service_users.care_start.override` and are the people who start care. They could override a missing check at conversion or on care package activation, but not on the person's own record.
- **Fix (decision: a dedicated permission, not a wider grant of `status.update`):**
  - New permission `service_users.care_start.activate`. It allows `POST /service-users/:id/activate` (new: makes the person Active through the same locked, care-start-checked, override-capable and audited path as any change to Active, with an optional note) and `POST /service-users/:id/readmit` (moved from `status.update`).
  - `PATCH /:id/status` (any status) stays with `service_users.status.update`, so arbitrary status editing remains restricted.
  - Migration `20270305040000_care_start_activate_permission` is data-driven like the other permission migrations. It grants the new permission to Super Admin, Admin, Registered Manager, Manager, and to any role that already holds `care_start.override`, so a custom role an organisation gave the override can also start care. Additive only.
  - The seed adds both care-start permissions to the catalogue and grants them to Admin, Manager and Registered Manager (the override was missing from the seed).
  - Admin: the card's Make active calls `/activate` and, like Re-admit, follows `care_start.activate`. The Change status dialog (RP-60) uses the same rule.
- **Status (2026-12-06, batch 4): Fixed.** API `b3a9ef79`; admin `91106243`. Migration `20270305040000_care_start_activate_permission`, applied to careadmin_integration: Super Admin, Admin, Manager and Registered Manager hold it.
  - **Tests:** `service-users.care-start.spec.ts` +2 (activate goes through lock → guard with the override reason → write → audit with the note; route permissions: activate and readmit need `care_start.activate`, PATCH status needs `status.update`, PATCH details needs `service_users.update`).
  - **Live (API :3510):** om.greenwich (Manager):
    - PATCH `/status` → 403.
    - POST `/service-users/6d6821f3-42a0-4da1-a287-8002212b3804/activate` (Batch Four Smoke) with no override → 409 "Cannot make Batch Four Smoke active yet: 3 required checks are not met (…)", `canOverride: true`.
    - A short override → 400.
    - A 20+ character override → 201, person Active. Audit shows `care_start_readiness_overridden` (three gates, reason, unmet list) and `service_user_status_changed` (note "Live check RP-63"), both by om.greenwich.
    - Admin :5187 as om.greenwich: Verify Conversion's dashboard shows **Make active**. Clicking it opens the not-ready dialog with the override (closed without overriding, so that person stays Pre-admission).
  - **Left:** a Manager signed in before the migration sees the buttons after their next sign-in (permissions come with the session).

#### RP-64 — Low — The Professional Contacts table did not show organisation, role or reference
- **Where:** admin `ServiceUserContactsTab.tsx` (`ContactTableSection`).
- **Problem:** RP-56 added organisation, role and professional reference, but the Professional Contacts section used the compact GP layout (Name, Phone, Other Phone, Portal Access). The new fields were only rendered in the personal layout, which never lists professionals.
- **Fix:** the professional layout now has Name, Organisation, Role (falls back to the relationship type), Their reference, Phone, Other Phone, Portal Access and Action. GP stays compact. The personal layout's third column is now "Notes" (it only ever showed notes for family). The empty row spans the right number of columns.
- **Status (2026-12-06, batch 4): Fixed.** Admin `d3c7565e`. Tests: `ServiceUserContactsTab.table.test.tsx` (3: headers and values for a referrer; role falls back to the relationship, dash when not recorded; empty row spans 8). Live: Margaret Okafor-Test (`f433af6b-5960-4701-b0cb-2a34ce46aacc`) › Contacts shows Priya Shah with RBG Adult Social Care / Social worker / ASC-77812.

#### RP-65 — High — The billing terms of an approved funding line can be changed without approval
- **Found:** batch 5, while closing RP-20.
- **Where:** `service-user-funding.service.ts` `updateForServiceUser` (`PATCH /service-users/:id/funding/:fundingId`, `service_users.funding.update`); `funding-splits.service.ts` (`PUT …/funding-splits`).
- **Problem:** RP-20 and RP-37 put the status of a funding line behind maker / checker approval, but once a line is Approved or Active, one person can still change what it bills: the funder, start and end dates, weekly budget, hourly rate, contribution, split percentage and default charge card. The change re-prices unlocked visits at once (`reEvaluateForServiceUser`). Approval of the original terms therefore does not cover what is billed later.
- **Fix:** treat a change to the billing terms of an Approved / Active line as an amendment: an RP-37 FUNDING request (snapshot = the proposed terms and the date they take effect) that a second person approves; until then the line keeps its approved terms. Non-billing fields (contact, notes, references) stay directly editable. Splits changed together across lines (RP-21) go as one request. Apply the same policy threshold (weekly budget).
- **Acceptance:** an edit of the weekly budget, split, dates, funder or card on an Active line by its preparer leaves the line unchanged and creates a pending request; the checker's approval applies it with an audit entry naming both; a contact or note edit applies at once.
- **Status:** Not started (found in batch 5; outside this batch's brief).

#### RP-66 — High — Per-visit manager override: optional reason, false success, and charge changes through the bill window without approval or audit
- **Found:** batch 5, from the journey work log (JRY-46, JRY-69, JRY-104), confirmed in code.
- **Where:** admin `BillingVisitReconciliationPanel.tsx` (override dialog: "You can confirm without a reason"); `visit-reconciliations.service.ts` `approve` (manager override path) and `update` (bill window fields), `evaluateInternal` (re-stamps approval evidence).
- **Problem:** the manager override on a visit can be confirmed without a reason; when the visit cannot move it still returns 201 and writes an "approved" audit row while the visit stays Pending review (also for pay-only approval); changing the billable window changes the charge (e.g. 60 minutes at £8.17) with no reason, no second person and only pay fields in the audit, and a later re-evaluation re-stamps manager approvals as AUTO_VERIFIED. RP-37 put the manual billable amount (`setBillableAmount`) behind maker / checker but not these paths.
- **Fix:** a mandatory reason on every override; the override either moves the visit or fails with 409 (and audits nothing); a bill-window change that changes the charge goes through the RP-37 BILLABLE_OVERRIDE request like a manual amount; charge-side old / new values in the audit; re-evaluation keeps a manager's approval evidence.
- **Repro:** open a visit in Pending review › Approve with override without a reason (accepted); PATCH `approvedBillEnd` on an unlocked visit (charge changes, audit shows pay fields only).
- **Status:** Not started (outside this batch's scope).

#### RP-67 — Medium — Overlapping invoice runs can be created, and invoice numbers are taken at draft and on read
- **Found:** batch 5, from the journey work log (JRY-114).
- **Where:** `invoice-runs.service.ts` `create` (number at create), `getById` / `list` (numbers allocated on read), invoice date = calculation date.
- **Problem:** a second run for an overlapping period and cadence is created with no warning (RP-22 stops double billing, not the duplicate run); draft runs consume invoice numbers; reads write numbers (RP-32).
- **Fix:** one open run per period, cadence and scope; numbers and invoice dates assigned when the run is issued (lock); reads never write.
- **Status:** Not started (outside financial controls).

#### RP-68 — Medium — Quote rounding and VAT do not match invoicing
- **Found:** batch 5, QA integrity lens (L4-M2-019, L4-M2-020).
- **Where:** `crm/quotations/quote-pricing.util.ts` (percentage discounts in floating point, `round2`); invoice runs (Decimal rounding; no VAT line).
- **Problem:** a % discount can differ by 1p between the quote and the invoice; a quote that shows VAT (`vatWeekly`) bills without it, silently.
- **Fix:** price quotes in Decimal with the same rounding rule as invoicing (round per line, half up); decide the VAT rule (care services are usually VAT-exempt; where VAT applies, carry the rate on the charge card and bill a VAT line) and show it on both, never drop it silently.
- **Status:** Not started (needs the VAT decision).

#### RP-69 — High — People invoiced four-weekly are never on a normal invoice run
- **Found:** batch 5, QA functional lens (L1-M6-012); confirmed in `invoice-runs.service.ts` (`periodCadence` treats 6–8 days as weekly and 28–31 as monthly; people whose frequency does not match are left out and only listed in the RP-29 notice).
- **Problem:** conversion can set FOUR_WEEKLY from a council invoice template, but no run cadence includes it, so those people are never billed by a normal run.
- **Fix:** a four-weekly cadence for runs, with periods anchored to the person's billing start (or the template), and every frequency the system lets you set included by some run; tests per cadence.
- **Status:** Not started (cadence design, RP-29 area; outside financial controls).

#### RP-70 — Medium — Test files are never type-checked, so tests drift from the code they test
- **Found:** 2026-12-07, by the coordinator re-running batch 5 (`npx tsc --noEmit -p tsconfig.json`). Jest compiles specs without type checking, and the build config (`tsconfig.build.json`) excludes specs and `prisma/`, so nothing checks them.
- **Evidence:**
  - On main (`1cec66e2`): about 130 type errors in 41 `src/**/*.spec.ts` files, plus errors in `prisma/scripts/` and `prisma/seeds/` (for example `persona-schedule.seed.ts:274` uses a visit status `ALLOCATED` that no longer exists).
  - `src/billing/quote-to-billing.rp19.e2e.spec.ts`: 24 errors (`result.billing.summary` no longer exists on `QuoteBillingCarryOverResult`). The suite is skipped without a database, so it has drifted unnoticed.
  - Batch 5 added 7 more: two scope specs built services with too few constructor arguments (`referral-mailbox.scope.spec.ts:87,196`, `service-users.scope.spec.ts:122`), so a test that reaches the new dependency would fail on `undefined`; approval handler mocks did not match the handler signature. Fixed in API `017d1607`.
- **Why it matters:** a test that no longer matches the code can pass while proving nothing, and a missing constructor argument hides until a test reaches it.
- **Fix:**
  - Fix every existing error (specs, `prisma/scripts`, `prisma/seeds`); delete scripts that are no longer used rather than patching them.
  - Add a `typecheck` script covering `src/**/*.spec.ts`, `test/` and `prisma/`, and run it in CI so a new error fails the build.
- **Acceptance criteria:** `npx tsc --noEmit -p tsconfig.json` exits 0 on main, and CI fails on a new type error in a test or script.
- **Status:** Not started. Batch 5 files are clean (API `017d1607`).

#### RP-90 — Critical — Rota and visit plans for every branch could be wiped by any coordinator through a dev endpoint
- **Where:** API `visit-plan-governance.controller.ts` (`POST /visit-plans/dev/clear-visit-plans-and-rota` → `clearAllVisitPlansAndRota` → `clear-visit-plans-and-rota.util.ts`) and `service-user-visit-plans.controller.ts` (`POST /service-users/:id/visit-plans/dev/clear-visit-plans-and-rota`); admin `ServiceUserVisitPlanPage.tsx` "Reset rota" tab and `VisitPlanDevClearRotaToolbar.tsx`.
- **Problem:**
  - **The organisation-wide route.** In one transaction it hard-deleted every branch's visit plans, slots, amendments, scheduled jobs and visits, allocations, call-offs, visit actions, schedule runs, batches and area statuses. Anyone with `service_users.visit_plan.write`, `service_users.update` or `scheduling.write` could call it, coordinators included. It had no environment switch, no organisation or branch scope, no reason and no audit row.
  - **The per-person route.** It was branch-scoped and audited, but needed only the same everyday permissions and no reason. It hard-deleted completed, priced, charge-locked and invoiced visits, so billing rows (`VisitReconciliation`, invoice lines) and care records could point at visits that no longer existed.
  - **The admin tab.** A "Reset rota" tab appeared on every person's Visit plan page in normal builds, offering "this service user" and "all service users".
- **Fix (decision):** the organisation-wide wipe becomes a maintenance script only. One person's rota is reset by a governed manager action that never removes worked or billed data.
  - **Organisation-wide wipe removed from HTTP.** The route, `clearAllVisitPlansAndRota` and the util are gone.
    - `prisma/scripts/clear-visit-plans-and-rota.ts` keeps the delete code, for dev and test databases only.
    - The script prints the database name, host and row counts first.
    - It refuses to delete when `NODE_ENV=production` or `DATABASE_URL` is not this machine, unless it is run with `--i-understand-this-deletes-all-rota-data` (`prisma/scripts/lib/destructive-script-guard.ts`).
  - **Per-person dev route replaced by a governed reset.** The new routes are `POST /service-users/:id/visit-plans/rota-reset` and `GET /service-users/:id/visit-plans/rota-reset/preview`.
    - **Access:** the new permission `scheduling.rota.reset`, plus `RecordScopeGuard` and `@ServiceUserScope('id')`, so branch scope is kept.
    - **Reason:** at least 20 characters.
    - **Deciding what goes:** the reset first locks the person's live jobs and plans (`SELECT … FOR UPDATE`), then decides in `rota-reset.util.ts`. A visit is removed only if all of these hold:
      - it starts in the future, outside the notice window;
      - its job is Draft, Unallocated or Allocated, and all its visits are Planned;
      - it has no actual times, check-ins, care records (task completions, actions, voice notes or consents), timebank entries or visit reconciliation.
    - **What is kept**, with the reasons in the response:
      - past visits, and visits inside the notice window;
      - completed, checked-in or started visits;
      - cancelled or called-off visits, and missed or needs-attention visits;
      - visits with care recorded;
      - priced visits (any reconciliation) and charge-locked visits (`chargeLockedByInvoiceRunId`);
      - invoiced visits (a reconciliation on an invoice, or a cancellation on an invoice);
      - paid visits and visits in the timebank.
    - **Soft delete only**, consistent with deleting an extra visit before it starts (`deleteExtraVisit`):
      - Jobs and visits get `deletedAt`, `deletedById` and `isActive=false`. The job metadata records `rotaReset {resetId, reason, override}`.
      - Allocations become Unallocated and inactive, with `unallocationReason` "Rota reset: …".
      - Draft plans and plans that have not started are soft-deleted, unless a kept visit belongs to them. Their pending hours requests are cancelled with the reason.
      - Each affected plan gets an amendment row.
      - Carers on removed visits get the Visit removed push.
    - **Audit:** one row, written in the same transaction, with the actor, reason, counts (removed, and kept by reason), job and plan ids, and the setting.
  - **Setting.** Settings › General › Dom Care gets `domRotaResetEnabled` (default OFF) and `domRotaResetNoticeHours` (default 24, range 0–168).
    - Changing them needs `settings.general.update`. The settings route also admits `lookups.manage`, but that is not enough for these two fields.
    - Every change is audited as `rota_reset_settings_changed`, with old and new values.
  - **Override.** While the setting is off, the reset is refused with 403 `ROTA_RESET_DISABLED` and a `canOverride` flag.
    - Someone with `scheduling.rota.reset.override` can still go ahead by giving an override reason of at least 20 characters.
    - An override is audited as `service_user_rota_reset_by_override`. A normal reset is `service_user_rota_reset`.
    - Decision: "Manager or higher" is a permission, as with `service_users.care_start.override`, not a list of role names, so an organisation can change it in Roles & permissions.
  - **Permissions.** Migration `20270307000000_rota_reset_governance` and the seed grant `scheduling.rota.reset` and `scheduling.rota.reset.override` to Super Admin, Admin, Registered Manager and Manager. Coordinators get neither.
  - **Admin.**
    - The Reset rota tab and the all-service-users option are gone. Old `?detailsTab=dev-tools` links fall back to the summary.
    - A "Reset this person's rota" button in the Visit plan header is shown only to people with `scheduling.rota.reset`.
    - Its dialog previews what will be removed and what will be kept and why, requires the reason, and explains the setting. While the setting is off, a manager sees the override reason field; everyone else is told who can allow it.
    - Dom Care settings has "Allow rota reset" and the notice hours, editable only with `settings.general.update`.
    - The search catalogue is regenerated.
- **Status (2026-12-07, hotfix `hotfix-rota-reset`): Fixed.**
  - **Commits:**
    - API `ca26fe61`: setting, permissions, migration, audited settings change.
    - API `4190d8c1`: script guard.
    - API `7de36983`: old routes removed, governed reset added.
    - Admin `b6020a48`: Dom Care setting.
    - Admin `47075dab`: reset action and dialog.
    - Admin `5b81dadc`: the dialog shows dates in the organisation format (date display guard).
  - **API tests:**
    - `rota-reset.util.spec.ts` (7): what may be removed and what is kept, for visits and plans.
    - `rota-reset.service.spec.ts` (7):
      - a short reason is refused;
      - with the setting OFF, a reset without an override is refused;
      - someone without the override permission is refused;
      - a short override reason is refused;
      - an override goes through and is audited as by-override in the same transaction;
      - protected visits are kept and only the removable job is soft-deleted, with rows locked first and carers told;
      - the preview changes nothing.
    - `rota-reset.http.spec.ts` (6, with the real PermissionsGuard):
      - both old routes return 404;
      - a coordinator gets 403 on reset and preview;
      - a manager reaches the service, with branch scope checked;
      - invalid bodies return 400;
      - route permissions and record scope are declared.
    - `rota-reset-settings.spec.ts` (4) and `rota-wipe-script-guard.spec.ts` (4).
    - `dev-tools.controller.spec.ts` updated.
    - The route meta-test passes, and its pending list stays empty.
  - **Admin tests:** `VisitPlanRotaResetAction.test.tsx` (3).
  - **Live checks** (API on :3700, database careadmin_hotfix):
    - **Old routes:** both return 404, with and without `dryRun`.
    - **Coordinator refused:** `coord.greenwich.rp90@careadmin.local` (Care Coordinator, Greenwich, created for this check) gets 403 on reset and preview, although the role holds `service_users.visit_plan.write`.
    - **om.greenwich (Manager), setting OFF:**
      - No override reason → 403 `ROTA_RESET_DISABLED`, with `canOverride: true`.
      - A short reason, or a short override reason → 400.
      - With an override reason → 200 for Nora AgentI-Test (`49fb6670-e0af-48cc-9ae2-ab5d844a1354`), reset `1a58cad6-3840-4c2d-bf51-8e516ee60644`. 18 future visits and 18 allocations were soft-deleted.
      - Kept: the completed, priced visit `bf14db31…`, and the needs-attention visit inside the notice window `2a3c2685…`.
      - Audit `f9cf5373-8a25-42c2-b198-460f2f8be8fc` (`service_user_rota_reset_by_override`) records the reason and the override reason.
    - **om.greenwich, other checks:**
      - Changing the rota reset setting → 403. om holds `lookups.manage` but not `settings.general.update`.
      - People outside Greenwich (`6c610a51…`, `9c34d14e…`) → 404, so branch scope holds.
    - **Admin, setting ON:**
      - Admin turned the setting on (audit `3c5d3521-5198-4ce9-827e-ed77b293f060`).
      - Admin then reset Rowan ReverifyB-Test (`9c34d14e-3fbe-4e18-92e9-b17be784d255`): 0 visits removed, 4 completed visits kept. Two of them, `6d20e48c…` and `fb0ed398…`, are charge-locked and on invoice run `9aa37d44-2c57-4268-90d9-213e366b26dd`.
      - Audit `729b8fd3-4052-4ed7-a509-027727b10f82` (`service_user_rota_reset`).
      - Admin turned the setting back off (audit `d9b8377a-7d62-4398-85eb-2464616c4218`).
    - **Database:** every kept job still has `deletedAt` null, and the reconciliations still point at the invoice run.
  - **Left:**
    - A plan in force fills the rota again at the next rota extension. The dialog says so; staff amend, suspend or end the plan to stop visits.
    - Staff who signed in before the migration see the action after their next sign-in.
    - The same sweep found other bulk deletes; they are listed in the hotfix report:
      - `DELETE /hours-approvals?status=…`: organisation-wide, needs only `hours_approvals.manage`, no reason, but audited.
      - Gated financial resets with gaps: `DELETE /billing/invoice-runs` writes no audit row; the summary of `DELETE /billing/employee-payouts` claims a filter the code does not apply; `DELETE /office-alerts/test` checks the role name only.

#### RP-91 — Critical — A one-branch Branch Admin could take over the company by renaming a role (QA-V4-001)
- **Sources:**
  - QA run V4 (access, audit and settings), finding QA-V4-001, case V4-106: `wt/qa-api/docs/qa/V4-access-audit-settings-work-log.md` on branch `qa-journey-test-logs` (section 4). As the QA Branch Admin `qa.v4.ba-g2` (Greenwich only), `PATCH /roles/b36f40e7-… {"name":"QA-V4- portal renamed by BA","isActive":false}` returned 200 and renamed and switched off the role.
  - Hotfix brief of 7 Dec 2026, which widened the check to role create, `setPermissions`, user-role assignment and every place the app recognises a role by its name.
- **Where** (main `ce58a8c6`):
  - `api/roles/roles.controller.ts:33-38` (`PATCH /roles/:id`, `@Permissions('roles.manage')`) and `:26-31` (`POST /roles`) → `api/roles/roles.service.ts:47-59`. Any role could be renamed or switched off; only the Independent reviewer name was protected. Branch Admin holds `roles.manage`.
  - Privilege by role NAME:
    - `api/users/users.service.ts:361-368` (`resolveAssignedLocationIds`: "Super Admin", "Admin", "Master Staff Allocation" → company-wide);
    - `api/common/guards/permissions.guard.ts:8,44` (Super Admin passes every permission);
    - `api/common/org-scope/org-scope.types.ts:28-96` (`IDENTITY_ROLE`, `resolveScopeType`, `maxRolePrivilege`, all by name);
    - about 60 more name checks: staff access, surveys, incidents, CQC dashboard and evidence pack, policies, safeguarding, platform costs, ECM and late-visit alert recipients, carer sign-up review, RBAC employment sync.
  - `api/users/users.service.ts:414-432,491-576`: assignment checked rank by name only, so a custom role with any permissions ranked 10 and could be given by anyone. A branch actor with an empty branch list (`assignedLocationIds: []`) was treated as company-wide (`?.length`).
  - `api/employee-employment/rbac-employment-sync.config.ts:6-29`: an RBAC level of "Master Staff Allocation" gave company-wide access silently. Any level matching a custom role's name gave that role.
  - `api/role-responsibilities/role-responsibilities.service.ts:158-230`: "Give a job to roles" wrote role permissions with no check of the actor's own.
- **Problem:**
  - A branch-limited user could rename their own role "Admin" (company-wide access to every branch), or rename or switch off "Super Admin" (every administrator locked out).
  - They could create a role called "Admin", and give a custom role with any permissions to anyone.
  - Switched-off roles still granted their permissions at sign-in.
  - None of the role or permission changes recorded old and new values.
- **Enterprise fix:**
  - **Immutable system key.** Migration `20270308000000_role_system_keys` adds `identity.Role.systemKey` (unique) and backfills all 16 built-in roles (SUPER_ADMIN, ADMIN, BRANCH_ADMIN, MASTER_STAFF_ALLOCATION, STAFF_ALLOCATION, REGISTERED_MANAGER, MANAGER, CARE_COORDINATOR, HR, SENIOR_CARER_NURSE, CARER_DOMESTIC, CQC_INSPECTOR, PAYROLL_APPROVER, ACCOUNTANT, PRIVACY_OFFICER, INDEPENDENT_REVIEWER).
    - The seed sets keys on fresh databases (`prisma/seed-lib/system-role-keys.ts`, `ensureSystemRoleKeys`).
    - Signed-in users carry `roleKeys`, and every privilege decision uses them: `isSuperAdmin()`, `holdsSystemRole()`, `role: { systemKey }` in queries.
    - `IDENTITY_ROLE` and the name sets are removed, so code that still compares names does not compile.
  - **Built-in roles locked, names unique.** Role names are unique ignoring case and spaces (`Role_name_ci_key`), so no role can take a built-in name.
    - Trigger `identity.role_system_guard` refuses renaming, switching off, soft-deleting or deleting a built-in role, changing a key, and setting a key outside the migration or seed.
    - The service refuses the same with a plain message.
  - **No escalation.** Shared rules in `api/roles/role-privilege.util.ts`, used by roles, responsibilities, user assignment, staff access and the RBAC sync:
    - Role definitions (create, rename, switch off, permissions, responsibilities) need company-wide scope.
    - Nobody grants a permission they do not hold, or edits a role whose permissions exceed their own.
    - Only a Super Admin changes or assigns Super Admin, Admin or Master Staff Allocation.
    - Assigning or managing: a built-in role is judged by its fixed rank; a custom role (no rank) by its permissions.
    - Self-service permissions (`notifications.*`, `*.me`) are left out of every comparison (see the Status for why).
    - Branch-limited users manage only users wholly inside their branches; an empty branch list now means "no branches".
    - The last active Super Admin cannot be removed.
    - The RBAC sync never gives company-wide or custom roles, and never gives a role the person saving could not give.
  - **Inactive roles give nothing.** Switched-off roles and deleted permissions no longer count at sign-in.
  - **Audit.** Create, update and permission changes are audited with old and new values (`role_created`, `role_updated`, `permission_assigned` / `permission_removed`, with added and removed lists). User role changes record names and keys.
    - Every refused attempt is a security event, `permission_escalation_refused`, with the rule code and the attempted change.
  - **Regression guard.** `api/common/auth/system-role-name-checks.spec.ts` scans every non-test source file and fails on role-name comparisons, name queries or name constants.
    - Two allowances are written in the spec with their reasons: the canonical names file, and survey owner task routing (reserved names make it safe).
  - **Admin.**
    - Roles & permissions marks built-in roles "Built-in" with a lock and a plain explanation, and disables their name and Active fields.
    - Users limited to branches are told roles are organisation-wide and cannot add or edit roles.
    - Server refusals show as toasts with the server's message.
    - Office users offers only roles the person may give, by the same rule.
    - The UI recognises Super Admin by key (`backendRoleKeys`), never by name.
  - **Not a configurable gate.** This is a security invariant: there is no setting and no override, at any role level, that lets someone give more access than they hold. The standing "setting plus Manager+ override" rule deliberately does not apply, as the QA finding also recommends.
- **Acceptance criteria:**
  - A branch-limited user cannot create, rename, switch off or change the permissions of any role (403, audited).
  - No one can rename, switch off or delete a built-in role, through the API or SQL.
  - No role can be created or renamed to a built-in name, in any case or spacing (409).
  - Only a Super Admin gives or changes Super Admin, Admin or Master Staff Allocation.
  - No one grants a permission they do not hold.
  - A role merely named "Admin" gives no Admin powers, in the API or the UI.
  - Super Admin still creates, renames, switches off and sets permissions on custom roles, and sets permissions on built-in ones.
  - Every change and refusal is audited.
  - The scan spec fails if a name check is reintroduced.
- **Status (2026-12-07, hotfix `hotfix-roles-visit-reset`): Fixed.**
  - **Commits:**
    - API `f08402ef`: system keys, migration and trigger, key-based checks across the app, no-escalation rules, audit, scan spec.
    - API `acb45170`: rank for built-in roles, permissions for custom roles, after the live check below.
    - Admin `9d61a5a6`: locked built-in roles, key-based UI checks.
    - Admin `9999972d`: Office users offers roles by the same rule.
  - **API tests** (new or changed):
    - `role-privilege.util.spec.ts` (7);
    - `roles-escalation.http.spec.ts` (11): real controllers, services and PermissionsGuard over an in-memory store. It covers every escalation path, Admin limits, Super Admin still managing roles, the last Super Admin, and the locked flags;
    - `system-role-name-checks.spec.ts` (3);
    - `rbac-employment-sync.service.spec.ts` (14, 3 new: Master Staff Allocation, a custom role by name, HR raising someone to Manager);
    - `reviewer-role-separation.spec.ts` and `org-scope.types.spec.ts` rewritten to keys.
    - About 60 spec fixtures gained `roleKeys`; a test-only helper `system-roles.test-harness.ts` maps canonical names to keys.
  - **Full API suite (after both fixes):** 699 suites, 6,749 tests passed, 15 skipped. Two failures are not caused by this hotfix and are in files it does not touch: the `secret-fields.spec.ts` schema guard (`contentHash` columns on CqcMockInspectionTemplate and QualityAuditTemplate), and the `survey-audience-migration.spec.ts` model check.
  - **Type checks:** `tsc -p tsconfig.build.json` is clean. Under `-p tsconfig.json` the touched files add no new errors.
  - **Admin:** `tsc` clean; `assignable-roles.test.ts` (3) plus the settings and auth suites (60 files, 282 tests) pass.
  - **Live checks** (API :3700, admin :5197, database careadmin_hotfix):
    - Migration backfill: 16 roles keyed.
    - Trigger checked in SQL, each in a rolled-back transaction:
      - renaming Admin → `CF_ROLE_SYSTEM_LOCKED`;
      - switching off Super Admin → `CF_ROLE_SYSTEM_LOCKED`;
      - inserting `"admin "` → `Role_name_ci_key` violation;
      - deleting HR → refused.
    - Test users created by Super Admin, both Greenwich only: `qa.hotfix.ba@careadmin.local` (`6baa09b5-992f-43a7-a263-e7195626f486`, Branch Admin) and `qa.hotfix.target@careadmin.local` (`7adeb988-e206-4e3b-9fb2-bd15c714242a`). `/auth/me` for the Branch Admin shows `roleKeys ["BRANCH_ADMIN"]`.
    - As that Branch Admin, all refused:
      - rename own role (`7c1d4021-…`) to "Admin" → 403;
      - rename Super Admin (`fc973b91-…`) → 403;
      - switch off Super Admin → 403;
      - create a role "Admin" → 403;
      - add `permissions.manage` and `audit_logs.delete` to Branch Admin → 403 from the guard (no `permissions.manage`);
      - give the target Admin → 403 "Only a Super Admin can give the Admin role.";
      - give the target Super Admin → 403;
      - move the target to Merton → 403 "Cannot assign a branch outside your scope".
    - Refusals audited as `permission_escalation_refused`, for example `974a91e2-ee95-46a4-b34d-abb122c38df1` (Admin), `1a3134eb-8650-46eb-963c-8434831221be` (Super Admin), `990b72da-d6c6-481d-8375-1b4399ae5d5d` (branch), `5d2abe7f-5951-46a3-9fe8-43601b6eb2d6` and `baca22c4-1e67-424a-ab14-b2b2b33d5494` (role definitions).
    - Super Admin still manages roles:
      - created "QA Hotfix Role" (`cb3c0b7d-03f4-4329-a527-ece1a2b6e40e`, audit `2ff4db75-1d55-469f-b01b-7fe3e36c20a7`);
      - set its permissions (audit `16dc9006-a2dd-4735-afa4-4a26f479e225`);
      - switched it off (audit `816f065c-34a6-4bb1-bd65-a8841bc895c9`).
    - Super Admin refusals: renaming Super Admin → 403 "built in"; creating " admin " → 409.
    - Admin UI: Roles & permissions shows 16 "Built-in" badges. Super Admin's details show the lock note, with the name field disabled.
    - **Found live and fixed in `acb45170`:** under a strict "all permissions" comparison, the Branch Admin could not manage the Greenwich carer. The seeded Carer/Domestic role holds `notifications.*` and `service_users.medications.administer`, which Branch Admin lacks. That is why built-in roles are now judged by rank and self-service permissions are left out. After the change, the Branch Admin could give the target Manager (rank 40, below Branch Admin 50).
  - **Decisions to confirm:**
    - Branch Admin may still give built-in roles below its rank (Manager, Registered Manager, coordinators, carers) whatever permissions an organisation gives those roles. Role definitions themselves can be changed only by company-wide administrators, within their own permissions.
    - The rule could instead require full permission nesting. That needs the seeded role permission sets made hierarchical first.
  - **Left:**
    - Users signed in before the migration carry `roleKeys` after their next request: keys are read on every request, so nothing is cached.
    - Survey owner and alert task routing still matches roles by their usual names (safe because names are reserved, but by name).
    - Socket rooms are joined by role display name (`notifications.gateway.ts:99`).
    - Both are routing, not privilege; move them to keys in a follow-up.

#### RP-92 — High — "Reset to planned" on one visit hard-deleted its care evidence, SOS alerts and pay record (JRY-183)
- **Sources:** journey item JRY-183, and the hotfix brief of 7 Dec 2026. A code inventory of every reader of the affected tables was made for the fix.
- **Where** (main `ce58a8c6`):
  - API `scheduled-jobs-housekeeping.controller.ts:260-273`: `POST /scheduled-jobs-housekeeping/jobs/:id/reset-delivery`, `@Permissions('scheduled_jobs_housekeeping.complete')`. Eight roles held that permission, Staff Allocation and coordinators among them.
  - API `scheduled-jobs-housekeeping.service.ts:2149-2358` (`resetJobDelivery`).
  - Admin `ScheduleVisitResetDeliveryButton.tsx` and `ScheduleJobResetDeliveryDialog.tsx`, on the visit workspace and the carer visit hub. The button was shown to everyone.
- **Problem:**
  - It took a 3-character reason, then hard-deleted:
    - consent to care, task completions, the visit log and area locks;
    - check-in method grants, ECM notification evidence, and ECM exceptions **including SOS alerts**;
    - the late-visit alert log, push receipts, and attendance (clock-in/out) events;
    - the visit reconciliation (pay and charge);
    - medication administration events, observations with their readings, and body maps with their photos and safeguarding checks.
  - It then reset the visit. Only payroll and invoice run lines blocked it.
  - A visit settled by a closed UK payroll run passed that guard, and failed only at the database trigger.
  - Care evidence that CQC, safeguarding and pay rely on could be erased by a coordinator.
- **Enterprise fix:** nothing is deleted.
  - **Reset record.** Migration `20270308010000_visit_delivery_reset_supersede` adds `scheduling.VisitDeliveryReset`, which is immutable (trigger). It records:
    - the attempt number, reason, any override with its reason and the blocks it overrode;
    - the prior job status;
    - a snapshot of the reset state: visits, allocations, delivery metadata, the ECM evaluation, completed visit actions, and the exceptions closed;
    - the ids of every superseded row, and what was kept.
  - **Superseded marker.** `supersededByResetId` and `supersededAt` are added to the 11 delivery tables. Trigger `superseded_marker_guard` stops a marker being removed or changed.
  - **Uniqueness.** The unique indexes that blocked a second delivery are now partial (current rows only):
    - consent per visit;
    - task completion per assignment;
    - timeline source key;
    - late alert kind;
    - push receipt;
    - reconciliation per visit and carer;
    - attendance client event id.
    - The three code paths keyed on them now find the current row first.
  - **Pay and charge.** A superseded reconciliation gets the new status `SUPERSEDED`. Its open finance exceptions are resolved, and open pay-evaluation failures for the visit are dismissed as `SUPERSEDED_BY_VISIT_RESET`.
  - **What a reset never touches:**
    - **SOS and welfare-on-arrival alerts:** never superseded or closed, nor their notification evidence. Other open exceptions are closed with the note "Superseded: the visit was reset…".
    - **MAR, observations and body maps:** clinical records, never changed. They are corrected one by one through their own flows.
  - **Readers** (current delivery only):
    - carer app task, consent and progress reads;
    - clock events in the ECM evaluation, live board, visit detail and check-in method;
    - area locks and check-in grants, and the late-alert and push dedupe;
    - the office task save and the ad-hoc task prune;
    - consent lists and privacy counts, previous-visit notes, the handover report and the employee activity report;
    - ECM analytics;
    - reconciliation: `ensureForVisit`, siblings, the pay-over-charge SQL, the list (superseded only when that status is asked for), recalculation, carry-into-pay, funding usage, hours and timebank (carer and service user), billing card impact, pay item suggestions, guarantee weeks, earnings reset and travel intervals.
    - Pay and invoice runs select by approved statuses, so they exclude SUPERSEDED.
    - The office visit log (`GET …/timeline`) lists superseded entries marked; the carer app sees the current delivery only. The job detail history lists clock events with `supersededByResetId`.
  - **Hard holds** (never overridable; no setting exists for them, because they protect money already committed):
    - cancelled or called-off visit;
    - nothing to reset;
    - pay in a run or paid (`includedInPayrollRunId`, run lines, `paidByUkPayrollRunId`);
    - charge in a run, claimed, or charge-locked;
    - reconciliation `LOCKED`;
    - time-bank charge invoiced.
  - **Setting (Settings › General › Dom Care):**
    - `domVisitResetEnabled`, **default on**;
    - `domVisitResetWindowHours`, **default 72**, range 1–720;
    - changing them needs `settings.general.update` and is audited as `visit_reset_settings_changed`.
  - **Override.** The setting off, a planned start older than the window, or an open SOS / welfare alert can be passed only with `scheduling.visit.reset.override` and an override reason of at least 20 characters. It is audited as `scheduled_job_delivery_reset_by_override`; a normal reset is `scheduled_job_delivery_reset`.
  - **Permissions.** New `scheduling.visit.reset` and `scheduling.visit.reset.override`, granted by migration (by system key) and the seed to Super Admin, Admin, Registered Manager and Manager. The route no longer accepts `scheduled_jobs_housekeeping.complete`, so the other roles lose the action.
  - **Reason and audit.** The reason needs 20 characters (same as RP-90). The audit row carries the counts and ids of every superseded row, the closed exceptions, what was kept, the setting and any override.
  - **Preview.** `GET …/reset-delivery/preview` (same permission and branch scope) lists:
    - what will be superseded, by kind with counts;
    - what is never changed;
    - holds and overridable blocks;
    - earlier resets of the visit;
    - whether the user can override.
  - **Notices.** Carers on the visit get a carer-app "Visit reset" notice (`VISIT_CHANGE`). The branch's managers get an in-app notification (warning level for an override).
  - **Admin:**
    - the button is shown only with `scheduling.visit.reset`;
    - the dialog loads the preview, needs the reason, and shows the override field only to people who may override;
    - the visit log tags superseded entries "Superseded by reset";
    - Dom Care settings has the switch and the window.
- **Acceptance criteria:**
  - A reset deletes no row. Every earlier delivery row stays, points at the reset record, and cannot be un-marked.
  - The visit is planned again and can be delivered again, with both deliveries kept.
  - SOS and welfare alerts and clinical records are untouched. An open SOS needs the manager override with a reason.
  - Invoiced, paid, charge-locked and run-held visits can never be reset.
  - No superseded row counts in pay, charge, hours, alerts or dashboards.
  - Staff Allocation and coordinators can neither see nor call the reset.
  - The setting and the override work, and both are audited.
- **Status (2026-12-07, hotfix `hotfix-roles-visit-reset`): Fixed.**
  - **Commits:** API `8535e9aa`; admin `a9f51ad8`, `91cc7c82` (search catalogue).
  - **API tests:**
    - `visit-delivery-reset.service.spec.ts` (8):
      - nothing deleted, everything marked, snapshot kept;
      - SOS and its notices untouched, other exceptions closed;
      - clinical records kept;
      - an open SOS needs the override, audited as override;
      - the setting and window are overridable by a manager only;
      - five financial holds refuse even with an override;
      - short reason and cancelled visit refused;
      - the preview.
    - `visit-delivery-reset.http.spec.ts` (4): Staff Allocation 403 on reset and preview; a manager reaches it; bad bodies 400; route permissions.
    - `visit-reset-settings.util.spec.ts` (2), and `rota-reset-settings.spec.ts` (+1: only General settings editors change visit reset, audited).
    - `visit-timeline.service.spec.ts` (7: current-only key, the history lists superseded rows marked).
  - **Full API suite:** 6,749 passed; the same 2 failures as under RP-91, in files this hotfix does not touch.
  - **Admin:** `ScheduleVisitResetDeliveryButton.test.tsx` (2: hidden for Staff Allocation, shown with the permission); scheduling and settings suites pass; `tsc` clean. The search catalogue is regenerated for the new settings (admin `91cc7c82`).
  - **Live checks** (API :3700, admin :5197, careadmin_hotfix). Visit `8faf26bb-f9bc-4c08-96c8-658d0332b9c6` (Q2 — Margaret, Greenwich, planned 6 Dec 17:00):
    - **Setup:** carer1.greenwich allocated; one task recorded by the office; the visit completed by the office (clock-in/out `0a1ebded-…` and `1df21b3e-…`); a test SOS raised (`cd41b7d8-0d4e-4087-85fb-78ccaf9446ac`).
    - **Staff Allocation** `sa.greenwich`: 403 on preview and on reset. In the admin UI, signed in as sa.greenwich, the visit hub shows no "Reset to planned".
    - **Manager** `om.greenwich`, preview: `canReset` true, `requiresOverride` true (`OPEN_SAFEGUARDING_ALERT`), `canOverride` true. It lists, to be superseded: 2 attendance events, 1 task, 5 log entries, 2 exceptions, 1 late alert, 1 reconciliation. Kept: 1 SOS alert.
    - **Setting off:** Super Admin turned visit reset off (audit `7d437e83-d052-4675-965b-fda218ebe271`). The manager's reset without an override → 403, naming both blocks.
    - **Reset by override:** with an override reason → 201. Reset `cf9b6835-e0de-451c-8435-8a79341e23b4`, attempt 1, overridden blocks `{SETTING_OFF, OPEN_SAFEGUARDING_ALERT}`. Audit `57c97f75-68e0-4b5e-8adb-6678f51406fc` (`scheduled_job_delivery_reset_by_override`). The job went back to ALLOCATED.
    - **Setting back on:** audit `270e5ec2-e852-4477-92d8-b3c0559142b6`.
    - **Database after the reset:**
      - attendance 0 current / 2 superseded; tasks 0/1; timeline 0/5;
      - reconciliation `a1c478fb-ae21-4b17-a46c-bc4b0835296d` is SUPERSEDED;
      - POTENTIAL_MISSED and MANUAL_ATTENDANCE are closed and superseded;
      - the SOS `cd41b7d8-…` is still open and current.
      - Re-running the evaluation raised a new current POTENTIAL_MISSED, which is correct.
    - **Delivered again:** the office recorded the task and completed the visit. There are new current clock-in/out (`be439f96-…`, `572000c1-…`) and a new current reconciliation `40be1f43-85a1-46f2-ac04-07bc9cca2c94` (PENDING_REVIEW), with every superseded row still there.
    - **Office history:** the office timeline lists the 5 superseded entries marked.
    - **Marker guard:** un-marking a superseded attendance event in SQL → `CF_SUPERSEDED_LOCKED`.
    - **Financial hold:** visit `bbfa652f-6c05-4d76-b730-a7218074f9c1`, whose charge is in an invoice run. The preview shows `IN_INVOICE_RUN`; a reset with an override reason → 400.
    - **Admin:** the Dom Care settings show "Allow visit reset" (Yes) and 72 hours. As Super Admin, the reset dialog on the visit shows the kept / never-changed sections and "Reset visit by override".
  - **Decisions to confirm:**
    - **Default on, 72-hour window.** The reset is now non-destructive and manager-only, and is used for carer-app mistakes found the same day or after a weekend; turning it off by default would push every correction through the override.
    - **An open SOS / welfare alert blocks the reset** (Manager+ override with a reason); a closed one does not.
    - **MAR, observations and body maps are never reset with the visit** (a medicine really given stays recorded, which prevents double dosing). Correct them individually if they were entered in error. The carer app may therefore show an eMAR-prompt task's medicine as already given after a reset.
    - **Financial holds have no override.**
  - **Left (found, not fixed):**
    - `POST /scheduled-jobs-housekeeping/jobs/:id/tasks/:assignmentId/reset` (`resetJobTask`, `scheduled-jobs-housekeeping.service.ts` after `resetJobDelivery`) still hard-deletes the task completion, linked MAR events and observations, and timeline rows. It accepts `scheduled_jobs_housekeeping.complete` and a 3-character reason. It needs the same supersede treatment and permission.
    - `DELETE /scheduled-jobs/:id/care-consents` (`scheduled-jobs.controller.ts:37-41`, `scheduled_jobs.update`, no reason, no branch scope check) hard-deletes consent records. It now deletes current rows only.
    - `VisitAttendanceVerification` (one row per job × carer) is overwritten by the next delivery, as before. It is not superseded.
    - The reset record and history are shown in the log and audit; a CQC evidence-pack view of superseded deliveries is not built.

#### RP-93 — High — Resetting one visit task deleted its record and soft-deleted the visit's MAR and observations
- **Sources:** found while fixing RP-92 (the JRY-183 hotfix report of 7 Dec 2026, "found but not fixed").
- **Where** (main `57c5c109`):
  - API `scheduled-jobs-housekeeping.controller.ts:294-310`: `POST /scheduled-jobs-housekeeping/jobs/:id/tasks/:assignmentId/reset`, `@Permissions('scheduled_jobs_housekeeping.complete')` (Staff Allocation and coordinators hold it). DTO `reset-job-task.dto.ts`: a 3-character reason.
  - API `scheduled-jobs-housekeeping.service.ts:2181-2378` (`resetJobTask`).
  - Admin `ScheduleJobResetTaskDialog.tsx` ("This wipes this task's completion…"), shown to everyone on the visit Tasks tab.
- **Problem:**
  - It hard-deleted the task's `ScheduledVisitTaskCompletion` and its visit log rows (`deleteMany`).
  - For a medication-prompt task it soft-deleted **every** MAR administration on the visit (`deletedAt`, `isActive = false`). Medicine given disappears from the MAR, which can lead to a second dose.
  - For an observation-linked task it soft-deleted the person's observations recorded on the visit; for a body-map task it unlinked body map entries from the visit.
  - No setting, no window, no override, no preview; the audit row held only the task name and reason.
- **Root cause:** the task reset returned a task to its start state by removing rows, the pattern RP-92 removed from the whole-visit reset, and it treated the clinical records hanging on a task as part of the task.
- **Enterprise fix** (nothing is deleted; clinical records are never changed by a reset):
  - **Reset record:** a task reset is a `VisitDeliveryReset` with `scope = 'TASK'`, `taskKey` and `taskName` (migration `20270309000000_task_reset_consent_void_verification_history`; check constraint `VisitDeliveryReset_scope_check`). Attempts are numbered per task (`VisitDeliveryReset_task_attempt_key`) and visit attempts per visit (`VisitDeliveryReset_visit_attempt_key`, scope VISIT).
  - **Supersede:** the task's completion and its visit log entries are marked `supersededByResetId` / `supersededAt` (trigger `superseded_marker_guard` keeps them so). The prior completion is kept in the reset's `priorSnapshot`.
  - **Hard holds (no override):** the visit is cancelled; nothing is recorded on the task; the visit's pay and charge record is locked; **medicine given on the visit is on the MAR** (prompt task); **an observation recorded from the task** is on the person's record; **a body map entry from the task**. Each hold names the record's own correction flow (the MAR correction keeps the original; observation removal is audited there; body map).
  - **Gate:** Manager and above (`scheduling.visit.reset`, the permission for resetting the whole visit: both change delivery evidence and belong to the same roles). The Settings › General › Dom Care switch and window (`domVisitResetEnabled`, `domVisitResetWindowHours`) apply; a manager with `scheduling.visit.reset.override` passes them with an override reason. Reasons are 20+ characters. The holds are integrity rules and are not configurable.
  - **Preview:** `GET …/tasks/:assignmentId/reset/preview` lists what is superseded, the holds, the blocks, earlier resets of the task and whether the user can override.
  - **Audit:** `scheduled_job_task_reset` or `scheduled_job_task_reset_by_override` with the reset id, reason, override reason, blocks overridden, setting and superseded ids. Office row in the visit log; branch managers are notified of an override.
  - **Admin:** the Reset task button is shown only with `scheduling.visit.reset`; the dialog shows the preview, holds, what is kept, the reason and the override.
- **Acceptance criteria:** no row is deleted by a task reset; MAR, observations and body maps are never changed by it; Staff Allocation is refused; the switch and window need a manager override with a reason; superseded rows cannot be un-marked.
- **Status (2026-12-08, hotfix `hotfix-task-reset-consent`): Fixed.** API `4131a212`; admin `bea3fb73`. Migration `20270309000000_task_reset_consent_void_verification_history`.
  - Tests: `visit-task-reset.service.spec.ts` (11: superseded not deleted; attempts per task; reason length; the five holds, MAR and observation included, refused even with an override reason; MAR, observations and body maps never written; outside the window refused, then the override reason asked for, then audited as an override; the setting-off preview). Admin `VisitCorrectionButtons.rp93.test.tsx` (button hidden from Staff Allocation, shown with `scheduling.visit.reset`).
  - **Live (2026-12-08, API :3700 / admin :5197 on careadmin_hotfix):** visit `17a901fa-c182-4df0-9aba-a37ca730b916` ("Q1 — Margaret", Margaret Okafor-Test).
    - `sa.greenwich` (Staff Allocation): preview and reset → 403. `om.greenwich` (Manager): an 11-character reason → 400.
    - "Strip wash" (`13d12c48…`): held, `OBSERVATION_RECORDED` (an observation was recorded from it), also with an override reason.
    - "Teeth / denture cleaning" (`f7dd1268…`): the preview allows it; with the setting switched off the preview shows `SETTING_OFF`, a reset without override → 403 and with an override → 201: reset `103cbd3b-9551-4a9f-94dd-ea84262a6863` (TASK, attempt 1, override, `{SETTING_OFF}`); completion `c1433e38-d4d7-4362-9d08-d6140d0f4a2e` kept and superseded; audit `eda107ae-0be7-41c0-9d68-c7fa5987c78b` `scheduled_job_task_reset_by_override`; un-marking it in SQL → `CF_SUPERSEDED_LOCKED`; the task shows as not completed again. The setting was switched back on.
    - MAR: administration `9f00f96a-9ee8-4cf1-8893-03043f651fa1` recorded on the visit and "Medication prompt" completed → preview `MEDICATION_RECORDED`; reset with an override → 400; the MAR record stays.
    - Admin, visit `8faf26bb…`: the dialog shows the preview, "Kept in the visit history as superseded" and the 20-character reason. The count wording ("1 the task's recorded completion") was corrected to "1 recorded completion of this task" after this check.

#### RP-94 — High — "Unmark" consent hard-deleted the visit's consent-to-care record
- **Sources:** found while fixing RP-92.
- **Where** (main `57c5c109`): API `scheduled-jobs.controller.ts:37-41` `DELETE /scheduled-jobs/:id/care-consents` ("testing / office override"), `@Permissions('scheduled_jobs.update')`, no branch scope check; `scheduled-jobs.service.ts:227-257` (`clearCareConsents`, `deleteMany`). Admin `VisitCareConsentSection.tsx`: "Unmark" behind a browser confirm.
- **Problem:** consent to care is legal evidence. Anyone with `scheduled_jobs.update` could delete it on any branch's visit with no reason, no actor and no audit row.
- **Root cause:** an office testing convenience shipped as a production route, and consent had no "set aside" state: only present or deleted.
- **Enterprise fix:**
  - `VisitCareConsent` gets `voidedAt`, `voidedById`, `voidReason`, `voidOverrideReason` (all or none: `VisitCareConsent_void_complete`). Trigger `visit_care_consent_void_guard`: a voided record never changes again. The one-consent-per-visit index covers current, not voided records.
  - `POST /scheduled-jobs-housekeeping/jobs/:id/care-consents/void` (and `…/void/preview`): new permission `scheduling.visit.consent.void` (Super Admin, Admin, Registered Manager, Manager by system key; seed too), branch scope check, reason 20+, the Dom Care switch and window with the manager override and reason. Audit `visit_care_consent_voided` / `…_by_override` with the old record. The carer app's cached consent is cleared so the lead carer records it again. Office row in the visit log (as a task-type entry: the carer app takes timeline types as they are, and a note would show in the next visit's previous notes).
  - Voiding is not the person withdrawing consent; the dialog says the carer records that as declined.
  - The `DELETE` route and `clearCareConsents` are removed. Every reader of the current consent (office list, carer app read and save, privacy counts) ignores voided records; a visit reset does not supersede an already voided record again.
  - Admin: "Unmark" is replaced by "Void record…" (only with the permission) and a dialog with the reason and override.
- **Acceptance criteria:** no consent row is ever deleted; voiding needs the permission, a reason and branch scope; a voided record cannot be changed; consent can then be recorded again.
- **Status (2026-12-08): Fixed.** API `4131a212`; admin `bea3fb73`.
  - Tests: `visit-consent-void.service.spec.ts` (4); admin `VisitCorrectionButtons.rp93.test.tsx` (no void action without the permission; "Void record…" with it; no "Unmark").
  - **Live (2026-12-08):** test consent `5b07cdc6-3ce6-471e-8551-d1c49a1d9fc2` (labelled qa.hotfix2) on visit `17a901fa…`. `sa.greenwich` preview → 403; `om.greenwich` with a 7-character reason → 400; the preview allows it; void → 201; the row is kept `GRANTED`, voided, with the reason; the office list shows no current consent; `DELETE /scheduled-jobs/:id/care-consents` → 404; changing the voided row in SQL → `CF_CONSENT_VOIDED`; audit `779bb916-fe92-4e8b-a9eb-51ec5d1f0995` `visit_care_consent_voided`; a new consent for the visit could then be recorded (`5f53c737…`). Admin visit `8faf26bb…`: "Void record…" opens the dialog with the explanation and the 20-character reason.
  - Left (not fixed here): when the lead carer records consent again on the same delivery, `saveCareConsent` updates the current record in place, so a change from granted to declined overwrites the earlier answer. Recommended: keep each answer (supersede the previous one).

#### RP-95 — Medium — A carer's attendance verification was overwritten by the next delivery after a visit reset
- **Sources:** found while fixing RP-92.
- **Where:** `VisitAttendanceVerification` `@@unique([scheduledJobId, employeeId])`; `visit-attendance-verification.store.ts` (`findAttendanceVerification`, `changeInTransaction`) read and locked that one row.
- **Problem:** after "Reset to planned" the next delivery's completion and office times were merged into the earlier delivery's verification row; the earlier server, device and office times and who verified them were lost.
- **Enterprise fix:** the table gets `supersededByResetId` / `supersededAt` (foreign key to the reset, trigger `superseded_marker_guard`); the unique index covers current rows only; the visit reset supersedes the row with the rest of the delivery (preview: "attendance time checks"); the store reads, creates and locks the current row only. The legacy copy in job metadata cannot come back: the reset clears `employeeApp`.
- **Status (2026-12-08): Fixed.** API `4131a212`.
  - Tests: `visit-attendance-verification.store.rp95.spec.ts` (2); `visit-delivery-reset.service.spec.ts` (verification superseded).
  - **Live (2026-12-08):** a verification row on visit `17a901fa…` was superseded by visit reset `cdb3be35-e3a0-4e9a-be88-f311d74db500`; a new current row for the same visit and carer could then be created (`bbda6f95…`); the visit now has one superseded and one current row.

#### RP-96 — High — Tests that should have caught batch 5 and journey regressions were not running or checked behaviour that no longer exists
- **Found:** 2026-12-09, merging main into batch 5 (`journey-financial-controls`) and running every suite, including the payroll integration suite (`npm run test:payroll-int`, its own `<db>_payroll_test` database).
- **Problem:**
  - Batch 5 added an `approvals` argument to `InvoiceRunsService`, `ServiceUserFundingService`, `VisitReconciliationsService` and `QuotationsService`, and changed `setBillableAmount` to take the signed-in user. Seven specs and two payroll integration specs still built the services the old way. Jest does not type-check specs (RP-70), so nothing failed.
  - `test/payroll-int/enquiry-quotations.int-spec.ts` (20 tests) had drifted across three earlier journey changes and was failing on main (5 tests):
    - it called `crm.linkServiceUser` and `quotations.createServiceUserFromQuote`, both removed when conversion became one flow (RP-10, `a029d927`, `55b1e366`);
    - the drafter approved their own quote, which batch 5's maker / checker (RP-07 / RP-37) refuses;
    - it expected the old contact notes and care-package result (RP-56, RP-13).
  - Five `http-payroll-api.int-spec.ts` tests (Super Admin and pay-authorisation powers) were failing on main since the roles hotfix (RP-91): the test harness made "Super Admin" by name only, and the application now recognises built-in roles by system key.
  - The enquiry legacy-quote panel returned the weekly amount and hourly rate as strings after batch 5 made those columns Decimal; every other amount in the quotation API is a number.
  - `survey-outside-people.service.spec.ts` hard-coded a survey sent on 10 Nov 2026 against the real clock, so the 4-week rule test started failing on 8 Dec 2026.
  - The admin referral inbox and the survey delete dialog still decided "Super Admin" / "Admin" from role names (RP-91 left these two in the admin).
  - **Product defect found by the tests:** every batch 5 change that can wait for a second person (visit charge, invoice run, credit note, funding approve / resume, quote approve) returned `{ data, message, approval }`, but the global `ResponseInterceptor` dropped `approval`. The admin reads `res.approval.outcome` to tell the user a change is waiting, so a change waiting for approval was reported as done (for example "Billable amount saved" while the visit kept its old charge).
  - The payroll test harness built `VisitReconciliationsService` with 6 of its 8 constructor arguments behind a cast, so any batch 5 approval path through it would crash.
- **Fix:**
  - `response.interceptor.ts`: the envelope carries `approval` at the top level next to `message` (`response.interceptor.spec.ts` +2: kept with the record's own `data.approval` untouched; absent when there is none).
  - `test/payroll-int/harness.ts`: the reconciliation service gets a real `ApprovalsService` and registers its approval handler; `charge-audit-pay-time.int-spec.ts` and `pay-charge-separation.int-spec.ts` follow the RP-37 flow (the manager asks, the response says PENDING with the request id, a company-wide Admin with `billing.visit_reconciliations.override_approve` approves, the audit entry is written by the approver and names who asked); a charge on an approved invoice is refused with 409 and where to correct it.
  - `approvals.service.ts`: Super Admin is `isSuperAdmin(actor)` (system key), not the role name; `ApprovalActor` carries `roleKeys`.
  - Specs pass the new constructor arguments: `billing-scope.rp40`, `funding-split-coverage.rp21`, `visit-reconciliations.travel-fill`, `one-accepted-quote.db`, `quotation-client-payer`, and the payroll-int specs `charge-audit-pay-time`, `pay-charge-separation` (a full `RequestUser`).
  - `enquiry-quotations.int-spec.ts` uses the current flows with real services:
    - quotes are submitted by the drafter and approved by a second person (`approveQuote`: PENDING, then APPLIED);
    - conversion goes through `EnquiryConversionService.fromQuote` (the quote page's "Create service user") with the real `CrmService`, `CareStartReadinessService` and `ConversionSideEffectsService`, and starts care with a recorded manager override (readiness has its own specs);
    - the acting users are real user rows (funding lines record their approver), and the reference data conversion needs (Pre-admission / Active statuses, the Private funding type) is created in setup;
    - expectations follow the current behaviour: the family payer becomes a contact, a referrer keeps their role, and repeating a conversion reports the same single care package;
    - cleanup removes the care-start override and always disconnects and closes the shared PDF browser, so the run no longer hangs.
  - `test/payroll-int/http-harness.ts`: a built-in role made by the harness gets its system key.
  - `quotations.service.ts`: the legacy panel returns numbers (`num()`).
  - `survey-outside-people.service.spec.ts`: the sending tests pin the clock to the fixtures' date.
  - Admin: `ReferralInboxPage.tsx` and `SurveyDeleteDialog.tsx` use the signed-in user's role (from system keys). `SurveyDeleteDialog.test.tsx` adds a custom role named "Admin" that is not offered delete-anyway.
- **Left (outside this journey, already failing on main `f8a57cce`):** the payroll integration suite fails on main in 17 or more files (`e2e-gate-a`, `carer-app-attendance`, `mileage-settlement`, `mileage-corrections`, `attendance*`, `approval-evidence`, `non-visit-holds`, `calendar-holds`, `lock-attendance-failures`, `audit-atomic-*`, `pay-card-conflicts`, and the pay-run steps of `charge-audit-pay-time` / `pay-charge-separation`). The common symptoms: a completed visit stays Pending review instead of being approved, so `PayrollRunsService.approve` refuses with "Only runs ready for review can be approved"; and a re-evaluation on read withdraws a manual invoice approval. `http-payroll-api` SI-15 / R-12 still expect Super Admin to have no financial powers, which commit `1cb8d954` deliberately gave it. Recorded for the payroll owner. The remaining type errors in specs and scripts are RP-70.
- **Status (2026-12-09): Fixed** in the batch 5 merge.
  - Test runs (batch 5 with main merged): API jest 6,819 passed before these fixes, with 4 failures (2 already failing on main, the medication contract time-out, and the survey date); `enquiry-quotations.int-spec.ts` 20/20 (was 5 failing on main); admin vitest 2,583/2,583 (400 files).

#### RP-97 — High — Finished work on GitHub branches never reached main
- **Found:** 2026-12-10, checking every GitHub branch not merged into main (commit by commit: patch match, then whether each commit's change already exists in main's files, then each commit's substantive added lines found on main).
- **Problem:** six branches held work that was not on main. Open PRs (API #51, #46; admin #47, #48, #49, #43) were never merged, and one branch had no PR.
  - `fix/inspector-read-only-access`: a temporary inspector session could reach more than the chosen service users' care records. None of `inspector-access.ts`, the inspector view-audit interceptor or the admin `InspectorAccessBanner` was on main.
  - `feature/record-response-and-visit-medicines`:
    - an office user could not record a survey answer for an outside person the survey was sent to;
    - the Visit Completion script did not record the medicines due on each visit.
  - `fix/calendar-week-view`: the service user calendar week view showed the previous day's events east of UTC (it keyed columns by `toISOString()`); cards were cut off; "â€“" appeared in place of a dash.
  - `feature/staff-creation-script`: the Staff Creation script.
  - `notes/handover-2026-11-13`: the 13 November handover note.
- **Fix:** each branch was merged onto current main, one at a time, and tested.
  - Inspector access (API):
    - the inspector check in `JwtAuthGuard` runs before main's reviewer-only check, which now takes the user (system keys);
    - `AuditLogsService.logAudit` keeps main's repeat-view de-duplication and the branch's inspector rows (no office user linked, the inspector named in metadata);
    - two areas added on main since then are never shown to an inspector: `funding-splits` and `quote-billing-check` (`inspector-access.spec.ts` covers them).
  - Inspector access (admin): `inspectorAccess` is carried next to main's `backendRoleKeys`.
  - Visit medicines: the script's MAR payload was checked field by field against the current `CreateMedicationAdministrationEventDto` (append-only MAR).
  - Staff script: its level-to-role table matches the API's built-in role names (`RBAC_LEVEL_TO_SYSTEM_ROLE`). Those names cannot be renamed since RP-91.
  - No branch adds a migration.
- **Branches with nothing missing:**
  - `azure`: the Azure deployment branch; its only own change (two MCA lines) is on main; it is behind main.
  - `fix/ia-mca-skippable-azure` and `merge/main-into-azure-*`: already in azure and main.
  - `feature/visit-cancel-reinstate`: on main and reworked since (356 of 401 added lines present).
  - `production` (admin, September): an obsolete deploy branch for allforcare.sigisolutions.net, including a login-page hint showing a client email.
- **Status (2026-12-10): Fixed.**

**RP-92 follow-ups in the same hotfix (2026-12-08):**
- The visit reset preview warns when a "potential missed visit" alert will follow (the planned start is past the visit's missed-visit time and nobody is clocked in after the reset) and who receives it; the admin dialog shows it under "After the reset". Raised by the main-branch session on visit `4970cb05…`. Live: on visit `8faf26bb…` the dialog shows "The visit was due to start 22 hours ago … a "potential missed visit" alert will be raised for it straight away…".
- Visit attempts are numbered from visit resets only, so a task reset does not change a visit's attempt number.
- Test runs: full API jest 6,766 passed; the failures are `secret-fields.spec.ts` and `survey-audience-migration.spec.ts` (already failing on main) and `medication-openapi.contract.spec.ts`, which times out at 5 s on this machine on this branch and on `qa-journey-test-logs` alike. Admin vitest 2,570 passed; five survey tests timed out only in the full parallel run and pass on their own (30/30).

## 3. Recommended order of work (by capability, not by phase)

Progress on 7 Dec 2026 (detail in "Status at a glance" and each item's Status entries):

1. **Stop wrong, double or lost invoices** (RP-22, RP-23, RP-25, RP-26, RP-18, RP-24): **done**.
2. **Close cross-branch data exposure** (RP-38, RP-39, RP-40, RP-02, RP-42, RP-41, with RP-45): **mostly done**. Left: staff and recruitment files (RP-42), the two-branch e2e fixture (RP-45), and the follow-ups listed under RP-38 / RP-39 / RP-41.
3. **Bill the right payer at the agreed price** (RP-19, RP-28, RP-21, RP-29): **mostly done**. RP-28 and RP-21 are fixed. Left: the RP-19 re-quote amendment and discount scope, and the RP-29 quote frequency field.
4. **One conversion and readiness model** (RP-12, RP-10, RP-11, RP-05, RP-06, RP-16, with RP-09, RP-13, RP-14, RP-56 and the verification items RP-59 to RP-64): **done** (batch 4).
5. **Financial controls and receivables** (RP-37, RP-20, RP-07, RP-34, RP-35, RP-27): **done** (batch 5). Follow-ups found: RP-65 to RP-69.
6. **One referral model** (RP-01): **to do** (batch 6).
7. **Audit and data protection** (RP-49, RP-50, RP-51, RP-43, RP-44): **to do** (batch 7).
8. **Findability and polish** (RP-36, RP-31, RP-30, RP-15, RP-17, RP-33, RP-48, RP-52, RP-53, RP-54): **to do** (batch 8).
9. **Not yet scheduled:** RP-03, RP-04, RP-08, RP-32, RP-46, RP-47, RP-55, RP-57.

## 4. How this was verified

- Three independent read-only lens reviews (journey/UX, backend correctness, security/audit/tests) each traced the code and cited file:line.
- Re-checked by hand on 6 Dec 2026:
  - RP-02, RP-38, RP-39, RP-40: no scope calls in the service; controllers have only `JwtAuthGuard, PermissionsGuard`.
  - RP-05: `canMove` allows any target.
  - RP-09: a booked date counts as assessed.
  - RP-11 and RP-12: the conversion check-then-create, and the status overwrite.
  - RP-18: funding loaded without dates.
  - RP-23: approve accepts EXCEPTION_FOUND.
  - RP-26: `markSent` accepts APPROVED.
  - RP-29: cadence filter.
  - RP-36: no sidebar entry.
  - RP-41: plain-text key-safe upsert.
  - RP-42: public `/uploads` headers and the deny-list.
- Nothing was run and no code was changed.
