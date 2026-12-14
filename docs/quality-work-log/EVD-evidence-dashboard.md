# QM-EVD — CQC evidence library, evidence packs, CQC dashboard & CQC reports

## Area overview

**Data model.** Evidence lives in the `quality` schema: `CqcEvidence` (`careflow-api/prisma/schema.prisma:17803-17848`) with a free `sourceType` enum (`:17687-17698`: SURVEY_RESULT, POLICY, AUDIT, INCIDENT_LEARNING, TRAINING, COMPLAINT, COMPLIMENT, MANUAL), an untyped `sourceId`, a `sourceKey` that only automatic (survey) evidence uses, one `categoryCode`, a period, `locationIds[]` (empty = whole organisation), status CURRENT/SUPERSEDED/ARCHIVED, `reviewDueAt`, JSON `metrics` and `actions` ("You said, we did"). It links many-to-many to `CqcQualityStatement` through `CqcEvidenceStatement` (`:17850-17862`). Files are `CqcEvidenceAttachment` rows (`:17864-17881`) that point to local disk under `uploads/cqc-evidence/<evidenceId>/` (`careflow-api/src/cqc-evidence/cqc-evidence-upload.util.ts:41-43,70-88`). The framework (key questions, 34 statements, 6 categories, scoring rules) is versioned in `CqcFrameworkVersion`, seeded from `prisma/seed-data/cqc-framework/saf-v1.json`. `CqcFrameworkService.active()` loads it on every call (`cqc-framework.service.ts:48-90`).

**Capture.** Only survey results are captured automatically. `CqcSurveyEvidenceService` (`cqc-survey-evidence.service.ts`) runs from the survey close hook (`:180-188`), from the survey distribution job every minute (`:197-263`, called from `src/surveys/survey-distribution.job.ts:85`) and from the manual "Add to CQC evidence" action (`:387-444`). It writes **one evidence row per quality statement** (`:569-641`), keyed `survey:<surveyId>:<statementId>`, and supersedes earlier periods of a repeating survey (`:685-704`). All other evidence is typed in by hand through `CqcEvidenceService.create` (`cqc-evidence.service.ts:352-395`). The module comment says the other sources "can feed it later" (`cqc-evidence.module.ts:10-14`).

**Read/write.** `CqcEvidenceController` (`cqc-evidence.controller.ts:47-181`) covers framework, overview (coverage per statement), list, CRUD, attachments and a basic PDF/CSV export. Permissions are `cqc_evidence.read/manage/export`. Branch scope comes from `visibleWhere` / `branchWhere` / `assertWritableBranches` (`cqc-evidence.service.ts:132-177`). There is no delete endpoint. Evidence is archived instead, and removing an attachment soft-deletes the row only (`:533-550`).

**Evidence pack.** `GET /cqc-evidence-pack` (`cqc-evidence-pack.controller.ts:17-44`) and `CqcEvidencePackService.download` (`cqc-evidence-pack.service.ts:118-300`) build the pack. It holds current evidence per statement, adopted published policies, the latest mock scores and open actions, service registration details, and 12-month "key data" counts (`cqc-evidence-pack-context.service.ts`). The output is a PDF (rendered twice for the contents page, `cqc-evidence-pack-pdf.util.ts:263-269`) or a ZIP holding the PDF, a CSV, attached files (300 MB cap, `cqc-evidence-pack.service.ts:47`), policy files and a README. Everything is built in memory inside the HTTP request. Exports write one `CQC_EVIDENCE_EXPORTED` audit row with counts only.

**Dashboard and reports.** `CqcDashboardService` (`cqc-dashboard.service.ts`) builds the dashboard from four sources: evidence coverage (from `overview`), mock inspections (latest ratings, a "what changed" comparison from `cqc-dashboard-comparison.util.ts`, actions), notifications, and an "attention" list. `reports()` (`:547-578`) returns monthly series. The frontend has `CqcDashboardPage.tsx`, `CqcReportsPage.tsx` (Print is its only output) and the evidence page `CqcEvidencePage.tsx`. A separate `/compliance` dashboard (`careflow-admin/src/features/compliance/pages/ComplianceDashboardPage.tsx`) works out a different "overall compliance" score in the browser from training, staff documents, policies, safeguarding, incidents, complaints and care records. It shares no code, metrics or signals with the CQC dashboard.

---

### QM-EVD-01 — Build a source-adapter pipeline so audits, incidents, complaints, compliments, training, supervisions, care plans, eMAR and policies become CQC evidence automatically
- **Severity:** High
- **Capability:** core
- **Where:** `careflow-api/src/cqc-evidence/cqc-evidence.module.ts:10-14`, `careflow-api/src/cqc-evidence/cqc-evidence.service.ts:103-107`, `careflow-api/prisma/schema.prisma:17686-17698`, `careflow-api/prisma/schema.prisma:17807-17811`, `careflow-api/src/quality-audits/quality-audits.service.ts:65`, `careflow-api/src/cqc-evidence-pack/cqc-evidence-pack-context.service.ts:259-470`
- **Current behaviour:** I searched `src/` and `prisma/` for writes to `cqcEvidence`. Outside the evidence module, the only writers are `survey-actions.service.ts:447` (updates the `actions` JSON on survey evidence) and the framework seed. No module creates evidence for a completed quality audit, closed incident with learning, resolved complaint, compliment, completed training, supervision, care plan review, eMAR audit or published policy. The enum has values for these sources, but they can only be picked by hand. Quality audit templates carry only `keyQuestionCode` (`quality-audits.service.ts:65`), not statement ids, so an audit cannot be mapped to a statement even in principle. The pack computes 12-month counts for incidents, complaints, training and supervisions (`cqc-evidence-pack-context.service.ts:259-470`), but only as a one-off key-data table. These counts never become statement-linked evidence, never count towards coverage and never show on the dashboard.
- **Root cause:** Capture was built as a survey-specific service (`CqcSurveyEvidenceService`), not as a general evidence-source contract. `CqcEvidence.sourceId` is an untyped UUID with no source registry. Source modules carry no mapping from their records to quality statements or evidence categories. Each future source would need another hand-built service with its own sweep, capture table (like `CqcSurveyCapture`) and supersede logic.
- **Why it matters:** CQC's single assessment framework expects evidence across six categories, and processes and outcomes evidence (audits, incident learning, training compliance, care plan reviews, medicines audits) is the bulk of it. Today a registered manager has to copy every audit and incident learning into the library by hand. If they don't, the dashboard reports gaps the organisation has actually closed, or real evidence is never shown to the inspector. Access Care Compliance pulls audits, actions, complaints and incidents into one governance view (`reference/care-compliance-in-10/README.md:14`), so an enterprise buyer will expect at least that.
- **Enterprise fix:**
  1. Add a `CqcEvidenceSource` registry: `sourceType`, owning module, default category, default statements, freshness window.
  2. Add an `EvidenceSourceAdapter` interface (`describe(recordId)`, `statementsFor(record)`, `metricsFor(record)`, `isEvidenceReady(record)`) and have each module implement it: QualityAudits, Incidents (learning outcome), Feedback (complaint outcome / compliment), Learning (mandatory-training compliance snapshot per period), Supervisions, CarePlanReviews, MedicationAudits/eMAR, Policies (published version).
  3. Publish domain events (`audit.completed`, `incident.learning_recorded`, `complaint.closed`, `policy.published`…) on an outbox table. A single `CqcEvidenceCaptureWorker` consumes them, with idempotency through `sourceKey = <type>:<recordId>:<statementId|*>`.
  4. Add a statement mapping (`statementCodes[]`, `categoryCode`) to quality audit templates, incident categories, training courses and policy documents. Manage it under Settings, with the library as the default.
  5. Generalise `CqcSurveyCapture` into a `CqcEvidenceCapture` table (sourceType, sourceId, outcome, attempts).
  6. Show "auto-captured from …" with a deep link back to the source record.
  7. Backfill job for historical records.
- **Acceptance criteria:**
  - [ ] Completing a quality audit whose template maps to statements creates or refreshes CURRENT evidence linked to those statements, with `sourceType=AUDIT` and `sourceId=<auditId>`, within one worker cycle.
  - [ ] Closing an incident with recorded learning, closing a complaint, logging a compliment and publishing a policy version each create evidence the same way. Re-processing the same event does not create duplicates.
  - [ ] A monthly mandatory-training compliance snapshot is captured per branch as TRAINING evidence with aggregated metrics only.
  - [ ] The evidence list links each automatic item to its source record.
  - [ ] An integration test per adapter covers create, refresh and supersede.
- **Related:** QM-EVD-02, QM-EVD-03, AUD, GOV
- **Verified:** code-read + traced through call path (searched every writer of `cqcEvidence`)

