# Quality module: governance, security and integrity review (GOV)

## Area overview

The quality module is spread over six NestJS modules that share the Postgres schema `quality`. They are `cqc-mock-inspection`, `cqc-evidence`, `cqc-evidence-pack`, `cqc-dashboard`, `cqc-notifications` and `quality-audits`. Each has a matching `careflow-admin/src/features/*` folder, and they are routed under `/governance/*` (`careflow-admin/src/router.tsx:378-390`, `:2209-2309`).

- **Deployment model.** There is one company per deployment. No model has `organisationId` or `tenantId` (`careflow-api/prisma/schema.prisma:9` lists the schemas, and a grep finds no tenant column). "Where" is expressed as `OrgScope.locationIds`: `null` means company-wide, and `string[]` means branch-restricted (`careflow-api/src/common/org-scope/org-scope.types.ts:10-25`). Every quality table keys its branch to `lookups.Location` (`schema.prisma:3017`), with no foreign key. The CQC registration (`cqcLocationId`, `cqcRating`, registered managers) is held on a different entity, `scheduling.ScheduleArea` (`schema.prisma:7918-7944`).
- **Access control.** Every controller uses `JwtAuthGuard + PermissionsGuard` with coarse `*.read` / `*.manage` / `cqc_evidence.export` keys. `my-cqc-actions` is the exception: it uses JWT only (`cqc-mock-actions-my.controller.ts:33`). The seeds give `manage` to Admin and Manager, `read` to Care Coordinator, and evidence/notification read (plus evidence export) to the CQC Inspector role (`careflow-api/prisma/seed.ts:796-819`). Each service re-implements branch scope itself: `cqc-mock-inspection.service.ts:403-428`, `quality-audit-scope.ts:11-46`, `cqc-evidence.service.ts:132-175`, `quality-audit-templates.service.ts:165-172` and `cqc-notifications.service.ts:109-112`.
- **Actions.** The module has two private action tables of its own: `CqcMockInspectionAction` (`schema.prisma:18060`) and `QualityAuditAction` (`schema.prisma:18302`). Elsewhere in the platform there are `IncidentAction` (`:14276`), `SurveyAction` (`:15618`, mirrored to a `RoleTask`), `SupervisionAction` (`:2172`), `InitialAssessmentAction` (`:4406`) and the generic `RoleTask` (`identity`, polymorphic through `sourceType`/`sourceId`). Each has its own statuses, priorities, assignee type and UI.
- **Audit logging.** Every write calls `AuditLogsService.logAudit` (`careflow-api/src/audit-logs/audit-logs.service.ts:249`). It is called after the write, outside any transaction, and with `recordId` set to the parent record.
- **Background work.** None of the six modules has a background job (`@Cron` grep: none under `src/cqc-*` or `src/quality-audits`). Audit schedules move forward only when someone opens an audit page, because GET handlers call `sync()` (`quality-audit-schedules.service.ts:62-110`, `quality-audits.service.ts:234,376,474`).
- **Notifications.** No quality module sends any in-app, email or push notification.
- **Files.** Evidence attachments are written to local disk under `uploads/cqc-evidence/...` (`cqc-evidence-upload.util.ts:41-43`).
- **Tests.** All tests are unit specs against hand-built Prisma mocks (for example `cqc-mock-inspection.service.spec.ts:113`). The quality module has no integration harness. Payroll has one (`careflow-api/test/payroll-int/`).

---

### QM-GOV-01 — Replace the fragmented action tables with one enterprise Action model and a polymorphic source link
- **Severity:** High
- **Capability:** core / workflow / data integrity
- **Where:** `careflow-api/prisma/schema.prisma:18060-18106` (CqcMockInspectionAction + Completion), `:18176-18181` (QualityAuditActionStatus OPEN/DONE), `:18302-18324` (QualityAuditAction), `:14256-14313` (IncidentAction / priority / status), `:15618-15650` (SurveyAction), `:2086-2101,2172-2193` (SupervisionAction), `:315-345,4406-4435` (InitialAssessmentAction), RoleTask (`identity`, `sourceType`/`sourceId`). Admin: `careflow-admin/src/features/cqc-mock-inspection/components/ActionsSection.tsx`, `quality-audits/components/AuditActionDialog.tsx`, `incidents/components/IncidentActionsSection.tsx`, `surveys/actions/SurveyActionsPage.tsx`, `service-users/initial-assessment/components/InitialAssessmentActionsPanel.tsx`; nav `careflow-admin/src/components/layout/Sidebar.tsx:218,697,749,792,793`.
- **Current behaviour:** Six improvement-action shapes exist with no common contract:

  | Model | Status values | Priority | Assignee | Due | Delete | Completion evidence |
  |---|---|---|---|---|---|---|
  | CqcMockInspectionAction | OPEN/DONE | none | `ownerId` (User) + `assignedEmployeeIds[]` (Employee) | `dueAt` timestamp | hard delete (`cqc-mock-inspection.service.ts:2068`) | per-staff note; `doneNote` only when nobody assigned |
  | QualityAuditAction | OPEN/DONE | `urgent` boolean | one Employee | `dueAt` date | none (cannot cancel) | none |
  | IncidentAction | NOT_STARTED/IN_PROGRESS/COMPLETED/CANCELLED | LOW/MEDIUM/HIGH | one Employee | `dueDate` | soft (`deletedAt`) | `completionNotes`, `completedRecords` |
  | SurveyAction | String OPEN/IN_PROGRESS/DONE/CANCELLED | none | Role + optional User | `dueOn` date | none | outcome / youSaid / weDid |
  | SupervisionAction | OPEN/DONE/CANCELLED | none | enum CARER/SUPERVISOR/... + free-text name | `dueDate` | cascade | `completedNote` |
  | InitialAssessmentAction | OPEN/IN_PROGRESS/COMPLETED/CANCELLED | LOW..URGENT | User | `dueDate` | cascade | `notes` |

  Complaints (`FeedbackRecord`, `schema.prisma:16133`) and safeguarding (`SafeguardingCase`, `:16902`) have no action table at all. They hold only `lessonsLearned` / `protectionPlan` text.

  Each module has its own "my" inbox: `/my-tasks` (`Sidebar.tsx:218`), `/incidents/my-actions` (`:697`), `/my-cqc-actions` (`:792`) and `/governance/audits/mine` (`router.tsx:2248`). The sidebar still advertises "Action plans & evidence: One action plan for audits, incidents and complaints" as *planned* (`Sidebar.tsx:793`).
- **Root cause:** Each feature modelled "follow-up work" as a child table of its own source record. No platform-level Action aggregate exists. The polymorphic `RoleTask` was only partly adopted, by `SurveyAction` alone.
- **Why it matters:** A registered manager or nominated individual cannot answer "what is open, overdue, or unverified across my service?" from one place. That question is the core of CQC Well-led (governance, management and sustainability) and of Regulation 17 (good governance). An enterprise buyer comparing against Access, where "everything becomes an action" with an owner, overseer, deadline, category and trail (`reference/care-compliance-in-10/README.md:15,182-215`), will mark this as a gap. Reporting, escalation, notifications and the AI suggestions (QM-GOV-18) all have to be rebuilt six times.
- **Enterprise fix:**
  - **Data model** (new schema `governance`):
    - `Action`: id, `reference` (ACT-YYYY-NNNNN from a sequence), title, description, `categoryId` (configurable `ActionCategory` that can map to a regulator domain), `priority` (LOW/MEDIUM/HIGH/CRITICAL), `status` (DRAFT/OPEN/IN_PROGRESS/ON_HOLD/COMPLETED/VALIDATED/CANCELLED; OVERDUE is derived), `locationId` (FK), `regulatoryBreach` bool, `regulationRefs[]`, `frameworkElementIds[]` (FK to the regulator-agnostic framework, QM-GOV-12), `ownerUserId` (accountable), `responsibleAssignees` (join table `ActionAssignee{actionId, employeeId|userId, completedAt, note}`), `overseerUserId` (validator), `dueAt`, `slaPolicyId`, `recurrenceRuleId`, `flaggedAt/By`, `origin` (AI/HUMAN), `aiSuggestionId`, and soft delete with reason.
    - `ActionSource{actionId, sourceType (MOCK_INSPECTION_STATEMENT, AUDIT_STANDARD, INCIDENT, COMPLAINT, SAFEGUARDING, SURVEY, SUPERVISION, INITIAL_ASSESSMENT, RISK, EXTERNAL_INSPECTION, MEETING, MANUAL), sourceId, sourceSubKey (statement/standard/check id), sourceLabelSnapshot}`. This supports many sources per action, for example one action closing findings from an audit and a complaint.
    - `ActionEvent` (an immutable timeline of status change, comment, reassignment, due-date change, evidence added, validation, update-request sent), `ActionEvidence` (file / link to a `CqcEvidence` / link to a record), `ActionComment`.
  - **Services:** an `ActionsModule` exposing an `ActionsService` that source modules call. Source modules stop writing their own tables. A state machine enforces COMPLETED → VALIDATED by the overseer (QM-GOV-02).
  - **APIs:** `/actions` (list/board/kanban grouped by status/location/category, filters matching the Access filter set, CSV/PDF export), `/actions/:id`, `/actions/:id/events`, `/actions/:id/validate`, `/actions/bulk/update-request`, and `/me/actions` for both office and Care app (QM-GOV-03).
  - **UI:** one Action Plan page with table and board views, a shared `ActionDrawer` component embedded in every source page instead of the six bespoke components, and a "My actions" page that replaces the four inboxes.
  - **Migration path:**
    1. Create the `governance` tables and a backfill script for each source. It copies every row of the six tables into `Action` + `ActionSource` with a status map (OPEN→OPEN, DONE/COMPLETED→COMPLETED, CANCELLED→CANCELLED, NOT_STARTED→OPEN). It maps `urgent`→HIGH and `isMandatory` to a `blocking` flag on `ActionSource`. Each `CqcMockInspectionActionCompletion` becomes an `ActionAssignee.completedAt` plus a note, and `SurveyAction.roleTaskId` is kept as a link.
    2. Dual-write for one release, with source services calling `ActionsService`.
    3. Switch reads to `Action`, then drop the old tables in a later migration once row counts reconcile.
    4. Write the backfill as an idempotent script in `prisma/scripts` with a reconciliation report (count per source and status before and after).
- **Acceptance criteria:**
  - [ ] Every action raised from a mock inspection, audit, incident, complaint, safeguarding case, survey, supervision, initial assessment, risk or external inspection is stored as one `Action` row with one or more `ActionSource` links.
  - [ ] One `/actions` endpoint lists all of them, filtered by location (scope-enforced), status, category, priority, owner, overseer, source and overdue.
  - [ ] A board view groups by status, and drag-to-status writes an `ActionEvent`.
  - [ ] The backfill reproduces 100% of the existing rows in all six tables, with a reconciliation report showing equal counts per source and status.
  - [ ] Complaints and safeguarding cases can raise actions.
