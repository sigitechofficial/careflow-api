# QM-NOT — CQC statutory notifications: deep review

Regulatory baseline used (confirmed 6 Dec 2026):
- Care Quality Commission (Registration) Regulations 2009, SI 2009/3112: reg 14 (absence of registered person), reg 15 (changes), reg 16 (death of a service user), reg 17 (death or unauthorised absence of a detained service user), reg 18 (other incidents: (2)(a)/(b) serious injury, (2)(e) abuse or allegation, (2)(f) police, (2)(g) events stopping the service running safely, (2)(h) under-18 placed on an adult psychiatric unit for more than 48 hours, (4A)/(4B) DoLS standard-authorisation requests and Court of Protection applications, notified when the outcome is known or the request is withdrawn). Sources: https://www.legislation.gov.uk/uksi/2009/3112/regulation/14 , https://www.legislation.gov.uk/uksi/2009/3112/regulation/15 , https://www.legislation.gov.uk/uksi/2009/3112/regulation/16 , https://www.legislation.gov.uk/uksi/2009/3112/regulation/18
- Deadlines: reg 16/17/18 "without delay". Reg 14: 28 days before a planned absence, within 5 working days of an emergency absence starting, immediately if an absence of 28+ days was never notified, and within 7 working days of return. Reg 15: as soon as reasonably practicable.
- CQC guidance and forms: https://www.cqc.org.uk/guidance-providers/notifications , https://www.cqc.org.uk/guidance-regulation/providers/notifications/death-person-using-service-notification-form , https://www.cqc.org.uk/guidance-providers/notifications/return-registered-individual-after-absence-28-days-or-more . Submission is through the CQC provider portal, or a Word form emailed to HSCA_notifications@cqc.org.uk. The death form asks for: date and time, place, cause as on the death certificate, whether a serious-injury, police or abuse notification was sent about the same person in the last 3 months, equality data, and no names other than the submitter's. This field list comes from the published 2019 SN16 form (https://www.ihpn.org.uk/wp-content/uploads/2020/04/SN16-death-of-a-person-using-the-service-with-additiona.._.doc). I could not fetch cqc.org.uk directly (the tool's domain check blocked it), so form-level claims are marked "inferred".

## Area overview

**What it is.** CareFlow prepares and tracks notifications. It never sends them. Staff send each one on the CQC portal and record the submission back in CareFlow (`careflow-api/src/cqc-notifications/cqc-notifications.service.ts:91-98`, `prisma/schema.prisma:18366-18367`).

**Data model** (`prisma/schema.prisma:18326-18447`):
- `CqcNotification` has five types: `DEATH`, `SERIOUS_INJURY`, `ABUSE_ALLEGATION`, `POLICE_INCIDENT`, `SERVICE_DISRUPTION`.
- Status runs `DRAFT → READY → SUBMITTED → ACKNOWLEDGED`. The side exits are `NOT_REQUIRED` and `CANCELLED`.
- Links are bare UUIDs with no foreign key: `incidentId`, `safeguardingCaseId`, `serviceUserId`. Branch scope comes from `locationId`.
- `details` is JSON. `submittedSnapshot` is JSON, frozen at submission.
- References look like `CQCN-YYYY-NNNNNN` and come from `CqcNotificationNumberSequence`.
- `CqcNotificationPolicy` attaches policy snapshots ("we have a policy for this").

**Type rules** (`cqc-notification-types.util.ts`):
- Each type has a hard-coded field checklist (`:45-264`).
- `cleanDetails` validates answers (`:292-330`).
- `readinessProblems` blocks "ready" until required fields are filled (`:341-356`).
- The deadline is a fixed 24 hours from `becameAwareAt`, for every type (`:10`, `:358-362`).
- "Became aware" cannot be later than the linked incident's `reportedAt` or the case's `raisedAt` (`:372-388`).
- Overdue and late are computed when read (`:403-419`).

**Service** (`cqc-notifications.service.ts`):
- CRUD with prefill from the linked incident, safeguarding case or deceased service user (`:796-879`).
- Status transitions are guarded by an optimistic status check (`:743-780`).
- Submission builds the snapshot (`:1219-1278`) and syncs the safeguarding case (`cqcNotified=MADE`) and an incident `IncidentExternalBody` CQC row (`:1128-1201`).
- `candidates()` (`:887-1122`) is computed when read. It lists incidents (30-day window, scans 500), open safeguarding cases with `cqcNotified=PENDING` (max 100) and people recorded as deceased (max 100) that have no notification yet. The incident rules are in `cqc-notification-links.util.ts:73-113`.
- The supporting-policies service suggests catalogue policies per type (`cqc-notification-policies.service.ts`, `cqc-notification-policies.util.ts`).

**Permissions** (`cqc-notifications.controller.ts:34-37`, `prisma/seed.ts:816-819`):
- `cqc_notifications.read`: Admin, Manager, Care Coordinator, CQC Inspector.
- `cqc_notifications.manage`: Admin, Manager. This one permission covers every write.

**Jobs and messaging.** There is no scheduled job, reminder or escalation in the module (`cqc-notifications.module.ts:9-13`). The email kind is still `toBuild` (`careflow-api/src/message-delivery/message-kinds.ts:57`).

**Frontend** (`careflow-admin/src/features/cqc-notifications`):
- List page with summary cards and a "Possible notifications" tab (`pages/CqcNotificationsPage.tsx`, `components/CandidatesTable.tsx`).
- Detail workspace (`pages/CqcNotificationPage.tsx`) with a form while DRAFT/READY, a read-only frozen view after submission, and status dialogs (`components/StatusDialogs.tsx`).
- An embedded panel on incident and safeguarding pages (`components/CqcNotificationsPanel.tsx`, used at `features/incidents/pages/IncidentDetailPage.tsx:785-799` and `features/safeguarding/pages/SafeguardingCaseDetailPage.tsx:468-477`).
- Routes at `src/router.tsx:2335-2347`. Nav at `src/components/layout/Sidebar.tsx:799`.

**Downstream readers.** The CQC dashboard (`src/cqc-dashboard/cqc-dashboard.service.ts:503-541`) and the evidence pack (`src/cqc-evidence-pack/cqc-evidence-pack-context.service.ts:364-380`) both read notifications. Safeguarding blocks `cqcNotified=MADE` unless a linked notification is SUBMITTED or ACKNOWLEDGED (`src/safeguarding/safeguarding.service.ts:423-452`).

---

### QM-NOT-01 — Persist every notifiable event as a tracked "notification obligation" with its own statutory clock, reminders and escalation
- **Severity:** Critical
- **Capability:** workflow / regulatory
- **Where:** `careflow-api/src/cqc-notifications/cqc-notifications.service.ts:887-1122`, `careflow-api/src/cqc-notifications/cqc-notification-types.util.ts:9-10,358-362,403-411`, `careflow-api/src/cqc-notifications/cqc-notifications.module.ts:9-13`, `careflow-api/src/message-delivery/message-kinds.ts:57`, `careflow-admin/src/features/cqc-notifications/components/CandidatesTable.tsx:1-123`, `careflow-admin/src/features/cqc-notifications/pages/CqcNotificationsPage.tsx:125-143`
- **Current behaviour:**
  - A qualifying incident, safeguarding case or death only produces a row in the "Possible notifications" tab. That row is recomputed on every GET (`candidates()`, `:887`). Nothing is stored, assigned or timed.
  - The 24-hour clock (`dueAt`) and the "overdue" count exist only after someone opens a draft (`create`, `:422`; `isOverdue` only looks at DRAFT/READY rows, `types.util.ts:403-411`). The summary "Overdue" card (`service.ts:265-287`) never counts an event that has no draft. So the most dangerous case, a qualifying event nobody has started, has no clock, owner or alert.
  - There is no `@Cron` in the module (the only crons are elsewhere, e.g. `src/incidents/incident-suspension-start.job.ts:16`), no reminder before `dueAt`, and no escalation to the registered manager or nominated individual after it.
  - The email channel for CQC notifications is declared `status: toBuild` (`message-kinds.ts:57`).
  - A row also silently ages out of the tab after 30 days (`CQC_CANDIDATE_DAYS`, `links.util.ts:33`).
- **Root cause:** Notifiability is a derived read model, not a domain entity. The system has no concept of an "obligation raised by event X, owed by registered person Y, due by Z" separate from the draft document.
- **Why it matters:** Failing to notify is a criminal offence under the 2009 regulations (CQC can issue a fixed penalty or prosecute) and a common "Well-led" and "Safe" finding. A registered manager on leave, or a busy branch, can miss a death or an abuse allegation with no trace that it was ever owed. An inspector asking "show me every notifiable event and when you decided" cannot be answered for events nobody acted on.
- **Enterprise fix:**
  - **Model.** Add a `CqcNotificationObligation` entity (quality schema) with: `sourceType` (INCIDENT, SAFEGUARDING_CASE, SERVICE_USER_DEATH, DOLS_APPLICATION, STAFF_ABSENCE, PROVIDER_CHANGE, MANUAL), `sourceId`, `serviceUserId`, `locationId`, `type`, `rule` (rule ID and version that fired), `detectedAt`, `awarenessAt`, `dueAt` (from the deadline engine in QM-NOT-05), `ownerUserId`, and `status` (OPEN, NOTIFICATION_STARTED, DECIDED_NOT_REQUIRED, SATISFIED, SUPERSEDED). Add `notificationId` (one obligation to many notifications), `decisionReason`, `decidedById` and `decidedAt`.
  - **Detection.** Raise obligations from domain events: incident created or updated, safeguarding case raised, service-user status set to deceased or `dateOfDeath` set, DoLS outcome recorded, HR absence of 28+ days for a registered manager, provider or registration changes. Use a transactional outbox, so detection is atomic with the source write and replayable. Re-evaluate on every source update, so a severity or "admitted to hospital" change raises a new obligation.
  - **Jobs.** Add an obligations job (cron through the existing `jobs.config.ts`, internal or external mode) that:
    - sends tiered reminders, for example at T-12h and T-2h to the owner and branch registered managers, via `message-delivery`;
    - escalates on breach to the nominated individual and company-wide compliance role;
    - writes a breach record for governance reporting.
  - **API.** `GET /cqc-notification-obligations` (filters: status, overdue, branch, owner), `POST …/:id/start` (creates a prefilled draft), `POST …/:id/decide-not-required` (reason required, permission-gated).
  - **UI.** Replace the "Possible notifications" tab with an obligations queue that has owner, countdown, overdue state and bulk assignment. Add the open-obligations count to the home dashboard signals.
  - **Migration.** Backfill obligations from the last 12 months of incidents, cases and deaths, using the current rules.
