# Lens DPC — data protection, confidentiality and clinical safety

## Lens overview

This lens reviews the Quality module the way a provider's Data Protection Officer, Caldicott Guardian and Clinical Safety Officer would before signing a DPIA and a DCB0160 deployment assessment. It follows personal and special-category data from where it is captured to every copy made of it, every person who can read it, and its disposal.

**What I looked at:** the quality services (`cqc-notifications`, `cqc-evidence`, `cqc-evidence-pack`, `cqc-mock-inspection`, `quality-audits`). I also looked at the platform controls they depend on: `audit-logs` (service, controller, masking), `temporary-inspectors`, `auth`, `service-user-privacy` (consent, sharing and disclosure records), `incidents` (corrections, Duty of Candour), the job catalogue (retention), the seed role/permission matrix (`prisma/seed.ts`), the admin client's storage and cache handling (`careflow-admin/src/main.tsx`, `features/auth/*`), and the provider-facing assurance document `docs/SECURITY_AND_HOSTING.md`.

**Scenarios traced end to end:**
1. A manager drafts a Regulation 18 abuse notification whose summary is copied from a highly confidential incident. I traced where copies of the text end up: the notification row, the audit log `newValues` on create and on every update, the frozen snapshot, then who can read each copy.
2. A CQC inspector is given access for a two-day inspection. I compared the two mechanisms the product has: the seeded `CQC Inspector` role and the `TemporaryInspector` account type.
3. A manager exports a ZIP evidence pack containing photos and scanned records and emails it. I checked what personal data it carries, what metadata it carries, and what record of the disclosure remains against each person.
4. A family member makes a subject access request (SAR) and asks "who has my mother's information been shared with?" I checked whether the notification to CQC and the pack can be found and listed as recipients.
5. An incident's details are corrected after a notification was raised from it. I checked whether the derived copies follow.
6. I looked at the module as health IT: which functions are hazard-relevant, and whether a clinical safety case or hazard log exists.

**Overall judgement:** Round 1 already logged the per-module data-protection gaps: unredacted packs (QM-EVD-11), public file mount (QM-GOV-19), no retention or SAR (QM-GOV-23, QM-NOT-22), notification confidentiality (QM-NOT-12) and leakage of mock inspections into packs (QM-EVD-08). Through this lens the bigger problems sit *around* those modules:
- The platform audit log copies full quality records, including draft safeguarding and abuse narratives, and anyone with `audit_logs.read` can read them with no branch or confidentiality filter. Care Coordinators and the external `CQC Inspector` role both hold that permission. That defeats every record-level control round 1 proposed.
- External regulator access has no working time-bound, need-to-know model. The temporary-inspector feature holds no data permissions and uses a hard-coded placeholder list of residents. So providers will fall back on permanent, non-expiring `CQC Inspector` user accounts.
- Disclosures to the regulator are never written to the person's own disclosure record, although the platform already has one. Corrections to source records never reach their derived quality copies.
- The product has hazard-relevant functions: statutory notification detection, safeguarding-to-CQC routing, and ratings that can give false assurance. The repositories contain no DCB0129 clinical safety case, hazard log or Clinical Safety Officer (CSO) sign-off, and no DPIA or Article 30 support material.
- Duty of Candour records exist in incidents but are invisible to the Quality module.

Taken together, a DPO could not sign a DPIA for the Quality module today and a CSO could not complete a DCB0160 assessment. Neither problem is cosmetic.

External references used:
- NHS England, "What is digital clinical safety assurance?" (DCB0129 for manufacturers, DCB0160 for deploying organisations including adult social care providers; mandatory under the Health and Social Care Act 2012): https://www.england.nhs.uk/long-read/digital-clinical-safety-assurance/
- NHS England consultation on revising DCB0129/0160 (open 29 June to 11 September 2026): https://www.england.nhs.uk/long-read/national-review-of-clinical-risk-management-standardsdcb0129-and-dcb0160-supporting-information/
- CQC, digital record systems in adult social care: https://www.cqc.org.uk/guidance-providers/adult-social-care/digital-record-systems-adult-social-care-services/principles-support-good-outcomes-people
- NHS England Records Management Code of Practice (2023, covers adult social care): https://transform.england.nhs.uk/information-governance/guidance/records-management-code/
- CQC AI statement (May 2026), already cited in QM-GOV-18. The Quality module itself uses no AI, so it raises no new AI finding here.

---

### QM-DPC-01 — Stop the audit log acting as an unscoped side channel to every quality record's special-category content
- **Severity:** Critical
- **Capability:** security
- **Where:** `careflow-api/src/audit-logs/audit-logs.controller.ts:30-35`, `:91-96`; `careflow-api/src/audit-logs/audit-logs.service.ts:72-90` (masking covers only secrets), `:202-220`, `:483-539` (`findAuditLogs`: no branch, module-permission or confidentiality filter), `:641-653` (`findAuditLogById` returns the whole row); `careflow-api/src/cqc-notifications/cqc-notifications.service.ts:432-439` (create logs `auditSnapshot(created)`), `:550-558` (update logs old and new full snapshots); `careflow-api/src/cqc-evidence/cqc-evidence.service.ts:390`, `:461-462` (evidence snapshots including summary and notes); `careflow-api/prisma/seed.ts:893-1000` (`serviceUserCoordinatorPermKeys` includes `audit_logs.read`), `:1045` (given to Admin, Manager, Care Coordinator), `:1241-1246` (`cqcInspectorKeys` includes `audit.read`, `audit_logs.read`), `:1365-1380` (Privacy Officer), `careflow-api/prisma/schema.prisma:2731-2758` (AuditLog has no location or classification)
- **Current behaviour:**
  - Every create and update of a CQC notification writes the whole row into `AuditLog.oldValues`/`newValues`: `summary`, `actionsTaken`, `details` JSON, `serviceUserId`. Evidence create and update does the same with summary and notes. Masking (`SENSITIVE_FIELD_NAMES`) covers passwords, tokens and key safes only.
  - `GET /audit-logs` and `GET /audit-logs/:id` need only `audit_logs.read`. The read path applies two filters: pay modules for branch-limited users, and survey visibility. It does not filter by:
    - the reader's branch (`assignedLocationIds`);
    - the source module permission (`cqc_notifications.read`, `incidents.view_highly_confidential`, `safeguarding.read`);
    - QM-NOT-12's proposed notification confidentiality.
  - The seed grants `audit_logs.read` to **Care Coordinator** (branch-scoped office staff) and to the external **CQC Inspector** role, as well as Admin, Manager and Privacy Officer.
  - So a Care Coordinator in Branch A can page through the audit log and read draft abuse-allegation narratives copied from a highly confidential Branch B incident. These include staff names and health details, plus every earlier version of the text, overwritten drafts included. A regulator login can read draft and withdrawn notification content that the provider never submitted.
