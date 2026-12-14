# Quality module — UX, accessibility, responsive, consistency and frontend code health review (area UX)

## Area overview

The quality module UI is six React feature folders under `careflow-admin/src/features`, each with its own `api.ts` / `hooks.ts` (react-query) / `labels.ts` / `help.tsx` and pages, mounted as flat routes under `appShellRoute` in `careflow-admin/src/router.tsx`:

- **Mock CQC inspection** (`cqc-mock-inspection`, ~7.4k lines incl. tests): list `pages/MockInspectionsPage.tsx`, workspace `pages/MockInspectionPage.tsx` (key-question cards → statement nav → `components/StatementPanel.tsx` → `components/StatementChecks.tsx` Met/Partially met/Not met checks, evidence list, improvement actions `components/ActionsSection.tsx`, comparison `components/ComparisonCard.tsx`, evidence pack `components/EvidencePackDialog.tsx`), ready-made library `pages/ReadyMadeInspection(s)Page.tsx`, settings `pages/MockInspectionSettingsPage.tsx`, and the staff worklist `my-actions/MyCqcActionsPage.tsx` (`/my-cqc-actions`, `router.tsx:2930`). Routes `router.tsx:2299-2333`.
- **CQC evidence** (`cqc-evidence`): `pages/CqcEvidencePage.tsx` (tiles, key-question coverage cards, filterable table) with `EvidenceFormDialog.tsx` and `EvidenceDetailDialog.tsx`; route `router.tsx:2209-2221` (search params `add`, `open`, `from`).
- **CQC dashboard and reports** (`cqc-dashboard`): `pages/CqcDashboardPage.tsx`, `pages/CqcReportsPage.tsx` (recharts); routes `router.tsx:2224-2236`.
- **CQC notifications** (`cqc-notifications`): list `pages/CqcNotificationsPage.tsx` (summary cards, Notifications / Possible notifications tabs), detail/workflow `pages/CqcNotificationPage.tsx` (843 lines: form, read-only view, record panel, status dialogs `components/StatusDialogs.tsx`); routes `router.tsx:2335-2347`.
- **Quality audits** (`quality-audits`): dashboard / My audits `pages/AuditDashboardPage.tsx`, audit `pages/AuditPage.tsx` + `components/StandardRow.tsx`, templates + wizard, schedules, reports; routes `router.tsx:2238-2296`.
- **Compliance dashboard** (`compliance/pages/ComplianceDashboardPage.tsx`, `/compliance`): aggregates staff, training, policies, safeguarding, incidents, complaints and care records via other features' hooks.

Navigation is a hand-maintained array in `careflow-admin/src/components/layout/Sidebar.tsx:750-812` (Governance section). Shared shell: `components/layout/AppLayout.tsx` (sidebar rail 76px + optional pinned page panel 268px at ≥lg, off-canvas below lg — `Sidebar.tsx:1686-1694, 1821`). Every page uses `PageHeader` from `shared/ui/page-elements.tsx` except the audit page and template wizard, which hand-roll a primary-coloured banner. Forms are built from native `<select>`s styled with a class string borrowed from the complaints feature (`features/complaints/components/FeedbackFormDialog.tsx:44-47`) and labels with an ⓘ tooltip (`cqc-mock-inspection/components/InfoTip.tsx`) imported by five features. Data fetching is per-feature query-key factories with ad-hoc invalidation (`cqc-mock-inspection/hooks.ts:38-55,182-189`, `cqc-evidence/hooks.ts:16-55`, `cqc-notifications/hooks.ts:32-101`, `quality-audits/hooks.ts:39-93`, `cqc-dashboard/hooks.ts:4-16`) on a global client with `staleTime: 30_000`, `refetchOnWindowFocus: false` (`app/query-client.ts:21-35`). Unit tests exist for mock inspection, evidence, dashboard and audits (Vitest + RTL with router and API mocked); `cqc-notifications` and `compliance` have none; there is no Playwright journey and the axe scan route list contains no governance route (`tests/e2e/helpers/routes.ts:35-60`, `tests/e2e/a11y/axe-routes.spec.ts:16-28`).

---

### QM-UX-01 — Put Quality audits (and its sub-pages) into the navigation
- **Severity:** High
- **Capability:** UX
- **Where:** `careflow-admin/src/components/layout/Sidebar.tsx:211-213`, `careflow-admin/src/components/layout/Sidebar.tsx:750`, `careflow-admin/src/router.tsx:2238-2296`, `careflow-admin/src/router.tsx:2437`, `careflow-admin/src/features/quality-audits/pages/AuditDashboardPage.tsx:74-97`, `careflow-admin/src/features/search/catalog.generated.ts:337-372`
- **Current behaviour:** The sidebar entry "Audits" is `planned(...)` which hard-codes `href: '/in-progress'` and `planned: true` (`Sidebar.tsx:211-213, 750`). A registered manager clicking Governance → Audits lands on "Page in progress" even though nine working audit routes are registered (`router.tsx:2239-2296`: dashboard, My audits, reports, templates, new/edit template, schedules, audit). The audit dashboard header only offers "Schedule audit" / "Conduct audit" (`AuditDashboardPage.tsx:84-96`); no page links to Templates, Schedules, Reports or My audits (grep of `governance/audits` across `src` finds only breadcrumbs back to the dashboard and the generated search catalogue). The only way to reach them is typing a URL or the page search.
- **Root cause:** Navigation is a static, hand-curated list decoupled from the route registry; feature readiness is expressed as a per-item `planned` flag rather than derived from the routes/permissions that exist, and multi-page features have no module sub-navigation (local tabs) of their own.
- **Why it matters:** The quality-audit capability is effectively invisible; a buyer evaluating the product or a manager preparing for CQC will conclude audits do not exist. Schedules and reports — the governance evidence an inspector asks for — cannot be found.
- **Enterprise fix:** Generate nav entries from a single route manifest (path, title, permission, module, section, readiness) that both `router.tsx` and `Sidebar.tsx` consume, so a registered route cannot be shadowed by a "planned" stub. Add Governance → Audits group (Dashboard, My audits, Templates, Schedules, Reports) gated by `quality_audits.read/manage`. Add a shared `ModuleSubNav` (tab bar) rendered by every audits page (and CQC pages: Dashboard · Evidence · Mock inspections · Notifications · Reports · Settings) so sibling pages are one tap away. Add a unit test that every route under `/governance` is reachable from nav.
- **Acceptance criteria:**
  - [ ] Clicking Governance → Audits opens `/governance/audits`; no route registered in `router.tsx` is linked to `/in-progress`.
  - [ ] Templates, Schedules, Reports and My audits are reachable in ≤2 clicks from any audits page.
  - [ ] A test fails if a registered governance route has no nav entry or sub-nav entry.
- **Related:** QM-UX-28, AUD
- **Verified:** code-read + traced through call path
- **Lead check:** Confirmed in code: `Sidebar.tsx` links every CQC page but has no link to `/governance/audits`.

### QM-UX-02 — Make PageHeader stack responsively instead of crushing the title column
- **Severity:** High
- **Capability:** UX
- **Where:** `careflow-admin/src/shared/ui/page-elements.tsx:58-100`, `careflow-admin/src/features/cqc-mock-inspection/pages/MockInspectionPage.tsx:196-238`, `careflow-admin/src/features/cqc-mock-inspection/pages/MockInspectionsPage.tsx:38-64`, `careflow-admin/src/features/cqc-notifications/pages/CqcNotificationPage.tsx:668-701`, `careflow-admin/src/components/layout/AppLayout.tsx:19`
- **Current behaviour:** `PageHeader` lays out title and actions in one non-wrapping row: `flex items-start justify-between gap-4`, title column `min-w-0`, actions container `flex shrink-0 flex-wrap` (`page-elements.tsx:58-59, 88`), and the title is `truncate` (`:62`). Because the actions box is `shrink-0`, its flex basis is the max-content width of all buttons on one line, so `flex-wrap` never triggers; the title/description column absorbs all the shrinkage. On the mock inspection page a manager gets up to five `size="sm"` buttons (Download PDF, Evidence pack, Refresh evidence, Cancel inspection, Complete — `MockInspectionPage.tsx:196-222`). At 800px portrait the sidebar is off-canvas (`Sidebar.tsx:1693-1694`), content is 800 − 2×22px = 756px, header inner 716px; the buttons need roughly 600px, leaving ~100px for title + description (inferred from Tailwind sizes: `h-7 px-3 text-xs` + 16px icon per button, `gap-2`). The long description (`location · framework vN · started … · review period … to …`, `:228`) wraps into a ~100px column and the title truncates to a few characters. The same header is used by the notification detail page with four actions in READY state (`CqcNotificationPage.tsx:668-688`) and the list page with four (`MockInspectionsPage.tsx:38-64`).
- **Root cause:** The shared header has a single desktop layout with no breakpoint/container behaviour, no overflow menu for secondary actions, and pages pass every action as a top-level button with no priority.
- **Why it matters:** On the 10–11" tablets managers actually carry on a walk-round, the page identity (which inspection, which service, which period) becomes unreadable on every quality detail page — exactly the context needed when scoring.
- **Enterprise fix:** Rework `PageHeader` to (a) stack title above actions below a container width threshold (CSS container queries via `@tailwindcss/container-queries` or a `ResizeObserver` hook), (b) allow the title to wrap to two lines with a tooltip for the full text, and (c) accept `primaryAction` + `secondaryActions[]`, collapsing secondaries into a "More" `DropdownMenu` when they do not fit. Migrate the quality pages to declare one primary action (Complete / Record submission / Start) and move the rest into the menu. Add a Playwright visual check at 768, 834, 1024 and 1194px.
- **Acceptance criteria:**
  - [ ] At 768–834px the title and description of `/governance/mock-inspections/:id` render at full content width with no word broken onto its own line.
  - [ ] No header action box is wider than its container at any width ≥ 360px.
  - [ ] Secondary actions are reachable from a keyboard-operable "More" menu.
- **Related:** QM-UX-03, QM-UX-20
- **Verified:** code-read (widths inferred from class sizes)
- **Lead check:** Observed in the running app (6 Dec 2026, ~800px viewport): the mock inspection page title and meta text were squeezed into a narrow column beside the action buttons.

