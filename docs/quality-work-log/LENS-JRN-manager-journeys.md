# Quality module — round 2 lens review: JRN (registered manager journeys)

## Lens overview

**What I looked at.** I followed seven week-to-week journeys through the code, from the admin UI (`careflow-admin/src`) through the API (`careflow-api/src`) to the schema (`careflow-api/prisma/schema.prisma`). The journeys crossed into incidents, safeguarding, complaints (`feedback`), on-call, the Care app (`employee-app`), notifications, the home dashboards, the setup checklist, temporary inspector logins and role seeding. Personas: a domiciliary registered manager (RM), an RM of a 60-bed residential home, a regional quality lead over 8 branches, a nominated individual (NI) or director, a care coordinator, a carer, and a deputy covering leave.

**Scenarios traced.**
1. Monday morning, "what needs me this week".
2. A fall with head injury at 22:00: incident → notifiable? → CQC notification → safeguarding → actions → learning → next mock inspection.
3. A complaint escalates: investigation → actions → learning → "Responsive" evidence.
4. An announced CQC assessment in 2 weeks: mock, evidence, gaps, pack, staff briefing, PIR-type data, inspector on site.
5. Quarterly medicines and IPC audits across branches: chase, trend, report to the board.
6. The manager goes on leave, then a new manager starts.
7. A carer gets an action: finds it, completes it, attaches proof, and the manager validates it.

**Overall judgement.** Each building block exists and most are carefully built: mock inspections, evidence, notifications, audits, incidents, safeguarding, complaints, on-call. **The journeys between them do not exist.** The RM is the one who has to join them up, by memory, across about ten pages.

- **The system hides its own quality features.** Clicking "Quality" in the rail opens a module home that shows "Audits due", "Mock CQC rating" and "CQC notifications pending" as *Planned*, although all three are built (`careflow-admin/src/features/home/module-insights.tsx:746-752`). Home has no quality row at all.
- **The incident review step does not ask the notifiability question.** The field is deliberately hidden (`IncidentReviewSection.tsx:49-51`). The CQC panel sits on the "Records" tab, below attachments. Incidents close without any CQC decision.
- **Out of hours, nothing reaches the on-call manager.** The on-call rota exists but incidents never read it. Alerts are in-app only.
- **Incident, safeguarding case, complaint and on-call call are separate records with no links.** The RM types the same event in up to four times, and nobody can show the chain to an inspector.
- **The "Inspector access" logins cannot open anything.** Their only permission is `temporary_inspector.session`, and the people picker is a hard-coded list of 12 placeholder names.
- **Rolling an audit out to 8 branches means 8 schedules**, and each one makes the regional lead accountable by default.
- **There is no concept of cover, delegation or handover**, and the registered manager is a free-text string. A manager's leave stops their quality work silently.
- **The setup checklist has no governance step**, so a new manager or new branch gets no onboarding to quality.

Round 1 already covers carers being unable to see or complete actions, and the lack of reminders. My lens confirms both as the biggest blockers of scenario 7 and scenario 5; they are listed under additions.

Overall, the module would not survive a manager's real week without spreadsheets and memory alongside it. 16 new items; 21 additions to existing items.

---

### QM-JRN-01 — Surface the built quality capabilities on Home and the Quality module home instead of showing them as "Planned"
- **Severity:** High
- **Capability:** UX / insight
- **Where:** `careflow-admin/src/features/home/module-insights.tsx:697-760` (QualityInsights; `Planned` tiles at `:746`, `:747`, `:751`, `:752`), `careflow-admin/src/features/home/module-dashboards.tsx:711-718` (QualityDashboard: incidents and policies only), `careflow-admin/src/features/home/components/HomeOverview.tsx:578-594` ("Waiting for a decision": no quality row), `careflow-admin/src/components/layout/nav-modules.ts:193-198` (module description "Incidents, policies and surveys"), `careflow-admin/src/components/layout/Sidebar.tsx:1726` (the rail opens the module landing page), `careflow-api/src/dashboard/dashboard.controller.ts:37-122` (home endpoints: no quality endpoint)
- **Current behaviour:**
  - In the rail, "Quality" opens the module landing page (`Sidebar.tsx:1726` → `ModuleHomePage` → `ModuleInsights` slug `quality-compliance`, `module-insights.tsx:1042`).
  - Its "Governance" group ("Policies, audits and inspection readiness") renders these as `<Planned …>` placeholders with build notes:
    - "Audits due", with the note "needs: An audit schedule per location with due dates" (`:746`). The audit schedule engine is in fact live (`careflow-api/src/quality-audits/quality-audit-schedules.service.ts`).
    - "Mock CQC rating" (`:747`). This is live as well (`cqc-dashboard.service.ts` latest ratings).
    - "CQC notifications pending" (`:752`). Also live (`cqc-notifications.service.ts` summary).
  - Home's "Waiting for a decision" list (`HomeOverview.tsx:578-594`) has rows for reconciliation, medication reviews, incidents, body maps, staff compliance, initial assessments, suspensions, hours and external training. It has none for possible CQC notifications, notifications in DRAFT or READY, audits due or overdue, mock or audit actions overdue, or evidence past review.
  - The module card describes Quality as "Incidents, policies and surveys" (`nav-modules.ts:196`), with no mention of CQC, audits or governance.
  - The API offers no quality home-signal endpoint (`dashboard.controller.ts` lists handover, medication, admin, finance, operations, service-user-upcoming, staff-off and policy-reviews only).
- **Root cause:** The home and module dashboards are hand-wired per feature, and each tile carries a hard-coded readiness flag. The quality features shipped without updating them. No widget registry ties a capability's API to the dashboards.
- **Why it matters:**
  - On Monday morning (scenario 1), the RM's two landing pages tell them audits, mock ratings and notification tracking do not exist, and they show nothing that is due.
  - A buyer's evaluator clicking "Quality" concludes the product lacks CQC tooling, the opposite of the truth.
  - A possible notification sitting unstarted is never put in front of the person legally responsible for it.
- **Enterprise fix:**
  - **API.** Add `GET /dashboard/quality-signals`, scope-aware and permission-filtered per section. It returns counts plus top items for:
    - possible notifications without a decision (the obligations from QM-NOT-01 once built);
    - notifications in DRAFT or READY, and overdue ones;
    - audits due this week, overdue and missed in the last 7 days;
    - quality actions overdue and awaiting validation;
    - evidence past review;
    - the latest mock rating per branch;
    - open complaints past their response date;
    - safeguarding cases with an LA or CQC decision pending.
  - **Dashboards.** Replace the `Planned` tiles with live `Kpi`s fed by that endpoint, each with a deep link that carries filters. Add "Waiting for a decision" rows for the decision-type items.
  - **Readiness.** Introduce a dashboard widget registry (shared with QM-GOV-16), where each widget declares its permission, endpoint and readiness. A test then fails if a tile is marked Planned while its route and permission exist.
  - Update the module description to "Incidents, safeguarding, complaints, policies, surveys, audits and CQC".
- **Acceptance criteria:**
  - [ ] No quality tile on Home or the module home renders as Planned while its feature route is registered (automated test against the route manifest).
  - [ ] A user with `cqc_notifications.read` sees "Possible CQC notifications" and "Notifications overdue" on Home, with counts matching the notifications page.
  - [ ] A user with `quality_audits.read` sees "Audits due this week" and "Audits overdue" on Home, and each links to the filtered audit list.
  - [ ] Users without the permission never see the tile, and are never shown a zero that implies all-clear.
- **Related:** QM-UX-01, QM-AUD-22 (sidebar), QM-GOV-16, QM-EVD-06, QM-EVD-07, QM-NOT-01
- **Verified:** code-read + traced through call path (rail → ModuleHomePage → ModuleInsights)

### QM-JRN-02 — Give registered managers, deputies and quality leads one "needs me" quality inbox and a weekly digest
- **Severity:** High
- **Capability:** workflow / insight
- **Where:** `careflow-admin/src/components/layout/Sidebar.tsx:218` (My tasks, role tasks only), `:697` (incidents My Actions), `:792` (My CQC actions), `careflow-admin/src/router.tsx:2248` (My audits, not in nav); `careflow-api/src/cqc-dashboard/cqc-dashboard.service.ts:145-182` (attention list: evidence, mock actions and notifications only, no audits); `careflow-api/src/quality-audits/quality-audits.service.ts:371-468` (separate audit dashboard); `careflow-admin/src/features/compliance/pages/ComplianceDashboardPage.tsx`; `careflow-api/prisma/schema.prisma:890` (RoleTask: no quality source types); `careflow-api/prisma/schema.prisma:7665-7720` (NotificationType / NotificationModule: no quality types)
- **Current behaviour:** Answering "what needs my attention across quality this week?" for one branch means visiting:
  1. Home
  2. CQC dashboard
  3. the audit dashboard (URL only, QM-UX-01)
  4. My audits (URL only)
  5. the incidents dashboard
  6. Complaints & Compliments
  7. Safeguarding cases
  8. CQC notifications → Possible notifications tab
  9. My CQC actions
  10. My tasks
  11. incidents My Actions (empty for office users, round-1 note)

  That is at least 11 page loads, each with its own filters. Several gaps remain after all of them:
  - No page shows "awaiting my decision or validation" across modules: a READY notification, a completed action to check, an audit to sign off, an incident not picked up, a safeguarding LA decision pending.
  - The CQC dashboard's attention list leaves out audits entirely (`cqc-dashboard.service.ts:145-182`).
  - No email or digest goes out. Quality has no `NotificationType` (`schema.prisma:7665`) and no `NotificationModule` (`:7706`), so the bell cannot carry quality items, and a user cannot set a preference for them.
  - A deputy has no way to see "what my RM would normally see". Every "My …" list is filtered to the individual.
