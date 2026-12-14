# QM-INT — Platform integration and product differentiation (round 2 lens)

## Lens overview

**What I looked at.** I mapped every module in `careflow-api/src` (about 150 folders) and the matching admin features against the question an inspector or a regional director asks: "what does this system already know about the quality of care, and does the Quality module use it?" I traced the Quality module's inbound dependencies, i.e. who imports `cqc-*` / `quality-audits` and who writes `cqcEvidence`. I also traced its outbound reads: which Prisma models `cqc-dashboard`, `cqc-evidence-pack` and `cqc-mock-inspection` query. Then I read the data models and the existing analytics services of the source modules: ECM call monitoring, eMAR, incidents and duty of candour, safeguarding, feedback (complaints and compliments), surveys and the survey benchmark hub, learning, supervision, HR and recruitment, body map, DoLS, observations and wellbeing, policies, rota/scheduled visits and the Temporary Inspector login. Finally I compared the result with the Access teardown and current competitor material (Radar Healthcare, Birdie Q-Score, Log my Care AI audits, QCS mock inspection tool, Person Centred Software, Nourish, Access Evo).

**Scenarios traced end to end.**
1. A carer misses three visits in a week at Branch A. ECM classifies them (`ecm-reports.service.ts:326-360`). Does "Safe and effective staffing" on the CQC dashboard move? **No.** Nothing in `cqc-*` reads ECM.
2. A grade-3 pressure ulcer is recorded on the body map and a fall is reported as an incident. Can the provider show a falls or pressure-ulcer rate per 1,000 occupied bed days or per 1,000 care hours, trended by branch? **No.** There is no denominator model, no pressure-ulcer category, and no "acquired in our care" flag.
3. An incident is closed with lessons learned, care plan changes and learning shared, plus a completed duty-of-candour record. Does any of it reach evidence for "Learning culture" or the Reg 20 picture? **No.** Only a raw incident count appears, in the pack's key-data table.
4. Training compliance falls from 96% to 81% over six months. Can anyone show the trend? **No.** `LearningComplianceSnapshot` is one overwritten row per employee and course, and there is no history.
5. A manager creates a Temporary Inspector login for an announced inspection. What can the inspector see? **Nothing.** The login carries a permission no endpoint accepts, and its "service user" scope is a hard-coded placeholder list, not real records.
6. A mock inspection reviewer scores "Medicines optimisation". What platform data does the workspace show? Manually entered evidence, surveys and policies only (`cqc-mock-inspection.service.ts:1028-1112`). It shows no MAR exceptions, no medication incidents and no eMAR audit.

**Overall judgement.** CareFlow has, unusually, *all* of the operational data a quality product needs, and several source modules already compute rigorous, well-defined indicators:
- ECM punctuality has numerator and denominator definitions plus a threshold version (`ecm-reports.service.ts:326-360`).
- eMAR has an exceptions overview (`dashboard/medication-overview.service.ts:109-180`).
- Incidents have analytics (`incidents/incident-analytics.service.ts:105`).
- Learning has a compliance matrix, and supervision has an expected-sessions overview.
- Surveys have an **anonymised cross-provider benchmark hub** (`surveys/survey-benchmarks.service.ts:36-47`).

The Quality module uses almost none of this. Only surveys flow into evidence (`cqc-survey-evidence.service.ts:569-641`). The CQC dashboard and reports read only evidence, mock inspections and notifications (`cqc-dashboard.service.ts:547-578`). The pack shows twelve-month raw counts with no rates, trends or comparators (`cqc-evidence-pack-context.service.ts:167-479`). There is no event backbone (`EventEmitter2`/outbox is absent outside two unrelated files), so no module can tell another that something happened. No indicator is stored as a time series. Records are attributed to locations through the person's *current* `locationId` or not at all.

Today CareFlow is therefore a standalone quality tool that happens to share a database with a care platform. Its competitive position is weaker than Birdie's (which already scores operational data monthly), Person Centred Software's (GP Connect since 2021) and Access's (native Care Planning ↔ Compliance sync, Evo across care, workforce and clinical data). The fix is structural: an event/outbox spine, temporal location attribution, a versioned indicator catalogue stored as dated facts, framework-element mapping, and inspector-facing surfaces built on those. That is what would turn the platform's data advantage into a defensible product advantage. This file logs 22 new items; overlaps are recorded under Additions.

### Platform signal map (module → what it records → quality statements → feeds Quality today? → root cause)

SAF statement names are used. KLOE equivalents follow once QM-GOV-12 lands.

| Source module (API / admin) | What it records | Should feed (SAF statements · evidence category) | Feeds Quality today? | Root cause it doesn't |
|---|---|---|---|---|
| `ecm/` (call monitoring) · admin `ecm` | Visit evaluations with arrival, duration and missed classification, confidence, exceptions, notification evidence (`schema.prisma:9079-9460`) | Safe and effective staffing; Safe systems, pathways and transitions; Care provision, integration and continuity · Processes / Outcomes | **No**. No import of ecm in `cqc-*`. | No event or indicator contract. ECM KPIs live only in `ecm-reports.service.ts`. → QM-INT-01 |
| `scheduled-visits/`, `schedules/`, `job-allocations/` (rota) | Planned and actual visits, allocations, carer per visit (`schema.prisma:8338`) | Care provision, integration and continuity; Safe and effective staffing · Processes | **No** | No continuity or deployment indicator anywhere. → QM-INT-21 |
| `medication-administration*`, `medication-*` (eMAR) · admin `emar` | MAR events GIVEN/NOT_GIVEN/REFUSED/MISSED/HELD (`schema.prisma:6689-6699`), controlled-drug witness, stock, reviews | Medicines optimisation · Processes / Outcomes | **No**. The pack has no medication figure except incident category MEDICATION. | MAR exceptions and medication incidents are never reconciled. No error taxonomy. → QM-INT-04 |
| `incidents/` (+ candour, outcome) · admin `incidents`, `accidents` | Incidents, severity, category/subtype, investigation, `IncidentOutcome` lessons, changes made, learning shared (`schema.prisma:14500-14527`) | Learning culture; Involving people to manage risks; Safe environments · Processes / Outcomes | **Counts only** in the pack (`cqc-evidence-pack-context.service.ts:259-294`) | Evidence capture is survey-specific (QM-EVD-01). No rate denominators. → QM-INT-05, Additions |
| `incidents/incident-candour.*` | Reg 20 decision, harm types, three steps with dates, attempts (`schema.prisma:14063-14130`) | Learning culture; Shared direction and culture (openness) · Processes | **No** | Candour is a sub-record of incidents with no compliance indicator. → QM-INT-03 |
| `safeguarding/` · admin `safeguarding` | Cases, category, risk, raisedAt / reportedToManagerAt / laReferredAt, outcome, lessons (`schema.prisma:16902-16958`) | Safeguarding · Processes / Outcomes | **Counts only** (raised, open) | Confidentiality and no aggregate-evidence model. → QM-INT-02 |
| `feedback/` (complaints, compliments) · admin `complaints` | acknowledgeDueAt/At, responseDueAt/respondedAt, outcome, lessonsLearned, sharedWithStaffAt (`schema.prisma:16166-16176`) | Listening to and involving people; Learning culture · People's experience / Feedback | **Counts only** | The response-time and learning data is never computed. → QM-INT-07 catalogue, QM-EVD-01 |
| `surveys/` (+ benchmark hub) | Surveys, responses, themes, alerts, benchmark quartiles (`schema.prisma:18504-18549`) | People's experience; Staff feedback; Freedom to speak up | **Yes** (only integrated source) | — (but the benchmark is not reused → QM-INT-15. Whistleblowing theme detected but not acted on → QM-INT-13) |
| `learning/` · admin `learning` | Assignments, completions, competencies, `LearningComplianceSnapshot` current state only (`schema.prisma:13504-13531`) | Safe and effective staffing; Capable leaders · Processes | **One % in the pack**, computed from a *different* table (`EmployeeCompliance`) | No history and two conflicting definitions. → QM-INT-06 |
| `supervision/` · admin `supervision` | Sessions, attendees, actions, expected cadence (`supervision.service.ts:244`) | Safe and effective staffing; Workforce wellbeing and enablement | **Count of sessions held** only | No compliance-against-expected indicator. → QM-INT-06 |
| `employee-*`, `hr/`, `employee-leaving-records`, `employee-absences` | Leavers and reasons (`schema.prisma:2631`), agency/bank flags (`:1901-1909`), absence records (`:1681`) | Safe and effective staffing; Workforce wellbeing; Workforce EDI · Processes | **No** | No turnover, stability, agency or sickness indicator exists anywhere (grep "turnover": none). → QM-INT-06 |
| `hr/recruitment/`, `employee-compliance/` | Candidates, vacancies, DBS and other compliance types | Safe and effective staffing (Reg 19 / Schedule 3) | **DBS % in the pack** | No recruitment-file completeness signal. → QM-INT-22 |
| `body-map/` | Pressure, wound and injury records with assessments (`schema.prisma:3861-4093`) | Involving people to manage risks; Monitoring and improving outcomes · Outcomes | **No** (own "CQC" PDF export only, QM-EVD-25) | No category, no acquired-in-care flag, no locationId. → QM-INT-05, QM-INT-20 |
| `service-user-observations/` (+ wellbeing scores) | Observations, NEWS2-type vitals, wellbeing dimension levels (`schema.prisma:7583-7661`) | Monitoring and improving outcomes; Supporting people to live healthier lives · Outcomes | **No** | Outcome measures not modelled as evidence. → QM-INT-12 |
| `service-user-care-plans/`, `review-reminders/`, `care-pathway/` | Published versions, acknowledgements, reassessment flags, review reminders (`schema.prisma:4688-4810, 2582-2620`) | Assessing needs; Person-centred care; Planning for the future | **No** | No review-timeliness indicator. → QM-INT-11 |
| `service-users` DoLS records | application, issue and renewal dates, isCurrent (`schema.prisma:5676-5698`) | Consent to care and treatment | **No** | No expiry status (also QM-NOT-02). → QM-INT-11 |
| `policies/` | Documents, versions, audiences, acknowledgements (`schema.prisma:14877-14890`), module links (`:14564-14581`) | Governance, management and sustainability; Shared direction | **Adopted policies per statement** via static library JSON (`cqc-mock-inspection-policies.service.ts:31-37`) | Policies have no framework link and acknowledgement % is unused. → QM-INT-14 |
| `quality-audits/` | Audits and answers | All, by template | **No** (QM-AUD-06) | — existing item |
| `service-user-portal/` | Portal accounts, visit plans, medications views | People's experience; Providing information | **No** | Not a feedback channel into evidence. → QM-INT-12 |
| `on-call/`, `specialist-pathways/`, `special-visits/` | Out-of-hours calls with categories; pathway risks and reviews | Responding to immediate needs; Safe systems, pathways and transitions | **No** | Same root cause as QM-EVD-01 / QM-INT-07 |
| `temporary-inspectors/` | Time-boxed inspector logins (`schema.prisma:2655-2681`) | Inspector access | **Disconnected** | → QM-INT-10 |
| External (GP Connect, NHS SCR, PDS, Capacity Tracker, ASC-WDS, LA portals) | — | Partnerships and communities; How staff, teams and services work together | **None exist** | No interoperability layer. → QM-INT-16, QM-INT-17 |