### QM-UX-03 — Drive the inspection workspace layout from container width, not viewport breakpoints
- **Severity:** High
- **Capability:** UX
- **Where:** `careflow-admin/src/features/cqc-mock-inspection/pages/MockInspectionPage.tsx:284, 291`, `careflow-admin/src/features/cqc-mock-inspection/components/StatementChecks.tsx:187-242`, `careflow-admin/src/components/layout/Sidebar.tsx:1686-1700, 1821`, `careflow-admin/tailwind.config.ts:17-20, 172`
- **Current behaviour:** At viewport ≥1024px (`lg`) the workspace becomes two columns `lg:grid-cols-[minmax(14rem,20rem)_1fr]` (`MockInspectionPage.tsx:291`) and each check row switches to `lg:flex-row` with an answer group that is `shrink-0` holding three `lg:min-w-[6rem]` buttons plus an "Action" button (`StatementChecks.tsx:187, 201-240`). But at ≥lg the sidebar is also docked (76px rail, +268px when the page panel is pinned — `Sidebar.tsx:1693, 1700, 1821`). On a 1024px landscape tablet with the panel unpinned: content 1024−76−44 = 904px; statement panel = 904 − 320 − 16 = 568px, minus `p-5` = 528px; answer group ≈ 300px (≈376px once answered, with the Action button) → question text gets ≈105–180px. With the panel pinned (or iPad Air/Pro landscape with pinned panel, content ≈ 800px) the question column collapses to near zero and the answer buttons overflow the card. This matches the hands-on observation of the assessment questions "squeezed into very narrow columns" (calculation inferred from class values). The key question grid also jumps to 5 columns at `lg` (`MockInspectionPage.tsx:284`) regardless of the space left.
- **Root cause:** Layout decisions use viewport media queries while the real available width is the main column after a variable-width sidebar and a fixed 14–20rem statement nav; Tailwind container queries are not installed (`tailwind.config.ts` plugins: only `animate`). Two fixed-width columns (sidebar + statement nav) are stacked before the content that most needs width.
- **Why it matters:** The scoring screen is the core of the mock inspection journey; on tablets in landscape the questions — the thing being answered — become unreadable, so managers revert to paper.
- **Enterprise fix:** Add `@tailwindcss/container-queries`; make the workspace a `@container` and switch to two columns only at `@4xl` (≥56rem of container); make the statement nav collapsible (a drawer / select of statements on narrow containers, with prev/next statement buttons); make the check row stack answers below the text until `@2xl`, and let the answer group shrink (`flex-wrap`, no `min-w-[6rem]` below `@3xl`). Apply the same container-driven rules to `AuditPage` (`lg:grid-cols-[1fr_18rem]`) and the notification detail (`lg:grid-cols-[minmax(0,1fr)_18rem]`). Add Playwright screenshots for 1024/1180/1194 landscape with panel pinned and unpinned.
- **Acceptance criteria:**
  - [ ] At 1024×768 with the page panel pinned, every check question renders at ≥ 320px text width and no answer button overflows its card.
  - [ ] The statement list remains reachable on narrow containers (drawer or select) with "Next statement" navigation.
  - [ ] Layout changes are driven by container width (verified by rendering the workspace inside a 600px container at 1440px viewport).
- **Related:** QM-UX-02, QM-UX-20
- **Verified:** code-read (widths inferred from class values)
- **Lead check:** Observed in the running app (6 Dec 2026, ~800px viewport): assessment question text wrapped to two or three words per line beside the Met / Partially met / Not met buttons.

### QM-UX-04 — Make the ⓘ help usable on touch screens and for assistive tech
- **Severity:** High
- **Capability:** accessibility
- **Where:** `careflow-admin/src/features/cqc-mock-inspection/components/InfoTip.tsx:14-44, 47-69`, `careflow-admin/src/shared/ui/page-elements.tsx:64-81`, consumers in all six features (e.g. `cqc-mock-inspection/pages/MockInspectionPage.tsx:243-282`, `cqc-notifications/pages/CqcNotificationsPage.tsx:210-211`, `quality-audits/pages/AuditDashboardPage.tsx:127-130`)
- **Current behaviour:** All explanatory content (`HELP.*` in each `help.tsx` — scoring method, statuses, the 24-hour notification target, review windows) lives in Radix `Tooltip`s. `InfoTip` cancels the click (`onClick` → `preventDefault` + `stopPropagation`, `InfoTip.tsx:30-33`) and blocks focus-open unless the element is `:focus-visible` (`:24-29`). Radix Tooltip ignores touch pointer hover, so on an iPad a tap neither hovers, nor focus-opens (a tap is not `:focus-visible`), nor clicks: the help never appears. The trigger is a bare 14px icon (`h-3.5 w-3.5`, no padding, `:21, 35`). Tooltip content is not reachable for screen-reader users beyond the `aria-label="About …"` (the content is not referenced by `aria-describedby` when closed). Even the field-level `FieldWithInfo` puts the help only in the tooltip (`:47-69`), so form help text is unavailable on touch.
- **Root cause:** Help is modelled as hover-only decoration (Tooltip) instead of a disclosure/toggletip pattern; one feature's private component became the module-wide help primitive.
- **Why it matters:** Managers on tablets lose all guidance on how scores, ratings, deadlines and statuses work — the very explanations written to make the CQC method understandable. It also fails WCAG 2.2 expectations for content on hover/focus being available to all input modalities (1.4.13 / 2.1.1 practice).
- **Enterprise fix:** Create `shared/ui/toggletip.tsx` built on Radix `Popover` (opens on click/tap/Enter/Space, closes on Escape/outside tap, 24×24 minimum target with 44×44 hit area on coarse pointers, `aria-expanded`, content in a live region on open). Replace `InfoTip` and the `PageHeader` info button with it. For `FieldWithInfo`, render short help as persistent hint text linked via `aria-describedby` and keep long help in the toggletip. Migrate all imports from `cqc-mock-inspection/components/InfoTip`.
- **Acceptance criteria:**
  - [ ] On a touch device (Playwright `hasTouch`), tapping any ⓘ opens its content; tapping elsewhere closes it.
  - [ ] Keyboard Enter/Space toggles it; Escape closes and returns focus.
  - [ ] Each form field's hint is announced by a screen reader as its description.
- **Related:** QM-UX-19, QM-UX-22
- **Verified:** code-read (Radix touch behaviour inferred from library design)

### QM-UX-05 — Protect unsaved work across the quality module
- **Severity:** High
- **Capability:** UX
- **Where:** `careflow-admin/src/features/cqc-mock-inspection/pages/MockInspectionPage.tsx:159-162, 300-305, 325-327`, `careflow-admin/src/features/cqc-mock-inspection/components/StatementPanel.tsx:240-251`, `careflow-admin/src/features/quality-audits/pages/AuditTemplateWizardPage.tsx:181-186, 456-461`, `careflow-admin/src/features/cqc-evidence/components/EvidenceFormDialog.tsx:145, 375`, `careflow-admin/src/features/cqc-notifications/pages/CqcNotificationPage.tsx:211-221, 640-646`, `careflow-admin/src/features/policies/components/PolicyUnsavedChangesGuard.tsx:9-37`
- **Current behaviour:** (1) Mock inspection: check answers and notes are local state in `StatementPanel` (`StatementPanel.tsx:240-243`), mounted with `key={statement.id}` (`MockInspectionPage.tsx:326`). Clicking another statement (`:304`) or key question (`pickKq`, `:159-162`) unmounts the panel and silently discards every answer and note not yet saved — a whole statement's walk-round notes are lost with one tap. Leaving the page loses them too. (2) Audit template wizard: "Back" in the banner and at step 0 navigates away (`AuditTemplateWizardPage.tsx:184, 459`) discarding an entire template with no prompt. (3) Evidence form dialog: Escape, overlay click or Cancel closes and the next open resets the form (`EvidenceFormDialog.tsx:83-100, 145, 375`). (4) Notification form tracks `dirty` (`CqcNotificationPage.tsx:219-221`) but only guards in-page status buttons via a toast (`:640-646`); sidebar navigation, breadcrumbs or closing the tab lose the edits. A working router-level guard pattern already exists (`PolicyUnsavedChangesGuard.tsx` using `useBlocker` with `enableBeforeUnload`) but no quality feature uses it.
- **Root cause:** No module-wide draft/unsaved-changes contract: each screen keeps edits in component state that dies on unmount, and the shared guard lives inside the policies feature rather than `shared/`.
- **Why it matters:** Lost inspection notes and audit templates mean repeated work and, worse, findings that never reach the record — a governance gap an inspector would question.
- **Enterprise fix:** Promote the guard to `shared/ui/unsaved-changes-guard.tsx` (router `useBlocker` + `beforeunload` + in-app dialog) and a `useDirtyRegistry()` context so nested panels can register dirtiness. In the mock workspace, intercept statement/KQ switches when the panel is dirty (Save / Discard / Stay), and persist in-progress answers to a draft store (sessionStorage keyed by inspection+statement, or server-side autosave as drafts — see QM-UX-21). Guard the wizard and evidence dialog (confirm on close when dirty). Cover with tests for each surface.
- **Acceptance criteria:**
  - [ ] Switching statement with unsaved answers prompts Save / Discard / Stay; Stay keeps all answers.
  - [ ] Navigating away (sidebar, breadcrumb, browser back, tab close) from a dirty notification, wizard or statement prompts before discarding.
  - [ ] Closing a dirty evidence dialog asks for confirmation.
- **Related:** QM-UX-21, SCO
- **Verified:** code-read + traced through call path