- **Related:** QM-GOV-02, -03, -05, -06, -16, -18; SCO, AUD, UX
- **Verified:** code-read (all six schema models, two quality services, the sidebar)

### QM-GOV-02 — Add overseer validation, completion evidence and an immutable action timeline; stop hard-deleting completions
- **Severity:** High
- **Capability:** governance / data integrity
- **Where:** `careflow-api/src/cqc-mock-inspection/cqc-mock-inspection.service.ts:1795-1840` (reopen deletes completions), `:1931-1983` (undo completion = `delete`), `:2056-2083` (hard delete action); `careflow-api/src/quality-audits/quality-audits.service.ts:897-942` (office toggles DONE, no note); `careflow-api/prisma/schema.prisma:18060-18106,18302-18324`
- **Current behaviour:**
  - When the office reopens a DONE mock action, every staff member's "done" and their note are erased (`tx.cqcMockInspectionActionCompletion.deleteMany({ where: { actionId } })`, `cqc-mock-inspection.service.ts:1834`). Undoing an office-recorded completion is a hard `delete` (`:1953`), and deleting an action removes it and its completions by cascade (`:2068`, `schema.prisma:18102`).
  - A quality audit action becomes DONE through a plain `PATCH { status: 'DONE' }`, with no note, no evidence and no second person (`quality-audits.service.ts:921-926`). Neither model has an overseer, a validation step, a comment log or attachments.
  - The only history is the generic AuditLog snapshot.
- **Root cause:** Actions are modelled as mutable rows with a current state. They are not event-sourced records with separation of duties.
- **Why it matters:** Inspectors test whether improvement actions were *effective*, not merely ticked. Under the current design the person who did the work can also close it, and a reopen destroys the record of what staff said they did. That evidence is exactly what a provider needs to show its learning cycle. It is unrecoverable data loss of governance evidence. The rows survive only as JSON inside AuditLog, which is not designed for retrieval.
- **Enterprise fix:**
  - Use the `ActionEvent` append-only table from QM-GOV-01. Reopen, undo and delete write events and never remove rows.
  - Add `ActionAssignee.revokedAt/revokedBy/revokeReason` in place of delete.
  - Add an `overseerUserId`. COMPLETED requires a completion statement and, where the category requires it (configurable `ActionCategory.requiresEvidence`), at least one `ActionEvidence`.
  - Move to VALIDATED only through `POST /actions/:id/validate`, called by the overseer, who must not be the owner or a completer (enforced server-side). Rejection returns the action to IN_PROGRESS with a reason.
  - Permission `actions.validate`.
  - In the interim migration, change the reopen path to stamp `supersededAt` on completions instead of deleting them.
- **Acceptance criteria:**
  - [ ] Reopening an action keeps all prior completions, visible in the timeline with who/when/note.
  - [ ] No code path issues `DELETE` on action, completion or assignee rows. A grep test asserts this.
  - [ ] Validation by the action owner or a completer is rejected with 403.
  - [ ] An action in a category flagged `requiresEvidence` cannot be completed without evidence.
- **Related:** QM-GOV-01, -21; SCO, AUD
- **Verified:** code-read + traced through call path

### QM-GOV-03 — Let assignees actually receive and complete their actions (Care app, office, notifications)
- **Severity:** High
- **Capability:** workflow
- **Where:** `careflow-api/src/cqc-mock-inspection/cqc-mock-actions-my.controller.ts:41-47` (rejects non-`user` accounts), `careflow-api/src/employee-app/*.controller.ts` (no actions controller: the controllers are auth, body-map, clients, device-token, documents, home, incidents, policies, profile, salary, schedule, visits), `careflow-api/src/quality-audits/quality-audits.service.ts:857-895` (assigns `assignedEmployeeId`, no "my" endpoint exists), `careflow-api/src/message-delivery/message-kinds.ts:57-91` (no quality action kinds)
- **Current behaviour:**
  - Mock and audit actions are assigned to *employees* (`assignedEmployeeIds`, `assignedEmployeeId`). The only place an employee sees mock actions is `/my-cqc-actions`, which throws 403 unless `accountKind === 'user'`, that is, unless the carer also has an office login (`cqc-mock-actions-my.controller.ts:42-45`). No Care app endpoint exists for these actions.
  - Quality audit actions have no assignee-facing endpoint at all. The assigned carer is never told and cannot mark the action done.
  - Neither module sends an in-app, push or email notification on assignment, due date or overdue. A grep for `NotificationsService|MailService|FcmPush|MessageDelivery` under `src/cqc-*` and `src/quality-audits` finds no sender, and `message-kinds.ts` registers no quality message kind.
- **Root cause:** The assignee is stored as an employee id, but the delivery channel is built around office user accounts. Action workflow was never connected to the platform's notification and message-delivery services.
- **Why it matters:** Front-line staff, who do most improvement actions, cannot see their actions, so actions go overdue silently. The office must chase by hand, and the evidence of staff involvement in improvement (Well-led: learning, improvement and innovation) is missing.
- **Enterprise fix:**
  - Build `/me/actions` on top of the unified Action model (QM-GOV-01). Serve it to both office (`accountKind user`) and Care app (`employee-app/actions` controller with the employee guard).
  - Add an `ActionNotificationService` that emits domain events (`action.assigned`, `action.due_soon`, `action.overdue`, `action.update_requested`, `action.validated`, `action.rejected`) to `NotificationsService` (in-app plus FCM push) and `MessageDeliveryService`.
  - Register the new message kinds in `message-kinds.ts` so they can be configured (QM-GOV-17).
  - Show actions on the Care app home screen.
- **Acceptance criteria:**
  - [ ] A carer with only a Care app account sees the actions assigned to them and can complete them with a note and a photo or file.
  - [ ] Assignment triggers an in-app notification plus a push to the assignee within one minute. The owner gets a notification on completion.
  - [ ] Quality audit actions appear in the same "My actions" list.
  - [ ] Each message kind can be switched on or off in message-delivery settings.
- **Related:** QM-GOV-01, -04, -05, -17; UX
- **Verified:** code-read (controller list in `src/employee-app`, grep for senders)

### QM-GOV-04 — Resolve the login→employee identity through the stored link, not email matching
- **Severity:** High
- **Capability:** security
- **Where:** `careflow-api/src/cqc-mock-inspection/cqc-mock-actions-my.controller.ts:41-47`, `careflow-api/src/surveys/survey-staff-answer-places.ts:60-72` (`employeeForWebUser`), `careflow-api/prisma/schema.prisma` `EmployeePortalAccount.userId @unique` (relation `EmployeePortalAccountUser`), `careflow-api/src/common/decorators/current-user.decorator.ts:20-21`, `careflow-api/src/incidents/incidents.service.ts:5082`
- **Current behaviour:**
  - "My CQC actions" maps the signed-in office user to an employee by matching `User.email` case-insensitively against `EmployeePersonalDetail.email` (`survey-staff-answer-places.ts:66-71`). A first-class link already exists: `EmployeePortalAccount.userId` ("The same person's office login").
  - Incidents' My Actions uses a third mechanism, `user.employeeId`, which is only populated for Care app sessions (`current-user.decorator.ts:20-21`, `incidents.service.ts:5082`).
  - The email match means that anyone who can edit an employee's personal-details email can point a staff record at an office login, or detach it. The login then sees, and can complete in that employee's name, every mock action assigned to that employee (`completeMyAction`, `cqc-mock-inspection.service.ts:1985`). If the two emails differ (personal vs work address), the user silently sees nothing (`linked: false`).
- **Root cause:** No single identity-resolution service. Features pick whichever join is convenient.
- **Why it matters:** Completion of a regulatory action is attributed to the wrong person, which undermines the audit trail. HR data edits become a privilege-escalation route. Access-control behaviour also becomes inconsistent across features.
- **Enterprise fix:**
  - Add an `IdentityService.employeeIdForUser(userId)` that resolves only through `EmployeePortalAccount.userId`, falling back to an explicit `User.employeeId` FK if one is introduced. Never resolve by email.
  - Put `employeeId` on `RequestUser` for office sessions at token issue, so every module reads the same field.
  - Audit-log every change to that link (`IDENTITY_LINK_CHANGED`).
  - Replace `employeeForWebUser` in surveys and quality, and fix incidents to use the same resolver.
- **Acceptance criteria:**
  - [ ] Changing an employee's email does not change which login sees their actions.
  - [ ] Office users linked through `EmployeePortalAccount.userId` see their actions even when the two emails differ.
  - [ ] No production code calls `employeeForWebUser`. A lint rule or grep test enforces this.
  - [ ] The link change is audit-logged.
- **Related:** QM-GOV-03; out of scope: incidents My Actions
- **Verified:** code-read

### QM-GOV-05 — Introduce scheduled jobs for reminders, overdue escalation and audit schedule progression; stop mutating on GET
- **Severity:** High
- **Capability:** workflow / performance
- **Where:** `careflow-api/src/quality-audits/quality-audit-schedules.service.ts:62-110,112-166` (comment: "no scheduled job is needed"), callers `quality-audits.service.ts:234,376,474,819,842`, `quality-audit-schedules.service.ts:210,332`; no `@Cron` in `src/cqc-*`, `src/quality-audits` (compare `src/supervision/supervision-reminders.job.ts:23`, `src/policies/policy-acknowledgement-reminders.job.ts:24`); `src/jobs/job-runner.service.ts:534-546`
- **Current behaviour:**
  - Overdue audits become MISSED, and the next due audit is created, only as a side effect of someone opening an audit list, dashboard or report. `sync()` loads *every* active schedule company-wide and runs a `findFirst` plus up to 120 `create`s per schedule on each such GET, whatever the caller's branch scope.
  - System transitions are not audit-logged (no `log` call in `sync`).
  - Overdue mock, audit or evidence actions, evidence `reviewDueAt` (`schema.prisma:17821`) and CQC notification `dueAt` have no reminders. No escalation to a line manager or regional lead exists.
  - The platform already has a job runner with internal and external cron modes and "Run now" (`jobs/job-runner.service.ts:534-546`), but quality does not use it.
- **Root cause:** Time-based state was modelled as lazily computed on read, to avoid a job. The job framework was never extended to the quality domain.
- **Why it matters:** If nobody opens the audits page (holidays, or a branch whose manager has left), audits are never marked missed and no-one is warned. That is precisely when governance is failing. GET requests write to the database, which breaks caching and read replicas and makes load unpredictable. Missed audits carry no system actor in the audit trail.
- **Enterprise fix:**
  - Register jobs in `jobs/job-catalogue.ts` using `JobRunnerService`:
    - `quality-audit-schedule-progress` (hourly): MISSED marking plus next-due creation, audit-logged with `userId` null and eventType SYSTEM.
    - `governance-action-reminders` (hourly): due-soon and overdue notices following `SlaPolicy`, with escalation tiers owner → overseer → location registered manager → regional lead, idempotent through an `ActionReminderLog` unique key, as `SupervisionReminderLog` does (`schema.prisma:2197`).
    - `cqc-evidence-review-due` (daily).
    - `cqc-notification-due` (every 15 minutes, for the 24h/"without delay" internal targets).
  - Remove `sync()` from every GET.