- **Acceptance criteria:**
  - [ ] Creating an incident in category DEATH writes a `CqcNotificationObligation` in the same transaction, with `dueAt = awarenessAt + configured target`.
  - [ ] An obligation with no submitted notification past `dueAt` appears in the summary overdue count and on the dashboard, and triggers an escalation message to the branch registered manager(s).
  - [ ] A reminder is sent before `dueAt`. A second escalation goes to the nominated individual after breach, and both are logged in message delivery.
  - [ ] Obligations never silently disappear after 30 days. They leave the queue only by being satisfied (notification submitted) or decided not required, with a reason.
  - [ ] Every obligation decision is audited with the rule version that raised it.
- **Related:** QM-NOT-05, QM-NOT-06, QM-NOT-08, QM-NOT-09, GOV (notifications/messaging)
- **Verified:** code-read + traced through call path (no cron or job references any cqcNotification table; `grep @Cron` across `src` shows none in cqc-notifications)
- **Lead check:** Confirmed in code: no `@Cron` job exists in `src/cqc-notifications`.

### QM-NOT-02 — Add the Regulation 18(4A)/(4B) DoLS notification and give DoLS records an outcome lifecycle
- **Severity:** Critical
- **Capability:** regulatory / core
- **Where:** `careflow-api/prisma/schema.prisma:18328-18336` (type enum), `careflow-api/prisma/schema.prisma:5676-5698` (`ServiceUserDolsRecord`), `careflow-api/src/cqc-notifications/cqc-notification-types.util.ts:45-264`, `careflow-api/src/service-user-documents/service-user-documents.service.ts` (DoLS CRUD; no link to cqc-notifications)
- **Current behaviour:**
  - `CqcNotificationType` has no DoLS value. The schema comment says it covers only "Reg 16 (death) and Reg 18 (serious injury, abuse, police, events stopping the service)" (`schema.prisma:18326-18327`).
  - `ServiceUserDolsRecord` stores `applicationDate`, `issueDate`, `renewalDate` and `isCurrent`. It has no outcome (granted, refused, withdrawn, lapsed), no supervisory body, no authorisation reference, no conditions and no Court of Protection application.
  - `grep` finds no reference from service-user-documents or DoLS code into cqc-notifications. Recording a DoLS outcome never prompts a notification.
- **Root cause:** The type catalogue was scoped to "event" notifications. DoLS is modelled as a document store entry, not a legal-authorisation process with outcomes.
- **Why it matters:** Reg 18(4A)/(4B) requires notifying the outcome of every standard-authorisation request, and every withdrawal, to CQC. CQC's State of Care repeatedly flags DoLS under-notification. A residential provider using CareFlow cannot evidence compliance at all.
- **Enterprise fix:**
  - **DoLS model.** Promote DoLS to a `ServiceUserDeprivationOfLiberty` process model with: `requestType` (URGENT_AND_STANDARD, STANDARD, COURT_OF_PROTECTION_S16), `supervisoryBody`, `requestedAt`, `urgentAuthorisationExpiresAt`, `outcome` (GRANTED, REFUSED, WITHDRAWN, NOT_ASSESSED_LAPSED), `outcomeAt`, `authorisationRef`, `validFrom`/`validTo`, `conditions[]`, `rprName`, and `courtApplicationRef`. Migrate `ServiceUserDolsRecord` rows into it.
  - **Notification type.** Add `DOLS_OUTCOME` (regulation "Reg 18(4A)/(4B)") with fields: application type, date of request, outcome, date of outcome, supervisory body, authorisation reference, and reason if withdrawn.
  - **Trigger.** Setting `outcome` or `WITHDRAWN` raises an obligation (QM-NOT-01) with "without delay" semantics from `outcomeAt`.
  - **Expiry.** Expiry and renewal tracking feeds the same queue.
  - **Inspector view.** Add a DoLS register to the evidence pack.
- **Acceptance criteria:**
  - [ ] Recording a DoLS outcome of GRANTED, REFUSED or WITHDRAWN creates a DoLS notification obligation linked to the DoLS record.
  - [ ] The DOLS_OUTCOME draft is prefilled from the DoLS record and cannot be marked ready without outcome and outcome date.
  - [ ] Court of Protection s16(2)(a) applications are representable and notifiable.
  - [ ] Existing `ServiceUserDolsRecord` data is migrated without loss.
- **Related:** QM-NOT-01, QM-NOT-05, EVD
- **Verified:** code-read (DoLS model and enum); inferred that no other module raises DoLS notifications, from a repo-wide grep showing no DoLS → cqc-notifications reference
- **Lead check:** Confirmed in code: `enum CqcNotificationType` has only DEATH, SERIOUS_INJURY, ABUSE_ALLEGATION, POLICE_INCIDENT, SERVICE_DISRUPTION; `ServiceUserDolsRecord` has no outcome field.

### QM-NOT-03 — Support Regulation 14 (registered-person absence and return) and Regulation 15 (changes) notifications with working-day deadlines
- **Severity:** High
- **Capability:** regulatory / core
- **Where:** `careflow-api/prisma/schema.prisma:18328-18336`, `careflow-api/prisma/schema.prisma:7918-7941` (Location `cqcLocationId`, `registeredManagers String[]`, `nominatedIndividual String?`), `careflow-api/prisma/schema.prisma:950-951` (`cqcProviderId`), `careflow-api/src/cqc-notifications/cqc-notification-types.util.ts:45-264`
- **Current behaviour:**
  - There are no types for registered-manager absence of 28+ days, return from absence, change of registered manager, nominated individual or officers, name or address change, or insolvency events.
  - Registered managers are free-text strings on the branch (`registeredManagers String[]`, `schema.prisma:7939`). Nothing connects them to HR employees or leave, so an absence cannot be detected.
  - Every notification must be tied to a branch and is modelled as a service-user event (summary, actions taken, "who else told").
- **Root cause:** The model assumes every notification is about an incident affecting a person. Provider- and registration-level notifications have no home, and the registered-manager role is not a first-class relation.
- **Why it matters:** Reg 14 and 15 notifications are legal duties with defined timescales (28 days in advance; 5 working days for an emergency absence; 7 working days after return). Missing them is a common enforcement trigger. Enterprise buyers with many branches change managers often.
- **Enterprise fix:**
  - **Model.** Add a `RegisteredPerson` relation (Location ↔ User/Employee, role REGISTERED_MANAGER or NOMINATED_INDIVIDUAL, from/to dates, CQC registration status). Migrate `registeredManagers` strings into it.
  - **Types.** Add `ABSENCE_OF_REGISTERED_PERSON`, `RETURN_OF_REGISTERED_PERSON` and `PROVIDER_CHANGE` (sub-kinds per reg 15(1)(a)–(f)) with their own fields: planned or emergency, start, expected return, interim management arrangements, and so on.
  - **Location optional.** Make `serviceUserId` irrelevant and `locationId` optional for provider-level types (an organisation-level scope).
  - **Detection.** HR leave of 28+ days (planned or sickness) for a registered person raises an obligation. Its deadline is computed in working days, using England and Wales bank holidays (QM-NOT-05). Ending a `RegisteredPerson` assignment raises a reg 15 obligation.
- **Acceptance criteria:**
  - [ ] Booking 28+ days of leave for a branch's registered manager raises an absence obligation due 28 days before the leave starts.
  - [ ] Recording an emergency absence computes a due date of 5 working days, excluding weekends and E&W bank holidays.
  - [ ] Ending the absence raises a return obligation due within 7 working days.
  - [ ] Changing a branch's registered manager raises a reg 15 obligation.
- **Related:** QM-NOT-05, GOV (roles/registered manager), HR
- **Verified:** code-read; regulation text confirmed at legislation.gov.uk

### QM-NOT-04 — Add Regulation 17 (death or unauthorised absence of a detained person) and Regulation 18(2)(h) types, routed by the location's regulated activities
- **Severity:** Medium
- **Capability:** regulatory
- **Where:** `careflow-api/prisma/schema.prisma:18328-18336`, `careflow-api/src/cqc-notifications/cqc-notification-types.util.ts:47-90`, `careflow-api/src/cqc-notifications/cqc-notification-links.util.ts:73-113`, `careflow-api/prisma/seed-data/incident-categories.ts` (OTHER → `MISSING_PERSON`)
- **Current behaviour:**
  - All deaths map to `DEATH` "SN16 · Regulation 16". Reg 16(5) excludes deaths covered by reg 17, which has its own CQC form and, unlike reg 16, requires the person's name and date of birth.
  - There is no type for unauthorised absence of a person detained or liable to be detained under the Mental Health Act 1983. An incident with subtype `MISSING_PERSON` produces no suggestion.
  - Reg 18(2)(h) (a child placed on an adult psychiatric unit for more than 48 hours) is absent.
  - No service-user flag records MHA detention, community treatment order or guardianship status.