---

### QM-INT-01 — Turn ECM call-monitoring KPIs into time-series quality signals and statement-linked evidence
- **Severity:** High
- **Capability:** insight / core
- **Where:** `careflow-api/src/ecm/ecm-reports.service.ts:118`, `:326-360` (KPI definitions and values), `:392-428` (`compliance()`), `careflow-api/src/ecm/ecm-graph-analytics.service.ts:311`, `careflow-api/prisma/schema.prisma:9079-9144` (`EcmVisitEvaluation`), `:9188` (`EcmException`), `careflow-api/src/cqc-dashboard/cqc-dashboard.service.ts:547-578`, `careflow-api/src/cqc-evidence-pack/cqc-evidence-pack-context.service.ts:167-479`, `careflow-admin/src/features/cqc-dashboard/pages/CqcDashboardPage.tsx` (no visit or ECM reference; grep)
- **Current behaviour:** ECM already produces regulator-grade KPIs with explicit definitions:
  - punctuality = ON_TIME ÷ (evaluations − confirmed missed), with exclusions;
  - electronic monitoring rate;
  - late/early arrivals, short/long visits, potential and confirmed missed;
  - manual attendance;
  - a `thresholdVersion` and operational time zone.

  None of this reaches the Quality module. `cqc-dashboard`, `cqc-evidence-pack` and `cqc-mock-inspection` never import `ecm` (grep of imports outside `cqc-*`, `quality-audits`). The evidence pack's key data has no visit figure. ECM KPIs are computed on demand for a date range and never stored, so there is no monthly history to trend or compare.
- **Root cause:**
  - The platform has no indicator contract between operational modules and the quality domain. Each module computes its KPIs inside its own report service, for its own screen.
  - Values are not persisted as dated facts. The only way to get "last 12 months by branch" is to re-run the report for each month and branch.
  - Visit evaluations carry no framework mapping.
- **Why it matters:**
  - Late and missed calls are the single most scrutinised domiciliary-care quality signal for CQC and commissioners, and the root of most safeguarding and neglect findings.
  - Birdie's Q-Score is built on exactly this call-monitoring data, and Access Evo advertises unified care and workforce analytics.
  - A CareFlow customer with ECM on every visit still sees "All good" on the CQC dashboard during a missed-visit spike. That is the clearest possible proof to a buyer that the quality module is not integrated.
- **Enterprise fix:**
  1. Implement an `EcmIndicatorProjector` in the indicator engine (QM-INT-07). It is a scheduled projection, not per-event, because classifications settle after a grace window: it runs nightly for D-2 and re-runs for any day whose evaluations changed, using `EcmVisitEvaluation.updatedAt` as a watermark. It writes `QualityIndicatorFact` rows per location per operational day: `ecm.punctuality_pct`, `ecm.confirmed_missed_per_1000_visits`, `ecm.short_visit_pct`, `ecm.electronic_monitoring_pct`, `ecm.open_exceptions_aged_gt_7d`.
  2. Each fact stores numerator, denominator, exclusions, `definitionVersion` and the ECM `thresholdVersion`. The idempotency key is `(indicatorCode, locationId, periodStart, periodGrain, definitionVersion)`.
  3. Attribute each visit to the location that owned the scheduled job on the visit date (QM-INT-20).
  4. Seed indicator-to-framework mappings (QM-INT-07 `IndicatorFrameworkLink`): Safe and effective staffing; Safe systems, pathways and transitions; Care provision, integration and continuity.
  5. Monthly, the projector raises an INDICATOR-type evidence item per location (aggregate only, no person data), with the metric series attached. It supersedes the previous month by `sourceKey = indicator:ecm.punctuality_pct:<locationId>:<yyyy-mm>`.
  6. Show the ECM signals on the CQC dashboard per statement, in the pack's key data (replacing raw counts), and in the mock-inspection statement panel (QM-INT-08).
  7. Readiness rule (QM-EVD-06): confirmed missed visits above the configured threshold, or punctuality trending down three months in a row (SPC rule), raises an attention item that links to the ECM exception register filtered to the location and period.
- **Acceptance criteria:**
  - [ ] For a seeded month, `ecm.punctuality_pct` on the CQC dashboard equals the value returned by `GET /ecm/reports/compliance` for the same location and dates.
  - [ ] Re-running the projector for the same day creates no duplicates. Changing an evaluation re-projects that day only.
  - [ ] The pack shows punctuality and missed visits per 1,000 visits with a 12-month sparkline and the definition text.
  - [ ] A missed-visit spike over threshold produces a dashboard attention item that drills to the filtered exception register.
- **Related:** QM-INT-07, QM-INT-20, QM-EVD-01, QM-EVD-06, QM-EVD-07, QM-NOT-09 (staffing trigger)
- **Verified:** code-read + traced through call path (imports of `cqc-*` outside the module; ECM report service)

### QM-INT-02 — Bring safeguarding into the quality picture as confidentiality-safe aggregate evidence and timeliness indicators
- **Severity:** High
- **Capability:** core / regulatory
- **Where:** `careflow-api/prisma/schema.prisma:16902-16958` (`SafeguardingCase`: `category` `:16906`, `locationId` `:16910`, `laReferredAt` `:16918`, `outcome` `:16921`, `lessonsLearned` `:16922`, `reportedToManagerAt`), `careflow-api/src/cqc-evidence-pack/cqc-evidence-pack-context.service.ts:295-319`, `careflow-api/src/cqc-dashboard/cqc-dashboard.service.ts:123-193`
- **Current behaviour:**
  - The only safeguarding data Quality uses is two counts in the pack: concerns raised in 12 months, and how many are still open (`:303-307`).
  - Nothing is computed about timeliness (raised → reported to manager → referred to the local authority), category themes, repeat concerns about the same person or staff member, outcomes, or whether lessons were recorded.
  - Safeguarding is absent from the CQC dashboard and from mock inspections. QM-EVD-01's adapter list does not include it.
- **Root cause:**
  - Safeguarding records are highly confidential (QM-NOT-12), and the evidence model has only one shape: a record-level `CqcEvidence` row with free text and files. No *aggregate* evidence type exists that can describe a confidential process without exposing the cases.
  - The pack therefore falls back to counts, and the dashboard ignores the area.
- **Why it matters:** "Safeguarding" is a Safe statement that inspectors always probe. They ask how quickly concerns are escalated, what themes recur, and how learning changed practice. The data to answer those questions is in CareFlow but cannot be shown without exporting case files. That pushes managers into manual summaries, which is the exact work the platform should remove.
- **Enterprise fix:**
  1. Add aggregate indicators, projected nightly per location (QM-INT-07):
     - `safeguarding.median_hours_raised_to_manager`;
     - `safeguarding.pct_la_referred_within_target` (target configurable per organisation and local authority);
     - `safeguarding.open_aged_gt_28d`;
     - `safeguarding.repeat_concern_people`;
     - `safeguarding.by_category`;
     - `safeguarding.pct_closed_with_lessons`.
  2. Apply small-number suppression (reuse the survey `BENCHMARK_MIN_ANSWERS` principle). Category breakdowns below N show "<5".
  3. Monthly aggregate evidence per location is mapped to Safeguarding and Learning culture. It contains no names and no free text. The lessons narrative becomes evidence only when a manager *promotes* a redacted lessons summary from the case, an explicit human step recorded with `promotedById` and a redaction check.
  4. The adapter respects case privacy: cases with restricted access contribute to counts but never to promoted text.
  5. Show the indicators on the dashboard and in the mock statement panel, with drill-through only for users holding `safeguarding.read` and branch access.
- **Acceptance criteria:**
  - [ ] The pack and dashboard show escalation timeliness and themes per location without any person identifier.
  - [ ] Categories with fewer than 5 cases are suppressed in exports.
  - [ ] A lessons summary appears in evidence only after a named manager promotes it. The promotion is audited.
  - [ ] Users without safeguarding permission see aggregate tiles but cannot drill through.
- **Related:** QM-INT-07, QM-INT-20, QM-EVD-01, QM-EVD-11, QM-NOT-12, QM-NOT-19
- **Verified:** code-read

### QM-INT-03 — Compute duty-of-candour compliance and surface it as Reg 20 evidence and a readiness rule
- **Severity:** High
- **Capability:** regulatory / insight
- **Where:** `careflow-api/prisma/schema.prisma:14063-14130` (`IncidentCandour`: `decision`, `harmTypes` `:14073`, `decidedAt` `:14079`, `dutyStartedAt` `:14081`, step 1 `toldOn`/`apologyGiven`, step 2 `writtenSentOn`, step 3 `resultsSharedOn`, `unableToNotify`; `IncidentCandourAttempt` `:14130`), `careflow-api/src/incidents/incident-candour.service.ts`, `careflow-api/src/incidents/incident-candour.util.ts`, `careflow-api/src/cqc-evidence-pack/cqc-evidence-pack-context.service.ts:259-294` (incidents: counts only)
- **Current behaviour:**
  - CareFlow records the Regulation 20 process in more detail than most competitors: decision with harm types, the health professional's opinion, the three steps with dates and methods, and attempts when the person cannot be reached.
  - Quality uses none of it. There is no "notifiable safety incidents where the duty was met in time" figure, no list of overdue candour steps, no evidence item for the Well-led/Safe statements, and no dashboard rule.
  - Grep for `incidentCandour` across `src/cqc-*`, `src/quality-audits` and `src/dashboard` returns nothing.
- **Root cause:**
  - Candour was modelled as an incident sub-record with its own screen. The platform has no mechanism for a sub-record's *compliance state* to surface as an organisation-level signal (QM-INT-07).
  - There is no SLA definition for "as soon as reasonably practicable" or for the written follow-up.
- **Why it matters:**
  - Failure to comply with Reg 20 is a criminal offence for the steps CQC can prosecute, and a classic inspection and commissioner finding.
  - A provider whose system holds a complete candour log but cannot produce a compliance rate looks no better at inspection than one that keeps paper.
- **Enterprise fix:**
  1. Add organisation-configurable candour SLAs (`CandourPolicy{stepCode, targetDays, basis: dutyStartedAt}`), versioned.
  2. A nightly projector computes per location:
     - `candour.notifiable_incidents`;
     - `candour.pct_step1_within_target`, `pct_step2_within_target`, `pct_step3_completed`;
     - `candour.overdue_steps`;
     - `candour.pct_decision_recorded_within_target`.
     It also flags incidents with Reg 20 harm types but no candour decision. Reuse `harmTypes` and incident severity, and keep consistent with QM-NOT-09.
  3. A readiness rule fires on any overdue step or any undecided notifiable incident, linking to the filtered incident list.
  4. Monthly aggregate evidence is mapped to Learning culture and Shared direction and culture.
  5. The pack prints a candour compliance table, without names.
- **Acceptance criteria:**
  - [ ] An incident with `decision=YES` and no `writtenSentOn` after the target appears as an overdue candour step on the CQC dashboard.
  - [ ] An incident whose severity or harm suggests notifiable harm with no candour record is flagged.
  - [ ] Pack candour figures reconcile with the incident candour list for the same period and branch.
