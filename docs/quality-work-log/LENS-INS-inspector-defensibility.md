# Quality module — round 2 lens review: INS (CQC inspector and regulatory defensibility)

## Lens overview

**Persona.** A CQC adult social care inspector reading what a provider hands over, and the provider's compliance consultant asking "would this survive the inspection, and could it mislead us or the regulator?".

**Regulatory baseline used (researched 6 Dec 2026).**
- The single assessment framework (SAF) is still the framework in force for most adult social care services. It has 5 key questions, 34 quality statements and 6 evidence categories (people's experience, feedback from staff and leaders, feedback from partners, observation, processes, outcomes). CQC stopped scoring at evidence-category level in December 2024 ([CQC assessment](https://www.cqc.org.uk/guidance-regulation/assessment), [evidence categories](https://www.cqc.org.uk/guidance-regulation/providers/assessment/evidence-categories/evidence-categories-sector-groups)). The Richards review recommended scrapping evidence categories and scoring ([review](https://www.cqc.org.uk/publications/review-cqcs-single-assessment-framework-and-its-implementation)).
- The draft adult social care framework was published 19 March 2026, and consultation closed 12 June 2026. It replaces quality statements with 24 key lines of enquiry (KLOEs), brings back rating characteristics ("inspect for Good"), removes percentage and statement scoring, and makes "listening to and responding to feedback" a named KLOE ([consultation](https://www.cqc.org.uk/about-us/how-we-involve-you/consultations/give-your-views-draft-sector-specific-assessment-frameworks), [HCR Law](https://www.hcrlaw.com/news-and-insights/consultation-on-the-cqcs-draft-assessment-framework-what-it-contains-and-why-its-important/), [LogMyCare](https://www.logmycare.co.uk/blog/cqc-framework-update-2026-what-residential-services-and-domiciliary-care-managers-need-to-know)). Pilots run alongside existing inspections, are voluntary and carry no rating consequence ([CQC June update](https://www.cqc.org.uk/about-us/improving-how-we-work/0626-update)).
- CQC's AI statement (21 May 2026) says AI supports decisions but cannot replace them. Providers must be able to explain how decisions are made, and Regulation 17 requires "effective oversight, risk management and monitoring" of AI ([CQC](https://www.cqc.org.uk/about-us/transparency/artificial-intelligence-health-social-care-cqcs-role-expectations-plans), [Mills & Reeve](https://www.mills-reeve.com/blogs/health-and-care/june-2026/regulator-sets-out-its-approach-to-artificial-intelligence/)).
- Regulation 17 requires accurate, complete and contemporaneous records, and systems to assess, monitor and improve ([legislation.gov.uk](https://legislation.gov.uk/ukdsi/2014/9780111117613/regulation/17?view=plain)). The provider information return (PIR) is CQC's annual structured data request for adult social care ([CQC PIR](https://www.cqc.org.uk/adult-social-care-provider-information-return)). Notifications go through the provider portal (SN17 form updated 17 July 2026) ([CQC notifications](https://www.cqc.org.uk/guidance-regulation/notifications)).
- Limitation: cqc.org.uk refused automated fetches from this environment, so CQC page content comes from search snippets and secondary legal or sector commentary. The KLOE list itself was not retrieved.

**What I examined.**
- Every regulator-facing output: the mock inspection PDF (`cqc-mock-inspection-pdf.util.ts`, `cqc-mock-inspection.service.ts:1160-1230`), the evidence pack PDF, ZIP and CSV (`cqc-evidence-pack-pdf.util.ts`, `cqc-evidence-pack.service.ts`, `cqc-evidence-pack-context.service.ts`, `cqc-evidence-export.util.ts`), the initial assessment "CQC evidence" export, and the temporary inspector login.
- On-screen CQC claims in the dashboard, reports, mock inspection, notifications and help copy.
- The 24 ready-made mock inspection files, `statement-guidance.json`, the library source list, and the audit library note.

**Scenarios traced.**
1. A registered manager downloads the evidence pack for a branch on day one of an inspection and hands it over: what the inspector reads, and whether its numbers and ratings are true.
2. An inspector asks "who gathered this, when, from whom?" about evidence and about a mock inspection answer.
3. The provider grants a CQC inspector a time-limited login.
4. A consultant checks months later whether a completed mock report still shows what the reviewer saw.

**Overall judgement.** Round 1 covered the engine-level defects (mechanical Outstanding, focused-inspection ratings, snapshot immutability, the pack's permission leak). Through this lens the bigger problem is that the documents handed to a regulator are not built as regulatory records:
- Their figures depend on who generated them.
- Their ratings are stitched from different inspections.
- Their evidence carries no visible provenance.
- Re-downloading a "completed" report silently changes its content.
- The inspector-access feature looks like it scopes access to chosen residents, but enforces nothing.

The copy also promises a CQC rating prediction, which neither the methodology nor CQC's direction (no scores, rating characteristics) supports. Used as-is, the tool could give a provider false assurance, and could put an understated or inconsistent picture in front of an inspector. Each item below names the structural fix.

---

### QM-INS-01 — Make the evidence pack's "Key data" complete and viewer-independent, or mark exactly what is withheld
- **Severity:** High
- **Capability:** regulatory / data integrity
- **Where:** `careflow-api/src/cqc-evidence-pack/cqc-evidence-pack-context.service.ts:167-292` (incidents), `:181-189` (hidden groups), `:362-399` (notifications), `:424-466` (training/DBS); `careflow-api/src/cqc-evidence-pack/cqc-evidence-pack-pdf.util.ts:714-717`, `:776-800`
- **Current behaviour:**
  - The pack has a "Key data" page, introduced as "key figures an inspector usually asks for" (`pdf.util.ts:716`). Every figure is computed with the *exporting user's* permissions.
  - Incident counts ("Incidents reported", "High or critical", "Falls", "Medication incidents") get `privacyLevel: { in: allowedPrivacyLevels(user) }` unless the user is Super Admin (`context.service.ts:267-269`). A manager without access to confidential incidents exports a pack where those incidents are simply missing from the totals. Nothing says the totals are partial: the "Not shown, because your account cannot see them" note lists only whole groups that were dropped (`:181-189`, `pdf.util.ts:796-800`).
  - Two people can export the same branch on the same day and give the inspector different incident numbers.
  - The figures use different date bases with no label. Incidents use `occurredAt` (`:266`), safeguarding uses `raisedAt` (`:300`), and notifications use `becameAwareAt` (`:369`).
  - "Late and not sent yet" counts every overdue draft or ready notification ever (`:375-383`), not the 12-month period printed in the heading (`pdf.util.ts:778`).
  - "Sent to CQC … on time" compares against the system's own `dueAt`, the single 24-hour target criticised in QM-NOT-05, so "on time" can be wrong.
  - Safeguarding shows only "Concerns raised / still open". It does not show how many were referred to the local authority or notified to CQC, which is the ratio an inspector actually checks.
- **Root cause:** Key data was built as a per-viewer dashboard widget reused in a regulator-facing document. There is no concept of an "organisational figure" computed under a system context with defined metric semantics, and no disclosure model for restricted data.
- **Why it matters:** Inspectors cross-check figures: incidents against notifications, safeguarding against referrals. A pack whose incident total is silently lower than the provider's own incident log, or than what another manager exported, looks like concealment. This is the kind of discrepancy that turns a routine inspection into a well-led concern. The registered manager has no way to know the number is partial.
- **Enterprise fix:**
  1. Define regulator-facing metrics in the shared metrics layer (QM-EVD-07) as named, versioned definitions: numerator, denominator, date basis, period and inclusion rules. Examples: `incidents.reported.by_occurred`, `safeguarding.referred_to_la`, `notifications.submitted_on_time` against the catalogue deadline from QM-NOT-05.
  2. Compute pack figures under a system principal scoped to the location, never the viewer's privacy level. Confidentiality governs *detail*, not *counts*. Counts of confidential records are included, and drill-down is withheld.
  3. Where a figure genuinely cannot be produced, print it as "Withheld (reason)" in place, never omit it.
  4. Print each figure's definition and date basis in a footnote. Make every figure respect the stated period.
  5. Store the computed figures, with metric versions, in the immutable pack record (QM-EVD-10), so the provider can later show exactly what was given.
- **Acceptance criteria:**
  - [ ] Two users with different incident privacy levels exporting the same location and period get identical key-data figures.
  - [ ] A confidential incident is counted in "Incidents reported", and its details never appear.
  - [ ] Every key-data figure shows its date basis and period, and "Late and not sent yet" respects the period.
  - [ ] Safeguarding shows raised, referred to the local authority, notified to CQC and open.
  - [ ] The stored pack record contains the figures and their metric definition versions.
- **Related:** QM-EVD-07, QM-EVD-10, QM-NOT-05, QM-NOT-12, QM-INS-02
- **Verified:** code-read + traced through call path (`download()` → `keyData()` → Prisma counts → `buildEvidencePackPdf`)

### QM-INS-02 — Produce the regulator's standard information sets: PIR-aligned provider data and the "day one" inspection request list
- **Severity:** High
- **Capability:** regulatory / insight
- **Where:** `careflow-api/src/cqc-evidence-pack/cqc-evidence-pack-context.service.ts:224-470` (the only structured data set); no PIR or information-request model anywhere in `careflow-api/prisma/schema.prisma` or `src/` (searched `PIR`, `provider information`, `information request`); duty of candour exists only in incidents (`schema.prisma:14059-14135`, `src/incidents/incident-candour.service.ts`), and no `cqc-*` module reads it (grep `candour` in `src/cqc-*`: none)
- **Current behaviour:**
  - The only structured data CareFlow gives a regulator is the pack's key data: people supported, staff employed, 4 incident counts, safeguarding raised/open, complaints/compliments, notifications sent/late, training %, DBS %, and supervisions held.
  - It omits figures CareFlow already holds and that CQC's PIR and inspectors routinely ask for:
    - for home care, missed and late visits and call-monitoring compliance (the visit attendance data exists in `visit-attendance`, `scheduled-visits`)
    - deaths in the period
    - DoLS or Court of Protection applications and authorisations
    - duty of candour incidents and letters sent (`IncidentCandour`)
    - pressure ulcers by category
    - medication errors with harm
    - hospital admissions
    - staff turnover, vacancies and agency use
    - complaints responded to within the policy timescale
    - whistleblowing concerns
    - restrictive practice.
  - There is no "inspection request" feature: the list a registered manager is asked for on day one or by email before a visit (people using the service with package hours, staff list with start dates and roles, rotas, training and supervision matrices, the incident, safeguarding, complaint and notification logs, audits, people on end-of-life care, covert medication, PRN). The manager has to assemble these by hand from many screens.
- **Root cause:** The quality module was designed around the quality-statement evidence library. The regulator's *structured data requests* (PIR, provider information collection, pre-inspection information requests) were never modelled as a product capability with a defined dataset.
- **Why it matters:** PIR data and day-one lists are how CQC plans and scopes inspections, and how inspectors test "is the provider sighted on its own data" (well-led). A provider who cannot produce them quickly, or produces numbers inconsistent with the PIR, starts the inspection on the back foot. Enterprise buyers expect a compliance product to generate these from operational data.
- **Enterprise fix:**
  1. Add a versioned `RegulatoryDataset` catalogue: dataset → items → metric definitions, per regulator and service type. Seed it with the CQC adult social care PIR items and a "pre-inspection information request" list for domiciliary and residential care, each item bound to a metric from the shared metrics layer or to a report export.
  2. Add `RegulatoryDataReturn` (location, period, dataset version, values, generatedBy, approvedBy, submittedAt, file hash) so the manager can prepare, review, approve (registered manager or nominated individual) and keep what was sent.
  3. Add an "Inspection request" workspace: tick the requested items, generate each as a PDF or CSV from live modules (rota, staff list, logs), bundle them with the evidence pack, and record what was handed over and when.
  4. Wire duty of candour, deaths, DoLS/COP, missed visits, pressure ulcers, turnover and agency use into the metrics layer.
- **Acceptance criteria:**
  - [ ] For a domiciliary location, a PIR-aligned return is generated with missed/late visits, deaths, DoC incidents, safeguarding referrals, complaints within timescale, turnover and agency use, each traceable to its metric definition.
  - [ ] A residential location's return includes DoLS applications and authorisations, and falls and pressure ulcers by category.
  - [ ] The manager can generate the day-one list as one bundle, and the system records what was given, to whom and when.
  - [ ] An approved return is immutable and hashed.
- **Related:** QM-INS-01, QM-EVD-01, QM-EVD-07, QM-EVD-10, QM-GOV-10, QM-GOV-11
- **Verified:** code-read (absence confirmed by search). PIR content is from domain knowledge and the CQC PIR page title (inferred).

### QM-INS-03 — Print evidence provenance in every regulator-facing output, and flag retrospective or self-generated evidence
- **Severity:** High
- **Capability:** regulatory / data integrity
- **Where:** `careflow-api/src/cqc-evidence-pack/cqc-evidence-pack-pdf.util.ts:900-930` (pack evidence table: title, type, period, review by); `careflow-api/src/cqc-mock-inspection/cqc-mock-inspection-pdf.util.ts:38` (mock report evidence `{ title, sourceType }` only), `:1047-1055`; `careflow-api/src/cqc-evidence/cqc-evidence-export.util.ts:90-107` (CSV has "Added by/Added on", no last-edited); `careflow-api/src/cqc-evidence/dto/cqc-evidence.dto.ts:88-95,166-173` (`periodStart/periodEnd` any date); `careflow-api/prisma/schema.prisma:17803-17840`; `careflow-api/src/cqc-mock-inspection/cqc-mock-inspection.service.ts:2195-2228` (`addedInOf`, screen only)
- **Current behaviour:**
  - The pack PDF, which is what the inspector reads, shows each evidence item's title, type, period and review date. It does not show who recorded it, when it was recorded, whether it was edited later, its evidence category (people's experience, staff feedback…), or whether it is linked to a source record.
  - The mock report shows only title and source type.
  - The ZIP's CSV has "Added by" and "Added on", but no "last edited by/on" and no edit count.
  - `periodStart`/`periodEnd` are free dates with no bounds. Evidence typed in today for "Jan–Mar 2025" prints exactly like evidence recorded at the time, and the mock inspection's review-period filter pulls it in by those user-typed dates.
  - Evidence added from inside a mock inspection (`CqcEvidence.mockInspectionId`) is flagged "added in" on screen, but neither PDF says so. The person scoring the inspection can create the evidence that supports their own score, and the reader cannot tell.
- **Root cause:** Evidence is modelled as content (title, summary, dates), not as a record with chain of custody. The outputs were designed for readability, and provenance fields that exist (`createdById`, `createdAt`, `updatedAt`, `mockInspectionId`, `categoryCode`, `sourceId`) were not considered part of the regulatory payload.
- **Why it matters:** An inspector's first question about any document is who produced it and when. Regulation 17 expects contemporaneous records. Evidence that can be back-dated with no visible trace, or created by the assessor during the assessment, has little weight once spotted, and it casts doubt on the rest of the pack. A consultant would tell the provider not to hand it over.
- **Enterprise fix:**
  1. Define an evidence "provenance block": recorded by (name and role), recorded at, last changed by/at and number of revisions (from QM-EVD-12 versioning), source (linked record reference, or "manual"), category, and origin (manual / automatic from module X / added during mock inspection Y by Z).
  2. Print it on every evidence row in the pack PDF, the mock report and the CSV.
  3. Add `retrospective = recordedAt − periodEnd > threshold` (configurable per source type), printed as "Recorded after the period".
  4. Validate dates: `periodEnd ≥ periodStart`, no future periods, and a reason is required when recording more than N days after the period.
  5. Mark self-generated evidence, and let settings exclude it from the inspection that created it.
  6. Make the period filter use `recordedAt` as well as the period, so retrospective evidence is visible as such.
- **Acceptance criteria:**
  - [ ] Every evidence row in the pack PDF and the mock report shows recorded by and at, last changed by and at, revision count, category and source.
  - [ ] Evidence recorded more than the threshold after its period end is labelled "Recorded after the period", and recording it needs a reason that is stored and audited.
  - [ ] Evidence added during a mock inspection is labelled with that inspection and its creator in both PDFs.
  - [ ] An API request with `periodEnd < periodStart` or a future period is rejected.
- **Related:** QM-EVD-02, QM-EVD-10, QM-EVD-12, QM-SCO-04, QM-INS-08
- **Verified:** code-read + traced through call path (evidence query → `PackEvidence` → `grid` rows; mock `detail()` → `buildMockInspectionPdf`)

### QM-INS-04 — Make the mock inspection report a fixed record of the inspection, not a live re-render
- **Severity:** High
- **Capability:** regulatory / data integrity
- **Where:** `careflow-api/src/cqc-mock-inspection/cqc-mock-inspection.service.ts:1160-1230` (report built at download time), `:841-844` (live result for non-completed), `:996` (`pdfRelated`, live policies and survey runs), `:814` (`reviewedBy` per statement, not passed to PDF); `careflow-api/src/cqc-mock-inspection/cqc-mock-inspection-pdf.util.ts:494-508` (status pill only), `:532` ("Report generated"), `:925-940` ("as at <generated date>"), `:1157-1263` (actions as now), `:1290-1295`
- **Current behaviour:**
  - Each "Download PDF" rebuilds the report from current data:
    - the organisation name comes from today's company profile (`:1174`)
    - "Policies behind this statement" are today's adopted policies with today's status (`:1190-1197`)
    - "Surveys behind this statement" include runs sent after the inspection finished (`:1198-1207`)
    - actions show their current state.
  - The policy and survey headings say "as at <download date>", but they sit inside a report headed with the completion date. A report re-downloaded months later shows policies adopted after the inspection as if they were behind it.
  - An IN_PROGRESS inspection produces a report with live key-question ratings and "Overall rating" styling, marked only by a small "In progress" pill. It has no DRAFT watermark.
  - The report names only the lead reviewer. Who scored each statement and when (`reviewedById`, `reviewedAt`, available at `service.ts:814`) is not printed.
  - Every regeneration is a new, unidentified document. It has no report number, version, hash, or "superseded by" link, and no stored copy.
- **Root cause:** The report is a *view* over mutable data rather than an *artefact* produced at a lifecycle event (completion or sign-off). The data model has no `MockInspectionReport` entity, and completion freezes only the rating JSON (QM-SCO-04 covers evidence).
- **Why it matters:** A mock report is used as well-led evidence: "we found X, we did Y". If its content changes each time it is printed, two copies of "the same" report can disagree. An inspector or consultant comparing them would conclude the record is unreliable. A draft without a watermark can be passed off, or mistaken, as the final assessment.
- **Enterprise fix:**
  1. Add `CqcMockInspectionReport` (inspectionId, version, kind DRAFT/FINAL/AMENDED, generatedAt, generatedBy, contentJson, sha256, storagePath, supersededById).
  2. On completion or sign-off (QM-SCO-14), render the FINAL report once from frozen data and store it. "Download" for a completed inspection returns the stored artefact.
  3. Snapshot policies and survey runs at completion, alongside the evidence snapshot.
  4. Show post-completion action progress in a separate, clearly dated "Progress since the inspection" annex, or a separate document.
  5. Watermark every non-final render "DRAFT – not a completed assessment" on every page, and suppress the overall-rating hero for drafts.
  6. Print each statement's assessor and the date it was scored.
  7. Print a report ID and hash in the footer, with a verification endpoint.
  8. Reopening or amending (QM-SCO-14) creates an AMENDED version linked to the prior one.
- **Acceptance criteria:**
  - [ ] Downloading a completed inspection's report twice, a month apart, with policies and surveys changed in between, returns byte-identical files.
  - [ ] An in-progress report has a DRAFT watermark on every page and no overall-rating hero.
  - [ ] Each statement shows who scored it and when.
  - [ ] Every report carries an ID and a hash that the API can verify.
- **Related:** QM-SCO-04, QM-SCO-14, QM-SCO-20, QM-EVD-10, QM-INS-03
- **Verified:** code-read + traced through call path (`pdf()` → `detail()` + `pdfRelated()` → `buildMockInspectionPdf`)
- **Lead check:** Confirmed in code: `cqc-mock-inspection.service.ts:1160-1180` builds the report at download time from live `detail()` plus live policies and surveys; no generated report is stored.

### QM-INS-05 — Stop the evidence pack presenting stitched, mixed-scope mock scores as the service's self-assessment to the regulator
- **Severity:** High
- **Capability:** regulatory
- **Where:** `careflow-api/src/cqc-evidence-pack/cqc-evidence-pack.service.ts:453-609` (`mockFor`: newest score per statement across up to 50 completed inspections, `take: 50` at `:473`, first-wins loop `:561-578`, "latest" = first ordered inspection `:594-609`); `careflow-api/src/cqc-evidence-pack/cqc-evidence-pack-pdf.util.ts:618-622`, `:637-688`, `:811-840`, `:965-995`; `careflow-admin/src/features/cqc-mock-inspection/help.tsx:44-45,52,55-57`
- **Current behaviour:**
  - For each statement, the pack prints the most recent score from *any* completed mock inspection that scored it: full, focused or topic deep dive, branch or whole organisation, possibly under different scoring settings (`checkScoring` is per inspection) and different framework versions. Statement 1 may come from November's medicines deep dive, statement 2 from March's full inspection of another scope ("Whole organisation" is preferred for an all-branch pack, `:544-551`).
  - The cover's "Latest mock rating" column takes key-question ratings from whichever completed inspection sorts first. That can be a topic deep dive covering one statement per key question (see QM-SCO-02).
  - The pack prints these next to evidence as one coherent self-assessment.
  - The product is contradictory about whether this should reach the regulator at all. The list-page help says the mock is "only for your own use; CQC never sees it" (`help.tsx:44-45`, `:52`). The inspection-page help says the Evidence pack "downloads your evidence, policies and mock results for a real CQC inspector" (`help.tsx:55-57`).
- **Root cause:** No product decision or data contract defines what self-assessment, if any, belongs in a regulator-facing pack. `mockFor` optimises for "show something per statement" rather than "show one identified assessment".
- **Why it matters:**
  - A stitched profile is not an assessment anyone carried out, and it can show better scores than the most recent full inspection.
  - Handing the regulator self-ratings generated by a mechanical checklist (QM-SCO-01) invites the inspector to test them. An optimistic "Outstanding" in the provider's own pack is a well-led credibility risk.
  - Internal improvement actions with named owners also go out (QM-EVD-08).
  - Consultants normally advise sharing a *summary of the improvement journey*, not raw internal scores.
- **Enterprise fix:**
  1. Decide the policy with compliance input and implement it as a pack section contract (QM-EVD-08). The default is "Self-assessment: not included". There is an optional "Self-assessment summary" section the registered manager opts into per export, and the opt-in is recorded.
  2. When included, source it from exactly one identified inspection: the latest FULL, signed-off inspection for the same location and framework version. Print its title, scope, template, date, scoring policy version and sign-off.
  3. Never mix statements from different inspections. Show focused and topic inspections only as a dated list of "other self-checks", with no ratings.
  4. Offer an improvement-journey view (findings → actions → verified outcomes) instead of scores.
  5. Rewrite the help copy so it says one consistent thing.
- **Acceptance criteria:**
  - [ ] By default a pack contains no mock scores or ratings, and including them needs an explicit, audited choice.
  - [ ] When included, every score in the pack comes from the same single inspection, which is named with scope, template and date.
  - [ ] A topic deep dive never supplies key-question ratings to a pack.
  - [ ] The mock inspection help copy no longer contains both "CQC never sees it" and "mock results for a real CQC inspector".
- **Related:** QM-EVD-08, QM-EVD-04, QM-SCO-01, QM-SCO-02, QM-SCO-16
- **Verified:** code-read + traced through call path (`download()` → `mockFor()` → `PackStatement.mock` / `latestInspection` → PDF tables)

### QM-INS-06 — Give mock inspection checks CQC's observation and partner-feedback strands, not just records, people and staff
- **Severity:** Medium
- **Capability:** regulatory / core
- **Where:** `careflow-api/src/cqc-mock-inspection/cqc-mock-inspection-pdf.util.ts:137-142` (`QUESTION_PARTS`: Assessment questions, Look at, Ask people we support, Ask staff); `careflow-api/prisma/schema.prisma:18016-18017` (template guidance `{ lookAt, askPeople, askStaff, inCareFlow }`); `careflow-api/prisma/seed-data/mock-inspection-library/statement-guidance.json`, `MI-001.json`…`MI-024.json`; `careflow-api/prisma/seed-data/cqc-framework/saf-v1.json:333-368` (6 categories, including OBSERVATION and PARTNER_FEEDBACK)
- **Current behaviour:**
  - The framework seed has six evidence categories. The mock check model has only three gathering strands: records ("Look at"), people ("Ask people we support") and staff ("Ask staff").
  - There is no "Observe" strand. In home care that means spot checks, shadowed visits and observed medication rounds. In residential care it means SOFI-style observation of mealtimes, communal areas and interactions.
  - There is no "Ask partners" strand (GPs, district nurses, commissioners, social workers), and no "Ask relatives/advocates" separate from people who use the service.
  - Partners appear only as passing evidence words (for example "Professional handovers" in MI-010), never as checks to complete.
- **Root cause:** The guidance schema was designed around a home-care desk audit, not CQC's evidence-gathering model. The parts are hard-coded in the schema, PDF and UI instead of derived from the framework's evidence categories.
- **Why it matters:** CQC inspectors observe care in residential services and speak to partners for almost every service. A mock that never prompts observation or partner feedback cannot rehearse what the inspector will do, and leaves blind spots in exactly the Caring, Effective (working with others) and Well-led (partnerships) statements. Under the draft framework, "listening to and responding to feedback" becomes a named KLOE.
- **Enterprise fix:**
  1. Make strands data-driven: `CqcEvidenceGatheringMethod` per framework version (records, observation, people, relatives/advocates, staff, leaders, partners), mapped to evidence categories.
  2. Change the guidance schema to `{ strands: { [methodCode]: questions[] } }` per service type (with QM-SCO-09), and migrate existing templates.
  3. Author observation and partner checks for all 34 statements (and the KLOE set when it lands).
  4. Report coverage by strand in the PDF ("No observation recorded for Caring").
  5. Feed strand coverage into the evidence-sufficiency guard from QM-SCO-06.
- **Acceptance criteria:**
  - [ ] Every statement in the full template has at least one observation check and, where relevant, a partner check.
  - [ ] The PDF and screen show answers grouped by strand, including Observe and Ask partners.
  - [ ] The report flags key questions with no observation or no partner evidence.
- **Related:** QM-SCO-06, QM-SCO-09, QM-SCO-10, QM-INS-07
- **Verified:** code-read

### QM-INS-07 — Make every mock check answer traceable to its sample: who was asked, how, and which records were looked at
- **Severity:** High
- **Capability:** regulatory / data integrity
- **Where:** `careflow-api/prisma/schema.prisma:18027-18057` (`CqcMockInspectionStatement.checks` JSON: `[{ part, text, answer, note }]`); `careflow-api/src/cqc-mock-inspection/cqc-mock-inspection-pdf.util.ts:1065-1120` (table: question, answer, note); `careflow-admin/src/features/cqc-mock-inspection/help.tsx:6-12`
- **Current behaviour:**
  - A check such as "Ask people we support: do carers arrive on time?" is answered Met / Partially met / Not met, with a note required only when not Met.
  - Nothing records how many people were asked, who they were (even pseudonymously), how (home visit, phone, survey), or when.
  - "Look at" checks record no sampled records (which care plans, MAR charts or staff files) and link to no record ids.
  - "Met" needs no note at all. A reviewer can mark every people's-experience check Met from the office, and the report prints the result exactly like one built on ten home visits.
  - Each check answer records no answerer or time either. Only the statement has `reviewedById`.
- **Root cause:** Checks were modelled as a tick-list, not as evidence-gathering events. The CQC methodology value (sample, method, source) has no place in the data model.
- **Why it matters:** The first thing an inspector or consultant asks about a mock finding is "how many people did you speak to, and which files did you check?". Unsupported "Met" answers create false assurance internally. If shown externally, they could be read as fabricated people's-experience evidence, which is the evidence category CQC weights most in adult social care. Regulation 17 requires the provider's monitoring to be real and verifiable.
- **Enterprise fix:**
  1. Replace the JSON with `CqcMockCheckAnswer` (statementResultId, checkKey, strand, answer, note, answeredById, answeredAt) and `CqcMockCheckSample` (answerId, kind PERSON/RELATIVE/STAFF/PARTNER/RECORD/OBSERVATION, method VISIT/PHONE/VIDEO/SURVEY/IN_PERSON, subjectRef → serviceUser/employee/record id or pseudonymous label, occurredAt, consentRecorded).
  2. Require a minimum sample per strand (configurable, for example 3 people for Met on a people's-experience check) and a note for every answer, including Met.
  3. Show sample counts in the report ("Met – 6 people (4 visits, 2 calls), 8 care plans checked") with pseudonymised references, never names.
  4. Link record samples to the actual records so the evidence can be reopened.
  5. Integrate with QM-AUD-20 sampling so audits and mocks share one sampling model.
- **Acceptance criteria:**
  - [ ] A people's-experience check cannot be saved as Met without at least the configured number of people samples, each with method and date.
  - [ ] Every answer stores who answered and when.
  - [ ] The PDF shows sample counts and methods per answer, with no personal names.
  - [ ] A record sample opens the underlying record for an authorised user.
- **Related:** QM-AUD-20, QM-SCO-05, QM-SCO-06, QM-SCO-20, QM-INS-06
- **Verified:** code-read

### QM-INS-08 — Record who carried out a mock inspection and how independent they were of the service
- **Severity:** Medium
- **Capability:** governance / regulatory
- **Where:** `careflow-api/src/cqc-mock-inspection/cqc-mock-inspection.service.ts:1265-1266` (lead reviewer defaults to the creator; `assertUser` checks existence only), `:1393-1395`, `:1472`, `:1507` (any `manage` user scores, `reviewedById = user.id`); `careflow-api/prisma/schema.prisma:17951` (`leadReviewerId` only); `careflow-api/src/cqc-mock-inspection/cqc-mock-inspection-pdf.util.ts:521` (prints "Lead reviewer")
- **Current behaviour:**
  - The lead reviewer is whoever started the inspection unless changed. Any user with `cqc_mock_inspection.manage` can score any statement.
  - Nothing records the reviewer's role or their relationship to the location. Typically the registered manager of the branch, the quality team, another branch's manager, or an external consultant all print as "Lead reviewer: <name>".
  - The registered manager can rate their own service, add the evidence (QM-INS-03) and complete it, and the report reads as an assessment.
- **Root cause:** The inspection has no concept of an assessment team, roles or independence. Segregation of duties is not modelled (QM-GOV-08 covers the permission side).
- **Why it matters:** Mock inspections carry weight as well-led evidence when they are independent of the people being assessed. That is the consultant's or the quality director's role, and providers' own governance frameworks often require it. A self-marked mock that presents as an assessment misleads the nominated individual and the board. An inspector will discount it once they learn the manager marked their own service.
- **Enterprise fix:**
  1. Add `CqcMockInspectionAssessor` (inspectionId, userId or external name and organisation, role LEAD/ASSESSOR/OBSERVER, independence SELF/INTERNAL_OTHER_SERVICE/QUALITY_TEAM/EXTERNAL, declaredConflicts).
  2. Derive SELF automatically when the assessor is a registered manager of the location (requires QM-GOV-10's person-linked registered manager).
  3. Organisation setting: the minimum independence required for a FULL inspection to be signed off as FINAL.
  4. Print the assessment team and independence on the cover. Label self-assessments "Self-assessment by the service".
  5. Restrict scoring to listed assessors.
- **Acceptance criteria:**
  - [ ] The report cover lists every assessor with role and independence level.
  - [ ] With the setting on, a full inspection assessed only by the location's registered manager cannot be signed off as FINAL.
  - [ ] A user not on the assessment team cannot score statements.
- **Related:** QM-GOV-08, QM-GOV-10, QM-SCO-14, QM-INS-03, QM-INS-04
- **Verified:** code-read

### QM-INS-09 — Replace the non-functional "Temporary Inspector" login with one real, scoped, audited inspector access route
- **Severity:** High
- **Capability:** security / regulatory
- **Where:**
  - API: `careflow-api/src/temporary-inspectors/temporary-inspectors.service.ts:16` (`TI_PERMISSIONS = ['temporary_inspector.session']`), `:100-127` (JWT context), `:144-146`; `careflow-api/src/temporary-inspectors/service-user-options.seed.ts:1-15` (hard-coded list of 12 named people, "Placeholder until a real Service User module exists"); `careflow-api/prisma/schema.prisma:2657-2681`; `careflow-api/src/auth/auth.controller.ts:33-36`; `careflow-api/prisma/seed.ts:284`, `:800-804` (separate `CQC Inspector` role)
  - Admin: `careflow-admin/src/features/employees/pages/TempInspectorPage.tsx:51-52`, `:321-331`; `careflow-admin/src/components/layout/Sidebar.tsx:184-207`, `:1975-1983`
- **Current behaviour:**
  - Admins create a time-boxed "Temporary Inspector Login" and pick residents. The tooltip says "The temporary user will be able to see data only for the selected service users" (`TempInspectorPage.tsx:51-52`).
  - The resident picker is fed by a hard-coded array of 12 personal names in source code, not the organisation's service users (`service-user-options.seed.ts`).
  - The chosen `serviceUserKeys` are stored but never read by any scope check: outside the module, the only matches for `serviceUserKeys` are unrelated react-query keys.
  - The session carries only `temporary_inspector.session`, which no endpoint requires.
  - The inspector's sidebar shows "Service Users" and "Calendar", skipping the permission filter (`Sidebar.tsx:1983`). Those API calls need `service_users.read` and `service_users.calendar.read`, so they will fail (inferred). The code comment still says these logins "can open care records" (`temporary-inspectors.service.ts:116-117`).
  - Meanwhile a different model, the `CQC Inspector` role, has standing, untimed evidence read and export (QM-EVD-27).
- **Root cause:** Inspector access was scaffolded as a UI feature before a service-user scope model existed, and was never connected to authorisation. A second, unrelated role-based model grew in parallel. External regulator access has no single owning design.
- **Why it matters:**
  - The registered manager believes they have given an inspector access limited to named residents. In reality the inspector sees nothing useful, which stalls the inspection.
  - Or, if someone "fixes" it by granting broad permissions, the inspector sees everything, because the resident scope is not enforced.
  - Either way, the provider cannot show who the inspector was, what they could see and what they viewed. CQC inspectors do request remote access to electronic records.
  - Shipping real-looking personal names in source code is a separate data-protection concern.
- **Enterprise fix:**
  1. Retire the placeholder list and the `TemporaryInspector` account type. Model `ExternalAccessGrant` (from QM-EVD-27): external identity (name, organisation, CQC staff ID or email), purpose, locations, optional service-user set (real `ServiceUser` ids), data areas (evidence library, care records read-only, logs), validFrom/validTo, approvedBy (registered manager or nominated individual), revokedAt.
  2. Enforce it in the central scope resolver, so every query for that principal is filtered by location and service-user set.
  3. Give it a curated, read-only inspector workspace: evidence library, packs, selected logs and records.
  4. Audit every view and export at record level (QM-GOV-20), with an "access report" the provider can hand back to CQC.
  5. Expire automatically and notify the approver.
  6. Delete the hard-coded names from source and git history after DPO review.
- **Acceptance criteria:**
  - [ ] An inspector grant limited to two real service users returns only those two from every service-user endpoint, and 403 for others.
  - [ ] A grant without care-record access can open the evidence library but not any care record.
  - [ ] Every inspector view and export is listed in an access report for the grant.
  - [ ] No personal names exist in source-controlled seed or placeholder files.
  - [ ] There is exactly one external-inspector access mechanism in the codebase.
- **Related:** QM-EVD-27, QM-EVD-08, QM-GOV-20, QM-NOT-12, SEC, DPC
- **Verified:** code-read + traced through call path (login → `getAuthContextForJwt` → permissions; grep for permission and key usage). The 403 on service-user endpoints is inferred from the permission set, not tested live.
- **Lead check:** See QM-INT-10: placeholder list confirmed in code; names confirmed fictitious by the team.

### QM-INS-10 — Put every CQC claim in the product's copy under content governance, and remove claims the tool cannot support
- **Severity:** Medium
- **Capability:** regulatory / UX
- **Where:**
  - `careflow-admin/src/features/cqc-dashboard/pages/CqcDashboardPage.tsx:70` ("Are we ready for CQC?"), `:131` ("All good. Nothing to fix right now.")
  - `careflow-admin/src/features/cqc-dashboard/pages/CqcReportsPage.tsx:61` ("How CQC readiness has changed over time"), `:355` ("Kinds of evidence CQC looks for")
  - `careflow-admin/src/features/cqc-mock-inspection/pages/MockInspectionsPage.tsx:34` ("see the rating each key question would get"), `:106` ("see how the service would be rated")
  - `careflow-admin/src/features/cqc-mock-inspection/help.tsx:44-45,52,55-57`
  - `careflow-admin/src/features/cqc-notifications/components/SupportingPoliciesSection.tsx:118` ("They show the CQC you have the right procedures in place"), `:121-122`
  - `careflow-api/src/cqc-evidence-pack/cqc-evidence-pack-pdf.util.ts:716` ("key figures an inspector usually asks for")
  - `careflow-api/src/cqc-mock-inspection/cqc-mock-inspection-pdf.util.ts:575`, `:708-713` ("Scoring follows CQC's published method as summarised by secondary sources…")
- **Current behaviour:**
  - The product makes regulatory claims it cannot back up: that it predicts the rating, that it measures "readiness", that a screen can be "All good", and that the key figures are those an inspector asks for. (The last is not true: see QM-INS-02.)
  - Attaching policies to a notification is described as showing the CQC something. CareFlow sends nothing to CQC (`CqcNotificationsPage.tsx:275`), and the portal form takes no policy attachments, so CQC never sees them.
  - The help text is internally contradictory about whether CQC sees mock results.
  - The mock report's own disclaimer tells the reader that the scoring method is a summary from secondary sources. That is honest, but it is printed in a document the product invites managers to share.
  - QM-SCO-10 asked to remove "scored the way CQC would" and "the rating CQC would probably give". These further instances are not covered.
- **Root cause:** Regulatory copy is written ad hoc in components. There is no claims register, no compliance review step, and no single source for "what CareFlow may say about CQC".
- **Why it matters:** Over-claiming creates false assurance for managers. A provider who quotes "the system says we are ready" or shows a self-predicted rating to an inspector damages their well-led credibility. For CareFlow, unsupported claims about predicting regulatory outcomes are a commercial and reputational liability, particularly while CQC moves away from scores entirely.
- **Enterprise fix:**
  1. Create a regulatory claims register (`docs/regulatory-claims.md`, or a content table) listing every approved phrase about CQC with its source and owner. Move all CQC-facing copy into an i18n namespace (`regulatory.*`) that references the register, and add a lint rule that forbids "CQC would", "ready for CQC", "rating … would get" and "readiness" outside approved keys.
  2. Rewrite to describe what the tool does ("your self-assessment", "evidence coverage", "items needing attention"), not what CQC will do.
  3. Fix the notification policies copy ("kept with your record of the notification").
  4. Replace the PDF method disclaimer with a method statement that cites the CQC source and framework version the scoring was verified against (depends on QM-SCO-07).
  5. Require a compliance review of copy changes in regulatory features (CODEOWNERS).
- **Acceptance criteria:**
  - [ ] No UI string or PDF text claims to predict a CQC rating or state readiness. A lint test enforces it.
  - [ ] The help text gives one consistent statement about whether mock results go to CQC.
  - [ ] The notification policies section no longer implies CQC receives the policies.
  - [ ] The mock report method statement cites a primary CQC source and framework version.
- **Related:** QM-SCO-10, QM-EVD-06, QM-INS-05, QM-SCO-07, QM-GOV-17
- **Verified:** code-read

### QM-INS-11 — Print the registration facts inspectors check from linked records: nominated individual, regulated activities, service types, registered manager status
- **Severity:** Low
- **Capability:** regulatory
- **Where:** `careflow-api/src/cqc-evidence-pack/cqc-evidence-pack-context.service.ts:140-160` (loads `nominatedIndividual`, `regulatedActivities`, `serviceTypes`, `registeredSince`); `careflow-api/src/cqc-evidence-pack/cqc-evidence-pack-pdf.util.ts:718-770` (prints name, location ID, registered manager, rating only); `careflow-api/prisma/schema.prisma:7934-7944` (free-text `registeredManagers String[]`, `nominatedIndividual String?`)
- **Current behaviour:**
  - The pack's "About the service" page loads the nominated individual, regulated activities, service types and registration date, then prints none of them.
  - Registered managers print from a free-text array that is not linked to a user or employee. It has no registration date and no absence state (which a Regulation 14 notification would require, QM-NOT-03). An outdated name prints without warning.
  - The mock report prints no registration details at all.
- **Root cause:** Registration facts are stored as free text on the branch, not as governed, person-linked records (QM-GOV-10). The pack layout was designed before those fields were added.
- **Why it matters:** These are the first facts an inspector checks against the CQC register. A wrong or missing registered manager, or a missing nominated individual, in the provider's own pack is an easy well-led finding, and it shows the provider is not sighted on its own registration.
- **Enterprise fix:**
  1. As part of QM-GOV-10, model `RegisteredPerson` (person link, role RM/NI, location, registeredFrom, cqcRegistrationRef, absence periods).
  2. Print the nominated individual, regulated activities, service types, registration date and each registered manager with status (registered, application pending, absent) on the pack and mock report covers.
  3. Flag a mismatch when no current registered manager is recorded.
  4. Reconcile with the CQC register via the CQC API when it is available (QM-EVD-21).
- **Acceptance criteria:**
  - [ ] The pack shows the nominated individual, regulated activities and service types for each location.
  - [ ] A location with no current registered manager is flagged on the pack cover.
  - [ ] Registered managers are person-linked, with registration dates.
- **Related:** QM-GOV-10, QM-NOT-03, QM-EVD-21
- **Verified:** code-read

---

## Additions to existing items

- **QM-EVD-08:** It is not only a missing permission check. The product *markets* the pack as carrying mock results to a real inspector: `help.tsx:55-57` says "Evidence pack downloads your evidence, policies and mock results for a real CQC inspector". The fix therefore needs a product decision (see QM-INS-05), not just a guard. The per-statement scores are also stitched across inspections (QM-INS-05). Critical severity agreed.
- **QM-EVD-10:** Widen the scope from packs to every regulator-facing artefact: the mock inspection report (QM-INS-04), the key-data figures with their metric versions (QM-INS-01), and PIR or information-request returns (QM-INS-02). All should share one `RegulatoryArtefact` store (id, kind, hash, stored file, recipient, purpose) and one footer verification ID.
- **QM-EVD-27:** A time-boxed inspector account model already exists (`TemporaryInspector`, `schema.prisma:2657-2681`, with validFrom/validTo and a resident picker), but it enforces nothing and uses hard-coded names (QM-INS-09). The proposed `ExternalAccessGrant` must replace it, not sit beside it, or there will be three inspector-access mechanisms.
- **QM-SCO-07:** The ready-made library's research basis includes competitor and vendor marketing blogs (Birdie, LearnSignal, GoAudits, Worknest; `seed-data/mock-inspection-library/library.json` `sources`), labelled "secondary summary". The mock report then prints "Scoring follows CQC's published method as summarised by secondary sources" to readers (`cqc-mock-inspection-pdf.util.ts:708-713`). Verification should require primary CQC or NICE sources for every template statement and question, with a named content owner, and drop vendor blogs as sources (IP and credibility risk). Raising to Critical is arguable, because it is printed on regulator-shareable output. Keep High, but make primary-source verification a release gate.
- **QM-SCO-08 / QM-GOV-12:** Research update (6 Dec 2026). Consultation closed 12 June 2026. The draft has 24 KLOEs and rating characteristics, removes statement and percentage scoring, and makes "listening to and responding to feedback" a named KLOE. Pilots run alongside existing inspections, are voluntary, and carry no regulatory consequence ([CQC June update](https://www.cqc.org.uk/about-us/improving-how-we-work/0626-update)). Sector commentary expected implementation toward the end of 2026 ([LogMyCare](https://www.logmycare.co.uk/blog/cqc-framework-update-2026-what-residential-services-and-domiciliary-care-managers-need-to-know)). Until the switch, every output (PDF, pack, dashboard) should print "Assessed against: Single assessment framework v1 (in force), and the transition status". Outputs printing percentages and 1–4 scores should carry a note that CQC no longer uses scores in its new framework. The KLOE set may also be rated individually (sector bodies asked for KLOE-level ratings), so the v2 model should allow a rating per KLOE.
- **QM-SCO-09 / QM-AUD-01:** `Location.serviceTypes` and `Location.regulatedActivities` already exist (`schema.prisma:7934-7935`) and the pack already loads them (`cqc-evidence-pack-context.service.ts:153-154`). Template filtering should key off these registered values, with validated enums (not free strings), rather than adding a parallel service-type field. Residential templates should also include an Observe strand (SOFI-style) per QM-INS-06.
- **QM-SCO-10:** Further over-claiming copy outside the mock engine (dashboard, reports, ready-made list, notifications, pack) is logged in QM-INS-10. Fix both through one claims register.
- **QM-GOV-18:** AI-originated content already reaches a regulator-labelled export. Initial assessment answers accepted from `POST …/ai-fill` (`initial-assessments.controller.ts:549-559`) are stored with no AI provenance, and `exportCqcEvidence` (`initial-assessments.service.ts:4017-4110`, format `initial-assessment-cqc-evidence-v1`) presents them as CQC evidence with no indication they were AI-suggested or who accepted them. Under CQC's May 2026 statement the provider must be able to explain where human judgement sat. Per-answer `aiInteractionId` and `acceptedById` need to be persisted and shown in any CQC evidence export.
- **QM-GOV-15 / QM-GOV-16:** No regulator-facing output evidences provider-level oversight. The pack, mock report and dashboard contain nothing showing that the nominated individual, quality director or board reviewed results, challenged them or tracked actions. Inspectors test this under well-led ("how does the provider know?"). The governance meeting model should produce a "provider oversight" annex that can be attached to the pack (meetings, attendees, mock and audit results reviewed, decisions), and the sign-off in QM-SCO-14 should support a provider-level countersignature.
- **QM-NOT-05:** The pack's key data prints "n sent, x on time" using the same single 24-hour `dueAt` (`cqc-evidence-pack-context.service.ts:385-387`). A wrong deadline therefore also produces a wrong on-time statistic *in a document given to CQC*. That raises the impact.

## Out of scope / noticed elsewhere

- Hard-coded real-looking personal names in `careflow-api/src/temporary-inspectors/service-user-options.seed.ts:2-15` ("Sathyabhama Amma Pillai PRIVATE", etc.). This needs a DPO review: are they from a real legacy dataset? Remove them from git history if so (DPC).
- The temporary inspector login is audited (`auth.service.ts:160-236`), but the login page pre-fills a dev password when not using an inspector link (`careflow-admin/src/features/auth/pages/LoginPage.tsx:32`). Check it is excluded from production builds (SEC).
- `DELETE /audit-logs` (`careflow-api/src/audit-logs/audit-logs.controller.ts:37-45`) is already logged in the index. Through this lens it directly undermines the UI promise "The audit log keeps a record of it" on action deletion (`careflow-admin/src/features/cqc-mock-inspection/components/ActionsSection.tsx:269-270`) (GOV).
- AI model hard-coded as `claude-haiku-5-5` in `careflow-api/src/initial-assessments/initial-assessment-ai-fill.service.ts:17`, with usage held in process memory only (`:105`). Already noted under QM-GOV-18 (INT).
- The mock template text "Falls and pressure ulcers … (and notified when grade 3 or 4)" (`careflow-api/prisma/seed-data/mock-inspection-library/MI-016.json`) states a notification rule that should be checked against current CQC Regulation 18 serious-injury guidance before it is presented as a requirement (NOT/SCO content review).