- **Root cause:** The type set is hard-coded for a domiciliary and residential baseline. There is no rule that selects applicable types by the location's regulated activities (`Location.regulatedActivities`, `schema.prisma:7935`) or the person's legal status.
- **Why it matters:** Providers registered for "Assessment or medical treatment for persons detained under the MHA" (for example some specialist residential services) would file the wrong form. That form carries different identification rules, so the wrong one mishandles personal data.
- **Enterprise fix:**
  - Add a service-user legal-status record (MHA section, CTO, guardianship, from/to dates).
  - Add types `DETAINED_PERSON_DEATH` and `DETAINED_PERSON_ABSENCE` (Reg 17) and `CHILD_ON_ADULT_PSYCHIATRIC_UNIT` (Reg 18(2)(h)), with fields per the CQC forms.
  - Death detection picks reg 17 instead of reg 16 when the person was detained at the time of death.
  - `MISSING_PERSON` incidents for detained or DoLS-authorised people raise an absence obligation.
  - Make type availability data-driven per location's regulated activities (QM-NOT-05).
- **Acceptance criteria:**
  - [ ] A death of a person with an active MHA detention produces a reg 17 obligation, not reg 16.
  - [ ] A `MISSING_PERSON` incident for a detained person produces an unauthorised-absence obligation.
  - [ ] Types not applicable to a location's regulated activities are hidden from that location's "new notification" list.
- **Related:** QM-NOT-05, QM-NOT-09
- **Verified:** code-read; regulation scope confirmed at legislation.gov.uk (reg 16(5), reg 18(2)(h))

### QM-NOT-05 — Replace hard-coded type specs and a single 24-hour target with a versioned, data-driven regulatory catalogue and deadline engine
- **Severity:** High
- **Capability:** configuration / regulatory
- **Where:** `careflow-api/src/cqc-notifications/cqc-notification-types.util.ts:3-10,45-264,358-362`, `careflow-api/src/cqc-notifications/cqc-notification-policies.util.ts:12-88`, `careflow-api/prisma/schema.prisma:18328-18336`, `careflow-admin/src/features/cqc-notifications/help.tsx:14-19`
- **Current behaviour:**
  - Type labels, regulations, field lists, options and "when to notify" text are TypeScript constants. The file admits "CQC changes [the form] often" (`types.util.ts:5-6`).
  - Adding a field or type needs a code release plus a Prisma enum migration.
  - `CQC_NOTIFICATION_TARGET_HOURS = 24` applies to every type (`:10`). Reg 14's 28-days-in-advance and working-day rules cannot be expressed.
  - The target cannot be configured per organisation (some providers adopt same-day targets).
  - The deadline is fixed at creation and not versioned. Changing the constant would silently change "late" status for historical rows, because `submittedLate` compares against stored `dueAt`, but the new-row rule changes without any record.
  - There is no regulator abstraction. The competitor teardown says notification types "change with each service's regulator" (RQIA, CIW, Care Inspectorate) (`reference/care-compliance-in-10/README.md:13,90`).
- **Root cause:** Regulatory content is embedded in code instead of being reference data with effective dating.
- **Why it matters:**
  - Wrong or outdated form fields mean CQC returns incomplete notifications.
  - Enterprise multi-nation groups (Wales, Scotland, Northern Ireland) cannot use the module.
  - Any change in CQC guidance becomes an engineering ticket.
- **Enterprise fix:**
  - **Catalogue tables.** Create `RegulatoryNotificationType` (regulator, code, regulation citation, form reference/version, effective from/to, applicable regulated activities, deadline rule), `RegulatoryNotificationField` (key, kind, required, options, help, CQC form section, PII class) and `DeadlineRule` (`kind`: WITHOUT_DELAY_TARGET_HOURS, BEFORE_EVENT_DAYS, WITHIN_WORKING_DAYS, IMMEDIATE; parameters; calendar).
  - **Pinning.** Each `CqcNotification` stores `typeVersionId` and `deadlineRuleSnapshot`.
  - **Bank holidays.** Add a bank-holiday calendar service (E&W, Scotland, NI).
  - **Admin UI.** Platform-level for the catalogue; org-level for the internal target override, which may only be stricter than the catalogue.
  - **Seed.** Seed CQC v-current from the existing constants. Replace the `CqcNotificationType` enum with an FK, keeping a stable `code`.
- **Acceptance criteria:**
  - [ ] A new field can be added to a type through the catalogue, without a deploy, and appears on new drafts only.
  - [ ] Notifications created before a catalogue change keep their original field set and deadline rule.
  - [ ] An organisation can set a 12-hour internal target for DEATH. A target looser than the catalogue default is rejected.
  - [ ] A working-day rule skips weekends and bank holidays in unit tests.
- **Related:** QM-NOT-01, QM-NOT-03, QM-NOT-04, QM-NOT-13
- **Verified:** code-read

### QM-NOT-06 — Detect candidates from when the service learned of an event, not when it occurred, and stop dropping qualifying records
- **Severity:** High
- **Capability:** regulatory / data integrity
- **Where:** `careflow-api/src/cqc-notifications/cqc-notifications.service.ts:889,917,978-998,981-982`, `careflow-api/src/cqc-notifications/cqc-notification-links.util.ts:33`
- **Current behaviour:**
  - The incident candidate filter is `occurredAt: { gte: since }`, with `since` = now − 30 days (`:889`, `:917`). An abuse allegation disclosed today about something that happened 6 weeks ago (common: historic or late disclosure) is reported with an old `occurredAt` and never appears as a candidate. Yet the legal duty runs from disclosure.
  - Safeguarding candidates require `status != CLOSED` and `cqcNotified = PENDING` (`:981-982`). A case closed while the CQC decision is still pending silently stops being suggested. The case's own alert also stops: `safeguardingAlerts` returns early for CLOSED cases (`src/safeguarding/safeguarding.service.ts:107-110`).
- **Root cause:** Candidate selection keys off event time and current source status, instead of awareness time and an independent "decision outstanding" state.
- **Why it matters:** Late disclosures and closed-without-decision cases are exactly the high-risk, unnotified events an inspector will find by sampling safeguarding and incident logs.
- **Enterprise fix:**
  - Subsumed into QM-NOT-01's obligation model: detection fires on create or update of the source, using `reportedAt` / `raisedAt` / disclosure date, independent of `occurredAt`.
  - Obligations do not close when the source closes.
  - Block closing a safeguarding case while its notification obligation is OPEN. Implement this in safeguarding's close transition, owned by GOV.
  - Until then, the candidates query must use `reportedAt` and include closed cases with PENDING decisions.
- **Acceptance criteria:**
  - [ ] An incident with `occurredAt` 60 days ago and `reportedAt` today, category SAFEGUARDING, raises an abuse obligation.
  - [ ] A safeguarding case cannot be closed with an open CQC obligation, or closing it keeps the obligation open and overdue.
  - [ ] Unit tests cover late-disclosure and closed-case scenarios.
- **Related:** QM-NOT-01, QM-NOT-19
- **Verified:** code-read + traced through call path

### QM-NOT-07 — Raise one notification per affected person, not one per incident and type
- **Severity:** High
- **Capability:** regulatory / data integrity
- **Where:** `careflow-api/src/cqc-notifications/cqc-notification-links.util.ts:115-149` (`incidentTypeKey`), `careflow-api/src/cqc-notifications/cqc-notifications.service.ts:814-835,1049-1078`, `careflow-api/prisma/schema.prisma:13632+` (Incident `primaryServiceUserId`, `involvedServiceUserIds`)
- **Current behaviour:**
  - Incidents carry `primaryServiceUserId` and `involvedServiceUserIds`. Prefill uses only `primaryServiceUserId` (`service.ts:829`).
  - Settlement is keyed `incidentId:type` (`links.util.ts:123-124,143`). After one ABUSE_ALLEGATION notification exists for an incident, the incident is "settled" for every other person involved (for example a fall during a service-user-on-service-user assault affecting two people).
  - `involvedServiceUserIds` is never read in this module (grep shows no hit).
- **Root cause:** The notification is modelled as belonging to an incident, but CQC notifications are per person (each form identifies one person using the service).
- **Why it matters:** Under-notification for every incident involving more than one person: abuse between residents, group outbreaks, fire evacuations with injuries.
- **Enterprise fix:**
  - Change the settlement key to `(sourceType, sourceId, serviceUserId, type)`.
  - Generate one obligation per affected person for person-centric types (death, injury, abuse, police where the person is victim or alleged perpetrator).
  - Keep event-level types (service disruption) per location.
  - Add a partial unique index on `CqcNotification(incidentId, serviceUserId, type) WHERE status NOT IN ('CANCELLED')` (see QM-NOT-10).
  - UI: on the incident panel, show a matrix of person × type with its state.
- **Acceptance criteria:**
  - [ ] An abuse incident with two involved service users produces two obligations. Submitting one leaves the other open.
  - [ ] Each person's notification prefills that person and their branch.
- **Related:** QM-NOT-01, QM-NOT-10
- **Verified:** code-read

### QM-NOT-08 — Remove silent truncation from candidate scanning
- **Severity:** Medium
- **Capability:** data integrity / performance
- **Where:** `careflow-api/src/cqc-notifications/cqc-notifications.service.ts:63,957,989,1022,1078`, `careflow-admin/src/features/cqc-notifications/pages/CqcNotificationsPage.tsx:152`
- **Current behaviour:**
  - Incidents are read with `take: 500` ordered by `occurredAt desc`, then filtered in memory against settled keys, then `.slice(0, 100)`.
  - Safeguarding cases and deceased people use `take: 100` each.
  - The response has no "more" flag or total. The tab label shows `(${candidates.data.length})`, so a large organisation sees "100" and assumes that is everything. Older, unsettled candidates beyond the cut are invisible.
  - The `settled` lookup loads every linked notification in the database, unscoped and unpaged (`:890-905`), on every call.
