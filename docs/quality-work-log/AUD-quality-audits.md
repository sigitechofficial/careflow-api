# CareFlow Quality module — AUD (quality audits) deep review

## Area overview

**Backend** (`careflow-api/src/quality-audits`, one Nest module `quality-audits.module.ts`, controller `quality-audits.controller.ts`, guarded by only two permissions `quality_audits.read` / `quality_audits.manage`, controller lines 43-46).

- **Data model** (`careflow-api/prisma/schema.prisma:18112-18322`, schema `quality`): `QualityAuditArea` (global list, seeded `isSystem` rows plus the organisation's own areas), `QualityAuditTemplate` (`sections` JSON `[{title, standards:[{id,text,hint?}]}]`, `frequency` free string, `keyQuestionCode`, `cqcStatementCodes[]`, `locationIds[]` for custom templates, `contentHash`, `retiredAt`), `QualityAuditSchedule` (template × branch-or-org, `frequency`, `earlyDays`/`lateDays`, `firstDueDate`, `stoppedAt`), `QualityAudit` (snapshot of `sections`, `status` DUE/IN_PROGRESS/COMPLETED/MISSED/CANCELLED, frozen `result` JSON, free-text `auditedItemValue`, `@@unique([scheduleId, dueDate])`), `QualityAuditAnswer` (enum `MET | NOT_MET`, `celebrate`, `note`), `QualityAuditAction` (title, detail, `assignedEmployeeId`, `dueAt`, `urgent`, `OPEN | DONE`).
- **Library**: `prisma/seed-data/audit-library/library.json` (8 areas, 6 sources) and **one** template file `AUD-001.json` (Infection prevention and control, 25 standards). Loaded and validated by `prisma/seed-lib/audit-library.ts` and upserted on every deploy by `prisma/seeds/audit-library.seed.ts` (content-hash skip, in-place overwrite, retire-when-removed). CQC statement codes are validated against the active framework at seed time (`audit-library.seed.ts:23-26`).
- **Templates** (`quality-audit-templates.service.ts`): list/get with branch visibility (`:165-174`), create/edit/retire custom `OWN-NNNN` templates (`:217-304`), add areas (`:106-160`). Library templates are read-only; the UI "Make a copy" pre-fills the wizard.
- **Schedules** (`quality-audit-schedules.service.ts`): CRUD-ish (create/update frequency, window, accountable; stop). There is **no job**: `sync()` (`:81-110`) marks overdue-past-window audits MISSED and creates each schedule's next DUE audit (backfilling up to 120 past MISSED ones, `:42`, `:127-163`). `sync()` is called at the start of every audits list, dashboard, reports and schedules list request (`quality-audits.service.ts:234,376,474`, `quality-audit-schedules.service.ts:210`) and after complete/cancel.
- **Conducting** (`quality-audits.service.ts`): `start` (ad hoc, `:551-604`), `begin` a DUE one (`:607-650`, re-snapshots the template), `answer` one standard (`:709-769`; first answer begins a DUE audit), `complete` (`:772-824`; all answered, a note for each NOT_MET, audited item filled, not before early window; freezes `result`), `cancel` (`:826-847`), actions create/update (`:857-943`). Score = MET / answered, bands 90/75 (`quality-audit-scoring.util.ts:38-79`, `quality-audit-schedule.util.ts:135-144`).
- **Insight**: `dashboard` (tab counts + 18-month timeline incl. projected schedule dates, `:371-466`), `reports` (levels, mean percent, due counts, mean by month, `:469-546`), per-row `previousPercent` (`:327-368`). Nothing leaves the module: no CQC evidence, no notifications, no central actions.
- **Frontend** (`careflow-admin/src/features/quality-audits`): routes `/governance/audits`, `/mine`, `/reports`, `/templates`, `/templates/new`, `/templates/$code/edit`, `/schedules`, `/$auditId` (`careflow-admin/src/router.tsx:2237-2293`). Pages: dashboard + My audits (`pages/AuditDashboardPage.tsx`), audit conduct page (`pages/AuditPage.tsx` + `components/StandardRow.tsx`, `AuditActionDialog.tsx`), templates list + 3-step wizard, schedules list (inline frequency/accountable edit, stop), reports (recharts). The sidebar still shows **Audits as a "planned" item pointing to `/in-progress`** (`src/components/layout/Sidebar.tsx:750`); the pages are reachable only by URL or global search (`src/features/search/catalog.generated.ts:337-370`).
- **Tests**: pure-function specs (scoring, schedule dates, library validation) and one mocked-Prisma service spec (`quality-audits.service.spec.ts`, 863 lines); one RTL suite (`QualityAudits.test.tsx`).

---

### QM-AUD-01 — Build out the audit library to cover what UK domiciliary and residential providers actually audit
- **Severity:** High
- **Capability:** core / regulatory
- **Where:** `careflow-api/prisma/seed-data/audit-library/library.json:39-88`, `careflow-api/prisma/seed-data/audit-library/AUD-001.json:1-178`, `careflow-api/src/quality-audits/audit-library.spec.ts:25-47`, `careflow-admin/src/components/layout/Sidebar.tsx:432`
- **Current behaviour:** The library defines 8 areas (Care quality, Daily checks, Dementia, Infection prevention, Leadership, Operational, Safety alerts, Risk and safety) but ships exactly one template, AUD-001 Infection prevention and control (7 sections, 25 standards). 7 of 8 areas have zero templates, so the area picker in the Conduct/Schedule dialogs and the templates page show empty groups. The spec even asserts the library "starts with" AUD-001 (`audit-library.spec.ts:25`). Not present: medicines management / MAR (monthly MAR & stock audit is listed as a separate *planned* item in the medication nav, `Sidebar.tsx:432`), controlled drugs, care plan & risk assessment file audit, daily notes quality, falls, nutrition & hydration (MUST), pressure care / skin integrity (Waterlow/PURPOSE-T), safeguarding, MCA/DoLS & consent, recruitment / personnel file (Schedule 3 checks, DBS, right to work), training & supervision matrix, health & safety, fire safety (drills day/night, PEEPs), environment / premises / water (Legionella), kitchen & food safety, equipment (LOLER/PUWER hoists & slings), dementia care, end of life care, call monitoring / late & missed visits, spot checks / direct observations of practice (moving & handling, medication), complaints, accidents & incidents, information governance (DSPT), registered manager monthly governance audit, oral care, continence/catheter care, bed rails. The wording of AUD-001 is domiciliary only ("in people's homes", "Check two or three homes during visits", `AUD-001.json:44,107`); the `library.json` note says "audit templates for home care" (`:3`). There is no notion of service type, so residential/nursing providers get nothing tailored.
- **Root cause:** The library was seeded as a format proof (file format + validator + seeder) rather than as a content product; the model has no `serviceTypes` dimension, so content cannot be targeted.
- **Why it matters:** An enterprise buyer evaluates an audit module by its library (the benchmark ships folders per service type and regulator — `reference/care-compliance-in-10/README.md:609,624`). With one template, every provider must author all their audits from scratch, which is the main reason they buy a compliance product. Registered managers cannot evidence Regulation 17 "systems to assess, monitor and improve" across medicines, falls, pressure care etc.
- **Enterprise fix:** (1) Add `serviceTypes String[]` (DOMICILIARY, RESIDENTIAL, NURSING, SUPPORTED_LIVING, EXTRA_CARE) and `regulator` (CQC, CIW, CI-Scotland, RQIA) to the template file schema and `QualityAuditTemplate`; validate in `validateAuditLibrary`; filter the library by the organisation's registered service types (from locations). (2) Author a full library (≈40-60 templates) with a clinical content owner: one file per audit above, each with CQC statement mapping, sources, the new question types/N/A/criticality from QM-AUD-02/03, and sample-based structure (e.g. "10 MAR charts") where the audit is per-record. (3) Separate variants where practice differs (e.g. Medicines – domiciliary vs residential; Fire – residential day/night drills). (4) Add a content-review process: `researchedOn` + `reviewDueOn` per template, a CI check that fails when a template's review date has passed, and a changelog surfaced in the UI (ties to QM-AUD-05). (5) Spec asserting minimum coverage per area and per service type.
- **Acceptance criteria:**
  - [ ] Every seeded area has at least one active template for each supported service type.
  - [ ] Library includes, at minimum, medicines/MAR, controlled drugs, care plan file, IPC, falls, nutrition & hydration, pressure care, safeguarding, MCA/DoLS, recruitment file, training/supervision, H&S, fire, environment/premises, equipment, dementia, end of life, call monitoring, spot check/observation, complaints, incidents, information governance and RM monthly governance.
  - [ ] A residential-only organisation does not see domiciliary-worded templates, and vice versa.
  - [ ] Validator rejects a template without `serviceTypes`, CQC statements or a review date.
- **Related:** QM-AUD-02, QM-AUD-03, QM-AUD-06, EVD
- **Verified:** code-read (directory listing shows only `library.json` and `AUD-001.json`)

### QM-AUD-02 — Add a real "Not applicable" answer and stop scoring non-applicable standards as Met
- **Severity:** High
- **Capability:** data integrity / regulatory
- **Where:** `careflow-api/prisma/schema.prisma:18169-18174`, `careflow-api/src/quality-audits/quality-audit-scoring.util.ts:8,42-79`, `careflow-api/prisma/seed-data/audit-library/AUD-001.json:157`, `careflow-admin/src/features/quality-audits/components/StandardRow.tsx:10-13`
- **Current behaviour:** `QualityAuditAnswerValue` has only `MET` and `NOT_MET`. `complete()` requires every standard answered (`quality-audits.service.ts:787-790`). The library itself tells auditors to work around this: AUD-001 `ipc-sharps` hint says "Mark as met if no one supported uses sharps" (`AUD-001.json:157`). Every non-applicable standard therefore counts as compliant in `auditResult` and in the frozen percent.
- **Root cause:** The answer model was designed as a binary checklist with no applicability concept, so "does not apply" has to be encoded as a pass.
- **Why it matters:** Compliance percentages are inflated by things that were not checked; a branch with no sharps, catheters or PEGs looks better than one that has them and was audited. That number feeds the compliance level, reports and (should feed) CQC evidence — a wrong regulatory picture and a misleading internal assurance signal.
- **Enterprise fix:** Extend the answer enum to `MET | NOT_MET | NOT_APPLICABLE` (migration), with a mandatory reason note for N/A; per-standard `allowNotApplicable` flag on the template standard so N/A cannot be chosen where the standard always applies; scoring excludes N/A from the denominator and reports the N/A count; section/overall `total` vs `applicable` exposed; remove the library hint and set `allowNotApplicable` on the relevant standards; UI third button and N/A styling.
- **Acceptance criteria:**
  - [ ] An audit with 10 standards, 8 MET, 1 NOT_MET, 1 N/A scores 88.9%, not 90%.
  - [ ] N/A without a note blocks completion; N/A on a standard with `allowNotApplicable=false` is rejected (400).
  - [ ] Library validator fails if a hint instructs marking a non-applicable item as met.
- **Related:** QM-AUD-03, QM-AUD-21
- **Verified:** code-read

### QM-AUD-03 — Replace the Met/Not-met-only standard with a typed question model (question types, weighting, critical standards, samples)
- **Severity:** High
- **Capability:** configuration / core
- **Where:** `careflow-api/prisma/schema.prisma:18208-18210`, `careflow-api/src/quality-audits/quality-audit-scoring.util.ts:6-7,38-39`, `careflow-api/src/quality-audits/dto/quality-audits.dto.ts:368-406`, `careflow-admin/src/features/quality-audits/pages/AuditTemplateWizardPage.tsx:20-25`
- **Current behaviour:** A standard is `{ id, text, hint? }` only. Every standard weighs the same; there is no question type (yes/no only, no numeric e.g. fridge temperature, no date, no multiple choice, no count "x of 10 MAR charts correct"), no "critical" standard that fails the audit when not met (e.g. controlled-drug balance discrepancy), no per-option compliant/non-compliant scoring, no conditional/sub-questions, no "comment required", no suggested action. Bands are hard-coded constants 90/75 (`quality-audit-schedule.util.ts:135`) and cannot be configured per template or organisation.
- **Root cause:** `sections` is a schemaless JSON blob typed in TS as a fixed 3-field shape; scoring is a single ratio function. There is no question-definition entity.
- **Why it matters:** Real audits (MAR, care plan sampling, fire log, temperature checks, call monitoring) cannot be modelled. One missed critical item and 40 trivial ones produce 97.6% "Compliant". The benchmark builder offers question types, risk %, per-option scoring and suggested actions (`reference/.../README.md:627-628`). Fails enterprise evaluation.
- **Enterprise fix:** Define a versioned question schema (Zod/class-validator shared by seed validator and API): `type` (YES_NO, YES_NO_NA, SINGLE_CHOICE, MULTI_CHOICE, NUMBER with range, DATE, TEXT, SAMPLE_COUNT), `options[] {value,label,outcome: COMPLIANT|NON_COMPLIANT|NEUTRAL, suggestedAction?}`, `weight`, `critical`, `required`, `commentRequiredOn`, `evidenceRequired` (QM-AUD-04), `showIf` conditions. Store answers as `value Json` + derived `outcome`. Scoring strategy per template (`SIMPLE_RATIO | WEIGHTED | CRITICAL_FAILS`) with configurable bands at organisation level (settings table) and optional override per template. Update wizard to edit types/options/weights; migrate existing standards to YES_NO_NA with weight 1.
- **Acceptance criteria:**
  - [ ] A template can contain a number question with min/max where out-of-range is non-compliant.
  - [ ] A critical standard answered non-compliant forces level NOT_COMPLIANT regardless of percent.
  - [ ] Weighted score matches a hand-calculated fixture; bands come from settings, not constants.
  - [ ] Existing audits keep their frozen results after migration.
- **Related:** QM-AUD-02, QM-AUD-05, QM-AUD-15
- **Verified:** code-read

### QM-AUD-04 — Allow evidence (photos, files, record links) on answers and on action completion
- **Severity:** High
- **Capability:** core / regulatory
- **Where:** `careflow-api/prisma/schema.prisma:18280-18300` (answer has only `note`), `careflow-api/prisma/schema.prisma:18302-18322` (action has no evidence), `careflow-admin/src/features/quality-audits/components/StandardRow.tsx:115-148`
- **Current behaviour:** An answer stores a text note (max 2000, `dto/quality-audits.dto.ts:245-248`) only. No photo, document, or link to the record checked (care plan, MAR chart, staff file). Actions are marked DONE by a checkbox with no evidence or completion note (`AuditPage.tsx:257-269`, `quality-audits.service.ts:922-926`). The CQC evidence module already has an attachment model (`CqcEvidenceAttachment`, `schema.prisma:17864`) but audits do not use it.
- **Root cause:** Answers and actions were modelled as scalar rows without an attachment relation or record-reference concept.
- **Why it matters:** Inspectors ask "show me": a ticked standard with no evidence is weak assurance; environment, equipment and IPC audits rely on photos; closing an action without evidence cannot demonstrate improvement (Reg 17).
- **Enterprise fix:** Add `QualityAuditEvidence` (id, auditId, answerId?, actionId?, kind FILE|PHOTO|RECORD_LINK, storage path via the existing upload service with AV scan, `recordType`/`recordId` for links, uploadedBy/at); per-standard `evidenceRequired` flag enforced on completion; action closure requires a completion note and optionally evidence; secure download endpoint with branch scope; camera capture on mobile web; evidence count in detail and report.
- **Acceptance criteria:**
  - [ ] A photo can be attached to a standard's answer and downloaded only by users who can see the audit.
  - [ ] Completing an audit with an `evidenceRequired` standard lacking evidence returns 400.
  - [ ] Marking an action DONE requires a completion note; evidence is listed on the action.
- **Related:** QM-AUD-16, EVD
- **Verified:** code-read

### QM-AUD-05 — Version templates and pin every audit to the version it was carried out against
- **Severity:** High
- **Capability:** data integrity / governance
- **Where:** `careflow-api/prisma/schema.prisma:18210,18216,18233-18234`, `careflow-api/src/quality-audits/quality-audit-templates.service.ts:231,253-278`, `careflow-api/prisma/seeds/audit-library.seed.ts:61-101`, `careflow-api/src/quality-audits/quality-audits.service.ts:636-649,1001-1005`, `careflow-api/src/quality-audits/quality-audit-schedules.service.ts:135`
- **Current behaviour:** Templates are edited in place: custom `updateTemplate` overwrites `sections` (`templates.service.ts:265-268`); the library seeder overwrites library templates in place whenever the file hash changes (`audit-library.seed.ts:90-95`); custom templates store `contentHash: ''` (`templates.service.ts:231`). An audit stores a copy of `sections` but no version number or hash. DUE audits are created with the template's sections at creation (`schedules.service.ts:135`) but `beginRow` silently replaces them with the template's current sections (`quality-audits.service.ts:643`) and the DUE detail displays the live template (`:1001-1005`). Standard ids are kept "when its text is edited" (`schema.prisma:18209`), so a standard whose meaning is rewritten keeps the same id. Retiring a library template happens silently on deploy (`audit-library.seed.ts:104-111`).
- **Root cause:** No `QualityAuditTemplateVersion` entity; the template row is both the definition and its history.
- **Why it matters:** Trends and "previous result" (`quality-audits.service.ts:327-368`) compare scores across different question sets without saying so; a deploy can change the library mid-quarter with no notice to the organisation; there is no way to show an inspector which wording an audit used except by reading its JSON snapshot; per-standard trend analysis (QM-AUD-21) is unsafe when ids survive meaning changes.
- **Enterprise fix:** Introduce `QualityAuditTemplateVersion` (templateId, version int, sections/questions, scoring config, cqc mapping, contentHash, publishedAt/By, changeNote, status DRAFT|PUBLISHED|SUPERSEDED). Template edits create a draft; publishing creates a new version. `QualityAudit.templateVersionId` (FK) replaces the free JSON snapshot as the source of truth (keep snapshot for immutability if desired). Policy for in-flight audits: DUE audits move to the new version at publish (explicit, logged); IN_PROGRESS keep theirs. Library seeding creates new versions instead of overwriting and raises an in-app "library updated" notice with the change note; organisations can adopt/decline library updates for their copies. Standard ids: new id required when meaning changes (validator: text diff above threshold or explicit `supersedes`). Reports group/annotate by version.
- **Acceptance criteria:**
  - [ ] Editing a template never changes the definition of an existing IN_PROGRESS or COMPLETED audit, and the audit page shows "Version n".
  - [ ] Seeding a changed library file creates version n+1 and an organisation-visible change note; previous version retained.
  - [ ] Trend/previous-result output indicates when the compared audits used different versions.
  - [ ] Migration back-fills version 1 for every template and links existing audits.
- **Related:** QM-AUD-21, QM-AUD-27, QM-AUD-28
- **Verified:** code-read + traced through call path

### QM-AUD-06 — Make the CQC quality-statement mapping real: editable, displayed, and feeding CQC evidence automatically
- **Severity:** High
- **Capability:** regulatory / insight
- **Where:** `careflow-api/prisma/schema.prisma:18193,18212`, `careflow-api/src/quality-audits/quality-audit-templates.service.ts:306-343,389`, `careflow-api/prisma/schema.prisma:17687-17698,17803-17847`, `careflow-admin/src/features/quality-audits/pages/AuditTemplateWizardPage.tsx:126-141`, `careflow-admin/src/features/cqc-evidence/components/EvidenceFormDialog.tsx:71`
- **Current behaviour:** Library templates carry `cqcStatementCodes` (AUD-001: `SAFE_IPC`, `WELL_LED_GOVERNANCE`) validated at seed time, but the codes are only echoed in the template summary (`templates.service.ts:389`); a repo-wide search finds no other use (no consumer in `cqc-evidence`, `cqc-dashboard`, `cqc-mock-inspection`). The admin never renders them (the field exists only in `api.ts:44`). Custom templates cannot set them: `templateData` writes `keyQuestionCode` but no `cqcStatementCodes` (`templates.service.ts:339`) and the wizard sends neither key question nor statements (`AuditTemplateWizardPage.tsx:126-141`), so "Make a copy" of a library template silently drops its key question and CQC mapping. `CqcEvidenceSourceType.AUDIT` exists but is only used for *manually* entered evidence (`EvidenceFormDialog.tsx:71`); completing an audit creates no evidence. Mapping is at template level only, not per standard.
- **Root cause:** Audits were built as a standalone module; no integration contract with the evidence library, and the mapping is a denormalised string array not a relation to `CqcQualityStatement`.
- **Why it matters:** Audits are the richest "Processes" evidence for the CQC single assessment framework; today a provider must re-key each audit as manual evidence, the CQC dashboard under-reports coverage, and mock-inspection scoring cannot see audit outcomes — a wrong readiness picture.
- **Enterprise fix:** Replace `cqcStatementCodes String[]` with a join table `QualityAuditTemplateStatement` (templateVersionId, statementId FK) plus optional per-standard mapping; edit it in the wizard (statement picker grouped by key question) and carry it on copy; show statements on template preview and audit page. On `complete`, upsert a `CqcEvidence` row with `sourceType AUDIT`, `sourceId auditId`, `sourceKey "audit:<id>"`, `categoryCode PROCESSES`, `locationIds`, `periodStart/End`, `metrics` (percent, level, not-met count, open actions) and statements from the version; supersede the previous evidence for the same schedule/template+branch; on reopen (QM-AUD-14) mark evidence superseded. Expose per-statement audit results to the CQC dashboard and mock-inspection engine.
- **Acceptance criteria:**
  - [ ] Completing an audit creates/updates exactly one CqcEvidence row linked to the mapped statements and branch.
  - [ ] Copying a library template keeps its key question and statements; custom templates can edit them.
  - [ ] CQC dashboard "evidence by source" counts AUDIT evidence created by audits without manual entry.
- **Related:** EVD, SCO, QM-AUD-05
- **Verified:** code-read + traced through call path (grep for `cqcStatementCodes` / `SourceType.AUDIT` across both repos)

### QM-AUD-07 — Stop audits being cancelled to avoid a "missed" record; make cancellation a governed, reasoned, reportable event
- **Severity:** Critical
- **Capability:** data integrity / governance
- **Where:** `careflow-api/src/quality-audits/quality-audits.service.ts:826-847`, `careflow-api/src/quality-audits/quality-audits.controller.ts:322-331`, `careflow-api/src/quality-audits/quality-audit-schedules.service.ts:118-123`, `careflow-admin/src/features/quality-audits/pages/AuditPage.tsx:361-374`
- **Current behaviour:** Any user with `quality_audits.manage` (seeded for Admin and Manager, `prisma/seed.ts:810-811`) can cancel any DUE or IN_PROGRESS audit — including one already overdue in its late window — with no reason (no DTO body). The audit becomes CANCELLED; `sync` then sees the latest audit is not open and creates the next due date (`schedules.service.ts:118-123`). CANCELLED is excluded from every tab (`tabWhere`, `:97-117`), the timeline (`:403`), reports and compliance. The UI confirmation says only "The next one on its schedule will be made" (`AuditPage.tsx:364`). The audit log entry has no reason (`:841`).
- **Root cause:** The status machine treats cancellation as a neutral administrative action rather than a compliance-relevant outcome; there is no reason, approval or reporting of cancellations.
- **Why it matters:** A manager facing a missed audit can make it disappear the day before the window closes; the branch then shows no missed audits and the schedule continues. This produces a falsely clean audit record — the exact thing an inspector or provider's quality director relies on to judge governance. Regulatory exposure (Reg 17) and internal fraud risk.
- **Enterprise fix:** Require `CancelQualityAuditDto { reasonCode (DUPLICATE, SERVICE_CLOSED, NOT_APPLICABLE_THIS_PERIOD, RAISED_IN_ERROR, OTHER), reason text }`; store `cancelReasonCode`, `cancelReason`, `cancelledById`; forbid cancelling a scheduled audit once it is OVERDUE unless the user has a separate `quality_audits.cancel_overdue` permission (or require second-person approval through a `CANCEL_REQUESTED` state); count cancellations in dashboard/report ("cancelled" tab and in the schedule adherence metric, QM-AUD-08); show cancelled audits on the timeline; audit-log the reason; notify the accountable person's line manager.
- **Acceptance criteria:**
  - [ ] Cancelling without a reason returns 400.
  - [ ] A Manager without the elevated permission cannot cancel an OVERDUE scheduled audit (403).
  - [ ] Reports show cancelled counts by reason, branch and template; schedule adherence counts cancellations separately from completions.
- **Related:** QM-AUD-08, QM-AUD-18, GOV
- **Verified:** code-read + traced through call path
- **Lead check:** Confirmed in code: `quality-audits.service.ts` `cancel()` takes no reason and cancelled audits are excluded from lists (`:403`). Correction: the cancellation is written to the system audit log (`QUALITY_AUDIT_CANCELLED`), so it is traceable there, but it disappears from every quality view and report.

### QM-AUD-08 — Report schedule adherence and compliance together so missed audits cannot improve the numbers
- **Severity:** High
- **Capability:** insight / regulatory
- **Where:** `careflow-api/src/quality-audits/quality-audits.service.ts:469-546`, `careflow-api/src/quality-audits/quality-audits.service.ts:120-138`, `careflow-admin/src/features/quality-audits/pages/AuditReportsPage.tsx:149-158`
- **Current behaviour:** Reports compute compliance only from COMPLETED audits in the window; `overallPercent` is the unweighted mean of audit percents (`:500-513,537`) regardless of size (a 5-standard audit counts as much as a 60-standard one). MISSED audits are not in `levels`, `overallPercent` or `byMonth`; there is no completion/adherence rate. A branch that misses every audit shows "—" rather than a failure; a branch that completes one easy audit and misses ten shows 100% "Compliant".
- **Root cause:** Reporting was designed around audit outcomes only; there is no concept of planned vs delivered audits as a KPI.
- **Why it matters:** "Are we doing our audits?" is the first governance question (benchmark completion grid, `reference/.../README.md:138-139`). Presenting compliance without adherence produces a wrong assurance signal to the board and inspectors.
- **Enterprise fix:** Add an adherence metric: for a period, scheduled audits due = completed on time + completed late (QM-AUD-13) + missed + cancelled (by reason); expose `adherencePercent` overall, by branch, by template and by month. Change `overallPercent` to a weighted mean (by applicable standards) and also return median/min. Treat a branch with missed audits and no completions as "No assurance" level, not null. UI: adherence tile + completion grid (branch × month).
- **Acceptance criteria:**
  - [ ] Report for a period returns due, completed, late, missed, cancelled counts and adherence %, per branch and template.
  - [ ] A branch with 10 missed and 1 completed at 100% shows adherence 9% and is flagged.
  - [ ] Overall percent is weighted by applicable standards; unit test with mixed sizes.
- **Related:** QM-AUD-07, QM-AUD-21
- **Verified:** code-read

### QM-AUD-09 — Replace sync-on-GET with a scheduled, audited state-transition job
- **Severity:** High
- **Capability:** performance / data integrity
- **Where:** `careflow-api/src/quality-audits/quality-audit-schedules.service.ts:63-110,113-165,205-210,332-335,406-411`, `careflow-api/src/quality-audits/quality-audits.service.ts:234,376,474,819,842`, `careflow-api/src/jobs/job-catalogue.ts:61-264`
- **Current behaviour:** Every GET of the audits list, dashboard, reports and schedules runs `sync()`, which (a) loads all open past-due audits across all branches and updates them to MISSED, then (b) loads every active schedule organisation-wide and, per schedule, runs a `findFirst` and possibly a `create` (N+1, `:107-108,118`). Creating a schedule runs `sync()` and then `one()` which calls `list()` which runs `sync()` again and loads all schedules to find one (`:332-335,406-411`). A user with only `quality_audits.read` (Care Coordinator, `prisma/seed.ts:812`) triggers writes. MISSED transitions and system-created audits are not written to the audit log (`:95-100,131-148`, no `log` call). The dashboard page fires dashboard + list concurrently, so two syncs race per page load (unique key absorbs it). The platform already has a job framework (`src/jobs/job-catalogue.ts` with 19 jobs, `config/jobs.config.ts`) that audits do not use.
- **Root cause:** Time-based state transitions were made lazy to avoid writing a job, coupling read latency and correctness to request traffic.
- **Why it matters:** Read latency grows linearly with schedules (enterprise tenants: hundreds of branches × dozens of templates); state is only correct if someone opened a list page (QM-AUD-10 shows a concrete integrity hole); transitions are unattributable in the audit trail; GETs are not safe/idempotent which breaks caching and read replicas.
- **Enterprise fix:** Add `quality-audit-schedule` job to the job catalogue (hourly, plus at local midnight) that: marks MISSED (batch, with `missedAt`, audit-log entry by system actor), generates next DUE audits with a set-based query (one query for latest audit per schedule via `DISTINCT ON`/window function), and enqueues reminders (QM-AUD-11). Remove `sync()` from all read paths; keep a single `ensureOpenAudit(scheduleId)` call inside create/complete/cancel transactions for immediacy. Add an index on `QualityAudit(scheduleId, dueDate desc)`. Replace `one()` with a targeted `findUnique`.
- **Acceptance criteria:**
  - [ ] No GET endpoint in `quality-audits` performs a write (test with a Prisma spy).
  - [ ] Job marks audits MISSED within one hour of the window closing and writes an audit-log row per transition.
  - [ ] Schedule generation for 5,000 schedules issues a constant number of queries (benchmarked).
- **Related:** QM-AUD-10, QM-AUD-11, QM-AUD-26, GOV
- **Verified:** code-read + traced through call path

### QM-AUD-10 — Enforce the late window on answer/complete, independent of whether a list page has been loaded
- **Severity:** Medium
- **Capability:** data integrity
- **Where:** `careflow-api/src/quality-audits/quality-audits.service.ts:652-656,709-724,772-785`
- **Current behaviour:** `get`, `answer` and `complete` do not call `sync()`. `complete()` rejects only `timing.state === 'UPCOMING'` (`:782`); it does not reject `MISSED`. So an audit whose window closed yesterday, but which no list/dashboard request has yet marked MISSED, can still be answered and completed via the direct URL or an already-open audit page, and is then counted as a normal completion.
- **Root cause:** Status is derived lazily (QM-AUD-09) and the write guards check the stored status rather than the computed window.
- **Why it matters:** Whether an audit is "missed" or "completed" depends on page traffic, not on time — non-deterministic compliance records.
- **Enterprise fix:** Guard on computed timing in every write: if `auditTiming(...).state === 'MISSED'`, reject (or route to the late-completion path in QM-AUD-13). Combined with the job in QM-AUD-09 the stored status and the computed state converge; add a DB check via a service-level `assertWithinWindow`.
- **Acceptance criteria:**
  - [ ] Completing a scheduled audit after `dueDate + lateDays` returns 400 (or creates a "completed late" record per QM-AUD-13) even if `status` is still IN_PROGRESS.
  - [ ] Unit test with `now` past the window and no prior sync.
- **Related:** QM-AUD-09, QM-AUD-13
- **Verified:** code-read + traced through call path

### QM-AUD-11 — Add reminders and escalation for due, overdue and missed audits and overdue actions
- **Severity:** High
- **Capability:** workflow
- **Where:** `careflow-api/src/quality-audits/quality-audits.module.ts:10-20` (imports only Prisma and AuditLogs), `careflow-api/src/jobs/job-catalogue.ts:61-264` (no audit job), `careflow-api/src/notifications/notifications.module.ts:28-29`
- **Current behaviour:** Nothing notifies anyone. The accountable user only learns an audit is due by opening My audits; nobody is told when one goes overdue or missed; action assignees (employees) are never told about actions or due dates. Other modules have reminder jobs (care-plan-review, supervision, policy acknowledgement) but audits do not.
- **Root cause:** The module was built without an outbound-events contract; there is no notification integration or job.
- **Why it matters:** Missed audits are the most common governance failure; the product relies on users polling a page. Enterprise buyers expect configurable reminders and escalation to the registered manager / regional manager (benchmark email triggers, `reference/.../README.md:624,636`).
- **Enterprise fix:** Emit domain events (AuditDue, AuditWindowOpening, AuditOverdue, AuditMissed, AuditCompleted with NOT_COMPLIANT, ActionAssigned, ActionDueSoon, ActionOverdue) from the job in QM-AUD-09 and from services; a notification policy table (per organisation: event, lead time, recipients by role: accountable, auditor, branch RM, regional manager), delivered via `NotificationsService` (in-app, email, push) and listed in My tasks; escalation chain for missed audits/overdue urgent actions; idempotency key per (event, record, day).
- **Acceptance criteria:**
  - [ ] The accountable user receives an in-app + email reminder N days before the window opens and on the due date (N configurable).
  - [ ] A missed audit notifies the accountable user and the branch registered manager once.
  - [ ] An assigned action notifies the assignee and reminds before/at due date.
- **Related:** QM-AUD-09, QM-AUD-16, NOT, GOV
- **Verified:** code-read (grep: no Cron/job or NotificationsService reference in `src/quality-audits`)

### QM-AUD-12 — Model recurrence properly: daily/fortnightly/custom rules, re-anchoring, and full schedule lifecycle
- **Severity:** Medium
- **Capability:** configuration / workflow
- **Where:** `careflow-api/prisma/schema.prisma:18147-18148,18198-18199`, `careflow-api/src/quality-audits/quality-audit-schedule.util.ts:7-13,39-84`, `careflow-api/src/quality-audits/quality-audit-schedules.service.ts:304-310,339-382,385-404`, `careflow-api/src/quality-audits/dto/quality-audits.dto.ts:551-576`, `careflow-api/prisma/seed-data/audit-library/library.json:48-52`
- **Current behaviour:** Frequency is a free `String` restricted in code to WEEKLY/MONTHLY/QUARTERLY/BIANNUAL/ANNUAL. There is no DAILY or fortnightly although the library has a "Daily checks" area ("Short, frequent checks", `library.json:49-51`); no "first Monday of the month", no weekday, no business-day rules. Updating frequency keeps the original `firstDueDate` anchor and does not re-date the existing DUE audit (`:355,365-372` only copies window and accountable), so a MONTHLY→WEEKLY change leaves the next audit a month away. `firstDueDate`, location and template cannot be changed (DTO `:551-576`). A stopped schedule cannot be resumed, and only one active schedule per template+branch is allowed (`:304-310`), so "weekly night-shift and weekly day-shift" or "one care-file audit per service user per quarter" cannot be represented.
- **Root cause:** Recurrence is an enum of month-steps from a fixed anchor, not a recurrence rule; schedules have no lifecycle beyond stop.
- **Why it matters:** Daily/weekly checks (medication fridge, call monitoring, fire alarm tests) are a large share of real audits; managers must stop and recreate schedules (losing history continuity) for simple changes.
- **Enterprise fix:** Store an RFC 5545 RRULE (or a typed equivalent: `freq`, `interval`, `byWeekday`, `byMonthDay`, `bySetPos`) as a Prisma enum + columns; DAILY and interval support; `rescheduleFrom(date)` operation that re-anchors and re-dates the open DUE audit (logged); allow editing location/template via "replace schedule" that links `previousScheduleId`; resume/pause with reason; allow multiple schedules per template+branch with a `label`; per-subject schedules (per service user / per employee rotation) generated from cohorts (ties to QM-AUD-20).
- **Acceptance criteria:**
  - [ ] A DAILY and an every-2-weeks schedule generate correct due dates (unit tests incl. DST and month ends).
  - [ ] Changing frequency re-dates the open DUE audit and logs old/new due dates.
  - [ ] A paused schedule can be resumed without creating backfilled MISSED audits for the paused period.
- **Related:** QM-AUD-11, QM-AUD-13, QM-AUD-20
- **Verified:** code-read

### QM-AUD-13 — Validate first due dates and stop fabricating historical MISSED audits on schedule creation
- **Severity:** Medium
- **Capability:** data integrity
- **Where:** `careflow-api/src/quality-audits/quality-audit-schedules.service.ts:41-42,124-163,318`, `careflow-api/src/quality-audits/dto/quality-audits.dto.ts:538-540`, `careflow-admin/src/features/quality-audits/components/ScheduleAuditDialog.tsx:153`
- **Current behaviour:** `firstDueDate` is any YYYY-MM-DD (DTO `:538-540`; date input has no min, `ScheduleAuditDialog.tsx:153`). `ensureOpenAudit` walks forward from it creating each past due date as MISSED until it reaches a non-past one, up to 120 audits (`:127-163`). A schedule created today with first due date a year ago immediately adds 52 MISSED weekly audits to the branch record. The spec treats this as intended ("records the months nobody did as missed", `quality-audits.service.spec.ts:423`).
- **Root cause:** Schedule creation does not distinguish "this schedule starts now" from "this schedule existed historically"; backfill is implicit.
- **Why it matters:** A typo or an honest "we started these in January" pollutes compliance history with missed audits that were never scheduled in the system, misleading reports and inspectors and requiring database fixes.
- **Enterprise fix:** Reject `firstDueDate` earlier than today − earlyDays unless an explicit `backfillMode` is chosen (NONE default; RECORD_AS_MISSED requires elevated permission and a reason; IMPORT_COMPLETED to load historical paper audits via import). Remove implicit backfill from the generator; with the job (QM-AUD-09) a gap during outages is handled by generating only the current period and flagging skipped periods for review rather than silently marking them missed.
- **Acceptance criteria:**
  - [ ] Creating a schedule with a past first due date and no backfill mode returns 400.
  - [ ] With backfill mode RECORD_AS_MISSED, the created audits carry the reason and creator in the audit log.
- **Related:** QM-AUD-09, QM-AUD-12
- **Verified:** code-read

### QM-AUD-14 — Add review/sign-off, reopen-with-reason and amendment history for completed audits
- **Severity:** High
- **Capability:** governance / workflow
- **Where:** `careflow-api/src/quality-audits/quality-audits.service.ts:772-824,175-199`, `careflow-api/prisma/schema.prisma:18112-18121,18230-18278`
- **Current behaviour:** `complete()` moves straight to COMPLETED and freezes the result; the auditor can be the accountable person (`start` sets both to the same user, `:575-576`). There is no reviewer, no manager sign-off, no "submitted / approved / returned" state, no e-signature or attestation, and no way to correct a completed audit (every write rejects COMPLETED, `:187-196`) — not even a typo in the summary. There is no reopen.
- **Root cause:** The status enum has no review states and no amendment model; immutability is implemented as "nothing can change" rather than "changes are versioned and approved".
- **Why it matters:** Self-certified audits are weak assurance; providers' quality frameworks require registered manager or quality lead validation (four-eyes), and correcting genuine errors must be possible with a trail. Benchmark lists sign-off as a governance capability (`reference/.../README.md:25,43`).
- **Enterprise fix:** Extend status: IN_PROGRESS → SUBMITTED → (APPROVED | RETURNED → IN_PROGRESS); template/organisation setting `requiresReview` and reviewer role; reviewer cannot be the auditor; reviewer comments per standard; attestation text + timestamp + user on submit and approve. Add `reopen(reason)` (elevated permission) that creates an `QualityAuditRevision` with the previous answers/result snapshot, returns the audit to IN_PROGRESS, and on re-completion records revision n; reports use the latest approved revision; evidence (QM-AUD-06) superseded accordingly.
- **Acceptance criteria:**
  - [ ] With review required, an auditor's submission is not counted in reports until approved by a different user.
  - [ ] Reopening requires a reason and preserves the previous result as revision 1, visible on the audit page.
  - [ ] Audit log shows submit, approve/return and reopen with actors.
- **Related:** QM-AUD-06, QM-AUD-18, GOV
- **Verified:** code-read

### QM-AUD-15 — Generate or require actions for non-compliant answers
- **Severity:** High
- **Capability:** workflow
- **Where:** `careflow-api/src/quality-audits/quality-audits.service.ts:772-824,857-895`, `careflow-admin/src/features/quality-audits/components/StandardRow.tsx:166-171`
- **Current behaviour:** A NOT_MET answer only requires a note. Completion succeeds with any number of NOT_MET standards and zero actions. Actions are entirely manual ("Create action" button per answered standard). Templates have no suggested action per standard. There is no "action plan" step before completion.
- **Root cause:** Answers and actions are unrelated rows; there is no rule linking a non-compliant outcome to remediation.
- **Why it matters:** An audit that finds failures and records no action is itself a Reg 17 failure ("act on findings"). The benchmark auto-suggests/creates actions from non-compliant answers (`reference/.../README.md:15,634`).
- **Enterprise fix:** Per standard/option `suggestedAction {title, detail, defaultDueDays, urgent}` in the template version (QM-AUD-03). On NOT_MET, pre-create a DRAFT action from the suggestion (or a generic one) linked to the answer; completion requires every non-compliant answer to have at least one action or an explicit "no action needed" justification; organisation setting for auto-create vs suggest; critical failures auto-create urgent actions and notify (QM-AUD-11).
- **Acceptance criteria:**
  - [ ] Completing an audit with a NOT_MET standard that has neither an action nor a justification returns 400.
  - [ ] A standard with a suggested action pre-fills the action dialog; with auto-create on, the action exists immediately.
- **Related:** QM-AUD-03, QM-AUD-16, GOV
- **Verified:** code-read

### QM-AUD-16 — Move audit actions onto the shared action plan with ownership, verification and tracking
- **Severity:** High
- **Capability:** workflow / governance
- **Where:** `careflow-api/prisma/schema.prisma:18176-18181,18302-18322`, `careflow-api/src/quality-audits/quality-audits.service.ts:201-208,851-943`, `careflow-admin/src/features/quality-audits/components/AuditActionDialog.tsx:42`, `careflow-admin/src/features/quality-audits/pages/AuditPage.tsx:238-293`
- **Current behaviour:** `QualityAuditAction` is a module-local table (one of many: `SupervisionAction`, `IncidentAction`, `SurveyAction`, `CqcMockInspectionAction`, `schema.prisma:2172,14276,15618,18060`). Status is OPEN/DONE only; the assignee is an *employee* (`assignedEmployeeId`) checked only for existence (`:201-208`) — not branch-scoped, and the picker lists any employee (`useEmployees({limit:50})`, `AuditActionDialog.tsx:42`); employees may have no login, so they cannot see or close it. No owner/overseer user, no category, no progress notes, no overdue state, no verification step, no completion evidence; actions cannot be edited or deleted in the UI (only a DONE checkbox, `AuditPage.tsx:257-269`; dialog is create-only). There is no page listing actions across audits ("my actions", overdue actions) — open actions are only visible inside each audit and as a count in the table. Anyone with manage can tick DONE.
- **Root cause:** Each quality module grew its own action table rather than a shared action plan entity with polymorphic origin.
- **Why it matters:** Managers cannot run one action plan across audits, incidents, complaints and inspections (benchmark core requirement, `reference/.../README.md:15,221-230`); overdue remedial work is invisible; closure without verification cannot evidence improvement.
- **Enterprise fix:** Adopt the shared action-plan entity (GOV) with `originType=QUALITY_AUDIT`, `originId`, `originItemId` (standard/answer); owner (user), assignee (user or employee with login), overseer, branch, category (CQC key question), priority, due, status (OPEN, IN_PROGRESS, DONE_PENDING_VERIFICATION, VERIFIED, CANCELLED), progress notes, completion evidence (QM-AUD-04), verification by overseer; assignee picker scoped to the audit's branch; migrate existing `QualityAuditAction` rows; audit page embeds the shared action component; cross-module "Action plan" and "My actions" pages with overdue filters; reminders (QM-AUD-11).
- **Acceptance criteria:**
  - [ ] Actions raised from audits appear in the organisation action plan with origin link back to the standard.
  - [ ] An assignee outside the audit's branch cannot be selected (API 400).
  - [ ] DONE requires a completion note; VERIFIED requires a different user with overseer rights.
  - [ ] Overdue audit actions are listed and counted on the audit dashboard.
- **Related:** QM-AUD-04, QM-AUD-11, QM-AUD-15, GOV
- **Verified:** code-read

### QM-AUD-17 — Stop branch-restricted users editing or retiring templates shared with other branches
- **Severity:** High
- **Capability:** security / governance
- **Where:** `careflow-api/src/quality-audits/quality-audit-templates.service.ts:165-174,207-215,253-278,281-304,306-320`
- **Current behaviour:** Visibility for branch users includes custom templates with no branches (org-wide) or with *any* overlapping branch (`hasSome`, `:165-174`). `updateTemplate` and `retireTemplate` only require visibility (`requireTemplate`, `:259,286`). `templateData` then forces a branch user to submit only their own branches (`:313-320`). Result: a branch manager at branch A can (a) open an org-wide template, save it, and it becomes restricted to branch A — disappearing for every other branch; (b) edit a template shared by A and B and is forced to drop B; (c) retire an org-wide or shared template (if no active schedules) for everyone. The library edit message suggests "Make your own copy" but the copy for a branch user is the same mechanism.
- **Root cause:** Template write authorisation reuses read visibility; there is no ownership (owning branch / org) and no rule that writes require authority over every branch the template serves.
- **Why it matters:** One branch can silently change or remove audits other branches rely on (cross-branch tampering); org quality leads lose control of standard tools. Fails enterprise permission review.
- **Enterprise fix:** Add `ownerScope` (ORGANISATION | BRANCHES) and `ownerLocationIds`; write/retire require that the user's scope covers all of the template's `locationIds` (or org-wide access when empty), else 403; a separate permission `quality_audits.templates.manage` for org templates; branch users can create branch-owned templates and "adopt" org templates but not edit them; tests for each case.
- **Acceptance criteria:**
  - [ ] A branch-restricted user receives 403 when updating or retiring an org-wide template or one shared with a branch outside their scope.
  - [ ] An org-wide user's edit of a shared template keeps its branch list unless explicitly changed.
- **Related:** QM-AUD-18, GOV
- **Verified:** code-read + traced through call path

### QM-AUD-18 — Split the single "manage" permission into role-appropriate capabilities and make reads side-effect free
- **Severity:** Medium
- **Capability:** security / governance
- **Where:** `careflow-api/src/quality-audits/quality-audits.controller.ts:43-46,88-364`, `careflow-api/prisma/seed.ts:658-659,810-812`, `careflow-admin/src/router.tsx:2237-2293`
- **Current behaviour:** Only `quality_audits.read` and `quality_audits.manage` exist. `manage` covers creating global areas, authoring/retiring templates, creating/stopping schedules, conducting audits, cancelling, completing, and closing actions. Seeds give it to Admin and Manager; Care Coordinator gets read only (`seed.ts:810-812`), so a senior carer doing a spot check cannot conduct an audit without also being able to edit the library and stop schedules. Read requests also perform writes (QM-AUD-09).
- **Root cause:** Coarse permission design copied from simpler modules.
- **Why it matters:** Least privilege is a standard enterprise and DSPT expectation; providers delegate audits to seniors/team leaders but reserve template and schedule governance to quality leads.
- **Enterprise fix:** Permissions: `quality_audits.read`, `.conduct` (start/answer/complete own assigned audits), `.review` (QM-AUD-14), `.schedule`, `.templates.manage`, `.areas.manage`, `.cancel`, `.cancel_overdue`, `.reopen`, `.actions.manage`; optional "assigned only" rule (auditor/accountable) for `.conduct`; seed role mapping; route guards and UI capability checks updated; permission catalogue documented.
- **Acceptance criteria:**
  - [ ] A user with `.conduct` only can answer/complete an audit assigned to them but gets 403 on template/schedule endpoints.
  - [ ] Template/area writes require `.templates.manage` / `.areas.manage`.
- **Related:** QM-AUD-07, QM-AUD-17, GOV
- **Verified:** code-read

### QM-AUD-19 — Enforce template branch restrictions and sensible audit dates when starting an audit
- **Severity:** Medium
- **Capability:** data integrity
- **Where:** `careflow-api/src/quality-audits/quality-audits.service.ts:551-586,669`, `careflow-api/src/quality-audits/dto/quality-audits.dto.ts:147-154,201-204`, `careflow-admin/src/features/quality-audits/components/ConductAuditDialog.tsx:59`
- **Current behaviour:** `schedules.create` refuses a custom template not used at the branch (`schedules.service.ts:290-297`), but `start()` does not: an org-wide user can start a branch-A-only template for branch C or the whole organisation; only the client hides it (`ConductAuditDialog.tsx:59`). `auditDate` accepts any date (future or years back) on start and can be changed while open (`:566,669`); nothing records that an audit was entered retrospectively.
- **Root cause:** Validation lives in the UI/one path only; there is no "entered late / retrospective" concept.
- **Why it matters:** Audits can appear for branches that don't use the tool, and backdated audits can fill gaps in the record without trace.
- **Enterprise fix:** Shared `assertTemplateUsableAt(template, locationId)` used by start, schedule and begin; `auditDate` must be ≤ today and ≥ today − configurable retro window; beyond the window require `retrospectiveReason` and flag `isRetrospective` shown on reports; audit-log date changes.
- **Acceptance criteria:**
  - [ ] Starting a branch-restricted template for another branch returns 400.
  - [ ] A future `auditDate` returns 400; a date older than the window without reason returns 400.
- **Related:** QM-AUD-13
- **Verified:** code-read

### QM-AUD-20 — Link the "audited item" to real records (service user, employee, room, visit) and support sampling
- **Severity:** Medium
- **Capability:** core / insight
- **Where:** `careflow-api/prisma/schema.prisma:18203,18250-18251`, `careflow-api/src/quality-audits/quality-audits.service.ts:577-580,683-689,795-796`, `careflow-admin/src/features/quality-audits/pages/AuditPage.tsx:150-169`
- **Current behaviour:** A template may set an `auditedItemLabel` (e.g. "Person supported"); each audit stores a free-text `auditedItemValue` (max 200). It is not linked to a service user, employee, location room or visit, cannot be validated, searched or reported per person, and puts identifiable data in free text. One audit = one item; there is no sample (e.g. "5 care files").
- **Root cause:** The subject of an audit was modelled as a label/value pair rather than a typed reference.
- **Why it matters:** Care-file, MAR and spot-check audits are per person; managers need "when was Jane's care plan last audited?" and "every carer observed twice a year" — impossible today. Free-text PII complicates subject access and erasure requests.
- **Enterprise fix:** Template `subjectType` (NONE, SERVICE_USER, EMPLOYEE, ROOM, VISIT, VEHICLE, OTHER) and `sampleSize`; `QualityAuditSubject` (auditId, subjectType, subjectId FK-validated and branch-scoped) with answers optionally per subject; pickers in the UI; per-subject history on service-user and employee profiles; schedule cohorts (every service user quarterly) generating per-subject audits (QM-AUD-12).
- **Acceptance criteria:**
  - [ ] A care-file audit references a service user ID from the audit's branch; the service-user profile lists its audits.
  - [ ] A spot-check schedule can rotate through all active carers of a branch.
- **Related:** QM-AUD-12, QM-AUD-21
- **Verified:** code-read

### QM-AUD-21 — Build proper audit insight: trends by template, branch and standard; non-compliant question analysis; exports and audit reports
- **Severity:** High
- **Capability:** insight
- **Where:** `careflow-api/src/quality-audits/quality-audits.service.ts:327-368,371-466,469-546`, `careflow-admin/src/features/quality-audits/pages/AuditReportsPage.tsx:29-191`, `careflow-admin/src/features/quality-audits/pages/AuditPage.tsx:100-393`
- **Current behaviour:** Insight is: tab counts, a timeline of counts, levels in a period, mean percent and mean by month. There is no breakdown by branch, region, template or area side-by-side; no trend per template over time; no "most failed standards" list (answers are never aggregated); no cross-branch comparison; trend is limited to one `previousPercent` per row. No export (CSV/XLSX), no printable/PDF audit report for an individual audit or for a period, no scheduled report. The level list says "all time" while the counts are for the period (`AuditReportsPage.tsx:103-106`), an acknowledged inconsistency.
- **Root cause:** Reporting reads only the frozen `result` JSON; there are no analytical projections of answers.
- **Why it matters:** Regional/quality managers need to see where non-compliance clusters (benchmark "Non Compliant Audit Responses" and completion grid, `reference/.../README.md:135-139`); inspectors ask for audit reports and action plans as documents.
- **Enterprise fix:** Reporting projections (materialised view or table refreshed on completion): `audit_answer_fact` (audit, version, standard, branch, area, template, month, outcome), `audit_fact`. Endpoints: trend by template×branch, branch league table, top non-compliant standards (last 30/90 days) with drill-down, adherence (QM-AUD-08). UI: branch × month grid, per-template trend chart, non-compliant questions panel; consistent period filter. Exports: CSV/XLSX of lists and facts; PDF audit report (header, scope, auditor, version, answers, notes, evidence thumbnails, actions, sign-off) generated server-side and archived; audit-log exports.
- **Acceptance criteria:**
  - [ ] Reports page shows compliance and adherence per branch and per template for the chosen period, with drill-down.
  - [ ] "Top non-compliant standards" lists standards with counts and links to the audits.
  - [ ] An individual completed audit can be downloaded as PDF; lists export to CSV; export events are audit-logged.
  - [ ] Period filter applies consistently to counts and lists.
- **Related:** QM-AUD-05, QM-AUD-08, EVD
- **Verified:** code-read

### QM-AUD-22 — Put Audits in the navigation and give the module its own sub-navigation
- **Severity:** High
- **Capability:** UX
- **Where:** `careflow-admin/src/components/layout/Sidebar.tsx:211-213,750`, `careflow-admin/src/router.tsx:2237-2293`, `careflow-admin/src/features/quality-audits/pages/AuditDashboardPage.tsx:74-97`, `careflow-admin/src/features/search/catalog.generated.ts:337-370`
- **Current behaviour:** The Governance sidebar entry "Audits" is a `planned(...)` item linking to `/in-progress` with "An audit library, custom audits and due dates for each location" (`Sidebar.tsx:750`), although the module is built and routed. The dashboard page offers only "Schedule audit" and "Conduct audit"; there is no link from any page to Templates, Schedules or Reports (only back-links via breadcrumbs from those pages). They are reachable by typing the URL or via global search (catalogue lists them).
- **Root cause:** Navigation was not updated when the feature shipped; the module lacks a shared layout/tab bar.
- **Why it matters:** Users (and evaluators) conclude audits are not available; templates, schedules and reports are effectively hidden features.
- **Enterprise fix:** Replace the planned item with real sidebar entries (Audits dashboard, My audits, Schedules, Templates/library, Reports, Action plan) gated by the new permissions (QM-AUD-18) with `navTestId`s; add a module layout with tabs across the audit pages; add a Sidebar test asserting no `planned` entry exists for a routed path; dashboard empty state links to the library.
- **Acceptance criteria:**
  - [ ] Sidebar shows the audit pages for users with `quality_audits.read`; none link to `/in-progress`.
  - [ ] Every audit page has tabs to the others.
  - [ ] Automated check fails if a `planned()` nav item duplicates a registered route.
- **Related:** UX
- **Verified:** code-read

### QM-AUD-23 — Make conducting audits work in the field: mobile/offline capture, reliable autosave and fast answering
- **Severity:** Medium
- **Capability:** UX / core
- **Where:** `careflow-admin/src/features/quality-audits/pages/AuditPage.tsx:77-94,330-347`, `careflow-admin/src/features/quality-audits/components/StandardRow.tsx:55-59,84`, `careflow-admin/src/features/quality-audits/hooks.ts:80-104`, `careflow-api/src/quality-audits/quality-audits.service.ts:765-768`
- **Current behaviour:** Audits are conducted only in the office admin web app; there is no carer/mobile app surface and no offline mode, yet the library instructs auditors to observe practice in people's homes (`AUD-001.json:13,63`). Notes, summary and audited item save only on blur (`StandardRow.tsx:55-59`, `AuditPage.tsx:82-89`); navigating away or closing the tab while typing loses text; `onComplete` waits for the last answer save but not for the summary save (`:90-94`). Every answer returns the whole audit detail and then invalidates all audit queries (`hooks.ts:80-89`), causing an extra full refetch per click; while any save is pending, every standard's buttons are disabled (`StandardRow.tsx:84`, `saving={answer.isPending}`).
- **Root cause:** Conducting was built as an online desktop form with per-field blur saves and a global cache invalidation strategy.
- **Why it matters:** Spot checks and environment audits happen on phones in homes with poor signal; lost notes and sluggish answering lead to paper audits typed up later (retrospective records, QM-AUD-19).
- **Enterprise fix:** Mobile-first conduct view (PWA or carer app module) with offline queue (IndexedDB) and conflict-safe sync (per-answer `clientUpdatedAt`, server last-write-wins with conflict surface); debounced autosave of drafts for notes/summary with "saved" indicator and `beforeunload` guard; complete flushes all pending saves; answer endpoint returns only the changed answer + result and updates the detail cache optimistically; scoped invalidation (detail only, list/dashboard on complete).
- **Acceptance criteria:**
  - [ ] An auditor can answer, note and photograph standards offline and sync later without loss.
  - [ ] Typing a note and navigating away within 1 s does not lose it.
  - [ ] Answering a standard performs one request and no full-detail refetch.
- **Related:** QM-AUD-04, UX
- **Verified:** code-read (mobile: inferred from absence of any audit code outside `careflow-api` / `careflow-admin` in the workspace)

### QM-AUD-24 — Let a started audit finish late (completed-late state) instead of discarding it as MISSED
- **Severity:** Medium
- **Capability:** workflow / data integrity
- **Where:** `careflow-api/src/quality-audits/quality-audit-schedules.service.ts:88-101`, `careflow-api/src/quality-audits/quality-audits.service.ts:187-196`, `careflow-admin/src/features/quality-audits/pages/AuditPage.tsx:190-195`
- **Current behaviour:** `sync` marks both DUE and IN_PROGRESS audits MISSED once the late window passes (`:88-101`). A half-answered audit becomes read-only ("This audit was missed"), its answers are excluded from all scoring, and the work cannot be finished. Ad hoc IN_PROGRESS audits (no due date) never expire and can stay open forever.
- **Root cause:** Timeliness and outcome are conflated in one status.
- **Why it matters:** Findings already recorded (including failures needing action) vanish from compliance figures; teams are incentivised to cancel (QM-AUD-07) rather than finish late; stale ad hoc drafts accumulate.
- **Enterprise fix:** Separate `timeliness` (ON_TIME, LATE, MISSED) from `status`; allow completion after the window with a mandatory lateness reason, recorded as COMPLETED + LATE (counts for compliance, counts against adherence); MISSED only when never completed by a hard cut-off (e.g. next due date); ad hoc audits get a configurable expiry with reminders.
- **Acceptance criteria:**
  - [ ] An in-progress audit past its window can be completed with a lateness reason and appears as "Completed late" in reports.
  - [ ] Ad hoc in-progress audits older than the configured expiry are flagged and notify the auditor.
- **Related:** QM-AUD-07, QM-AUD-08, QM-AUD-10
- **Verified:** code-read

### QM-AUD-25 — Complete the audit trail: system transitions, cascade cancellations, answer notes and actions as first-class records
- **Severity:** Medium
- **Capability:** governance
- **Where:** `careflow-api/src/quality-audits/quality-audit-schedules.service.ts:95-100,131-148,398-401`, `careflow-api/src/quality-audits/quality-audits.service.ts:757-764,883-890,931-938`
- **Current behaviour:** Logged: start, update, answer, complete, cancel, action create/update, template/area/schedule changes. Not logged: MISSED transitions and system-generated DUE/MISSED audits (`schedules.service.ts:95-100,131-148`); DUE audits cancelled by stopping a schedule (`:398-401`, only the schedule stop is logged); the answer log records only `{standardId, answer}` old/new, not note or celebrate changes (`quality-audits.service.ts:757-764`), so a note rewritten after the fact leaves no trace. Action changes are logged with `recordType 'QualityAudit'` and the audit id (`:883-890`), not the action id, which makes action history hard to query. No "viewed" or "exported" events.
- **Root cause:** Logging is ad hoc per service method; bulk `updateMany` paths bypass it; there is no system actor.
- **Why it matters:** The audit trail is the provider's evidence that records were not altered; gaps around missed audits and edited findings are exactly what is challenged at inspection or in disputes.
- **Enterprise fix:** Central `QualityAuditEventService` writing an append-only event per transition (including system actor for job-driven changes and per-audit rows for cascades); include note/celebrate diffs on answers; log actions with their own recordType/id and parent reference; log exports and report downloads; an audit history panel on the audit page.
- **Acceptance criteria:**
  - [ ] Every status change of every audit (including job/cascade) has an audit-log row with actor (user or SYSTEM).
  - [ ] Editing a note produces a log entry with old and new note.
  - [ ] Audit page shows the history timeline.
- **Related:** QM-AUD-09, GOV
- **Verified:** code-read

### QM-AUD-26 — Make completion, answering and code allocation transactional and concurrency-safe
- **Severity:** Low
- **Capability:** data integrity
- **Where:** `careflow-api/src/quality-audits/quality-audits.service.ts:772-805,709-756`, `careflow-api/src/quality-audits/quality-audit-templates.service.ts:346-368`
- **Current behaviour:** `complete()` reads the audit and answers, validates, then updates status in a separate statement with no status precondition or transaction (`:778-805`); an answer saved in between (another tab/user) is not reflected in the frozen `result`, and two concurrent completes both succeed and both log. `answer()` does upsert + audit update + log in separate statements. Custom template codes are derived from `count(isCustom)` + retry (`:349-354`), which collides and burns retries whenever counts and existing codes diverge (e.g. imported or manually created codes) and gives up after 50 attempts.
- **Root cause:** No transactional boundaries or optimistic concurrency (`version` column).
- **Why it matters:** Rare but real inconsistency between frozen score and stored answers in a record meant to be immutable evidence.
- **Enterprise fix:** Wrap complete in `prisma.$transaction` with `updateMany where {id, status: IN_PROGRESS, version}` and recompute result inside; add `version Int` to `QualityAudit` and require it on writes (409 on mismatch); allocate template codes from a sequence table (as `CqcNotificationNumberSequence`).
- **Acceptance criteria:**
  - [ ] Concurrent complete calls: exactly one succeeds, the other gets 409.
  - [ ] Frozen result always equals a recomputation from stored answers (integration test).
- **Related:** QM-AUD-05
- **Verified:** code-read

### QM-AUD-27 — Use UK local dates for due dates, windows and "today"
- **Severity:** Low
- **Capability:** data integrity
- **Where:** `careflow-api/src/quality-audits/quality-audit-schedule.util.ts:23-24`, `careflow-api/src/quality-audits/quality-audits.service.ts:235,566,641`, `careflow-admin/src/features/quality-audits/components/ScheduleAuditDialog.tsx:19`
- **Current behaviour:** "Today" is `new Date().toISOString().slice(0,10)` (UTC) on server and client. Between 00:00 and 01:00 BST the system thinks it is still yesterday: an audit begun then gets yesterday's `auditDate` (`:641`), windows close an hour late, and the schedule dialog defaults the first due date to yesterday.
- **Root cause:** Calendar-day logic uses UTC rather than the organisation's time zone.
- **Why it matters:** Small but visible date errors on legal records in summer months.
- **Enterprise fix:** Organisation time zone setting (default Europe/London); a shared `localToday(tz)` helper (Temporal/date-fns-tz) used in services, job and client; tests around BST transitions.
- **Acceptance criteria:**
  - [ ] At 00:30 BST on 1 July, `today` is 1 July on server and client (unit test with fixed clock).
- **Related:** QM-AUD-09
- **Verified:** code-read

### QM-AUD-28 — Surface retired library templates and the schedules they silently stop
- **Severity:** Medium
- **Capability:** workflow / data integrity
- **Where:** `careflow-api/prisma/seeds/audit-library.seed.ts:104-111`, `careflow-api/src/quality-audits/quality-audit-schedules.service.ts:103-106,175,222-233`, `careflow-api/src/quality-audits/quality-audit-templates.service.ts:207-215`
- **Current behaviour:** When a library template leaves the library, the seeder sets `retiredAt` (`:104-111`). `sync` and projections then ignore its schedules (`where template.retiredAt null`, `:104,175`), but the schedules list does not filter or flag them (`:222-233`), so they show as active with no next audit. `requireTemplate` excludes retired templates, so nothing referencing the code (copy, preview) works, and the organisation is never told.
- **Root cause:** Retirement is a seed-side flag with no lifecycle handling downstream (no migration path, no notice).
- **Why it matters:** Audits silently stop being generated for a branch — an invisible governance gap.
- **Enterprise fix:** Retirement through the versioning workflow (QM-AUD-05) with `replacedByTemplateId`; on retire, flag affected schedules (`status NEEDS_ATTENTION`), notify owners, offer one-click migration to the replacement; schedules list shows the state; job refuses to silently skip.
- **Acceptance criteria:**
  - [ ] After a library template is retired, its schedules show "Template retired — choose a replacement" and owners are notified.
  - [ ] Migrating a schedule to the replacement keeps its history link.
- **Related:** QM-AUD-05, QM-AUD-11
- **Verified:** code-read + traced through call path

### QM-AUD-29 — Fix the DUE-audit detail mixing the live template with the snapshot score
- **Severity:** Low
- **Capability:** data integrity / UX
- **Where:** `careflow-api/src/quality-audits/quality-audits.service.ts:971-983,1001-1005,1029`, `careflow-admin/src/features/quality-audits/pages/AuditPage.tsx:201-212`
- **Current behaviour:** For a DUE audit, `detail` builds `sections` from the live template (`:1001-1005`) but `result` from the audit's stored snapshot (`resultOf` → `sectionsOf(row)`, `:971-983`). The page indexes `result.sections[si]` against the displayed sections (`AuditPage.tsx:202`), so after a template edit the per-section counts and `total` can belong to different sections. Section React keys use the title (`:204`), which collide when two sections share a title.
- **Root cause:** Two sources of truth for an audit's definition (see QM-AUD-05).
- **Why it matters:** Confusing totals ("0 of 25" when the template now has 27) and potential rendering bugs.
- **Enterprise fix:** Resolved structurally by version pinning (QM-AUD-05): DUE audits reference the version that will be used; result and sections computed from the same version; stable section ids as keys.
- **Acceptance criteria:**
  - [ ] For any audit, `result.total` equals the number of standards in `sections` returned by the same response.
- **Related:** QM-AUD-05
- **Verified:** code-read

### QM-AUD-30 — Give audit areas a lifecycle and ownership
- **Severity:** Low
- **Capability:** configuration
- **Where:** `careflow-api/src/quality-audits/quality-audit-templates.service.ts:87-160`, `careflow-api/src/quality-audits/quality-audits.controller.ts:81-97`, `careflow-api/prisma/schema.prisma:18124-18141`
- **Current behaviour:** Areas are global; any `manage` user, including a branch-restricted manager, can create one visible to the whole organisation (`:106-160`). There is no endpoint to rename, describe, reorder or archive an area (`archivedAt` exists but is never set by the API). Seeding re-activates system areas unconditionally (`audit-library.seed.ts:37-43`).
- **Root cause:** Areas were added as a lookup without CRUD/governance.
- **Why it matters:** Area lists drift with duplicates/typos from different branches; empty seeded areas (QM-AUD-01) cannot be hidden.
- **Enterprise fix:** Area CRUD (rename, reorder, archive/restore) under `.areas.manage` (org-level only); archive blocked while active templates use it (or reassign); seeding respects an organisation's choice to hide a system area (`hiddenAt` per organisation).
- **Acceptance criteria:**
  - [ ] Branch-restricted users get 403 on area creation.
  - [ ] An archived area disappears from pickers but its templates remain reportable.
- **Related:** QM-AUD-18
- **Verified:** code-read

### QM-AUD-31 — Make "My audits" cover everything assigned to me, and add a "My actions" view
- **Severity:** Low
- **Capability:** UX / workflow
- **Where:** `careflow-admin/src/features/quality-audits/pages/AuditDashboardPage.tsx:50,76-79`, `careflow-api/src/quality-audits/quality-audits.service.ts:222-223`
- **Current behaviour:** My audits filters only `accountableUserId = me`. Audits where I am the auditor but not accountable (e.g. someone else's schedule I started, or audits where the auditor was changed via PATCH) do not appear. Actions assigned to me are not listed anywhere outside each audit.
- **Root cause:** Filter supports a single person field; actions have no personal view.
- **Why it matters:** Auditors lose track of audits they started; assignees cannot find their actions.
- **Enterprise fix:** `involvement` filter (ACCOUNTABLE | AUDITOR | REVIEWER | ANY) on the list API; My audits uses ANY with a role column; "My actions" from the shared action plan (QM-AUD-16); surface both in Home/My tasks.
- **Acceptance criteria:**
  - [ ] An audit where I am auditor only appears in My audits.
  - [ ] My actions lists open audit actions assigned to me, overdue first.
- **Related:** QM-AUD-16
- **Verified:** code-read

### QM-AUD-32 — Fix accessibility of the status tabs and timeline
- **Severity:** Low
- **Capability:** accessibility
- **Where:** `careflow-admin/src/features/quality-audits/pages/AuditDashboardPage.tsx:134-158`, `careflow-admin/src/features/quality-audits/pages/AuditReportsPage.tsx:80-102`, `careflow-admin/src/features/quality-audits/components/AuditTimeline.tsx:49-58`
- **Current behaviour:** Status and level filters use `role="tablist"`/`role="tab"` but have no `tabpanel`, `aria-controls`, roving tabindex or arrow-key handling. Timeline months are `<button>`s with `cursor-default` that do nothing when activated (tooltip only), announcing an interactive control with no action; they do not drill into the month's audits.
- **Root cause:** ARIA roles applied without the matching widget behaviour.
- **Why it matters:** WCAG 2.2 AA (4.1.2, 2.1.1) issues for screen-reader and keyboard users; public-sector buyers test this.
- **Enterprise fix:** Use the shared accessible Tabs (Radix) component or plain toggle buttons with `aria-pressed`; make timeline months real drill-down links (filter list to that month) or non-interactive list items with visible text; add axe checks to the test suite.
- **Acceptance criteria:**
  - [ ] axe reports no violations on the audit dashboard and reports pages.
  - [ ] Activating a timeline month filters the list to that month.
- **Related:** UX
- **Verified:** code-read

### QM-AUD-33 — Bound the "previous result" query and compute it set-based
- **Severity:** Low
- **Capability:** performance
- **Where:** `careflow-api/src/quality-audits/quality-audits.service.ts:327-368`
- **Current behaviour:** For each list page, `previousResults` loads every completed audit (all history, all columns listed) for each template+branch pair on the page, then scans in memory per row. For a weekly audit over several years across branches, this loads thousands of rows to render 20.
- **Root cause:** Lateral "previous row" lookup done in application code.
- **Why it matters:** List latency grows with history.
- **Enterprise fix:** Store `previousAuditId`/`previousPercent` on completion (denormalised, recomputed on reopen), or use a SQL window function (`LAG`) in a raw query restricted to the page's ids.
- **Acceptance criteria:**
  - [ ] Listing 20 audits issues a bounded query regardless of history size (test with 5,000 completed audits).
- **Related:** QM-AUD-09, QM-AUD-21
- **Verified:** code-read

### QM-AUD-34 — Cover the risky paths with tests (cancel, actions, template scope, windows, concurrency) and add integration tests
- **Severity:** Medium
- **Capability:** testing
- **Where:** `careflow-api/src/quality-audits/quality-audits.service.spec.ts:250-863`, `careflow-admin/src/features/quality-audits/QualityAudits.test.tsx:233-484`
- **Current behaviour:** Backend specs use a mocked Prisma and cover template create/validation, sync basics, schedule create/stop, start/begin, complete rules, action create, list/dashboard/reports. There are no tests for `cancel`, `update` (audit PATCH), `updateAction` (status transitions, completedAt), schedule `update` (frequency change/DUE re-dating), template `updateTemplate`/`retireTemplate` by branch users (QM-AUD-17), completion after the window without sync (QM-AUD-10), concurrent completion, or backfill limits. No integration tests against a real database (JSON path filters in `levelWhere`, `@@unique([scheduleId, dueDate])` race handling, `hasSome` visibility are only exercised by mocks). Frontend tests do not cover template edit/retire, schedule inline edits, cancel, or action completion.
- **Root cause:** Tests were written to the happy paths of the initial build.
- **Why it matters:** The defects in QM-AUD-07/10/17 would have been caught; regressions in scope and scoring are high-impact.
- **Enterprise fix:** Add unit specs for each listed path; add a Postgres-backed integration suite (testcontainers) for audits: visibility per scope, JSON-path level filters, unique-key races, job transitions; frontend tests for edit/retire/cancel/actions; contract tests for API DTOs shared with the admin types.
- **Acceptance criteria:**
  - [ ] Coverage for `quality-audits` services ≥ 90% lines with the listed scenarios present by name.
  - [ ] Integration suite runs in CI against Postgres and covers branch-scope visibility for audits, schedules and templates.
- **Related:** QM-AUD-07, QM-AUD-10, QM-AUD-17
- **Verified:** code-read (spec `describe`/`it` inventory)

## Out of scope / noticed elsewhere
- Medication nav lists "Monthly medication audits" as planned separately from Governance → Audits, risking two audit engines (`careflow-admin/src/components/layout/Sidebar.tsx:432`).
- Action tables are duplicated per module (`SupervisionAction`, `IncidentAction`, `SurveyAction`, `CqcMockInspectionAction`, `QualityAuditAction`) — shared action plan needed (`careflow-api/prisma/schema.prisma:2172,14276,15618,18060,18302`) — GOV.
- `CqcEvidenceSourceType.AUDIT` is only reachable through manual evidence entry (`careflow-admin/src/features/cqc-evidence/components/EvidenceFormDialog.tsx:71`) — EVD.
- Quality-audit UI imports shared primitives from other features (`InfoTip`, `useBranchOptions` from `cqc-mock-inspection`, `feedbackTextareaClass` from `complaints`) instead of `src/shared` (`careflow-admin/src/features/quality-audits/pages/AuditPage.tsx:13-14`, `pages/AuditTemplateWizardPage.tsx:11-13`) — UX code health.
- `careflow-api/dist/` build output is present in the working tree (`careflow-api/dist/src/quality-audits/*.d.ts`) — GOV/repo hygiene.