- **Acceptance criteria:**
  - [ ] GET endpoints in `quality-audits` perform no writes (an integration test asserts zero INSERT/UPDATE statements).
  - [ ] An audit past due + lateDays becomes MISSED within one hour without any user activity, with an AuditLog entry of eventType SYSTEM.
  - [ ] Overdue actions trigger reminders at the configured offsets and escalate after the configured threshold, and the same reminder is never sent twice.
  - [ ] The jobs appear in the admin "Scheduled jobs" page and support Run now.
- **Related:** QM-GOV-03, -17; AUD, NOT, EVD
- **Verified:** code-read + traced through call path

### QM-GOV-06 — Enforce branch scope and role eligibility on assignments (assignees, owners, auditors, lead reviewers)
- **Severity:** High
- **Capability:** security
- **Where:** `careflow-api/src/cqc-mock-inspection/cqc-mock-inspection.service.ts:2086-2099` (`assignees`), `:467-476` (`assertUser` for owner/lead reviewer); `careflow-api/src/quality-audits/quality-audits.service.ts:201-208` (`assertEmployee`); `careflow-api/src/quality-audits/quality-audit-scope.ts:48-58` (`assertActiveUser` for auditor/accountable); `careflow-api/src/cqc-mock-inspection/cqc-mock-actions-my.controller.ts:57-95`
- **Current behaviour:**
  - The assignee checks verify only that the employee or user exists and is not deleted (`employee.count({ id in, deletedAt: null })`, and `user.count({ isActive: true })`). They never check that the person works at the record's branch, is still employed, or holds the permission needed to act.
  - So a Branch A manager can assign a Branch A mock action to a Branch B carer. That carer then reads the action title, detail, check text, statement and inspection title through `/my-cqc-actions`, which has no scope filter (`cqc-mock-actions-my.controller.ts:57-95`).
  - Equally, an audit can name as auditor or accountable person a user with no `quality_audits` permission or no access to that branch. That user can never open the audit (`requireVisible` filters by scope).
- **Root cause:** Assignment validation is "row exists". It is not a policy check combining scope, employment and permission. No shared `AssignmentPolicy` service exists.
- **Why it matters:** Branch data, which can include incident-derived detail, leaks across branches. Work is assigned to people who cannot do it, and accountability lands on someone who cannot see the record. Enterprise multi-branch buyers test exactly this.
- **Enterprise fix:**
  - Add an `AssignmentPolicyService.assertAssignable({ locationId, employeeIds|userIds, requiredPermission })`. It checks active employment (`EmployeeEmployment` location/base location and not left, including `EmployeeLeavingRecord`), membership of the record's branch (or company-wide for org-level records), and for users, the permission plus scope via `OrgScopeService`.
  - Expose `GET /assignable-people?locationId&permission` for pickers, so the UI offers only valid people.
  - Re-check on every reassignment, and by a nightly job that flags open actions whose assignee has left.
- **Acceptance criteria:**
  - [ ] Assigning a Branch B employee to a Branch A record returns 400.
  - [ ] Naming an auditor without `quality_audits.manage` on that branch returns 400.
  - [ ] Pickers only list eligible people.
  - [ ] Open actions assigned to leavers appear in an "unassigned / leaver" queue within 24 hours.
- **Related:** QM-GOV-01, -09; AUD, SCO
- **Verified:** code-read

### QM-GOV-07 — Protect organisation-wide configuration from branch-scoped managers
- **Severity:** High
- **Capability:** security / configuration
- **Where:** `careflow-api/src/cqc-mock-inspection/cqc-mock-inspection.controller.ts:191-202` + `cqc-mock-inspection.service.ts:2128-2170` (settings); `careflow-api/src/quality-audits/quality-audit-templates.service.ts:106-158` (`createArea`), `:206-215,252-277,311-320` (`requireTemplate` / `updateTemplate` / `templateData`), `:280-300` (`retireTemplate`); `careflow-api/prisma/seed.ts:806,811` (Manager gets `manage`)
- **Current behaviour:**
  - `PUT /cqc-mock-inspections/settings` needs only `cqc_mock_inspection.manage`, which the seed gives to the branch-scoped Manager role. It rewrites the single company-wide scoring row that every future inspection copies, with no scope check (`service.ts:2128-2155`).
  - `POST /quality-audits/areas` creates company-wide audit areas for any manager.
  - A custom audit template with `locationIds: []` (whole organisation) is visible to branch users (`visibleWhere` includes `isEmpty`, `templates.service.ts:165-172`), so `updateTemplate` passes `requireTemplate`. `templateData` then forces a branch user to supply only their own branches (`:313-319`), so saving the template *re-scopes the organisation's template to that one branch* and removes it from every other branch. A template shared by branches A and B can likewise be edited or retired by a manager of A alone.
- **Root cause:** Permissions express only verbs, not the level of the resource (organisation, region or branch). Services check "can I see it", not "can I change something that also belongs to other scopes".
- **Why it matters:** One branch manager can change how every branch's mock inspection is scored, or strip an organisation-wide audit standard from all other homes. That produces inconsistent ratings and missed audits across the estate, with no approval.
- **Enterprise fix:**
  - Split permissions: `quality.settings.manage`, `quality_audits.templates.manage_org`, `cqc_mock_inspection.settings.manage`.
  - Add a service-level rule: mutating a resource whose scope is broader than the actor's `OrgScope` requires company scope. For templates: `existing.locationIds` empty, or not a subset of the actor's locations → 403.
  - Version settings and templates (`*Version` tables with `effectiveFrom`, `approvedById`) so that changes are reviewable.
  - Optionally require four-eyes approval for organisation-level changes.
- **Acceptance criteria:**
  - [ ] A Manager scoped to one branch gets 403 on PUT settings, on POST areas, and on updating or retiring a template whose `locationIds` is empty or includes another branch.
  - [ ] Company-scoped Admin can still do all three.
  - [ ] Every settings or template change creates a new version row with its author and timestamp.
- **Related:** QM-GOV-08, -28; SCO, AUD
- **Verified:** code-read + traced through call path
- **Lead check:** Confirmed in code for mock scoring settings (see QM-SCO-15): the settings route needs only `cqc_mock_inspection.manage`, with no organisation-level check.

### QM-GOV-08 — Replace read/manage permissions with a granular governance permission set
- **Severity:** Medium
- **Capability:** security / governance
- **Where:** `careflow-api/prisma/seed.ts:651-662,796-819`; all quality controllers (for example `quality-audits.controller.ts:88-348`, `cqc-mock-inspection.controller.ts:77-430`); `cqc-mock-inspection.controller.ts:107-133` (adoption borrows `policies.create` / `policies.archive`)
- **Current behaviour:**
  - Each module has `read` and `manage` (plus `cqc_evidence.export`).
  - `manage` covers creating, scoring, completing (freezing ratings), cancelling, deleting actions, editing templates, changing schedules and editing settings.
  - No permission separates *doing* an audit from *signing it off*, *validating actions*, *deleting*, *exporting personal data*, or *viewing confidential notification detail*.
  - The CQC Inspector role gets `cqc_evidence.export` (`seed.ts:801`), which includes attachments.
- **Root cause:** The permission catalogue grew per feature with a CRUD mindset, not around governance duties (segregation of duties, four-eyes).
- **Why it matters:** Enterprise buyers require segregation of duties: an auditor cannot sign off their own audit, and an action owner cannot validate their own action. Today any manager can freeze a mock rating or delete an action.
- **Enterprise fix:**
  - Define the catalogue `governance.actions.{read,create,assign,complete,validate,delete}`, `quality_audits.{conduct,signoff,templates.manage,schedules.manage}`, `cqc_mock_inspection.{conduct,complete,settings.manage}`, `cqc_evidence.{read,manage,export,export_attachments}`, `cqc_notifications.{read,prepare,submit,read_confidential}` and `quality.settings.manage`.
  - Migrate existing role assignments with a mapping script.
  - Enforce sign-off by a different user in services.
  - Add these to `role-responsibilities.catalog.ts`.
- **Acceptance criteria:**
  - [ ] Completing a mock inspection requires `cqc_mock_inspection.complete`, and the completer cannot be the only scorer when a configurable four-eyes setting is on.
  - [ ] Deleting or cancelling an action requires `governance.actions.delete`.
  - [ ] The existing Admin and Manager roles keep equivalent rights after migration (migration test).
- **Related:** QM-GOV-02, -07
- **Verified:** code-read

### QM-GOV-09 — Centralise branch-scope semantics in one policy used by every quality module
- **Severity:** Medium
- **Capability:** security / data integrity
- **Where:** `careflow-api/src/cqc-mock-inspection/cqc-mock-inspection.service.ts:403-428`; `careflow-api/src/quality-audits/quality-audit-scope.ts:11-46`; `careflow-api/src/cqc-evidence/cqc-evidence.service.ts:132-175`; `careflow-api/src/quality-audits/quality-audit-templates.service.ts:165-172`; `careflow-api/src/cqc-notifications/cqc-notifications.service.ts:109-112`
- **Current behaviour:** The rule for "visible" differs from module to module:

  | Module / record | Visible to a branch user when |
  |---|---|
  | Mock inspections and audits | `locationId in mine` OR `locationId null` |
  | Evidence | the record's `locationIds` contain *no* branch outside mine (a record for A+B is hidden from an A-only user) |
  | Audit templates | `locationIds` empty OR `hasSome` mine (A+B is visible and editable by an A-only user) |
  | Notifications | `locationId in mine` (org-level not possible) |

  Write checks are copied separately in each module (`assertWritableLocation` exists twice).
- **Root cause:** No shared scope-policy abstraction for multi-location records. Each developer re-derived the semantics.
- **Why it matters:** Users get inconsistent results: a manager sees a template but not the evidence it produced. Each copy is a fresh chance for a scope bypass (as QM-GOV-07 shows), and regional scope cannot be added once instead of five times.
- **Enterprise fix:**
  - Add `ScopePolicy` in `common/org-scope` with explicit modes per resource: `SINGLE_LOCATION`, `MULTI_LOCATION_ALL_OF` (must own all to write, sees if any) and `ORG_LEVEL`.
  - Have it generate Prisma `where` fragments and `assertCanRead/Write`.
  - Add region (QM-GOV-10) once in that service.
  - Run a contract test suite that runs every quality service against the same scope matrix.
- **Acceptance criteria:**
  - [ ] All five modules use `ScopePolicy`, and no module defines its own `visibleWhere`.
  - [ ] A shared parameterised test proves identical read/write outcomes for single-branch, multi-branch, org-level and region-scoped users.
- **Related:** QM-GOV-06, -07, -10
- **Verified:** code-read