- **Root cause:** Candidates are computed on read with in-memory set filtering, which cannot be paged correctly.
- **Why it matters:** A multi-branch group with frequent hospital admissions or critical incidents can exceed 500 a month. Qualifying events then fall off the list with no warning.
- **Enterprise fix:**
  - Persisted obligations (QM-NOT-01) make this a normal paged, indexed query (`status, dueAt, locationId`) with an accurate total.
  - Until then, push the settlement filter into SQL (a NOT EXISTS subquery on `CqcNotification`) and return `meta.total`.
- **Acceptance criteria:**
  - [ ] The candidate/obligation list is server-paginated with an accurate total.
  - [ ] No hard-coded `take` drops rows without the UI showing "more".
  - [ ] Load test: 5,000 qualifying incidents over 30 days return correct counts in under 500 ms.
- **Related:** QM-NOT-01
- **Verified:** code-read

### QM-NOT-09 — Drive suggestions from one versioned rules engine that uses the existing harm assessment and covers missing triggers
- **Severity:** High
- **Capability:** regulatory / AI
- **Where:** `careflow-api/src/cqc-notifications/cqc-notification-links.util.ts:50-113`, `careflow-api/src/cqc-notifications/cqc-notifications.service.ts:921-950` ("Kept in step with suggestionsForIncident"), `careflow-api/src/incidents/incident-candour.util.ts:24-43`, `careflow-api/prisma/schema.prisma:14063-14073` (`IncidentCandour.harmTypes`), `careflow-admin/src/features/incidents/pages/IncidentDetailPage.tsx:790-796`
- **Current behaviour:**
  - The rules are duplicated, once as a TypeScript function (`suggestionsForIncident`) and once as a Prisma `OR` filter, with a comment asking developers to keep them in sync. The frontend incident panel has a third, smaller copy: only DEATH → DEATH and SAFEGUARDING → ABUSE (`IncidentDetailPage.tsx:790-796`).
  - Serious injury is inferred from proxies (hospital admission, A&E, `severity === 'CRITICAL'`, pressure ulcer grade). The duty-of-candour assessment already records the exact Reg 20(9) harm types that coincide with Reg 18(2)(a)/(b) (`incident-candour.util.ts:25-33`, `IncidentCandour.harmTypes`), but it is ignored. It is also not used to prefill `seriousnessCriterion`.
  - Missing triggers:
    - `OTHER/MISSING_PERSON` (absconding, police often involved);
    - `BEHAVIOUR/RESTRICTIVE_INTERVENTION` with injury;
    - `DATA_BREACH` / cyber outage → service disruption `IT_SYSTEMS` (`categoryKey !== 'DATA_BREACH'` explicitly excludes data breaches, `links.util.ts:101`);
    - `INFECTION/OUTBREAK` (may threaten safe running);
    - medication errors with harm, unless the person was admitted;
    - `severity === 'HIGH'`;
    - staffing failure from rostering or ECM missed-visit spikes (no source at all for `STAFFING`).
  - Rules carry no version, so an obligation cannot record why it was raised.
- **Root cause:** Notifiability rules are code, not configuration, and are not connected to the clinical-harm data model.
- **Why it matters:** False negatives (missed duties) and false positives (alert fatigue). The organisation cannot tune rules to its services or show an inspector its rule set.
- **Enterprise fix:**
  - **Rules.** Create a `NotificationRule` table (versioned): source type, condition expression over a typed fact model, resulting type, reason, and a severity of "must notify" or "consider". Evaluate rules in one engine, used both for SQL prefiltering (generated) and for in-memory evaluation.
  - **Facts.** Include candour `harmTypes`, incident subtype, severity, police involvement, restrictive intervention, outbreak and ECM metrics, for example over N missed visits per branch per day for staffing.
  - **API.** Expose `GET /cqc-notifications/suggestions?sourceType&sourceId`, so incident and safeguarding pages use the same engine instead of hard-coded types.
  - **Prefill.** Fill `seriousnessCriterion` and `assessedBy` from the candour assessment.
  - **Admin.** Rule-management UI and a simulation ("what would this rule have raised in the last 90 days").
- **Acceptance criteria:**
  - [ ] An incident whose candour assessment has `PROLONGED_PAIN` raises a serious-injury obligation with `seriousnessCriterion=PROLONGED_PAIN`, even when not admitted to hospital.
  - [ ] `MISSING_PERSON`, `OUTBREAK` and data-breach cyber incidents produce "consider" suggestions.
  - [ ] There is one source of rules, and the incident detail panel's suggested type equals the backend result.
  - [ ] Each obligation stores the rule ID and version.
- **Related:** QM-NOT-01, QM-NOT-04
- **Verified:** code-read

### QM-NOT-10 — Prevent duplicate notifications server-side and across sources
- **Severity:** Medium
- **Capability:** data integrity
- **Where:** `careflow-api/src/cqc-notifications/cqc-notifications.service.ts:372-444,1079-1103`, `careflow-api/src/cqc-notifications/cqc-notification-links.util.ts:132-149`, `careflow-api/prisma/schema.prisma:18408-18413`, `careflow-api/prisma/schema.prisma:16902-16955` (SafeguardingCase has no incident link)
- **Current behaviour:**
  - `create` never checks for an existing open or submitted notification with the same incident, case or person and type. Two managers clicking "Prepare" on the same candidate create two drafts, each with its own reference.
  - The schema has only non-unique indexes.
  - Cross-source settlement is partial:
    - A DEATH started from the service-user record does not settle the death incident's candidate, because settlement keys on `incidentId:type` (`links.util.ts:143`).
    - A safeguarding case raised about an incident has no `incidentId`, so the incident's ABUSE suggestion and the case's suggestion both appear. Two ABUSE notifications for one allegation are likely.
- **Root cause:** No canonical "event identity" across incidents, safeguarding and person records, and no database constraint.
- **Why it matters:** CQC receives duplicate notifications, which wastes inspector time and distorts the provider's notification profile. Internal statistics double-count.
- **Enterprise fix:**
  - Add `SafeguardingCase.sourceIncidentId`, and set it when a case is raised from an incident.
  - The obligation model (QM-NOT-01) dedupes on `(serviceUserId, type, eventGroupId)`, where `eventGroupId` links an incident and its safeguarding case.
  - Add a partial unique index on active notifications per obligation.
  - `create` returns 409 with a link to the existing notification. The UI offers "open existing".
- **Acceptance criteria:**
  - [ ] A second create for the same obligation returns 409 and the existing ID.
  - [ ] A safeguarding case raised from incident X shares a single abuse obligation with X.
  - [ ] A DEATH notification for person P settles both the incident and the person-record candidate.
- **Related:** QM-NOT-01, QM-NOT-07, GOV
- **Verified:** code-read

### QM-NOT-11 — Separate preparation from approval and submission, and tie approval to the registered manager
- **Severity:** High
- **Capability:** governance / security
- **Where:** `careflow-api/src/cqc-notifications/cqc-notifications.controller.ts:92-211`, `careflow-api/prisma/seed.ts:816-819`, `careflow-api/src/cqc-notifications/cqc-notifications.service.ts:446-546,568-586,695-741`, `careflow-admin/src/features/cqc-notifications/pages/CqcNotificationPage.tsx:653-655`
- **Current behaviour:**
  - One permission, `cqc_notifications.manage`, allows create, edit, mark ready, record submission, record acknowledgement, mark not required and cancel. The same user can do the whole chain.
  - "Not required" needs only a free-text reason of at least 3 characters (`dto.ts:214-222`). Any manager can decide an abuse allegation is not notifiable, with no second review.
  - A READY notification stays editable (`assertStatus(existing, OPEN…)`, `service.ts:453`; frontend `editable = canManage && isOpen`, `CqcNotificationPage.tsx:655`). Edits after the "ready" sign-off keep READY and the original `readyById`, so the sign-off no longer attests to the content.
  - There is no check that the person marking ready or submitting is a registered manager or nominated individual for the branch (`Location.registeredManagers` is free text, `schema.prisma:7939`).
- **Root cause:** A coarse permission model and no notion of approval as a distinct, content-bound step.
- **Why it matters:** The registered person is legally responsible for notifications. Inspectors expect evidence of manager oversight, especially for "not required" decisions on deaths and abuse. An enterprise buyer's governance review will look for four-eyes controls.
- **Enterprise fix:**
  - **Permissions.** Split into `cqc_notifications.prepare`, `.approve`, `.record_submission`, `.decide_not_required` and `.cancel`.
  - **Approval.** Add an `APPROVED` (or "ready") step that records the approver and a content hash of the fields. Any edit after approval reverts status to DRAFT and clears the approval.
  - **Configuration.** Optional org setting: the approver must be a `RegisteredPerson` for the location (QM-NOT-03), or the approver must differ from the preparer.
  - **Second review.** "Not required" for DEATH or ABUSE_ALLEGATION needs approval by a second person, with structured reason codes (for example "not a service user", "death not during regulated activity and not related to care") plus free text.
  - **Seed.** Update seeds and role matrices.
- **Acceptance criteria:**
  - [ ] A user with only `.prepare` cannot mark ready, submit or decide not required (403).
  - [ ] Editing an approved notification resets it to DRAFT and the audit shows the approval invalidated.
  - [ ] With "approver must differ from preparer" on, self-approval returns 403.
  - [ ] Not-required on abuse and death requires a reason code and a second approver.