### QM-UX-06 — Give the compliance dashboard real error states and stop reporting failures as Green
- **Severity:** High
- **Capability:** data integrity
- **Where:** `careflow-admin/src/features/compliance/pages/ComplianceDashboardPage.tsx:51, 120-127, 158-318, 320-328, 401-406`, `careflow-admin/src/features/compliance/compliance-score.ts:18-30`
- **Current behaviour:** Each area reads `query.data` and `query.isLoading` only; `isError` is never read. When a source query fails, `data` is `undefined`, `n(undefined)` returns 0 (`:51`), and `ragFromCounts(0, 0)` returns `'GREEN'` (`compliance-score.ts:26-30`). So training (`:169-172`), policies (`:197`), incidents (`:254`), complaints (`:279`) and care records (`:301`) show green chips with zero counts, "Nothing needs attention right now" (`:404-405`) and a lower red-area count (`:324`). The overall score silently averages whatever areas returned. The page also claims "Every compliance area in one place" (`:334`) but has no area for CQC evidence, mock inspections, statutory notifications or quality audits.
- **Root cause:** The dashboard composes eight independent hooks with no per-source status model (loading / error / stale / no-permission), and the RAG helpers treat "no data" as "no problems".
- **Why it matters:** A registered manager can be told everything is green when the API failed — false assurance on the screen used for governance meetings.
- **Enterprise fix:** Introduce a typed `AreaStatus = 'loading' | 'error' | 'ok' | 'forbidden'` per area, render an error card with Retry (`refetch`) and exclude errored areas from the overall score with an explicit "N areas could not be loaded" banner; make `ragFromCounts` return `'NONE'` when inputs are absent. Better: replace the client fan-out with one server endpoint returning per-area results and per-area errors. Add CQC readiness (evidence gaps, overdue mock actions, overdue notifications) and quality audits (missed/overdue, compliance %) as areas.
- **Acceptance criteria:**
  - [ ] When any area's request fails, that card shows "Could not load" with Retry and no RAG chip; the overall score states it excludes it.
  - [ ] No area shows Green unless its data loaded successfully.
  - [ ] CQC and audit areas appear for users with the corresponding read permissions.
  - [ ] Unit tests cover error, loading and forbidden per area.
- **Related:** QM-UX-12, QM-UX-18, GOV
- **Verified:** code-read + traced through call path

### QM-UX-07 — Make list rows keyboard-operable links
- **Severity:** High
- **Capability:** accessibility
- **Where:** `careflow-admin/src/features/cqc-mock-inspection/pages/MockInspectionsPage.tsx:110-118`, `careflow-admin/src/features/cqc-notifications/pages/CqcNotificationsPage.tsx:231-239`, `careflow-admin/src/features/quality-audits/components/AuditTable.tsx:99-112`, `careflow-admin/src/features/quality-audits/pages/AuditSchedulesPage.tsx:149-155`
- **Current behaviour:** The mock inspection list and notification list open a record only through `<tr onClick>`; the title cell is a plain `<div className="font-medium text-primary">` (`MockInspectionsPage.tsx:118`, `CqcNotificationsPage.tsx:239`). Rows are not focusable and have no role or key handler, so keyboard, switch and screen-reader users cannot open any inspection or notification from the list. The audit table adds a real `<button>` in the title (`AuditTable.tsx:109-118`) but keeps the row click too (duplicate targets). Navigation uses `navigate()` from buttons rather than links, so middle-click / open-in-new-tab (common for managers comparing records) is impossible everywhere (also `AuditSchedulesPage.tsx:149-155`).
- **Root cause:** No shared data-table row pattern; each page hand-builds `<table>` markup and attaches behaviour to `<tr>`. The shared `DataTable` in `shared/ui/data-table.tsx` is not used by any quality feature.
- **Why it matters:** WCAG 2.1.1 (Level A) failure on the entry point of two core journeys; an enterprise accessibility audit would fail the module.
- **Enterprise fix:** Build (or extend `shared/ui/data-table.tsx` with) a `LinkRow` pattern: primary cell is a router `<Link>` to the record, the row's hover affordance uses a stretched-link (`after:absolute after:inset-0`) so the whole row is clickable without `onClick`. Migrate all quality tables to it.
- **Acceptance criteria:**
  - [ ] Tabbing through `/governance/mock-inspections` and `/governance/cqc-notifications` focuses each record's link; Enter opens it.
  - [ ] Ctrl/middle-click opens a record in a new tab.
  - [ ] axe and a keyboard Playwright test pass on both lists.
- **Related:** QM-UX-20, QM-UX-26
- **Verified:** code-read

### QM-UX-08 — Associate every label, hint and error with its control
- **Severity:** High
- **Capability:** accessibility
- **Where:** `careflow-admin/src/features/cqc-evidence/components/EvidenceFormDialog.tsx:179-183, 221-226, 280-281, 312-313, 368-372`, `careflow-admin/src/features/cqc-notifications/pages/CqcNotificationPage.tsx:93-127, 267-269`, `careflow-admin/src/features/complaints/components/FeedbackPickers.tsx:26-45, 68-87`, `careflow-admin/src/features/cqc-mock-inspection/components/StartInspectionDialog.tsx:380`, `careflow-admin/src/features/cqc-mock-inspection/components/ActionsSection.tsx:230`, `careflow-admin/src/features/quality-audits/pages/AuditTemplateWizardPage.tsx:440-444`, `careflow-admin/src/features/quality-audits/pages/AuditPage.tsx:348-352`, `careflow-admin/src/shared/ui/form-field.tsx:81-106`
- **Current behaviour:** `FieldWithInfo` renders `<label htmlFor={id}>`; several call sites point it at non-labelable elements: a `<div id="evidence-statements">` (`EvidenceFormDialog.tsx:221-226`), `<div id="evidence-covers">` (`:280-281`), `<div id="evidence-pairs">` (`:312-313`), and `<p id="evidence-type">` when editing (`:179-183`). `ServiceUserPicker`/`EmployeePicker` accept no `id` (`FeedbackPickers.tsx:26-45, 68-87`), so `FieldWithInfo id="cqcn-form-su"` (`CqcNotificationPage.tsx:267-269`) and the staff field label (`:93-127`) label nothing. Groups of checkboxes are not `fieldset`/`legend`-ed at the top level. Validation shows one string at the bottom of the dialog/page (`StartInspectionDialog.tsx:380`, `ActionsSection.tsx:230`, `EvidenceFormDialog.tsx:368-372`, `AuditTemplateWizardPage.tsx:440-444`, audit aside `AuditPage.tsx:348-352`), with no `role="alert"`, no focus move and no `aria-invalid` on the offending field. `aria-describedby` appears nowhere in the six features; `aria-invalid` only twice (`StatementChecks.tsx:265`, `StandardRow.tsx:133`). In the evidence dialog (scrolling body, `max-h-[90dvh]`) the error is below the fold on a tablet, so "Add evidence" appears to do nothing. Even the shared `FormField` renders `error` without linking it (`form-field.tsx:96-103`).
- **Root cause:** No form framework or field primitive that owns id generation and ARIA wiring; validation is imperative `setError(string)` per dialog rather than a schema producing per-field errors.
- **Why it matters:** Screen-reader users cannot tell what a field is or why save failed (WCAG 1.3.1, 3.3.1, 3.3.3, 4.1.2); sighted tablet users miss off-screen errors.
- **Enterprise fix:** Adopt `react-hook-form` + `zod` (or equivalent) with a shared `Field` primitive (`useId`, `<label>`, hint and error ids → `aria-describedby`, `aria-invalid`, `aria-required`) and `FieldGroup` (`fieldset/legend`) for checkbox/radio groups; pickers accept `id`/`aria-labelledby`. On submit, show an error summary (`role="alert"`, links to fields) and move focus to the first invalid field. Share zod schemas with API DTO rules where possible.
- **Acceptance criteria:**
  - [ ] Every control in the quality forms has an accessible name equal to its visible label (axe `label`, `label-title-only` pass).
  - [ ] Each validation failure sets `aria-invalid` on the field, shows its own message linked by `aria-describedby`, and focus moves to the first invalid field.
  - [ ] Errors are announced (error summary with `role="alert"`).
- **Related:** QM-UX-22, QM-UX-09
- **Verified:** code-read

### QM-UX-09 — Stop confirmation dialogs from offering actions the state does not allow
- **Severity:** Medium
- **Capability:** workflow
- **Where:** `careflow-admin/src/features/cqc-mock-inspection/pages/MockInspectionPage.tsx:216-221, 383-394, 171-186`, `careflow-admin/src/features/cqc-notifications/pages/CqcNotificationPage.tsx:648-652, 746-753`, `careflow-admin/src/features/quality-audits/pages/AuditPage.tsx:90-94, 353-360`
- **Current behaviour:** "Complete" is always offered on an in-progress inspection (`MockInspectionPage.tsx:216-221`). When statements are unscored the confirm dialog says "Score every statement before completing" but still renders an enabled "Complete" button (`:387-393`); pressing it calls the API and fails with a generic toast "Could not do that" (`:183-185`). Notifications show "Mark ready" in DRAFT (`CqcNotificationPage.tsx:648-652`) even while the page lists "Still needed before it is ready: …" (`:746-753`). Audits show "Complete audit" with unanswered standards and only report the problem after the server rejects (`AuditPage.tsx:90-94`).
- **Root cause:** Transition preconditions live only on the server; the UI does not receive or evaluate an "allowed transitions + blocking reasons" model, so buttons are rendered by status alone.
- **Why it matters:** Managers are invited into dead ends with vague errors, eroding trust in the workflow at the moment of sign-off.
- **Enterprise fix:** Have each detail endpoint return `transitions: [{ action, allowed, reasons[] }]` (computed by the same domain service that enforces them). Render disabled primary actions with the reasons inline (and as `aria-describedby`), and in the confirm dialog list the blocking items with links (e.g. jump to first unscored statement). Never show a confirm button for a disallowed transition.
- **Acceptance criteria:**
  - [ ] With unscored statements, "Complete" is disabled and states how many remain, with a "Go to next unscored" link.
  - [ ] "Mark ready" is disabled while `missing` is non-empty, listing the missing fields.
  - [ ] API errors on transitions show the server's reason, not "Could not do that".
- **Related:** SCO, NOT, AUD
- **Verified:** code-read