- **Root cause:**
  - Work queues are per feature and per person. There is no cross-module "work item" read model keyed by responsibility (owner, approver, validator, accountable for a branch).
  - Responsibility for a branch is not modelled at all: `registeredManagers` is free text (`schema.prisma:7939`).
- **Why it matters:**
  - The RM is the legally responsible person (Regulation 17, Well-led), and their week starts by checking 11 places. Items fall between pages. Notifications go late (an offence), audits lapse, and actions sit unvalidated.
  - A regional lead multiplies this by 8 branches.
  - Competitors open the manager straight onto a "my actions / overdue / to validate" screen (`reference/care-compliance-in-10/README.md:117-178`).
- **Enterprise fix:**
  - **Read model.** Build a `GovernanceWorkItem` projection fed by domain events from every quality and safety module: notification obligations, notifications, audits, audit and mock actions (later the unified Action, QM-GOV-01), evidence reviews, incidents awaiting review, complaints past acknowledgement or response dates, and safeguarding decisions. Fields:
    - `kind`, `sourceType/sourceId`, `locationId`, `dueAt`, `severity`;
    - `responsibility` (DO, DECIDE, VALIDATE, ACCOUNTABLE);
    - `responsibleUserIds` / `responsibleRole` + `locationId`.
  - **API and pages.** `GET /me/work` (with `?as=delegator` for cover, QM-JRN-12) and `GET /branches/:id/work`. Build a "My quality week" page with sections Overdue, Due this week, Waiting for my decision, Waiting for my validation and Recently closed, plus sidebar badges. It replaces the separate "My …" pages, which remain as filtered views.
  - **Digest.** Register `QUALITY` in `NotificationModule` with types such as `QUALITY_WORK_DUE`, `QUALITY_WORK_OVERDUE`, `QUALITY_DECISION_WAITING` and `QUALITY_WEEKLY_DIGEST`. A Monday 07:00 digest job (`jobs/job-catalogue.ts`) emails each RM, deputy and quality lead their branch summary through `message-delivery`, with a kind registered in `message-kinds.ts`.
  - **Board view.** The NI and director get a provider-level digest variant.
- **Acceptance criteria:**
  - [ ] One page lists every overdue or due-this-week quality item the user is responsible for, across notifications, audits, actions, evidence, complaints, safeguarding and incidents. Counts reconcile with each module (automated test).
  - [ ] Items that need the user's decision or validation are shown separately from items they must do.
  - [ ] The Monday digest is sent once per user per week (idempotent log). It can be switched off per user, and is on by default for users with an RM or deputy assignment.
  - [ ] The CQC dashboard attention list includes overdue and missed audits.
- **Related:** QM-GOV-01, QM-GOV-03, QM-GOV-16, QM-UX-28, QM-AUD-31, QM-EVD-06, QM-JRN-01, QM-JRN-12
- **Verified:** code-read (page inventory from `Sidebar.tsx` and `router.tsx`; attention list from the service)

### QM-JRN-03 — Restructure Quality information architecture around the manager's jobs, not the build history
- **Severity:** High
- **Capability:** UX
- **Where:** `careflow-admin/src/components/layout/Sidebar.tsx:668-812` (Quality & Compliance: 27 entries, 4 "planned"), `:672` (`href: '/incidents/dashboard'`), `:692` ("Inspector access" in Compliance → `/employee/temp-inspector`, a Workforce page), `:696` (Complaints under the "Incidents" section), `:750,793,794` (planned Audits, Action plans and Risk register), `:792` (My CQC actions under Governance), `:800-810` ("CQC settings" → `/governance/mock-inspections/settings`); `careflow-admin/src/router.tsx:378-390` (titles); `careflow-admin/src/router.tsx:2209-2347` (no `/governance` index)
- **Current behaviour:**
  - Everything quality lives in one rail module, "Quality & Compliance", with 27 sub-entries under six sub-headings: Compliance 2, Incidents 5, Safeguarding 1, Policies 4 + 1 planned, Feedback 3, Governance 8 + 3 planned.
  - The Governance block is last and holds 11 items. Three of them are "Soon" stubs, one of which shadows the built Audits module.
  - **Naming problems:**
    - "CQC settings" is really the mock-inspection scoring settings (`router.tsx:379`).
    - "Mock CQC inspection" and "Ready-made inspections" are siblings, though one is a template library for the other.
    - "Compliance dashboard" and "CQC dashboard" are two readiness views with different definitions (QM-EVD-07).
    - Complaints sit under "Incidents".
    - "Inspector access" sits under Compliance but opens a Workforce page.
  - **Personal lists are scattered.** "My tasks" is top-level, "My surveys" is under Feedback, "My CQC actions" is under Governance, "My Actions" is under Incidents, and "My audits" has no entry.
  - There is no `/governance` landing route.
- **Click counts (from the code, desktop, panel unpinned; inferred from the routes and links each page renders):**

  | Scenario step | Clicks / page loads today | Notes |
  |---|---|---|
  | 1. Monday overview, one branch | 11+ pages, about 25 clicks | See QM-JRN-02 |
  | 2. Incident → start CQC notification | 4 (open incident → Records tab → scroll → Prepare → dialog → create) | Not offered in the Review step (QM-JRN-04) |
  | 2. Incident → safeguarding case | 6+, with re-keying | No link or prefill (QM-JRN-06) |
  | 4. Gap on CQC dashboard → fix | 3, then filters re-applied by hand | QM-EVD-06 |
  | 5. Open audit schedules | URL typed, or global search | QM-UX-01 |
  | 5. Create the medicines audit for 8 branches | 8 × (Schedule audit → 6 fields → save) | QM-JRN-11 |
  | 7. Carer completes an action | Impossible in the Care app | QM-GOV-03 |

- **Root cause:** Navigation grew by appending each feature to the nearest module. It is not designed from the jobs the personas do: monitor, respond to events, prepare for inspection, run the audit programme, report to the board. There is no module sub-navigation and no route manifest (QM-UX-01).
- **Why it matters:**
  - Discoverability decides adoption. An RM who cannot find audits or the notification queue reverts to paper.
  - The structure tells the evaluator that CQC is an afterthought bolted onto incidents.
  - Misleading names ("CQC settings") send users to the wrong page during a live inspection.
- **Enterprise fix:**
  - Split into two rail modules: **Safety** (Incidents, Safeguarding, Complaints & compliments, On-call log) and **Quality & Governance**.
  - Give Quality & Governance a `/governance` landing page (the QM-JRN-02 inbox plus readiness), with tabbed sub-navigation in this order:
    1. Overview
    2. Action plan
    3. Audits (Programme · Due · Templates · Reports)
    4. CQC (Readiness · Evidence · Mock inspections · Notifications · Reports · Inspection prep)
    5. Risks
    6. Learning
    7. Settings (Mock scoring · Audit settings · Notification settings · Inspector access)
  - Move every "My …" list into one top-level "My work" entry (QM-JRN-02).
  - Rename "CQC settings" to "Mock inspection scoring". Merge "Ready-made inspections" into a "Start from template" step of Mock inspections.
  - Drive all of this from the route manifest proposed in QM-UX-01. Add a usability acceptance test: each scenario's primary step is reachable in 2 clicks or fewer from the module landing page.
- **Acceptance criteria:**
  - [ ] Each of the seven scenarios' entry steps is reachable in 2 clicks or fewer from `/governance` or Safety (Playwright journey test per scenario).
  - [ ] No nav label names a different feature from the page it opens (label/title parity test against `router.tsx` titles).
  - [ ] Every personal worklist is reached from one "My work" entry.
- **Related:** QM-UX-01, QM-AUD-22, QM-UX-28, QM-EVD-07, QM-JRN-01, QM-JRN-02
- **Verified:** code-read (counts from `Sidebar.tsx:673-812`; clicks inferred from page links)