- **Related:** QM-INT-07, QM-NOT-09, QM-EVD-06
- **Verified:** code-read + grep (no consumer of `IncidentCandour` outside incidents)

### QM-INT-04 — Build a medication-safety signal that reconciles eMAR exceptions with medication incidents
- **Severity:** High
- **Capability:** insight / data integrity
- **Where:** `careflow-api/prisma/schema.prisma:6689-6699` (`MedicationAdministrationStatus`), `:7271` (`MedicationAdministrationEvent`), `:6850` (`MedicationStatusCode`, categories EXCEPTION/WARNING/CRITICAL `:6701-6711`), `careflow-api/src/dashboard/medication-overview.service.ts:109-180` (period status groups, `controlledNoWitness`, stock, reviews), `careflow-api/src/dashboard/home-signals.service.ts:102` (`medicationExceptions`), `careflow-api/src/cqc-evidence-pack/cqc-evidence-pack-context.service.ts:285` (medication = incident category count only)
- **Current behaviour:**
  - The eMAR records every dose outcome, and the medication overview already computes missed, refused, not-given, controlled-drug-without-witness, unsigned deliveries and stock discrepancies for a period.
  - The quality pack's only medicines figure is "Medication incidents", a count of incidents in category MEDICATION.
  - The two are never reconciled. A MISSED dose on the MAR does not create, link to or require a medication incident, and a medication incident does not link to MAR events (`IncidentRelatedCareRecord` exists, `schema.prisma:14433`, but no MAR-specific rule).
  - There is no rate (errors per 1,000 administrations), no taxonomy of error type (omission, wrong dose, wrong time for a time-critical medicine, wrong person, recording error), and nothing on the CQC dashboard or in mock inspections for "Medicines optimisation".
- **Root cause:**
  - "Medication error" is not a domain concept. eMAR models administration outcomes and incidents model reported events, and no shared classification or link rule joins them.
  - Without it, every figure is either an under-count (incidents only) or an over-count (all MAR exceptions, including legitimate refusals).
- **Why it matters:**
  - Medicines optimisation is one of the most frequently breached areas in adult social care inspections.
  - A defensible medication-error rate, with evidence that every omission was investigated, is a strong differentiator. It is also something a standalone compliance tool (QCS, Radar) cannot compute, because it lacks the MAR.
- **Enterprise fix:**
  1. Introduce `MedicationSafetyEvent{id, sourceType: MAR_EVENT|INCIDENT|AUDIT_FINDING, sourceId, errorType (versioned catalogue), timeCritical, harmLevel, locationId (attributed), occurredAt, reconciledIncidentId?, reviewedById, reviewOutcome}`.
  2. Rules:
     - a MISSED or NOT_GIVEN dose without an accepted reason code, or a time-critical dose outside its window, creates a `MedicationSafetyEvent` needing review;
     - a reviewer classifies it as a recording error or a genuine omission, and raises or links an incident when the policy says so;
     - medication incidents create events automatically.
  3. Use an outbox event `mar.administration_recorded` (QM-GOV-25), idempotent on the MAR event id.
  4. Indicators: `medication.errors_per_1000_administrations` (by error type), `medication.time_critical_late_pct`, `medication.controlled_without_witness`, `medication.unreviewed_exceptions_aged`, `medication.pct_errors_with_incident`.
  5. Map them to Medicines optimisation. Show them on the dashboard, in the pack and in the mock statement panel. Feed medicines audit templates (QM-AUD-01) with the sample of exceptions to audit.
- **Acceptance criteria:**
  - [ ] A MISSED time-critical dose with no reason creates a reviewable safety event within one worker cycle.
  - [ ] The medication error rate per 1,000 administrations for a branch and month reconciles to MAR counts.
  - [ ] The share of genuine omissions with a linked incident is shown, and the unlinked ones are listed.
  - [ ] The pack medicines section shows the rate and its trend, not just the incident count.
- **Related:** QM-INT-07, QM-INT-08, QM-AUD-01, QM-GOV-25
- **Verified:** code-read

### QM-INT-05 — Make clinical outcome measures computable: denominators, pressure-ulcer classification and in-care attribution
- **Severity:** High
- **Capability:** data integrity / insight
- **Where:** `careflow-api/prisma/schema.prisma:3861-3913` (`BodyMapRecord`: `recordType` PRESSURE `:423`, `subType String?`, no category or grade, no origin, **no `locationId`**), `:4073-4092` (`BodyMapPressureAssessment`: free strings), `careflow-api/src/cqc-evidence-pack/cqc-evidence-pack-context.service.ts:281-293` (falls = incident subtype count), `careflow-api/src/incidents/incident-analytics.service.ts:105-200` (counts only); grep for `bedDay|occupan|per 1000` in `src` and the schema finds nothing; no room/bed/admission model (`grep "^model .*(Room|Bed|Admission|Occup)"` is empty); `ScheduleArea.serviceTypes String[]` (`schema.prisma:7934`)
- **Current behaviour:**
  - Falls appear only as a 12-month count of incidents with subtype FALL. Pressure ulcers appear nowhere in Quality.
  - None of the standard care-home and home-care outcome measures can be produced:
    - falls per 1,000 occupied bed days, or per 1,000 care hours for home care;
    - falls with harm;
    - pressure ulcers category 2+ developed in our care, per 1,000 bed days;
    - avoidable hospital admissions;
    - infections;
    - weight loss over 5% (MUST).
  - Pressure records have no category (1–4, unstageable, deep tissue injury), no "present on admission / start of care vs developed in our care" flag, and no location. A person who moves branch carries their history to the new branch.
- **Root cause:**
  - The data model captures clinical *observations* but not the *epidemiology*. There are no exposure denominators (bed days, people-supported days, delivered care hours), no standard classification fields, and no attribution of the event to the service responsible at the time.
  - Outcome measurement was never a design goal of these modules.
- **Why it matters:**
  - Outcome measures are what separates "we have a policy" from "people are safer here".
  - CQC's "Monitoring and improving outcomes" statement, commissioner contract monitoring (e.g. PAMMS) and NHS enhanced-health-in-care-homes programmes all ask for rates, not counts.
  - A 40-bed home with 6 falls and a 10-bed home with 6 falls are not equivalent. Counts across branches of different sizes mislead boards.
- **Enterprise fix:**
  1. **Denominators.** Add an `ExposureDaily{locationId, date, serviceType, occupiedBedDays, peopleSupported, deliveredCareHours, deliveredVisits}` projection:
     - residential: occupancy from service-user admissions and absences, which needs a residential occupancy model (rooms/beds and admission/discharge events, today absent; tie to QM-SCO-09 service type);
     - domiciliary: delivered hours and visits from ECM-confirmed visits.
  2. **Classification.** Add structured fields to `BodyMapRecord` for PRESSURE: `pressureCategory` enum (CAT1–4, UNSTAGEABLE, DTI, MOISTURE_ASSOCIATED), `origin` (PRESENT_AT_START_OF_CARE | DEVELOPED_IN_CARE | UNKNOWN), `attributedLocationId`, `healedAt`. Validate with NHS England/NPIAP categories. Add `harmLevel` to fall incidents using the NRLS/LFPSE harm grading.
  3. **Indicators.** `falls.per_1000_obd`, `falls.with_harm_per_1000_obd`, `falls.per_1000_care_hours`, `pressure.cat2plus_in_care_per_1000_obd`, `hospital.unplanned_admissions_per_1000_obd`, `weight.loss_gt5pct_people`, each with a definition version.
  4. Backfill classification through a guided review queue. Do not infer it.
- **Acceptance criteria:**
  - [ ] A pressure record cannot be saved as PRESSURE without category and origin.
  - [ ] Falls per 1,000 occupied bed days for a residential branch and month equals falls ÷ occupied bed days × 1,000, with both numbers visible.
  - [ ] Pressure ulcers that developed in care are attributed to the location at the time the record was first noticed, even after the person moves.
  - [ ] Branches of different sizes are compared by rate on the dashboard.
- **Related:** QM-INT-07, QM-INT-20, QM-SCO-09, QM-AUD-01
- **Verified:** code-read + grep (no denominator or occupancy model)

### QM-INT-06 — Provide workforce quality indicators with history: turnover, stability, agency use, sickness, supervision and training compliance
- **Severity:** High
- **Capability:** insight / data integrity
- **Where:** `careflow-api/prisma/schema.prisma:2631-2652` (`EmployeeLeavingRecord`), `:1901-1909` (`isAgencyStaff`, `isBankStaff`), `:1681` (`EmployeeAbsenceRecord`), `:13504-13531` (`LearningComplianceSnapshot` `@@unique([employeeId, courseId])`, overwritten in place), `careflow-api/src/learning/learning-compliance.service.ts:142` (`recalculateForAssignment`), `careflow-api/src/supervision/supervision.service.ts:244` (`overview`), `careflow-api/src/cqc-evidence-pack/cqc-evidence-pack-context.service.ts:407-470` (training % from `EmployeeCompliance`, supervisions held as a count), `careflow-admin/src/features/compliance/pages/ComplianceDashboardPage.tsx:160` (training from learning)
- **Current behaviour:**
  - Grep for "turnover" in the API returns nothing.
  - Leavers, agency and bank flags and absence records exist, but no module computes staff turnover, stability, agency or bank share of hours, sickness-absence rate, vacancy rate, or new-starter attrition.
  - Supervision compliance against expected cadence is computed for the supervision screen but never reaches Quality. The pack prints only "Supervisions held: N", with no denominator.
  - Training compliance is computed in two places with different definitions (QM-EVD-07). Both are *current state only*: `LearningComplianceSnapshot` keeps one row per employee and course and overwrites it, and `EmployeeCompliance` holds current status. Last quarter's compliance cannot be reconstructed, so no trend can be shown.
- **Root cause:**
  - HR and learning were modelled as operational state ("what is true now"), not as measurable history.
  - There is no workforce fact table and no snapshotting job, and the Quality domain has no workforce indicators in its vocabulary.
- **Why it matters:**
  - "Safe and effective staffing" and "Workforce wellbeing and enablement" are judged on stability, training and supervision.
  - Turnover and agency reliance are leading indicators of quality decline that boards and commissioners track monthly, and Skills for Care publishes sector turnover that providers compare against.
  - Without history, a provider cannot evidence improvement, which is the core of a "Good → Outstanding" narrative.
- **Enterprise fix:**
  1. Add a nightly `WorkforceFactDaily{locationId, date, headcount, fte, leavers, voluntaryLeavers, starters, leaversWithin12mOfStart, agencyHours, bankHours, contractedHours, sicknessDays, availableDays, supervisionsDue, supervisionsCompleted, trainingRequired, trainingInDate}`. Attribute staff to their employment location on that date (QM-INT-20).
  2. Snapshot learning and compliance state daily into the fact table rather than changing their operational tables.
  3. Indicators: `workforce.turnover_12m_pct` (Skills for Care definition), `workforce.stability_pct`, `workforce.agency_hours_pct`, `workforce.sickness_pct`, `workforce.supervision_compliance_pct`, `training.mandatory_in_date_pct` (one definition, resolving QM-EVD-07), `dbs.in_date_pct`.
  4. Map them to Safe and effective staffing, Workforce wellbeing and enablement, and Capable, compassionate and inclusive leaders.
  5. Show them on the dashboard with a 24-month trend and branch comparison, and in the pack.
