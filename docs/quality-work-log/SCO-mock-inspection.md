# Review: SCO (mock inspection engine and scoring)

## Area overview

How it works today, end to end:

- **Framework data.** CQC's Single Assessment Framework (SAF) lives in `careflow-api/prisma/seed-data/cqc-framework/saf-v1.json`: 5 key questions, 34 quality statements, 6 evidence categories and a `scoring` block. `prisma/seeds/cqc-framework.seed.ts` and `prisma/seed-lib/cqc-framework.ts` seed it into `CqcFrameworkVersion` / `CqcKeyQuestion` / `CqcQualityStatement` / `CqcEvidenceCategory` (`prisma/schema.prisma:17709-17800`). The scoring rules are stored as JSON in `CqcFrameworkVersion.scoringRules` (`schema.prisma:17724`).
- **Ready-made library.** There are 24 templates (`prisma/seed-data/mock-inspection-library/MI-001..024.json`), plus `library.json` (groups and sources) and `statement-guidance.json` (2 core questions for each statement). `prisma/seed-lib/mock-inspection-library.ts:308-371` merges them, and `prisma/seeds/mock-inspection-library.seed.ts:21-86` upserts them into the global `CqcMockInspectionTemplate` table (`schema.prisma:18001-18024`). `prisma/scripts/seed-mock-inspection-library.ts` is the standalone runner.
- **Engine.** The engine is `careflow-api/src/cqc-mock-inspection/cqc-mock-inspection.service.ts`, exposed by `cqc-mock-inspection.controller.ts` (`/cqc-mock-inspections`, guarded by `cqc_mock_inspection.read|manage`).
  - `create()` (`service.ts:1256-1377`) takes the active framework and an optional template. It snapshots each statement's evidence metadata (`evidenceSnapshot`, `service.ts:497-567`) and its questions (`questions`), and copies the global check-scoring settings into `checkScoring` (`service.ts:1331`).
  - `scoreStatement()` (`service.ts:1424-1534`) saves Met / Partially met / Not met answers. When a statement has checks, its 1–4 score is derived by `scoreFromChecks` (`cqc-mock-inspection-scoring.util.ts:250-292`), and any manual score is ignored.
  - Key question and overall ratings come from `keyQuestionResult` / `inspectionResult` (`scoring.util.ts:303-407`), which use bands, limiters and overall rules from the seed.
  - `complete()` freezes the result JSON (`service.ts:1604-1676`). `cancel()` sets CANCELLED (`service.ts:1678-1698`). There is no reopen.
  - `refreshEvidence()` re-snapshots evidence on in-progress **and completed** inspections (`service.ts:1561-1601`).
- **Comparison, report and actions.**
  - `comparison()` compares an inspection with the latest earlier completed inspection for the same `locationId` (`service.ts:953-986`, `cqc-mock-inspection-compare.util.ts`).
  - `export()` renders a PDF (`service.ts:1158-1252`, `cqc-mock-inspection-pdf.util.ts`).
  - Improvement actions (`CqcMockInspectionAction`, OPEN/DONE) can be assigned to employees. Staff complete them through `/my-cqc-actions` (`cqc-mock-actions-my.controller.ts`), which matches the login to an employee by email.
- **Admin UI.** The admin UI is in `careflow-admin/src/features/cqc-mock-inspection`:
  - list (`pages/MockInspectionsPage.tsx`)
  - workspace (`pages/MockInspectionPage.tsx`, `components/StatementPanel.tsx`, `components/StatementChecks.tsx`)
  - ready-made library (`pages/ReadyMadeInspection*.tsx`)
  - settings (`pages/MockInspectionSettingsPage.tsx`)
  - actions (`components/ActionsSection.tsx`)
  - My CQC actions (`my-actions/MyCqcActionsPage.tsx`)
  - Routes are at `careflow-admin/src/router.tsx:2298-2333` and `2930-2934`.

**Fidelity check of the seed against CQC's published SAF.** I checked all 34 statement titles in `saf-v1.json` against CQC's published list as I know it from domain knowledge (cqc.org.uk was not opened in this review).
- All 34 titles and their assignment to key questions match: Safe 8, Effective 6, Caring 5, Responsive 7, Well-led 8. "Learning, improvement and innovation" and "Environmental sustainability – sustainable development" are spelled as CQC spells them.
- The six evidence categories match CQC's names.
- The scale labels match CQC's labels ("significant shortfalls / some shortfalls / good standard / exceptional standard").
- The bands (25–38 / 39–62 / 63–87 / >87), the two limiters and the overall aggregation rules match CQC's "How we reach a rating" as I know it.
- The real defects are in four places rather than in the titles:
  - **how scores are produced:** checklists, no judgement, no evidence categories;
  - **when ratings are produced:** partial coverage, topic inspections;
  - **verification and transition status:** the seed marks 9 titles and the whole scoring block "unverified";
  - **library content:** home care only, and thin.

---

### QM-SCO-01 — Stop checklists from mechanically producing "Exceptional standard" (4) and Outstanding
- **Severity:** Critical
- **Capability:** regulatory
- **Where:** `careflow-api/src/cqc-mock-inspection/cqc-mock-inspection-scoring.util.ts:207-215,250-292`, `careflow-api/src/cqc-mock-inspection/cqc-mock-inspection.service.ts:1458-1509`, `careflow-api/prisma/seed-data/mock-inspection-library/statement-guidance.json` (every statement), `careflow-admin/src/features/cqc-mock-inspection/help.tsx:139-147`
- **Current behaviour:**
  - Every statement has 2 core questions in `statement-guidance.json`, and topic templates also have 2 per statement.
  - The questions are baseline compliance questions, for example "Are safety incidents reported and investigated?" and "Is consent obtained before care is provided?".
  - With the default settings (`DEFAULT_CHECK_SCORING`, `scoring.util.ts:208-215`, score4Percent = 100), answering both questions "Met" gives a score of **4 = "Exceptional standard"** (`scoring.util.ts:283-290`).
  - Answering all 68 checks of MI-001 "Met" gives every key question 100%, so every key question and the overall rating are **Outstanding**.
  - The help text tells users "All met gives 4" (`help.tsx:143-144`).
  - The test suite asserts this as intended behaviour: `cqc-mock-inspection-scoring.util.spec.ts:344` ("scores 4 only when every check is met").
- **Root cause:** The model treats "share of compliance checks met" as the same thing as CQC's quality score. In CQC's SAF, a 3 means the expected (good) standard is met. A 4 needs positive evidence of exceptional, innovative, people-led practice beyond the baseline. The model has no concept of "expected standard" versus "exceptional", so the top of the scale is reachable by ticking baseline boxes.
- **Why it matters:** A registered manager can see "Outstanding" for a service that only meets basic compliance, and may prepare for (or report to a board or commissioner) a rating CQC will never give. This is a wrong regulatory outcome. Any buyer with CQC expertise who tests the tool will see it at once.
- **Enterprise fix:**
  1. Redesign statement scoring as a two-layer model.
     - (a) The checklist determines whether the expected standard is met. All met caps the score at 3, partial gives 2, and significant gaps give 1.
     - (b) A 4 needs an explicit "exceptional practice" assessment: per-statement Outstanding descriptors in the library (new `outstandingIndicators[]` in `statement-guidance.json` / template statements). At least one linked evidence item of an Outstanding-supporting category, and a mandatory reviewer rationale, are required.
  2. Add a `scoreBasis` enum (`CHECKLIST_CAPPED`, `REVIEWER_JUDGEMENT`) and `rationale` to `CqcMockInspectionStatement`.
  3. Change `scoreFromChecks` to return `{ expectedStandard: MET|PARTLY|NOT_MET, suggestedScore ≤ 3 }`.
  4. Move "points / %" settings into a per-framework `CheckScoringPolicy` whose maximum derived score is 3 (see QM-SCO-15).
  5. Migrate existing in-progress inspections. Mark completed inspections' stored results with `scoringModelVersion: 1` and show them flagged as "legacy scoring".
  6. Update the help text and tests.
- **Acceptance criteria:**
  - [ ] Answering every check "Met" with no reviewer judgement produces a statement score of 3, never 4.
  - [ ] A score of 4 cannot be saved without a rationale and at least one linked evidence item; the API returns 400 otherwise.
  - [ ] An all-Met MI-001 produces Good on every key question and Good overall.
  - [ ] Stored results record the scoring model version, and old results are labelled in the UI and PDF.
  - [ ] Unit tests cover the cap, the 4-with-rationale path and migration.