### QM-JRN-04 — Put the "notifications and referrals" decision into the incident review step and block closure until it is made
- **Severity:** High
- **Capability:** workflow / regulatory
- **Where:** `careflow-admin/src/features/incidents/components/IncidentReviewSection.tsx:49-51` (field hidden, comment "to be replaced by a 'Notifications & referrals' section (CQC, local authority, RIDDOR, ICO, police, duty of candour)"), `careflow-admin/src/features/incidents/pages/IncidentDetailPage.tsx:333-347` (tabs), `:768-799` (CQC panel inside the "Records" tab, after attachments, care records and related incidents), `:791-797` (type preselected only for DEATH and SAFEGUARDING); `careflow-admin/src/features/incidents/components/IncidentNextStepBar.tsx:261-380` (next step considers mandatory actions, external bodies and candour, never CQC); `careflow-api/src/incidents/incidents.service.ts` (no reference to `cqcNotification` or `suggestionsForIncident`: grep finds none); `careflow-api/src/cqc-notifications/cqc-notification-links.util.ts:73-113` (rules that already know the answer)
- **Current behaviour:**
  - At 22:00 a carer reports a fall with a head injury, taken to A&E. Next morning the manager picks it up and works the Review tab: immediate risk, medical attention, escalation. The "External notification required?" question is commented out (`IncidentReviewSection.tsx:49-51`).
  - The backend rules already conclude "SERIOUS_INJURY — Taken to A&E" (`links.util.ts:104`). That conclusion is shown only in a separate module's "Possible notifications" tab.
  - On the incident itself, the CQC panel is the fourth block of the "Records" tab. It shows generic text and no suggestion for this case (`IncidentDetailPage.tsx:785-799`).
  - The Next-step bar walks the manager through review → investigate → actions → outcome → close without mentioning CQC (`IncidentNextStepBar.tsx:261-380`).
  - The API lets the incident close with a notifiable suggestion undecided, because the incidents service never consults the CQC module.
- **Root cause:** Regulatory decisions about an event are modelled in the CQC module as a detached, read-time suggestion. They are not a step of the incident workflow state machine. The planned "Notifications & referrals" section was deferred, and the hidden field was left as the placeholder.
- **Why it matters:**
  - The decision point the law cares about ("is this notifiable, and did we notify without delay?") is not where the manager works.
  - Incidents close with no recorded CQC decision. An inspector sampling the incident log finds serious injuries with no notification and no reasoning. Failing to notify is an offence under the 2009 Regulations.
  - The same gap applies to RIDDOR, LA safeguarding, police, ICO and duty of candour decisions.
- **Enterprise fix:**
  - **Review step.** Add a "Notifications & referrals" step to the incident workflow, required before Investigate or Close. For each regulator and agency (CQC by type, LA safeguarding, RIDDOR, police, ICO, commissioner, candour), the step:
    - shows the rule engine's suggestion and reason (QM-NOT-09), and the clock (QM-NOT-01 obligation);
    - takes a decision: Notify (opens a prefilled draft in place, in a side sheet), Already notified (with a reference), or Not required (with a structured reason and second approval where QM-NOT-11 requires it).
  - **Storage.** Persist the decisions as obligation decisions, not as an incident boolean.
  - **Next-step bar.** Add "CQC decision outstanding" and "Notification not yet submitted" to `IncidentNextStepBar` blocking states.
  - **Server.** Enforce in `incidents.service` close and outcome transitions that no OPEN obligation remains, or require an audited override reason.
  - Move the CQC panel to the top of the incident page as a status strip.
- **Acceptance criteria:**
  - [ ] An incident with `takenToAe=true` shows "CQC: serious injury suggested — decision required" in the Review step, with a countdown.
  - [ ] The incident cannot move to Closed while any notification obligation is OPEN, unless an override with a reason is logged (API test).
  - [ ] Choosing "Notify" opens a draft prefilled from the incident without leaving the incident page.
  - [ ] Every decision (notify, already notified, not required) is visible on the incident timeline and in the CQC module.
- **Related:** QM-NOT-01, QM-NOT-06, QM-NOT-09, QM-NOT-11, QM-NOT-25, QM-JRN-06
- **Verified:** code-read + traced through call path
- **Lead check:** Confirmed in code: `careflow-admin/src/features/incidents/components/IncidentReviewSection.tsx:49-51` has the "External notification required?" question commented out ("Hidden for now").

### QM-JRN-05 — Route out-of-hours serious events to the on-call manager and start the statutory clock immediately
- **Severity:** High
- **Capability:** workflow / regulatory
- **Where:** `careflow-api/src/incidents/incidents.service.ts:951-955` (Care app report → `notifyManagersOfNewIncident`), `:5508-5550` (`notifiableManagerIds` / `managerUserIds`: every user holding role names Admin, Manager, Care Coordinator or Super Admin), `:5592-5630` (in-app notification only); `careflow-api/src/notifications/notifications.service.ts:111-160` (`notifyUsers` writes in-app rows; no push or email for office users); `careflow-api/prisma/schema.prisma:16566-16580` (`OnCallShift{employeeId, locationId, tier, startsAt, endsAt}`), `:16616-16640` (`OnCallCall`: no `incidentId`); `careflow-api/src/on-call/on-call.service.ts` (not referenced outside the on-call module: grep for `OnCallService` finds no consumers)
- **Current behaviour:**
  - A carer reports a fall with head injury at 22:00 from the Care app. The service sends an in-app bell notification to every Admin, Manager, Care Coordinator and Super Admin in scope (`:5537-5550`). Nobody gets a push, SMS, email or call.
  - The organisation maintains an on-call rota (`OnCallShift`, with tiers and branches) and an on-call call log. The incident flow never reads the rota, so the person actually on call tonight is not singled out.
  - If the on-call person is a senior carer with no office role, they get nothing at all.
  - Calls logged in the on-call log cannot be linked to the incident they lead to (`OnCallCall` has no `incidentId`).
  - No notifiability clock starts until someone opens a draft the next day (QM-NOT-01).
- **Root cause:** Incident alerting is hard-coded to role names and the in-app channel. On-call was built as a stand-alone log and rota, not as a routing service other modules can ask "who is responsible for branch X now?".
- **Why it matters:**
  - "Without delay" notifications, safeguarding protection steps and family contact all depend on someone senior knowing tonight.
  - In domiciliary care, most serious events happen out of office hours. Today the RM learns about the head injury at 09:00 from a bell icon, and the on-call manager, who could have acted, was never told.
  - Inspectors ask "what happens out of hours?" (Safe, Well-led).