- **Root cause:** The audit log is designed as a data store (full before and after images), not as an event ledger. It inherits none of the access-control classification of the records it copies. Its read side is governed by one global permission. Each round-1 fix (QM-NOT-12 confidentiality, QM-EVD-08 mock exclusion, branch scope in QM-GOV-09) protects the primary table and leaves this copy open.
- **Why it matters:**
  - This breaches UK GDPR Article 5(1)(f) (integrity and confidentiality), Article 32 (security of processing) and Article 9 (special-category data, no need-to-know basis), and goes against Caldicott Principles 3 ("use the minimum necessary") and 4 ("access on a strict need-to-know basis").
  - Disclosure of a safeguarding allegation to a colleague of the alleged person can compromise a section 42 enquiry or police investigation.
  - It is a reportable personal data breach as soon as it is exploited.
  - Data deleted or corrected in the primary record survives verbatim in the log, so erasure and rectification (Articles 16 and 17) are never complete. QM-GOV-23's retention job would not reach these copies either.
- **Enterprise fix:**
  1. **Ledger, not mirror.** Change the audit contract so quality modules log *field names changed* plus hashes (`changedFields: ['summary']`, `summaryHash`) by default. Store full values only for fields classified NONE or PERSONAL-low in the field classification register (QM-GOV-23). For special-category free text, keep the history as versioned rows in the owning module's own table (e.g. `CqcNotificationVersion`), protected by the module's own access rules.
  2. **Classified audit rows.** Add `locationId`, `sourceModule`, `confidentiality` and `dataClass` columns to `AuditLog` (migration plus backfill from `recordType`/`recordId`). `logAudit` derives them from a per-recordType resolver.
  3. **Scoped read model.** `findAuditLogs`/`findAuditLogById` apply:
     - branch scope from the central policy (QM-GOV-09);
     - the source module's read permission (a row about `CqcNotification` requires `cqc_notifications.read`, and confidentiality ≥ CONFIDENTIAL requires the matching view permission);
     - value redaction (values hidden, metadata shown) unless the reader holds a new `audit_logs.read_values` permission granted only to Privacy Officer and Admin.
  4. **Remove `audit_logs.read` from Care Coordinator and CQC Inspector** in a seed migration. Give the regulator a per-record "History" view through the scoped viewer instead (QM-GOV-20).
  5. **Remediation migration.** Re-write existing CQC notification and evidence audit rows to strip special-category values into protected version tables, leaving hashes behind. Record the remediation itself as an audit event.
  6. Log every audit-log read of a classified row in `DataAccessLog`.
- **Acceptance criteria:**
  - [ ] Creating or updating a notification writes no `summary`, `actionsTaken` or `details` text to `AuditLog`. The history of those fields is visible on the notification only to users who can read the notification.
  - [ ] A Care Coordinator assigned to Branch A cannot list or fetch audit rows about Branch B records (e2e).
  - [ ] A user without `incidents.view_highly_confidential` cannot see audit rows for a notification linked to a highly confidential incident.
  - [ ] The CQC Inspector role has no `audit_logs.read` after migration.
  - [ ] After migration, a grep of `AuditLog.newValues` for module `CQC_NOTIFICATIONS` finds no free-text summary values.
- **Related:** QM-NOT-12, QM-NOT-22, QM-GOV-20, QM-GOV-23, QM-GOV-09, QM-EVD-08, QM-DPC-02
- **Verified:** code-read + traced through call path (write side in the notification and evidence services, read side in the audit-log controller and service, grants in the seed)
- **Lead check:** Confirmed in code: `audit-logs.service.ts:483-500` (`findAuditLogs`) filters only hidden surveys and excluded modules, with no branch, module-permission or confidentiality filter; `prisma/seed.ts:1241-1246` gives `CQC Inspector` `audit_logs.read`; `cqc-notifications.service.ts:432-439` logs the full created notification as the audit snapshot.

### QM-DPC-02 — Replace permanent regulator accounts with a time-bound, location-scoped, purpose-recorded external access model (and fix the non-functional temporary inspector)
- **Severity:** High
- **Capability:** security / governance
- **Where:** `careflow-api/src/temporary-inspectors/temporary-inspectors.service.ts:16` (`TI_PERMISSIONS = ['temporary_inspector.session']` only), `:99-128`, `:194-235`; `careflow-api/src/temporary-inspectors/service-user-options.seed.ts:1-15` ("Placeholder until a real Service User module exists": 12 hard-coded names); `careflow-api/src/temporary-inspectors/temporary-inspectors.controller.ts:266-290` (created and removed under `employees.read`/`employees.update`); `careflow-admin/src/components/layout/Sidebar.tsx:184-207` (inspector menu shows Service User pages needing `service_users.read`, which the session lacks), `:1983`; `careflow-api/prisma/seed.ts:724`, `:801`, `:819`, `:1152`, `:1241-1258` (CQC Inspector role: `service_users.read`, `service_users.body_map.read/export`, `audit_logs.read`, `cqc_evidence.read/export`, `cqc_notifications.read`, `policies.audit.read`); `careflow-api/prisma/schema.prisma:573-588` (User has `isActive` but no validity window, sponsor or purpose)
- **Current behaviour:**
  - The product offers two ways to let an inspector in, and neither meets a Caldicott need-to-know standard.
  - **Temporary Inspector accounts** do have a validity window (`validFrom`/`validTo`, checked on login and on every JWT, `:113`, `:139`). But:
    - the session carries one permission, `temporary_inspector.session`, so every Quality, service-user and evidence endpoint refuses it;
    - its "resident scope" is a list of keys into a hard-coded placeholder array of 12 fictitious names, not real `ServiceUser` ids, and nothing in the API reads `serviceUserKeys` (repo grep: used only inside the module);
    - there is no location scope, and creation is gated by HR permissions (`employees.update`) rather than by the registered manager or Caldicott Guardian;
    - the six-character minimum password is set by the creating staff member, who must then pass it to the inspector somehow.
  - **The seeded `CQC Inspector` role** works, but on an ordinary `User`:
    - it has no expiry;
    - it is branch-unscoped unless an admin remembers to add `UserLocation` rows;
    - it can read every service-user record, export body maps (injury photographs), read and export all CQC evidence (including mock data, QM-EVD-08), read all notifications (QM-NOT-12) and read the full audit log (QM-DPC-01).
  - Neither mechanism records the legal basis or purpose (HSCA 2008 s.63/64 inspection powers), the inspection reference, or the sponsoring manager. Neither produces an access report for the provider at the end of the inspection.