- **Related:** QM-NOT-03, GOV (permissions)
- **Verified:** code-read

### QM-NOT-12 — Enforce source-record confidentiality and module permissions on notification reads and candidates
- **Severity:** Critical
- **Capability:** security / GDPR
- **Where:** `careflow-api/src/cqc-notifications/cqc-notifications.service.ts:109-125,190-262,293-368,823-834,887-1122`, `careflow-api/src/cqc-notifications/cqc-notification-links.util.ts:10-25`, `careflow-api/prisma/seed.ts:818-819`, `careflow-admin/src/features/cqc-notifications/pages/CqcNotificationsPage.tsx:246`
- **Current behaviour:**
  - `requireVisible` and `list` filter only by branch (`visibleWhere`, `:109-112`). Incident privacy is checked only when linking (`assertLinks`, `:155-164`) and when listing candidates (`:918`).
  - A notification linked to a HIGHLY_CONFIDENTIAL incident, whose `summary` and `actionsTaken` were copied verbatim from the incident description (`:833-834`), is fully readable by any user with `cqc_notifications.read` in that branch. Seeded read roles include Care Coordinator and CQC Inspector (`seed.ts:818-819`).
  - The list and detail return service-user full names (`:1370-1374`, shown in the list at `CqcNotificationsPage.tsx:246`).
  - `candidates()` shows incident references, categories and service-user names, and safeguarding case references, to anyone with `cqc_notifications.read`. It does not check `incidents.read` or `safeguarding.read`.
  - Safeguarding cases have no privacy filter at all in this module.
- **Root cause:** The notification copies sensitive content out of its source but does not inherit the source's access-control classification. Authorisation is per-module, not per-record.
- **Why it matters:** Allegations against staff, sexual abuse details and police matters reach roles that are deliberately excluded from them in the incidents and safeguarding modules. This is a UK GDPR special-category data breach risk and undermines confidential investigations. An external "CQC Inspector" account seeing named residents is an over-disclosure.
- **Enterprise fix:**
  - **Model.** Add `CqcNotification.confidentiality` (NORMAL, CONFIDENTIAL, HIGHLY_CONFIDENTIAL). It is derived from the linked incident's `privacyLevel` or safeguarding sensitivity at create time and on link change, and can only be raised manually.
  - **Enforcement.** Enforce it in `visibleWhere`, using the same rank rule as incidents. Require `incidents.read` or `safeguarding.read` to see candidates from those sources, and require the viewer to be able to read the source to see source-derived fields.
  - **External roles.** Give external or inspector roles a redacted projection: identifier only, no names, no free text unless explicitly shared via the evidence pack.
  - **Tests.** Permission matrix tests per role and privacy level.
- **Acceptance criteria:**
  - [ ] A user without `incidents.view_highly_confidential` gets 404 for a notification linked to a highly-confidential incident.
  - [ ] A user without `safeguarding.read` sees no safeguarding candidates.
  - [ ] The CQC Inspector role sees the service-user identifier, not the name, in list and detail.
  - [ ] Role × privacy matrix tests pass.
- **Related:** QM-NOT-22, GOV (permissions/tenancy)
- **Verified:** code-read + traced through call path
- **Lead check:** Confirmed in code: `prisma/seed.ts:818-819` grants `cqc_notifications.read` to Care Coordinator and CQC Inspector. Nuance: a submitted notification is sent to CQC anyway, so the exposure that matters is drafts and candidates, which carry confidential incident and safeguarding text and service-user names.

### QM-NOT-13 — Bring captured fields up to what the CQC forms require, including location and provider IDs and equality data
- **Severity:** High
- **Capability:** regulatory / core
- **Where:** `careflow-api/src/cqc-notifications/cqc-notification-types.util.ts:45-264`, `careflow-api/src/cqc-notifications/cqc-notifications.service.ts:67-89,1219-1278`, `careflow-api/prisma/schema.prisma:7918-7919` (`cqcLocationId`, `officialCqcName`), `careflow-api/prisma/schema.prisma:950-951` (`cqcProviderId`), `careflow-api/prisma/schema.prisma:3568-3579` (ServiceUser `serviceUserNumber`, `dateOfBirth`, `genderId`)
- **Current behaviour:**
  - The snapshot carries `location: { id, name }`. It carries neither the CQC location ID (`Location.cqcLocationId`), the CQC provider ID, nor the official CQC name, all of which the portal and forms identify the service by.
  - It has no submitter name, role or contact details (the forms require them).
  - It has no service-user age band, gender, ethnicity or disability, although the forms collect equality strands.
  - Missing per type (inferred from the 2019 SN16 form and regulation text):
    - **Death:** date and time of death as distinct from `eventOccurredAt`; cause as on the death certificate; whether a serious-injury, abuse or police notification was sent about this person in the last 3 months (the system could compute this); whether the person was subject to a DoLS authorisation; whether a medicine error was a possible cause.
    - **Abuse:** date the LA safeguarding team was informed and its reference (only an optional reference exists); police informed (only in the generic `othersInformed`); where it happened; action taken to protect the person and others as a distinct field.
    - **Police:** the person's role (victim, alleged perpetrator, witness); date reported to police.
    - **Serious injury:** how the injury occurred (fall, pressure ulcer, burn and so on); date assessed.
    - **Service disruption:** expected duration; contingency arrangements.
  - `serviceUserIdentifier` can be null when `serviceUserNumber` is not set (`schema.prisma:3568`), leaving no person identifier at all.
- **Root cause:** Fields were designed as an internal checklist rather than mapped to the CQC form sections (`types.util.ts:5-6`), and the snapshot is built from a generic detail DTO.
- **Why it matters:** CQC returns incomplete notifications ("if your form is incomplete we will return it"). Staff then re-key into the portal from memory. Equality monitoring obligations are missed.
- **Enterprise fix:**
  - Map each catalogue field to a CQC form section (QM-NOT-05).
  - Add computed fields: `priorNotificationsLast3Months`, the DoLS status at the event, and age band from DOB.
  - Snapshot the location's `cqcLocationId`, `officialCqcName`, provider `cqcProviderId`, and submitter name, role and contact.
  - Block "ready" when the branch has no `cqcLocationId` (see QM-NOT-20) or the person has no identifier. Generate a stable pseudonymous identifier if `serviceUserNumber` is absent.
- **Acceptance criteria:**
  - [ ] The snapshot contains CQC location ID, provider ID, submitter name and role.
  - [ ] A DEATH draft shows the count of this person's notifications in the previous 3 months.
  - [ ] Each type's field list has a documented mapping to the current CQC form, stored in the catalogue.
  - [ ] "Ready" is blocked when the person identifier is missing.
- **Related:** QM-NOT-05, QM-NOT-14, QM-NOT-20
- **Verified:** code-read (model and snapshot); form contents inferred from the 2019 SN16 form and CQC guidance (cqc.org.uk could not be fetched directly)

### QM-NOT-14 — Provide a print, PDF and portal-ready export of the notification and the frozen submitted copy
- **Severity:** High
- **Capability:** core / UX
- **Where:** `careflow-api/src/cqc-notifications/cqc-notifications.controller.ts:48-273` (no export endpoint), `careflow-api/prisma/schema.prisma:18393-18394` ("for the print copy"), `careflow-api/src/cqc-notifications/cqc-notifications.service.ts:67`, `careflow-admin/src/features/cqc-notifications/help.tsx:33-35` ("the print copy uses their service user number"), `careflow-admin/src/features/cqc-notifications/pages/CqcNotificationPage.tsx:486-589`
- **Current behaviour:**
  - The schema, service and help text all refer to a "print copy", but no endpoint or UI renders, prints or exports one.
  - The only copy affordance is "Copy for CQC form" for the policies line (`components/SupportingPoliciesSection.tsx:104-154`).
  - Staff must retype each field into the portal, or fill in the Word form, by hand. Nothing guarantees that what went to CQC matches the snapshot.
- **Root cause:** Export was planned (the snapshot exists for it) but never built.
- **Why it matters:** Re-keying causes errors and wasted manager time. Inspectors ask for copies of notifications sent, and the help text promises a feature that does not exist.
- **Enterprise fix:**
  - `GET /cqc-notifications/:id/export?format=pdf|docx|txt` renders from `submittedSnapshot`, or for drafts from the live record watermarked "DRAFT – not sent". Use a server-side template that mirrors the CQC form section order, with identifiers only and no names.
  - Add a "Copy section" button per CQC form section, so pasting into the portal is fast.
  - Store the generated PDF of the submitted copy in document storage, with a SHA-256 hash recorded on the notification (ties to QM-NOT-17).
  - Add bulk export for a date range for inspection.
- **Acceptance criteria:**
  - [ ] Every submitted notification has a downloadable PDF identical in content to `submittedSnapshot`, with its hash shown.
  - [ ] The draft export is watermarked.
  - [ ] The export never contains a service-user name.
  - [ ] Bulk export of a quarter's notifications works for one branch.
- **Related:** QM-NOT-13, QM-NOT-17, EVD
- **Verified:** code-read (grep for print, export or pdf in both feature folders shows no implementation)

### QM-NOT-15 — Support amendments, follow-ups, corrections and withdrawal after submission
- **Severity:** High
- **Capability:** workflow / regulatory
- **Where:** `careflow-api/src/cqc-notifications/cqc-notifications.service.ts:588-611,614-693`, `careflow-api/prisma/schema.prisma:18338-18348`, `careflow-admin/src/features/cqc-notifications/pages/CqcNotificationPage.tsx:679-703`
- **Current behaviour:**
  - SUBMITTED can only move to ACKNOWLEDGED. ACKNOWLEDGED is terminal.
  - There is no way to:
    - record a CQC request for more information and the provider's response;
    - send a follow-up (for example the cause of death once known, the outcome of a safeguarding enquiry, or police outcome);
    - correct a submission recorded against the wrong notification or with a wrong time or method;
    - record that a notification was withdrawn or superseded.
  - A mistaken "Record submission" is irreversible and falsely satisfies the safeguarding gate (`safeguarding.service.ts:428-442`) and the incident external-body row (`service.ts:1155-1186`).