### QM-EVD-02 — Make manual evidence provenance a real link to the source record, not a free-text label that defaults to "Audit"
- **Severity:** Medium
- **Capability:** data integrity
- **Where:** `careflow-admin/src/features/cqc-evidence/components/EvidenceFormDialog.tsx:71`, `careflow-admin/src/features/cqc-evidence/components/EvidenceFormDialog.tsx:87`, `careflow-api/src/cqc-evidence/dto/cqc-evidence.dto.ts:24-33`, `careflow-api/src/cqc-evidence/dto/cqc-evidence.dto.ts:74-83`, `careflow-api/src/cqc-evidence/cqc-evidence.service.ts:364-383`, `careflow-api/src/cqc-evidence/cqc-evidence.service.ts:705-708`
- **Current behaviour:** The add-evidence form starts with `sourceType` set to `'AUDIT'` (`EvidenceFormDialog.tsx:71`). A manager who types a note without changing the dropdown saves it as an "Audit". The API accepts any manual source type with a free-text `sourceLabel` and no `sourceId` (`cqc-evidence.service.ts:368-369`; `sourceId` is never set in `create`). `serialize` returns a `source` link only for surveys (`:705-708`). Evidence labelled "Audit", "Complaint" or "Training" has no verifiable link to an audit, complaint or training record, and nothing checks that one exists.
- **Root cause:** Provenance is modelled as a label (`sourceType` + `sourceLabel`), not as a typed foreign reference. The form treats source type as a UI choice, not a fact.
- **Why it matters:** An inspector who asks "show me this audit" gets nothing behind the label. Evidence counts by source in CQC reports (`cqc-dashboard.service.ts:614`) are wrong whenever the AUDIT default was accepted. Unverifiable provenance weakens the evidence's credibility.
- **Enterprise fix:** Make `sourceType` + `sourceId` a typed reference, validated by the QM-EVD-01 adapters. In the form, MANUAL is the only free-typed type and the default. Picking AUDIT, INCIDENT_LEARNING, COMPLAINT, COMPLIMENT, TRAINING or POLICY opens a record picker scoped to the user's branches that fills `sourceId`, `sourceLabel`, period and branches from the record. Add a migration report listing existing non-MANUAL evidence with a null `sourceId` for managers to link or reclassify.
- **Acceptance criteria:**
  - [ ] The form defaults to "Added by hand".
  - [ ] Creating evidence with `sourceType=AUDIT` and no valid `sourceId` the user can see is rejected with a 400.
  - [ ] Evidence with a linked source shows "Open the audit/incident/complaint…" and the pack prints the source reference.
  - [ ] A data-quality report lists legacy non-MANUAL evidence without a source.
- **Related:** QM-EVD-01
- **Verified:** code-read

### QM-EVD-03 — Replace "has any current evidence" coverage with an evidence-quality model (freshness, review status, category spread, strength)
- **Severity:** High
- **Capability:** insight
- **Where:** `careflow-api/src/cqc-evidence/cqc-evidence.service.ts:219-295` (gap at `:265`, covered at `:274`, totals at `:284-291`), `careflow-api/src/cqc-dashboard/cqc-dashboard.service.ts:146-157`, `careflow-api/src/cqc-dashboard/cqc-dashboard.service.ts:195-222`, `careflow-api/src/cqc-evidence-pack/cqc-evidence-pack-pdf.util.ts:204-221`, `careflow-admin/src/features/cqc-dashboard/pages/CqcDashboardPage.tsx:228-236`, `careflow-api/prisma/seed-data/cqc-framework/saf-v1.json` (statements carry only `code, title, summary, aliases, verification`)
- **Current behaviour:** A statement counts as "covered" when at least one CURRENT evidence row links to it (`gap: !s?.count`, `:265`). The following still count as full coverage:
  - Evidence whose review date passed years ago. It is counted separately as `reviewOverdue` but still covers the statement.
  - Evidence whose period ended long ago (`latest` is only displayed).
  - A one-line note with no file.
  - A survey with a "fewer than 5 responses, no breakdown" result.

  The framework seed has no per-statement expected evidence categories, so a Safe statement backed only by a staff survey shows as fully evidenced. No strength or quality score is recorded or computed anywhere. The dashboard tile "Evidence 34 / 34" and the green "Complete" bars come straight from this count.
- **Root cause:** The overview uses a binary existence test because the model has no notion of evidence quality. There is no expected-category matrix per statement, no freshness rule per source type, and no reviewer assessment field. Readiness is therefore a count, not an assessment.
- **Why it matters:** Coverage overstates readiness. A manager sees full coverage and stops preparing while the inspector finds stale or one-sided evidence. That can mean a wrong self-assessment going into an inspection, and leaders end up making decisions on a misleading figure.
- **Enterprise fix:**
  1. Extend the framework seed and schema with `CqcStatementEvidenceExpectation` (statementId, categoryCode, required/desirable, freshnessMonths).
  2. Add assessment fields to `CqcEvidence`: `strength` (STRONG/ADEQUATE/WEAK), `assessedById`, `assessedAt`, `assessmentNote`.
  3. Add a `CqcEvidenceQualityService` that computes per statement: CURRENT and in-date evidence, required categories met, strength mix, and a status of EVIDENCED / PARTIAL / STALE / GAP.
  4. Expose the result in `overview` and the dashboard, replacing `covered/gaps`, with drill-down reasons ("no People's experience evidence", "only evidence is 26 months old").
  5. Make freshness configurable per organisation.
  6. Use the same service in the pack's attention lines.
- **Acceptance criteria:**
  - [ ] A statement whose only evidence is past its review date shows STALE, not covered, on the evidence page, dashboard and pack.
  - [ ] A statement missing a required category shows PARTIAL and names the missing category.
  - [ ] Managers can record strength and an assessment note, and the change is audited.
  - [ ] Unit tests cover every status transition. Dashboard and overview totals match the service output exactly.
- **Related:** QM-EVD-06, QM-EVD-07, SCO
- **Verified:** code-read

### QM-EVD-04 — Stop presenting ratings from different branches as one organisation rating; build a proper branch → region → organisation roll-up
- **Severity:** High
- **Capability:** insight
- **Where:** `careflow-api/src/cqc-dashboard/cqc-dashboard.service.ts:424-431`, `careflow-api/src/cqc-dashboard/cqc-dashboard.service.ts:441-453`, `careflow-api/src/cqc-dashboard/cqc-dashboard.service.ts:84-95`, `careflow-admin/src/features/cqc-dashboard/pages/CqcDashboardPage.tsx:198-227`, `careflow-admin/src/features/cqc-dashboard/pages/CqcDashboardPage.tsx:263-317`, `careflow-api/src/cqc-evidence-pack/cqc-evidence-pack.service.ts:545-579`, `careflow-admin/src/features/cqc-dashboard/pages/CqcReportsPage.tsx:148`, `careflow-admin/src/features/cqc-dashboard/pages/CqcReportsPage.tsx:218-222`
- **Current behaviour:** With "All branches" selected, two things go wrong:
  - **Latest overall rating** is the newest rated inspection of *any* branch (`rated[0]`, `:427`). The tile shows the rating and a date with no branch name (`CqcDashboardPage.tsx:209-221`).
  - **Key question ratings** take each key question from the newest inspection that rated it (`:441-453`). Safe can come from Branch A in March and Caring from Branch B in October, and they appear side by side as the organisation's profile. The row shows only a date (`CqcDashboardPage.tsx:283-292`).

  The evidence pack does the same for "all branches". Statement scores take the first inspection that scored each statement, preferring whole-organisation ones and then any branch (`cqc-evidence-pack.service.ts:545-579`). The reports summary "Latest" badge is `inspections.at(-1)` from any branch (`CqcReportsPage.tsx:148`). The key-question trend chart plots inspections from every branch on one line ordered by date (`:218-222`), so the line zig-zags between branches. No region level exists anywhere. `mockWhere` only knows branch or whole organisation (`:84-95`).