- **Root cause:** External access was modelled as "a role" rather than as a **grant**: a time-boxed, purpose-bound authorisation over a defined set of locations and records. The temporary-inspector feature was built as a UI shell ahead of the service-user model and never connected to the permission system.
- **Why it matters:**
  - Providers will create permanent regulator logins, because that is the only working option, and forget to disable them. That leaves standing access to special-category data for people outside the organisation, against Caldicott Principle 4, UK GDPR Article 5(1)(f) and the DSPT's access-control and leaver assertions (DSPT for social care: staff and third-party access reviewed and removed).
  - Inspectors get far more than the inspection needs (every branch, body-map export, audit log).
  - The provider cannot answer, after the inspection, "what did the inspector open?"
- **Enterprise fix:**
  1. Add an `ExternalAccessGrant` model:
     - `granteeType`: TEMPORARY_ACCOUNT, or USER for an invited regulator email;
     - `purpose` (enum REGULATORY_INSPECTION / COMMISSIONER_REVIEW / SAFEGUARDING_ENQUIRY / OTHER) plus `legalBasis` text;
     - `externalReference` (CQC inspection id), `sponsorUserId`, `approvedByUserId` (registered manager or Caldicott role);
     - `locationIds[]`, `serviceUserIds[]` (real FKs, empty = all in the locations);
     - `capabilityProfile` (e.g. INSPECTION_READONLY: evidence read, notifications read with redacted projection, policies read; no export unless toggled);
     - `validFrom`, `validTo`, `revokedAt`, `revokedReason`.
  2. Resolve permissions for temporary sessions from the grant's capability profile through the normal `PermissionsGuard`. Apply the grant's location and service-user filter inside the central scope policy (QM-GOV-09), so every module honours it.
  3. Delete `service-user-options.seed.ts` and serve options from `ServiceUser` within the chosen locations.
  4. Move creation and approval to a quality/governance permission (`external_access.manage`), with a second-person approval for "all service users". Issue credentials by one-time email link (no staff-chosen password), and require MFA for the grantee.
  5. Log every read by a grantee in `DataAccessLog` with `grantId`. At expiry or revocation, a job produces an "inspector access report" (records opened, files downloaded, exports) for the registered manager.
  6. Migrate the `CQC Inspector` role away from standing permissions. Existing users with it get a grant with a default 14-day window and a mandatory review notice.
- **Acceptance criteria:**
  - [ ] A temporary inspector with a grant for Location A and two named service users can open those two people's records and Location A evidence, and gets 403/404 for everything else (e2e).
  - [ ] A grant past `validTo`, or revoked, ends active sessions on the next request.
  - [ ] No placeholder service-user data remains in the codebase.
  - [ ] Every grant records purpose, legal basis, sponsor and approver. Creating one without an approver is rejected.
  - [ ] After expiry, the access report lists every record viewed and every file downloaded by the grantee.
  - [ ] No seeded role gives an external party permanent `service_users.read` or `audit_logs.read`.
- **Related:** QM-EVD-08, QM-EVD-27, QM-NOT-12, QM-DPC-01, QM-GOV-08, QM-GOV-09
- **Verified:** code-read + traced through call path (auth JWT context → guards; grep shows `serviceUserKeys` unused outside the module)

### QM-DPC-03 — Establish DCB0129 clinical risk management for the Quality module: clinical safety case, hazard log, CSO sign-off and a DCB0160 pack for customers
- **Severity:** High
- **Capability:** regulatory / governance
- **Where:** no clinical safety artefact in either repository (grep for `DCB0129`, `DCB0160`, `hazard log`, `clinical safety`, `safety case` across `careflow-api` and `careflow-admin`, excluding node_modules: no hits). The hazard-relevant functions:
  - `careflow-api/src/cqc-notifications/cqc-notifications.service.ts:887-1122` (candidate detection that decides whether a statutory notification is suggested);
  - `careflow-api/src/cqc-notifications/cqc-notification-types.util.ts` (deadlines);
  - safeguarding → CQC decision (`careflow-api/src/safeguarding/*`, see QM-NOT-19);
  - mock-inspection rating engine (`careflow-api/src/cqc-mock-inspection/*`, see QM-SCO-01..03);
  - compliance and CQC dashboards (`careflow-admin` compliance dashboard reporting failures as Green, QM-UX-06);
  - audit scheduling (QM-AUD-09/-10).
  `careflow-api/docs/SECURITY_AND_HOSTING.md:19-24` covers the DSPT but says nothing about clinical safety.