- **Root cause:** The lifecycle models a single send. Regulatory correspondence is an ongoing thread.
- **Why it matters:** CQC routinely asks for further information on notifications. Without a record, the provider cannot evidence its response. Corrections of misrecorded data are a GDPR accuracy duty (Art. 5(1)(d)).
- **Enterprise fix:**
  - Add a `CqcNotificationEvent` timeline table: kinds SUBMITTED, CQC_QUERY_RECEIVED, RESPONSE_SENT, FOLLOW_UP_SUBMITTED, CORRECTION, WITHDRAWN, SUPERSEDED. Each has a timestamp, actor, body and attachments, and follow-ups carry their own frozen snapshot.
  - Add `parentNotificationId` for follow-ups or amendments that are new notifications.
  - Add a `correctSubmissionRecord` action (privileged, reason required) that preserves the original values in the event log and re-syncs linked records.
  - Add statuses `INFO_REQUESTED`, `WITHDRAWN`, `SUPERSEDED`.
  - UI: a correspondence timeline on the detail page.
- **Acceptance criteria:**
  - [ ] A user can log a CQC information request on an acknowledged notification and a response with attachments.
  - [ ] A follow-up creates a linked record with its own snapshot. The original snapshot is unchanged.
  - [ ] A privileged correction of `submittedAt` keeps the original value in history and is audited with a reason.
  - [ ] Withdrawing a wrongly recorded submission reverts the safeguarding case's `cqcNotified` and marks the incident external-body row as withdrawn.
- **Related:** QM-NOT-17, QM-NOT-19
- **Verified:** code-read

### QM-NOT-16 — Allow recording a submission made before the record was created in CareFlow
- **Severity:** Medium
- **Capability:** workflow
- **Where:** `careflow-api/src/cqc-notifications/cqc-notifications.service.ts:627-630`
- **Current behaviour:** `submit` rejects `submittedAt` earlier than `createdAt − 60s` ("cannot be before the notification was created here"). A manager who sent a death notification on the portal at 02:00 out of hours, then records it in CareFlow at 09:00, cannot enter the true time. They must either enter a false time or leave the record unsubmitted, which leaves it showing as overdue.
- **Root cause:** Record creation time is conflated with event chronology. The record should be a register of what happened, including retrospective entries.
- **Why it matters:** It forces inaccurate statutory records, and makes "submitted late" statistics wrong in both directions.
- **Enterprise fix:**
  - Validate `submittedAt` against `becameAwareAt` (it cannot be earlier) and against now (not in the future), not against `createdAt`.
  - Add `recordedRetrospectively` (computed when `submittedAt < createdAt`), shown in the audit and the UI.
  - Allow a "create already submitted" path (create, then submit atomically, with evidence upload of the portal confirmation).
- **Acceptance criteria:**
  - [ ] A submission time between `becameAwareAt` and `createdAt` is accepted and flagged retrospective.
  - [ ] A submission time before `becameAwareAt` is rejected.
- **Related:** QM-NOT-15, QM-NOT-18
- **Verified:** code-read

### QM-NOT-17 — Make the submitted copy tamper-evident and build it atomically with the status change
- **Severity:** Medium
- **Capability:** data integrity
- **Where:** `careflow-api/src/cqc-notifications/cqc-notifications.service.ts:620-653,680-689,743-780,1219-1278`, `careflow-api/prisma/schema.prisma:18393-18395`
- **Current behaviour:**
  - The snapshot is built from `existing`, which was read before the transaction (`:620-637`). The transaction then guards only on `status` (`:757-760`). A concurrent `PATCH` on the same READY notification, which is allowed (`:453`), can commit between snapshot and transition. The stored snapshot then differs from the row.
  - Policies are read for the snapshot outside the transaction too (`:1262-1276`).
  - After submission, `acknowledge` can overwrite `cqcReference` on the row (`:688`), so row and `submittedSnapshot.cqcReference` diverge.
  - Immutability is enforced only by service-level status checks. There is no DB trigger, no hash and no versioning, and any future code path or SQL script can alter `submittedSnapshot`.
- **Root cause:** Immutability is a convention in the service layer, not a property of the data.
- **Why it matters:** The frozen copy is the provider's evidence of what it told the regulator. If it can drift from the row, or be altered without trace, it loses evidential value.
- **Enterprise fix:**
  - Build the snapshot inside the transaction from a `SELECT … FOR UPDATE` of the row and its policies. Use an optimistic `version` column (`updatedAt` match) on all updates.
  - Store `submittedSnapshotHash` (SHA-256 of canonical JSON).
  - Add a Postgres trigger that rejects updates to `submittedSnapshot`, `submittedAt` and `submissionMethod` once set, except through the privileged correction function (QM-NOT-15).
  - Keep `cqcReference` updates in the event timeline, not as a mutation of the snapshot field.
- **Acceptance criteria:**
  - [ ] A concurrent update and submit test: either the update fails or the snapshot reflects it, never a mismatch.
  - [ ] A direct SQL `UPDATE` of `submittedSnapshot` on a submitted row raises an error.
  - [ ] Detail exposes the hash, and export verifies it.
- **Related:** QM-NOT-14, QM-NOT-15
- **Verified:** code-read + traced through call path

### QM-NOT-18 — Bound "became aware" and event times for every source, including deaths from the person record and manual drafts
- **Severity:** Medium
- **Capability:** data integrity / regulatory
- **Where:** `careflow-api/src/cqc-notifications/cqc-notifications.service.ts:391-405,866-877,1318-1345`, `careflow-api/src/cqc-notifications/cqc-notification-types.util.ts:372-388`, `careflow-admin/src/features/cqc-notifications/components/NewNotificationDialog.tsx:46-52,99-104`
- **Current behaviour:**
  - `assertAwareness` bounds `becameAwareAt` only by the linked incident's `reportedAt` or the case's `raisedAt`.
  - For a DEATH started from a service-user record, `prefill` returns no `becameAwareAt` (`:871-876`), and the dialog defaults "became aware" to the moment it was opened (`NewNotificationDialog.tsx:52`). The 24-hour clock therefore starts when someone clicks "Prepare", not when the death was recorded (status change or `dateOfDeath` entry). It can be days later.
  - Manual drafts have no bound except "not in the future".
  - There is no check that `eventOccurredAt ≤ becameAwareAt`, or that `eventOccurredAt` is not in the future (`:400-405`, `:476-479`).
- **Root cause:** Awareness time is user-entered and only partly anchored to system evidence.
- **Why it matters:** "Submitted on time" statistics can be gamed or wrong. An inspector comparing the date of death on the person record with the notification date will see a gap the system reported as on time.
- **Enterprise fix:**
  - Derive `awarenessAt` from the source event's system timestamp (obligation `detectedAt`, QM-NOT-01): for deaths, the audit timestamp when status became DECEASED or `dateOfDeath` was set.
  - Allow an earlier value only, with a reason.
  - Validate `eventOccurredAt ≤ becameAwareAt ≤ now`.
  - Show both "system detected" and "manager-stated awareness" on the record.
- **Acceptance criteria:**
  - [ ] A DEATH from the person record defaults `becameAwareAt` to the time the death was recorded, and a later value is rejected.
  - [ ] `eventOccurredAt` after `becameAwareAt` is rejected.
  - [ ] Unit tests cover each source.
- **Related:** QM-NOT-01, QM-NOT-16, QM-NOT-27
- **Verified:** code-read

### QM-NOT-19 — Make the CQC module the single source of truth for safeguarding's CQC decision, kept in sync on every transition
- **Severity:** Medium
- **Capability:** data integrity
- **Where:** `careflow-api/src/cqc-notifications/cqc-notifications.service.ts:695-741,1128-1154,978-998`, `careflow-api/src/safeguarding/safeguarding.service.ts:423-452,666-667,969-975`
- **Current behaviour:**
  - `syncLinked` runs only on submit and acknowledge. Marking the linked notification NOT_REQUIRED or CANCELLED leaves the safeguarding case at `cqcNotified=PENDING`, so the case keeps alerting "CQC notification decision pending" (`safeguarding.service.ts:114-116`). Meanwhile the candidates query treats the case as settled (`caseIds` includes NOT_REQUIRED, `links.util.ts:142-144`, `service.ts:983`).
  - Conversely, safeguarding lets a user set `cqcNotified=NOT_REQUIRED` on the case directly, with a reason (`safeguarding.service.ts:444-450`). That creates no CQC-module record, so the CQC dashboard and notification reporting never see the decision.
  - Reg 18(2)(e) makes every abuse allegation about a service user notifiable, yet both modules allow a free-text "not required".
- **Root cause:** Two independent fields record the same regulatory decision, with one-way, partial sync.
- **Why it matters:** Contradictory records between modules. Inspectors sampling safeguarding will see "pending" alongside "not required", or "not required" without any governance record.
- **Enterprise fix:**
  - Make `SafeguardingCase.cqcNotified` a projection of the obligation and notification state, read-only in safeguarding, with deep links.
  - All decisions (submit, not-required, cancel) go through the CQC obligation (QM-NOT-01), which updates the projection transactionally.
  - For ABUSE_ALLEGATION, restrict not-required to structured reasons (for example "concern does not relate to a person using the service") with second approval (QM-NOT-11).
  - Migration: reconcile existing mismatches, with a report.