### QM-UX-10 — Apply one consistent policy for destructive and consequential actions
- **Severity:** Medium
- **Capability:** UX
- **Where:** `careflow-admin/src/features/cqc-mock-inspection/components/ActionsSection.tsx:448-456, 518-531, 268-285`, `careflow-admin/src/features/quality-audits/pages/AuditSchedulesPage.tsx:91-138, 162-172`, `careflow-admin/src/features/quality-audits/pages/AuditTemplateWizardPage.tsx:222-229, 276-283`, `careflow-admin/src/features/quality-audits/pages/AuditPage.tsx:257-268, 361-373`, `careflow-admin/src/features/cqc-mock-inspection/pages/MockInspectionPage.tsx:395-402`, `careflow-admin/src/shared/ui/inline-confirm.tsx:18-41`
- **Current behaviour:** Reopening a done improvement action is an instant checkbox untick (`ActionsSection.tsx:448-456`) — the completion note context is lost without confirmation; "Undo" of a staff completion recorded by the office is one click with no confirm (`:518-531`). Audit actions are ticked done/undone instantly without any note (`AuditPage.tsx:257-268`), while mock actions require a note (inconsistent rules for the same concept). Audit schedule frequency and accountable person are inline `<select>`s that save on every `change` (`AuditSchedulesPage.tsx:91-138`) — keyboard arrowing through options in some browsers fires a save per option and changes future due dates without confirmation. The template wizard deletes a section with all its standards in one tap, no undo (`AuditTemplateWizardPage.tsx:222-229, 276-283`). Two different confirmation patterns are mixed: popover `InlineConfirm` (delete action, cancel audit, stop schedule) and modal `AlertDialog` (cancel inspection, archive evidence).
- **Root cause:** No interaction guideline/component for "consequential change" (confirm, undo toast, or require reason), so each screen chose ad hoc.
- **Why it matters:** Accidental changes to schedules or action status alter governance records and future audit due dates; inconsistency forces managers to relearn each screen.
- **Enterprise fix:** Define three tiers in a shared kit: (1) reversible low-impact → immediate with Undo toast; (2) record-changing → `ConfirmDialog` (single modal pattern, focus on the safe option, describe consequences); (3) audit-trail-relevant (reopen, undo completion, stop schedule) → confirm with a required reason. Replace inline-saving selects with an explicit edit row (Edit → Save/Cancel). Retire `InlineConfirm` for destructive actions on touch (popovers are hard to hit on tablets).
- **Acceptance criteria:**
  - [ ] Reopening an action and undoing a completion require confirmation and a reason recorded in the audit log.
  - [ ] Changing a schedule's frequency requires an explicit Save and shows the new next-due date before saving.
  - [ ] Removing a wizard section offers Undo for at least 10 seconds.
  - [ ] All destructive confirmations use the same modal component.
- **Related:** AUD, GOV
- **Verified:** code-read

### QM-UX-11 — Replace per-feature cache invalidation with a cross-feature invalidation map
- **Severity:** Medium
- **Capability:** performance
- **Where:** `careflow-admin/src/features/cqc-mock-inspection/hooks.ts:182-189`, `careflow-admin/src/features/cqc-mock-inspection/my-actions/my-cqc-actions.ts:53, 63-74`, `careflow-admin/src/features/cqc-evidence/hooks.ts:50-55`, `careflow-admin/src/features/cqc-notifications/hooks.ts:91-102`, `careflow-admin/src/features/quality-audits/hooks.ts:80-93`, `careflow-admin/src/features/cqc-dashboard/hooks.ts:4-16`, `careflow-admin/src/app/query-client.ts:21-35`
- **Current behaviour:** The CQC dashboard/report keys `['cqc-dashboard', …]` are never invalidated by any mutation in the codebase (grep: only defined in `cqc-dashboard/hooks.ts`). With `staleTime: 30_000` and `refetchOnWindowFocus: false`, completing an inspection, submitting a notification or adding evidence then returning to the dashboard within 30s shows stale "Things to fix" and tiles, with `keepPreviousData`. Mock action writes (`useOnWrite`, `hooks.ts:182-189`) invalidate list and comparison but not My CQC actions (`['cqc-mock-inspections','my-actions']`); a staff member's "Mark as done" (`my-cqc-actions.ts:73`) invalidates only their own list, not the inspection detail. Evidence writes invalidate every `['cqc-mock-inspections']` query including the 30-minute framework and 5-minute templates/statement policies (`cqc-evidence/hooks.ts:53-54`) — over-invalidation. The CQC "Updated" stamp shows a date only (`CqcDashboardPage.tsx:104`), so staleness is invisible.
- **Root cause:** Query keys are owned per feature with no shared domain model of which entities feed which read models; invalidation is hand-written at each mutation.
- **Why it matters:** Managers act on out-of-date readiness numbers and duplicate work; over-invalidation causes unnecessary refetch on slow tablet connections.
- **Enterprise fix:** Create `shared/query/domain-keys.ts` describing entities (inspection, action, evidence, notification, audit) and the read models that depend on them; mutations call `invalidateDomain('action', {inspectionId})` which fans out (detail, list, my-actions, dashboard, reports, compliance). Optionally push server-sent events for multi-user freshness. Show "Updated hh:mm · Refresh" on dashboards.
- **Acceptance criteria:**
  - [ ] Completing an inspection, recording a notification submission, adding evidence or completing an audit causes the CQC dashboard/report and compliance dashboard to refetch on next view.
  - [ ] Office marking a staff action done updates `/my-cqc-actions` and vice versa without reload.
  - [ ] Evidence writes no longer invalidate framework/template queries.
- **Related:** QM-UX-12, EVD, GOV
- **Verified:** code-read + traced through call path

### QM-UX-12 — Standardise loading, error, empty and partial-failure states
- **Severity:** Medium
- **Capability:** UX
- **Where:** `careflow-admin/src/features/cqc-mock-inspection/pages/MockInspectionPage.tsx:411-418`, `careflow-admin/src/features/cqc-notifications/pages/CqcNotificationPage.tsx:834-842`, `careflow-admin/src/features/quality-audits/pages/AuditPage.tsx:39-45`, `careflow-admin/src/features/cqc-mock-inspection/components/ComparisonCard.tsx:138`, `careflow-admin/src/features/cqc-notifications/hooks.ts:55-61`, `careflow-admin/src/features/cqc-notifications/pages/CqcNotificationsPage.tsx:218-223`, `careflow-admin/src/features/cqc-dashboard/pages/CqcDashboardPage.tsx:107-108`, `careflow-admin/src/features/cqc-mock-inspection/my-actions/MyCqcActionsPage.tsx:243-248`
- **Current behaviour:** Some 22 places render a bare "Loading…" paragraph or table cell (grep across the six features) — no skeletons, no `role="status"` except My CQC actions (`MyCqcActionsPage.tsx:244`). Detail pages on error render only `<p className="p-6 text-destructive">` with no header, breadcrumb, back link or Retry (`MockInspectionPage.tsx:412-417`, `CqcNotificationPage.tsx:835-841`, `AuditPage.tsx:40-45`); a 404/403 is indistinguishable from a network failure. The comparison card silently returns `null` on error (`ComparisonCard.tsx:138`) — the section disappears. The notification list has no `keepPreviousData` (`cqc-notifications/hooks.ts:55-61`), so each keystroke in search swaps the table for "Loading…" (`CqcNotificationsPage.tsx:218-223`); conversely evidence, dashboard and audits keep previous data with no "updating" indicator, so filtered results momentarily show the old set without cue. No error offers Retry.
- **Root cause:** No shared async-boundary components (`QueryState`, skeletons, error panel with retry and status-specific copy); each page improvises.
- **Why it matters:** Users cannot tell failure from emptiness, and silent disappearance of sections (comparison) hides information an inspector would expect.
- **Enterprise fix:** Add `shared/ui/query-state.tsx` (`<QueryBoundary query skeleton={…} empty={…}>`) with: skeletons matching layout, `aria-busy` + polite live region, status-aware error panel (404 "not found / no access", 5xx with Retry), and a subtle "Updating…" indicator when `isFetching && isPlaceholderData`. Detail routes keep the PageHeader/breadcrumb in error state. Debounce search inputs (300ms) and use `keepPreviousData` consistently.
- **Acceptance criteria:**
  - [ ] Every quality page shows a skeleton while loading and an error panel with Retry on failure.
  - [ ] Opening a non-existent inspection/notification/audit id shows a "not found" page with a link back to the list.
  - [ ] The comparison section shows an error with Retry instead of disappearing.
  - [ ] Typing in notification search does not blank the table.
- **Related:** QM-UX-06, QM-UX-11
- **Verified:** code-read

### QM-UX-13 — Put filters, tabs and selection into the URL and carry context through deep links
- **Severity:** Medium
- **Capability:** UX
- **Where:** `careflow-admin/src/features/cqc-evidence/pages/CqcEvidencePage.tsx:190-219, 191-194`, `careflow-admin/src/features/cqc-dashboard/pages/CqcDashboardPage.tsx:19-25, 61, 144`, `careflow-admin/src/features/cqc-dashboard/pages/CqcReportsPage.tsx:46-47`, `careflow-admin/src/features/cqc-notifications/pages/CqcNotificationsPage.tsx:70-75`, `careflow-admin/src/features/quality-audits/pages/AuditDashboardPage.tsx:42-46`, `careflow-admin/src/features/cqc-mock-inspection/pages/MockInspectionPage.tsx:139-142`, `careflow-admin/src/router.tsx:2215-2219`
- **Current behaviour:** All filters are `React.useState` — evidence (branch, statement, KQ, type, category, status, search, page; `CqcEvidencePage.tsx:196-203`), dashboard branch, reports branch/period, notifications status/type/overdue/search/tab, audit tab/filters/page, and the selected key question/statement in the inspection workspace. Back from a record resets the list; refresh resets the workspace to the first statement; nothing is shareable. Dashboard "Fix →" links go to bare list routes (`CqcDashboardPage.tsx:19-25, 144`) dropping the branch the manager chose and not pre-filtering to gaps/overdue. `?add=`/`?open=` on the evidence route initialise state once (`CqcEvidencePage.tsx:191-194`) and are never cleared, so refresh reopens the dialog.
- **Root cause:** TanStack Router search params are only used for the evidence deep-link entry; there is no convention that list/filter state is URL state.
- **Why it matters:** Managers triaging "things to fix" lose their place repeatedly; links cannot be sent to colleagues ("look at these 4 overdue notifications").
- **Enterprise fix:** Define `validateSearch` schemas (zod) for every quality list route (filters, tab, page, statement id) and drive state from `useSearch` / `navigate({search})`. Make dashboard attention items link with the right filters (`/governance/cqc-evidence?gaps=1&locationId=…`, `/governance/mock-inspections?actions=overdue`). Clear transient params (`add`, `open`) on dialog close with `replace`.
- **Acceptance criteria:**
  - [ ] Applying evidence filters, opening a record and pressing Back restores the same filtered list.
  - [ ] `/governance/mock-inspections/:id?statement=<id>` opens that statement.
  - [ ] Each dashboard "Fix" link lands on a list pre-filtered to the counted items for the selected branch.
- **Related:** QM-UX-14, EVD
- **Verified:** code-read