- **Acceptance criteria:**
  - [ ] The 12-month turnover for a branch is computed from leaver records, and the definition is shown.
  - [ ] Training compliance for any past month can be displayed after the fact table has been running, and it does not change when today's data changes.
  - [ ] Supervision compliance shows completed vs expected, not a raw count.
  - [ ] The pack, the CQC dashboard and `/compliance` show the same training figure.
- **Related:** QM-INT-07, QM-INT-17 (ASC-WDS), QM-INT-20, QM-EVD-07
- **Verified:** code-read + grep

### QM-INT-07 — Build a versioned quality-indicator engine with dated facts, framework links, trend detection and branch comparison
- **Severity:** High
- **Capability:** insight / core
- **Where:** `careflow-api/src/cqc-dashboard/cqc-dashboard.service.ts:547-578` (reports = evidence added, mock, notifications only), `:123-193` (dashboard), `careflow-api/src/cqc-evidence-pack/cqc-evidence-pack-context.service.ts:167-479` (counts computed live, `KEY_DATA_MONTHS` window, no rates or trend), `careflow-admin/src/features/cqc-dashboard/pages/CqcDashboardPage.tsx`, `CqcReportsPage.tsx` (no operational indicator; grep for incident/training/missed/medication finds none); module analytics computed ad hoc: `ecm-reports.service.ts:118`, `incident-analytics.service.ts:105`, `learning-dashboard.service.ts:19`, `medication-overview.service.ts:109`, `supervision.service.ts:244`
- **Current behaviour:**
  - Every module has its own analytics endpoint, computed live per request, with its own definitions and scope handling.
  - None stores values over time, none is linked to a quality statement, and none appears on the CQC dashboard or reports.
  - The CQC reports page charts "evidence added per month" and mock scores, which are activity measures, not quality.
  - There is no trend detection beyond eyeballing, no threshold per organisation, and no comparison of branches by rate.
- **Root cause:**
  - The product has no concept of an *indicator* as a first-class, versioned definition with a computed, persisted series. Analytics were built as screens, not as a measurement system.
  - QM-EVD-07 proposes a shared metrics service for *current-value consistency*. It does not cover history, framework linkage, statistical signals or lineage.
- **Why it matters:**
  - Inspectors and boards judge improvement over time. Birdie's Q-Score and Nourish Insights sell monthly operational quality scores.
  - Without an indicator engine, every item in this file (ECM, medication, falls, workforce, candour, safeguarding, complaints) needs its own bespoke code path, which is how the current fragmentation arose.
- **Enterprise fix:**
  1. **Catalogue.** `QualityIndicator{code, name, description, numeratorDef, denominatorDef, unit, direction (higher/lower better), grain (day/week/month), scopeLevels, sourceModule, definitionVersion, status, owner}` and `IndicatorThreshold{indicatorCode, orgId|locationId, green, amber, red, effectiveFrom}`. Version every definition change, and never recompute history silently.
  2. **Facts.** `QualityIndicatorFact{indicatorCode, definitionVersion, locationId, periodStart, periodGrain, numerator, denominator, value, suppressed, computedAt, inputWatermark}`, partitioned by month, unique on the natural key. Projectors per source module run as scheduled jobs (QM-GOV-05) driven by outbox events (QM-GOV-25), with backfill.
  3. **Framework links.** `IndicatorFrameworkLink{indicatorCode, frameworkElementId (QM-GOV-12), evidenceCategory, weight}`, re-mapped through `mapsFrom` on framework change.
  4. **Signals.** SPC (XmR or p-charts) with the standard run rules, producing `IndicatorSignal{indicatorCode, locationId, rule, detectedAt, acknowledgedById, note}` that feeds the readiness model (QM-EVD-06) and the action plan (QM-GOV-01).
  5. **Roll-up.** Rates aggregate by summing numerators and denominators across locations, never by averaging percentages (fixes the QM-EVD-04/05 pattern for indicators). Region and organisation levels use the hierarchy from QM-GOV-10.
  6. **UI.** Add an indicator tab to the CQC dashboard per key question and statement: value, trend sparkline, SPC signal, branch league table by rate, definition tooltip, drill-through to records. Reports gain PDF/Excel export (QM-EVD-19).
  7. Public API and BI feed of facts (QM-GOV-25).
- **Acceptance criteria:**
  - [ ] Adding a new indicator requires a catalogue entry and a projector, with no dashboard code changes.
  - [ ] A definition change creates a new version, and charts show the break.
  - [ ] Region rates equal the sum of numerators over the sum of denominators of their locations (automated test).
  - [ ] Three consecutive points beyond the control limit raise a signal visible on the dashboard and linked to an action.
  - [ ] Every indicator on screen shows its definition, period, numerator and denominator.
- **Related:** QM-EVD-07, QM-EVD-06, QM-EVD-19, QM-GOV-05, QM-GOV-10, QM-GOV-12, QM-GOV-16, QM-GOV-25, QM-INT-01…06
- **Verified:** code-read

### QM-INT-08 — Show the reviewer the platform's own data in each mock-inspection statement
- **Severity:** High
- **Capability:** core / regulatory
- **Where:** `careflow-api/src/cqc-mock-inspection/cqc-mock-inspection.service.ts:1028` (policy documents), `:1069-1112` (surveys, evidence, survey responses), `:524` (`cqcEvidenceStatement`), `:2198` (`cqcEvidence`); the full list of Prisma models queried by the service contains no incident, ECM, MAR, safeguarding, feedback, learning, supervision, care plan or body-map model (grep `this.prisma.\w+` in `cqc-mock-inspection*.service.ts`)
- **Current behaviour:** When a reviewer opens "Medicines optimisation", "Safeguarding" or "Safe and effective staffing" in a mock inspection, the workspace shows:
  - linked CQC evidence (mostly typed by hand);
  - survey results;
  - library policies.

  It shows no MAR exception rate, medication incidents, safeguarding timeliness, training or supervision compliance, missed visits, complaints response performance, or recent incidents. The reviewer must open five other modules in other tabs and judge from memory. Nothing they looked at is recorded against the score.
- **Root cause:** The mock engine was built on the evidence library as its only input. Because operational data never becomes evidence (QM-EVD-01) or indicators (QM-INT-07), the engine has nothing to show, and it has no "data panel" concept of its own.
- **Why it matters:**
  - A real CQC assessment looks at the provider's data alongside people's experience.
  - A mock inspection that ignores the platform's own data is no better than QCS's standalone tool, a checklist with uploads. It discards CareFlow's biggest advantage and lets reviewers score Good in a month with a medication-error spike.
- **Enterprise fix:**
  1. Add a `StatementDataPanel` to the inspection detail. For each statement, list the linked indicators (QM-INT-07) for the inspection's scope and period, with value, trend, threshold status and SPC signals. Also list recent notable records (serious incidents, open safeguarding counts, overdue candour steps, complaints past response target), subject to the reviewer's permissions.
  2. On save, snapshot the panel into the inspection (`CqcMockInspectionStatementDataSnapshot`), immutable after completion per QM-SCO-04. The score is then reproducible against what the reviewer saw.
  3. Add scoring guards (with QM-SCO-06): scoring Good or above while a linked indicator is red requires a rationale.
  4. Include the data panel in the mock PDF.
- **Acceptance criteria:**
  - [ ] Opening "Medicines optimisation" shows the branch's medication error rate, time-critical lateness and unreviewed MAR exceptions for the inspection period.
  - [ ] A completed inspection shows the data as it was at scoring time, even after source data changes.
  - [ ] Scoring 3+ with a red linked indicator requires a rationale, which is stored and audited.
- **Related:** QM-INT-07, QM-INT-09, QM-SCO-04, QM-SCO-05, QM-SCO-06
- **Verified:** code-read + grep of queried models

### QM-INT-09 — Add person-level case tracking (pathway sampling) across care plan, visits, MAR, incidents, safeguarding and feedback
- **Severity:** High
- **Capability:** core / differentiation
- **Where:** absent. No cross-module person timeline exists: `@Get(...timeline)` endpoints are only scheduling job timelines (`careflow-api/src/schedule-timelines/schedule-timelines.controller.ts:43`, `scheduled-jobs-housekeeping.controller.ts:140`). Module-specific "CQC evidence" exports exist only for body map (`careflow-api/src/body-map/body-map.service.ts:1208-1274`) and initial assessment (`initial-assessments.service.ts:4017-4073`).
- **Current behaviour:**
  - CQC inspectors and good internal auditors "case track": they pick a sample of people and follow each one's journey. That means assessment, care plan and reviews; whether visits were on time and complete; MAR; incidents and the care plan changes after them; safeguarding; feedback and complaints; and whether the person and family were involved.
  - In CareFlow that means opening a dozen screens per person. The mock inspection has no sampling concept, and the evidence pack contains no person-level view.
  - The two module-specific "CQC evidence" exports are isolated PDFs that are not linked to the library (QM-EVD-25).
- **Root cause:** Every module owns its records and screen. There is no person-centred read model aggregating a service user's events across modules, and no sampling workflow in Quality.
- **Why it matters:**
  - Case tracking is how inspectors test whether processes work for real people ("People's experience" and "Processes" together).
  - An integrated platform can produce it instantly. No standalone tool (Radar, QCS, Access Care Compliance without Care Planning) can.
  - It is also the most effective internal quality check: the "Person Centred 360" module in the Access teardown (`reference/care-compliance-in-10/README.md`, module 14) addresses part of this.
- **Enterprise fix:**
  1. Add a `PersonCareTimeline` read model fed by the outbox (QM-GOV-25). Entries are `{serviceUserId, occurredAt, sourceModule, sourceType, sourceId, summary, attributedLocationId, sensitivity}`, covering assessment and care-plan versions and reviews, visits (ECM classification), MAR exceptions, incidents and outcomes, safeguarding (sensitivity HIGH), complaints and compliments, observations and wellbeing scores, body-map records and DoLS.
  2. Add a `CaseTrackingSample` to mock inspections and audits: choose N people by rule (random, highest risk, recent incident, new admission). Each sampled person gets a structured checklist (care plan reviewed in date? changes after incident? visits on time? MAR exceptions reviewed? person involved?) whose answers are evidence.
  3. Permission and privacy: the timeline respects each source's permissions and confidentiality. Exports for the inspector are redacted by default and identified only with explicit approval (QM-EVD-11).
  4. Inspector mode lets an inspector request a sample, and the manager releases it (QM-INT-10).
- **Acceptance criteria:**
  - [ ] For a sampled person, a single screen shows the last 90 days across at least eight modules with links to the records.
  - [ ] A mock inspection can include a case-tracking sample whose findings feed statement scores.
  - [ ] Safeguarding entries are hidden from users without safeguarding access, and their presence is indicated only as "restricted record".
- **Related:** QM-INT-08, QM-INT-10, QM-EVD-11, QM-EVD-25, QM-GOV-25
- **Verified:** code-read + grep (no cross-module person timeline)