- **Acceptance criteria:**
  - [ ] Marking the linked notification not-required updates the case to NOT_REQUIRED, with the same reason, in one transaction.
  - [ ] The safeguarding API no longer accepts direct `cqcNotified` writes.
  - [ ] A reconciliation job reports zero mismatches after migration.
- **Related:** QM-NOT-06, QM-NOT-11, GOV
- **Verified:** code-read + traced through call path

### QM-NOT-20 — Enforce consistency between linked records, person and branch, and require a CQC-registered location
- **Severity:** Medium
- **Capability:** data integrity
- **Where:** `careflow-api/src/cqc-notifications/cqc-notifications.service.ts:128-174,378-430,458-475`, `careflow-api/src/cqc-notifications/dto/cqc-notifications.dto.ts:92-110`, `careflow-api/prisma/schema.prisma:18374-18377,7918`
- **Current behaviour:**
  - `create` and `update` accept any combination of `serviceUserId`, `incidentId`, `safeguardingCaseId` and `locationId` that the user can see individually. Nothing checks that the person is the incident's primary or involved person, or the case's subject, or that the branch matches the person's or incident's branch.
  - `update` accepts `incidentId` and `safeguardingCaseId` changes through the API (`dto.ts:99-109`, `service.ts:473-475`) with no re-prefill or re-sync, while the UI offers no way to change links.
  - Links are bare UUIDs with no FK (cross-schema), and soft-deleting an incident leaves a dangling link.
  - `resolveLocation` does not check that the branch is CQC-registered (`cqcLocationId` not null) or active, so notifications can be recorded against unregistered branches that CQC cannot match.
- **Root cause:** Links are optional free associations instead of a validated event context.
- **Why it matters:** A notification can claim to be about person A, for incident B, at branch C, with all three unrelated. That makes statutory records internally inconsistent and wrongly scoped for branch users.
- **Enterprise fix:**
  - Validate link coherence in a domain service: the person must be among the incident's people, or be the case's subject, and the location must equal the source's branch unless overridden with a reason.
  - Make links immutable after creation. A change of source means cancel and recreate, or an audited admin re-link.
  - Add DB-level FKs where the schemas allow, or a nightly integrity job reporting dangling links.
  - Require `Location.cqcLocationId` for READY.
- **Acceptance criteria:**
  - [ ] Creating a notification with incident X and a person not involved in X returns 400.
  - [ ] PATCH with a different `incidentId` returns 400, or follows the audited re-link path.
  - [ ] "Ready" is blocked for a branch with no CQC location ID.
- **Related:** QM-NOT-13, GOV
- **Verified:** code-read

### QM-NOT-21 — Write audit entries in the same transaction as the change, and show the history on the notification
- **Severity:** Medium
- **Capability:** governance / data integrity
- **Where:** `careflow-api/src/cqc-notifications/cqc-notifications.service.ts:407-439,547-559,755-778,1295-1315`, `careflow-api/src/cqc-notifications/cqc-notification-policies.service.ts:172-199,219-226`, `careflow-api/src/audit-logs/audit-logs.service.ts:249-286`, `careflow-admin/src/features/cqc-notifications/pages/CqcNotificationPage.tsx:592-642`
- **Current behaviour:**
  - `create`, `update` and `transition` commit their transaction first and then call `log()` without `tx`.
  - `logAudit` throws on failure (`audit-logs.service.ts:283-285`). The change is already committed, but the user sees an error. A retry of `create` makes a duplicate notification and reference.
  - Policy attach and detach are not transactional with their audit.
  - The frontend `RecordPanel` shows only a few timestamps. There is no audit or history timeline (who changed what, or the "became aware" change reasons that the service stores in metadata, `service.ts:558`).
- **Root cause:** The audit call sits after the unit of work instead of inside it.
- **Why it matters:** Statutory records need a complete, reliable audit trail. A gap or duplicate undermines evidence, and managers cannot see the edit history inspectors ask about.
- **Enterprise fix:**
  - Pass `tx` to `logAudit` in all writes (the service already supports `tx`, as in `syncLinked` at `:1191-1199`).
  - Wrap policy writes and their audit in one transaction.
  - Add idempotency keys on create (`Idempotency-Key` header).
  - Add `GET /cqc-notifications/:id/history`, returning a field-level diff of audit entries, and a History tab in the UI that includes reasons.
- **Acceptance criteria:**
  - [ ] Simulated audit failure rolls back the notification change.
  - [ ] A retried create with the same idempotency key returns the original record.
  - [ ] The History tab lists every change with actor, time, fields and reason.
- **Related:** GOV (audit)
- **Verified:** code-read + traced through call path

### QM-NOT-22 — Apply data minimisation, retention and data-subject-rights handling to notification personal data
- **Severity:** Medium
- **Capability:** security / GDPR
- **Where:** `careflow-api/src/cqc-notifications/cqc-notification-types.util.ts:18-19,127-132`, `careflow-api/src/cqc-notifications/cqc-notifications.service.ts:432-439,551-559,833-834`, `careflow-api/prisma/schema.prisma:18368-18415`, `careflow-admin/src/features/cqc-notifications/pages/CqcNotificationPage.tsx:91-129,308-312`
- **Current behaviour:**
  - The field kind `staff` stores a person's name as text (`types.util.ts:18-19`). `assessedBy` asks for "Dr Patel, GP". That name goes into `details` and the frozen snapshot, although CQC asks that no names other than the submitter's appear.
  - `summary` and `actionsTaken` are copied from incident free text, which routinely names staff and family. The only control is a hint, "Refer to staff and others by role" (`CqcNotificationPage.tsx:311`).
  - The full row, including summary and details, is written to the audit log as `oldValues` and `newValues` (`service.ts:438,556-557`), duplicating special-category data into a store with different retention.
  - `CqcNotification` has no `deletedAt`, retention class or legal-hold flag. No retention job or subject-access or erasure export covers this table (a repo grep finds no SAR or erasure handling for it).