- **Enterprise fix:**
  - **Routing.** Add an `OnCallRoutingService.responsibleFor(locationId, at)`, resolving the current shift by tier and falling back to the branch registered manager, then the regional lead.
  - **Escalation policy.** Add an `EscalationPolicy` per incident severity, category and notification suggestion: channel set (push to the on-call person's Care app or office app via FCM, SMS through `message-delivery`, email), acknowledgement required within N minutes, and escalation to the next tier if unacknowledged. Record each step as an `EscalationEvent`, which is auditable.
  - **Links.** Add `incidentId` (and `safeguardingCaseId`) to `OnCallCall`, and a "raise incident from this call" action that prefills.
  - Start the obligation clock at report time (QM-NOT-01).
  - **Configuration.** Register message kinds for each step, configurable in message-delivery settings.
- **Acceptance criteria:**
  - [ ] A HIGH or CRITICAL incident, or one with a CQC suggestion, reported out of hours sends a push and SMS to the on-call person for that branch within one minute. Their acknowledgement is recorded.
  - [ ] An unacknowledged alert escalates to the next tier after the configured interval.
  - [ ] An on-call call can be linked to, or converted into, an incident, and both records show the link.
  - [ ] With no on-call shift covering the time, routing falls back to the branch registered manager (QM-JRN-12).
- **Related:** QM-NOT-01, QM-GOV-05, QM-JRN-12, QM-JRN-06; out of scope: on-call module
- **Verified:** code-read + traced through call path (Care app create → notify)

### QM-JRN-06 — Link incident, safeguarding case, complaint, on-call call and CQC notification as one event chain with a shared timeline
- **Severity:** High
- **Capability:** data integrity / workflow
- **Where:** `careflow-api/prisma/schema.prisma:16902-16960` (`SafeguardingCase`: no `incidentId` or `feedbackId`), `:16133-16180` (`FeedbackRecord`: no `incidentId` or `safeguardingCaseId`), `:16616-16640` (`OnCallCall`: no links), `:18326-18447` (`CqcNotification`: `incidentId` **or** `safeguardingCaseId`); `careflow-api/src/safeguarding/safeguarding.service.ts:382-386` (no incidents dependency); `careflow-admin/src/features/incidents/pages/IncidentDetailPage.tsx:278-281,816-819` (safeguarding concern shown as a flag only, with no "raise safeguarding case" action)
- **Current behaviour:**
  - The fall with head injury raises a suspicion of neglect. The RM must open Safeguarding → New case and retype the person, branch, date, description and immediate action already on the incident. The case cannot reference the incident.
  - If the family then complains, the complaint is a third unlinked record, and the on-call call that started it is a fourth.
  - The CQC notification links to the incident *or* the case. The incident's ABUSE suggestion and the case's suggestion both appear, so duplicates follow (QM-NOT-10).
  - Each record has its own timeline, actions (where it has any) and lessons-learned text. No view shows "everything that happened about this event".
- **Root cause:** Incidents, safeguarding and complaints were built as parallel modules that share investigation code (`investigation-core.service.ts`) but have no case-relationship model. Cross-schema references were avoided (QM-GOV-22).
- **Why it matters:**
  - Duplicate data entry at the worst possible moment.
  - The records drift apart: different dates, people and descriptions.
  - An inspector or safeguarding adults review asks the RM to "walk me through what happened and what you did". The RM has to assemble four records by hand.
  - Learning cannot be traced from the event to the change.
- **Enterprise fix:**
  - **Model.** Add a `CaseLink` relation (`fromType/fromId`, `toType/toId`, `relation` = RAISED_FROM / RELATED / DUPLICATE_OF, `createdBy`, `createdAt`) across INCIDENT, SAFEGUARDING_CASE, COMPLAINT, ON_CALL_CALL, CQC_NOTIFICATION, ACTION and LESSON. Alternatively, use an `EventCase` aggregate that the records join.
  - **Raise-from actions.** "Raise safeguarding case from this incident", "Log complaint about this incident" and "Raise incident from this call". Each prefills from the source and writes the link in the same transaction.
  - **Event timeline.** A component that merges the events of all linked records, with permission filtering per record (confidential incidents stay hidden).
  - **Notifications.** A notification belongs to the event chain, not to one record, so it settles suggestions across the linked records.
  - **Migration.** Suggest links for existing records (same person, within 72 hours) for human confirmation.
- **Acceptance criteria:**
  - [ ] From an incident, "Raise safeguarding case" creates a case prefilled with the person, branch, date and description, linked to the incident. Both pages show the link.
  - [ ] An abuse notification linked to either record settles the suggestion for both.
  - [ ] The event timeline lists the events of all linked records in time order, hiding records the viewer cannot see.
  - [ ] No retyping is needed to raise a linked record (journey test).
- **Related:** QM-NOT-07, QM-NOT-10, QM-GOV-15, QM-GOV-22, QM-JRN-04, QM-JRN-05, QM-JRN-07
- **Verified:** code-read (schema fields and service dependencies)

### QM-JRN-07 — Model complaint escalation (stages, Ombudsman, deadlines and notifications) and connect complaints to actions and learning
- **Severity:** High
- **Capability:** workflow / regulatory
- **Where:** `careflow-api/prisma/schema.prisma:16081-16089` (`FeedbackStatus` RECEIVED → ACKNOWLEDGED → INVESTIGATING → RESPONDED → CLOSED), `:16123-16130` (`ComplaintOutcome`), `:16133-16180` (`FeedbackRecord`: `acknowledgeDueAt`, `responseDueAt`, `lessonsLearned` text; no stage, escalation or external-referral fields); `careflow-api/src/feedback/feedback.service.ts:60-65` (constructor: Prisma, audit, orgScope, investigations only; no notifications or jobs); `careflow-api/src/feedback/feedback.controller.ts:43-143` (no escalate endpoint); grep for `ombudsman|LGSCO|escalat|stage` in `src/feedback` finds nothing
- **Current behaviour:**
  - A family is unhappy with the first response and wants it looked at again, then goes to the Local Government and Social Care Ombudsman. The record can only go RESPONDED → CLOSED. There is no internal stage 2 review, no "referred to the Ombudsman, CQC, commissioner or ICB" state, no Ombudsman reference or decision, and no reopen-with-reason.
  - The handler (`handlerEmployeeId`) is never notified of the assignment.
  - Nobody is reminded as `acknowledgeDueAt` or `responseDueAt` approaches. The service has no notification dependency and the module has no job.
  - A complaint cannot raise actions (QM-GOV-01). Lessons learned are free text that never reaches CQC evidence (QM-GOV-15, QM-EVD-01).
  - The only place overdue complaints appear is a KPI tile on the module home (`module-insights.tsx` "Overdue complaints").
- **Root cause:** The complaint was modelled as a single-pass case with one response. The escalation path that UK social care complaints actually follow (local resolution → internal review → LGSCO, or PHSO for NHS-funded care) is missing. Owner notifications were never wired.
- **Why it matters:**
  - "Responsive" asks how the provider listens to, investigates and learns from complaints, including those escalated externally.
  - LGSCO decisions are published and inspectors read them.
  - Without stages and Ombudsman tracking, the RM cannot show handling across the full path. Response deadlines lapse silently.
  - Complaint learning never shows up at the next mock inspection or in the evidence pack.
- **Enterprise fix:**
  - **Data.** Add `ComplaintStage` (LOCAL_RESOLUTION, INTERNAL_REVIEW, OMBUDSMAN_LGSCO, OMBUDSMAN_PHSO, OTHER_EXTERNAL) as a history table: `stage`, `openedAt`, `dueAt`, `reviewerUserId`, `outcome`, `externalReference`, `decisionDocument`, `decisionPublishedOn`, `remedyRequired`, `remedyCompletedAt`. Add `FeedbackStatus.ESCALATED` and `REOPENED`.
  - **Configuration.** Configurable timescales per stage, using working days with E&W bank holidays (shared deadline engine, QM-NOT-05).
  - **Notifications.** Notify the handler on assignment, at due-soon and at overdue, then escalate to the branch RM (job plus message kinds).
  - **Actions and learning.** Complaints raise Actions (QM-GOV-01). On closure, write a LessonLearned (QM-GOV-15) and auto-create "Responsive" CQC evidence via the source adapter (QM-EVD-01), with the outcome, the change made and the stage reached.
  - **Reporting.** Complaints by stage, upheld rate, time to respond and Ombudsman referrals, per branch.
- **Acceptance criteria:**
  - [ ] A responded complaint can be escalated to internal review, then to LGSCO, each stage with its own due date, owner and outcome. The full history is shown.
  - [ ] The handler gets an in-app and email notice on assignment and before each due date. Overdue escalates to the RM.
  - [ ] A closed, upheld complaint with lessons recorded produces a CQC evidence item under Responsive, linked back to the complaint.
  - [ ] Reports show the count of complaints at each stage and the Ombudsman decisions per branch and period.
- **Related:** QM-GOV-01, QM-GOV-15, QM-EVD-01, QM-NOT-05, QM-JRN-06
- **Verified:** code-read

### QM-JRN-08 — Make "Inspector access" a working, scoped, time-limited inspector workspace (today it grants nothing and lists placeholder people)
- **Severity:** High
- **Capability:** core / security / regulatory
- **Where:** `careflow-admin/src/components/layout/Sidebar.tsx:692` (Quality › Compliance › "Inspector access" → `/employee/temp-inspector`), `:184-207` (`inspectorOnlyNavItems`: Home + Service Users only), `:1974-1983` (temporary inspector sees only that curated list); `careflow-api/src/temporary-inspectors/temporary-inspectors.service.ts:16` (`TI_PERMISSIONS = ['temporary_inspector.session']`), `:118-128` (session user: that single permission); `careflow-api/src/temporary-inspectors/service-user-options.seed.ts:1-14` ("Placeholder until a real Service User module exists": 12 hard-coded names used as the access scope); `careflow-api/src/temporary-inspectors/temporary-inspectors.controller.ts:18-19`; `careflow-api/src/service-users/service-users.controller.ts:34` (`service_users.read` required); `careflow-api/src/common/guards/permissions.guard.ts:42-58` (no special case for inspectors); `careflow-api/prisma/seed.ts:801,819` (a separate full-user "CQC Inspector" role with evidence and notification read and export)
- **Current behaviour:**
  - On assessment day the RM uses Quality → Inspector access to create a login for the inspector.
  - The "which service users" picker offers 12 hard-coded placeholder names (`service-user-options.seed.ts`), not the organisation's people.
  - The inspector signs in and sees "Home" and "Service Users". Every service-user API call fails the permission guard, because the session holds only `temporary_inspector.session` and no endpoint grants anything to it (grep: the permission is referenced only in the temporary-inspectors module).
  - The inspector cannot reach the evidence library, the evidence pack, policies, audits or notifications.
  - Separately, a standing "CQC Inspector" *role* exists for full user accounts. It has evidence and notification read with no time box (QM-EVD-27), and is not what "Inspector access" creates.
- **Root cause:** Temporary inspector access was scaffolded before the service-user and quality modules existed and never connected to them. Inspector access is two unrelated concepts (temporary login vs. standing role), and neither is modelled as a scoped access grant.
- **Why it matters:**
  - Under the single assessment framework, inspectors increasingly ask for remote, read-only access to records and evidence.
  - The RM finds out *on the day* that the access they created shows nothing. They then either hand over a staff login, a serious confidentiality and audit breach, or print everything.
  - The placeholder names are a visible quality failure in front of the regulator.
- **Enterprise fix:**
  - **Grants.** Replace both concepts with an `ExternalAccessGrant` (as proposed in QM-EVD-27): grantee (temporary credential or user), body (CQC, LA, commissioner), `locationIds`, `serviceUserIds` (real FKs, picked from the service-user module) or "all in branch", `capabilities` (evidence.read, evidence_pack.read, policies.read, care_records.read_selected, audits.read, notifications.read), `validFrom/validTo`, `purpose`, `approvedBy`. Credentials go out via a magic link with MFA, revocable.
  - **Enforcement.** Resolve grant capabilities into request permissions and scope in `OrgScopeService`. Every view and download is audit-logged with the grant ID (QM-GOV-20).
  - **Workspace.** A curated inspector workspace: the evidence library filtered to the grant, the published evidence pack (QM-EVD-10), policies, selected care records, and a "request more information" channel back to the RM.
  - **Clean-up.** Remove the placeholder seed and the Workforce-hosted page. Host the feature under Governance → Inspection prep (QM-JRN-09).
- **Acceptance criteria:**
  - [ ] A grant for one branch and named real service users lets the inspector open exactly those records and that branch's evidence and pack. Everything else returns 403 (API tests).
  - [ ] The service-user picker lists real service users from the grant's branch. No placeholder data remains in the codebase.
  - [ ] Access expires automatically at `validTo` and can be revoked instantly. All access is in the audit log with the grant ID.
  - [ ] The RM can see what the inspector viewed and downloaded.
- **Related:** QM-EVD-08, QM-EVD-27, QM-GOV-20, QM-JRN-09; SEC and DPC lenses
- **Verified:** code-read + traced through call path (login session → guard → service-users controller)
- **Lead check:** See QM-INT-10: placeholder list confirmed in code; names confirmed fictitious by the team.

### QM-JRN-09 — Add an inspection preparation workspace for announced assessments
- **Severity:** High
- **Capability:** workflow / regulatory
- **Where:** `careflow-api/prisma/schema.prisma:7918-7944` (only `cqcRating` / `cqcRatingStatus` on the branch; no planned-inspection record); `careflow-admin/src/features/cqc-mock-inspection/components/StartInspectionDialog.tsx` (a mock inspection knows nothing of an upcoming real one); `careflow-api/src/cqc-evidence-pack/cqc-evidence-pack.controller.ts:17-44` (ad hoc pack per request); `careflow-admin/src/components/layout/Sidebar.tsx:692` (inspector logins under Compliance); no staff-briefing feature in quality (policy acknowledgement exists: `NotificationType.POLICY_ACKNOWLEDGEMENT_DUE`, `schema.prisma:7665`)
- **Current behaviour:** With 2 weeks' notice, the RM's preparation is spread across separate tools, none of which knows the date or tracks progress:
  1. Start a mock inspection.
  2. Look at evidence gaps on the CQC dashboard.
  3. Raise actions in the mock.
  4. Build an evidence pack on the day.
  5. Create an inspector login (which does not work, QM-JRN-08).
  6. Brief staff outside the system.
  7. Assemble PIR-type figures by hand (QM-JRN-10).

  Nothing records "CQC assessment for branch X, on-site 18 Dec". There is no countdown, preparation checklist, owners or progress, and no "these gaps must close before the date" view. Staff cannot be sent a briefing to read and acknowledge. The NI cannot see readiness across the branches facing assessment.
- **Root cause:** The module models assessment activities (mock, evidence, pack) but not the assessment *event* that gives them a deadline and purpose. GOV-13's register records outcomes after the event, not the preparation before it.
- **Why it matters:**
  - Preparation for an announced assessment is the highest-stakes fortnight in an RM's year, and the moment buyers judge an assurance product on.
  - Without a plan, gaps found by the mock are not closed in time, staff are unprepared for conversations with inspectors, and the RM works from a personal spreadsheet. A competitor's "readiness campaign" wins the deal.
- **Enterprise fix:**
  - **Data.** `InspectionPreparation{id, locationId, externalInspectionId (QM-GOV-13, status SCHEDULED), announcedOn, onSiteFrom/To, type (announced/unannounced/remote/focused), keyQuestionsInScope[], leadUserId, status}`, with `PreparationTask` items generated from a configurable checklist template:
    - run a mock inspection within the last N days;
    - close gaps on the in-scope statements;
    - review evidence past review;
    - confirm policies are in date;
    - training and DBS compliance at or above threshold;
    - notifications all submitted;
    - generate and approve the evidence pack;
    - set up inspector access;
    - brief staff;
    - assemble the provider information data set;
    - book rooms and rotas.
    Each task has an owner, a due date relative to the on-site date, a status and links. They are Actions in the unified model (QM-GOV-01).
  - **Live readiness.** Readiness for the in-scope statements, from the readiness model in QM-EVD-06, with "must close before" flags.
  - **Staff briefing.** A briefing document plus "what to expect" content, sent to the selected staff with read-and-acknowledge in the Care app (reusing the policy acknowledgement engine), and an acknowledgement report.
  - **Pack.** Pack generation is pinned to the preparation and approved by the RM before release to the inspector grant (QM-EVD-10, QM-JRN-08).
  - **Portfolio view.** An NI view of all preparations with readiness.
- **Acceptance criteria:**
  - [ ] Recording an announced assessment creates a preparation with dated tasks from the template, and a countdown on the branch's governance landing page.
  - [ ] Readiness for the in-scope key questions updates live as gaps close.
  - [ ] A staff briefing can be sent to chosen staff, acknowledged in the Care app, and reported.
  - [ ] The approved pack and the inspector access grant are attached to the preparation, and the whole record is retained after the inspection.
- **Related:** QM-GOV-13, QM-EVD-06, QM-EVD-10, QM-SCO-16, QM-JRN-08, QM-JRN-10
- **Verified:** code-read (schema has no planned-inspection entity; grep for "inspection prep", "briefing" and "readiness campaign" finds nothing in quality)

### QM-JRN-10 — Generate the provider information data set (PIR-type return) from live records
- **Severity:** Medium
- **Capability:** insight / regulatory
- **Where:** grep for `Provider Information Return|PIR` in `careflow-api/src` and `careflow-admin/src` finds only help links in settings (`careflow-admin/src/features/settings/components/EthnicitiesSourceInfo.tsx:42-45`, `FundingTypesSourceInfo.tsx:58-61`); `careflow-api/src/cqc-evidence-pack/cqc-evidence-pack-context.service.ts:402-470` (12-month "key data" counts exist, inside the pack only)
- **Current behaviour:**
  - CQC asks providers for information before or around assessment: the PIR for adult social care, or its successor provider-information request. That is inferred; the current CQC collection format should be confirmed at build time.
  - It asks for counts and narratives across the service:
    - people supported, by funding, and equality data;
    - staff numbers, turnover, vacancies and agency use;
    - training and supervision completion;
    - DoLS applications and authorisations;
    - complaints and compliments;
    - notifications sent;
    - incidents, falls, pressure ulcers and medication errors;
    - safeguarding referrals;
    - plus "what you do well / plan to improve" text per key question.
  - CareFlow holds almost all of this data. The only aggregation is the evidence pack's key-data counts, which are a fixed subset buried in the ZIP.
  - The RM compiles the return by hand from many reports. No saved copy of what was submitted is kept.
- **Root cause:** Reporting is per module. There is no regulator-return concept: a versioned question set mapped to metrics, with narrative fields and a frozen, submitted copy.
- **Why it matters:**
  - The return is time-limited, and its figures must agree with what inspectors later see in records. Inconsistencies damage credibility in Well-led.
  - Hand compilation costs days per branch and is error-prone.
  - An enterprise group needs it per location and consolidated.
- **Enterprise fix:**
  - **Model.** `RegulatorReturnTemplate` (versioned, per regulator, built on the regulator-agnostic layer QM-GOV-11), whose questions are metric-backed (a query key into the governance metrics layer, QM-EVD-07 / QM-GOV-16) or narrative. `RegulatorReturn{locationId, templateVersion, period, status DRAFT/APPROVED/SUBMITTED, answers, submittedSnapshot, hash}`.
  - **Prefill.** Metrics are computed for the period, with drill-down to source records. Narratives are prefilled from the latest mock inspection strengths and concerns, with edits tracked.
  - **Approval and export.** RM approval, then export in a portal-friendly layout (PDF, Word or CSV). The frozen copy is retained.
  - Link the return to the inspection preparation (QM-JRN-09).
- **Acceptance criteria:**
  - [ ] For a chosen branch and period, the system produces every metric-backed answer with a link to the records behind it.
  - [ ] Figures equal the corresponding module reports for the same period and scope (reconciliation test).
  - [ ] The approved return is frozen with a hash and can be exported.
- **Related:** QM-GOV-11, QM-GOV-16, QM-EVD-07, QM-JRN-09
- **Verified:** code-read (absence by grep); the current CQC information-request format is inferred and must be confirmed against CQC guidance at build time

### QM-JRN-11 — Let a regional or quality lead roll out an audit programme to many branches in one step, with branch-level accountability
- **Severity:** High
- **Capability:** workflow / configuration
- **Where:** `careflow-api/prisma/schema.prisma:18143-18160` (`QualityAuditSchedule.locationId String?`: one branch, or null = one audit for the whole organisation), `careflow-api/src/quality-audits/dto/quality-audits.dto.ts:503-548` (`CreateAuditScheduleDto`: single `locationId`; `accountableUserId` "defaults to you"), `careflow-api/src/quality-audits/quality-audit-schedules.service.ts:284-305` (`accountableUserId = dto.accountableUserId ?? user.id`; one schedule per template × location), `careflow-api/src/quality-audits/quality-audits.service.ts:222-223` ("My audits" = accountable only)
- **Current behaviour:**
  - The regional quality lead wants the quarterly IPC audit (and the medicines audit, once a template exists, QM-AUD-01) run in all 8 branches.
  - Choices today:
    - (a) One schedule with no branch, which produces *one* organisation-wide audit per quarter rather than one per branch.
    - (b) Eight schedules created one by one.
  - Each of the eight schedules defaults its accountable person to the creator (`:298`). The regional lead becomes accountable for all 8 branches' audits and sees all of them in "My audits". The 8 branch RMs see none, unless the lead remembered to change the accountable person on each schedule.
  - Changing the frequency or window later means editing 8 schedules.
  - Programme-level adherence ("IPC Q4: 6 of 8 done, 2 late") is nowhere. The reports page aggregates by template and branch only after the fact (QM-AUD-21).
- **Root cause:** The schedule is the only planning object, and it is per branch. There is no "audit programme" above it. Accountability defaults to the actor, not to the branch's responsible person, because responsibility is not modelled (registered managers are free text, `schema.prisma:7939`).
- **Why it matters:**
  - Enterprise groups run audit *programmes* centrally. Eight-fold manual setup is error-prone (missed branches, inconsistent windows).
  - The wrong default puts accountability on someone who cannot do the work, while the branch managers who should never see their audits. Audits then go MISSED, which is exactly what inspectors and boards look at (QM-AUD-08).
- **Enterprise fix:**
  - **Model.** Add `AuditProgramme{id, templateId (version-pinned, QM-AUD-05), scope (location set | region | all branches of type), frequency, window, firstDueDate, ownerUserId (programme owner), status}`. It materialises one `QualityAuditSchedule` per branch in scope, keeps them in sync on edit, and adds or removes branches when a branch joins or leaves the region or type (QM-GOV-10).
  - **Accountability.** Default each branch schedule's accountable person to that branch's registered manager from `RegisteredPerson` (QM-NOT-03), falling back to the deputy (QM-JRN-12). Never default to the creator for multi-branch roll-outs.
  - **Programme view.** Completion per branch, late and missed, scores, and a "nudge" action that sends a reminder (QM-AUD-11).
- **Acceptance criteria:**
  - [ ] Creating one programme for 8 branches creates 8 schedules, each accountable to its branch registered manager.
  - [ ] Editing the programme frequency updates all 8 schedules in one transaction, with one audit entry.
  - [ ] The programme view shows per-branch status for the current cycle and lets the owner send a reminder to the late branches.
  - [ ] Adding a branch to the region adds a schedule to every programme scoped to that region.
- **Related:** QM-AUD-01, QM-AUD-05, QM-AUD-08, QM-AUD-11, QM-AUD-12, QM-AUD-21, QM-AUD-31, QM-GOV-10, QM-NOT-03
- **Verified:** code-read + traced through call path

### QM-JRN-12 — Model cover, delegation and handover of a person's quality responsibilities
- **Severity:** High
- **Capability:** governance / workflow
- **Where:** personal ownership fields with no delegation or bulk reassign:
  - `QualityAuditSchedule.accountableUserId` (`careflow-api/prisma/schema.prisma:18143`); QualityAudit auditor and accountable (`quality-audits.service.ts:222-223`);
  - `CqcMockInspection` owner and lead reviewer, `CqcMockInspectionAction.ownerId` (`schema.prisma:18060`);
  - `SafeguardingCase.leadUserId` / `handlerEmployeeId` (`:16902`); `FeedbackRecord.handlerEmployeeId` (`:16133`);
  - incident manager assignment (`careflow-api/src/incidents/incidents.service.ts`).

  Also: `registeredManagers String[]` (`schema.prisma:7939`); grep for `delegat|deputy|acting|cover` in `careflow-api/src` finds no delegation concept (only "deputyships" as a legal authority, `dashboard/home-signals.service.ts:259`); `careflow-api/src/notifications/notifications.service.ts:139-146` (notifications go to the named user only).
- **Current behaviour:**
  - The RM goes on 3 weeks' leave. They are accountable for audit schedules, own mock actions, lead safeguarding cases, handle complaints, and are the one who normally decides notifications.
  - None of this can be delegated for a period. Each record must be reassigned one by one, where the field is editable at all.
  - Notifications, and the personal "My …" lists, keep going to the absent person.
  - The deputy has no "acting for" view and cannot see what is waiting. If their role is "Senior Carer/Nurse", they hold no quality permissions at all (`careflow-api/prisma/seed.ts:796-819`).
  - When the RM returns, nothing shows what changed while they were away.
  - When a manager leaves for good, the same applies with no bulk handover. GOV-06 covers only flagging leaver-assigned actions.
  - The system does not know who the registered manager is, because the field is free text. So it cannot even suggest the deputy, or raise the Reg 14 absence notification (QM-NOT-03).
- **Root cause:** Responsibility is stored as personal foreign keys scattered across records. No responsibility model exists (role holder per branch, with periods), and no delegation entity redirects work for a time window.
- **Why it matters:**
  - Manager absence is when governance fails, and inspectors probe it ("who covers when you're away? show me"). Statutory notifications must still go "without delay". Audits go missed and safeguarding cases stall.
  - Enterprise buyers with 60 branches face manager turnover monthly. Reassigning hundreds of records by hand is not viable.
- **Enterprise fix:**
  - **Responsibility.** Add `BranchResponsibility{locationId, role (REGISTERED_MANAGER, DEPUTY, QUALITY_LEAD, REGIONAL_LEAD, NOMINATED_INDIVIDUAL), userId, from, to}`. This subsumes `registeredManagers` strings (migration) and feeds QM-NOT-03.
  - **Delegation.** `Delegation{delegatorUserId, delegateUserId, scope (all, or kinds: notifications, audits, actions, safeguarding, complaints; and locations), from, to, reason, createdBy}`.
  - **Work routing.** The QM-JRN-02 work-item service resolves "responsible" through active delegations. Notifications go to the delegate, with "acting for X". The delegator gets a return-from-leave summary.
  - **Temporary permissions.** A delegation can grant the delegate the delegator's quality permissions for the period, audited and auto-expiring.
  - **Bulk handover.** A wizard for permanent transfer: list every open record owned by user A by kind, choose a new owner per kind or per branch, and apply in one transaction with an audit event per record.
  - **HR link.** Leave booked for a person holding REGISTERED_MANAGER for 28 days or more suggests a delegation and raises the Reg 14 obligation (QM-NOT-03).
- **Acceptance criteria:**
  - [ ] An RM can delegate all quality work for a branch to a deputy for a date range. During it, the deputy's work list and notifications include the RM's items, labelled "acting for".
  - [ ] The delegate gains, and then automatically loses, the delegated permissions at the window boundaries, and both are audit-logged.
  - [ ] A bulk handover moves every open audit schedule, action, safeguarding case and complaint owned by a leaver in one operation, and reports per kind.
  - [ ] The branch's registered manager is a user relation, and every escalation in the module resolves through it.
- **Related:** QM-NOT-03, QM-GOV-06, QM-GOV-08, QM-JRN-02, QM-JRN-05, QM-JRN-11
- **Verified:** code-read (schema ownership fields, grep for delegation)

### QM-JRN-13 — Onboard new managers and new branches to quality through the setup checklist and a first-30-days plan
- **Severity:** Medium
- **Capability:** configuration / UX
- **Where:** `careflow-api/src/setup-checklist/setup-checklist.service.ts:270-940` (groups: service users, cards, locations, payroll, invoices, scheduling, incidents `:603`, surveys `:650`, office salaries, employee compliance, carer app, reviews `:892`, roles and users `:935`; no governance or CQC group); `careflow-api/prisma/schema.prisma:7918-7944` (branch `cqcLocationId`, `registeredManagers`, `nominatedIndividual`: optional and unchecked)
- **Current behaviour:**
  - The setup checklist guides a new organisation or branch through 15 groups. None covers quality:
    - is the branch's CQC location ID set?
    - is a registered manager linked?
    - are core audit programmes scheduled?
    - is evidence being captured for each key question?
    - are mock-scoring settings reviewed?
    - who prepares and approves notifications?
    - are inspector access arrangements in place?
  - A newly appointed RM gets no orientation: no list of what they inherited (open actions, overdue audits, notifications in draft, last mock rating, open safeguarding cases), and no first-30-days plan.
  - The empty-state screens do not point to a sensible first step either (the audit dashboard offers only "Schedule audit" and "Conduct audit", QM-UX-01).
- **Root cause:** The setup checklist was extended per operational module, and governance shipped without its checks. "Taking over a service" is not modelled as a journey.
- **Why it matters:**
  - A new branch runs for months with no audit programme and no CQC location ID on notifications (QM-NOT-13), and nobody notices until inspection.
  - A new RM inherits invisible risk. Inspectors routinely ask a new manager what they found and what they changed.
- **Enterprise fix:**
  - **Checklist.** Add a "Quality & governance" group with checks computed from data: CQC location ID set per branch; registered manager linked (`BranchResponsibility`, QM-JRN-12); at least the mandatory audit programmes active (configurable list); each key question has current evidence; notification approver configured; mock inspection in the last 6 months; inspector access policy set. Each check deep-links to the fixing page.
  - **Inheritance.** When a `BranchResponsibility(REGISTERED_MANAGER)` starts, generate a "New manager handover" pack: the inherited open items by kind (from QM-JRN-02), the latest mock and audit results, open safeguarding and complaints, and a recommended 30-day task list (review the open actions, run a baseline mock, meet the deputy), with tasks as Actions.
- **Acceptance criteria:**
  - [ ] The setup checklist shows a Quality & governance group whose items turn green only when the data condition holds.
  - [ ] Starting a new RM assignment generates the inheritance summary and the 30-day task list, assigned to them.
  - [ ] A branch with no CQC location ID is flagged in the checklist and on the governance landing page.
- **Related:** QM-NOT-13, QM-JRN-02, QM-JRN-12, QM-UX-01
- **Verified:** code-read (checklist group keys enumerated)

### QM-JRN-14 — Make action assignment honest: require due dates by policy and warn when the assignee cannot receive the action
- **Severity:** Medium
- **Capability:** workflow / UX
- **Where:** `careflow-admin/src/features/cqc-mock-inspection/help.tsx:162-168` ("Leave it empty if it is not decided yet"; due date "Leave it empty if there is no deadline"), `careflow-admin/src/features/cqc-mock-inspection/components/ActionsSection.tsx:69-117,180-192` (optional assignees and due date), `careflow-admin/src/features/quality-audits/components/AuditActionDialog.tsx:39-72,119-124` (assign to any employee; no channel check), `careflow-api/src/cqc-mock-inspection/cqc-mock-actions-my.controller.ts:41-47` (only office logins can see), `careflow-api/src/cqc-dashboard/cqc-dashboard.service.ts:159-163` (overdue counts only actions with a due date)
- **Current behaviour:**
  - The help text tells managers to leave the due date empty "if there is no deadline", and assignees empty "if not decided". Actions without a due date never become overdue, so they never reach the dashboard's attention list.
  - The manager can assign a mock or audit action to a carer who has no office login. The UI does not warn that this person cannot see the action anywhere: there is no Care app surface (QM-GOV-03), and "My CQC actions" rejects non-office accounts.
  - The manager believes the action is with the carer. The carer never learns of it.
- **Root cause:** Assignment UI and validation are designed around data entry, not delivery. No policy defines what makes an action well-formed (owner, due date, priority), and the assignee picker has no knowledge of delivery channels.
- **Why it matters:**
  - Scenario 7 breaks at the first step, with no feedback.
  - Scenarios 2 and 4 accumulate open-ended actions that inspectors read as "no plan".
  - The default nudges managers toward the weakest practice.
- **Enterprise fix:**
  - **Policy.** Add an `ActionPolicy` per category (with the unified model, QM-GOV-01): due date required (default yes), maximum horizon, owner required, and default due offsets by priority. Enforce it server-side.
  - **Channel awareness.** The assignee picker shows each person's delivery channel (Care app, office, none) using `IdentityService` (QM-GOV-04). Assigning to someone with no channel requires choosing an overseer to relay it, or is blocked by policy.
  - Rewrite the help text to explain why a deadline matters.
  - Dashboards show "open with no due date" as a readiness rule (QM-EVD-06).
- **Acceptance criteria:**
  - [ ] Creating an action without a due date is rejected where the category policy requires one (API test).
  - [ ] The picker marks staff who cannot receive actions. Assigning to them shows a warning naming the reason.
  - [ ] The dashboard shows a count of open actions without a due date or owner.
- **Related:** QM-GOV-01, QM-GOV-03, QM-GOV-04, QM-EVD-06, QM-SCO-17
- **Verified:** code-read

### QM-JRN-15 — Add "what next" guidance at every hand-off in the quality workflows
- **Severity:** Medium
- **Capability:** UX / workflow
- **Where:** `careflow-admin/src/features/incidents/components/IncidentNextStepBar.tsx:162-380` (the one existing pattern), `careflow-admin/src/features/cqc-notifications/pages/CqcNotificationPage.tsx:612-701` (links to the source record only; no next step after SUBMITTED or ACKNOWLEDGED), `careflow-admin/src/features/cqc-mock-inspection/pages/MockInspectionPage.tsx` (no post-completion guidance: grep for "next step", "re-inspect" and "schedule" finds none), `careflow-admin/src/features/quality-audits/pages/AuditPage.tsx` (completion ends the flow)
- **Current behaviour:**
  - Incidents have a "Next step" bar that tells the manager what to do. No quality workflow does.
  - After a notification is marked submitted, the page shows the frozen copy. It does not prompt any of these:
    - record the CQC acknowledgement when it arrives;
    - check the safeguarding referral is made;
    - raise actions;
    - record learning;
    - link to the incident outcome.
  - After a mock inspection is completed, nothing suggests reviewing the action plan, setting a re-inspection date, sharing the result with staff or attaching it to an inspection preparation.
  - After an audit with NOT_MET answers completes, nothing prompts actions (QM-AUD-15), a re-audit or a report to the governance meeting.
  - The user has to know the process.
- **Root cause:** Workflow knowledge lives in people's heads and in one module's component. There is no shared "process guidance" service deriving the next steps from record state.
- **Why it matters:**
  - Newer managers, deputies and coordinators, the personas most likely to be covering, miss steps.
  - The improvement loop (event → action → learning → evidence) breaks at each hand-off. That loop is exactly what Well-led assesses.
- **Enterprise fix:**
  - **Shared component.** A `NextStepsService` (server) returning, for any quality record, the outstanding steps with their reason and a deep link, derived from state rules versioned with the workflow. A `NextStepBar` component is shared by incidents, notifications, mock inspections, audits, complaints and safeguarding, replacing the incident-only component.
  - Steps that cross records, such as "the linked safeguarding case still has its LA decision pending", come from the event chain (QM-JRN-06).
  - Outstanding steps feed the work inbox (QM-JRN-02).
- **Acceptance criteria:**
  - [ ] A SUBMITTED notification shows its outstanding steps: acknowledgement, linked safeguarding decision, actions or learning on the source record.
  - [ ] A completed mock inspection with open actions shows "Set a re-inspection date" and "Review the action plan", with links.
  - [ ] The same component renders on incidents, notifications, mocks, audits, complaints and safeguarding (component test per page).
- **Related:** QM-AUD-15, QM-SCO-17, QM-NOT-19, QM-JRN-02, QM-JRN-06
- **Verified:** code-read

### QM-JRN-16 — Notify safeguarding leads and handlers, and give local authority referral decisions a clock
- **Severity:** Medium
- **Capability:** workflow
- **Where:** `careflow-api/src/safeguarding/safeguarding.service.ts:382-386` (constructor: Prisma, audit, orgScope; no notifications), `:67-116` (checklist and alerts computed on read), `:604-610` (summary counts laPending and cqcPending), `careflow-api/prisma/schema.prisma:16902-16930` (`leadUserId`, `handlerEmployeeId`, `laReferral`, `laReferredAt`, `reviewDate`: no due date for the LA decision), `careflow-admin/src/features/home/module-insights.tsx:749-750` (pending counts shown as a tile hint)
- **Current behaviour:**
  - After the fall, the RM raises a safeguarding case and names a lead. The lead is not notified. Nobody is reminded that the local authority referral decision is pending, or that the case's `reviewDate` has passed.
  - The pending counts appear only as a hint under "Open safeguarding cases" on the module home.
  - When a deputy covers, they cannot tell which cases are waiting on them.
- **Root cause:** Safeguarding was built with read-time alerts and no notification or job integration, the same pattern the quality modules followed (QM-GOV-05).
- **Why it matters:**
  - Local authorities expect concerns to be referred promptly, under local multi-agency procedures, often the same working day. That is inferred from typical local safeguarding adults board procedures, which vary by area.
  - A pending decision nobody is reminded about is a Safe and Well-led finding, and a risk to the person.
- **Enterprise fix:**
  - **Notifications.** Notify the lead and handler on assignment. Add a configurable LA-decision deadline per organisation (default same working day) and a review-date reminder, through the shared reminder job and escalation tiers (QM-GOV-05).
  - **Work items.** Safeguarding decisions feed the work inbox (QM-JRN-02) and follow delegation (QM-JRN-12).
  - Register the message kinds in `message-kinds.ts`.
- **Acceptance criteria:**
  - [ ] Assigning a lead sends an in-app notice and an email.
  - [ ] An LA decision still pending past the configured deadline notifies the lead and escalates to the RM.
  - [ ] Cases past their review date appear in the RM's work inbox.
- **Related:** QM-GOV-05, QM-NOT-19, QM-JRN-02, QM-JRN-06, QM-JRN-12
- **Verified:** code-read (the deadline expectation is inferred; local procedures vary)

---

## Additions to existing items

- **QM-GOV-03** — The carer journey (scenario 7) fails at every step:
  - Find: no Care app endpoint.
  - Complete: impossible.
  - Proof: no attachments.
  - Validate: QM-GOV-02.

  New evidence: incident actions are missing from the Care app too. `employee-app-incidents.controller.ts:29-44` offers only catalog, create and attachments, so the gap is platform-wide, not quality-only. The platform `NotificationType` enum (`schema.prisma:7665`) and `NotificationModule` enum (`:7706`) contain no quality, governance or CQC values at all. Wiring notifications therefore needs an enum and preference migration, not just sender calls.
- **QM-GOV-02** — Validation also has no surface. No page lists "completed, awaiting my check" for the overseer (QM-JRN-02), so even with the state machine, the manager will not find the items to validate.
- **QM-GOV-16** — Severity challenge: **Medium → High.** For the regional lead persona (scenario 5), the CQC dashboard takes a single `locationId`, and audits, compliance and incidents each have their own page. A weekly review of 8 branches means roughly 40 page loads with re-filtering. This blocks a core enterprise journey, which meets the High definition.
- **QM-UX-28** — Severity challenge: **Low → Medium.** From the journey view, the scattered "My …" lists and the missing badges mean staff and managers miss assigned work (scenario 7), not polish. Subsume into QM-JRN-02.
- **QM-UX-01 / QM-AUD-22** — Wider scope: the same "planned but actually built" defect appears on the Quality module home and in Home insights (`module-insights.tsx:746-752`), not only the sidebar. Logged separately as QM-JRN-01 because it needs a dashboard-side fix.
- **QM-NOT-01** — Journey evidence: the incidents service never consults the CQC module, so an incident can be fully closed while its notification suggestion sits undecided (QM-JRN-04). The obligation model must also block incident closure, not only safeguarding closure.
- **QM-NOT-06** — Wider scope: the fix lists blocking *safeguarding* closure with an open obligation. Incident closure needs the same rule (`IncidentNextStepBar.tsx:261-380` has no CQC state; the server close transition has no check).
- **QM-NOT-25** — New evidence: the incident CQC panel is the fourth block of the "Records" tab (`IncidentDetailPage.tsx:768-799`), not part of Review. Moving it into the review step is QM-JRN-04.
- **QM-NOT-11** — Persona impact: the care coordinator, often the person on the rota at night in home care, has `cqc_notifications.read` only (`seed.ts:818`), so cannot even start a draft. A deputy with the "Senior Carer/Nurse" role has no notification permission. The prepare/approve split must give coordinators and deputies `prepare`.
- **QM-NOT-14** — Journey impact: the RM keys the notification into CareFlow, then retypes it into the CQC portal, then copies the reference back. That is triple entry at a time-critical moment. Raise priority within NOT.
- **QM-NOT-03** — The `RegisteredPerson` relation proposed there should be the general `BranchResponsibility` model of QM-JRN-12, covering deputy, quality lead and regional lead. Escalation, audit accountability defaults and delegation all need it, not only Reg 14/15.
- **QM-EVD-01 / QM-GOV-15** — Scenario 2's final step ("evidence of learning shows up at the next mock inspection") and scenario 3's ("evidence for Responsive") both fail completely today. Incident outcome learning and complaint learning never reach `CqcEvidence`, so the next mock's evidence refresh cannot see them. Journey confirmation of both items.
- **QM-EVD-06** — New evidence: the mock-action help text actively tells managers to leave due dates empty (`cqc-mock-inspection/help.tsx:168`), so the "open actions without due date" rule will fire widely. The default needs changing too (QM-JRN-14).
- **QM-EVD-19 / QM-AUD-21** — The scenario 5 "report to the board" step has no output at all: no PDF or Excel from CQC reports or audit reports, and no provider-level consolidation. The NI persona cannot produce a board pack without copying screens.
- **QM-AUD-01** — Scenario 5 is blocked at step one. A quarterly medicines audit cannot be scheduled because the library holds only AUD-001 (IPC). Meanwhile the eMAR menu advertises a planned separate "Monthly medication audits" feature (`Sidebar.tsx:432`), which would fork the audit engine. Build it as library templates.
- **QM-AUD-11** — Beyond automatic reminders, the RM and regional lead have no manual "chase" or "send reminder" action on a late audit or schedule. Add it to the programme view (QM-JRN-11).
- **QM-AUD-31** — Wider scope: the "defaults to you" accountable person on schedules (`quality-audits.dto.ts:541-547`, `quality-audit-schedules.service.ts:298`) means multi-branch set-up by a regional lead fills *their* My audits and empties the branch managers'. Covered structurally by QM-JRN-11.
- **QM-GOV-08 / QM-AUD-18** — Persona gap: the seeded roles are Super Admin, Admin, Manager, Care Coordinator, HR, Staff Allocation, Senior Carer/Nurse, Carer/Domestic and CQC Inspector (`seed.ts:714-727`). There is no Registered Manager, Deputy, Quality Lead, Regional Lead or Nominated Individual role. Senior carers, who commonly do spot-check and medicines audits, have no quality permissions. The granular permission set should ship with persona role templates.
- **QM-GOV-05** — Scenario 6 makes this worse: when the RM is on leave and nobody opens the audit pages, audits are never marked missed. The deputy also gets no reminders, because reminders do not exist and no delegation exists (QM-JRN-12).
- **QM-GOV-13** — The register should carry a SCHEDULED or ANNOUNCED state that opens an inspection preparation (QM-JRN-09). The register alone covers after the event, not before it.
- **QM-SCO-17** — Scenario 2's "shows up at the next mock" also needs incident, complaint and audit actions to carry over into the next mock as context, not only mock actions.

## Out of scope / noticed elsewhere

- `careflow-api/src/notifications/notifications.service.ts:139-146` — a user can switch off in-app delivery for any type, including `INCIDENT_REPORTED`. A registered manager can silence serious-incident alerts with no mandatory floor (notifications module).
- `careflow-api/src/notifications/notifications.service.ts:144-146` — `notifyUsers` throws BadRequest when no recipient has the type enabled. Callers in incidents swallow it (`incidents.service.ts:812-815`), so a serious incident can produce no alert and no error anywhere visible (notifications/incidents).
- `careflow-api/src/incidents/incidents.service.ts:5537-5550` — incident alert recipients are chosen by hard-coded role *names* ('Admin', 'Manager', 'Care Coordinator', 'Super Admin'). Renaming a role or adding a custom one silently stops alerts (incidents).
- `careflow-api/prisma/schema.prisma:16902-16930` — safeguarding records the LA referral as a decision enum plus a reference. There is no referral form, LA contact directory or acknowledgement tracking (safeguarding).
- `careflow-api/prisma/schema.prisma:890` — `RoleTask` has its own recurring templates (`RoleTaskTemplate`), a second recurrence engine alongside audit schedules. Converge on one scheduling service (platform).
- `careflow-api/src/temporary-inspectors/service-user-options.seed.ts:1-14` — the placeholder names look like real people's names, including one marked "PRIVATE". Check they are not copied from a real client list (DPC lens).