### QM-UX-14 — Honour the global location scope on every quality page
- **Severity:** Medium
- **Capability:** UX
- **Where:** `careflow-admin/src/features/locations/hooks/useGlobalLocationScope.ts:17-30`, `careflow-admin/src/features/compliance/pages/ComplianceDashboardPage.tsx:107-108`, `careflow-admin/src/features/cqc-mock-inspection/components/StartInspectionDialog.tsx:40-54`, `careflow-admin/src/features/cqc-dashboard/pages/CqcDashboardPage.tsx:60-62, 89-103`, `careflow-admin/src/features/cqc-evidence/pages/CqcEvidencePage.tsx:195-196, 282-301`, `careflow-admin/src/features/quality-audits/components/AuditFiltersBar.tsx:40, 47-60`
- **Current behaviour:** The header branch selector (`useGlobalLocationScope`) is used by 77 feature files including the compliance dashboard (`ComplianceDashboardPage.tsx:107-108`), but by none of the CQC or audit features. Each CQC/audit page has its own branch `<select>` starting at "All branches" (`CqcDashboardPage.tsx:61, 97`; `CqcEvidencePage.tsx:196, 294`; `AuditFiltersBar.tsx:54`), populated by `useBranchOptions` defined inside the start-inspection dialog (`StartInspectionDialog.tsx:40-54`). A manager who scoped the header to "Leeds" sees Leeds on Compliance, then organisation-wide numbers on CQC dashboard/evidence/audits, with the header still saying Leeds. The mock inspection and notification lists have no branch filter at all.
- **Root cause:** Two parallel scoping models; quality features predate or bypass the shared scope hook and re-implement branch options locally.
- **Why it matters:** Multi-branch managers misread organisation-wide figures as their branch's readiness.
- **Enterprise fix:** Make `useGlobalLocationScope` the single source; page-level branch selects become views of it (changing one updates the header) or are removed. Move `useBranchOptions` to `features/locations` and use it everywhere. Add branch filters to mock inspection and notification lists.
- **Acceptance criteria:**
  - [ ] With the header set to a branch, every quality page loads scoped to that branch and says so.
  - [ ] Changing the branch on any quality page updates the header scope.
  - [ ] Mock inspection and notification lists can be filtered by branch.
- **Related:** QM-UX-15, GOV
- **Verified:** code-read

### QM-UX-15 — Unify terminology and status vocabulary across the module
- **Severity:** Medium
- **Capability:** UX
- **Where:** `careflow-admin/src/features/cqc-mock-inspection/pages/MockInspectionsPage.tsx:89`, `careflow-admin/src/features/cqc-mock-inspection/components/StartInspectionDialog.tsx:202, 355`, `careflow-admin/src/features/cqc-evidence/pages/CqcEvidencePage.tsx:283-294, 439`, `careflow-admin/src/features/cqc-dashboard/pages/CqcDashboardPage.tsx:94-97, 245-247`, `careflow-admin/src/features/cqc-notifications/labels.ts:5-12`, `careflow-admin/src/features/cqc-notifications/pages/CqcNotificationsPage.tsx:206`, `careflow-admin/src/features/quality-audits/labels.ts:29-33`, `careflow-admin/src/features/quality-audits/components/AuditTable.tsx:358`, `careflow-admin/src/features/cqc-mock-inspection/components/StatementChecks.tsx:17-21`
- **Current behaviour:** The same concept is called "Service" (mock list column `MockInspectionsPage.tsx:89`, start dialog `StartInspectionDialog.tsx:355`, evidence filter label `CqcEvidencePage.tsx:284`), "branch" (option text "Every branch" on the same evidence control `:294`, dashboard `aria-label="Branch"`, notifications column), "Covers" (evidence column `:439`) and "location" (data model). Notification states are "Ready to submit"/"Submitted" (`labels.ts:5-12`) but the dashboard says "to send"/"sent" (`CqcDashboardPage.tsx:245-247`). Checks are "Met / Partially met / Not met" in mock inspections (`StatementChecks.tsx:17-21`) and "Compliant / Partially compliant / Not compliant" for audit levels (`quality-audits/labels.ts:29-33`), with the table shortening to "Partially" (`AuditTable.tsx:358`). Search behaves three ways: live per keystroke (evidence, notifications) vs submit button (audits, `AuditDashboardPage.tsx:99-125`).
- **Root cause:** No product glossary or shared label module; each feature owns its strings.
- **Why it matters:** Inspectors and managers need one vocabulary; mixed terms ("service" vs "branch") cause misinterpretation of scope on regulatory screens.
- **Enterprise fix:** Publish a glossary (location = "Service" in CQC context or "Branch" — decide once) and move user-facing domain labels to `shared/i18n/quality.ts` (also enabling future localisation). Lint for banned synonyms in the quality folders. Pick one search interaction (debounced live) for all lists.
- **Acceptance criteria:**
  - [ ] One term for a location is used in all quality labels, columns and options.
  - [ ] Notification status words are identical on the list, detail, dashboard and reports.
  - [ ] All quality lists search the same way.
- **Related:** QM-UX-14
- **Verified:** code-read

### QM-UX-16 — Fix ARIA widget misuse (tabs, radios, buttons, nesting)
- **Severity:** Medium
- **Capability:** accessibility
- **Where:** `careflow-admin/src/features/quality-audits/pages/AuditDashboardPage.tsx:134-158`, `careflow-admin/src/features/quality-audits/pages/AuditReportsPage.tsx:80-100`, `careflow-admin/src/features/cqc-mock-inspection/pages/MockInspectionSettingsPage.tsx:106-117`, `careflow-admin/src/features/cqc-notifications/pages/CqcNotificationsPage.tsx:146-158`, `careflow-admin/src/features/cqc-mock-inspection/my-actions/MyCqcActionsPage.tsx:273-278`, `careflow-admin/src/features/cqc-mock-inspection/components/StatementChecks.tsx:202-225`, `careflow-admin/src/features/cqc-mock-inspection/components/StatementPanel.tsx:349-367`, `careflow-admin/src/features/quality-audits/components/StandardRow.tsx:77-96`, `careflow-admin/src/features/quality-audits/pages/AuditTemplateWizardPage.tsx:223-230`, `careflow-admin/src/features/quality-audits/components/AuditTimeline.tsx:146-156`, `careflow-admin/src/features/cqc-mock-inspection/components/ActionsSection.tsx:487-548`, `careflow-admin/src/features/cqc-mock-inspection/components/ActionsSection.tsx:142-148`
- **Current behaviour:** Three hand-rolled `role="tablist"`/`role="tab"` widgets (audit dashboard, audit reports, CQC settings) have no `tabpanel`, no `aria-controls`, no arrow-key roving and every tab in the Tab order; the audit tablist also contains an InfoTip button (`AuditDashboardPage.tsx:157`), invalid tablist content. Radix `Tabs` on notifications and My CQC actions are used without `TabsContent`, so triggers control nothing (no `TabsContent` in either file). Four `role="radiogroup"` button sets (checks, score, standards, wizard area) have no roving tabindex/arrow keys and allow "click again to clear" which radios cannot express. Timeline months are `<button>`s that do nothing (`AuditTimeline.tsx:146-156`, `cursor-default`). A `<button>Undo</button>` sits inside a `<label>` wrapping a checkbox (`ActionsSection.tsx:487-531`), interactive content inside label. `Badge` renders a `<div>` (`shared/ui/badge.tsx`) placed inside `<p>` (`ActionsSection.tsx:142-148`), invalid nesting.
- **Root cause:** Interactive patterns are re-implemented per page instead of using the Radix primitives (`Tabs`, `RadioGroup`, `ToggleGroup`) already in the stack.
- **Why it matters:** Screen-reader and keyboard users get announced widgets that do not behave as announced (WCAG 4.1.2), and keyboard effort multiplies across 20–30 checks per statement.
- **Enterprise fix:** Replace custom tablists with `shared/ui/tabs` including `TabsContent`; replace answer groups with Radix `ToggleGroup type="single"` (supports deselect, arrow keys, `aria-pressed`) or `RadioGroup` plus an explicit "Clear" control; render timeline months as non-interactive list items or make them filter the table; move Undo out of the label; make `Badge` a `<span>`.
- **Acceptance criteria:**
  - [ ] axe reports no `aria-required-children`, `nested-interactive` or invalid role violations on quality routes.
  - [ ] Arrow keys move between answer options and tabs; Tab moves to the next group.
  - [ ] Each tab trigger controls a tabpanel.
- **Related:** QM-UX-21, QM-UX-26
- **Verified:** code-read

### QM-UX-17 — Give charts text alternatives and stop reusing RAG colours for categories
- **Severity:** Medium
- **Capability:** accessibility
- **Where:** `careflow-admin/src/features/cqc-dashboard/pages/CqcReportsPage.tsx:35-41, 335-352, 416-435, 453-464, 486-541`, `careflow-admin/src/features/quality-audits/pages/AuditReportsPage.tsx:128-183`, `careflow-admin/src/features/quality-audits/components/AuditTimeline.tsx:105-110, 146-156`, `careflow-admin/src/features/quality-audits/components/AuditTable.tsx:215-226`
- **Current behaviour:** Bar charts for evidence added, actions raised/done and notifications per month (`CqcReportsPage.tsx:335-352, 416-435, 453-464`) and the audit report charts have no table, summary or `aria-label` — screen-reader users get nothing; only the KQ line chart has an adjacent table. Key-question lines use semantic status colours: Safe = destructive red, Responsive = warning amber (`:35-41`), implying Safe is "bad". The caption says "actions raised (amber) and actions done (green)" (`:435`) — colour-only. The timeline encodes missed/due/done as a single circle colour (`AuditTimeline.tsx:105-110`). Audit results use the same CheckCircle icon in three colours for compliant/partial/not compliant (`AuditTable.tsx:215-226`) — colour is the only level cue outside the Completed tab.
- **Root cause:** Charts are composed directly from recharts with no shared accessible chart wrapper or categorical palette distinct from status tokens.
- **Why it matters:** Fails WCAG 1.1.1 and 1.4.1; misleading colour semantics on regulatory reports printed for governance meetings.
- **Enterprise fix:** Create `shared/ui/chart` wrapper: `role="img"` + generated summary, a "View as table" toggle (also printed), categorical palette tokens (`--chart-1..6`) separate from status tokens, and pattern/shape differentiation for series. Add text level labels (or distinct icons) in `ResultCell` and textual counts in timeline items.
- **Acceptance criteria:**
  - [ ] Every chart has a data table alternative available to keyboard and screen-reader users and in print.
  - [ ] Key question series no longer use destructive/warning/success colours.
  - [ ] No status in timeline, ResultCell or legends is conveyed by colour alone.