### QM-GOV-10 — Model the regulated organisation hierarchy (provider → region → registered location → branch) and key quality records to it
- **Severity:** High
- **Capability:** core / data integrity / regulatory
- **Where:** `careflow-api/prisma/schema.prisma:3017-3040` (Location: id, name only), `:7895-7975` (ScheduleArea: `cqcLocationId`, `cqcRating`, `registeredManagers`, `locationId`, `zoneId`), `:3042-3055` (Zone), `:950-951` (CompanyProfile.cqcProviderId); `careflow-api/src/cqc-evidence-pack/cqc-evidence-pack-context.service.ts:95-160`; quality tables' `locationId` (`schema.prisma:17948,18146,18235,18374`)
- **Current behaviour:**
  - All quality records (mock inspections, audits, schedules, evidence, notifications) reference `lookups.Location`, which has only a name.
  - The CQC registered location, registered managers, regulated activities and rating live on `ScheduleArea`, which is linked many-to-one to `Location` (`ScheduleArea.locationId`). The evidence pack has to rebuild this by querying `scheduleArea where locationId in ids` (`cqc-evidence-pack-context.service.ts:95-100`).
  - A statutory notification records only `locationId`, not the CQC location ID it is submitted for.
  - No region level exists: `Zone` hangs off ScheduleArea and is not used by quality, and no regional manager is assigned.