- **Related:** QM-SCO-05, QM-SCO-06, QM-SCO-10, QM-SCO-15
- **Verified:** code-read + traced through call path (`scoreStatement` → `scoreFromChecks` → `inspectionResult`). CQC's meaning of 4 is from domain knowledge (inferred).
- **Lead check:** Confirmed in code: `cqc-mock-inspection-scoring.util.ts:276-290` gives 4 when every check is Met, and `cqc-mock-inspection.service.ts:1462-1475` ignores the manual score when a statement has checks.

### QM-SCO-02 — Give an overall rating only for a full assessment, not for topic deep dives that touch all five key questions
- **Severity:** Critical
- **Capability:** regulatory
- **Where:** `careflow-api/src/cqc-mock-inspection/cqc-mock-inspection-scoring.util.ts:369-407` (esp. `390-393`), `careflow-api/src/cqc-mock-inspection/cqc-mock-inspection.service.ts:670-686,1620-1632`, `careflow-api/prisma/seed-data/mock-inspection-library/MI-014.json`, `MI-018.json`, `careflow-admin/src/features/cqc-mock-inspection/components/TemplateDetail.tsx:37`, `pages/ReadyMadeInspectionPage.tsx:269`
- **Current behaviour:**
  - `overallApplies` is true when the inspection has **at least one statement in every key question** (`scoring.util.ts:390-393`), and `templates()` sets `givesOverallRating` by the same test (`service.ts:684-686`).
  - MI-014 "Mental capacity and consent" covers 5 statements, one per key question (EFFECTIVE_CONSENT, CARING_INDEPENDENCE_CHOICE, SAFE_INVOLVING_PEOPLE_RISKS, RESPONSIVE_PROVIDING_INFORMATION, WELL_LED_GOVERNANCE). MI-018 "Learning disability and autism" covers 7 statements across all 5.
  - Both are advertised in the UI as "Gives an overall rating" (`TemplateDetail.tsx:37`).
  - Completing MI-014 with 10 "Met" answers gives an overall rating of Outstanding, from 5 of 34 statements.
- **Root cause:** Whether an overall rating applies is inferred from key-question coverage rather than from assessment scope. The model has no explicit notion of assessment type (full, focused, topic) or of statement coverage.
- **Why it matters:** A 90-minute deep dive produces a headline overall CQC rating that appears on the list page (`service.ts:628`), in the PDF hero block and in comparisons. Managers and boards will read it as a whole-service rating. This is a wrong regulatory outcome.
- **Enterprise fix:**
  1. Add `assessmentScope` (`FULL | FOCUSED | TOPIC`) to `CqcMockInspectionTemplate` and `CqcMockInspection`. Set it from the library group, and set it to FULL for no-template inspections.
  2. Rule: an overall rating is calculated only when the scope is FULL **and** every statement of the framework is in the inspection (or carried forward, see QM-SCO-03).
  3. Pass the scope into `inspectionResult` instead of `frameworkKeyQuestionCodes`.
  4. Recalculate `givesOverallRating` from the scope.
  5. Backfill: null out `result.overall` for completed TOPIC inspections. Keep the original value in an audit `oldValues` entry, and add a "rating withdrawn: scope did not support an overall rating" note.
- **Acceptance criteria:**
  - [ ] MI-014 and MI-018 show "Rates its key questions only", and completing them produces `overall: null`.
  - [ ] Only a FULL inspection containing all 34 statements yields an overall rating.
  - [ ] Existing completed topic inspections no longer show an overall rating in the list, detail, PDF or comparison, and the change is audit-logged.
- **Related:** QM-SCO-03, QM-SCO-16
- **Verified:** code-read + traced (template JSON → `templates()` → `inspectionResult`).
- **Lead check:** Confirmed in code: `cqc-mock-inspection-scoring.util.ts:390-393` applies an overall rating when each key question has at least one statement; MI-014 (5 statements) and MI-018 (7 statements) both span all five key questions.

### QM-SCO-03 — Stop rating key questions from partial statement coverage; carry forward unassessed statements as CQC does
- **Severity:** High
- **Capability:** regulatory
- **Where:** `careflow-api/src/cqc-mock-inspection/cqc-mock-inspection-scoring.util.ts:303-350`, `careflow-api/src/cqc-mock-inspection/cqc-mock-inspection.service.ts:829-844`, `careflow-admin/src/features/cqc-mock-inspection/pages/MockInspectionPage.tsx:66-81`, `careflow-api/src/cqc-mock-inspection/cqc-mock-inspection-pdf.util.ts:615-640`
- **Current behaviour:**
  - `keyQuestionResult` computes a percentage from the **scored statements only** (`max = given.length * top`, `scoring.util.ts:316-318`) and assigns a band rating as soon as one statement is scored.
  - The key question card shows, for example, "1/8 scored · 100%" with an **Outstanding** badge (`MockInspectionPage.tsx:67-77`).
  - In topic templates a key question is often represented by one statement. For example, MI-006 rates Effective from EFFECTIVE_ASSESSING_NEEDS alone. Two Met checks make Effective "Outstanding", and that rating is frozen on completion.
- **Root cause:** No coverage threshold, and no carry-forward model. In CQC's SAF, an assessment that looks at only some statements combines new scores with the **previous scores** of the statements not looked at to produce the key question rating. CareFlow treats the subset as the whole key question.
- **Why it matters:** Ratings shown mid-inspection and on topic inspections overstate or understate key questions. Managers may act on a "Safe: Outstanding" built from 2 of 8 statements.
- **Enterprise fix:**
  1. Add carry-forward. When an inspection is created, record for each framework statement not in scope the latest completed score for the same location: `CqcMockInspectionCarriedScore(inspectionId, statementId, score, sourceInspectionId, scoredAt)`.
  2. Compute key question ratings from in-scope scores plus carried scores. Show provenance, for example "5 assessed, 3 carried from MI 'Full Nov 2026'".
  3. Without carry-forward data, show a percentage but **no rating** until coverage reaches a configurable minimum (default: all statements of that key question).
  4. Label live, incomplete results "provisional" in the UI and PDF.
- **Acceptance criteria:**
  - [ ] A key question with fewer than all statements scored and no carried scores shows "Provisional, n of m scored" and no rating badge.
  - [ ] A topic inspection's key question rating uses carried-forward scores, and the UI and PDF list which statements were carried and from which inspection.
  - [ ] Tests cover carry-forward selection (same location, latest completed, same framework or a mapped statement code).
- **Related:** QM-SCO-02, QM-SCO-16
- **Verified:** code-read. The CQC carry-forward rule is from domain knowledge (inferred).

### QM-SCO-04 — Make a completed inspection's evidence snapshot immutable (refresh currently rewrites the record behind frozen ratings)
- **Severity:** Critical
- **Capability:** data integrity
- **Where:** `careflow-api/src/cqc-mock-inspection/cqc-mock-inspection.service.ts:1557-1601` (esp. `1567-1570`, `1580-1590`), `careflow-admin/src/features/cqc-mock-inspection/components/StatementPanel.tsx:73-84,104-118`, `careflow-admin/src/features/cqc-mock-inspection/pages/MockInspectionPage.tsx:129-130,213-215`, `careflow-api/src/cqc-mock-inspection/cqc-mock-inspection.service.ts:107-119`, `careflow-api/src/cqc-mock-inspection/cqc-mock-inspection.service.spec.ts:654`
- **Current behaviour:**
  - `refreshEvidence` accepts COMPLETED inspections and **overwrites** `evidenceSnapshot` and `snapshotAt` on every statement (`service.ts:1567-1590`).
  - The admin UI calls it automatically for a completed inspection whenever evidence is saved (`StatementPanel.tsx:104-107`), and even whenever the evidence detail dialog is **closed** (`StatementPanel.tsx:113-118`, "Files may have been attached or removed"). Simply opening and closing a piece of evidence therefore rewrites the evidence record of a completed inspection.
  - The frozen ratings stay the same, so the PDF and detail then show ratings next to evidence that did not exist, or was different, when the scores were given.
  - The snapshot holds only metadata (`SnapshotItem`, `service.ts:107-119`). "Open" shows the **live** evidence by id (`StatementPanel.tsx:111-124`), so even an untouched snapshot does not preserve content or attachments.
  - The spec asserts the overwrite as intended (`service.spec.ts:654`).