- **Related:** EVD, AUD
- **Verified:** code-read

### QM-UX-18 — Use design tokens with AA contrast on the compliance dashboard
- **Severity:** Medium
- **Capability:** accessibility
- **Where:** `careflow-admin/src/features/compliance/pages/ComplianceDashboardPage.tsx:76, 87-89, 367, 376, 397, 412`, `careflow-admin/src/features/compliance/compliance-score.ts:10-15`, `careflow-admin/src/styles/globals.css:38-47`, `careflow-admin/src/shared/ui/badge.tsx:38-41`
- **Current behaviour:** The compliance dashboard bypasses the theme tokens and hard-codes Tailwind palette classes: warning stat values are `text-amber-600` (`:88`) — #d97706 on white is about 3.2:1, below the 4.5:1 AA minimum for its `text-sm` text; bars `bg-emerald-500 / bg-amber-500 / bg-red-500` (`:76`); headings `text-red-600` (`:367, 376`); dots `bg-red-500 / bg-amber-500` (`:412`). These do not follow the dark-mode tokens defined in `globals.css` (`--warning` etc., `:42-47`), unlike the rest of the module which uses `text-warning`. Separately, `Badge size="sm"` is `text-[10px]` (`badge.tsx:38`) and is used for ratings and statuses across all quality tables — very small on tablets.
- **Root cause:** No lint rule preventing raw palette colours in feature code; status colours not centralised.
- **Why it matters:** Text fails WCAG 1.4.3; colours diverge between dashboards that a manager reads side by side.
- **Enterprise fix:** Replace raw classes with status tokens (`text-warning`, `bg-success`, …) via a shared `StatusTone` map used by `RagChip`, badges and bars; add an ESLint/Tailwind rule forbidding `*-red-*|*-amber-*|*-emerald-*` in `src/features`; set badge `sm` to ≥ 11–12px with tablet-friendly height.
- **Acceptance criteria:**
  - [ ] All text on `/compliance` meets 4.5:1 (axe `color-contrast` passes in light and dark).
  - [ ] No raw palette colour classes remain in the six quality features.
  - [ ] Badge text is ≥ 11px.