- **Current behaviour:**
  - The module makes or drives decisions that, if wrong, can cause harm to service users:
    - a missed or late Regulation 16/18 notification (QM-NOT-01, -06, -08 show candidates can be silently dropped or truncated);
    - a safeguarding concern not routed to CQC (QM-NOT-19);
    - false assurance from ratings that mechanically reach "Outstanding" (QM-SCO-01);
    - a dashboard that shows Green when data failed to load (QM-UX-06);
    - audits silently dropping out of schedules (QM-AUD-28).
  - None of these hazards is identified, assessed, controlled or tested under a clinical risk management system. There is no named CSO, no hazard log, no clinical safety case report, and no release gate that ties a change in these functions to hazard re-assessment.
- **Root cause:** The Quality module is treated as an administrative compliance tool rather than as health IT within the scope of DCB0129, so it was never put through a clinical risk management process. Defects that are hazards get triaged as ordinary bugs.
- **Why it matters:**
  - NHS England states DCB0129 applies to manufacturers and DCB0160 to deploying organisations, explicitly including adult social care providers, and that both are mandatory under the Health and Social Care Act 2012 (sources in the overview).
  - A provider deploying CareFlow must reassess the manufacturer's DCB0129 hazard log to produce its own DCB0160 assessment. Without one, enterprise and NHS-commissioned buyers cannot complete procurement or assurance (DSCR assured supplier frameworks expect it).
  - After a serious incident where a notification was missed, the supplier has no evidence that the hazard was foreseen and controlled.
  - NHS England is consulting on revised standards (closed 11 September 2026), so the process should be built to the revised structure.
- **Enterprise fix:**
  1. Appoint a registered-clinician CSO for CareFlow. Write a Clinical Risk Management Plan covering the Quality module (scope, roles, risk matrix per DCB0129).
  2. Keep a **hazard log** in the repository (`docs/clinical-safety/hazard-log.yaml`), version-controlled and with a schema-validated structure. Each hazard has: id, description, causes, effects, initial severity × likelihood, controls (design, test, training), residual risk, linked QM IDs, linked tests. Seed it with at least:
     - H-NOT-01 missed notifiable event;
     - H-NOT-02 deadline mis-computed;
     - H-NOT-03 safeguarding not routed to CQC;
     - H-NOT-04 duplicate or contradictory submission;
     - H-SCO-01 inflated rating giving false assurance;
     - H-EVD-01 stale evidence presented as current;
     - H-DASH-01 failure shown as healthy;
     - H-AUD-01 audit silently not scheduled;
     - H-ACT-01 action assigned to an unreachable person;
     - H-ACC-01 confidential information disclosed to the wrong person (cross-links QM-DPC-01).
  3. Add a **Clinical Safety Case Report** per release, generated from the hazard log, with CSO sign-off recorded.
  4. Add a CI gate: pull requests that touch files tagged as hazard-relevant (CODEOWNERS-style map) need the CSO as reviewer and an updated hazard log entry or an explicit "no change" statement.
  5. Write a hazard-control test suite: every control marked "test" maps to an automated test id, and CI fails if a referenced test is missing.
  6. Publish a **DCB0160 support pack** for customers: hazard log extract, configuration-dependent hazards (e.g. scoring settings, QM-SCO-15), training requirements, and a template provider safety case. Add a product-side "safety incident" reporting route into the hazard log.
- **Acceptance criteria:**
  - [ ] A versioned hazard log exists, covering every hazard-relevant Quality function listed above, each with controls and residual risk.
  - [ ] Every release has a CSO-signed safety case report.
  - [ ] CI blocks a change to `cqc-notifications` candidate detection that has no hazard-log update or CSO approval.
  - [ ] Customers can download a DCB0160 support pack from the product documentation.
  - [ ] Each hazard control marked "automated test" maps to a passing test.
- **Related:** QM-NOT-01, QM-NOT-06, QM-NOT-08, QM-NOT-19, QM-SCO-01, QM-SCO-03, QM-UX-06, QM-AUD-28, QM-DPC-08
- **Verified:** code-read (grep for clinical-safety artefacts) + WebSearch (NHS England sources cited in the overview). That these specific functions are hazards is a clinical-safety judgement, not a code fact.