### QM-INT-10 — Replace the disconnected Temporary Inspector login with a governed inspector workspace
- **Severity:** High
- **Capability:** security / core / differentiation
- **Where:** `careflow-api/prisma/schema.prisma:2655-2681` (`TemporaryInspector`, `serviceUserKeys String[]`), `careflow-api/src/temporary-inspectors/temporary-inspectors.service.ts:16` (`TI_PERMISSIONS = ['temporary_inspector.session']`), `:99-128` (`getAuthContextForJwt`), `careflow-api/src/temporary-inspectors/service-user-options.seed.ts:1-15` ("Placeholder until a real Service User module exists"; a hard-coded list of 12 named people with ids '1'…'12'), `careflow-api/src/auth/auth.service.ts:160-246`, `careflow-api/src/auth/strategies/jwt.strategy.ts:37`, `careflow-admin/src/features/employees/pages/TempInspectorPage.tsx`; grep for `temporary_inspector.session` in both repos finds only the definition
- **Current behaviour:**
  - Managers can create time-boxed inspector logins under Employees, with a reason and a list of "service users" the inspector may see. Login works, with audit.
  - The resulting principal has a single permission, `temporary_inspector.session`, that no controller checks. The inspector can therefore open nothing, neither the evidence pack nor any record.
  - The service-user scope is chosen from a hard-coded placeholder list unrelated to real `ServiceUser` records, and `serviceUserKeys` is never read anywhere else.
  - Separately, a seeded `CQC Inspector` *role* for normal user accounts has standing evidence read/export (QM-EVD-08/27).
  - The platform therefore has two inspector identities: one that sees too much and one that sees nothing.
- **Root cause:** The inspector-access feature was built as an authentication capability without a resource model. It defines no inspector-facing surfaces, no scope binding to real records or locations, and no link to the Quality module's packs and evidence.
- **Why it matters:**
  - Giving an inspector governed, time-boxed, audited read access to live evidence, packs and sampled case records is a strong differentiator. Inspectors increasingly assess remotely, and providers struggle to share information securely.
  - Today the feature is a dead end that a buyer would discover in a demo, and the placeholder list of named people in production code is a data-protection concern in its own right.
- **Enterprise fix:**
  1. Model `InspectorAccessGrant{id, inspectorIdentity (temporary login or external user), purpose, regulatorId, locationIds[], validFrom/To, approvedById, scope: {evidencePacks[], frameworkElements[], caseSamples[], serviceUserIds[] (real FKs)}, revokedAt}`.
  2. Remove the placeholder seed. Bind the scope to real service users or a released case-tracking sample (QM-INT-09).
  3. Retire the standing `CQC Inspector` role in favour of grants.
  4. Build an inspector workspace (separate route group with read-only components): released evidence packs (frozen per QM-EVD-10), indicators for the granted locations, released case samples (redacted unless identified access is approved), and a request channel ("please provide…") that creates a task for the manager.
  5. Log every view and download (QM-GOV-20) and give the provider an "inspector activity" report.
  6. Optionally use MFA and email OTP for temporary logins.
- **Acceptance criteria:**
  - [ ] A temporary inspector can open only the packs, indicators and case samples released under their grant, and only for its locations and period.
  - [ ] No placeholder service-user list remains, and scope references real records.
  - [ ] The provider can see every page and file the inspector opened.
  - [ ] After `validTo`, all access fails and refresh tokens are revoked.
- **Related:** QM-EVD-08, QM-EVD-10, QM-EVD-27, QM-INT-09, QM-GOV-20
- **Verified:** code-read + grep (permission checked nowhere; `serviceUserKeys` read nowhere outside the module)
- **Lead check:** Confirmed in code: `temporary-inspectors/service-user-options.seed.ts:3-14` is a hard-coded list of 12 placeholder service users. The team confirmed on 6 Dec 2026 the names are fictitious (not personal data).

### QM-INT-11 — Feed care-plan, assessment-review and consent (DoLS/MCA) timeliness into Quality as indicators and evidence
- **Severity:** Medium
- **Capability:** insight
- **Where:** `careflow-api/prisma/schema.prisma:2582-2620` (`ReviewReminderSubject` CARE_PLAN/ASSESSMENT, `ReviewReminderLog`), `:3146-3200` (`ReviewType`, `ReviewScheduleKind`), `:4688` (`CarePlanVersionAcknowledgement`), `:4728` (`CarePlanReassessmentFlag`), `:4810` (`ServiceUserCarePlanPublishedVersion`), `:5676-5698` (`ServiceUserDolsRecord`: dates and `isCurrent`, no expiry status), `careflow-api/src/review-reminders/review-reminders.ts`, `careflow-api/src/incidents/incident-care-plan-measure.util.ts`, `IncidentOutcome.changesMade` (`schema.prisma:14506`)
- **Current behaviour:**
  - Care-plan and assessment review due dates drive reminders, and incidents record whether the care plan was changed afterwards.
  - Quality computes none of the following: the share of people whose care plan review is in date, staff acknowledgement of new care-plan versions, care-plan updates within N days of an incident flagged CARE_PLAN, reassessment flags left open, or DoLS authorisations expired or due for renewal.
  - None appears under "Assessing needs", "Person-centred care" or "Consent to care and treatment".
- **Root cause:** Same as QM-INT-07: no indicator layer. In addition, DoLS has no lifecycle status from which "expired / awaiting / authorised" could be computed (see QM-NOT-02), and the incident → care-plan change loop is stored as codes, not as a link with dates.
- **Why it matters:** Out-of-date care plans and lapsed DoLS authorisations are among the most common breaches (Reg 9, Reg 11, Reg 13). Proving the loop "incident → care plan updated within 72 hours" is strong evidence for "Learning culture" and "Involving people to manage risks".
- **Enterprise fix:**
  1. Indicators: `careplan.review_in_date_pct`, `careplan.version_acknowledged_by_assigned_staff_pct`, `careplan.updated_within_target_after_incident_pct` (join `IncidentOutcome.changesMadeDetails` record ids to published versions), `assessment.review_in_date_pct`, `dols.expired_count`, `dols.renewal_due_30d`.
  2. Give DoLS a status lifecycle (with QM-NOT-02).
  3. Map the indicators to Assessing needs, Person-centred care, Consent, and Learning culture.
  4. Add readiness rules for expired DoLS and for reviews overdue beyond a threshold.
- **Acceptance criteria:**
  - [ ] The dashboard shows the share of people with an in-date care-plan review per branch, with drill-through to the overdue list.
  - [ ] An incident flagged CARE_PLAN with no new published version within the target counts as a breach of the loop indicator.
  - [ ] An expired DoLS appears as an attention item.
- **Related:** QM-INT-07, QM-NOT-02, QM-EVD-01
- **Verified:** code-read