- **Root cause:** "Snapshot" is a mutable column on the statement row, not an immutable version. Completion does not seal the evidence state, and evidence itself has no versioning to reference.
- **Why it matters:** The audit trail of "what we knew when we rated" is lost. In a dispute, governance review or real inspection, the provider cannot show the basis for a past mock rating. The record silently changes after sign-off.
- **Enterprise fix:**
  1. Introduce `CqcMockEvidenceSnapshot(id, inspectionId, takenAt, takenById, reason)` with `CqcMockEvidenceSnapshotItem(snapshotId, statementId, evidenceId, evidenceVersionId, title, category, period, attachmentHashes[])`. This depends on EVD adding evidence versioning (`CqcEvidenceVersion`).
  2. In-progress refreshes create a new snapshot version. The statement points at `currentSnapshotId`, and history stays queryable.
  3. On `complete()`, seal the snapshot (`sealedAt`) and reject `refreshEvidence` for COMPLETED inspections.
  4. "Open" on a sealed item shows that evidence version and its attachments as they were.
  5. Where post-completion evidence is useful, offer "Compare with current evidence" as a read-only diff, never a rewrite.
  6. Remove the auto-refresh on dialog close.
  7. Data repair: flag completed inspections whose `snapshotAt > completedAt` as "evidence record modified after completion" in an audit report.
- **Acceptance criteria:**
  - [ ] `POST /:id/refresh-evidence` on a COMPLETED inspection returns 400.
  - [ ] Opening or closing an evidence dialog on any inspection performs no write.
  - [ ] A completed inspection's detail and PDF show the evidence versions sealed at completion, even after the evidence is edited or archived.
  - [ ] Completed inspections with `snapshotAt > completedAt` are reported by a one-off integrity script.
- **Related:** EVD (evidence versioning), QM-SCO-12
- **Verified:** code-read + traced through call path (EvidenceDetailDialog onOpenChange → `takeEvidenceAgain` → `useRefreshMockEvidence` → `refreshEvidence`).
- **Lead check:** Confirmed in code: `refreshEvidence` (`cqc-mock-inspection.service.ts:1561-1590`) accepts `COMPLETED` and overwrites `evidenceSnapshot` on every statement.

### QM-SCO-05 — Let reviewer judgement shape scores and ratings: override with rationale, plus working strengths/concerns/notes
- **Severity:** High
- **Capability:** core
- **Where:** `careflow-api/src/cqc-mock-inspection/cqc-mock-inspection.service.ts:1463-1477`, `careflow-admin/src/features/cqc-mock-inspection/components/StatementPanel.tsx:250-266,343-370`, `careflow-admin/src/features/cqc-mock-inspection/api.ts:253-254`, `careflow-api/src/cqc-mock-inspection/cqc-mock-inspection-pdf.util.ts:1128-1132`, `careflow-api/src/cqc-mock-inspection/cqc-mock-inspection-scoring.util.ts:352-363`
- **Current behaviour:**
  - When a statement has checks (all 34 do), any `score` sent is silently ignored (`service.ts:1465`). The UI hides the 1–4 boxes (`StatementPanel.tsx:343`), so a reviewer cannot raise or lower a score.
  - `strengths`, `concerns` and `notes` exist in the API (`service.ts:1475-1477`), the type (`api.ts:253-254`) and the PDF (`pdf.util.ts:1130-1132`), but **no UI field captures them**. A grep of the feature finds no input, so the PDF sections are always empty.
  - Key question and overall ratings are pure aggregation (`scoring.util.ts:352-363`), with no professional-judgement adjustment.
- **Root cause:** Scoring is designed as a deterministic function of checklist answers. Judgement fields were modelled in the database but never wired into the workflow.
- **Why it matters:** CQC's own methodology lets inspectors apply professional judgement at statement and rating level. A mock tool that forbids judgement cannot rehearse the real process, gives managers no way to correct a score the checklist gets wrong, and produces reports without narrative findings. Inspectors' reports are narrative-led.
- **Enterprise fix:**
  1. Add `scoreOverride`, `overrideRationale` (required), `overriddenById` and `overriddenAt` to the statement. The effective score is the override, otherwise the derived score. Both are shown.
  2. At key question level, add a `ratingAdjustment` with mandatory rationale, limited to ±1 band, mirroring CQC rating principles. Store it in the result and audit it.
  3. Build UI sections for "Strengths", "Areas for improvement" and "Reviewer notes" per statement, plus an inspection-level summary narrative. Feed them into the PDF.
  4. Make strengths/concerns mandatory for scores of 1 or 4.
- **Acceptance criteria:**
  - [ ] A reviewer can override a derived score with a rationale. The audit log records derived score, override and rationale.
  - [ ] Strengths, concerns and notes can be entered and edited in the workspace, saved, and appear in the PDF.
  - [ ] A key question rating adjustment needs a rationale, is limited to one band, and is shown as "adjusted from X".
- **Related:** QM-SCO-01, QM-SCO-14, UX
- **Verified:** code-read (grep of `careflow-admin/src/features/cqc-mock-inspection` for strengths/concerns returns only type definitions).

### QM-SCO-06 — Make evidence quality and CQC evidence categories part of statement scoring
- **Severity:** High
- **Capability:** regulatory
- **Where:** `careflow-api/src/cqc-mock-inspection/cqc-mock-inspection.service.ts:782,817,1498-1509`, `careflow-api/prisma/schema.prisma:17784-17800,18027-18057`, `careflow-api/prisma/seed-data/cqc-framework/saf-v1.json:369-371`
- **Current behaviour:**
  - A statement flagged `gap: true` (no evidence, `service.ts:817`) can still be scored 4. So can a statement whose only evidence has `reviewOverdue`.
  - Evidence categories are stored on evidence (`categoryCode`), but scoring ignores them.
  - Nothing records which CQC evidence categories a statement needs for the service type. The seed note says CQC "stopped scoring evidence categories separately" (`saf-v1.json:370`), and that claim is marked unverified.