### QM-DPC-04 — Record every disclosure to the regulator and other external parties in the person's disclosure history
- **Severity:** Medium
- **Capability:** regulatory / data integrity
- **Where:** `careflow-api/prisma/schema.prisma:5573-5590` (`ServiceUserSharingException`: sharedOn, sharedWith, whatShared, reason incl. `LEGAL_DUTY` at `:5643`); `careflow-api/src/service-user-privacy/service-user-privacy.util.ts:50-56` (LEGAL_DUTY: "court order, CQC, police with lawful request"); `careflow-api/src/service-user-privacy/service-user-privacy.service.ts:110-162` (shown on the person's Privacy tab); `careflow-api/src/cqc-notifications/cqc-notifications.service.ts:620-653`, `:743-780` (submission: no write to the sharing record); `careflow-api/src/cqc-evidence-pack/cqc-evidence-pack.service.ts:271-291` (pack export: audit counts only, no per-person record)
- **Current behaviour:**
  - The platform has a proper per-person record of information shared without consent (`ServiceUserSharingException`), with a `LEGAL_DUTY` reason that names CQC.
  - Submitting a CQC notification about a named service user is exactly that kind of disclosure. So is exporting an evidence pack whose attachments or free text identify people. Neither writes anything to it.
  - The only trace of a submission is the notification row. The only trace of a pack is an audit row with counts and filters (QM-EVD-10). Neither is linked to the persons whose data was disclosed.
- **Root cause:** Disclosure accounting was built as a manual entry form in the person record. It is not a service that disclosing workflows call. The Quality module does not model "who is the subject of this record" as structured data (free text in audits, attachments with no subject link, QM-GOV-23).
- **Why it matters:**
  - UK GDPR Article 15(1)(c) gives the person the right to know the recipients to whom their data has been disclosed. Article 5(2) and Article 30 require the controller to be able to show it.
  - Caldicott Principle 7 (the duty to share is as important as the duty to protect) is accompanied by recording what was shared and why.
  - A family member's SAR asking "was CQC told about my father's fall?" can only be answered by searching quality records by hand. Disclosures in packs cannot be answered at all.
- **Enterprise fix:**
  1. Generalise `ServiceUserSharingException` into a `DisclosureRecord` service usable for service users and employees (`subjectType`, `subjectId`, `recipient` enum + text, `legalBasis`, `article9Condition`, `whatShared`, `sourceType`/`sourceId`, `disclosedAt`, `disclosedById`, `method`).
  2. `CqcNotificationsService.submit` writes one `DisclosureRecord` per affected person (QM-NOT-07), in the submission transaction: recipient CQC, basis Regulation 16/18 legal duty, Article 9(2)(h)/(i) plus DPA 2018 Sch.1 condition, link to the frozen snapshot.
  3. The evidence pack job (QM-EVD-09/-10) writes a disclosure record per subject linked to included evidence, once evidence has structured subject links (QM-GOV-23 / QM-DPC-06). Where subjects are unknown, the pack record holds an explicit "may contain personal data of unidentified subjects" flag, and the export dialog requires acknowledgement.
  4. Show disclosures on the person's Privacy tab, include them in SAR output, and report them per branch for the DPO.
- **Acceptance criteria:**
  - [ ] Submitting a notification for a service user creates a disclosure record visible on that person's Privacy tab, with recipient CQC and a link to the snapshot.
  - [ ] A SAR export for the person lists the disclosure.
  - [ ] Exporting a pack containing evidence linked to a person creates a disclosure record for that person.
  - [ ] Disclosure records cannot be edited or deleted, only annotated.
- **Related:** QM-NOT-07, QM-NOT-14, QM-EVD-10, QM-GOV-23, QM-DPC-06
- **Verified:** code-read + traced through call path (submission and pack export paths do not touch the privacy service)

### QM-DPC-05 — Propagate source-record corrections and reclassification to derived quality copies (accuracy and rectification)
- **Severity:** Medium
- **Capability:** data integrity
- **Where:** `careflow-api/src/incidents/incidents.controller.ts:169-196` (`POST /incidents/:id/corrections` and `/clarifications`, "old values kept"); `careflow-api/src/incidents/incidents.service.ts:2203-2300` (`correctIncident`: no reference to CQC notifications or evidence); `careflow-api/src/cqc-notifications/cqc-notifications.service.ts:823-834` (summary and actionsTaken copied verbatim from the incident at creation); `careflow-api/src/cqc-evidence/cqc-evidence.service.ts:397-467` (evidence edited in place, no source link); QM-NOT-12 proposes confidentiality derived only "at create time and on link change"
- **Current behaviour:**
  - The incidents module has a well-designed correction workflow: corrections carry a reason and old values are kept.
  - When an incident is corrected (wrong person, wrong injury, wrong category) or its privacy level is raised, the CQC notification drafted from it keeps the old copied text, person and classification. Nothing tells its author.
  - Evidence that summarises or attaches a record has no link back to it (QM-EVD-02), so a correction to the source can never reach it.
  - Once a notification is submitted, there is no path to record that what was sent is now known to be inaccurate (QM-NOT-15 covers amendments generally, but not the trigger from a source correction).
- **Root cause:** Quality records copy data out of the system of record by value, with no subscription to changes in the source. The platform has no domain event for "record corrected / reclassified" (QM-GOV-25).
- **Why it matters:**
  - UK GDPR Article 5(1)(d) (accuracy) and Article 16 (rectification): a correction must reach every copy the controller holds, and Article 19 requires notifying recipients where possible.
  - An inaccurate notification left uncorrected at CQC is also a regulatory record problem.
  - A privacy-level increase that does not follow the copy re-opens the confidentiality exposure QM-NOT-12 was meant to close.
- **Enterprise fix:**
  1. Emit `IncidentCorrected`, `IncidentPrivacyChanged`, `SafeguardingCaseCorrected` and `ServiceUserIdentityCorrected` domain events (outbox, QM-GOV-25).
  2. A `DerivedCopyReconciler` in the Quality module, for each linked notification:
     - in draft: flags `sourceChangedAt`, shows a diff banner, and blocks "ready" until the author accepts or rejects the change;
     - submitted: creates a "source corrected after submission" task for the registered manager with an option to raise a CQC follow-up or amendment (QM-NOT-15), and records the outcome. This is also the Article 19 notification-to-recipient trail.
  3. Confidentiality on derived records is recomputed from the source on every privacy event (raise automatically, lower only manually).
  4. Evidence with a structured source link (QM-EVD-02) gets the same stale-source flag.
- **Acceptance criteria:**
  - [ ] Correcting an incident linked to a draft notification flags the notification and prevents "ready" until reviewed (e2e).
  - [ ] Correcting an incident linked to a submitted notification creates a follow-up task, and its resolution is recorded in the notification timeline.
  - [ ] Raising an incident to HIGHLY_CONFIDENTIAL immediately raises the linked notification's confidentiality.
- **Related:** QM-NOT-12, QM-NOT-15, QM-NOT-19, QM-EVD-02, QM-GOV-25
- **Verified:** code-read (correction path checked for references to quality modules: none)

### QM-DPC-06 — Govern images and files of people: consent check, metadata stripping, subject links and filename minimisation
- **Severity:** Medium
- **Capability:** security / regulatory
- **Where:** `careflow-api/src/cqc-evidence/cqc-evidence-upload.util.ts:17-37` (PNG/JPEG accepted), `:51-68` (buffer stored as received: no EXIF/XMP/GPS stripping; repo grep finds no `exif` or `sharp` use), `:84-88`; `careflow-api/prisma/schema.prisma:17864-17879` (`CqcEvidenceAttachment`: no subject, no consent reference, original `fileName` kept); `careflow-api/src/cqc-evidence-pack/cqc-evidence-pack.service.ts:183-188` (evidence title becomes the ZIP folder name), `:242-245` (original file name kept inside the ZIP); `careflow-api/src/service-user-privacy/service-user-privacy.util.ts:361` (a `PHOTOGRAPHY` consent topic exists but covers body maps and observations only)
- **Current behaviour:**
  - Evidence for "Caring" and "Responsive" is often photographs of activities, rooms or notice boards that show residents.
  - Uploads keep camera metadata. A phone photo taken in someone's home carries GPS coordinates of that address, the device and the time.
  - No step asks whether identifiable people appear, or checks the person's photography consent. Consent is held in the privacy module, scoped only to body maps and observations.
  - Original file names, which are often "Jane Smith fall 12-03.pdf", and evidence titles are carried into the ZIP folder and file names. File names show in email attachment previews and archive listings even when the content is never opened.
- **Root cause:** The upload pipeline treats files as opaque blobs checked only for type. There is no privacy-processing stage (metadata sanitisation, subject tagging, consent check), and photography consent was modelled for one clinical use rather than as a general purpose-scoped consent.
- **Why it matters:**
  - Images of identifiable residents are personal data and can reveal health (Article 9).
  - Using them as regulatory evidence is a new purpose that needs a basis and, where relied on, consent (Article 5(1)(b) purpose limitation, Article 6/9).
  - GPS metadata discloses a vulnerable person's home location to every pack recipient.
  - Names in file names defeat any redaction applied to content (QM-EVD-11).
- **Enterprise fix:**
  1. Add an upload processing stage (shared with QM-EVD-17's scanning pipeline) that strips EXIF/XMP/IPTC from images and document metadata (author, last-modified-by) from Office/PDF. Store the sanitised derivative as the served file, and keep the original quarantined only if policy requires.
  2. Extend the attachment model with `depictsIdentifiablePeople` (required for images), `subjects[]` (structured service-user and employee links) and `consentEvidence` (link to a `ServiceUserConsentChange` for topic `PHOTOGRAPHY_QUALITY_EVIDENCE`, or a recorded alternative basis).
  3. Add a `PHOTOGRAPHY_QUALITY_EVIDENCE` consent topic, or generalise photography consent by purpose.
  4. On upload, warn or block when a tagged subject has no valid consent or basis, and re-check at pack time (consent may have been withdrawn).
  5. Packs use generated neutral names (`E-0042-01.pdf`) and neutral folder names. The original name is shown in the PDF index only to internal readers.
  6. Feed the subject links into SAR (QM-GOV-23) and disclosure records (QM-DPC-04).
- **Acceptance criteria:**
  - [ ] An uploaded JPEG with GPS EXIF is served and packed without any location metadata (test with a fixture image).
  - [ ] Uploading an image requires the "identifiable people" answer. Tagging a person without photography-for-evidence consent shows a block or a recorded override reason.
  - [ ] ZIP entries contain no original file names or evidence titles.
  - [ ] Withdrawing consent removes or excludes the image from future packs and lists it as not included.
- **Related:** QM-EVD-11, QM-EVD-17, QM-GOV-23, QM-DPC-04
- **Verified:** code-read

### QM-DPC-07 — Bring Duty of Candour records into notifications, evidence and the pack
- **Severity:** Medium
- **Capability:** regulatory / insight
- **Where:** `careflow-api/prisma/schema.prisma:14059-14143` (`IncidentCandour`, `IncidentCandourAttempt`, Regulation 20), `:1076-1078` (candour overdue setting); `careflow-api/src/incidents/incident-candour.service.ts`, `careflow-api/src/incidents/incident-candour.util.ts`; no reference to candour in `careflow-api/src/cqc-notifications`, `cqc-evidence`, `cqc-evidence-pack`, `cqc-dashboard`, `cqc-mock-inspection`, `quality-audits`, `compliance-reports` (grep); `careflow-api/src/cqc-evidence-pack/cqc-evidence-pack-context.service.ts:50-56` (key data list: incidents, safeguarding, complaints, notifications, training: no candour)
- **Current behaviour:**
  - Duty of Candour is properly modelled per affected person on incidents: notification to the person, written follow-up, contact attempts, overdue flag.
  - The Quality module never reads it:
    - a Regulation 18 serious-injury notification does not show whether candour is due, done or overdue for the same person and event;
    - the "Safe" and "Well-led" statements and the pack's key data contain no candour compliance figure;
    - mock inspections cannot draw on it;
    - no audit template targets it (QM-AUD-01).
- **Root cause:** Candour was built inside incidents with no outbound contract (no evidence adapter, QM-EVD-01; no domain events, QM-GOV-25). The notification model has no concept of related statutory duties on the same event.
- **Why it matters:**
  - Regulation 20 compliance is a standard inspection line of enquiry and a CQC prosecutable offence (fixed penalty and prosecution are available).
  - Candour records are themselves personal records that need correct retention (see the addition to QM-GOV-23).
  - A registered manager preparing a notification is the right moment to be told "candour for this person is overdue". Without that, the product lets the two statutory duties drift apart.
  - An inspector who receives a pack with no candour evidence will ask for it separately.
- **Enterprise fix:**
  1. On notification detail and on the "ready" check, show the linked `IncidentCandour` status for each affected person. Warn when a notifiable safety incident (moderate harm or above) has candour not started or overdue.
  2. Add a candour evidence adapter (QM-EVD-01): per-period aggregate (incidents meeting the threshold, % candour completed in time, % with a written follow-up) as evidence on Safe and Well-led statements, with no names.
  3. Add a candour figure to pack key data, gated by `incidents.read` and the incident privacy rules already used in `cqc-evidence-pack-context.service.ts:182-194`.
  4. Add a Duty of Candour audit template to the library.
- **Acceptance criteria:**
  - [ ] A Regulation 18 injury notification linked to an incident with overdue candour shows a warning on detail and at "ready".
  - [ ] The evidence pack key data shows candour completion for the last 12 months without names.
  - [ ] Candour evidence appears automatically against the mapped statements.
- **Related:** QM-EVD-01, QM-NOT-09, QM-AUD-01, QM-GOV-25
- **Verified:** code-read (grep)

### QM-DPC-08 — Provide Article 30 records, DPIA support and transparency material for Quality-module processing
- **Severity:** Medium
- **Capability:** governance / regulatory
- **Where:** `careflow-api/docs/SECURITY_AND_HOSTING.md:14` (privacy notices mentioned only for surveys), `:19-24` (DSPT), `:91` (other records "follow the organisation's Records Management and Retention Policy"); no DPIA, processing register or data-flow artefact in either repository (grep for `DPIA`, `record of processing`, `ROPA`: only false positives in billing UI strings); data classification absent from all quality models (`careflow-api/prisma/schema.prisma:17803-17879`, `:18033-18039`, `:18250-18251`, `:18368-18415`)
- **Current behaviour:**
  - The Quality module processes special-category data about service users (health, safeguarding, deaths, DoLS) and staff (allegations, performance in mock-inspection concerns). It shares some of it with CQC and potentially commissioners.
  - The product gives the controller nothing to describe this processing:
    - no processing record entries (purpose, categories, recipients, retention, transfers);
    - no lawful basis / Article 9 condition mapping per record type (e.g. Article 6(1)(c) legal obligation plus Article 9(2)(h) and DPA 2018 Sch.1 para 2 for notifications);
    - no DPIA template or data-flow map;
    - no privacy-notice text for service users and staff covering quality and regulatory use.
  - Surveys have all of this (`SECURITY_AND_HOSTING.md:55-89`), which shows the pattern exists.
- **Root cause:** Data protection documentation is produced feature by feature. It is not generated from a field-level classification register maintained with the schema (proposed in QM-GOV-23).
- **Why it matters:**
  - UK GDPR Article 30 (records), Article 35 (DPIA: large-scale special-category processing about vulnerable people is a listed ICO high-risk trigger), Articles 13/14 (transparency).
  - DSPT for social care asks the provider to hold a processing record and to have completed DPIAs for systems processing care data. Without supplier input, every customer has to reverse-engineer CareFlow.
  - It is also the precondition for the retention and SAR work: you cannot set retention for categories you have not listed.
- **Enterprise fix:**
  1. Build the field classification register (QM-GOV-23) as code: every quality model and field tagged with data class, subject type, purpose, lawful basis, Article 9 condition, retention class and recipients. A test fails when a new field is untagged.
  2. Generate, from that register: an Article 30 extract per module; a data-flow map (sources → copies → recipients, including audit log, snapshots, PDFs, ZIPs, email); a pre-filled DPIA template for the Quality module covering the risks in QM-DPC-01/-02/-06, QM-EVD-11, QM-GOV-19; and privacy-notice paragraphs for service users and staff.
  3. Publish these in the admin help centre and in `SECURITY_AND_HOSTING.md`. Version them with releases.
  4. Add an in-product DPO view listing the register and flagging configuration choices that change risk (e.g. inspector grants, pack options).
- **Acceptance criteria:**
  - [ ] Every field in the quality schemas has a classification. CI fails on an unclassified new field.
  - [ ] A generated Article 30 extract and DPIA template for the Quality module are downloadable and match the schema.
  - [ ] Privacy-notice text covering regulatory notifications and evidence is available to customers.
- **Related:** QM-GOV-23, QM-EVD-11, QM-DPC-03
- **Verified:** code-read (grep) + doc-read

### QM-DPC-09 — Apply small-number suppression to person-level counts in packs and quality reports
- **Severity:** Low
- **Capability:** security
- **Where:** `careflow-api/src/cqc-evidence-pack/cqc-evidence-pack-context.service.ts:50-56` ("Counts only, no names"), `:226-260`, `:400-460` (counts for people supported, incidents, safeguarding, complaints, CQC notifications, training, per single branch); compare `careflow-api/src/cqc-evidence-pack/cqc-evidence-pack.service.ts:655` and `SECURITY_AND_HOSTING.md:60-61` (survey figures suppressed below 5)
- **Current behaviour:**
  - Survey figures are suppressed below 5 responses.
  - Pack key data, which can be scoped to a single small branch, prints exact counts of safeguarding cases, CQC notifications (deaths, abuse) and complaints over 12 months alongside the number of people supported. In a 6-person supported-living service, "CQC notifications: 1 (death)" next to locally known facts identifies the person.
  - Packs are designed to leave the organisation.
- **Root cause:** Disclosure control was implemented for survey analytics only, not as a shared statistical-disclosure policy applied to every aggregate that leaves the system.
- **Why it matters:** UK GDPR applies to data that can identify a person indirectly (Recital 26). It also undermines confidentiality toward commissioners or other non-CQC recipients of the pack. This is Low because the primary recipient (CQC) has statutory access to the underlying records anyway.
- **Enterprise fix:** Move the survey threshold logic into a shared `DisclosureControlService` (threshold and rounding configurable per recipient profile: INTERNAL / REGULATOR / COMMISSIONER / PUBLIC). Apply it to pack key data, CQC report exports and dashboard exports when the recipient profile is not INTERNAL. Print "fewer than 5" instead of the exact number, and record the profile on the pack record (QM-EVD-10).
- **Acceptance criteria:**
  - [ ] A pack with the COMMISSIONER profile for a branch with 2 safeguarding cases prints "fewer than 5".
  - [ ] The REGULATOR profile behaviour is configurable and recorded in the pack audit.
  - [ ] Survey and key-data suppression use the same service (unit test).
- **Related:** QM-EVD-11, QM-EVD-10, QM-GOV-23
- **Verified:** code-read

### QM-DPC-10 — Make the provider-facing security and hosting statement match what the Quality module actually does
- **Severity:** Low
- **Capability:** governance
- **Where:** `careflow-api/docs/SECURITY_AND_HOSTING.md:67` ("changes to records, exports and downloads are recorded"), `:91` ("Other records follow the organisation's Records Management and Retention Policy"); contradicted by `careflow-api/src/cqc-evidence/cqc-evidence.service.ts:520-531` (attachment download not logged, QM-GOV-20), the absence of any retention capability for quality records (QM-GOV-23), and `careflow-api/src/cqc-evidence/cqc-evidence-upload.util.ts:9-13` (claims files are outside the public route, QM-GOV-19)
- **Current behaviour:** The document customers will rely on for their DSPT and DPIA states that downloads are recorded and that records follow the customer's retention policy. For the Quality module, evidence downloads are not recorded, the product offers no way to apply a retention policy to quality records, and the public file mount contradicts the code comment.
- **Root cause:** Assurance statements are written by hand and not tied to tests or to the classification register.
- **Why it matters:** Customers would submit DSPT assertions and DPIAs on the basis of inaccurate supplier statements. That is a misrepresentation risk for CareFlow and a compliance risk for the customer.
- **Enterprise fix:** Generate the audit, retention and storage sections of the statement from the classification register and the control tests (QM-DPC-08). Each claim references an automated test id, CI fails if the test is missing or failing, and claims are scoped per module with known exceptions listed until fixed.
- **Acceptance criteria:**
  - [ ] Every control claim in the statement maps to a passing test.
  - [ ] The statement lists the Quality module's open exceptions until QM-GOV-19/-20/-23 close.
- **Related:** QM-GOV-19, QM-GOV-20, QM-GOV-23, QM-DPC-08
- **Verified:** code-read + doc-read

---

## Additions to existing items

- **QM-NOT-12** — The confidentiality fix proposed there is incomplete without QM-DPC-01. Every draft and update of the notification is copied in full into `AuditLog` (`cqc-notifications.service.ts:432-439`, `:550-558`), and that copy is readable by any `audit_logs.read` holder (Care Coordinator, CQC Inspector) with no branch or privacy filter (`audit-logs.service.ts:483-539`). Its acceptance criteria should include "no source-derived text reachable through `/audit-logs`". Confidentiality must also be recomputed on source privacy changes, not only at create or link time (QM-DPC-05).
- **QM-NOT-22** — Masking audit diffs for notification fields is necessary but not sufficient. The same pattern applies to evidence (`cqc-evidence.service.ts:390`, `:461-462`) and to any future quality model using `auditSnapshot`. The structural fix is the ledger-not-mirror contract in QM-DPC-01. Severity should rise from Medium to High because the copy is readable today by branch-scoped and external roles.
- **QM-EVD-08** — Wider scope: beyond mock data in the pack, the `CQC Inspector` role also holds `service_users.read`, `service_users.body_map.export` and `audit_logs.read` (`seed.ts:1241-1246`), so a regulator login can export injury photographs and read the platform audit log. The root fix is the grant-based external access model in QM-DPC-02 rather than per-section exclusions alone.
- **QM-EVD-11** — Add two leakage channels the item misses:
  - original file names and evidence titles are written into ZIP paths (`cqc-evidence-pack.service.ts:183-188`, `:242-245`), so redacting content does not hide names;
  - image metadata (GPS, device, time) is kept (`cqc-evidence-upload.util.ts:51-68`).
  Both are in QM-DPC-06.
- **QM-GOV-20** — Evidence of inconsistency: the platform already writes `DataAccessLog` in over 20 services (e.g. `employee-documents`, `medication-charts`, `service-user-calendar`, `compliance-reports`), so the Quality module is the outlier, not the platform. Also, reads of the audit log itself (which now holds special-category content) are not logged, so an insider reading notification narratives through the audit viewer leaves no trace.
- **QM-GOV-23** — Retention must reach every copy, not just the primary tables: `AuditLog.oldValues/newValues` (QM-DPC-01), `submittedSnapshot`, pack records (QM-EVD-10), and soft-deleted files on disk. The retention catalogue should carry the Records Management Code of Practice 2023 periods as configurable defaults with the customer's own schedule overriding them. Commonly applied periods are 8 years after the end of care for adult social care records, 10 years for incident and serious-incident records, 10 years after closure for complaints, and 5 years for audit records. These need confirming against the current online Code before they ship (my search did not return the Code's own table). Duty of Candour records (QM-DPC-07) and disclosure records (QM-DPC-04) also need retention classes. The SAR collector should include disclosure records, so the person learns their recipients (Art. 15(1)(c)).
- **QM-GOV-18** — The CQC May 2026 AI statement expects explainable, human-overseen AI. The DCB0129 hazard log (QM-DPC-03) is the natural place to record AI-specific hazards (hallucinated regulation references, mis-classified notifiability) before AI action suggestions ship in Quality.
- **QM-NOT-01 / QM-NOT-08 / QM-NOT-19 / QM-SCO-01 / QM-UX-06** — Each is a clinical-safety hazard (missed notification, silent truncation, safeguarding not routed, false-assurance rating, failure shown as healthy). Each should be entered in the hazard log with controls and tests (QM-DPC-03), so that fixing them is evidenced as risk reduction, not just bug closure.

## Out of scope / noticed elsewhere

- `careflow-api/src/audit-logs/audit-logs.controller.ts:37-45` and `audit-logs.service.ts:660-677` — `DELETE /audit-logs` deletes the whole audit log. It is guarded to non-production by `assertFinancialResetEnvironment`, but it is exposed as an API route under the Admin role's `audit_logs.delete` (`seed.ts:1405-1414`). Turning off or erasing the audit trail should not be an application endpoint even behind an environment flag.
- `careflow-api/prisma/seed.ts:1241-1246` — the `CQC Inspector` role can export body-map photographs (`service_users.body_map.export`), a high-sensitivity image export outside the Quality module.
- `careflow-api/src/temporary-inspectors/temporary-inspectors.controller.ts:266-290` — temporary-inspector creation, listing and deletion is not audited (no `logAudit` in the service).
- `careflow-admin/src/features/auth/audit.ts:11-20` — a client-side "audit" buffer of up to 400 events is kept in `localStorage` (`care-admin-audit`) and survives logout. It is not a real audit trail and should not be presented as one (`AccountPage.tsx:10`).
- `careflow-api/src/initial-assessments/initial-assessment-ai-fill.service.ts`, `referral-mailbox/referral-extraction.service.ts` — platform AI features process special-category data through an external model. They need their own DPIA and hazard-log entries under the CQC AI statement (see QM-GOV-18).