- **Root cause:** The organisational model grew from scheduling (areas and zones) and lookups (locations). There is no "regulated service" entity, so quality bolted onto the lookup.
- **Why it matters:**
  - A Location with two CQC registrations cannot have separate mock inspections, ratings or notifications per registration. CQC rates and receives notifications per *registered location*.
  - Regional quality views (Access's core regional dashboard) cannot be built.
  - The registered manager accountable for an action cannot be derived.
- **Enterprise fix:**
  - Introduce an `Organisation` hierarchy in `identity`: `Region` (with regional lead user ids) → `Service` (the regulated location: `regulatorId`, `regulatorLocationRef`, registration date, service types, regulated activities, registered managers as FK users, nominated individual, current rating via QM-GOV-13) → existing `Location` / `ScheduleArea` mapped to a Service.
  - Add `serviceId` (FK) to every quality table, backfilled from `ScheduleArea.cqcLocationId` → Service.
  - Extend `OrgScope` with `serviceIds` and `regionIds`.
  - Make notifications record `serviceId` and snapshot `regulatorLocationRef`.
- **Acceptance criteria:**
  - [ ] Every quality record has a non-null `serviceId` FK, or is explicitly org-level.
  - [ ] Notifications and evidence packs print the registered location ID from the Service.
  - [ ] Region-scoped users see all services in their region and nothing else.
  - [ ] The migration maps every existing `locationId` to a Service, with a report of any ambiguous Location → multiple ScheduleArea cases for manual resolution.
- **Related:** QM-GOV-09, -11, -13, -16; NOT, EVD
- **Verified:** code-read

### QM-GOV-11 — Add a regulator-agnostic layer (CQC, CIW, Care Inspectorate Scotland, RQIA, HIQA, Ofsted)
- **Severity:** High
- **Capability:** regulatory / configuration
- **Where:** model and enum names `careflow-api/prisma/schema.prisma:17678-18447` (`CqcFrameworkVersion`, `CqcKeyQuestion`, `CqcQualityStatement`, `CqcEvidence*`, `CqcMockInspection*`, `CqcNotification*`, `CqcRating` `:7868`); routes `/cqc-evidence`, `/cqc-mock-inspections`, `/cqc-notifications`, `/cqc-dashboard`, `/my-cqc-actions`; `careflow-api/src/quality-audits/dto/quality-audits.dto.ts:43-49` (hard-coded SAFE..WELL_LED); `careflow-api/prisma/schema.prisma:18193,18212` (`keyQuestionCode`, `cqcStatementCodes`); `careflow-api/src/cqc-notifications/cqc-notification-types.util.ts:36-197` (Regulation 16/18 hard-coded); `careflow-admin/src/router.tsx:378-390`, `careflow-admin/src/components/layout/Sidebar.tsx:752-808`
- **Current behaviour:**
  - CQC is wired into ~40 model/enum names, every route, permission keys (`cqc_*`), the audit template schema (`cqcStatementCodes`, `keyQuestionCode` validated against the five CQC key questions), the notification types (CQC Registration Regulations 2009 forms SN16/SN18) and the UI copy (179 occurrences of "CQC" in the quality admin features; 1,642 occurrences of cqc/Cqc/CQC in the API modules).
  - `CompanyProfile.cqcProviderId` and `ScheduleArea.cqcLocationId` are the only regulator identifiers.
  - A Welsh, Scottish, Northern Irish or Irish service, or a children's service under Ofsted, cannot be modelled.
- **Root cause:** The domain was built as "CQC compliance", not as "regulatory compliance with CQC as the first regulator".
- **Why it matters:** UK groups commonly operate across nations. Access sells one product configured per regulator (`reference/.../README.md:13,64-73`). An England-only design rules CareFlow out of multi-nation tenders and forces a rewrite later.
- **Enterprise fix:**
  - **Data:** `Regulator` (code, name, jurisdiction, terminology map, rating scale), `RegulatoryFramework` (regulatorId, version, status, effectiveFrom/To, scoringModel enum NONE/NUMERIC/DESCRIPTOR), `FrameworkDomain` (key question / theme / quality indicator), `FrameworkElement` (statement / KLOE / standard / quality indicator, with parent, code, title, `ratingCharacteristics` JSON per rating), `RatingScale` + `RatingValue`, and `NotificationType` per regulator (form, regulation, fields schema, internal target).
  - Rename tables with Prisma `@@map`, keeping the physical names first, then migrating. Map `CqcQualityStatement` → `FrameworkElement`, `CqcKeyQuestion` → `FrameworkDomain` and `CqcNotificationType` enum → `NotificationType` rows.
  - Make routes neutral (`/regulatory/evidence`, `/regulatory/inspections`, `/regulatory/notifications`) with the old routes kept as aliases for a deprecation window.
  - Drive UI labels from `Regulator.terminology` (QM-GOV-17).
  - Make audit templates reference `FrameworkElement` ids, version-qualified, instead of string codes.
  - Each Service (QM-GOV-10) has a `regulatorId`. Its framework, notification types, rating scale and labels follow from it.
- **Acceptance criteria:**
  - [ ] A Service set to CIW shows CIW terminology, CIW notification types and the CIW framework, and never shows "CQC" anywhere in its screens or exports.
  - [ ] Seed data exists for CQC, plus at least the framework skeletons for CIW, CI Scotland, RQIA, HIQA and Ofsted.
  - [ ] No Prisma enum encodes regulator-specific values.
  - [ ] The existing CQC data migrates without loss (row counts equal).
- **Related:** QM-GOV-10, -12, -17; SCO, EVD, NOT, AUD
- **Verified:** code-read (counts via grep)

### QM-GOV-12 — Make framework versioning ready for CQC's 2026 sector-specific framework (KLOEs, no numeric scoring)
- **Severity:** High
- **Capability:** regulatory / data integrity
- **Where:** `careflow-api/prisma/schema.prisma:17709-17734` (`CqcFrameworkVersion.version Int @unique`, `status`, `effectiveFrom`, `scoringRules`), `careflow-api/src/cqc-evidence/cqc-framework.service.ts:48-52` (`active()` = the single ACTIVE row), `careflow-api/prisma/seed-lib/cqc-framework.ts:6-16,79,106,221` (activation by seed file status; `effectiveFrom` only validated), `careflow-api/src/cqc-mock-inspection/cqc-mock-inspection.service.ts:478-486` (`rulesOf` throws when `scoringRules` is null), `:1269` (new inspections use the active framework), `careflow-api/prisma/schema.prisma:18212` (`cqcStatementCodes String[]`), `careflow-api/prisma/seed-data/cqc-framework/saf-v1.json`
- **Current behaviour:**
  - The framework is versioned data, with `mapsFrom` re-mapping and an optional `scoringRules`, which is a good foundation.
  - Only one version can be ACTIVE system-wide, and it switches when a deploy runs the seed with a new file marked ACTIVE. `effectiveFrom` is stored but never used to decide what is active.
  - Every screen and every new mock inspection uses `active()`. A version with no numeric scoring (`scoringRules` null) makes every mock-inspection score, complete or rating call throw "has no scoring rules for mock inspections" (`service.ts:481-485`).
  - Audit templates store bare statement codes with no version, so the codes will not resolve once quality statements are replaced.
- **External context:** CQC has consulted on replacing the Single Assessment Framework with four sector-specific frameworks. The draft adult social care framework replaces the 34 quality statements with 24 key lines of enquiry (KLOEs), each with rating characteristics for Outstanding, Good, Requires improvement and Inadequate, and removes numerical scoring from the methodology. The drafts were published in March 2026 (updated in May), the consultation closed on 12 June 2026, and pilots were planned for summer 2026. Sources: [Mills & Reeve, 2 Apr 2026](https://www.mills-reeve.com/publications/cqc-consults-on-a-new-adult-social-care-assessment-framework-what-care-providers-need-to-know/), [CQC consultation page](https://www.cqc.org.uk/about-us/how-we-involve-you/consultations/give-your-views-draft-sector-specific-assessment-frameworks), [Homecare Association, 24 Mar 2026](https://www.homecareassociation.org.uk/resource/draft-cqc-adult-social-care-assessment-framework.html).
- **Root cause:**
  - Framework selection is global and deploy-driven, not effective-dated per service/regulator.
  - The mock-inspection engine assumes numeric statement scores (1–4) as its only rating model.
  - Cross-module references to framework elements are string codes, not version-aware foreign keys.
- **Why it matters:**
  - On the day the new framework is seeded, every in-flight and new mock inspection breaks, or keeps presenting numeric scores and derived ratings CQC no longer uses. That would mislead the board about readiness, which is a wrong regulatory picture.
  - Providers need to run old and new frameworks side by side during transition (gap analysis), which a single ACTIVE row cannot do.
  - Audit-to-statement evidence links silently stop matching.
- **Enterprise fix:**
  - Add `RegulatoryFramework` per regulator (QM-GOV-11) with statuses DRAFT/PREVIEW/ACTIVE/RETIRED and effective dating. Resolve the "active framework for service X on date D" by `effectiveFrom/To` and `Service.regulatorId`.
  - Allow PREVIEW frameworks for gap-analysis inspections.
  - Add a `scoringModel` per framework:
    - NUMERIC: current rules.
    - DESCRIPTOR: the reviewer chooses the rating characteristic per KLOE (Outstanding/Good/RI/Inadequate) with a mandatory rationale, and the key question rating is a judgement with a suggested roll-up rule (for example, the lowest KLOE rating or a configurable rule), never a hidden number.
  - Make mock inspections store `frameworkId` + `scoringModel` so completed records stay readable.
  - Generalise `CqcQualityStatement` → `FrameworkElement` (type STATEMENT | KLOE | STANDARD) with `ratingCharacteristics`.
  - Replace `cqcStatementCodes` with a join table to `FrameworkElement`, re-mapped through `mapsFrom` on activation.
  - Add an admin "framework transition" screen: preview, mapping coverage report, scheduled activation date.
- **Acceptance criteria:**
  - [ ] Seeding a framework with no numeric scoring lets users start, rate and complete a mock inspection using descriptor ratings, with no exception.
  - [ ] Two frameworks (old ACTIVE, new PREVIEW) can be used concurrently, and the activation date switches automatically from `effectiveFrom` without a deploy.
  - [ ] Every audit template link to a framework element survives activation (zero unmapped links, or a report listing them).
  - [ ] Completed inspections under the old framework render unchanged.
- **Related:** QM-GOV-11; SCO, EVD, AUD
- **Verified:** code-read + WebSearch / WebFetch (sources cited)

### QM-GOV-13 — Add an external inspection & published ratings register
- **Severity:** High
- **Capability:** core / regulatory / insight
- **Where:** `careflow-api/prisma/schema.prisma:7868-7882` (`CqcRating`, `CqcRatingStatus`), `:7942-7943` (single `cqcRating` / `cqcRatingStatus` on ScheduleArea); `careflow-api/src/cqc-evidence-pack/cqc-evidence-pack-context.service.ts:156-160`; `careflow-api/prisma/schema.prisma` `IncidentExternalBody` (incident-only external bodies); compare `reference/care-compliance-in-10/README.md:377-418`
- **Current behaviour:**
  - The only record of a real inspection outcome is one overall rating enum per ScheduleArea. It has no inspection date, report date, key-question ratings, report URL, inspector, history, or "requirements / breaches / enforcement".
  - No register exists for local authority quality-assurance visits, commissioner (PAMMS/QQA) monitoring, fire, food-hygiene, HSE or other external audits, and none of these can raise actions.
  - The CQC dashboard compares mock results with each other, never with the real published rating.
- **Root cause:** External assurance was treated as an attribute of the branch, not as a series of dated events with findings.
- **Why it matters:** Boards and commissioners track rating history and outstanding regulatory requirements. Without a register, providers cannot evidence that breaches found by CQC or the LA were actioned, which is the first thing a re-inspection checks. It also cannot calibrate mock inspections against real outcomes.
- **Enterprise fix:**
  - **Data:** `ExternalInspection{id, serviceId, bodyTypeId (configurable ExternalBodyType: CQC, CIW, CI Scotland, RQIA, HIQA, Ofsted, LA quality, commissioner, fire, EHO, HSE, other), frameworkId?, inspectionStartedOn, inspectionEndedOn, reportPublishedOn, reportUrl, reportFile, leadInspector, overallRating (RatingValue FK), status (SCHEDULED/ON_SITE/DRAFT_REPORT/FACTUAL_ACCURACY/PUBLISHED), factualAccuracyDueAt}`, `ExternalInspectionDomainRating`, `ExternalInspectionFinding{type: BREACH/REQUIREMENT/RECOMMENDATION/ENFORCEMENT/AREA_FOR_IMPROVEMENT, regulationRef, frameworkElementId, text}`. Each finding raises Actions through `ActionSource{EXTERNAL_INSPECTION}`.
  - Derive the Service's current rating from the latest PUBLISHED inspection, replacing the editable `ScheduleArea.cqcRating`.
  - Optionally sync from the CQC public API by `cqcLocationId` (a nightly job), with human confirmation.
  - Add dashboard widgets for rating history and "mock vs actual".
- **Acceptance criteria:**
  - [ ] Users can record an inspection with domain ratings and findings, and each finding can create actions.
  - [ ] The Service's displayed rating equals the latest published inspection and has a full history.
  - [ ] The factual-accuracy deadline triggers a reminder.
  - [ ] The CQC dashboard shows the actual rating beside the latest mock rating.
- **Related:** QM-GOV-01, -10, -11, -16; EVD, SCO
- **Verified:** code-read (grep confirmed no external inspection model)

### QM-GOV-14 — Build an organisational risk register with likelihood×impact scoring, controls and heat map
- **Severity:** High
- **Capability:** core / governance / insight
- **Where:** absent. `careflow-admin/src/components/layout/Sidebar.tsx:794` ("Risk & assurance register" listed as planned). Existing risk-like models are care-level only: `careflow-api/prisma/schema.prisma:4500-4510` (InitialAssessmentRiskRecord.likelihood), `:16729-16740` (SpecialistPathwayRisk, likelihood × impact 1–5 for one pathway case), `:3539` (ServiceUserRiskLevel). Benchmark `reference/care-compliance-in-10/README.md:502-574`.
- **Current behaviour:** No organisational or service-level risk register exists (grep for "risk register" / "RiskRegister" across both repos finds only the sidebar placeholder). Organisational risks have no home, for example staffing shortfall, provider financial viability, an IT outage, failure to notify, or an infection outbreak. Nor do their controls, assurance level, owner, sponsor, review date or residual/target scores.
- **Root cause:** Governance capability has been built bottom-up from care records. The organisational assurance layer was never modelled.
- **Why it matters:** CQC Well-led (governance, management and sustainability) expects providers to identify, manage and monitor risks, and Regulation 17 requires systems to assess, monitor and mitigate risk. Boards, investors and commissioners ask for the risk register. Its absence fails enterprise evaluation.
- **Enterprise fix:**
  - **Data** (`governance` schema):
    - `Risk`: id, reference, serviceId | regionId | org-level, categoryId (configurable), title, description, cause/effect, ownerUserId, sponsorUserId, gross/residual/target likelihood and impact (1–5 each, scores computed and stored), status (OPEN/TOLERATED/TREATED/CLOSED), appetite, reviewFrequency, nextReviewAt, frameworkElementIds.
    - `RiskControl` (title, description, owner, assurance FULL/PARTIAL/NONE, last tested).
    - `RiskReview` (an immutable history of scores and comments at each review).
    - Mitigation through `Action` + `ActionSource{RISK}`.
  - **Matrix:** configurable `RiskMatrix` (bands and colours per score).
  - **API and UI:** `/risks` CRUD, heat map aggregation `/risks/heatmap?scope=service|region|org`, trend, and escalation of risks above appetite to the next level.
  - **Jobs:** review-due reminders (QM-GOV-05).
  - **Integration:** incidents, complaints and audits can propose a new risk or link an existing one.
- **Acceptance criteria:**
  - [ ] A risk can be created with gross, residual and target scores, controls and mitigation actions.
  - [ ] The 5×5 heat map is aggregated by service, region or organisation and drills down to its risks.
  - [ ] Overdue reviews are flagged and notified.
  - [ ] Review history shows every score change with author and date.
- **Related:** QM-GOV-01, -05, -16
- **Verified:** code-read (grep across both repos)

### QM-GOV-15 — Add governance meetings/minutes and a lessons-learned register
- **Severity:** Medium
- **Capability:** governance / insight
- **Where:** `careflow-api/prisma/schema.prisma:14496-14530` (IncidentOutcome.lessonsLearned text), `:16173` (FeedbackRecord.lessonsLearned), `:16922` (SafeguardingCase.lessonsLearned), `:15652-15670` (SurveyDiscussion: survey-only meetings); `careflow-api/prisma/schema.prisma:17687-17698` (`CqcEvidenceSourceType.INCIDENT_LEARNING` exists but nothing creates it: a grep for `cqcEvidence.create` finds only `cqc-evidence.service.ts:364` (manual) and `cqc-survey-evidence.service.ts:616`)
- **Current behaviour:**
  - Lessons learned are free text in three separate records, with no themes, no sharing record (except incidents' `learningSharedOn`) and no cross-service view. The evidence source type for incident learning is never populated automatically.
  - Clinical governance or quality meetings (agenda, attendees, minutes, decisions, actions) can only be stored as an uploaded file on manual evidence. Only survey results have a discussion record.
- **Root cause:** Learning and meeting records are treated as fields of source records, not as governance artefacts in their own right.
- **Why it matters:** Inspectors ask "how do you share learning across services?" and "show me your governance meeting minutes and the actions from them". Without structured records the provider cannot trend recurring themes or prove closure.
- **Enterprise fix:**
  - `LessonLearned{id, serviceId|org, sourceType/sourceId (incident, complaint, safeguarding, audit, external inspection, mock), themeIds (configurable), summary, whatChanged, sharedOn, sharedHow, audience, frameworkElementIds}`. Have incidents, complaints and safeguarding create these on closure instead of the free-text fields, then migrate the existing text into rows.
  - Auto-create `CqcEvidence(INCIDENT_LEARNING)` from shared lessons.
  - `GovernanceMeeting{type (configurable: clinical governance, H&S, quality board, staff), serviceId|regionId|org, heldAt, chairUserId, attendees, agendaItems (with standing items pulling live data: open actions, overdue audits, new risks, notifications), minutes, decisions}`. Actions are raised through `ActionSource{MEETING}`, and minutes are approved and locked at the next meeting.
- **Acceptance criteria:**
  - [ ] Closing an incident, complaint or safeguarding case creates a LessonLearned row.
  - [ ] Lessons can be filtered by theme across services.
  - [ ] Meeting minutes can be recorded, raise actions and be locked after approval.
  - [ ] Shared lessons appear as CQC evidence automatically.
- **Related:** QM-GOV-01, -16; EVD
- **Verified:** code-read

### QM-GOV-16 — Provide a regional quality dashboard with role-configurable layouts and a cross-module governance view
- **Severity:** Medium
- **Capability:** insight / configuration
- **Where:** `careflow-api/src/cqc-dashboard/cqc-dashboard.controller.ts:22-32` (only a single `locationId` filter), `careflow-api/src/cqc-dashboard/cqc-dashboard.service.ts:387-409` (actions = mock-inspection actions only), `careflow-api/src/quality-audits/quality-audits.service.ts:371-468` (separate audit dashboard); benchmark `reference/care-compliance-in-10/README.md:117-178`
- **Current behaviour:**
  - The CQC dashboard filters by one branch at a time and shows only mock-inspection actions. It does not include audit, incident, survey or supervision actions, and a fixed 30-day window applies.
  - The audit dashboard is separate.
  - Nothing aggregates by region. There are no ageing buckets (current month, >30, >60 days) per service, no non-compliant audit question trend across services, and no league table.
  - The layout is fixed for every role.
- **Root cause:** Each module owns its own dashboard endpoint. No governance read model aggregates across modules, and there is no region dimension (QM-GOV-10).
- **Why it matters:** Regional and operations directors, the main enterprise buyers, need one screen across their services. Today they must open each branch and each module separately.
- **Enterprise fix:**
  - Build a governance read model (materialised views or a `GovernanceMetricDaily` table refreshed by a job) with per-service, per-day facts: actions by status/age/category, audits due/complete/missed, non-compliant standards, incidents/complaints/safeguarding open, notifications due, risks by band, evidence coverage per framework element.
  - Add a `/governance/dashboard` API with region/service/period filters and drill-down links.
  - Add a widget registry and a `DashboardLayout{roleId|userId, widgets[{key, position, config}]}` so admins configure the default layout per role and users can personalise it.
  - Export to PDF for board packs.
- **Acceptance criteria:**
  - [ ] A regional lead sees all their services in one view with ageing buckets and drill-down to the individual action.
  - [ ] An admin can set the widget layout per role, and a new user gets their role's layout.
  - [ ] The figures reconcile with the module lists (automated test).
- **Related:** QM-GOV-01, -10, -13, -14; EVD, AUD
- **Verified:** code-read

### QM-GOV-17 — Add configurable terminology (soft labels), form fields and quality email triggers
- **Severity:** Medium
- **Capability:** configuration
- **Where:** `careflow-api/src/message-delivery/message-kinds.ts:57-91` (no action, audit or mock kinds; `cqc-notifications` email is `toBuild`), `careflow-admin/src/router.tsx:378-390` (hard-coded titles), `careflow-admin/src/components/layout/Sidebar.tsx:752-808`; `careflow-api/src/form-builder/` (exists for care pathways, not used by quality)
- **Current behaviour:**
  - All module names, labels and field sets are hard-coded in React and DTOs. Action fields cannot be added (for example "Related key question", "Regulatory breach") and a field cannot be made mandatory per organisation.
  - The message-delivery registry, which already provides on/off switches per message kind, has no entry for action assigned/overdue, audit due/missed, evidence review due or a notification nearing its target.
  - Email recipients and timing cannot be configured.
- **Root cause:** Configuration has been delivered per feature (message kinds, form builder for care pathways) without a platform configuration layer for governance.
- **Why it matters:** Multi-regulator support (QM-GOV-11) requires renamed terms ("RQIA notifications"). Enterprise customers expect to tailor mandatory fields and triggers without a release. Access sells exactly this (`README.md:16,29,103`).
- **Enterprise fix:**
  - A `Terminology` table (key → label per regulator and tenant override) served through `/config/terminology` and consumed by an `i18n`-style `t()` in the admin.
  - Custom field definitions for Action, Risk, ExternalInspection and Audit through the existing form-builder engine (`CustomFieldSet` per entity type, with values in JSONB validated server-side).
  - A `NotificationTrigger{event, audience rule (owner/overseer/assignees/role/registered manager/regional lead), channel, offset, template}` editable by admins, executed by the jobs in QM-GOV-05 and registered as message kinds.
  - Version history for all configuration.
- **Acceptance criteria:**
  - [ ] Renaming "CQC notifications" to "RQIA notifications" for an RQIA service changes nav, page titles and exports.
  - [ ] An admin can add a mandatory custom field to actions, and the API rejects saves without it.
  - [ ] An admin can configure "email the overseer 3 days before due", and it fires.
- **Related:** QM-GOV-03, -05, -11
- **Verified:** code-read

### QM-GOV-18 — Add AI action suggestions with human review and a logged, explainable AI governance layer
- **Severity:** Medium
- **Capability:** AI / governance
- **Where:** quality modules: no AI. Platform AI: `careflow-api/package.json:82` (`@anthropic-ai/sdk`), `careflow-api/src/initial-assessments/initial-assessment-ai-fill.service.ts:17` (model hard-coded `claude-haiku-5-5`), `:292-320` (Nest `Logger` only); `careflow-api/src/referral-mailbox/referral-extraction.service.ts`, `careflow-api/src/hr/recruitment/inbox/recruitment-extraction.service.ts`; no AI log table in `schema.prisma` (grep for AI/prompt models: none)
- **Current behaviour:**
  - The quality module has no AI assistance: nothing proposes actions from failed audit standards, low mock scores, incidents or complaints, and nothing summarises evidence.
  - Existing platform AI features call the Anthropic API directly. The pattern of returning `evidence` quotes for human review is good, but prompts, outputs, model version, the accepting user and edits are not persisted anywhere except application logs.
  - There is no per-tenant opt-out, no role gating beyond the endpoint permission, and no feedback capture.
- **External context:** On 21 May 2026 CQC published "Artificial intelligence in health and social care: CQC's role, expectations and plans". It expects human oversight and accountability (AI can support decisions but not replace human judgement), the ability to explain how AI is used and how decisions are made, and governance and risk management of AI under Regulation 17. Sources: [CQC statement](https://www.cqc.org.uk/about-us/transparency/artificial-intelligence-health-social-care-cqcs-role-expectations-plans), [Mills & Reeve, Jun 2026](https://www.mills-reeve.com/blogs/health-and-care/june-2026/regulator-sets-out-its-approach-to-artificial-intelligence/). DHSC's "Using AI in adult social care" guidance also stresses human review of outputs ([gov.uk](https://www.gov.uk/guidance/using-ai-in-adult-social-care)).
- **Root cause:** AI has been added per feature as direct SDK calls, without a shared AI service that enforces governance.
- **Why it matters:** Providers using CareFlow's AI must be able to show CQC who reviewed each AI output, what it was based on, and how the decision was made. Today that cannot be reconstructed. Competitors offer regulation-mapped action suggestions (`README.md:731-804`).
- **Enterprise fix:**
  - Add a platform `AiService` that wraps the SDK. It applies a model registry (config, not constants), prompt templates versioned in the database, structured outputs with mandatory `citations` (source record ids/quotes) and `rationale`, and PII minimisation before sending.
  - Persist every call in `AiInteraction{id, feature, promptTemplateVersion, model, inputRefs, inputHash, output, citations, tokens, latency, userId, createdAt}` and every human decision in `AiSuggestionReview{interactionId, suggestionIndex, decision ACCEPTED/EDITED/REJECTED, finalValues diff, reviewerId, reason, feedback}`.
  - Add tenant settings: AI on/off per feature, roles allowed.
  - For quality: `POST /actions/suggestions` from an audit, mock statement, incident or complaint returns draft actions with category, priority, deadline, regulation references and a "why this matters" grounded in citations. Creating the Action requires a human save and links `Action.aiSuggestionId`.
  - Add an AI usage report for inspectors.
  - Migrate the three existing AI features onto `AiService`.
- **Acceptance criteria:**
  - [ ] No code outside `AiService` imports `@anthropic-ai/sdk` (lint rule).
  - [ ] Every AI suggestion is stored with model, prompt version, citations and the reviewer's decision, retrievable per record.
  - [ ] AI-suggested actions cannot be created without a named human reviewer.
  - [ ] An admin can disable AI per feature.
- **Related:** QM-GOV-01, -20
- **Verified:** code-read + WebSearch / WebFetch (sources cited; the CQC page itself returned 403, so its content is taken from the Mills & Reeve summary)

### QM-GOV-19 — Stop serving CQC evidence (and other governance files) from the public static uploads mount
- **Severity:** Critical
- **Capability:** security
- **Where:** `careflow-api/src/main.ts:35-46` (`useStaticAssets(uploadPath, { prefix: '/uploads/' })` and `/files/uploads/`, headers `Access-Control-Allow-Origin: *`, `Cache-Control: public, max-age=86400`), `:47-70` (deny list covers incidents, specialist-pathways, initial-assessment-conversations, referral-mailbox and recruitment-mailbox, but **not** `cqc-evidence`), `:85-92`; `careflow-api/src/cqc-evidence/cqc-evidence-upload.util.ts:9-13,41-43,72` (claims "stored outside the public uploads route" but writes to `uploads/cqc-evidence/<evidenceId>/<uuid>.<ext>`); `careflow-api/src/cqc-evidence/cqc-evidence.service.ts:532-547` (removal keeps the file on disk)
- **Current behaviour:**
  - Evidence attachments are written inside the folder that Express serves publicly. Any request to `/uploads/cqc-evidence/<evidenceId>/<uuid>.pdf` returns the file with no authentication, permission or branch check, with CORS `*`, and cacheable publicly for a day. The permission-checked download endpoint (`cqc-evidence.controller.ts:152-168`) can simply be bypassed.
  - Access relies only on the UUID filename staying secret.
  - "Removed" attachments are soft-deleted in the DB but stay on disk at the same public URL indefinitely.
  - Evidence files are typically meeting minutes, audit reports and photos, which can contain personal data.
  - The code comment asserts the opposite of the implementation.
- **Root cause:** File storage is local-disk under a single public root. Protection is an opt-in deny list that each new feature must remember to extend, rather than a private store by default.
- **Why it matters:**
  - A leaked or logged URL (browser history, proxy logs, a shared link, a backup) gives anyone on the internet the file, and revoking access or deleting the attachment does not stop it. That is a UK GDPR security-of-processing failure and a data-breach risk.
  - Local disk also fails with several API replicas (the codebase supports external cron / Container Apps, `src/config/jobs.config.ts:5-6`).
- **Enterprise fix:**
  - Move all non-public uploads to a private object store (Azure Blob with private containers) behind a `FileStorageService` (put/get/delete/signedUrl with short expiry) with encryption at rest.
  - Serve only through permission- and scope-checked endpoints that log a `DataAccessLog` DOWNLOAD (QM-GOV-20).
  - Turn the static mount into an *allow* list: only branding assets (logos, photos) go to a public container.
  - Write a migration script that moves existing `uploads/cqc-evidence` and `uploads/policies` files and rewrites `storagePath`.
  - Physically delete or quarantine removed files according to retention (QM-GOV-23).
- **Acceptance criteria:**
  - [ ] `GET /uploads/cqc-evidence/...` and `/files/uploads/cqc-evidence/...` return 404 for every file (an e2e test that uploads a file and then requests the static path).
  - [ ] Evidence downloads work only through the API with permission and scope, and every download writes a DataAccessLog row.
  - [ ] Files are stored in a private container, and the app runs correctly with two replicas.
- **Related:** QM-GOV-20, -23; EVD; out of scope: policies
- **Verified:** code-read + traced through call path
- **Lead check:** Confirmed live against the running API (6 Dec 2026): a file placed at `uploads/cqc-evidence/<dir>/<file>` returned HTTP 200 with no authentication on both `/uploads/...` and `/files/uploads/...`, while the same path under `/uploads/incidents/` returned 404. The deny list in `careflow-api/src/main.ts:46-70` omits `cqc-evidence` (and policies), contradicting the comment in `cqc-evidence-upload.util.ts:10-11`. **Raised to Critical:** evidence can contain personal and special-category data and is reachable by anyone holding the URL, including after removal. Test file deleted afterwards.

### QM-GOV-20 — Raise audit-trail granularity to the action/record level, log sensitive views and exports, and write audit entries atomically
- **Severity:** Medium
- **Capability:** governance / security
- **Where:** `careflow-api/src/cqc-mock-inspection/cqc-mock-inspection.service.ts:2174-2192` (`recordType: 'CqcMockInspection'`, `recordId` = inspection id for action events), `careflow-api/src/quality-audits/quality-audits.service.ts:1096-1114` (`recordType: 'QualityAudit'` for action events), `:857-942`; `careflow-api/prisma/schema.prisma:2731-2758` (AuditLog has no `locationId`), `:2800-2840` (DataAccessLog / ExportLog unused by quality); `careflow-api/src/audit-logs/audit-logs.service.ts:249-286,288-310` (`tx` supported); `careflow-api/src/cqc-evidence-pack/cqc-evidence-pack.service.ts:270-290`, `cqc-evidence.service.ts:571`, `cqc-mock-inspection.service.ts:1246` (exports logged as AuditLog actions only); `cqc-evidence.service.ts:518-530` (`readAttachment` writes no log)
- **Current behaviour:**
  - Action, answer and completion events are logged against the *parent* record id, so "show me the history of action X" requires JSON searching.
  - AuditLog has no location, so branch managers cannot be given a scoped audit view.
  - Downloads of evidence attachments and views of notification detail (deaths, abuse allegations, service user details) are not logged.
  - Exports go to `AuditLog` rather than the dedicated `ExportLog` (no file name or record count columns).
  - Data writes and audit writes are separate calls with no transaction. In `quality-audits` no `$transaction` exists at all, and in mock inspections `this.log` runs after the transaction commits (`service.ts:1831-1849`). If the audit insert fails, the change persists while the user receives a 500 saying it "could not be recorded".
- **Root cause:** Audit logging is a convenience helper per service, not a cross-cutting interceptor or domain-event outbox with a defined granularity.
- **Why it matters:** Regulators and enterprise security reviews expect an immutable, complete trail of create/update/view/export/sign-off per record (`README.md:25`). Changes without audit entries break that guarantee.
- **Enterprise fix:**
  - Define a standard: `recordType`/`recordId` = the entity actually changed (`QualityAuditAction`/`<id>`), plus `parentType`/`parentId` and `locationId`/`serviceId` columns (migration adding them, with indexes).
  - Pass `tx` to `logAudit` inside the same `$transaction` for every write (an outbox pattern for events).
  - Add `DataAccessLog` for attachment downloads, notification detail views and PDF prints.
  - Use `ExportLog` for all exports, with filters, file name and record count.
  - Add a scoped audit viewer per record ("History" tab) gated by scope.
- **Acceptance criteria:**
  - [ ] Each action/answer/completion change produces an AuditLog row whose `recordId` is that entity, and the parent id is stored in its own column.
  - [ ] Forcing the audit insert to fail rolls back the data change (integration test).
  - [ ] Downloading an evidence file writes a DataAccessLog row, and exporting a pack writes an ExportLog row.
  - [ ] A branch manager can view the history of their own branch's records only.
- **Related:** QM-GOV-02, -19, -26
- **Verified:** code-read + traced through call path

### QM-GOV-21 — Replace hard deletes in quality records with soft delete or reversal records
- **Severity:** Medium
- **Capability:** data integrity
- **Where:** `careflow-api/src/cqc-mock-inspection/cqc-mock-inspection.service.ts:2068` (action), `:1834,1953` (completions); `careflow-api/src/cqc-mock-inspection/cqc-mock-topic-adoption.util.ts:50-63` + `cqc-mock-inspection.controller.ts:126-133,171-178` (unlink adoption: no actor, no audit log, `deleteMany`); `careflow-api/src/cqc-notifications/cqc-notification-policies.service.ts:219` (supporting policy removed from a notification); `careflow-api/src/quality-audits/quality-audits.service.ts:727-731` (answer cleared by delete)
- **Current behaviour:** Several governance records are physically deleted:
  - mock actions and their completions;
  - policy/survey topic adoptions, where the controller does not even pass the user, so nothing records who undid it;
  - policies attached to a statutory notification;
  - audit answers.

  Other records in the same module use `archivedAt` (`CqcEvidence`), `retiredAt` (templates) or `deletedAt` (attachments).
- **Root cause:** No module-wide deletion policy. Each developer picked delete or soft-delete independently.
- **Why it matters:** A statutory notification's record of "we had this policy" can vanish. Who reversed an adoption is unknown. Actions disappear from the governance history, and AuditLog JSON becomes the only copy.
- **Enterprise fix:**
  - Adopt a module rule: governance records are never hard-deleted by users. Add `deletedAt`, `deletedById` and `deleteReason` to `CqcMockTopicAdoption`, `CqcNotificationPolicy` and the action and completion tables (superseded by QM-GOV-01). Answers keep a history table (`QualityAuditAnswerRevision`).
  - The adoption-undo endpoints take `@CurrentUser` and meta and write audit entries.
  - Physical deletion happens only through the retention job (QM-GOV-23).
  - Add a lint or test guard against `.delete(`/`deleteMany(` on quality models outside retention code.
- **Acceptance criteria:**
  - [ ] No user-initiated endpoint in the six modules issues a physical delete (test).
  - [ ] Undoing an adoption records the actor and reason in AuditLog.
  - [ ] Removed notification policies stay visible as "removed on <date> by <user>".
- **Related:** QM-GOV-02, -20, -23
- **Verified:** code-read

### QM-GOV-22 — Enforce referential integrity for cross-schema references or add orphan reconciliation
- **Severity:** Medium
- **Capability:** data integrity
- **Where:** `careflow-api/prisma/schema.prisma:17819` (`CqcEvidence.locationIds` uuid[]), `:17828` (`supersededById` no relation), `:17948,17952` (`locationId`, `leadReviewerId`), `:18068-18070` (`ownerId`, `assignedEmployeeIds[]`), `:18146,18154` (schedule `locationId`, `accountableUserId`), `:18235,18246,18248` (audit `locationId`, `auditorId`, `accountableUserId`), `:18310` (`assignedEmployeeId`), `:18374-18377` (notification `locationId`, `serviceUserId`, `incidentId`, `safeguardingCaseId`), `:18431-18433` (policy ids, explicit "no cross-schema FK"), `:15628,15631` (SurveyAction `ownerRoleId`/`ownerUserId`)
- **Current behaviour:** Every reference from the `quality` schema to locations, users, employees, service users, incidents, safeguarding cases and policies is a bare UUID, and array columns cannot carry FKs at all. Existence is checked only at write time (`assignees`, `assertActiveUser`). A later soft-delete, merge or hard-delete of a Location, employee or user leaves orphans that scope filters then hide or misattribute. For example, records for a deleted Location become invisible to every branch user but remain for company users.
- **Root cause:** Using Postgres schemas as module boundaries was taken to mean "no cross-schema FKs". Prisma supports cross-schema relations in one datasource (`schema.prisma:9`), and the `RoleTask.location` relation already crosses `identity` → `lookups`. No compensating integrity job exists.
- **Why it matters:** Governance reports silently drop or misattribute records, and nobody can prove a regulator-facing figure is complete.
- **Enterprise fix:**
  - Replace scalar ids with Prisma relations wherever the target is in the same database (location, user, employee, service user, incident, safeguarding case, policy), using `onDelete: Restrict` or `SetNull` deliberately.
  - Normalise uuid arrays into join tables (`CqcEvidenceLocation`, `ActionAssignee`).
  - For references that stay deliberately loose (polymorphic `sourceId`), add a nightly integrity job that reports orphans to an admin "data integrity" page.
  - The migration first runs an orphan report and fixes the orphans, then adds the constraints.
- **Acceptance criteria:**
  - [ ] Foreign keys exist for all listed columns, or each is documented as polymorphic and covered by the integrity job.
  - [ ] Deleting a Location with quality records is blocked, or the records are reassigned through a guided flow.
  - [ ] The integrity job reports zero orphans after migration.
- **Related:** QM-GOV-10, -24
- **Verified:** code-read

### QM-GOV-23 — Implement UK GDPR retention, subject access and redaction for personal data inside quality records
- **Severity:** High
- **Capability:** security / regulatory
- **Where:** `careflow-api/prisma/schema.prisma:18250-18251` (`auditedItemLabel/Value`, e.g. "Person supported: Jane Smith"), `:18033-18035,18039` (mock strengths/concerns/notes/check notes), `:18375-18394` (notification `serviceUserId`, `summary`, `actionsTaken`, `details` JSON, `submittedSnapshot`), `:17825-17826` (evidence notes/actions), `:17864-17879` (attachments); the only retention model in the platform is surveys (`schema.prisma:15113-15116`); no quality code mentions retention/SAR/redaction (grep)
- **Current behaviour:**
  - Quality records hold personal and special-category data in free text and JSON: names of people supported in audits, health details in notification summaries and snapshots, staff names in mock-inspection concerns, and attachments.
  - No retention period exists per record type, and no disposal job.
  - The SAR export does not include quality records, and no redaction exists for evidence packs and exports sent to inspectors or commissioners. Exports include attachments wholesale (`cqc-evidence-pack.service.ts:235`).
  - Soft-deleted evidence files remain on disk (QM-GOV-19).
- **Root cause:** Data protection was implemented per feature (surveys) rather than as a platform data-lifecycle service with classification per field.
- **Why it matters:**
  - UK GDPR storage limitation (Art. 5(1)(e)) and rights of access and erasure apply. The Records Management Code of Practice sets retention for care records.
  - Sending unredacted personal data in an evidence pack to a third party is a reportable breach risk.
  - Enterprise DPIAs will fail.
- **Enterprise fix:**
  - Add `DataClassification` metadata per model/field (PERSONAL, SPECIAL_CATEGORY, NONE), kept in code and enforced by tests.
  - Add `RetentionPolicy{recordType, trigger (closedAt/completedAt), period, action ANONYMISE/DELETE/REVIEW}` editable by admin, run by a `data-retention` job with legal-hold support (`LegalHold{recordType, recordId, reason}`).
  - Add a `SubjectAccessService` that collects all quality records referencing a service user or employee, through structured links rather than text search. That requires replacing `auditedItemValue` free text with structured `subjectType/subjectId`.
  - Add redaction in exports: a `redactionProfile` per export (inspector/commissioner/internal) that masks names and identifiers in PDFs/CSVs, with the export reason captured in ExportLog.
- **Acceptance criteria:**
  - [ ] Each quality model has a configured retention policy, and the job anonymises or deletes records past it unless on legal hold, with an audit entry per record.
  - [ ] A SAR for a service user returns every audit, notification, evidence and action record linked to them.
  - [ ] An evidence pack exported with the "external" profile contains no service-user names or identifiers (test on fixture data).
- **Related:** QM-GOV-19, -20, -21; NOT, EVD, AUD
- **Verified:** code-read

### QM-GOV-24 — Add indexes for the main governance query paths
- **Severity:** Low
- **Capability:** performance
- **Where:** `careflow-api/prisma/schema.prisma:18070` (`assignedEmployeeIds` queried with `has` in `cqc-mock-actions-my.controller.ts:59-62` and `cqc-mock-inspection.service.ts:1993-1997`, no GIN), `:17819` (`CqcEvidence.locationIds` queried with `has`/`hasSome`/`isEmpty` in `cqc-evidence.service.ts:139,157`, no GIN), `:18205` (template `locationIds`), `:18310,18321-18322` (`QualityAuditAction.assignedEmployeeId` no index), `:18246-18248,18272-18275` (`QualityAudit.auditorId`/`accountableUserId` no index; used for "My audits" and filters), `:18154,18164-18165` (schedule `accountableUserId`, `stoppedAt` no index; `sync()` filters `stoppedAt: null`), `:18059-18090` (no index on `ownerId`)
- **Current behaviour:** Array-containment filters and person filters run as sequential scans. The schema has no GIN index anywhere (grep `type: Gin`: none).
- **Root cause:** Indexes were added for status/due lists only, without reviewing the access patterns of "my" views and scope filters.
- **Why it matters:** "My actions", scope filtering and dashboards degrade linearly with history size. The effect is small today and significant for a multi-year enterprise dataset.
- **Enterprise fix:**
  - Add `@@index([assignedEmployeeIds], type: Gin)`, `@@index([locationIds], type: Gin)` on evidence and templates, and `@@index([assignedEmployeeId, status])`, `@@index([auditorId, status])`, `@@index([accountableUserId, status])`, `@@index([stoppedAt])` and `@@index([ownerId, status])`. These are superseded by join tables in QM-GOV-01 and QM-GOV-22.
  - Add an `EXPLAIN`-based performance test on seeded volume.
- **Acceptance criteria:**
  - [ ] EXPLAIN for the "my actions", "my audits" and evidence branch-scope queries shows index use on a 100k-row fixture.
  - [ ] Migration applied with `CREATE INDEX CONCURRENTLY`.
- **Related:** QM-GOV-22
- **Verified:** code-read

### QM-GOV-25 — Expose the governance domain through a versioned API, domain events and webhooks
- **Severity:** Medium
- **Capability:** core / platform
- **Where:** `careflow-api/src/main.ts` (no `enableVersioning` or `setGlobalPrefix`; grep confirms), webhooks only inbound for referrals (`careflow-api/src/referral-mailbox/connectors/inbound-webhook.ts`); quality services emit no events (no `EventEmitter2` in `src/cqc-*`, `src/quality-audits`)
- **Current behaviour:**
  - Routes are unversioned (`/cqc-mock-inspections`, ...).
  - Nothing tells other modules or external systems (BI, group intranet, commissioner portals) that an audit completed, an action went overdue or a notification was submitted.
  - Cross-module reactions are direct service calls (for example notification → incident sync, `cqc-notifications.service.ts:652,691`).
- **Root cause:** The API was designed for the admin SPA only. There is no event backbone or integration contract.
- **Why it matters:** Enterprise groups integrate quality data into Power BI and other group systems (`README.md:28`). Without versioning, renaming routes for multi-regulator support (QM-GOV-11) breaks clients. Without events, notifications and jobs (QM-GOV-03, -05) must poll.
- **Enterprise fix:**
  - Enable `VersioningType.URI` with `/v1`, keeping the unversioned routes as v1 aliases for a deprecation window.
  - Add a transactional outbox table (`DomainEvent`) written in the same transaction as data and audit (QM-GOV-20), dispatched to internal handlers (notifications, read-model refresh) and to `WebhookSubscription{url, secret, events[], active}` with HMAC signing, retries, a dead-letter queue and a delivery log.
  - Publish an OpenAPI contract per version.
  - Add a read-only reporting API with scoped API keys.
- **Acceptance criteria:**
  - [ ] All quality endpoints are reachable under `/v1/...`.
  - [ ] Completing an audit produces a `quality_audit.completed` event delivered to a subscribed webhook with a valid HMAC signature and retried on failure.
  - [ ] Events are not emitted when the transaction rolls back.
- **Related:** QM-GOV-03, -05, -16, -20
- **Verified:** code-read

### QM-GOV-26 — Add integration and permission tests for the quality module (beyond mocked Prisma)
- **Severity:** Medium
- **Capability:** testing
- **Where:** `careflow-api/src/cqc-mock-inspection/cqc-mock-inspection.service.spec.ts:113` (hand-built `prisma: any`), `careflow-api/src/quality-audits/quality-audits.service.spec.ts`; missing specs: `src/cqc-evidence/cqc-evidence.service.ts` (758 lines, no spec), `src/cqc-notifications/cqc-notifications.service.ts` (1,409 lines, no spec), `cqc-notification-policies.service.ts`, `quality-audit-templates.service.ts`, `quality-audit-schedules.service.ts` (only the util is tested); no controller/guard tests except `cqc-mock-actions-my.controller.spec.ts`; `careflow-api/test/` has no quality e2e, while `careflow-api/test/payroll-int/` + `test/jest-payroll-int.json` provide a real-DB harness; `careflow-admin/tests/e2e/` has only generic route sweeps
- **Current behaviour:**
  - Tests stub Prisma method by method, so scope `where` clauses, unique constraints, transactions, cascade deletes and array filters are never executed against Postgres.
  - The two largest services that handle statutory data have no unit tests at all.
  - No test asserts that each route requires the intended permission or that branch users are refused other branches.
- **Root cause:** The quality module never adopted the integration harness that payroll built. The test strategy relies on mocks, which cannot catch query-level defects such as QM-GOV-07 and QM-GOV-09.
- **Why it matters:** Scope and integrity defects reach production undetected. Enterprise security due diligence asks for evidence of authorisation testing.
- **Enterprise fix:**
  - Extend the payroll harness (`test/payroll-int/harness.ts`, `http-harness.ts`) into a shared `test/int` harness with a disposable Postgres (testcontainers), seeded org/branches/roles, and a jest project `quality-int`.
  - Write a permission matrix test that boots the Nest app and calls every quality route as each seeded role and scope, asserting 200/403/404, generated from controller metadata so new routes are covered automatically.
  - Add integration suites for scope, schedule progression job, action lifecycle, notification state machine, evidence attachments (including the static-path 404, QM-GOV-19) and audit atomicity.
  - Add Playwright journeys in the admin for mock inspection → action → staff completion → validation.
  - Add a CI gate with a coverage threshold per module.
- **Acceptance criteria:**
  - [ ] `npm run test:quality-int` runs against a real database in CI.
  - [ ] Every quality route appears in the permission matrix test, and adding a route without a decorator fails CI.
  - [ ] `cqc-evidence.service` and `cqc-notifications.service` reach at least 80% line coverage.
  - [ ] At least one admin e2e journey per module passes in CI.
- **Related:** QM-GOV-07, -09, -19, -20; UX
- **Verified:** code-read

### QM-GOV-27 — Make singleton settings explicit, versioned and race-safe
- **Severity:** Low
- **Capability:** configuration / data integrity
- **Where:** `careflow-api/prisma/schema.prisma:17984-17997` (`CqcMockInspectionSettings`, no unique key), `careflow-api/src/cqc-mock-inspection/cqc-mock-inspection.service.ts:2104-2108,2143-2155` (`findFirst orderBy createdAt` then `create` if absent)
- **Current behaviour:** Settings are "the oldest row". Two first saves at the same moment create two rows. Edits overwrite in place, with history only in AuditLog JSON. The settings are company-wide, with no per-regulator, per-service or per-framework variant.
- **Root cause:** An ad-hoc singleton pattern instead of a keyed, versioned configuration table.
- **Why it matters:** Settings can silently diverge or be lost, and nobody can see which version an inspection used except through its copied `checkScoring`.
- **Enterprise fix:** Fold the settings into the configuration layer (QM-GOV-17): a `QualitySetting{scopeType ORG/REGION/SERVICE, scopeId, frameworkId, key, value, version, effectiveFrom, createdBy}` with a unique key on `(scopeType, scopeId, frameworkId, key, version)`. Inspections store `settingsVersionId`. Upsert inside a transaction.
- **Acceptance criteria:**
  - [ ] Concurrent first saves produce exactly one current version.
  - [ ] Each inspection references the settings version it used.
  - [ ] Settings history is viewable in the UI.
- **Related:** QM-GOV-07, -17; SCO
- **Verified:** code-read

### QM-GOV-28 — Handle actions orphaned by cancelled mock inspections
- **Severity:** Low
- **Capability:** workflow / data integrity
- **Where:** `careflow-api/src/cqc-mock-inspection/cqc-mock-inspection.service.ts:1678-1697` (cancel only flips status), `careflow-api/src/cqc-mock-inspection/cqc-mock-actions-my.controller.ts:60-61` and `cqc-mock-inspection.service.ts:1993-1997` (cancelled inspections' actions hidden), `careflow-api/src/cqc-dashboard/cqc-dashboard.service.ts:387-395` (excluded from dashboard)
- **Current behaviour:**
  - Cancelling an in-progress inspection leaves its actions OPEN.
  - They disappear from staff "My CQC actions" and from the dashboard, but are never closed, cancelled or reassigned. Staff who already started work lose sight of it, and no one is told.
- **Root cause:** Action lifecycle is subordinate to the source record's lifecycle, with no explicit rule for source cancellation.
- **Why it matters:** Genuine improvement work identified in a part-completed inspection silently vanishes from governance view.
- **Enterprise fix:** With the unified Action model (QM-GOV-01), cancelling a source prompts the user to choose for each open action: keep (it becomes a standalone action with the source link marked cancelled), reassign, or cancel with reason. This writes `ActionEvent`s and notifies the assignees.
- **Acceptance criteria:**
  - [ ] Cancelling an inspection with open actions requires a decision for each action.
  - [ ] Kept actions remain visible to assignees and on dashboards.
  - [ ] Cancelled actions carry a reason and notify their assignees.
- **Related:** QM-GOV-01, -02; SCO
- **Verified:** code-read

---

## Out of scope / noticed elsewhere

- The Audits module is fully routed (`careflow-admin/src/router.tsx:2241-2249`), but the sidebar still shows "Audits" as a *planned* item linking to `/in-progress` (`careflow-admin/src/components/layout/Sidebar.tsx:750`, `planned()` at `:211-213`). Audit pages are unreachable from navigation (UX/AUD).
- Incidents "My Actions" filters by `user.employeeId` (`careflow-api/src/incidents/incidents.service.ts:5082`), which is populated only for Care app sessions (`careflow-api/src/common/decorators/current-user.decorator.ts:20-21`), yet the page is in the office sidebar (`Sidebar.tsx:697`). Office users likely always see an empty list (incidents).
- Policy document uploads are also stored under the public static `/uploads/` mount (`careflow-api/src/policies/policy-upload.util.ts:39`) and are not in the deny list (`careflow-api/src/main.ts:47-70`). This is the same exposure as QM-GOV-19 (policies).
- `DELETE /audit-logs` wipes the whole audit log (`careflow-api/src/audit-logs/audit-logs.controller.ts:37-45`, `audit-logs.service.ts:660-662`). It is environment-guarded by `assertFinancialResetEnvironment`, but no endpoint that erases an immutable audit trail should exist in a production build (platform security).
- Quality audits do not automatically create CQC evidence (`CqcEvidenceSourceType.AUDIT` exists at `careflow-api/prisma/schema.prisma:17687-17698`, but the only creators are `cqc-evidence.service.ts:364` and `cqc-survey-evidence.service.ts:616`) (AUD/EVD).
- The CQC statutory notification email kind is still `toBuild` (`careflow-api/src/message-delivery/message-kinds.ts:57`) (NOT).