- **Root cause:** There is no aggregation model for multi-site providers. The code treats "latest inspection anywhere" as the organisation's state instead of computing per-branch states and rolling them up with explicit rules. Locations have no region hierarchy in this area's queries.
- **Why it matters:** CQC rates each registered location separately. A nominated individual looking at "All branches" sees a rating profile no location actually holds. A failing branch's Inadequate rating can be hidden behind another branch's newer Good, or the reverse.
- **Enterprise fix:**
  1. Add a `CqcLocationRatingState` read model holding the latest full and per-key-question rating for each location (and for whole-organisation inspections), with source inspection and date.
  2. At organisation or region level, show a distribution (counts of locations per rating per key question, like the competitor's "Ratings by key question" grid), worst-of, and the list of locations. Never show a single merged rating.
  3. Add region (and organisation group) filters using the location hierarchy.
  4. In the pack, when no branch is chosen, list per-location scores instead of picking one.
  5. In reports, draw one series per branch, or show a distribution.
- **Acceptance criteria:**
  - [ ] With two branches (A: Safe=Good in March; B: Safe=Inadequate in October; Caring only rated at A), the all-branches view shows per-location ratings and a distribution, never "Safe: Inadequate, Caring: Good" as one profile.
  - [ ] Every rating shown names its location.
  - [ ] A region filter rolls up its locations only.
  - [ ] The pack for all branches lists the score per location for each statement.
- **Related:** QM-EVD-05, SCO
- **Verified:** code-read + traced through call path

### QM-EVD-05 — Compute "what changed" overall and key question ratings with the framework's real rating rules, not a band of averaged percentages
- **Severity:** High
- **Capability:** regulatory
- **Where:** `careflow-api/src/cqc-dashboard/cqc-dashboard-comparison.util.ts:49-55`, `careflow-api/src/cqc-dashboard/cqc-dashboard-comparison.util.ts:109-130`, `careflow-api/src/cqc-dashboard/cqc-dashboard-comparison.util.ts:163-172`, `careflow-api/src/cqc-dashboard/cqc-dashboard.service.ts:259-266`, `careflow-api/src/cqc-mock-inspection/cqc-mock-inspection-scoring.util.ts:328-334`, `careflow-api/src/cqc-mock-inspection/cqc-mock-inspection-scoring.util.ts:353-362`
- **Current behaviour:** The comparison card turns percentages into ratings with `band()`, which picks the first `keyQuestionBands` threshold and explicitly ignores limiters (comment at `:49`). The overall "from/to" rating is the band of the *mean of key-question percentages* (`:127-130`, `:163-165`). The real inspection result uses limiters (`scoring.util.ts:328-334`) and `overallRules` / `overallDefault` on key-question ratings (`:353-362`). The same inspection can therefore show Requires improvement on the "Latest overall rating" tile (stored `result.overall`) and Good in "What changed" right below it. The scoring rules come from the newest inspection's framework version only (`cqc-dashboard.service.ts:259-266`) and are applied to older inspections, possibly from another version. Percentages are averaged across branches with equal weight, regardless of how many statements each inspection scored.
- **Root cause:** The comparison reimplements rating logic in a simplified form instead of reusing the scoring engine on the stored per-statement scores. It mixes framework versions without checking compatibility.
- **Why it matters:** Two contradictory ratings for the same inspection on one screen destroy trust. "Improved to Good" when the rules say RI is a wrong statement about regulatory standing, and boards and commissioners act on it.
- **Enterprise fix:** Store the computed key-question and overall ratings, with limiter reasons, as a versioned `CqcMockInspectionResult` at completion (or re-score with `scoreInspection` using each inspection's own `frameworkVersion.scoringRules`). The comparison then compares the stored ratings and percentages of the two inspections. For multi-branch views, show the distribution of rating changes (QM-EVD-04) instead of averaging percentages into a synthetic rating. Refuse to compare inspections from incompatible framework versions unless a `mapsFrom` mapping exists, and say so in the UI.
- **Acceptance criteria:**
  - [ ] For any single-branch pair, the comparison "to" overall rating equals the newer inspection's stored `result.overall`, and the "to" key-question rating equals its stored key-question rating, including limiter effects.
  - [ ] A unit test where a limiter caps a key question at RI shows RI in the comparison.
  - [ ] Inspections from different framework versions without a mapping are not paired.
- **Related:** QM-EVD-04, SCO
- **Verified:** code-read

### QM-EVD-06 — Make the dashboard "attention" list a real readiness model and keep drill-down context
- **Severity:** High
- **Capability:** insight
- **Where:** `careflow-api/src/cqc-dashboard/cqc-dashboard.service.ts:145-182`, `careflow-admin/src/features/cqc-dashboard/pages/CqcDashboardPage.tsx:19-25`, `careflow-admin/src/features/cqc-dashboard/pages/CqcDashboardPage.tsx:126-133`, `careflow-admin/src/features/cqc-dashboard/pages/CqcDashboardPage.tsx:141-146`
- **Current behaviour:** "Attention" has exactly five triggers: gaps, evidence review overdue, overdue improvement actions, overdue notifications, and no mock inspection in 183 days (`:145-182`). When none fire, the page shows "All good. Nothing to fix right now." (`CqcDashboardPage.tsx:127-133`). That message appears even when:
  - the latest mock rating is Inadequate;
  - a key question is RI;
  - many open actions have no due date;
  - adopted policies are past review;
  - training compliance is 60% or safeguarding referrals are pending (signals that exist on `/compliance` and in the pack's key data).

  A user who can see only evidence also gets "All good" based on evidence alone. Each "Fix →" link goes to the module root (`:19-25`, `:144-146`). The branch filter, the statements with gaps and the overdue records are not carried over, so the user has to find them again.
- **Root cause:** Readiness is a handful of hand-coded counters in the controller service rather than a rules-based model with weights, severities and links to the affected records.
- **Why it matters:** A false all-clear on a screen titled "Are we ready for CQC?" is the most damaging failure an assurance product can have.
- **Enterprise fix:**
  1. Add a `CqcReadinessService` with configurable rules: rating below Good per location and key question, open actions without owner or due date, evidence STALE/PARTIAL (QM-EVD-03), policies behind statements past review, training/DBS below threshold, safeguarding decisions pending, notifications overdue, no mock in N days.
  2. Each rule returns severity, count, the affected record ids, and a deep link with filters (`/governance/cqc-evidence?statementId=…&locationId=…&status=gap`).
  3. Store rule thresholds per organisation.
  4. When the user lacks permission for a section, say "not shown: you cannot see X" instead of implying all-clear.
  5. Make evidence page filters URL-driven so the links land filtered (QM-EVD-26).
- **Acceptance criteria:**
  - [ ] With a latest mock rating of Inadequate and no other issues, the dashboard shows an attention item, never "All good".
  - [ ] Each attention link opens the target page already filtered to the branch and records concerned.
  - [ ] A user without `cqc_mock_inspection.read` sees a notice that mock inspection checks are not included.
- **Related:** QM-EVD-03, QM-EVD-07
- **Verified:** code-read

### QM-EVD-07 — Unify the CQC dashboard and the /compliance dashboard on one server-side metrics layer with consistent definitions and scope
- **Severity:** High
- **Capability:** insight
- **Where:** `careflow-admin/src/features/compliance/pages/ComplianceDashboardPage.tsx:122`, `:125`, `:127`, `:160`, `:322`, `careflow-admin/src/features/compliance/compliance-score.ts:17-23`, `careflow-api/src/cqc-evidence-pack/cqc-evidence-pack-context.service.ts:402-470`, `careflow-api/src/cqc-dashboard/cqc-dashboard.service.ts:123-193`
- **Current behaviour:** There are two "readiness" views with no overlap:
  - `/compliance` works out "Overall compliance" **in the browser** as the unweighted mean of whichever areas have a percentage (`:322`). The headline therefore changes with the viewer's permissions: a user without `learning.dashboard.read` gets a different organisation score. It ignores CQC evidence, mock ratings, CQC notifications and quality audits entirely.
  - The CQC dashboard ignores training, staff documents, safeguarding, incidents and complaints.

  Definitions conflict for the same organisation and period:
  - **Training.** `/compliance` uses learning `mandatoryCompleted / mandatoryOwed` (`:160`). The evidence pack's "Required training in date" uses `EmployeeCompliance` rows with category TRAINING in status VALID/EXPIRING_SOON (`cqc-evidence-pack-context.service.ts:424-446`). The inspector's pack and the manager's dashboard show different training percentages.
  - **Branch scope.** `/compliance` passes the branch to staff, training, safeguarding, incidents and pathways but **not** to policy reviews (`:122`), complaints (`:125`) or body map alerts (`:127`). A branch view mixes branch and organisation-wide numbers without saying so.
  - **Thresholds.** RAG thresholds are hard-coded at 95/80 (`compliance-score.ts:17-23`).
- **Root cause:** No shared, server-side KPI layer exists. Each screen assembles its own figures from different module endpoints, with its own formulas and its own scope handling.
- **Why it matters:** An inspector receives a pack whose training figure differs from what the registered manager reported. A board sees "92% compliant" while the CQC dashboard flags Inadequate. Conflicting numbers from one system are an audit finding in their own right.
- **Enterprise fix:**
  1. Add a `GovernanceMetricsService` in the API with a catalogue of named KPIs (definition, numerator, denominator, scope rules, thresholds per organisation). Examples: `training.mandatory_in_date_pct`, `staff_docs.valid_pct`, `policies.review_overdue`, `cqc.evidence.statement_status`, `cqc.mock.location_rating`.
  2. Have both dashboards and the pack's key data read from it.
  3. Apply branch, region and organisation scope consistently to every KPI, and mark KPIs that are organisation-wide only.
  4. Compute the overall score server-side with configured weights, independent of the viewer's permissions. Show "hidden" areas instead of dropping them from the average.
  5. Optionally merge both pages into one governance dashboard with a CQC tab.
- **Acceptance criteria:**
  - [ ] For the same branch and date, training percentage is identical on `/compliance`, the CQC dashboard and the evidence pack.
  - [ ] The overall score is identical for two users with different permissions.
  - [ ] Policy reviews, complaints and body map alerts respect the branch filter, or are labelled "organisation-wide".
  - [ ] KPI definitions are documented in the API (Swagger) and unit tested.
- **Related:** QM-EVD-03, QM-EVD-06, GOV, UX
- **Verified:** code-read

### QM-EVD-08 — Enforce mock-inspection permission inside the evidence pack (it currently leaks internal scores and actions, e.g. to the CQC Inspector role)
- **Severity:** Critical
- **Capability:** security
- **Where:** `careflow-api/src/cqc-evidence-pack/cqc-evidence-pack.service.ts:191-198`, `careflow-api/src/cqc-evidence-pack/cqc-evidence-pack.service.ts:453-611`, `careflow-api/src/cqc-evidence-pack/cqc-evidence-pack.controller.ts:21-22`, `careflow-api/prisma/seed.ts:797-804`
- **Current behaviour:** The pack endpoint needs only `cqc_evidence.export`. `download()` always calls `this.mockFor(...)` (`:195`), and the result is printed in the pack: latest mock inspection with overall and key-question ratings, per-statement mock scores, and open improvement actions with **owner names** and overdue flags (`:520-541`, `:585-590`). No `cqc_mock_inspection.read` check exists. The seed gives the `CQC Inspector` role `cqc_evidence.read` + `cqc_evidence.export` (`seed.ts:801`). The very next comment says mock inspections are deliberately not given to that role because they are "the provider's own practice, not evidence for the regulator" (`seed.ts:803-804`). That role can still download every internal mock rating and action through the pack. Key data, by contrast, *does* check each source permission (`cqc-evidence-pack-context.service.ts:182-194`).
- **Root cause:** The pack composes several domains but applies permissions to some (policies, key data) and not others (mock inspections). There is no central "section requires permission X" contract in the pack builder.
- **Why it matters:** Internal self-assessment scores and named staff action owners end up with the regulator or other external readers, against the provider's explicit policy. This is a confidentiality breach and gives away the provider's position in an inspection.
- **Enterprise fix:** Give the pack builder a declared section model (`{ section: 'mock', requires: ['cqc_mock_inspection.read'] }`, …) evaluated through the same permission service as the guard, Super Admin handling included. Leave out mock sections (latest inspection, per-statement scores, actions) when the permission is missing, and say so in the pack's "not included" list. Add an explicit "include internal self-assessment" option that is off by default and only available with `cqc_mock_inspection.read`. Mask action owner names unless the user holds an HR or people permission.
- **Acceptance criteria:**
  - [ ] A user with `cqc_evidence.export` but not `cqc_mock_inspection.read` gets a PDF/ZIP with no mock ratings, scores or actions. A test asserts that `mockFor` is not called.
  - [ ] The README / contents list the left-out sections.
  - [ ] The audit metadata records which sections were included.
- **Related:** QM-EVD-11, GOV, SCO
- **Verified:** code-read + traced through call path
- **Lead check:** Confirmed in code: `cqc-evidence-pack.service.ts:190-196` always calls `mockFor`; the controller needs only `cqc_evidence.export`; `prisma/seed.ts:800-804` grants that to `CQC Inspector` while its own comment says inspectors must not see mock inspections. **Raised from High to Critical:** internal ratings and named staff actions are disclosed to an external regulator login.

### QM-EVD-09 — Move evidence-pack generation to a background job with streaming storage instead of building up to 300 MB in memory inside the request
- **Severity:** High
- **Capability:** performance
- **Where:** `careflow-api/src/cqc-evidence-pack/cqc-evidence-pack.service.ts:47`, `:174-182`, `:227`, `:232-269`, `:244`, `:615-669`, `careflow-api/src/cqc-evidence-pack/cqc-evidence-pack-pdf.util.ts:263-269`, `:281`, `careflow-api/src/cqc-evidence-pack/cqc-evidence-pack.controller.ts:33-42`, `careflow-api/src/cqc-evidence/cqc-evidence.service.ts:520-531`
- **Current behaviour:** One HTTP request does all of the following:
  - loads every current evidence row with includes;
  - renders the PDF **twice** with `bufferPages: true` (whole document held in memory, `pdf.util.ts:263-269,281`);
  - reads each attachment with synchronous `readFileSync` (`:244`), up to 300 MB in total (`:47`);
  - reads each policy file;
  - DEFLATE-compresses everything in memory with JSZip into one `nodebuffer` (`:664-668`);
  - sends the buffer with `res.send` (`controller:42`).

  Peak memory is several times the 300 MB cap, and the synchronous reads and compression block the Node event loop for every other user. Attachment download also uses `readFileSync` (`cqc-evidence.service.ts:527`). There is no progress, retry, cancellation or concurrency limit, and a reverse-proxy timeout will kill large packs.
- **Root cause:** Pack generation was designed as a synchronous request/response transform. There is no job infrastructure, object storage or streaming pipeline in this area.
- **Why it matters:** A multi-site provider exporting the full pack before an inspection can stall the API for every user, or crash the process with out-of-memory. Packs are needed under time pressure, often on the day the inspection is announced.
- **Enterprise fix:**
  1. Add `CqcEvidencePackJob` (id, requestedBy, parameters, status, progress, error, artefact path, sha256, sizeBytes, expiresAt).
  2. `POST /cqc-evidence-pack/jobs` queues a job on the existing job runner (or BullMQ).
  3. A worker streams the PDF (single pass, with a separate contents step) and the attachments through `archiver` into object storage, using `fs.createReadStream`.
  4. The UI polls or subscribes and downloads via a short-lived signed URL.
  5. Enforce per-organisation concurrency limits and a configurable size ceiling with splitting by key question.
  6. Switch the attachment download endpoint to streams.
- **Acceptance criteria:**
  - [ ] Generating a pack with 300 MB of attachments keeps API heap growth under 100 MB, and other endpoints keep normal latency in a load test.
  - [ ] Pack status and progress are visible. Failures can be retried, and the job records the error.
  - [ ] The download link expires (default 24 h) and is audited.
- **Related:** QM-EVD-10, QM-EVD-11
- **Verified:** code-read

### QM-EVD-10 — Persist every exported pack as an immutable, hashed record of exactly what was given to the inspector
- **Severity:** High
- **Capability:** governance
- **Where:** `careflow-api/src/cqc-evidence-pack/cqc-evidence-pack.service.ts:271-291`, `careflow-api/src/cqc-evidence/cqc-evidence.service.ts:568-581`, `careflow-api/src/cqc-evidence/cqc-evidence.service.ts:397-467`, `careflow-api/src/cqc-evidence/cqc-survey-evidence.service.ts:597-614`
- **Current behaviour:** After an export, the only trace is an audit row holding counts (`evidenceCount`, `fileCount`, `policyCount`…) and filters (`:271-291`). Evidence ids, versions, file hashes and the generated file itself are not kept. Evidence can then be edited in place (`update`, `:397-467`) and survey figures are silently refreshed on recapture (`survey service :597-614`). Once the pack is sent, the provider cannot reproduce or prove what the inspector received. The audit `recordId` for the simple export is the *statement* id stored under `recordType: 'CqcEvidence'` (`cqc-evidence.service.ts:572-573`), which corrupts audit queries by record.
- **Root cause:** Exports are treated as ephemeral downloads, not as regulated disclosures. There is no `pack` entity and no evidence versioning (QM-EVD-12) to reference.
- **Why it matters:** When an inspection report disputes the evidence ("no evidence of X was provided"), the provider needs proof of what was sent and when. Without it, the provider loses factual-accuracy challenges and can't meet its own disclosure logging obligations under UK GDPR (Article 30 records, Article 5(2) accountability) for personal data in attachments.
- **Enterprise fix:** Add `CqcEvidencePack` (id, requestedBy, generatedAt, parameters, recipient/purpose, sha256, sizeBytes, storage path, retention date) and `CqcEvidencePackItem` (packId, evidenceId, evidenceVersionId, attachmentId, attachment sha256, policyVersionId). Write these from the job (QM-EVD-09). Add a "Packs sent" history screen with re-download (permissioned and audited) and a "compare with current" view. Fix audit `recordType` / `recordId` to point at the pack.
- **Acceptance criteria:**
  - [ ] Every export creates a pack record listing each evidence version and file hash it contained.
  - [ ] Editing evidence afterwards does not change the stored pack, and re-download returns a byte-identical file (same sha256).
  - [ ] The audit entry references `recordType='CqcEvidencePack'`.
- **Related:** QM-EVD-09, QM-EVD-12, GOV
- **Verified:** code-read

### QM-EVD-11 — Add data-protection controls to evidence and packs: personal-data classification, redaction, encryption, protective marking and audited file access
- **Severity:** High
- **Capability:** security
- **Where:** `careflow-api/src/cqc-evidence-pack/cqc-evidence-pack.service.ts:615-669` (README warning at `:657`), `careflow-api/src/cqc-evidence/cqc-evidence-export.util.ts:152-235`, `careflow-api/src/cqc-evidence-pack/cqc-evidence-pack-pdf.util.ts:1019-1043`, `careflow-api/src/cqc-evidence/cqc-evidence.service.ts:520-531`, `careflow-api/src/cqc-evidence/cqc-evidence.service.ts:624-641`, `careflow-api/prisma/schema.prisma:17803-17848`
- **Current behaviour:**
  - Survey metrics are carefully aggregated, but free-text `summary`, "You said, we did" text and **attached files** go into the PDF, CSV and ZIP untouched (`toExport`, `cqc-evidence.service.ts:624-641`). These can contain names, health details and safeguarding information.
  - The ZIP is unencrypted. Its only safeguard is a README line asking people to keep it secure (`:657`).
  - The PDF footer has no protective marking (e.g. "OFFICIAL-SENSITIVE – Personal data") (`pdf.util.ts:1029-1033`).
  - Evidence has no field recording whether it contains personal or special-category data, so nothing can warn, block or redact.
  - Downloading an attachment is not audited (`readAttachment`, `:520-531`). Add and remove are audited.
- **Root cause:** Data protection was addressed only for survey figures (k-anonymity threshold). The evidence model has no data classification, and the export pipeline has no minimisation or redaction step.
- **Why it matters:** Packs are emailed or uploaded to the CQC portal. A misdirected unencrypted ZIP of care records is a reportable personal data breach (ICO, 72 h), and unaudited file access fails the provider's own Caldicott/DSPT expectations.
- **Enterprise fix:**
  1. Add `containsPersonalData` and `dataClassification` (NONE/PERSONAL/SPECIAL_CATEGORY) to evidence and attachments, required on upload.
  2. Add a redaction workflow: a redacted derivative attachment (`redactedFromId`), made with a PDF/image redaction tool or uploaded, and approved by a second person.
  3. Pack options: "redacted copies only" by default. Special-category files are left out unless explicitly included with a reason, which is recorded on the pack (QM-EVD-10).
  4. Produce AES-256 encrypted ZIPs with a password delivered out of band, or the expiring signed link from QM-EVD-09.
  5. Put a protective marking in the PDF header and footer.
  6. Audit every attachment download (`CQC_EVIDENCE_ATTACHMENT_DOWNLOADED`).
- **Acceptance criteria:**
  - [ ] Uploading an attachment requires a classification.
  - [ ] A default pack leaves out unredacted special-category files and lists them as not included.
  - [ ] Exported ZIPs are encrypted, or delivered only through an expiring link.
  - [ ] Every attachment download writes an audit row with user, evidence, attachment and IP.
- **Related:** QM-EVD-08, QM-EVD-10, QM-EVD-17, GOV
- **Verified:** code-read

### QM-EVD-12 — Version evidence and lock the versions used by inspections and packs, instead of editing records in place
- **Severity:** Medium
- **Capability:** data integrity
- **Where:** `careflow-api/src/cqc-evidence/cqc-evidence.service.ts:397-467`, `careflow-api/src/cqc-evidence/cqc-evidence.service.ts:425-435`, `careflow-api/src/cqc-evidence/cqc-survey-evidence.service.ts:597-614`, `careflow-api/prisma/schema.prisma:17829-17830`, `careflow-admin/src/features/cqc-evidence/components/EvidenceDetailDialog.tsx:234-241`, `careflow-admin/src/features/cqc-evidence/components/EvidenceDetailDialog.tsx:339-345`
- **Current behaviour:** Title, summary, statements, category, branches and dates are overwritten in place. The only history is the old/new snapshot in the audit log. Survey recapture overwrites `metrics`, `periodStart/End`, `locationIds` and `sourceLabel` in place (`survey service :600-612`). Manual "Mark as superseded" sets status SUPERSEDED with no `supersededById` (`:425-435`). The UI offers no way to choose the replacement (`EvidenceDetailDialog.tsx:339-345`), so the chain from old evidence to new evidence exists only for repeating surveys. Setting status back to CURRENT clears `supersededById` (`:433`). Replacing a file means removing it and uploading a new one, with no version link between them.
- **Root cause:** `CqcEvidence` is a mutable record with no version table. Supersession is a status flag, not a relationship maintained by the domain.
- **Why it matters:** A mock inspection or pack cannot show the evidence as it stood at the time (see QM-EVD-10). A reviewer can't see how figures changed between captures, and superseded evidence without a successor confuses inspectors and auditors.
- **Enterprise fix:** Add `CqcEvidenceVersion` (evidenceId, versionNo, full content snapshot, attachments set, createdBy, reason). Every update and recapture writes a new version, and `CqcEvidence` keeps a pointer to the current one. Supersede becomes a command that takes `replacedByEvidenceId` (required) or "retired without replacement" with a reason. Mock inspections and packs reference `evidenceVersionId`. Attachments get `replacesAttachmentId`. The UI gets a version history tab with a diff.
- **Acceptance criteria:**
  - [ ] Each edit or recapture creates a version, and the history shows a field diff.
  - [ ] Superseding requires either a successor or a retirement reason.
  - [ ] A mock inspection completed last month still shows the evidence version it referenced after the evidence is edited.
- **Related:** QM-EVD-10, SCO
- **Verified:** code-read

### QM-EVD-13 — Capture one survey evidence item linked to many statements instead of duplicating it per statement
- **Severity:** Medium
- **Capability:** data integrity
- **Where:** `careflow-api/src/cqc-evidence/cqc-survey-evidence.service.ts:83`, `careflow-api/src/cqc-evidence/cqc-survey-evidence.service.ts:569-641`, `careflow-api/src/cqc-evidence/cqc-survey-evidence.service.ts:633`, `careflow-api/src/cqc-dashboard/cqc-dashboard.service.ts:588-616`, `careflow-api/src/cqc-dashboard/cqc-dashboard.service.ts:203-211`, `careflow-api/src/cqc-evidence/cqc-evidence.service.ts:288`
- **Current behaviour:** A survey mapped to six statements creates six `CqcEvidence` rows with the same title, each linked to one statement (`statements: { create: [{ statementId }] }`, `:633`; key per statement, `:83`). The model supports many-to-many links (`CqcEvidenceStatement`), but capture doesn't use it. As a result:
  - "Current evidence" (`overview totals.currentEvidence`, `:288`), "added in last 30 days" (`dashboard :203-211`), the reports' added-per-month, by-source and by-category tallies (`:588-616`), and the pack evidence count all count one survey as six pieces of evidence.
  - The list shows six near-identical rows.
  - "You said, we did" actions must be maintained six times. `survey-actions.service.ts:426-447` loops over every row.
- **Root cause:** The per-statement question subset (`questionIdsByStatement`) was stored by duplicating the evidence record instead of modelling per-statement metrics under one evidence item.
- **Why it matters:** Evidence volume charts are inflated in proportion to survey mapping breadth. Reports to the board overstate evidence activity, and inspectors see duplicates in the pack.
- **Enterprise fix:** One evidence row per survey (or survey period) with `sourceKey = survey:<id>`, linked to all statements. Store per-statement metric views in a child `CqcEvidenceStatementMetrics` table (evidenceId, statementId, metrics JSON), or as a keyed map in `metrics`. Run a migration that merges existing duplicates (keeping the earliest id, unioning statements and actions) and rewrites `supersededById`. Update the pack and UI to show per-statement figures under one item.
- **Acceptance criteria:**
  - [ ] Capturing a survey mapped to six statements creates one evidence row with six statement links.
  - [ ] Reports count it once.
  - [ ] The migration merges existing duplicates with no loss of actions or attachments, verified by a test.
- **Related:** QM-EVD-14
- **Verified:** code-read + traced through call path

### QM-EVD-14 — Reconcile survey evidence when the statement plan or category changes (retire orphaned statements, apply new category)
- **Severity:** Medium
- **Capability:** data integrity
- **Where:** `careflow-api/src/cqc-evidence/cqc-survey-evidence.service.ts:387-415`, `careflow-api/src/cqc-evidence/cqc-survey-evidence.service.ts:569-641`, `careflow-api/src/cqc-evidence/cqc-survey-evidence.service.ts:597-614`
- **Current behaviour:** `captureForUser` lets a manager change the statements or category for a survey (`:391-415`), then recaptures. The capture loop only visits statements in the *new* plan (`:569`). Evidence previously created for statements that were removed stays CURRENT and keeps covering those statements. The update branch for existing evidence never updates `categoryCode` (`:600-612`), so a category change applies only to statements that are new to the survey. The overview and dashboard keep counting the stale links.
- **Root cause:** Capture is an "upsert what's in the plan" operation with no reconciliation step against the evidence already held for the source.
- **Why it matters:** Statements look evidenced by a survey the manager has explicitly said does not evidence them, which inflates coverage (QM-EVD-03), and category tallies stay wrong.
- **Enterprise fix:** Make capture a reconciliation. Load every evidence row for the survey's `sourceKey` prefix, then upsert the planned ones (including category), and set the unplanned ones to ARCHIVED with reason "statement removed from survey mapping", audited. With QM-EVD-13 this becomes replacing the statement links on one row. Show the manager a preview diff before saving.
- **Acceptance criteria:**
  - [ ] Removing a statement from a survey's choice and recapturing removes that statement's coverage from that survey.
  - [ ] Changing the category updates every existing row for the survey.
  - [ ] Both actions are audited, and unit tests cover them.
- **Related:** QM-EVD-13
- **Verified:** code-read

### QM-EVD-15 — Make repeating-survey supersession order-independent
- **Severity:** Low
- **Capability:** data integrity
- **Where:** `careflow-api/src/cqc-evidence/cqc-survey-evidence.service.ts:640`, `careflow-api/src/cqc-evidence/cqc-survey-evidence.service.ts:685-704`, `careflow-api/src/cqc-evidence/cqc-survey-evidence.service.ts:212-251`
- **Current behaviour:** `supersedeEarlierPeriods` only marks periods *earlier* than the one being captured as SUPERSEDED (`:690`). If an earlier period is captured for the first time after a later one, the earlier period's new evidence is created CURRENT and nothing ever supersedes it. Both periods then count as current for the same statement. How this happens: the sweep orders by `updatedAt`, not period (`:237`), so a late close or re-close can do it, and so can a failed capture retried later (`:200-208`).
- **Root cause:** Supersession is computed relative to the capture being processed, not as an invariant over the series ("only the newest closed period per statement is CURRENT").
- **Why it matters:** Statements carry stale period evidence, with duplicate figures in packs.
- **Enterprise fix:** After any capture in a series, recompute per statement: the newest period by `opensAt`/`periodKey` is CURRENT, and all others are SUPERSEDED pointing to it (skipping ARCHIVED). Do it in one transaction, with a unique partial index or check job that ensures at most one CURRENT survey-series evidence per statement.
- **Acceptance criteria:**
  - [ ] Capturing period 2 and then period 1 leaves only period 2 CURRENT.
  - [ ] A unit test covers out-of-order capture.
- **Related:** QM-EVD-12, QM-EVD-13
- **Verified:** inferred (the code path is clear from `:685-704`; that out-of-order capture happens in practice is inferred from the sweep ordering and retry logic)

### QM-EVD-16 — Add evidence ownership, review workflow and reminders
- **Severity:** Medium
- **Capability:** workflow
- **Where:** `careflow-api/prisma/schema.prisma:17821`, `careflow-api/prisma/schema.prisma:17834-17837`, `careflow-api/src/cqc-evidence/cqc-survey-evidence.service.ts:628`, `careflow-admin/src/features/cqc-evidence/components/EvidenceFormDialog.tsx:95`, `careflow-api/src/cqc-evidence/cqc-evidence.service.ts:717-723`
- **Current behaviour:** Evidence has `createdById` / `updatedById` but no owner or responsible person. `reviewDueAt` is a date only. Surveys get periodEnd + 365 days hard-coded (`survey service :628`), and the form defaults to a year ahead (`EvidenceFormDialog.tsx:95`). Overdue and due-soon are worked out at read time (`:717-723`). No job, notification or task tells anyone a review is due, and I found no other code reading `reviewDueAt`. There is no "mark as reviewed" action that records who reviewed, when, the outcome, and the next date. Editing the date is the only way.
- **Root cause:** Review is modelled as a field, not a workflow. There is no owner to route work to and no scheduler.
- **Why it matters:** Evidence goes stale without anyone being told. The dashboard shows "N past review" with no one accountable, so evidence governance can't be demonstrated.
- **Enterprise fix:**
  1. Add `ownerId` (defaulting by statement owner or branch manager) and `reviewFrequencyMonths`, configurable per source type and organisation.
  2. Add a `CqcEvidenceReview` table (evidenceId, reviewedBy, reviewedAt, outcome CONFIRMED/UPDATED/RETIRED, note, nextReviewAt).
  3. Add a daily `CqcEvidenceReviewJob` that sends due-soon and overdue notifications to owners and escalates to managers.
  4. Add a "My evidence reviews" queue, bulk reassign, and statement owners on the framework view.
- **Acceptance criteria:**
  - [ ] Every evidence item has an owner.
  - [ ] Owners get a notification 30 days before review and on the overdue date.
  - [ ] Recording a review sets the next review date from the frequency and writes a review row.
  - [ ] The dashboard overdue count links to the owner's queue.
- **Related:** QM-EVD-03, QM-EVD-06
- **Verified:** code-read (absence of a reminder job is inferred from searching `src/` for `reviewDueAt` uses outside this area: none found)

### QM-EVD-17 — Put evidence files on managed storage with integrity, malware scanning and a retention and disposal schedule
- **Severity:** High
- **Capability:** governance
- **Where:** `careflow-api/src/cqc-evidence/cqc-evidence-upload.util.ts:41-43`, `:70-98`, `careflow-api/src/cqc-evidence/cqc-evidence.service.ts:471-497`, `careflow-api/src/cqc-evidence/cqc-evidence.service.ts:533-550`, `careflow-api/prisma/schema.prisma:17864-17881`, `careflow-api/src/cqc-evidence/cqc-evidence.controller.ts:47-181`
- **Current behaviour:**
  - **Storage.** Files are written with `writeFileSync` to the local API disk (`upload.util:84-88`). A multi-instance deployment or a container restart without a shared volume loses them, and `readAttachment` then returns "File not found".
  - **Integrity and scanning.** No checksum is stored, so tampering can't be detected and packs can't prove file integrity. There is no malware scan. Only magic bytes are checked (`:51-68`), and DOCX/XLSX pass on any ZIP header (`:23-30`).
  - **Retention.** "Remove" only sets `deletedAt` and deliberately keeps the file forever (`service :533`). Evidence itself can only be archived, and the controller has no delete endpoint. No retention period or disposal job exists, so a subject access or erasure request can't be carried out for evidence files.
- **Root cause:** File handling was copied from the policy-document pattern (local disk), and evidence was treated as permanent ("an audit record") without a records-management policy.
- **Why it matters:** Data loss on scaling or redeploy, an exposure to UK GDPR storage-limitation and erasure obligations, and malware distributed to inspectors through packs.
- **Enterprise fix:**
  1. Move evidence files behind the platform's object-storage abstraction (S3/Azure Blob, server-side encryption, private bucket).
  2. Store `sha256` and `scanStatus` on each attachment, and quarantine files until an AV scan (e.g. ClamAV sidecar) passes.
  3. Add a configurable retention schedule per source type (e.g. 3 years after superseded or archived), with a `CqcEvidenceRetentionJob` that hard-deletes files and redacts records after legal-hold checks, logging a disposal certificate.
  4. Add an admin "erase personal data from evidence" path for DSAR or erasure, audited.
  5. Migrate existing local files.
- **Acceptance criteria:**
  - [ ] Attachments survive API instance replacement.
  - [ ] Each attachment has a sha256 that the pack manifest verifies.
  - [ ] Infected uploads are rejected.
  - [ ] Files past retention are deleted by the job, with an audit entry, unless a legal hold is set.
- **Related:** QM-EVD-11, GOV
- **Verified:** code-read

### QM-EVD-18 — Fix branch visibility for multi-branch evidence and add region-level scope
- **Severity:** Medium
- **Capability:** security
- **Where:** `careflow-api/src/cqc-evidence/cqc-evidence.service.ts:132-140`, `careflow-api/src/cqc-evidence/cqc-evidence.service.ts:154-158`, `careflow-api/src/cqc-evidence/cqc-evidence.service.ts:161-177`, `careflow-api/src/cqc-evidence/cqc-survey-evidence.service.ts:800-805`
- **Current behaviour:** A branch-restricted user is denied any evidence that mentions *any* branch outside their scope (`NOT locationIds hasSome outside`, `:139`). Evidence about Branch A + Branch B (e.g. a shared training event) is invisible to the manager of Branch A, so it doesn't count towards their coverage and doesn't appear in their pack. The same user can't edit it either. Survey visibility applies the same "every branch must be mine" rule (`surveyVisible`, `:800-805`). To build the filter, `visibleWhere` loads **every location not in scope** on each call (`:135-138`). There is no region concept, only single branch or "whole organisation".
- **Root cause:** Scope is enforced as an exclusion list over a denormalised UUID array, with "all branches must be mine" semantics, instead of a proper evidence–location join with per-location visibility.
- **Why it matters:** Branch managers see artificial gaps, and regional managers can't filter to their region.
- **Enterprise fix:** Replace `locationIds[]` with a `CqcEvidenceLocation` join table (evidenceId, locationId) and index it. Visibility becomes "any linked location in scope, or organisation-wide". Editing a multi-branch item requires access to all its branches, or splits it into per-branch versions. Add a region/area dimension from the location hierarchy to all filters. Write a migration from the array.
- **Acceptance criteria:**
  - [ ] Evidence linked to A and B is visible (read-only) to a user scoped to A and counts towards A's coverage.
  - [ ] The query plan uses the join index, with no full location scan.
  - [ ] A region filter returns evidence for locations in the region plus organisation-wide evidence.
- **Related:** QM-EVD-04, QM-EVD-23, GOV
- **Verified:** code-read

### QM-EVD-19 — Give CQC reports real outputs: historical coverage trend, PDF/Excel/CSV export, scheduled delivery and audit
- **Severity:** High
- **Capability:** insight
- **Where:** `careflow-admin/src/features/cqc-dashboard/pages/CqcReportsPage.tsx:69-75`, `careflow-api/src/cqc-dashboard/cqc-dashboard.controller.ts:69-80`, `careflow-api/src/cqc-dashboard/cqc-dashboard.service.ts:580-617`
- **Current behaviour:** The reports page offers only `window.print()` (`:69-75`). The API returns JSON only. There is no PDF/Excel/CSV, no saved views, no scheduled email to the board or regional managers, and no audit row when a report is viewed or exported. The evidence report can't show coverage over time. It only counts rows *created* per month (`:589-601`) and the *current* split by source and category (`:593-616`), because no historical snapshot of coverage exists. "How did our evidence coverage change since last quarter" can't be answered.
- **Root cause:** Reports are computed live from current state, with no time-series store and no export or scheduling service in this module.
- **Why it matters:** Governance packs for boards and commissioners need exportable, scheduled, point-in-time reports. The competitor states "every list … exported to PDF, Excel or CSV. Reports can be scheduled" (`reference/care-compliance-in-10/README.md:30`), so this fails an enterprise evaluation.
- **Enterprise fix:**
  1. Add a nightly `CqcReadinessSnapshotJob` writing `CqcReadinessSnapshot` per location per day: statement statuses, coverage, ratings, actions open/overdue, notifications.
  2. Show trend charts from snapshots.
  3. Add `GET /cqc-dashboard/reports/export?format=pdf|xlsx|csv` generated server-side through the job pipeline (QM-EVD-09).
  4. Add `CqcReportSchedule` (recipients, cadence, scope, format) with a worker that emails secure links.
  5. Audit exports and scheduled deliveries.
- **Acceptance criteria:**
  - [ ] The reports page shows a 12-month coverage trend per key question from snapshots.
  - [ ] Users can download PDF, XLSX and CSV with the same numbers as on screen.
  - [ ] A manager can schedule a monthly report to named recipients, and each delivery is audited.
- **Related:** QM-EVD-07, QM-EVD-20
- **Verified:** code-read

### QM-EVD-20 — Correct report calculations (actions denominators, cancelled inspections, time zone, latest badge)
- **Severity:** Medium
- **Capability:** insight
- **Where:** `careflow-admin/src/features/cqc-dashboard/pages/CqcReportsPage.tsx:148-151`, `:172`, `:185`, `careflow-api/src/cqc-dashboard/cqc-dashboard.service.ts:646-657`, `careflow-api/src/cqc-dashboard/cqc-dashboard.service.ts:387-394`, `careflow-api/src/cqc-dashboard/cqc-dashboard.service.ts:47`, `careflow-api/src/cqc-dashboard/cqc-dashboard.service.ts:698-712`
- **Current behaviour:**
  - **Denominators.** "Improvement actions done X of Y" divides actions *completed* in the period, including actions raised before it, by actions *raised* in the period (`CqcReportsPage.tsx:149-150,185`). The tile can read "12 of 5".
  - **Cancelled inspections.** Report actions include actions from CANCELLED inspections (`service :646-657` has no status filter). The dashboard excludes them (`:387-394`), so the two screens disagree.
  - **Time zone.** Months are bucketed by UTC (`monthOf` uses `toISOString`, `:47`). Records created between 00:00 and 01:00 BST on the 1st land in the previous month.
  - **Latest badge.** The summary "Latest" badge shows "None in this period" when the newest inspection was a focused one with no overall rating, even though rated inspections exist in the period (`:148,172`).
- **Root cause:** Report maths is spread across the client and the service, with no shared metric definitions (see QM-EVD-07) and no organisation time-zone handling.
- **Why it matters:** Wrong percentages in board reports.
- **Enterprise fix:** Move every report figure into the server-side metrics layer. Define "action completion rate" as a cohort (actions raised in the period, and how many of them were done on time). Exclude cancelled inspections consistently. Bucket by the organisation's operational time zone (already available in `OrganisationGeneralSettingsService.getOperationalTimezone`). Make "latest rating" the newest *rated* inspection per location.
- **Acceptance criteria:**
  - [ ] Done can never exceed raised in the cohort tile.
  - [ ] Dashboard and reports give identical action counts for the same period and filters.
  - [ ] A record created at 00:30 BST on 1 June is counted in June.
  - [ ] Unit tests cover each case.
- **Related:** QM-EVD-07, QM-EVD-19
- **Verified:** code-read

### QM-EVD-21 — Model published CQC ratings properly and compare them with mock and internal ratings
- **Severity:** High
- **Capability:** regulatory
- **Where:** `careflow-api/prisma/schema.prisma:7942-7943`, `careflow-api/src/cqc-evidence-pack/cqc-evidence-pack-context.service.ts:156-160`, `careflow-api/src/cqc-dashboard/cqc-dashboard.service.ts:362-501`
- **Current behaviour:** The only published-rating data is `cqcRating` / `cqcRatingStatus` on a location (`schema.prisma:7942-7943`): one overall value, typed in by hand. It has no rating date, no key-question ratings, no report link and no history, and nothing syncs it from CQC (no CQC API client found in `src/`). The CQC dashboard never reads it. The only consumer is the pack's service-details table (`pack-context:156-160`). Users can't see "mock says RI, CQC published Good (2023)" or how far the self-assessment is from the regulator's view.
- **Root cause:** Published ratings were added as a branch attribute for display, not as a first-class time-series entity in the CQC domain.
- **Why it matters:** Comparing self-assessment with published ratings is the main use of a mock inspection dashboard. The competitor shows mock, internal and published ratings side by side (`reference/care-compliance-in-10/README.md:258,273`). Stale or wrong manual ratings also end up in packs sent to CQC.
- **Enterprise fix:**
  1. Add `CqcPublishedRating` (locationId, cqcLocationId, publishedAt, overall, per-key-question ratings, reportUrl, source API/MANUAL, fetchedAt).
  2. Add a `CqcPublicApiSyncJob` that pulls ratings for each `cqcLocationId` from CQC's public syndication API on a schedule, with manual override and audit.
  3. Add a dashboard panel per location comparing published, latest mock and internal ratings per key question, flagging gaps of two or more bands, plus a portfolio distribution.
  4. The pack shows the published rating date and source.
- **Acceptance criteria:**
  - [ ] For a location with a CQC id, the sync stores the published overall and key-question ratings with date.
  - [ ] The dashboard shows published against mock per key question, with the dates.
  - [ ] Manual edits are audited and labelled as manual.
- **Related:** QM-EVD-04, SCO
- **Verified:** code-read (absence of a CQC API client verified by searching `src/` for `cqc.org.uk` and `CQC_API`)

### QM-EVD-22 — Drive frontend labels and filters from the framework API, not hard-coded maps
- **Severity:** Medium
- **Capability:** configuration
- **Where:** `careflow-admin/src/features/cqc-mock-inspection/labels.ts:45-63`, `careflow-admin/src/features/cqc-dashboard/labels.ts:3`, `careflow-admin/src/features/cqc-evidence/pages/CqcEvidencePage.tsx:400-418`, `careflow-admin/src/features/cqc-dashboard/pages/CqcReportsPage.tsx:218-222`, `careflow-admin/src/features/cqc-dashboard/pages/CqcReportsPage.tsx:320-324`, `careflow-admin/src/features/cqc-dashboard/pages/CqcDashboardPage.tsx:280`, `careflow-api/src/cqc-evidence/cqc-framework.service.ts:39-43`
- **Current behaviour:** The backend is framework-versioned. Categories and key questions come from `CqcFrameworkVersion`, and the seed note anticipates a version 2 adult social care framework. The frontend hard-codes six categories (`CATEGORY_LABEL`, `labels.ts:56-63`), source types (`:45-54`) and five key questions (`KEY_QUESTION_LABEL`):
  - The evidence page category filter lists the hard-coded six (`CqcEvidencePage.tsx:406-418`).
  - The reports category breakdown iterates over them and silently drops any category not in the map from the total (`CqcReportsPage.tsx:320-324`).
  - The reports chart only plots the hard-coded key-question codes (`:218`).
- **Root cause:** UI labels were duplicated as constants instead of read from `GET /cqc-evidence/framework` (`categories`, `keyQuestions`).
- **Why it matters:** When the framework changes (CQC is consulting on replacing quality statements), filters, charts and reports break or under-report with no warning.
- **Enterprise fix:** Add a `useCqcFramework()` hook (react-query, long staleTime) and take every label, category list and key-question list from it. Keep source-type labels server-provided too (add `sourceTypes` to the framework response). Delete the constant maps.
- **Acceptance criteria:**
  - [ ] Adding a seventh category to the seed makes it appear in the evidence filter and the reports breakdown without frontend changes.
  - [ ] A component test renders with a mocked framework of different codes.
- **Related:** UX, SCO
- **Verified:** code-read

### QM-EVD-23 — Remove per-request full scans and add caching for framework, visibility and dashboard aggregates
- **Severity:** Medium
- **Capability:** performance
- **Where:** `careflow-api/src/cqc-evidence/cqc-evidence.service.ts:132-151`, `careflow-api/src/cqc-evidence/cqc-evidence.service.ts:225-231`, `careflow-api/src/cqc-evidence/cqc-framework.service.ts:48-90`, `careflow-api/src/cqc-dashboard/cqc-dashboard.service.ts:195-211`, `careflow-api/src/cqc-dashboard/cqc-dashboard.service.ts:580-597`, `careflow-api/src/cqc-evidence-pack/cqc-evidence-pack.service.ts:378-386`, `careflow-admin/src/features/cqc-evidence/hooks.ts:50-56`, `careflow-admin/src/app/query-client.ts:24`
- **Current behaviour:**
  - **`visibleWhere`** (called by every list, detail, overview, export and dashboard section) runs `SELECT DISTINCT sourceId` over all survey evidence, then a per-survey access check, plus a scan of all out-of-scope locations (`:135-148`). One dashboard request calls it at least twice (`overview` and `evidenceWhere`, `cqc-dashboard.service.ts:201-202`), and reports call it again.
  - **`framework.active()`** re-reads the full framework with nested includes on every request.
  - **Data volume.** `overview` loads every evidence-statement link into memory (`:225-231`). The evidence report loads every evidence row since `from` plus every CURRENT row to tally in JS (`:588-597`).
  - **Pack policies.** `policiesFor` calls `policies.getById` once per policy (N+1, pack `:382-386`).
  - **Stale dashboard.** Evidence writes invalidate the evidence and mock queries but not `['cqc-dashboard']` (`hooks.ts:50-56`). With a 30-second staleTime (`query-client.ts:24`), the dashboard shows old numbers after an edit.
- **Root cause:** Aggregates are computed on read, with no read models, no caching and no group-by queries.
- **Why it matters:** Latency grows with evidence and survey volume across a large provider, and users see contradictory numbers right after editing.
- **Enterprise fix:**
  1. Cache the active framework in memory with invalidation on seed or version change.
  2. Replace the survey-access scan with a join on a precomputed `survey_result_access` table, or move the restriction into evidence (`restrictedToRoleIds`).
  3. Use the location join (QM-EVD-18).
  4. Compute counts with `groupBy` / SQL aggregates.
  5. Maintain a `CqcStatementCoverage` read model updated on evidence events (it also feeds QM-EVD-19 snapshots).
  6. Batch policy visibility.
  7. Invalidate `cqcDashboardKeys.all()` on every evidence, mock or notification mutation.
- **Acceptance criteria:**
  - [ ] Dashboard p95 stays under 500 ms with 50k evidence rows and 2k surveys in a seeded benchmark.
  - [ ] The framework is read from the database at most once per cache period.
  - [ ] After adding evidence, the dashboard reflects it on next view without waiting for staleTime.
- **Related:** QM-EVD-18, QM-EVD-19
- **Verified:** code-read

### QM-EVD-24 — Consolidate the two evidence export paths and fix the simple export's audit record
- **Severity:** Low
- **Capability:** governance
- **Where:** `careflow-api/src/cqc-evidence/cqc-evidence.controller.ts:69-84`, `careflow-api/src/cqc-evidence/cqc-evidence.service.ts:555-588`, `careflow-api/src/cqc-evidence/cqc-evidence-export.util.ts:152-235`, `careflow-api/src/cqc-evidence-pack/cqc-evidence-pack.service.ts:118-300`
- **Current behaviour:** `GET /cqc-evidence/export` produces a basic PDF/CSV through `buildEvidencePdf`: no page numbers, no contents, no protective marking, policies or service details (`export.util:152-235`). `GET /cqc-evidence-pack` produces a much richer pack. Both are audited under the same action, `CQC_EVIDENCE_EXPORTED`. The simple export stores the statement id as `recordId` under `recordType: 'CqcEvidence'` (`service :572-573`). Two formats of "CQC evidence" can go to inspectors with different contents.
- **Root cause:** The pack was added beside the original export instead of replacing it.
- **Why it matters:** Inconsistent outputs and misleading audit records.
- **Enterprise fix:** Keep CSV as a pack format option and retire the separate PDF renderer. Route every export through the pack service and job (QM-EVD-09, QM-EVD-10) with distinct audit actions per format and a correct `recordType`.
- **Acceptance criteria:**
  - [ ] One export service and one PDF renderer.
  - [ ] Audit rows for exports reference the pack record.
  - [ ] The old endpoint either redirects to the pack or is removed with a frontend update.
- **Related:** QM-EVD-10
- **Verified:** code-read

### QM-EVD-25 — Fold module-specific "CQC evidence" exports (body map, initial assessment) into the evidence library
- **Severity:** Medium
- **Capability:** core
- **Where:** `careflow-api/src/body-map/body-map.service.ts:1212-1241`, `careflow-api/src/body-map/body-map.controller.ts:114-115`, `careflow-api/src/initial-assessments/initial-assessments.controller.ts:306-315`
- **Current behaviour:** Body map (`cqcEvidenceForRecord`, format `cqc-evidence-record-v1`, which includes the service user's name, date of birth and number) and initial assessments (`GET :submissionId/cqc-evidence`, "CQC evidence bundle (JSON)") each produce their own CQC evidence exports. These aren't linked to quality statements, don't appear in the library or coverage, and aren't included in the pack.
- **Root cause:** No shared evidence contract existed (QM-EVD-01), so modules built their own.
- **Why it matters:** Evidence is scattered, inspectors get inconsistent formats, and personal data leaves the system through paths outside the pack's controls (QM-EVD-11).
- **Enterprise fix:** Implement these as `EvidenceSourceAdapter`s (QM-EVD-01). Body map governance metrics and initial-assessment timeliness are captured as aggregated, statement-linked evidence (e.g. Safe: safeguarding; Responsive: assessment). Individual-record exports stay as clinical exports under their own permissions, not labelled "CQC evidence".
- **Acceptance criteria:**
  - [ ] Body map and initial-assessment aggregates show as evidence linked to statements.
  - [ ] Per-person exports are no longer branded or formatted as CQC evidence.
  - [ ] Exports with personal data go through the redaction and audit controls.
- **Related:** QM-EVD-01, QM-EVD-11
- **Verified:** code-read

### QM-EVD-26 — Make evidence page drill-down shareable and complete (URL filters, date range, debounced search)
- **Severity:** Low
- **Capability:** UX
- **Where:** `careflow-admin/src/features/cqc-evidence/pages/CqcEvidencePage.tsx:190-203`, `:206-219`, `:370-376`, `careflow-api/src/cqc-evidence/dto/cqc-evidence.dto.ts:244-254`
- **Current behaviour:** Filters (branch, statement, key question, type, category, status, search) live in component state (`:195-203`). Only `add`, `open` and `from` are read from the URL (`:190`). Dashboard links can't land on a filtered view, filters are lost on refresh, and views can't be shared. The API supports `from`/`to` date filters (`dto:244-254`), but the page has no date controls. Search fires a request on every keystroke (`:370-376` → `useEvidenceList` with `search` in the key) with no debounce. There are no saved views and no bulk actions (bulk reassign, archive, set review date).
- **Root cause:** Page state isn't modelled as route search params, and list features were built for small volumes.
- **Why it matters:** Drill-down from the dashboard and reports doesn't work (QM-EVD-06), and the page doesn't scale to large libraries.
- **Enterprise fix:** Define a TanStack Router search schema for all filters (including `from`, `to`, `ownerId` and `quality`), debounce search by 300 ms, add saved views per user, add bulk actions backed by a `PATCH /cqc-evidence/bulk` endpoint with per-item permission checks and audit, and add CSV export of the current filter.
- **Acceptance criteria:**
  - [ ] Copying the URL reproduces the exact filtered list.
  - [ ] Typing "medication" sends at most one request after the pause.
  - [ ] A date range filter is available.
  - [ ] Bulk archive of 20 items writes 20 audit rows.
- **Related:** QM-EVD-06, UX
- **Verified:** code-read

### QM-EVD-27 — Use one permission evaluator in dashboard and pack services; scope inspector access and mock-inspection links
- **Severity:** Medium
- **Capability:** security
- **Where:** `careflow-api/src/cqc-dashboard/cqc-dashboard.service.ts:20`, `:76-81`, `careflow-api/src/cqc-evidence-pack/cqc-evidence-pack-context.service.ts:24`, `:63-68`, `careflow-api/src/cqc-evidence-pack/cqc-evidence-pack.service.ts:146-148`, `careflow-api/src/common/guards/permissions.guard.ts:42-44`, `careflow-api/src/cqc-evidence/cqc-evidence.service.ts:361-363`, `careflow-api/prisma/seed.ts:801`
- **Current behaviour:**
  - **Duplicated checks.** Permission checks are reimplemented three ways. The dashboard and pack-context services hard-code the `'Super Admin'` role string. The pack's policy inclusion uses `user.permissions.includes('policies.read')` with no Super Admin bypass (`:148`), unlike the guard (`permissions.guard.ts:42-44`).
  - **Mock inspection link.** `create` accepts any `mockInspectionId` that exists (`:361-363`), with no branch-scope check. A branch-restricted manager can attach evidence to another branch's inspection, and it then appears in that inspection's topic-filtered pack.
  - **Inspector access.** The `CQC Inspector` role has standing read and export of all evidence (`seed.ts:801`), with no time-boxing, location restriction or purpose recording.
- **Root cause:** No central authorisation service (`can(user, permission, resource?)`) is shared by guards and services, and external-access roles have no expiry model.
- **Why it matters:** Inconsistent access decisions (Super Admin packs silently miss policies if the permission array isn't fully populated), cross-branch data contamination, and permanent regulator access to provider data beyond an inspection window.
- **Enterprise fix:**
  1. Add an `AuthorizationService` used by guards and services, with resource-aware checks (location scope).
  2. Validate the `mockInspectionId` scope in `create`.
  3. Model external inspector access as time-limited grants (`ExternalAccessGrant`: user, locations, from/to, purpose, approvedBy) enforced in scope resolution and audited, revoked automatically at expiry.
- **Acceptance criteria:**
  - [ ] There are no role-name string checks in the CQC services.
  - [ ] Linking evidence to an inspection outside the user's scope returns 403.
  - [ ] An inspector grant expires and access is refused afterwards, verified by a test.
- **Related:** QM-EVD-08, GOV
- **Verified:** code-read; whether the Super Admin `permissions` array lacks `policies.read` is inferred (it depends on how the JWT permission array is built)

### QM-EVD-28 — Add unit and e2e coverage for evidence CRUD, scope rules, uploads and exports
- **Severity:** Medium
- **Capability:** testing
- **Where:** `careflow-api/src/cqc-evidence/cqc-evidence-access.spec.ts:1-35`, `careflow-api/src/cqc-evidence/cqc-evidence.service.ts:161-177`, `:352-467`, `:471-550`, `careflow-api/src/cqc-evidence/cqc-evidence-upload.util.ts:51-68`, `careflow-api/src/cqc-evidence/cqc-evidence-export.util.ts:84-88`, `careflow-api/test/` (no CQC e2e spec)
- **Current behaviour:** `CqcEvidenceService` has one 35-line spec covering only survey-result visibility (`cqc-evidence-access.spec.ts`). No tests cover:
  - `create` / `update` (status transitions, survey-period lock, statement relinking that keeps older-framework links);
  - `assertWritableBranches`;
  - attachments add, read and remove;
  - `export`;
  - `assertCqcEvidenceUpload` (magic bytes, MIME mismatch, size);
  - `csvCell` formula-injection neutralisation.

  A search for these function names across `*.spec.ts` finds only `keepActionLinks` (in `surveys/survey-actions.spec.ts`). `careflow-api/test/` has no CQC e2e spec. The dashboard and pack services do have unit tests.
- **Root cause:** Tests were written per feature slice (survey capture, pack, dashboard), not for the evidence service's core contract.
- **Why it matters:** Branch scope, upload validation and CSV injection are security-relevant and can regress silently.
- **Enterprise fix:** Add a `cqc-evidence.service.spec.ts` covering every public method and scope rule. Add `cqc-evidence-upload.util.spec.ts` and `cqc-evidence-export.util.spec.ts` (CSV injection, Latin-1 handling). Add an e2e suite (`test/cqc-evidence.e2e-spec.ts`) against a test database covering permissions per role (Admin, Manager, Care Coordinator, CQC Inspector), branch-restricted users, and the pack download for each format.
- **Acceptance criteria:**
  - [ ] Line coverage of 90% or more for `cqc-evidence.service.ts`, `cqc-evidence-upload.util.ts` and `cqc-evidence-export.util.ts`.
  - [ ] The e2e suite asserts 403/404 for out-of-scope evidence and a missing permission.
  - [ ] The CSV test asserts that `=cmd` is neutralised.
- **Related:** GOV, UX
- **Verified:** code-read (searched spec files)

## Out of scope / noticed elsewhere
- The schema has no tenant or organisation column on any model (searching `schema.prisma` for `organisationId` / `tenantId` finds nothing); multi-tenancy is assumed to be one database per tenant. `careflow-api/prisma/schema.prisma` (GOV)
- Pack key data uses `EmployeeCompliance.status` VALID/EXPIRING_SOON as stored. If the status isn't recomputed nightly, training and DBS percentages go stale. `careflow-api/src/cqc-evidence-pack/cqc-evidence-pack-context.service.ts:424-431` (GOV)
- Mock inspection comparison uses `averageComparison` on percentages; the scoring correctness of mock inspections themselves belongs to SCO. `careflow-api/src/cqc-mock-inspection/cqc-mock-inspection-scoring.util.ts` (SCO)
- Notification "overdue" on the dashboard counts only DRAFT/READY past due; late-submitted notifications aren't flagged as a compliance breach. `careflow-api/src/cqc-dashboard/cqc-dashboard.service.ts:533` (NOT)
- Quality audit templates carry only `keyQuestionCode`, with no statement mapping. `careflow-api/src/quality-audits/quality-audits.service.ts:65` (AUD)
- `/compliance` RAG thresholds and the overall average are hard-coded client-side. `careflow-admin/src/features/compliance/compliance-score.ts:17-23` (UX/GOV)