- **Root cause:** The model has no PII classification for fields and no lifecycle policy.
- **Why it matters:** UK GDPR Art. 5(1)(c) (minimisation) and 5(1)(e) (storage limitation), and the CQC instruction not to name people. A SAR from a family member or staff member could not be answered completely.
- **Enterprise fix:**
  - Classify each catalogue field (QM-NOT-05) by PII class. Replace `staff` with an `assessorRole` select plus an internal `assessorEmployeeId` that is kept out of the snapshot and export.
  - Add a name-detection check (match against known staff, service-user and contact names for the branch) that warns before "ready".
  - Store audit diffs with PII fields masked (extend `maskSensitiveData` config for these keys).
  - Add a retention policy (for example 8 years after the person's discharge or death, configurable), legal hold, and inclusion in SAR export tooling.
- **Acceptance criteria:**
  - [ ] Snapshot and export contain no free-text names in typed fields. The assessor is recorded as a role.
  - [ ] A summary containing a known staff surname shows a warning before ready.
  - [ ] Audit entries for notifications mask summary and details content.
  - [ ] The retention job anonymises or archives notifications past their retention date unless held.
- **Related:** QM-NOT-12, QM-NOT-13, GOV
- **Verified:** code-read; inferred that no SAR or retention code covers the table, from a repo grep

### QM-NOT-23 — Fix the list page: pagination, branch filter, and summary cards that match their filters
- **Severity:** Medium
- **Capability:** UX / data integrity
- **Where:** `careflow-admin/src/features/cqc-notifications/pages/CqcNotificationsPage.tsx:77-85,99-108,136-142`, `careflow-api/src/cqc-notifications/cqc-notifications.service.ts:265-287`
- **Current behaviour:**
  - The list always requests `limit: 100` and has no pagination control (`:84`). The 101st and later notifications are unreachable from the list.
  - There is no branch filter, although the API supports `locationId` (`service.ts:201-204`). Summary cards are unfiltered by branch for company-wide users.
  - The "Submitted this month" card counts `submittedAt ≥ month start`, but clicking it filters `status = SUBMITTED` (`:107`). That shows all-time submitted, excludes ACKNOWLEDGED, and does not match the number on the card.
  - `monthStart` uses server local time (`service.ts:274`), not Europe/London or the organisation's timezone.
  - The "due soon" count is computed (`service.ts:282`) but never shown.
- **Root cause:** The list was built for small data volumes, and the card filters are approximated client-side rather than expressed as server query parameters.
- **Why it matters:** Managers at scale cannot find older notifications, and dashboard numbers contradict the drill-down, which erodes trust in the module.
- **Enterprise fix:**
  - Server pagination with page controls.
  - Branch, date-range and person filters.
  - Add `submittedFrom`/`submittedTo` and `dueWithinHours` query parameters, so each card applies exactly the predicate it counts.
  - Compute month boundaries in the organisation's timezone.
  - Add a "Due soon" card.
  - CSV export of the filtered list.
- **Acceptance criteria:**
  - [ ] With 250 notifications, all are reachable through pagination.
  - [ ] Clicking "Submitted this month" shows exactly the number on the card, including acknowledged ones.
  - [ ] The branch filter scopes both list and cards.
- **Related:** UX
- **Verified:** code-read

### QM-NOT-24 — Format date-time detail values in the frozen snapshot
- **Severity:** Low
- **Capability:** UX / data integrity
- **Where:** `careflow-api/src/cqc-notifications/cqc-notifications.service.ts:1228-1241`, `careflow-admin/src/features/cqc-notifications/pages/CqcNotificationPage.tsx:495-497`
- **Current behaviour:** The snapshot builder formats booleans and selects, but stores `datetime` fields as `String(v)`, a raw ISO string (for example SERVICE_DISRUPTION `endedAt`). The frozen view renders `s.details` verbatim, so submitted copies show "2026-11-19T10:30:00.000Z", while drafts format it (`CqcNotificationPage.tsx:511-512`).
- **Root cause:** Two different formatters exist for the same data, and the snapshot holds display strings instead of typed values.
- **Why it matters:** The record of what was sent is inconsistent and hard to read, and it shows UTC rather than UK time.
- **Enterprise fix:** Store typed values plus field kind in the snapshot (`{ key, label, kind, value }`), and format at render or export time with one shared formatter, in the organisation's timezone.
- **Acceptance criteria:**
  - [ ] A submitted disruption notification shows "When it ended" in the organisation's date-time format.
  - [ ] Snapshot entries include `kind`.
- **Related:** QM-NOT-14
- **Verified:** code-read

### QM-NOT-25 — Offer notification entry points from the person record and DoLS, and use backend suggestions on source pages
- **Severity:** Low
- **Capability:** UX / workflow
- **Where:** `careflow-admin/src/features/incidents/pages/IncidentDetailPage.tsx:785-799`, `careflow-admin/src/features/cqc-notifications/components/CqcNotificationsPanel.tsx:15-86`, `careflow-admin/src/features/cqc-notifications/components/CandidatesTable.tsx:60-71`
- **Current behaviour:**
  - The panel appears only on incident and safeguarding pages.
  - A death recorded on the service-user record can be prepared only from the Possible notifications tab. There is no panel on the person record or the DoLS record.
  - The incident panel preselects a type only for DEATH and SAFEGUARDING categories, so a hospital admission, police involvement or grade-3 pressure ulcer opens with no suggested type, unlike the backend rules.
- **Root cause:** Entry points were added per page with local logic, rather than through a shared suggestion API.
- **Why it matters:** Extra clicks and wrong type choices for the most common serious-injury and police cases.
- **Enterprise fix:**
  - Embed `CqcNotificationsPanel` on the service-user record (deaths, DoLS) and the DoLS record.
  - The panel calls the suggestions or obligations API (QM-NOT-09) and lists every suggested type, each with a Prepare action.
- **Acceptance criteria:**
  - [ ] An incident with `admittedToHospital=true` shows "Serious injury" suggested on its panel.
  - [ ] The service-user record of a deceased person shows the death obligation and a Prepare action.
- **Related:** QM-NOT-09, QM-NOT-02
- **Verified:** code-read

### QM-NOT-26 — Derive the reference year consistently and independently of backdated awareness
- **Severity:** Low
- **Capability:** data integrity
- **Where:** `careflow-api/src/cqc-notifications/cqc-notifications.service.ts:406-408,1280-1293`
- **Current behaviour:** The reference year is `becameAwareAt.getFullYear()`, evaluated in the server's local timezone. A draft created on 2 Jan 2027 with awareness on 31 Dec 2026 receives `CQCN-2026-…` after 2026 numbering has moved on. References are then not chronological by creation. Near midnight on 31 Dec, a UTC server can assign a different year than UK local time.
- **Root cause:** A business date drives an identifier sequence, with timezone-naive date maths.
- **Why it matters:** Minor, but auditors expect monotonic, creation-ordered references.
- **Enterprise fix:** Allocate references by creation time in the organisation's timezone (Europe/London by default), using the same sequence helper as other modules.
- **Acceptance criteria:**
  - [ ] References are strictly increasing by creation order within a year.
  - [ ] A unit test at 23:30 UTC on 31 Dec during BST and GMT edges assigns the UK-local year.
- **Related:** —
- **Verified:** code-read

### QM-NOT-27 — Detect "deceased" status changes from an event, not from `updatedAt`
- **Severity:** Low
- **Capability:** data integrity
- **Where:** `careflow-api/src/cqc-notifications/cqc-notifications.service.ts:1009-1018,1094-1099`
- **Current behaviour:** People with status DECEASED and no `dateOfDeath` are candidates while `updatedAt ≥ now − 30 days`, and their candidate time is `updatedAt`. Any later edit to the record (for example closing the account) re-surfaces a long-settled death or shifts its date. A death with no edits for 30 days silently drops out.
- **Root cause:** A generic row timestamp is used as a proxy for the status-change event.
- **Why it matters:** Misleading dates on the candidate list, and lost suggestions.
- **Enterprise fix:** Use the status-history or audit event "status → DECEASED" (or the obligation `detectedAt`, QM-NOT-01) as the awareness anchor. Make `dateOfDeath` mandatory when status becomes DECEASED (owned by service-users).
- **Acceptance criteria:**
  - [ ] Editing a deceased person's address does not change their candidate or obligation date.
  - [ ] Setting status DECEASED requires `dateOfDeath`.
- **Related:** QM-NOT-01, QM-NOT-18
- **Verified:** code-read

### QM-NOT-28 — Include safeguarding cases with no branch but a person in the user's branch in branch-scoped candidates
- **Severity:** Low
- **Capability:** data integrity / security
- **Where:** `careflow-api/src/cqc-notifications/cqc-notifications.service.ts:984-986,165-173`, `careflow-api/src/common/org-scope/org-scope.service.ts:369-391`
- **Current behaviour:**
  - Branch-restricted users get safeguarding candidates only where `locationId in scope.locationIds`. Cases with `locationId = null` whose subject lives in their branch are excluded. The incident scope does include incidents through the service user's branch (`incidentScopeWhere`).
  - `assertLinks` lets anyone link a null-branch case (`if (found.locationId) …`, `:171-172`), so the scope rule differs between reading and writing.
- **Root cause:** Safeguarding has no shared scope helper equivalent to `incidentScopeWhere`.
- **Why it matters:** Branch managers miss abuse allegations they must notify. A linking path is less restricted than the listing.
- **Enterprise fix:** Add `OrgScopeService.safeguardingScopeWhere` (branch OR subject's branch) and use it in candidates, linking and safeguarding itself.
- **Acceptance criteria:**
  - [ ] A null-branch case about a service user in branch B appears for a B-scoped manager.
  - [ ] Linking a case outside scope returns 404.
- **Related:** QM-NOT-12, GOV
- **Verified:** code-read

### QM-NOT-29 — Add service, controller, permission and end-to-end tests for the notification lifecycle
- **Severity:** High
- **Capability:** testing
- **Where:** `careflow-api/src/cqc-notifications/*.spec.ts` (pure util specs only: `cqc-notification-types.util.spec.ts`, `cqc-notification-links.util.spec.ts`, `cqc-notification-policies.util.spec.ts`), `careflow-admin/src/features/cqc-notifications` (no tests)
- **Current behaviour:**
  - Specs cover only pure helpers: `cleanDetails`, `readinessProblems`, `awarenessProblem`, `suggestionsForIncident`, `settledByNotifications` and policy references.
  - There is no spec for `CqcNotificationsService` (create and prefill, update reason rule, transitions and the optimistic-concurrency conflict, snapshot contents, `syncLinked` side effects on safeguarding and incidents, `candidates` SQL filters and scope), none for `CqcNotificationPoliciesService`, and none for the controller permissions.
  - The admin feature has no component, hook or e2e tests. A repo search for `cqcn-` test IDs finds them only in components, not tests.
- **Root cause:** Testing stopped at pure functions. The stateful, regulatory-critical paths are untested.
- **Why it matters:** Regressions in deadline, snapshot or sync logic would go unnoticed and produce wrong statutory records. Enterprise buyers ask for evidence of testing for compliance features.
- **Enterprise fix:**
  - Service specs with a Prisma test database (or the existing mock pattern used in `safeguarding.service.spec.ts`) for every transition, including concurrency conflicts, snapshot immutability, `syncLinked` and scope.
  - Controller permission matrix tests.
  - Playwright e2e: candidate → prepare → fill → ready → submit → acknowledge, then the safeguarding case showing MADE.
  - Frontend tests for form dirty, guard and "became aware" reason behaviour.
  - Contract tests that candidate SQL and the rule function agree (until QM-NOT-09 removes the duplication).
- **Acceptance criteria:**
  - [ ] Service coverage of 85% or more lines for `cqc-notifications.service.ts` and `cqc-notification-policies.service.ts`.
  - [ ] An e2e lifecycle test runs in CI.
  - [ ] A permission matrix test fails if a new endpoint lacks `@Permissions`.
- **Related:** UX, GOV
- **Verified:** code-read (directory listing and grep)

## Out of scope / noticed elsewhere
- `careflow-api/src/safeguarding/safeguarding.service.ts:107-110`: `safeguardingAlerts` returns early for CLOSED cases, so a case closed with LA or CQC decisions still PENDING raises no alert (GOV).
- `careflow-api/src/safeguarding/safeguarding.service.ts:670-676,902-907`: safeguarding references use a 4-digit pad (`SG-YYYY-NNNN`) and `upsert` increment. They will overflow formatting past 9,999 a year for large groups (GOV).
- `careflow-api/prisma/schema.prisma:7939-7940`: `registeredManagers String[]` and `nominatedIndividual String?` are free text, with no link to users or employees. Every "registered manager" control platform-wide depends on this (GOV).
- `careflow-api/src/message-delivery/message-kinds.ts:57-58`: CQC notification and safeguarding referral email kinds are both `toBuild` and marked essential (GOV).
- `careflow-api/src/cqc-dashboard/cqc-dashboard.service.ts:503-541`: the dashboard notification section counts only existing notifications, so unstarted obligations are invisible there too (EVD).
- `careflow-api/prisma/schema.prisma:5676-5698`: `ServiceUserDolsRecord` has no outcome or supervisory-body fields, which affects care-planning and legal-authority coverage beyond notifications (service users).
- `careflow-api/prisma/schema.prisma:18449`: a "Phase 3" comment on `SurveyTranslation` conflicts with the enterprise (no-phase) framing (surveys).