- **Related:** QM-UX-06, QM-UX-17
- **Verified:** code-read (contrast ratio computed from Tailwind amber-600 #d97706)

### QM-UX-19 — Meet touch-target size for tablet use
- **Severity:** Medium
- **Capability:** accessibility
- **Where:** `careflow-admin/src/features/cqc-mock-inspection/components/InfoTip.tsx:21, 35`, `careflow-admin/src/features/cqc-evidence/components/EvidenceFormDialog.tsx:230-240, 295-305`, `careflow-admin/src/features/cqc-notifications/pages/CqcNotificationPage.tsx:375-380`, `careflow-admin/src/features/cqc-mock-inspection/components/ActionsSection.tsx:204-210, 259-284, 488-495`, `careflow-admin/src/features/quality-audits/pages/AuditTemplateWizardPage.tsx:217-283`, `careflow-admin/src/shared/ui/button.tsx:38, 42`
- **Current behaviour:** The ⓘ triggers are 14×14px with no padding. Statement checkboxes in the evidence form are `h-3.5 w-3.5` in `text-xs` labels on a `gap-y-1` grid (`EvidenceFormDialog.tsx:230-240`) — rows ≈16px tall with 4px spacing, so adjacent targets are inside the 24px circle (fails WCAG 2.5.8). Branch checkboxes (`:295-305`), "who else has been told" checkboxes (`CqcNotificationPage.tsx:375-380`) and native action "done" checkboxes (`ActionsSection.tsx:488-495`, default ~13px) are similar. The assignee remove "×" is ≈16px (`ActionsSection.tsx:204-210`). Edit/Delete use `icon-sm` (28px) and the wizard's move/delete stacks are 28px buttons with 0px gap (`AuditTemplateWizardPage.tsx:262-283`). `size="sm"` buttons are 28px tall (`button.tsx:38`) and are the default for most quality actions.
- **Root cause:** Desktop-first density with no coarse-pointer sizing tokens in the design system.
- **Why it matters:** Mis-taps on a walk-round (e.g. Delete instead of Move down) and failure of WCAG 2.5.8 on several controls.
- **Enterprise fix:** Add `@media (pointer: coarse)` sizing in the button/checkbox/toggle primitives (min 44×44 hit area, visible size can stay compact via padding); use shared `Checkbox` (Radix) with a 24px minimum and full-row labels; space destructive icons away from frequent ones and move reorder/delete into a row menu on touch.
- **Acceptance criteria:**
  - [ ] Every interactive target on quality routes is ≥ 24×24px or meets the spacing exception (automated check).
  - [ ] On coarse pointers, buttons, checkboxes and toggles have ≥ 44px hit areas.
- **Related:** QM-UX-04, QM-UX-10
- **Verified:** code-read

### QM-UX-20 — Design responsive tables (priority columns / cards) instead of horizontal scroll
- **Severity:** Medium
- **Capability:** UX
- **Where:** `careflow-admin/src/features/quality-audits/components/AuditTable.tsx:262-268`, `careflow-admin/src/features/cqc-mock-inspection/pages/MockInspectionsPage.tsx:85-93`, `careflow-admin/src/features/cqc-evidence/pages/CqcEvidencePage.tsx:435-444`, `careflow-admin/src/features/cqc-notifications/pages/CqcNotificationsPage.tsx:202-216`, `careflow-admin/src/features/quality-audits/pages/AuditSchedulesPage.tsx:58-67`, `careflow-admin/src/features/quality-audits/components/AuditTimeline.tsx:128-129`, `careflow-admin/src/features/cqc-dashboard/pages/CqcReportsPage.tsx:256-266`
- **Current behaviour:** Tables have 7–9 columns (audits: 9, `AuditTable.tsx:262-264`) inside `overflow-x-auto` wrappers. At 768–834px they scroll horizontally with no sticky identifying column, no scroll affordance, and the scroll containers are not focusable (axe `scrollable-region-focusable`); the first column has `min-w-[14rem]`/`[16rem]` making the rest go off-screen. The audit timeline forces `min-w-[56rem]` (`AuditTimeline.tsx:129`). The reports table has 7 rating columns of badges. Empty header cells (`''`) for action columns have no accessible name (`AuditSchedulesPage.tsx:62`, `CandidatesTable.tsx:33`).
- **Root cause:** Desktop table markup reused unchanged at every width; no responsive table component.
- **Why it matters:** On tablets, status, due date and person — the triage columns — are off-screen, so managers cannot scan what needs doing.
- **Enterprise fix:** In the shared table component, support column priorities (hide low-priority columns below container widths), sticky first column, focusable scroll region with visible shadow affordance, and a card/list rendering for narrow containers. Name action columns ("Actions", visually hidden). Make the timeline a scroll-snap strip or a compact 6-month view on narrow widths.
- **Acceptance criteria:**
  - [ ] At 768px, each quality list shows record, status and due/date without horizontal scrolling.
  - [ ] Remaining columns are reachable via a focusable scroll region or expanded row.
  - [ ] All `<th>` have accessible names.
- **Related:** QM-UX-07, QM-UX-02
- **Verified:** code-read

### QM-UX-21 — Converge the two checklist-answering interaction models
- **Severity:** Medium
- **Capability:** UX
- **Where:** `careflow-admin/src/features/cqc-mock-inspection/components/StatementChecks.tsx:17-21, 45-68, 168-317`, `careflow-admin/src/features/cqc-mock-inspection/components/StatementPanel.tsx:247-272, 391-393`, `careflow-admin/src/features/quality-audits/components/StandardRow.tsx:10-13, 40-59, 84, 115-141`, `careflow-admin/src/features/quality-audits/pages/AuditPage.tsx:78-89, 218, 348-352`
- **Current behaviour:** Mock inspections: answers are held locally and saved per statement with an explicit "Save" (`StatementPanel.tsx:391-393`); there is no live preview of the resulting 1–4 score while answering — `scoreFromChecks` computes a score but only `.total` is used (`StatementPanel.tsx:250`), the rest is dead code. Audits: each Met/Not met click saves immediately (`AuditPage.tsx:79-81`) and `saving={answer.isPending}` disables every standard's buttons while any save is in flight (`AuditPage.tsx:218`, `StandardRow.tsx:84`) — on a slow tablet connection the whole audit freezes between taps; notes and summary save on blur with no "Saved/Saving" indicator (`StandardRow.tsx:55-59`, `AuditPage.tsx:82-89`) and failures appear in the aside far from the field (`AuditPage.tsx:348-352`), which in single-column tablet layout is at the bottom of the page. The two components duplicate the same visual pattern with different semantics (3 vs 2 answers, different notes rules).
- **Root cause:** Two features built the same "answer a checklist with notes" capability independently; no shared checklist component, autosave service or optimistic-update policy.
- **Why it matters:** Managers who do both audits and mock inspections face opposite save behaviours (one loses data if they forget to Save, the other blocks between taps), increasing error and training cost.
- **Enterprise fix:** Build one `ChecklistItem` / `ChecklistSection` component (configurable answer set, required-note rule, actions slot) with a shared autosave hook: optimistic per-item updates, per-item pending state (not global), debounced note saves, visible "Saved · 10:42" / "Not saved — Retry" status beside each item, offline queue. Show live score preview computed by a shared scoring module (from the server's settings, not defaults). Use it in both features.
- **Acceptance criteria:**
  - [ ] Answering in either feature saves automatically with per-item status, and other items stay interactive while one saves.
  - [ ] The mock statement shows the score it will get as checks are answered, using the inspection's own settings.
  - [ ] A failed save shows its error next to the item with Retry.
- **Related:** QM-UX-05, QM-UX-23, SCO, AUD
- **Verified:** code-read

### QM-UX-22 — Build a shared quality UI kit instead of cross-feature imports
- **Severity:** Medium
- **Capability:** UX
- **Where:** `careflow-admin/src/features/complaints/components/FeedbackFormDialog.tsx:44-47`, `careflow-admin/src/features/cqc-mock-inspection/components/InfoTip.tsx:14, 47`, `careflow-admin/src/features/cqc-mock-inspection/components/StartInspectionDialog.tsx:40-54`, `careflow-admin/src/features/cqc-evidence/components/EvidenceFormDialog.tsx:9-12`, `careflow-admin/src/features/quality-audits/pages/AuditPage.tsx:102-125`, `careflow-admin/src/features/quality-audits/pages/AuditTemplateWizardPage.tsx:180-190`, `careflow-admin/src/features/cqc-notifications/pages/CqcNotificationPage.tsx:449-490`, `careflow-admin/src/shared/ui/form-field.tsx`, `careflow-admin/src/shared/ui/select.tsx`, `careflow-admin/src/shared/ui/status-stepper.tsx:29`
- **Current behaviour:** Across the six features there are 23 imports from `features/complaints` (mostly the `feedbackSelectClass`/`feedbackTextareaClass` strings) and 32 from `features/cqc-mock-inspection` by sibling features (InfoTip, FieldWithInfo, `useBranchOptions` exported from a dialog file, `RATING_LABEL`, `CATEGORY_LABEL`, `ComparisonDetails`) (grep counts). Native `<select>`s styled by string are used for every filter and form field, while staff pickers use the Radix `Combobox` (`ActionsSection.tsx:182-195`) — two picker idioms in one dialog. Shared primitives exist and go unused: `FormField`, `Select`, `DataTable`, `StatusStepper` (none imported by the quality features). The audit page and wizard hand-roll primary-coloured banners instead of `PageHeader` (no breadcrumb, different h1 style — `AuditPage.tsx:109-125`, `AuditTemplateWizardPage.tsx:181-190`); notifications hand-roll a stepper (`CqcNotificationPage.tsx:449-490`).
- **Root cause:** No module-level design system layer; features grew by borrowing from whichever sibling first built a pattern.
- **Why it matters:** Fixes (e.g. touch help, focus rings, error wiring) must be repeated per copy; refactoring complaints or mock inspection can break five other features; inconsistent look undermines an enterprise sale.
- **Enterprise fix:** Create `src/shared/quality/` (or extend `shared/ui`) with `Field`, `SelectField`, `Toggletip`, `LocationSelect` (+ `useLocationOptions` in `features/locations`), `StatusBadge` + label maps for ratings/categories, `ChecklistItem`, `DetailHeader`, `Stepper`. Add an ESLint `import/no-restricted-paths` rule forbidding feature→feature imports except via `shared/`. Migrate all quality pages.
- **Acceptance criteria:**
  - [ ] No file in the six quality features imports from `features/complaints` or from another quality feature's `components/`.
  - [ ] All quality detail pages use the same header component with breadcrumb.
  - [ ] Lint rule enforces the boundary in CI.
- **Related:** QM-UX-04, QM-UX-08, QM-UX-16
- **Verified:** code-read (counts from grep)

### QM-UX-23 — Remove client-side copies of server business rules and labels
- **Severity:** Low
- **Capability:** governance
- **Where:** `careflow-admin/src/features/quality-audits/components/AuditTable.tsx:209-212`, `careflow-api/src/quality-audits/quality-audit-schedule.util.ts:133-144`, `careflow-admin/src/features/cqc-mock-inspection/components/StatementChecks.tsx:40-68`, `careflow-admin/src/features/cqc-dashboard/labels.ts:3-17, 28-34`, `careflow-admin/src/features/quality-audits/labels.ts` (shortMonth), `careflow-admin/src/shared/lib/organisation-display-format.store.ts:149`, `careflow-admin/src/features/cqc-mock-inspection/hooks.ts:235-244, 264-278`
- **Current behaviour:** `levelOf` in `AuditTable.tsx:209-212` hard-codes 90/75 bands, duplicating `COMPLIANCE_BANDS` in the API (`quality-audit-schedule.util.ts:135`); if bands become configurable the table's tick colours disagree with the server's level. `scoreFromChecks` re-implements scoring "with the default settings" (`StatementChecks.tsx:40-44`) although inspections have their own settings. The dashboard hard-codes `NOTIFICATION_TYPE_LABEL` (`cqc-dashboard/labels.ts:11-17`) while the notifications feature reads type labels from the API (`useCqcNotificationTypes`); `KEY_QUESTION_LABEL` duplicates framework titles. `shortMonth` is implemented twice (dashboard and audits) next to `formatOrganisationMonthYear`. File download logic is duplicated (`saveFile` vs inline copy in `useDownloadMockInspectionPdf`, `hooks.ts:235-244` vs `264-278`).
- **Root cause:** Server responses do not carry derived values (level, label) for every place the UI needs them, so the UI recomputes.
- **Why it matters:** Silent drift between what the UI shows and what the record says.
- **Enterprise fix:** Return `level` on every audit row (current and previous), label maps from a `/quality/meta` endpoint (types, key questions, categories) cached long-term, and the computed score preview from a shared scoring package (published from the API into a workspace package used by both). Delete the duplicates; consolidate download helpers in `shared/lib/download.ts`.
- **Acceptance criteria:**
  - [ ] No numeric compliance/score thresholds exist in `careflow-admin/src/features`.
  - [ ] Notification type and key-question labels come from one source.
  - [ ] One download helper is used by all quality features.
- **Related:** QM-UX-21, AUD, SCO
- **Verified:** code-read

### QM-UX-24 — Use the organisation time zone consistently for dates entered and shown
- **Severity:** Medium
- **Capability:** data integrity
- **Where:** `careflow-admin/src/features/cqc-notifications/labels.ts:43-56, 58-62`, `careflow-admin/src/features/cqc-notifications/pages/CqcNotificationPage.tsx:68-69, 82-83, 272-286`, `careflow-admin/src/features/cqc-mock-inspection/my-actions/MyCqcActionsPage.tsx:17-28`, `careflow-admin/src/features/cqc-evidence/components/EvidenceFormDialog.tsx:31-36`, `careflow-admin/src/features/cqc-mock-inspection/components/StartInspectionDialog.tsx:242-243`, `careflow-admin/src/features/cqc-mock-inspection/hooks.ts:250, 272`
- **Current behaviour:** Notification event/aware times are edited with `toLocalInput`/`fromLocalInput` in the browser's time zone (`labels.ts:43-56`) but displayed with `formatOrganisationDateTime` in the organisation's zone (`:58-62`). A manager whose device zone differs (travelling, misconfigured tablet) enters "became aware 09:00" and sees a different time displayed — and the 24-hour deadline is derived from the stored value. My CQC actions compute overdue days with browser-local midnight (`MyCqcActionsPage.tsx:21-28`) while showing org-formatted dates. Evidence "review by" defaults via UTC `toISOString` (`EvidenceFormDialog.tsx:32-35`), titles use `toLocaleDateString('en-GB')` (`StartInspectionDialog.tsx:242`), file names use UTC dates (`hooks.ts:250, 272`).
- **Root cause:** No shared date/time input + arithmetic layer bound to the organisation time zone; each component mixes `Date` (browser-local), UTC slicing and org formatters.
- **Why it matters:** Statutory notification deadlines and overdue indicators can be off by hours or a day — regulatory exposure.
- **Enterprise fix:** Provide `shared/lib/org-time.ts` (Temporal or date-fns-tz) with `toOrgInput/fromOrgInput`, `orgToday`, `daysBetweenOrg`; make `DateTimeInput` accept/emit org-zone ISO; replace all ad-hoc conversions in the quality features; display the zone next to time inputs.
- **Acceptance criteria:**
  - [ ] With the browser in a different zone from the organisation, a notification time entered and saved displays identically.
  - [ ] Overdue/due-soon calculations match the server's for the organisation zone (unit tests across DST boundaries).
- **Related:** NOT, GOV
- **Verified:** code-read (impact inferred)

### QM-UX-25 — Split oversized files along their component seams
- **Severity:** Low
- **Capability:** UX
- **Where:** `careflow-admin/src/features/cqc-notifications/pages/CqcNotificationPage.tsx` (843 lines), `careflow-admin/src/features/cqc-mock-inspection/components/ActionsSection.tsx` (584), `careflow-admin/src/features/cqc-dashboard/pages/CqcReportsPage.tsx` (542), `careflow-admin/src/features/cqc-evidence/pages/CqcEvidencePage.tsx` (523), `careflow-admin/src/features/cqc-mock-inspection/api.ts` (486), `careflow-admin/src/features/quality-audits/pages/AuditTemplateWizardPage.tsx` (477), `careflow-admin/src/features/cqc-dashboard/pages/CqcDashboardPage.tsx` (476), `careflow-admin/src/features/compliance/pages/ComplianceDashboardPage.tsx` (443), `careflow-admin/src/features/cqc-mock-inspection/pages/MockInspectionPage.tsx` (425)
- **Current behaviour:** `CqcNotificationPage.tsx` holds `StaffOrNameInput`, `DetailInput`, `NotificationForm`, `ProgressSteps`, `KeyFact`, `NotificationView`, `RecordPanel` and `Workspace`; `ActionsSection.tsx` holds `AddActionDialog`, `ActionControls`, `MarkDoneDialog`, `ActionsSection` (and `ActionControls` mounts one `AddActionDialog` per action row, `:286-292`); `ComplianceDashboardPage.tsx:129-318` builds eight area configs inline in render; `CqcReportsPage` contains six chart cards; `MockInspectionPage` mixes `KeyQuestionCard`, `Confirm` and the `Workspace` with action-list assembly. Indentation in `CqcNotificationsPage.tsx:159-279` and `CqcNotificationPage.tsx:244-304` is broken around conditional blocks.
- **Root cause:** Pages grew feature-by-feature without a component-per-file convention or a size budget.
- **Why it matters:** Harder review and testing; per-row dialog mounting adds render cost on long action lists.
- **Enterprise fix:** Split: notifications → `NotificationForm/`, `NotificationView`, `RecordPanel`, `ProgressSteps`; actions → `ActionDialog`, `ActionControls`, `MarkDoneDialog`, `ActionsList` (single page-level edit dialog keyed by action id); compliance → `areas/*.ts` config builders tested in isolation; reports → one file per card using the shared chart wrapper; mock `api.ts` → per resource. Add an ESLint `max-lines` (400) warning for `src/features`.
- **Acceptance criteria:**
  - [ ] No quality feature file exceeds 400 lines (tests excluded).
  - [ ] Only one action edit dialog is mounted per inspection page.
- **Related:** QM-UX-22
- **Verified:** code-read (line counts from `wc -l`)

### QM-UX-26 — Add test coverage that matches the module's risk: notifications, compliance, a11y, e2e
- **Severity:** High
- **Capability:** testing
- **Where:** `careflow-admin/src/features/cqc-notifications/` (no test files), `careflow-admin/src/features/compliance/` (no test files), `careflow-admin/src/features/cqc-dashboard/CqcDashboard.test.tsx:5-30`, `careflow-admin/tests/e2e/helpers/routes.ts:35-60`, `careflow-admin/tests/e2e/a11y/axe-routes.spec.ts:16-28`, `careflow-admin/playwright.config.ts:28-40`
- **Current behaviour:** `cqc-notifications` (2,653 lines, statutory workflow with deadlines, snapshot on submission, dirty guard) and `compliance` (491 lines, RAG maths) have zero unit tests. Existing tests (mock inspection 25 cases, evidence 14, dashboard 9, audits 17, My CQC actions 5) mock the API client and `@tanstack/react-router` (e.g. `CqcDashboard.test.tsx:5-30`), so navigation, search params, back-links and route guards are untested; they assert happy-path rendering and payloads, with no error-state, loading-state, keyboard or axe assertions (no `jest-axe`/`vitest-axe` dependency in `package.json`). E2E: no Playwright spec exercises any governance route; the shared route list for the route audit and axe scan has no `/governance/*` or `/compliance` entry (`routes.ts:35-60`); `ENFORCED_ROUTES` covers surveys only (`axe-routes.spec.ts:16-28`); the Playwright projects define no tablet viewport (`playwright.config.ts:28-40`).
- **Root cause:** Testing strategy is per-feature and unit-only for the quality module; there is no journey-level definition of done (keyboard, axe, tablet viewport) for regulatory features.
- **Why it matters:** The regressions in this review (header squeeze, keyboard-inaccessible lists, false-green dashboard) would all have been caught; statutory notification logic ships untested.
- **Enterprise fix:** (1) Unit/RTL: notifications list (filters, cards, candidates → prepare), detail (form dirty, transitions, view snapshot), status dialogs; compliance area builders and error states. (2) Add `vitest-axe` and assert no violations in each quality page test. (3) Playwright: journeys "start mock inspection → score statement → add action → complete → PDF", "evidence add → attach → appears in inspection after refresh", "possible notification → prepare → ready → record submission → acknowledgement", "schedule audit → conduct → complete"; run at desktop and `iPad (gen 7)`/1024×768 landscape projects; add all governance routes to `majorRoutes` and enforce axe on them.
- **Acceptance criteria:**
  - [ ] `cqc-notifications` and `compliance` reach ≥ 80% statement coverage with error/loading cases.
  - [ ] Four CQC/audit e2e journeys run in CI on desktop and tablet projects.
  - [ ] All governance routes are in the axe scan and listed in `ENFORCED_ROUTES`.
- **Related:** QM-UX-07, QM-UX-02, QM-UX-06, NOT
- **Verified:** code-read

### QM-UX-27 — Use router links and correct back-navigation in headers and detail pages
- **Severity:** Low
- **Capability:** UX
- **Where:** `careflow-admin/src/shared/ui/page-elements.tsx:42-56`, `careflow-admin/src/features/quality-audits/pages/AuditPage.tsx:102-107`, `careflow-admin/src/features/quality-audits/pages/AuditDashboardPage.tsx:99-108`, `careflow-admin/src/features/cqc-mock-inspection/pages/MockInspectionPage.tsx:231-236`
- **Current behaviour:** Breadcrumb items render plain `<a href>` (`page-elements.tsx:48-50`), causing a full document reload on every breadcrumb click — the react-query cache is lost and the app re-boots (slow on tablets). "Governance" crumbs are never links (every page passes `{ label: 'Governance' }`). The audit page's back link always goes to `/governance/audits` (`AuditPage.tsx:103`) even when opened from My audits, Reports or Schedules. The audit dashboard repeats its title as an h2 inside a primary-coloured search banner (`AuditDashboardPage.tsx:99-108`), duplicating the h1 and adding a heavy visual block above the content. Titles in `PageHeader` `truncate` with no tooltip, so long inspection titles are cut off (`page-elements.tsx:62`).
- **Root cause:** Shared header predates router integration; no "return to origin" convention.
- **Why it matters:** Lost context and slow navigation on every breadcrumb use; small but constant friction.
- **Enterprise fix:** Render breadcrumbs with TanStack `<Link>`; give Governance a landing page (the CQC dashboard or a governance hub) so the crumb links; pass `from` in search when opening a record and have back-links honour it (pattern already used by evidence `from`); remove the duplicate audit heading; allow two-line titles with full-text tooltip.
- **Acceptance criteria:**
  - [ ] Breadcrumb navigation does not reload the document (verified by preserved query cache).
  - [ ] Back from an audit opened in My audits returns to My audits.
- **Related:** QM-UX-02, QM-UX-13
- **Verified:** code-read

### QM-UX-28 — Make personal quality worklists discoverable and actionable
- **Severity:** Low
- **Capability:** workflow
- **Where:** `careflow-admin/src/components/layout/Sidebar.tsx:792`, `careflow-admin/src/router.tsx:2930-2934`, `careflow-admin/src/features/cqc-mock-inspection/my-actions/MyCqcActionsPage.tsx:113-117, 247-249`, `careflow-admin/src/features/quality-audits/pages/AuditDashboardPage.tsx:192-194`
- **Current behaviour:** "My CQC actions" sits inside the Governance module for every user (`Sidebar.tsx:792`, `everyone: true`) rather than with the user's other worklists ("My tasks" at the top level, "My surveys" under Feedback, "My audits" not in nav at all). The action card shows the inspection title as plain text (`MyCqcActionsPage.tsx:113-117`) with no link to the statement or inspection, and staff cannot attach evidence when marking done. The error state has no Retry (`:247-249`). No sidebar count shows how many actions are open or overdue. Quality actions do not appear in My tasks.
- **Root cause:** Each feature added its own "My …" page; there is no unified personal work queue fed by quality actions, audits and surveys.
- **Why it matters:** Staff miss actions assigned from inspections and audits, so improvement plans stall — something inspectors check for.
- **Enterprise fix:** Feed mock-inspection actions, audit actions and audits-accountable into the central My tasks queue (typed sources, deep links), with sidebar badges; keep feature pages as filtered views. Link each card to the inspection statement; allow attaching a file/evidence when marking done; add Retry.
- **Acceptance criteria:**
  - [ ] Assigned CQC and audit actions appear in My tasks with a link to their source.
  - [ ] The sidebar shows a count of open/overdue personal quality items.
  - [ ] My CQC actions error state offers Retry.
- **Related:** QM-UX-01, GOV, AUD
- **Verified:** code-read

### QM-UX-29 — Make summary cards and lists agree, and paginate instead of truncating at 100
- **Severity:** Medium
- **Capability:** insight
- **Where:** `careflow-admin/src/features/cqc-notifications/pages/CqcNotificationsPage.tsx:79-85, 99-108, 136-142`, `careflow-admin/src/features/cqc-mock-inspection/pages/MockInspectionsPage.tsx:25-26`
- **Current behaviour:** The "Submitted this month" card shows `summary.submittedThisMonth` but clicking it sets the list filter to `status: 'SUBMITTED'` with no date bound (`CqcNotificationsPage.tsx:107, 136-142`), so a card reading "3" opens a list of every submitted notification ever. The "Overdue" card filters `overdue` while the status select stays editable, producing combinations the cards cannot represent. Both the notifications list (`limit: 100`, `:84`) and the mock inspection list (`limit: 100`, `MockInspectionsPage.tsx:25`) fetch one page and render it with no pagination or "showing 100 of N" — older records silently vanish for larger providers.
- **Root cause:** Summary metrics and list filters are defined independently; list endpoints are consumed as "get everything" without pagination UI.
- **Why it matters:** Managers reconcile numbers that do not match, and historic notifications (needed as statutory records) become unreachable from the list.
- **Enterprise fix:** Define each summary card as a named saved filter shared with the API (`submittedThisMonth` → `status=SUBMITTED&submittedFrom=…`), apply it exactly on click and show it as a removable chip. Use server pagination (or infinite scroll) with total counts on both lists, consistent with the evidence list.
- **Acceptance criteria:**
  - [ ] Clicking any summary card shows exactly the number of rows the card displays.
  - [ ] Lists show total count and page through all records beyond 100.
- **Related:** QM-UX-13, NOT, SCO
- **Verified:** code-read

## Out of scope / noticed elsewhere

- `careflow-admin/src/router.tsx:2306-2311` — `/governance/mock-inspections/settings` is guarded only by `cqc_mock_inspection.read`; the page enforces read-only in the UI (GOV to confirm the API guard).
- `careflow-admin/src/features/cqc-mock-inspection/components/StartInspectionDialog.tsx:240-252` — default service is set only when the dialog opens; for whole-organisation users the location tree may not have loaded yet, so the default is always "Whole organisation" (SCO).
- `careflow-admin/src/features/cqc-evidence/pages/CqcEvidencePage.tsx:261-269` — the "came from a mock inspection" banner tells users to press "Refresh evidence", but the in-inspection evidence flow refreshes automatically (`StatementPanel.tsx:73-84`); two contradictory mental models (EVD).
- `careflow-admin/src/features/quality-audits/pages/AuditPage.tsx:90-94` — `onComplete` awaits only the last answer save, not a pending summary/item blur save fired by the same click (race) (AUD).
- `careflow-admin/src/features/quality-audits/components/AuditFiltersBar.tsx:11-24` vs `careflow-admin/src/features/cqc-mock-inspection/components/ActionsSection.tsx:71` — audit "person accountable" is an office user while mock actions are assigned to employees; two identity models for "who owns this" (GOV).
- `careflow-admin/src/features/cqc-notifications/pages/CqcNotificationPage.tsx:648-660` — "Back to draft" from READY has no confirmation or reason (NOT).
- `careflow-admin/src/features/cqc-mock-inspection/my-actions/MyCqcActionsPage.tsx:249-256` — linking a login to a staff record by matching email is fragile (GOV).