### QM-INT-12 — Treat people's outcomes and portal feedback as evidence: wellbeing scores, observations and portal interactions
- **Severity:** Medium
- **Capability:** core / regulatory
- **Where:** `careflow-api/prisma/schema.prisma:7554-7566` (`WellbeingDimension`), `:7649-7661` (`WellbeingObservationScore`), `:7583` (`ServiceUserObservation`), `careflow-api/src/service-user-portal/service-user-portal.service.ts`, `careflow-api/src/cqc-evidence/cqc-survey-evidence.service.ts` (surveys are the only people's-experience source)
- **Current behaviour:**
  - Carers record wellbeing dimension levels and observations at visits, and families use a portal. None of it reaches Quality.
  - "People's experience" evidence comes only from surveys.
  - There is no "proportion of people whose wellbeing improved or was maintained over the quarter", no outcome-goal attainment, and no evidence from portal feedback.
- **Root cause:** Outcome data was designed for care delivery, not measurement. There are no person-level outcome series and no aggregation to service level, and the portal has no structured feedback channel into feedback or evidence.
- **Why it matters:**
  - "Monitoring and improving outcomes" and people's experience carry particular weight in adult social care assessments.
  - Continuous outcome evidence (rather than an annual survey) is a genuine differentiator that standalone tools cannot offer.
- **Enterprise fix:**
  1. Indicators: `wellbeing.improved_or_maintained_pct` (per dimension, person-level change over a rolling window, aggregated with suppression), `outcomes.goals_achieved_pct` once care-plan goals carry outcomes, and `portal.feedback_positive_pct`.
  2. Add a structured "tell us how we're doing" portal feedback form that creates `FeedbackRecord` (COMPLIMENT/COMPLAINT/COMMENT) with channel PORTAL, so it flows through the same evidence pipeline.
  3. Map the indicators to Monitoring and improving outcomes; Independence, choice and control; Listening to and involving people (category: People's experience / Outcomes).
- **Acceptance criteria:**
  - [ ] The dashboard shows the share of people with maintained or improved wellbeing per branch for the quarter, suppressed below 5 people.
  - [ ] Portal feedback creates feedback records that appear in the complaints and compliments module and in evidence counts.
- **Related:** QM-INT-07, QM-EVD-01, QM-EVD-13
- **Verified:** code-read

### QM-INT-13 — Add a Freedom-to-speak-up / whistleblowing register and route survey-detected concerns into it
- **Severity:** Medium
- **Capability:** governance / regulatory
- **Where:** `careflow-api/src/surveys/survey-text-themes.util.ts:71` (theme `WHISTLEBLOWING` detects phrases such as "afraid to report", "fake records", "signed for visits never done"); grep for `whistleblow|freedom to speak` in the schema and services finds no register; `careflow-api/prisma/schema.prisma:15347-15450` (`SurveyAlertRule`, `SurveyAlert`)
- **Current behaviour:**
  - The survey engine can detect whistleblowing-type free text in staff and service-user responses.
  - There is no speak-up register: no confidential or anonymous channel, no guardian role, no case lifecycle, no protected-disclosure handling, no themes and no evidence for "Freedom to speak up".
  - What happens to a detected theme depends on survey alert rules, not on a governed process.
- **Root cause:** Speaking up was treated as a survey theme rather than a governance process with its own record type and confidentiality model.
- **Why it matters:**
  - "Freedom to speak up" is a Well-led quality statement, and inspectors ask how concerns are raised and handled.
  - Falsified care records ("signed for visits never done") is a serious safeguarding and fraud risk that CareFlow can corroborate against ECM and MAR. No competitor can do that cross-check.
- **Enterprise fix:**
  1. Add `SpeakUpCase{channel (APP/WEB/SURVEY_THEME/IN_PERSON), anonymous, reporterId?, guardianId, category, status, receivedAt, acknowledgedAt, outcome, lessons, protectedDisclosure}` with strict confidentiality (guardian-only access by default).
  2. Make the survey theme detection *offer* the respondent-anonymised text to the guardian as a candidate case, with a human decision.
  3. For record-falsification concerns, provide an investigator tool that cross-references ECM evaluations and MAR events for the named period, with access logged.
  4. Aggregate indicators (cases, time to acknowledge, themes, suppressed) map to Freedom to speak up.
- **Acceptance criteria:**
  - [ ] Staff can raise an anonymous concern from the carer app, and only the guardian role can read it.
  - [ ] A survey response matching the whistleblowing theme creates a candidate the guardian must accept or dismiss with a reason.
  - [ ] The pack shows speak-up volume and acknowledgement timeliness without identifiers.
- **Related:** QM-INT-07, QM-INT-02, QM-EVD-11
- **Verified:** code-read + grep

### QM-INT-14 — Link policies to framework elements in the policy module and use acknowledgement compliance as evidence
- **Severity:** Medium
- **Capability:** core / configuration
- **Where:** `careflow-api/prisma/schema.prisma:14564-14581` (`PolicyLinkModuleType`: module links, no framework element), `:14670-14721` (`PolicyDocument`: no statement mapping), `:14877-14890` (`PolicyAcknowledgement` status, viewedAt, acknowledgedAt), `careflow-api/src/cqc-mock-inspection/cqc-mock-inspection-policies.service.ts:31-37` (statement → policy links come from the mock-inspection library JSON), `careflow-api/src/dashboard/home-signals.service.ts:438` (policy reviews)
- **Current behaviour:**
  - The link between quality statements and policies exists only in the mock-inspection library (`statement-guidance.json`). It covers library ("ready-made") policies only, and a provider's own policies cannot be mapped.
  - The policy module itself has no notion of framework elements.
  - Policy acknowledgement by staff (who has read and signed the current version) is tracked, but Quality never uses it. "The policy exists" counts; "staff know it" does not.
- **Root cause:** The framework mapping was placed in the consumer (mock inspection) instead of the owner (policies). Acknowledgement was designed as an HR task, not a quality signal.
- **Why it matters:**
  - Inspectors test whether staff know the policy, not whether it exists.
  - Providers who write their own policies (most enterprise groups) get no statement linkage at all, so coverage and packs under-report.
- **Enterprise fix:**
  1. Add `PolicyFrameworkLink{policyDocumentId, frameworkElementId, relation (PRIMARY/SUPPORTING)}`, editable in the policy editor. Seed library policies from the existing JSON, and let adopted copies inherit the links.
  2. Move the mock-inspection policy lookup to read from it.
  3. Indicators: `policy.ack_current_version_pct` per policy and location (audience-weighted), and `policy.review_overdue`.
  4. On publication of a version, evidence is refreshed through the QM-EVD-01 adapter, and acknowledgement % is recorded in its metrics.
- **Acceptance criteria:**
  - [ ] A provider-authored policy can be linked to statements and appears under them in the pack and the mock workspace.
  - [ ] Each statement shows the acknowledgement % of its linked policies for the branch.
- **Related:** QM-EVD-01, QM-GOV-12, QM-INT-07
- **Verified:** code-read

### QM-INT-15 — Generalise the anonymised survey benchmark hub into a sector benchmark for quality indicators
- **Severity:** High
- **Capability:** insight / differentiation
- **Where:** `careflow-api/src/surveys/survey-benchmarks.service.ts:36-47` (hub design: agencies opt in under a data-sharing agreement, contributions keyed by SHA-256 of the agency key, sector figures only where ≥ `BENCHMARK_MIN_ORGANISATIONS`), `:280` (weekly contribution POST), `careflow-api/prisma/schema.prisma:18504-18549` (`SurveyBenchmarkSetting`, `SurveyBenchmarkFigure` median/quartiles, `SurveyBenchmarkContribution`)
- **Current behaviour:**
  - CareFlow already runs a privacy-preserving cross-provider benchmark: opt-in, agreement versioning, hashed contributors, minimum organisations, quartiles.
  - It covers only survey questions asked unchanged from the library.
  - No quality indicator (punctuality, missed visits, falls rate, medication error rate, turnover, training compliance, complaint response time) is benchmarked, and the CQC dashboard shows no comparator at all. Branches cannot even be compared with each other by rate.
- **Root cause:** The benchmark was built inside the survey module with survey-specific shapes (`reference`, `questionKey`, `percent`, `band`), not as a platform capability over a common indicator definition (QM-INT-07).
- **Why it matters:**
  - Benchmarks turn numbers into judgements: "our falls rate is in the worst quartile".
  - A vendor whose customers all run ECM, eMAR and incidents in one platform with *shared definitions* can build a benchmark no standalone tool can match. Birdie publishes Q-Score comparisons only within its own estate, and Access Evo offers group analytics, not sector quartiles.
  - The hub and DSA pattern already exist and have been reviewed once.
- **Enterprise fix:**
  1. Extract `BenchmarkHubService` into a platform module. Contribution unit: `{indicatorCode, definitionVersion, serviceType, sizeBand, region?, period, value, denominatorBand}`. Only indicators flagged `benchmarkable` in the catalogue, with fixed definitions, are eligible.
  2. Agreement v2 covers the indicator scope, and each indicator can be opted in or out.
  3. Apply k-anonymity (minimum organisations per cell) and suppress cells by service type and size band.
  4. Return median and quartiles per cell. The dashboard shows "your value vs sector quartiles" for opted-in indicators, plus internal branch quartiles for every indicator, even without opt-in.
  5. Run the hub as a separate deployment with its own keys, audit and retention.
- **Acceptance criteria:**
  - [ ] An opted-in provider sees sector quartiles for punctuality and turnover once at least the minimum number of providers contribute to the cell.
  - [ ] No contribution contains an organisation name or a location identifier.
  - [ ] Internal branch comparison by rate works without any external sharing.
- **Related:** QM-INT-07, QM-GOV-16
- **Verified:** code-read

### QM-INT-16 — Build a vendor-neutral interoperability layer: FHIR/APIs, GP Connect, NHS Shared Care Records, PDS NHS number verification
- **Severity:** High
- **Capability:** core / integration / differentiation
- **Where:** grep for `fhir|gp ?connect|shared care record|pds|mesh` across `careflow-api/src` and the schema finds no integration code (one survey theme regex aside); `careflow-api/prisma/schema.prisma:3591` (`ServiceUser.nhsNumber String?`, unverified free text); `careflow-api/src/main.ts` (unversioned API, QM-GOV-25); `careflow-api/src/referral-mailbox/connectors/inbound-webhook.ts` (only inbound connector)
- **Current behaviour:**
  - CareFlow has no clinical interoperability. There is no GP Connect access to GP records, no feed to or from NHS Shared Care Records (ICS-level), no PDS lookup to verify NHS numbers, no FHIR API for partners, no MESH, and no NHS Booking or Hospital Discharge exchange.
  - NHS number is optional free text. The only external integration surfaces are referral mailboxes and inbound webhooks.
- **Root cause:** The platform was designed as a closed system of record for the provider. There is no integration bounded context (identity matching, consent and data-sharing agreements, terminology such as SNOMED CT/dm+d, FHIR resource mapping, message audit).
- **Why it matters:**
  - CQC's "How staff, teams and services work together" and "Partnerships and communities" statements, and NHS England's Digital Social Care Records programme, expect information sharing with health partners.
  - Competitors are ahead. Person Centred Software has offered GP Connect in its care-monitoring product since 2021 and lists GP Connect and PRSB "About Me" certification on G-Cloud. Access integrates care planning, eMAR and compliance natively.
  - For enterprise tenders (ICS-commissioned services, discharge-to-assess) and for the NHS DSCR assured-supplier list, interoperability is a gate, not a feature. For Quality specifically, partner data provides the "Partners' feedback" evidence category and hospital-admission outcomes.
- **Enterprise fix:**
  1. Add an `integrations` bounded context:
     - `ExternalSystem`, `DataSharingAgreement{partner, purpose, lawfulBasis, scope, validFrom/To}`;
     - `IdentityLink{serviceUserId, nhsNumber verified via PDS, verifiedAt}`;
     - `IntegrationMessage{direction, system, resourceType, payloadHash, status, retries, correlationId}` with full audit.
  2. Make NHS number verified via PDS a prerequisite for health integrations.
  3. Read access to GP Connect (Access Record: Structured/HTML) for care staff with appropriate roles, logged.
  4. Publish UK Core FHIR R4 resources (Patient, CarePlan, Observation, MedicationAdministration, Encounter for visits) to Shared Care Records where the ICS supports it.
  5. Provide a public versioned REST + FHIR API with OAuth2 client credentials and scoped keys (QM-GOV-25).
  6. Pursue DSCR assurance, DSPT Standards Met and PRSB About Me conformance.
  7. In Quality, add "Partners' feedback" evidence capture from integrated partners, and hospital admission/discharge events as outcome inputs (QM-INT-05).
- **Acceptance criteria:**
  - [ ] A carer with the right role can view a person's GP summary through GP Connect, and the access is logged.
  - [ ] NHS numbers can be verified against PDS, and the verification status is shown and auditable.
  - [ ] A partner system can read a person's current care plan as a UK Core FHIR resource under a recorded data-sharing agreement.
  - [ ] Every inbound and outbound message is logged with its correlation id and retry history.
- **Related:** QM-GOV-25, QM-INT-05, QM-INT-17
- **Verified:** code-read + grep; competitor positions from web research (vendor sources, see the end of this file)

### QM-INT-17 — Generate statutory and commissioner data returns from the same indicator facts (Capacity Tracker, ASC-WDS, LA contract monitoring)
- **Severity:** High
- **Capability:** regulatory / integration
- **Where:** absent (grep for `capacity tracker|asc-wds|ascwds|pamms` finds nothing); data sources exist: workforce (`schema.prisma:1681`, `:1901-1909`, `:2631`), learning (`:13504`), ECM, incidents, occupancy (missing, QM-INT-05)
- **Current behaviour:**
  - CQC-registered adult social care providers must update Capacity Tracker each month under the section 277A mandate, and submit workforce data to Skills for Care (ASC-WDS) on published deadlines.
  - Local authorities run contract-monitoring returns (PAMMS and local tools) asking for missed visits, complaints, safeguarding, training and turnover.
  - CareFlow produces none of these. Managers re-key figures that the platform already holds, often with definitions different from the CQC dashboard's.
- **Root cause:** There is no indicator layer to compute the figures consistently (QM-INT-07) and no outbound connector or export framework for returns.
- **Why it matters:**
  - Every figure re-keyed by hand into a statutory return is a chance for inconsistency between what the provider tells the Government, the commissioner and CQC.
  - Automating returns is a concrete, saleable time saving that standalone compliance tools cannot match, because they don't hold the source data.
- **Enterprise fix:**
  1. Add a `StatutoryReturn` framework: `ReturnDefinition{code (CAPACITY_TRACKER_MONTHLY, ASC_WDS, LA_<code>), version, fields[{key, indicatorCode | query, validation}], schedule, submissionMethod (API|file|manual)}` and `ReturnSubmission{definitionVersion, locationId, period, values (frozen), preparedById, approvedById, submittedAt, receipt}`.
  2. Prefill from indicator facts, require human review and approval, then submit by API where available or provide a formatted file. Freeze the submitted copy.
  3. Reconciliation: show differences between the return values and the CQC dashboard for the same period.
- **Acceptance criteria:**
  - [ ] A manager can prepare the monthly Capacity Tracker workforce section from CareFlow data, review, approve and record the submission.
  - [ ] An ASC-WDS-compatible workforce export is produced from the workforce fact table.
  - [ ] A configurable LA return can be defined without code and prefilled from indicators.
- **Related:** QM-INT-06, QM-INT-07, QM-INT-16, QM-NOT-14
- **Verified:** code-read + grep; statutory context from GOV.UK (sources at the end of this file)

### QM-INT-18 — Provide a continuous, explainable readiness assessment between mock inspections (provisional statement status from data, confirmed by people)
- **Severity:** High
- **Capability:** insight / AI / differentiation
- **Where:** `careflow-api/src/cqc-dashboard/cqc-dashboard.service.ts:145-182` (five hard-coded attention triggers), `:424-453` (ratings shown only from completed mocks), `careflow-api/src/cqc-mock-inspection/cqc-mock-inspection-scoring.util.ts:328-362` (scoring only inside an inspection)
- **Current behaviour:**
  - Between mock inspections, the only "rating" a provider sees is the last mock's, which may be months old.
  - Nothing recomputes a provisional view per statement when the underlying data changes: training falling, missed visits rising, evidence going stale, a serious incident.
  - Birdie's Q-Score does a monthly automatic score out of 4 from operational data (13 metrics across care planning, call monitoring, medication, carer engagement and alerts), but it is a vendor black box and Birdie disclaims any link to CQC.
- **Root cause:** Assessment happens only as an event (a mock inspection). There is no continuous model combining indicator status, evidence quality (QM-EVD-03) and open actions per framework element, and no explanation structure that would make a computed status defensible.
- **Why it matters:**
  - Inspections are now less predictable, and CQC assesses on an ongoing basis. Providers need to know continuously where they stand.
  - An *explainable* provisional status, where every contributing indicator, evidence item and action is visible and a person must confirm or override it, is defensible and would beat Birdie's opaque score.
- **Enterprise fix:**
  1. Add a `ReadinessAssessment{frameworkElementId, locationId, computedAt, provisionalStatus (ON_TRACK / AT_RISK / CONCERN / INSUFFICIENT_EVIDENCE), ruleSetVersion, contributions[{type: INDICATOR|EVIDENCE|ACTION|SIGNAL|NOTIFICATION, refId, effect, reason}], confirmedStatus?, confirmedById, confirmedAt, overrideRationale}`.
  2. Make the rule set versioned and configurable, e.g. "any red linked indicator → AT_RISK", "no in-date People's experience evidence → INSUFFICIENT_EVIDENCE".
  3. Deliberately do not produce CQC-style ratings or numeric scores, so the model stays compatible with the descriptor-based draft framework (QM-GOV-12).
  4. Recompute on indicator facts or evidence changes (event-driven), with a weekly confirmation workflow for the registered manager and an audit trail.
  5. The dashboard shows the provisional and confirmed status per statement, with a "why" panel listing contributions and links.
  6. A mock inspection starts from the readiness snapshot.
- **Acceptance criteria:**
  - [ ] When a linked indicator turns red, the statement's provisional status changes, and the "why" panel names the indicator and value.
  - [ ] The registered manager can confirm or override with a rationale, and both values are kept.
  - [ ] The same inputs and rule-set version always produce the same provisional status (deterministic test).
- **Related:** QM-INT-07, QM-EVD-03, QM-EVD-06, QM-GOV-12, QM-SCO-05
- **Verified:** code-read; competitor detail from Birdie's own pages (vendor claims)

### QM-INT-19 — Use AI over the platform's own records for continuous record audits and evidence narratives, with human review and citation
- **Severity:** Medium
- **Capability:** AI / differentiation
- **Where:** existing AI is per feature and outside Quality: `careflow-api/src/initial-assessments/initial-assessment-ai-fill.service.ts:17`, `careflow-api/src/referral-mailbox/referral-extraction.service.ts`, `careflow-api/src/hr/recruitment/inbox/recruitment-extraction.service.ts`; Quality has no AI (QM-GOV-18)
- **Current behaviour:**
  - Quality has no AI-assisted auditing of care records.
  - Log my Care offers AI care-plan audits. These review the plan with profile, risks, goals, consent and the last 30 days' incidents, give a quality score and point at the exact section to fix, with data kept in UK hosting and never used for training.
  - Access Evo offers AI action-plan writing.
  - QM-GOV-18 covers the governance layer and *action suggestions*. Nothing covers *auditing records at scale* or *drafting evidence narratives from operational data*.
- **Root cause:** AI was introduced as extraction helpers for intake forms. No use case was designed for the quality domain, and the governed `AiService` (QM-GOV-18) does not exist yet.
- **Why it matters:**
  - Manual file audits sample a handful of records a month. AI pre-screening of every care plan, daily notes against visit tasks, and MAR comments against incident triggers finds issues humans miss, provided a person reviews and decides.
  - Because CareFlow holds care notes, ECM, MAR and incidents together, its AI can cross-check sources (e.g. a note says "refused meds" but the MAR shows GIVEN), which care-plan-only competitors cannot.
- **Enterprise fix (on top of QM-GOV-18's `AiService`):**
  1. **Record audit jobs.** Configurable AI audit templates (care plan completeness and person-centredness, daily-note quality, cross-source consistency between notes, MAR and ECM). Run them on a schedule over a sample or all records. Every finding cites record ids and quotes and goes to a human review queue (accept, reject, edit). Accepted findings become audit answers or actions (QM-AUD) and count as evidence. Rejected findings are kept as feedback.
  2. **Evidence narrative drafting.** For a statement and period, draft a "what we do and how we know" narrative grounded only in indicators, evidence and audits, with inline citations. It is never saved as evidence without a named editor.
  3. **Controls.** Tenant opt-in per use case, PII minimisation, no training on customer data, model and prompt version logged, an AI usage report for inspectors (CQC AI expectations 2026; QM-GOV-18 sources).
- **Acceptance criteria:**
  - [ ] An AI care-plan audit produces findings that each cite at least one record and quote. None is applied without a human decision.
  - [ ] A cross-source inconsistency (note vs MAR) is detected in a seeded test.
  - [ ] A drafted narrative contains only claims backed by cited items (automated citation check).
- **Related:** QM-GOV-18, QM-AUD-03, QM-INT-07
- **Verified:** code-read; competitor detail from Log my Care's own pages

### QM-INT-20 — Attribute every integrated record to the right location and period at the time of the event
- **Severity:** High
- **Capability:** data integrity
- **Where:** `careflow-api/prisma/schema.prisma:3599` (`ServiceUser.locationId`: one current value), `:3861-3913` (`BodyMapRecord`: no location), `:5676` (`ServiceUserDolsRecord`: no location), `:7583` (`ServiceUserObservation`: no location), `:2111` (`SupervisionSession.location String?`: free text), `:13648` (`Incident.locationId` nullable), `:16154`, `:16910` (feedback and safeguarding nullable), `careflow-api/src/dashboard/medication-overview.service.ts:100-106` (scopes MAR by the person's *current* location or assignments), `careflow-api/src/cqc-evidence-pack/cqc-evidence-pack-context.service.ts:228-236` (people scoped by current location)
- **Current behaviour:**
  - Records are scoped to a branch in one of three inconsistent ways: their own nullable `locationId` (incidents, safeguarding, feedback), the person's *current* `locationId` (MAR, people counts), or not at all (body map, DoLS, observations, supervision by free-text location).
  - When a person moves from Branch A to Branch B, all their historical MAR exceptions, pressure ulcers and observations move with them into B's figures.
  - Records with a null location silently drop out of branch views, or appear only at organisation level.
- **Root cause:**
  - Location is modelled as a current attribute of the person or employee, not as a time-bounded relationship. The cross-schema convention of storing scalar ids without FKs (`schema.prisma:13537-13541` comment) leaves attribution to each service.
  - No shared "location at time T" resolver exists.
- **Why it matters:**
  - CQC rates registered locations. Indicators and evidence attributed to the wrong location give a wrong picture of each location's safety. That is the multi-site equivalent of QM-EVD-04 and affects every item in this file.
  - It also breaks benchmarking (QM-INT-15) and statutory returns (QM-INT-17).
- **Enterprise fix:**
  1. Add time-bounded relationships: `ServiceUserLocationPeriod{serviceUserId, locationId, from, to}` and `EmploymentLocationPeriod{employeeId, locationId, from, to}`, backfilled from assignment and history tables.
  2. Add an `AttributionService.locationAt(subject, timestamp)` used by every projector and adapter.
  3. Store `attributedLocationId` and `attributedAt` on facts and evidence at projection time. Never re-attribute silently, and record re-attribution as a correction.
  4. Make location mandatory on new incident, safeguarding and feedback records (default from the person's location at the event time).
  5. Add a data-quality report of records with no resolvable location.
- **Acceptance criteria:**
  - [ ] A person moving from A to B on 1 June: May MAR exceptions remain in A's May figures after the move.
  - [ ] Body-map, observation and DoLS indicators are attributed by `locationAt` and appear in the right branch.
  - [ ] The data-quality report lists unattributable records, and their count is shown on the indicator.
- **Related:** QM-GOV-10, QM-GOV-22, QM-EVD-04, QM-EVD-18, QM-INT-01…07
- **Verified:** code-read

### QM-INT-21 — Measure continuity of care and deployment from the rota
- **Severity:** Medium
- **Capability:** insight
- **Where:** `careflow-api/prisma/schema.prisma:8338-8400` (`ScheduledVisit`), `JobAllocation` (allocations per visit), `careflow-api/src/job-allocations/`, `careflow-api/src/travel-routes/`; no continuity metric found (grep `continuity` in services: none in quality or dashboard)
- **Current behaviour:** The rota knows which carers visited which person, but nothing computes:
  - continuity of carer (number of distinct carers per person per month, or the share of visits by a regular team);
  - visits scheduled with zero or insufficient travel time;
  - double-up visits delivered single-handed;
  - out-of-hours concentration.

  None of these reach Quality.
- **Root cause:** Scheduling was built for allocation efficiency. Quality outcomes of the rota were never defined as indicators (QM-INT-07).
- **Why it matters:**
  - Continuity is a top driver of people's experience in home care, and is assessed under "Care provision, integration and continuity" and "Treating people as individuals".
  - Squeezed travel time is a root cause of late and short visits, and commissioners and CQC increasingly ask about it.
- **Enterprise fix:**
  1. Indicators: `rota.distinct_carers_per_person_month` (median and P90), `rota.regular_team_visit_pct`, `rota.zero_travel_scheduled_pct`, `rota.double_up_delivered_single_pct` (cross-checked with ECM attendance).
  2. Map them to the statements above, with drill-through to the people with the lowest continuity.
- **Acceptance criteria:**
  - [ ] For a seeded month, the distinct carers per person matches a direct count from allocations.
  - [ ] Double-up visits attended by one carer (from ECM) appear as an indicator and in drill-through.
- **Related:** QM-INT-01, QM-INT-07
- **Verified:** code-read + grep

### QM-INT-22 — Evidence safer recruitment (Reg 19 / Schedule 3) from the recruitment and HR records
- **Severity:** Medium
- **Capability:** regulatory
- **Where:** `careflow-api/src/hr/recruitment/` (candidates, vacancies, inbox), `careflow-api/src/employee-compliance/`, `careflow-api/src/compliance-reports/compliance-reports.service.ts:187-520`, `careflow-api/src/cqc-evidence-pack/cqc-evidence-pack-context.service.ts:447-456` (DBS % only)
- **Current behaviour:**
  - The pack shows "DBS checks in date" as a percentage.
  - There is no Schedule 3 completeness signal: DBS (adult barred list), right to work, two references including the last care employer, full employment history with gaps explained, health declaration and identity, all checked *before start*.
  - There is no "started before checks completed" exception list, and no evidence item for "Safe and effective staffing". Compliance reports exist for HR, but Quality does not consume them.
- **Root cause:** Recruitment compliance is modelled as generic compliance types without a Schedule 3 checklist concept or a start-date comparison. Quality has no adapter for it.
- **Why it matters:** Safer recruitment is a frequent Reg 19 breach, and inspectors sample personnel files. A signal that guarantees every starter's file met Schedule 3 before day one is strong, easily evidenced assurance.
- **Enterprise fix:**
  1. Add a configurable `RecruitmentCheckSet` (Schedule 3 by default; other regulators via QM-GOV-11) mapped to compliance types.
  2. Indicators: `recruitment.schedule3_complete_before_start_pct` and `recruitment.started_with_outstanding_checks`.
  3. Map them to Safe and effective staffing. Add personnel-file sampling via QM-INT-09-style samples for employees.
- **Acceptance criteria:**
  - [ ] An employee whose start date precedes their DBS clearance appears on the exception list and lowers the indicator.
  - [ ] The pack shows Schedule 3 completeness per branch.
- **Related:** QM-INT-06, QM-INT-07, QM-GOV-11
- **Verified:** code-read (Schedule 3 field coverage inferred from compliance-type structure, not checked type by type)

---

## Differentiation summary (honest position vs competitors)

| Competitor | What they do well (where they are ahead today) | What would make CareFlow better | Items |
|---|---|---|---|
| **Access Care Compliance / Evo** | Regulator-agnostic library, governance dashboards, single action plan, AI action writer with human review; native Care Planning ↔ Compliance note sync; Evo across care, workforce and clinical data | Signals computed from *our own* ECM, eMAR and incidents with shared definitions; explainable readiness; inspector workspace; statutory returns from the same facts | INT-07, -18, -10, -17 (plus GOV-01/-11/-16 from round 1) |
| **Radar Healthcare** | Mature incident, risk, audit and CAPA platform across health and care, multiple regulators; Nourish integration lets Nourish users report incidents into Radar | Native, not bolted-on, data; MAR-to-incident reconciliation; outcome rates with denominators | INT-04, -05, -07 |
| **QCS mock inspection tool** | Expert-written questions, service-specific mock inspections, policy library, open to non-customers | Data-informed mocks with a data panel and case-tracking samples | INT-08, -09 (plus SCO-10) |
| **Birdie Q-Score** | Already does monthly automated quality scoring from call monitoring, care planning, medication and engagement (13 metrics), widely used in home care marketing | An explainable, human-confirmed, framework-mapped readiness that does not pretend to be a CQC rating; sector benchmarks with published definitions | INT-01, -15, -18 |
| **Nourish** | Real-time insights add-on, outcome timelines, CQC relationship, dashboards exportable to PDF/Excel | Indicators linked to statements, SPC signals, inspector access | INT-07, -12, -10 |
| **Person Centred Software** | GP Connect since 2021, PRSB About Me / GP Connect certifications, DSCR assured | FHIR, GP Connect, Shared Care Records and PDS layer; partner feedback evidence | INT-16 (they are clearly ahead here) |
| **Log my Care** | AI care-plan audits with score and pointers, UK hosting, no training on data | Cross-source AI audits (notes vs MAR vs ECM), cited and human-reviewed, feeding the audit engine | INT-19 (plus GOV-18) |

Honest gaps: CareFlow is behind on clinical interoperability (PCS, Access), on breadth of content (Access, QCS libraries; round-1 AUD-01/SCO-10) and on a shipped operational quality score (Birdie). Its unique assets are the survey benchmark hub, rich ECM definitions, the depth of the candour and incident-outcome models, and owning all source data in one schema.

---

## Additions to existing items

- **QM-EVD-01** — This lens widens the source list. EVD-01 names audits, incidents, complaints, compliments, training, supervisions, care plans, eMAR and policies, but omits ECM call monitoring, rota, safeguarding, duty of candour, body map / pressure care, observations and wellbeing, DoLS, recruitment, the service-user portal, on-call and specialist pathways (signal map above). It should also split capture into two shapes:
  - **record evidence** (an audit, a lessons summary): event-driven, idempotent on source id;
  - **indicator evidence** (monthly aggregate per location from QM-INT-07 facts, supersede by period).

  Most high-value operational sources are aggregates and must not become per-record evidence, for privacy and volume reasons. Severity stays High, but this is the single highest-value differentiation item and should be sequenced first, together with QM-GOV-25 and QM-INT-20.
- **QM-GOV-25** — **Severity challenge: Medium → High.** The missing outbox and event backbone is the root cause of every integration gap here, not only of external webhooks. Grep finds `EventEmitter2`/`@OnEvent` in only two unrelated files (`employee-app/employee-app-visits.service.ts`, `referral-mailbox/connectors/microsoft.connector.ts`). Cross-module reactions are direct service calls (the survey → evidence hook in `surveys/survey-distribution.job.ts:85`). The fix must include internal subscribers (evidence capture, indicator projectors, person timeline, readiness recompute), not just external webhooks, and events must carry `attributedLocationId` and the event time (QM-INT-20).
- **QM-EVD-07** — The shared metrics layer must be **time-series and versioned**, not only consistent on current values. `LearningComplianceSnapshot` (`schema.prisma:13504-13531`, unique per employee and course) and `EmployeeCompliance` hold current state only, so even a perfectly consistent KPI cannot show last quarter's training compliance. ECM is a further definition source the item does not list (`ecm-reports.service.ts:326-336`) and is the model to follow: numerator, denominator, exclusions, threshold version. See QM-INT-06/07.
- **QM-EVD-03** — The evidence-quality model should take indicator status as an input. A statement with in-date evidence but a red linked indicator, such as a rising medication-error rate, should not read "EVIDENCED" without qualification (QM-INT-18).
- **QM-EVD-11** — Integrated evidence needs a classification of **aggregate vs record-level** evidence and small-number suppression, reusing the survey hub's minimum-count principle (`surveys/survey-benchmarks.service.ts:19-20`). Safeguarding, candour and speak-up sources (QM-INT-02/03/13) can only enter evidence as suppressed aggregates or human-promoted redacted summaries.
- **QM-EVD-27 / QM-EVD-08** — There are **two** inspector identities. Besides the seeded `CQC Inspector` role, the platform has `TemporaryInspector` logins that authenticate but hold a permission (`temporary_inspector.session`) that no endpoint checks, with a placeholder service-user scope (`temporary-inspectors/service-user-options.seed.ts:1-15`). Inspector access should be unified into grants (QM-INT-10).
- **QM-GOV-12 / QM-SCO-08** — Indicator and policy mappings must also target `FrameworkElement` through a join table re-mapped by `mapsFrom` (QM-INT-07 `IndicatorFrameworkLink`, QM-INT-14 `PolicyFrameworkLink`). Otherwise every new integration adds more string codes that break at the KLOE switch. A continuous readiness model that never produces numeric scores (QM-INT-18) is also the safest way to stay valid under the draft descriptor-based framework.
- **QM-GOV-18** — The AI governance layer should support *batch record audits* with per-finding citations and review queues (QM-INT-19), not only per-request action suggestions. Log my Care already markets AI care-plan audits with UK hosting and no training on customer data, so this is a competitive gap, not only a compliance one.
- **QM-GOV-13** — The external inspection register should accept LA contract-monitoring (PAMMS-type) visit findings. The same indicator facts should prefill the commissioner returns (QM-INT-17), so findings and returns reconcile.
- **QM-NOT-02** — `ServiceUserDolsRecord` (`schema.prisma:5676-5698`) has no status or expiry derivation, which also blocks the "expired DoLS" quality indicator and readiness rule (QM-INT-11).
- **QM-AUD-01** — The library's medicines, falls, pressure care, call-monitoring and personnel-file audits should be *data-seeded*. The sample to audit is drawn from MAR exceptions, falls incidents, pressure records, ECM exceptions and new starters (QM-INT-04/05/01/22), which a standalone tool cannot do.

## Out of scope / noticed elsewhere

- `careflow-api/src/incidents/incident-analytics.service.ts:18,127` — analytics silently cap at `ROW_CAP = 10_000` rows, so totals and rates are wrong for large groups without warning (same pattern as QM-NOT-08). It needs aggregation in SQL.
- `careflow-api/src/temporary-inspectors/service-user-options.seed.ts:1-15` — production code ships a hard-coded list of 12 realistic personal names as "service users" (DPC lens).
- `careflow-api/src/surveys/survey-benchmarks.service.ts:38` and `schema.prisma:18503,18533` use "Phase 3" framing in comments, contrary to the enterprise-scope rule.
- `careflow-api/prisma/schema.prisma:2111` — `SupervisionSession.location` is free text rather than a location FK (supervision module data model).
- `careflow-api/prisma/schema.prisma:3591` — `ServiceUser.nhsNumber` has no format or Modulus 11 validation or verification status (service users module).
- `careflow-api/src/dashboard/medication-overview.service.ts:100-106` — MAR scope uses the person's current location *or any* active assignment, so one person's doses can count in several branches at once (medication dashboard).

## Sources (web research, December 2026)

- Birdie Q-Score: [birdie.care/product-features/q-score](https://www.birdie.care/product-features/q-score), [help.birdie.care — Q-Score for integrated agencies](https://help.birdie.care/en/articles/3585632-the-birdie-quality-score-for-integrated-agencies)
- Log my Care AI care plan audits: [logmycare.co.uk/features/ai-powered-care-plan-audits](https://www.logmycare.co.uk/features/ai-powered-care-plan-audits)
- Radar Healthcare: [Capterra listing](https://www.capterra.com/p/196713/Radar-Healthcare/), [Care England — Radar integrating with Nourish](https://www.careengland.org.uk/radar-healthcare-set-to-integrate-with-nourish-care/)
- QCS mock inspections: [environmental-expert QCS mock inspections software](https://www.environmental-expert.com/software/mock-inspections-software-505388)
- Person Centred Software GP Connect: [Care England — 1 year using GP Connect](https://www.careengland.org.uk/1-year-using-gp-connect-find-out-how-care-providers-are-getting-quick-and-easy-access-gp-records/), [G-Cloud listing](https://www.applytosupply.digitalmarketplace.service.gov.uk/g-cloud/services/653856736383820)
- Nourish: [nourishcare.com/product/monitor-review](https://nourishcare.com/product/monitor-review)
- Access Care Compliance / Evo: [theaccessgroup.com care compliance](https://www.theaccessgroup.com/en-gb/care/care-compliance/), [Access care planning 2026 guide](https://www.theaccessgroup.com/en-gb/health-social-care/care-management-software/care-planning/care-planning-software-the-ultimate-guide-for-uk-care-homes-2026/)
- Statutory data: [Formal notice of a mandate for adult social care providers](https://www.gov.uk/government/publications/adult-social-care-provider-information-provisions-formal-notice/formal-notice-of-a-mandate-for-all-adult-social-care-providers), [ASC data collection September 2025 notice (ASC-WDS dates)](https://www.gov.uk/government/publications/adult-social-care-data-collection-september-2025-notice/adult-social-care-data-collection-september-2025-notice)
- DSCR guidance: [gov.uk — Digital social care records](https://www.gov.uk/guidance/digital-social-care-records-choosing-and-implementing-solutions)