- **Root cause:** Evidence and scoring are separate concerns joined only by display. `CqcQualityStatement` has no per-sector "required evidence categories" mapping, and the score has no evidence-sufficiency input.
- **Why it matters:** CQC rates statements from evidence across specified categories (people's experience, staff feedback, observation and so on), and in adult social care people's experience carries particular weight. A mock that rates without checking evidence sufficiency teaches the wrong behaviour and overstates readiness.
- **Enterprise fix:**
  1. Add `CqcStatementEvidenceRequirement(frameworkVersionId, statementId, serviceType, categoryCode, priority)`, seeded from CQC's published sector evidence tables, with verification status.
  2. In `detail()`, compute per-statement category coverage (present / missing / overdue).
  3. Enforce scoring guards: a score of 3 or higher requires the priority categories to be present, or an explicit rationale; a score of 4 requires current (not overdue) evidence.
  4. Show coverage chips in `StatementPanel` and the PDF.
  5. Also resolve and document whether CQC still scores evidence categories, and adjust the model if needed.
- **Acceptance criteria:**
  - [ ] Each statement shows which required evidence categories are covered for the service type.
  - [ ] Saving 3 or higher on a statement missing a priority category needs a rationale. A score of 4 with only overdue evidence is rejected.
  - [ ] The PDF lists evidence-category coverage per statement.
- **Related:** QM-SCO-01, QM-SCO-07, QM-SCO-09, EVD
- **Verified:** code-read. CQC's per-category method is from domain knowledge (inferred).

### QM-SCO-07 — Close the framework verification gap: 9 statement titles and the whole scoring block are marked unverified, with no gate or user signal
- **Severity:** High
- **Capability:** governance
- **Where:** `careflow-api/prisma/seed-data/cqc-framework/saf-v1.json:8,88,109,116,165,179,221,242,277,284,370-371`, `careflow-api/prisma/schema.prisma:17759-17766`, `careflow-api/src/cqc-mock-inspection/cqc-mock-inspection-scoring.util.spec.ts:56`, `careflow-admin/src/features/cqc-mock-inspection` (no use of `verified`)
- **Current behaviour:**
  - The seed marks these 9 statements `"status": "unverified"`, sourced only from a vendor blog (`access-group`): Involving people to manage risks, Infection prevention and control, Medicines optimisation, Consent to care and treatment, Kindness compassion and dignity, Person-centred care, Listening to and involving people, Shared direction and culture, Capable compassionate and inclusive leaders.
  - The entire scoring block (bands, limiters, overall rules) is `unverified` because "cqc.org.uk could not be opened" (`saf-v1.json:370-371`). The framework note says the same (`:8`).
  - A spec asserts it stays unverified (`scoring.util.spec.ts:56`).
  - `CqcQualityStatement.verified` is stored (`schema.prisma:17766`) but not shown anywhere in the mock inspection UI, and nothing stops an unverified framework being ACTIVE.
  - Reviewer's own check (domain knowledge): the 9 titles and the scoring rules do match CQC's published SAF, so the content looks right. The process is the defect.
- **Root cause:** Regulatory content governance is missing. There is no sign-off workflow, no named content owner and no verification date per artefact, and the product silently ships content its own data says is unchecked.
- **Why it matters:** An enterprise buyer's compliance team will ask how regulatory content is verified. Today the honest answer in the data is "it isn't". If CQC changes wording or rules, nothing flags it.
- **Enterprise fix:**
  1. Introduce a regulatory content register: `RegulatoryContentReview(artefact, version, reviewerName, reviewedOn, sourceUrl, sourceRetrievedOn, sourceHash, outcome)`.
  2. CI check: an ACTIVE framework version must have every statement and the scoring block `verified` with a `reviewedOn` within N months, otherwise the build fails.
  3. Show "framework content checked on <date> against <CQC URL>" in the workspace and PDF footer.
  4. Store CQC's official "we statement" text (and "I statements" for adult social care) alongside CareFlow's paraphrase, under the Open Government Licence with attribution, so users see the regulator's wording.
  5. Assign a content owner and a quarterly review job.
- **Acceptance criteria:**
  - [ ] No statement or scoring block in an ACTIVE framework file is `unverified`. CI fails otherwise.
  - [ ] Each statement shows CQC's we statement with source and retrieval date.
  - [ ] The workspace and PDF show the framework verification date.
- **Related:** QM-SCO-08, GOV
- **Verified:** code-read. Title and rule correctness is from domain knowledge (inferred); cqc.org.uk was not opened.

### QM-SCO-08 — Prepare the engine for CQC's replacement framework, which the repo itself says drops numeric scores
- **Severity:** Medium
- **Capability:** regulatory
- **Where:** `careflow-api/prisma/seed-data/mock-inspection-library/library.json:3`, `careflow-api/prisma/seed-data/cqc-framework/saf-v1.json:8`, `careflow-api/src/cqc-mock-inspection/cqc-mock-inspection.service.ts:1270-1278,478-487`, `careflow-api/src/cqc-mock-inspection/cqc-mock-inspection-scoring.util.ts:14-36`, `careflow-api/prisma/seed-lib/cqc-framework.ts:5-17`
- **Current behaviour:**
  - The repo's own notes record that CQC published a draft adult social care framework in March 2026 with "24 key lines of enquiry, no numerical scores" (`library.json:3`, `saf-v1.json:8`).
  - The engine requires numeric `scoringRules`. `create()` refuses to start an inspection if the active version has none (`service.ts:1274-1278`), and `rulesOf` throws (`service.ts:482-486`). The whole UI is built around 1–4 scores and percentage bands.
  - Remapping exists for evidence (`mapsFrom`, `seed-lib/cqc-framework.ts:9-15`), but not for scoring semantics or in-progress inspections.
- **Root cause:** The rating method is hard-wired as "numeric statement score → percentage → band" rather than modelled as a pluggable rating method per framework version.
- **Why it matters:** When CQC's new framework takes effect, the mock inspection module either cannot start inspections or keeps rehearsing a retired method. Providers would be preparing against the wrong standard.
- **Enterprise fix:**
  1. Introduce `ratingMethod` per framework version (`NUMERIC_BANDS` | `JUDGEMENT_DESCRIPTORS`) with a strategy interface in the scoring util: `rateStatement`, `rateKeyQuestion`, `rateOverall`.
  2. For judgement frameworks, add descriptor-based ratings (per key line of enquiry: Outstanding/Good/RI/Inadequate descriptors) with mandatory rationale.
  3. Library templates gain a `frameworkVersion` and are seeded per version.
  4. Add a migration path so in-progress v1 inspections complete on v1, while new inspections use v2. The comparison layer maps through `mapsFrom`.
  5. Track CQC publication status (draft → final → effective date) and schedule the switch.
- **Acceptance criteria:**
  - [ ] A framework version with `ratingMethod: JUDGEMENT_DESCRIPTORS` can be activated, and inspections can be started and completed on it.
  - [ ] v1 inspections in progress at the switch still complete with v1 rules.
  - [ ] Comparison across versions uses `mapsFrom` and labels the change of method.
- **Related:** QM-SCO-07, QM-SCO-16
- **Verified:** code-read. Draft framework details are taken from repo notes, not independently checked (inferred).

### QM-SCO-09 — Model service type so templates and questions fit residential care as well as home care
- **Severity:** High
- **Capability:** core
- **Where:** `careflow-api/prisma/seed-data/mock-inspection-library/library.json:3`, `careflow-api/prisma/seed-data/mock-inspection-library/statement-guidance.json` (e.g. SAFE_ENVIRONMENTS, SAFE_IPC, EFFECTIVE_WORKING_TOGETHER), `MI-011.json`, `MI-021.json`, `MI-022.json`, `MI-023.json`, `careflow-api/prisma/schema.prisma:18001-18024,17943-17980`
- **Current behaviour:**
  - The library is explicitly written "for a CQC-registered home care provider" (`library.json:3`).
  - The core questions speak of "carers", "home visits", "the agency" and "risks in people's homes" (`statement-guidance.json`, e.g. SAFE_ENVIRONMENTS: "Are risks in people's homes identified and managed?"; SAFE_IPC: "...during home visits?").
  - The HOME_CARE group (MI-011, 012, 021–024) covers missed visits, lone working and similar.
  - None of the 24 templates mentions residents, communal areas, premises, fire safety, call bells, night staffing, DoLS authorisations or visiting.
  - Neither `CqcMockInspectionTemplate` nor `CqcMockInspection` has a service-type field.
- **Root cause:** Service type (domiciliary vs residential vs nursing vs supported living) is not a dimension of the library or the inspection, so content cannot be targeted.
- **Why it matters:** CareFlow is sold for both domiciliary and residential care. A care home manager running a mock gets questions about home visits and nothing about premises, fire or DoLS, which are core residential CQC risks. The tool fails a residential buyer's evaluation.
- **Enterprise fix:**
  1. Add `serviceTypes ServiceType[]` to templates and template-statement guidance, and `serviceType` to `CqcMockInspection`. Derive it from the location's registered service type, with an override.
  2. Split `statement-guidance.json` into per-service-type question sets (`homeCare`, `residential`, `nursing`, `supportedLiving`).
  3. Author a residential template set: premises and fire safety, DoLS/LPS, nutrition in care homes, falls in care homes, night staffing, visiting, activities and social inclusion, and so on.
  4. Make the `templates()` API filter by the location's service type, and make the seed validator require each statement to have guidance for each supported service type.
- **Acceptance criteria:**
  - [ ] Starting a full inspection for a residential location shows residential wording, with no "home visits" or "carers" phrasing.
  - [ ] The ready-made library offers at least one residential template per FULL, FOCUSED and TOPIC group, plus a residential risks group.
  - [ ] The seed fails if a statement lacks guidance for a supported service type.
- **Related:** QM-SCO-10, AUD (audit library service types)
- **Verified:** code-read (counted home-care vs residential terms across all 24 template files: 0 residential references).

### QM-SCO-10 — Raise library content depth: 2 compliance questions per statement cannot support a credible mock inspection
- **Severity:** High
- **Capability:** core
- **Where:** `careflow-api/prisma/seed-data/mock-inspection-library/statement-guidance.json` (34 statements × 2 questions), `MI-006.json` … `MI-024.json` (2 questions per statement), `MI-001.json:6`, `careflow-admin/src/features/cqc-mock-inspection/help.tsx:41-53`
- **Current behaviour:**
  - Every statement has exactly 2 yes/no-style questions. The full inspection therefore asks 68 questions, yet is estimated at 480 minutes (`MI-001.json`).
  - The questions mix people's experience, staff and process topics without saying how to evidence them (ask people, observe, review records). The older `askPeople`/`askStaff`/`lookAt` parts survive only for legacy inspections (`service.ts:188-200`).
  - No question addresses Outstanding practice.
  - MI-001 claims it is "scored the way CQC would" (`MI-001.json:6`), and help says the page "works out the rating CQC would probably give" (`help.tsx:44,52`).
- **Root cause:** The content is authored as a light checklist rather than an assessment protocol. The schema has no structure for evidence-source mix, sampling, or graded descriptors.
- **Why it matters:** Two questions cannot cover statements like "Safe and effective staffing" (recruitment, deployment, training, supervision, DBS, agency use). Managers get false assurance, and the competitor benchmark offers deeper audit content.
- **Enterprise fix:**
  1. Restructure template-statement guidance into `prompts[]`, each with `{ text, evidenceSource: PEOPLE|STAFF|PARTNERS|OBSERVATION|RECORDS|OUTCOMES, sampling (e.g. "5 care records"), expectedStandard descriptor, outstandingDescriptor? }`.
  2. Target 6–12 prompts per statement for FULL, and 3–6 for TOPIC.
  3. Record sample results (n of m records compliant).
  4. Commission content from a qualified CQC compliance specialist, with a recorded review (QM-SCO-07).
  5. Remove "scored the way CQC would" and "the rating CQC would probably give". Say it is an indicative self-assessment.
- **Acceptance criteria:**
  - [ ] Every statement in FULL guidance has prompts across at least 3 evidence sources, including people's experience.
  - [ ] Prompts can record sample sizes and results.
  - [ ] Marketing and help copy no longer claims CQC-equivalent scoring.
- **Related:** QM-SCO-01, QM-SCO-09
- **Verified:** code-read.

### QM-SCO-11 — Include Well-led in the focused templates, as CQC does (MI-004, MI-005)
- **Severity:** Medium
- **Capability:** regulatory
- **Where:** `careflow-api/prisma/seed-data/mock-inspection-library/MI-004.json`, `MI-005.json`, `library.json:7`
- **Current behaviour:** The library's own source note says CQC focused inspections "cover one or more key questions and always include well-led" (`library.json:7`). MI-004 "Effective care and consent" covers only Effective (6 statements). MI-005 "People's experience: caring and responsive" covers only Caring and Responsive (12 statements). The seed validator does not check this rule (`seed-lib/mock-inspection-library.ts:185-255`).
- **Root cause:** The rules for assessment scope are documented in prose, not encoded as validation.
- **Why it matters:** Users rehearse a focused inspection shape that CQC does not use, and miss the well-led questions that accompany every focused visit.
- **Enterprise fix:** Add Well-led statements (at minimum WELL_LED_GOVERNANCE and WELL_LED_LEARNING_IMPROVEMENT) to MI-004 and MI-005. Add a validator rule: a template with `assessmentScope = FOCUSED` (QM-SCO-02) must include at least one WELL_LED statement. Add a spec.
- **Acceptance criteria:**
  - [ ] Every FOCUSED template includes Well-led statements.
  - [ ] The seed validation fails for a FOCUSED template without Well-led.
- **Related:** QM-SCO-02
- **Verified:** code-read.

### QM-SCO-12 — Add optimistic concurrency and status-guarded writes (lost check answers, score-after-complete, cancel-over-complete)
- **Severity:** High
- **Capability:** data integrity
- **Where:** `careflow-api/prisma/schema.prisma:17943-17980,18027-18057` (no version column), `careflow-api/src/cqc-mock-inspection/cqc-mock-inspection.service.ts:1432-1518,1610-1656,1684-1692`, `careflow-api/src/cqc-mock-inspection/dto/cqc-mock-inspection.dto.ts:192-202`
- **Current behaviour:**
  - (a) `checks` in `ScoreStatementDto` "replaces the saved answers" (`dto.ts:195`). Two reviewers working on the same statement overwrite each other's answers with no warning (`service.ts:1497`).
  - (b) `scoreStatement` checks the status when it reads the inspection (`requireWritable`, `service.ts:1432`), then writes with a plain `update` by id (`service.ts:1511-1514`). A save that interleaves with `complete()` can change a statement score after the frozen result was computed (`service.ts:1623-1652`), so the stored result no longer matches the statement scores.
  - (c) `cancel()` uses an unguarded `update` (`service.ts:1685-1692`). A cancel racing a complete leaves a row with `status=CANCELLED`, `completedAt` and a frozen `result`.
  - Only `complete()` uses a status-guarded `updateMany` (`service.ts:1644-1656`).
- **Root cause:** There is no version token on the aggregate, and writes are not conditional on the state that was read.
- **Why it matters:** Silent data loss of inspection findings, and inconsistent regulatory records (a completed rating that does not match its scores, or a cancelled inspection with a rating).
- **Enterprise fix:**
  1. Add `version Int @default(0)` to `CqcMockInspection` and `CqcMockInspectionStatement`.
  2. Every mutation takes `expectedVersion` (body or `If-Match`) and uses `updateMany({ where: { id, version, status } })`, incrementing the version and returning 409 on mismatch.
  3. Change statement saves to per-check patch semantics (`upsert` answer by part and text) instead of replace-all.
  4. Wrap `complete()` in a serialisable transaction that re-reads statements under `SELECT … FOR UPDATE` before computing the result.
  5. Guard `cancel()` with `status: IN_PROGRESS`.
  6. The frontend handles 409 with a "reload and merge" prompt.
- **Acceptance criteria:**
  - [ ] Concurrent saves of different checks on the same statement both persist. Saves of the same check with stale versions get 409.
  - [ ] No completed inspection can have a statement score that differs from its stored result (integration test with parallel requests).
  - [ ] Cancel after complete returns 400, and no row can have both `cancelledAt` and `result`.
- **Related:** QM-SCO-13, QM-SCO-23
- **Verified:** code-read + traced. Race interleavings are inferred from code paths, not reproduced.

### QM-SCO-13 — Put each mutation and its audit record in one transaction
- **Severity:** Medium
- **Capability:** data integrity
- **Where:** `careflow-api/src/cqc-mock-inspection/cqc-mock-inspection.service.ts:1511-1529,1685-1693,2068-2078,2148-2165,1332-1372`
- **Current behaviour:**
  - `scoreStatement` performs two separate updates (statement, then inspection `updatedById`) and then writes the audit log, with no transaction (`service.ts:1511-1529`).
  - `cancel`, `deleteAction`, `updateSettings` and `create` also write the audit log after the mutation, outside any transaction.
  - If the audit write fails, the change stays but is unaudited. If the second update fails, the inspection's `updatedById` and `updatedAt` are wrong.
- **Root cause:** `AuditLogsService.logAudit` is called as a separate step, not as part of a unit of work.
- **Why it matters:** Governance modules need guaranteed audit trails. An unaudited score change on a regulatory self-assessment is unacceptable to enterprise buyers.
- **Enterprise fix:** Introduce a unit-of-work pattern. Pass the Prisma transaction client to `AuditLogsService.logAudit(tx, …)`, or write audit rows through a transactional outbox. Wrap every SCO mutation (create, score, refresh, complete, cancel, action CRUD, settings) in `prisma.$transaction`.
- **Acceptance criteria:**
  - [ ] Forcing the audit insert to fail rolls back the mutation (test).
  - [ ] Every SCO mutation runs in a single transaction that includes its audit row.
- **Related:** QM-SCO-12, GOV
- **Verified:** code-read.

### QM-SCO-14 — Complete the inspection lifecycle: sign-off, reopen or amend with reason, cancel reason, and editable header details
- **Severity:** Medium
- **Capability:** workflow
- **Where:** `careflow-api/prisma/schema.prisma:17908-17914`, `careflow-api/src/cqc-mock-inspection/cqc-mock-inspection.service.ts:1379-1422,1604-1698`, `careflow-api/src/cqc-mock-inspection/cqc-mock-inspection.controller.ts:274-286,323-346`, `careflow-admin/src/features/cqc-mock-inspection/hooks.ts:191-223`, `careflow-admin/src/features/cqc-mock-inspection/pages/MockInspectionPage.tsx:216-221,383-402`, `careflow-admin/src/features/cqc-mock-inspection/components/StartInspectionDialog.tsx:96-106`
- **Current behaviour:**
  - The statuses are IN_PROGRESS, COMPLETED and CANCELLED only. Anyone with `manage` can complete; there is no review or sign-off by the registered manager or the lead reviewer.
  - Completed inspections can never be reopened or amended to correct an error.
  - Cancel records no reason (`service.ts:1684-1692`). There is no void or delete for inspections started in error.
  - `PATCH /:id` (title, notes, lead reviewer, `controller.ts:274-286`) has **no UI**: there is no hook for it in `hooks.ts:191-223`. The start dialog does not offer a lead reviewer (`StartInspectionDialog.tsx:96-106`), and the inspection's notes and lead reviewer are not shown on the workspace page.
- **Root cause:** The lifecycle is modelled minimally, as a status enum without a state machine or governance roles.
- **Why it matters:** Enterprise governance needs maker/checker, correction with an audit trail, and accountability (who led it, who approved it). Today a wrong completion is permanent and an accidental inspection clutters history forever.
- **Enterprise fix:**
  1. Statuses: `DRAFT → IN_PROGRESS → IN_REVIEW → COMPLETED`, plus `CANCELLED` (with reason) and `AMENDING`. Enforce them with a state-machine service.
  2. Sign-off: `approvedById`, `approvedAt` and `approvalComment`, needing a new `cqc_mock_inspection.approve` permission. The approver cannot be the sole scorer.
  3. Reopen/amend: create an amendment record (`CqcMockInspectionAmendment(reason, byId, at, previousResult)`). Re-completion produces a new result version, and history is shown.
  4. Cancel and void need a reason.
  5. Build UI to edit the title, notes, lead reviewer and review team (multiple reviewers).
- **Acceptance criteria:**
  - [ ] A completed inspection can be reopened only with a reason by an approver, and its previous result is kept and viewable.
  - [ ] Cancel requires a reason, which is shown in the list, detail, PDF and audit log.
  - [ ] Lead reviewer and notes are editable in the UI while the inspection is in progress.
  - [ ] Completion needs approval when the organisation setting "require approval" is on.
- **Related:** QM-SCO-05, QM-SCO-15, GOV
- **Verified:** code-read.

### QM-SCO-15 — Govern the scoring settings: separate permission, organisation-level scope, CQC-safe bounds and versioning
- **Severity:** High
- **Capability:** configuration
- **Where:** `careflow-api/src/cqc-mock-inspection/cqc-mock-inspection.controller.ts:181-202`, `careflow-api/src/cqc-mock-inspection/cqc-mock-inspection.service.ts:2104-2170`, `careflow-api/src/cqc-mock-inspection/cqc-mock-inspection-scoring.util.ts:218-235`, `careflow-api/prisma/schema.prisma:17984-17997`, `careflow-admin/src/router.tsx:2306-2311`, `careflow-admin/src/components/layout/Sidebar.tsx:802-809`
- **Current behaviour:**
  - `PUT /settings` needs only `cqc_mock_inspection.manage` (`controller.ts:191-192`). That is the same permission as scoring, and branch-restricted users hold it too. There is no scope check in `updateSettings` (`service.ts:2128-2170`).
  - The validator allows any increasing thresholds. For example `score2=1, score3=2, score4=3`% passes (`scoring.util.ts:225-233`), so a statement with 3% of points scores 4 "Exceptional".
  - Settings are a single mutable row (`schema.prisma:17984-17997`) with no version history beyond the audit log. Inspections copy raw values into `checkScoring` but not a settings version id.
  - The page is labelled "CQC settings" (`Sidebar.tsx:805`), which implies CQC's own rules.
- **Root cause:** The scoring policy is treated as an ordinary preference rather than controlled regulatory configuration.
- **Why it matters:** Any branch manager can make every future inspection score higher across the organisation, which undermines the comparability and credibility of every mock rating.
- **Enterprise fix:**
  1. Add a new permission, `cqc_mock_inspection.configure`, held only by admins or the nominated individual, and refuse it to branch-restricted scopes.
  2. Version the settings as `CqcCheckScoringPolicy(id, version, values, effectiveFrom, createdById, reason)`. Inspections reference `policyId`.
  3. Bound the values within CQC-coherent limits: derived scores cap at 3 (QM-SCO-01), score3Percent at least 60, score2Percent at least 30, and a change needs a reason.
  4. Show which policy version an inspection used, in the detail, PDF and comparison.
  5. Rename the page "Mock inspection scoring".
- **Acceptance criteria:**
  - [ ] A user with only `manage` gets 403 on `PUT /settings`, and so does a branch-restricted user.
  - [ ] Thresholds outside the bounds are rejected.
  - [ ] Each inspection shows the scoring policy version it used, and comparison warns when two inspections used different policies.
- **Related:** QM-SCO-01, QM-SCO-16, GOV
- **Verified:** code-read.

### QM-SCO-16 — Compare like with like: match scope, template, framework version and scoring policy, and show trends
- **Severity:** Medium
- **Capability:** insight
- **Where:** `careflow-api/src/cqc-mock-inspection/cqc-mock-inspection.service.ts:953-986`, `careflow-api/src/cqc-mock-inspection/cqc-mock-inspection-compare.util.ts:47-101`, `careflow-admin/src/features/cqc-mock-inspection/components/ComparisonCard.tsx`
- **Current behaviour:**
  - `comparison()` picks the latest earlier completed inspection with the same `locationId`, whatever its template, scope, framework version or `checkScoring` (`service.ts:956-972`).
  - A 5-statement medicines topic inspection is compared with a 34-statement full inspection. The key question "change" subtracts percentages computed over different statement sets (`compare.util.ts:58-70`).
  - Only one previous inspection is used: there is no trend series and no way to choose the baseline.
- **Root cause:** Comparison is keyed only on location. The model has no comparability concept (scope, statement set, scoring policy).
- **Why it matters:** Boards see "Safe dropped 25 points" when two different things were measured. Spurious trends drive the wrong improvement decisions.
- **Enterprise fix:**
  1. Define comparability as same location, same `assessmentScope` and template (or FULL vs FULL), and the same framework version (or one mapped through `mapsFrom`).
  2. Compare key questions only over the intersection of statements, recomputing percentages on that set.
  3. Flag differing scoring policies.
  4. Add a `GET /cqc-mock-inspections/trend?locationId&scope` API that returns a time series per key question and statement, and a baseline picker in `ComparisonCard`.
- **Acceptance criteria:**
  - [ ] A topic inspection is compared only with earlier inspections of the same template (or the statement intersection of a full one), and percentages are recomputed on the shared statements.
  - [ ] The UI shows a warning when scoring policies differ.
  - [ ] A trend chart per key question is available for FULL inspections of a location.
- **Related:** QM-SCO-02, QM-SCO-03, QM-SCO-15, EVD (dashboard)
- **Verified:** code-read.

### QM-SCO-17 — Turn mock actions into a managed improvement loop (statuses, reminders, central action plan, re-inspection carry-over, no hard delete)
- **Severity:** Medium
- **Capability:** workflow
- **Where:** `careflow-api/prisma/schema.prisma:17916-17921,18060-18106`, `careflow-api/src/cqc-mock-inspection/cqc-mock-inspection.service.ts:1795-1841,2056-2083`, `careflow-admin/src/components/layout/Sidebar.tsx:793`, `careflow-admin/src/features/cqc-mock-inspection/components/ActionsSection.tsx:245-282`
- **Current behaviour:**
  - Action status is only OPEN or DONE (`schema.prisma:17916-17921`). There is no overdue, blocked, verified or effective state, no priority, and no evidence link (a completion is free text).
  - There are no reminders or notifications to assignees or owners. No scheduler references `cqcMockInspectionAction`.
  - A new inspection does not pick up open actions from the previous one, and nothing checks at re-inspection whether actions fixed the issue.
  - The central "Action plans & evidence" feature is only `planned(...)` (`Sidebar.tsx:793`).
  - `deleteAction` hard-deletes the action and, by cascade, the staff's own completion records (`service.ts:2068-2070`, `schema.prisma:18102`). This is allowed even on completed inspections.
  - Office "reopen" deletes every staff completion (`service.ts:1833-1836`), destroying the staff members' recorded evidence of what they did.
- **Root cause:** Actions are modelled as a local to-do list on the inspection, not as entries in an organisation-wide improvement plan with a lifecycle.
- **Why it matters:** CQC looks for a closed improvement loop: findings, then actions, then verification, then impact. Today actions can vanish, staff evidence can be erased, and nothing follows up.
- **Enterprise fix:**
  1. Move actions to the shared governance action model (GOV), with a source of `MOCK_INSPECTION` and statement and check references.
  2. Statuses: `OPEN, IN_PROGRESS, BLOCKED, DONE_PENDING_VERIFICATION, VERIFIED, CANCELLED`, plus priority and severity.
  3. Soft delete (`deletedAt`, `deletedReason`) only. Completions are append-only, and a reopen adds a `REOPENED` event instead of deleting.
  4. Add a scheduler for due-soon and overdue notifications to assignees and owners.
  5. On `create()`, link open actions for the same location and statements as "carried actions". The reviewer must mark each as effective or not.
  6. Completion can attach CQC evidence.
- **Acceptance criteria:**
  - [ ] Deleting an action is a soft delete with a reason, and completions are never physically removed.
  - [ ] Reopen keeps prior completions in history.
  - [ ] Assignees receive a notification on assignment and when overdue.
  - [ ] A new inspection lists the previous inspection's open actions for its statements.
  - [ ] Mock actions appear in the central action plan.
- **Related:** GOV (central actions), EVD (dashboard counts)
- **Verified:** code-read (grep for `cqcMockInspectionAction` outside the module finds only the dashboard and evidence pack readers).

### QM-SCO-18 — Scope action assignment and ownership to the inspection's branch and active staff
- **Severity:** Medium
- **Capability:** security
- **Where:** `careflow-api/src/cqc-mock-inspection/cqc-mock-inspection.service.ts:467-476,1724-1725,2086-2099`, `careflow-admin/src/features/cqc-mock-inspection/components/ActionsSection.tsx:71`
- **Current behaviour:**
  - `assignees()` checks only that the employee exists and is not deleted (`service.ts:2089-2091`). It does not check that they work at the inspection's branch or are currently employed or active.
  - `assertUser` for the owner checks only that the user is active (`service.ts:472-474`), not that the user can access the branch.
  - The staff picker queries all employees with no location filter (`ActionsSection.tsx:71`).
  - So a branch-restricted manager can assign or list staff from other branches and see their names.
- **Root cause:** Organisation scope is applied to inspections but not to the people referenced by their child records.
- **Why it matters:** Cross-branch data exposure, plus actions assigned to people who cannot see the inspection or have left. Enterprise multi-branch customers expect branch isolation.
- **Enterprise fix:** Validate assignees against the inspection's location (`employee.locationIds` includes `inspection.locationId`, or any location for whole-organisation inspections) and against employment status. Validate the owner via `OrgScopeService` for the inspection's location. Filter the staff picker by location server-side, in an inspection-scoped `GET /cqc-mock-inspections/:id/assignable-staff`.
- **Acceptance criteria:**
  - [ ] Assigning an employee from another branch returns 400.
  - [ ] An owner without access to the branch is rejected.
  - [ ] The picker lists only eligible staff.
- **Related:** GOV (tenancy and scope)
- **Verified:** code-read.

### QM-SCO-19 — Bind My CQC actions to an explicit user–employee link, not a mutable email match
- **Severity:** Medium
- **Capability:** security
- **Where:** `careflow-api/src/cqc-mock-inspection/cqc-mock-actions-my.controller.ts:33,41-47,176-193`, `careflow-api/src/surveys/survey-staff-answer-places.ts:60-72`, `careflow-admin/src/router.tsx:2930-2934`
- **Current behaviour:**
  - `/my-cqc-actions` needs only a JWT (`controller.ts:33`). The employee is found by a case-insensitive match of the login email against `EmployeePersonalDetail.email` (`survey-staff-answer-places.ts:66-71`).
  - Anyone able to edit an employee's personal email (HR) can point it at an office user's login email. That user then sees and completes that employee's actions, and the completion is recorded as the employee's own (`recordedByUserId` null, `service.ts:2017-2024`).
  - Employees without a web login cannot record completions at all, except through the office proxy.
- **Root cause:** No first-class identity link between `User` and `Employee`. Email is used as a join key.
- **Why it matters:** Completions are presented as staff evidence ("Done by X"). Spoofable attribution undermines that evidence, and mobile-only carers are excluded.
- **Enterprise fix:**
  1. Add a verified `User.employeeId` (unique) link, managed through an admin flow with an audit trail. Resolve the employee by that link only.
  2. Expose My CQC actions in the carer mobile app for employees without web logins.
  3. Add a permission (`my_cqc_actions.use`) or rely on the link's existence.
  4. Migrate existing email matches into explicit links after review.
- **Acceptance criteria:**
  - [ ] Changing an employee's email does not change which user sees their actions.
  - [ ] Completions record the authenticated user id as well as the employee id.
  - [ ] Carers can complete assigned actions in the mobile app.
- **Related:** GOV (identity), NOT/AUD if they share `employeeForWebUser`
- **Verified:** code-read + traced.

### QM-SCO-20 — Make the audit log granular enough to reconstruct a score (checks, notes, evidence diff, adoption undo)
- **Severity:** Medium
- **Capability:** governance
- **Where:** `careflow-api/src/cqc-mock-inspection/cqc-mock-inspection.service.ts:1519-1529,1591-1596,1693`, `careflow-api/src/cqc-mock-inspection/cqc-mock-inspection.controller.ts:126-134,171-179`, `careflow-api/src/cqc-mock-inspection/cqc-mock-topic-adoption.util.ts:51-63`
- **Current behaviour:**
  - The statement-scored audit row holds only `{statement, score}` before and after (`service.ts:1524-1528`). Changes to check answers, check notes, strengths and concerns are not captured, so changing an answer without changing the score leaves no trace of what changed.
  - The evidence-refresh audit has no old or new values (`service.ts:1591-1596`): which evidence was added or dropped is unknown.
  - The cancel audit has no reason (`service.ts:1693`).
  - `statement-policies/undo-adopt` and `statement-surveys/undo-adopt` take no user and write no audit at all (`controller.ts:132-133,177-178`). They delete adoption rows (`topic-adoption.util.ts:57-59`).
- **Root cause:** Audit entries are hand-picked summaries rather than full diffs of the changed aggregate.
- **Why it matters:** An auditor cannot reconstruct how a rating was reached or who removed an adoption.
- **Enterprise fix:**
  1. Log full before and after diffs of the statement row (checks array, notes, score basis).
  2. Log the evidence ids added or removed on refresh, and the cancel reason.
  3. Pass `user` and `meta` into `undoForTopic` and log `CQC_MOCK_TOPIC_ADOPTION_REMOVED`.
  4. Add a "History" tab per statement fed by audit rows.
- **Acceptance criteria:**
  - [ ] Changing one check answer creates an audit row with that check's old and new answer and note.
  - [ ] Refresh audit rows list the evidence ids added or removed.
  - [ ] Undo-adopt creates an audit row with the user and topic.
- **Related:** QM-SCO-13, GOV
- **Verified:** code-read.

### QM-SCO-21 — Remove the per-write full reload: double inspection fetch, template-table scans and full-detail responses
- **Severity:** Medium
- **Capability:** performance
- **Where:** `careflow-api/src/cqc-mock-inspection/cqc-mock-inspection.service.ts:431-465,703-768,1432-1454,1530-1533,1537-1555,586-600`
- **Current behaviour:**
  - Every write (score, refresh, action CRUD, completion) runs `requireWritable`, which does a full `findFirst` with `inspectionInclude` (all statements with evidence-snapshot JSON, all actions with completions) plus a location count.
  - It then does the write, then `requireVisible` again (a second full load), then `detail()`.
  - `detail()` runs 6 or more queries, including `sharedGuidance`, which loads **every template's statements JSON** (`service.ts:1543-1547`).
  - `scoreStatement` may call `sharedGuidance` a further time (`service.ts:1451`).
  - The response is the whole inspection (34 statements, snapshots and actions) for every save.
  - `list()` loads every statement and every action of each listed inspection just to count them (`service.ts:593-598`).
- **Root cause:** A "return the full aggregate after every write" API style, with no read model or caching of static library data.
- **Why it matters:** Latency and database load grow with evidence volume and concurrent reviewers. It also adds to the concurrency windows in QM-SCO-12.
- **Enterprise fix:**
  1. Cache template and guidance data in memory (invalidated on seed version or content hash).
  2. Write endpoints return only the changed statement plus the recomputed result. The client patches the react-query cache.
  3. `requireWritable` loads only the columns needed (id, status, locationId, version).
  4. `list()` uses `_count` and aggregate queries, or a denormalised `scoredCount` and `openActionCount`.
  5. Add query-count tests.
- **Acceptance criteria:**
  - [ ] Saving a statement issues at most 5 queries and returns under 20 KB for a 34-statement inspection with evidence.
  - [ ] `list()` does not load statement or action rows.
  - [ ] Template JSON is not read from the database on detail or score requests after warm-up.
- **Related:** QM-SCO-12
- **Verified:** code-read (query counts are from reading the code, not profiled).

### QM-SCO-22 — Remove the duplicated frontend scoring logic and the hard-coded help text that contradicts the inspection's settings
- **Severity:** Low
- **Capability:** testing
- **Where:** `careflow-admin/src/features/cqc-mock-inspection/components/StatementChecks.tsx:40-68`, `careflow-admin/src/features/cqc-mock-inspection/components/StatementPanel.tsx:250`, `careflow-admin/src/features/cqc-mock-inspection/help.tsx:139-147`
- **Current behaviour:**
  - The frontend re-implements `scoreFromChecks` with hard-coded default points and levels (`StatementChecks.tsx:45-68`), while the API scores with each inspection's own `checkScoring`.
  - Its result is used only to decide `scoredByChecks` (`StatementPanel.tsx:250`). `points`, `percent` and `score` are dead.
  - The score help text hard-codes "Met counts 1, Partially met ½ … All met gives 4, 75% … 3" (`help.tsx:142-145`), whatever the inspection's settings are. The panel does show the real settings (`StatementPanel.tsx:299-303`), so the page contradicts itself.
  - The workspace never shows a live, explained derived score per statement before saving.
- **Root cause:** The scoring logic is duplicated client-side instead of shared, or served by the API.
- **Why it matters:** Users see inconsistent explanations of how scores are worked out, and the two implementations will drift.
- **Enterprise fix:** Publish the scoring util as a shared package (or expose `POST /:id/statements/:sid/preview-score`), and use it for a live "this will score X because…" preview. Generate the help text from the inspection's policy. Delete the dead fields.
- **Acceptance criteria:**
  - [ ] There is one scoring implementation used by the API and the UI.
  - [ ] The help text reflects the inspection's own scoring policy.
  - [ ] The panel shows the derived score and its reason before saving.
- **Related:** QM-SCO-01, QM-SCO-15
- **Verified:** code-read.

### QM-SCO-23 — Replace mock-only tests with integration tests, and stop the specs from asserting the defects
- **Severity:** Medium
- **Capability:** testing
- **Where:** `careflow-api/src/cqc-mock-inspection/cqc-mock-inspection.service.spec.ts:113-121,654`, `careflow-api/src/cqc-mock-inspection/cqc-mock-inspection-scoring.util.spec.ts:56,118,344`, `careflow-admin/src/features/cqc-mock-inspection/*.test.tsx`
- **Current behaviour:**
  - The service spec uses a hand-built `prisma: any` object with `jest.fn()` stubs (`service.spec.ts:113-121`), so transactions, races, status guards and the actual Prisma queries (scope filters, JSON shapes) are never exercised.
  - There are no API e2e tests for `/cqc-mock-inspections`: grep finds none in `careflow-api/test`.
  - The specs lock in defective behaviour: refreshing evidence on completed inspections (`service.spec.ts:654`), all-Met = 4 (`scoring.util.spec.ts:344`), and frameworks staying unverified (`scoring.util.spec.ts:56`).
  - Only one CQC worked example is tested (`scoring.util.spec.ts:118`).
  - There is no test that a topic template covering all key questions gets no overall rating.
- **Root cause:** The testing strategy relies on unit tests with mocked persistence, and the tests were written to describe the implementation rather than the CQC requirements.
- **Why it matters:** Regulatory defects pass CI, and concurrency or integrity bugs are invisible.
- **Enterprise fix:**
  1. Add Testcontainers Postgres integration tests for create, score, complete, cancel, refresh and actions, including parallel-request race tests (QM-SCO-12) and transaction rollback (QM-SCO-13).
  2. Add a golden test suite of CQC published worked examples and rating-principle cases (all bands, limiter boundaries, 62.5% and 87.5%, overall combinations), reviewed by the content owner.
  3. Add library tests: FOCUSED templates include Well-led, and TOPIC templates never give an overall rating.
  4. Rewrite the three specs that assert defects.
  5. Add an admin Playwright journey: start, score, complete, PDF.
- **Acceptance criteria:**
  - [ ] An integration suite runs against a real database in CI and covers each mutation and the two race scenarios.
  - [ ] The golden CQC rating suite has at least 20 cases with sources.
  - [ ] No spec asserts all-Met = 4 or a completed-inspection refresh.
- **Related:** QM-SCO-01, QM-SCO-02, QM-SCO-04, QM-SCO-12, UX
- **Verified:** code-read.

### QM-SCO-24 — Handle framework-version drift for in-progress inspections and invalid scoring rules gracefully
- **Severity:** Low
- **Capability:** data integrity
- **Where:** `careflow-api/src/cqc-mock-inspection/cqc-mock-inspection.service.ts:704,922,1537-1555,642-694`, `careflow-api/src/cqc-mock-inspection/cqc-mock-inspection-scoring.util.ts:165-169`, `careflow-api/prisma/seeds/mock-inspection-library.seed.ts:24-29`
- **Current behaviour:**
  - `detail()` and `comparable()` call `parseScoringRules`, which **throws** a plain `Error` on invalid rules (`scoring.util.ts:167-169`). A malformed `scoringRules` row turns every GET into a 500 rather than a handled message.
  - Templates are validated and seeded only against the ACTIVE framework (`mock-inspection-library.seed.ts:24-29`), and `sharedGuidance` reads current templates (`service.ts:1543-1547`). After a framework switch, an in-progress v1 inspection started before `questions` were snapshotted loses its guidance for statements whose codes changed. It then silently falls back to manual 1–4 boxes (`StatementPanel.tsx:343`).
- **Root cause:** Library content is not versioned per framework, and invalid configuration is not isolated.
- **Why it matters:** A bad seed or a framework transition can make inspections unreadable or change how they are scored mid-way.
- **Enterprise fix:** Version templates per framework version (QM-SCO-08). Validate `scoringRules` at seed time and at activation, and map parse failures to a typed 409 "framework configuration invalid" with an operator alert. Backfill `questions` for any in-progress inspection lacking them before a framework switch (migration job).
- **Acceptance criteria:**
  - [ ] An invalid `scoringRules` row cannot be activated, and if one is present, GET returns a handled error, not a 500.
  - [ ] After activating a new framework, in-progress v1 inspections keep their original questions and scoring.
- **Related:** QM-SCO-08
- **Verified:** code-read. The drift scenario is inferred from the code paths.

---

## Out of scope / noticed elsewhere
- EVD: the evidence pack entry point on a completed inspection (`careflow-admin/src/features/cqc-mock-inspection/pages/MockInspectionPage.tsx:203-211`) uses the live evidence pack service (`careflow-api/src/cqc-evidence-pack/cqc-evidence-pack.service.ts`), not the inspection's sealed evidence. Check this against QM-SCO-04.
- EVD: `CqcEvidence` has no versioning (`careflow-api/prisma/schema.prisma:17803-17848`), which is a prerequisite for real snapshots.
- EVD: the CQC dashboard reads mock actions directly (`careflow-api/src/cqc-dashboard/cqc-dashboard.service.ts`). Its counts will need to follow the action model change in QM-SCO-17.
- UX: the answer and score buttons use `role="radio"` without roving tabindex or arrow-key support (`careflow-admin/src/features/cqc-mock-inspection/components/StatementChecks.tsx:202-225`, `components/StatementPanel.tsx:349-368`).
- UX: the workspace has no unsaved-changes guard when switching statements. The panel remounts by key (`careflow-admin/src/features/cqc-mock-inspection/pages/MockInspectionPage.tsx:300-305,325-327`) and unsaved check answers are lost.
- GOV: `employeeForWebUser` email matching (`careflow-api/src/surveys/survey-staff-answer-places.ts:60-72`) is shared with My surveys, so the same identity weakness applies there.
- GOV: the "Action plans & evidence" central feature is still `planned` (`careflow-admin/src/components/layout/Sidebar.tsx:793`).
