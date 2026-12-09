# Staff notifications: repetition, redundancy and contradiction — review and fix work log

## 1. Header

- **Date:** 7 Dec 2026
- **Scope:** the staff bell in the admin app and everything in the API that creates staff notifications. The same events were also checked in push, email/SMS channel lines, the ECM visit audit trail, the audit log and the dashboard. The brief started as review-only. The user then asked for the code, the UI and the logs to be tested for similar issues and for those issues to be resolved under the work rules: root-cause fixes, and batches that touch the same code are queued.
- **Code:**
  - API branch `claude/bold-pike-e6c330` (worktree `careflow-api/.claude/worktrees/bold-pike-e6c330`).
  - Admin branch `claude/notif-review-admin` (worktree `careflow-admin/.claude/worktrees/notif-review-admin`).
  - **Queued, not parallel:** both branches start at the tip of `hotfix-roles-visit-reset` (API `57c5c109`, admin `91cc7c82`). The security hotfix had committed changes to the same files: role system keys in every recipient lookup, and the visit-delivery reset. This batch therefore applies on top of it.
  - The financial-controls batch (`journey-financial-controls`) shares only `prisma/schema.prisma` (different models) and one enum file (`audit-action.enum.ts`, one added line). Its billing, CRM and funding code was not touched.
  - Not pushed, not merged.
- **Environments:**
  - Read-only checks ran against the shared API http://localhost:3000, the admin app http://localhost:5173 and database `careadmin`. These servers belong to another session and were never stopped or restarted.
  - The fixes were checked live on a separate build: API on :3810, admin on :5810, database `careadmin_notif_review`. That database was created for this review and has all 570 migrations plus the dev seed.
  - Test records are named `notif-review` / `*-NotifReview`.
- **Writes outside the test database:**
  - None to application data.
  - One "Login Failed" audit row on :3000 at 14:54 UTC. I mistyped the sign-in once in the browser pane (an autofilled value was appended).
- **Method:**
  - Read every `notifyUsers` call site, the gateway, the admin bell and the ECM audit trail.
  - Read-only SQL on `careadmin`.
  - Looked at the bell, the exception queue, the visit audit trail and the audit log in the running admin app.
  - Read the job-run log (`platform.JobRun`), `EcmAuditEvent` and `audit.AuditLog`.
  - Reproduced the reported case end to end on the test build.
  - The dev seed password is not written here.

## 2. The reported case, and what it shows

The bell showed, about 14 minutes apart:

1. "Potential missed visit — Margaret Okafor-Test". Body: "Potential missed visit: Q2 — Margaret (Margaret Okafor-Test). Carer: Amina Yusuf."
2. "Admin completed visit — Margaret Okafor-Test". Body: "Admin completed visit: Q2 — Margaret (Margaret Okafor-Test). Carer: Amina Yusuf."

What the live data showed (`careadmin`, 7 Dec ~15:00 UTC):

| Check | Result |
|---|---|
| Unread for the Super Admin | **261** (badge "99+"); 259 in the first query, 0 dismissed |
| Visits with alerts | 84. **67** of them carry all three of "Late visit not started", "Potential missed visit" and "Missed visit: safeguarding decision needed", each sent separately to the same office |
| Recipients per visit alert | 11: every office-role user in the organisation, any branch |
| Alerts on visits now COMPLETED or CANCELLED | 25 still unread and active. For example "Potential missed visit — Nora AgentI-Test" while its exception is `CLOSED` and the visit `COMPLETED`; "Potential missed visit — Edith AgentC-Test" on a `CANCELLED` visit |
| Margaret Okafor-Test | Alerts for `Q1 — Margaret` (8 Dec 09:00) and `Q2 — Margaret` (6 Dec 18:00), each preceded by "Late visit not started — …" with the slot code in the body |
| SOS | 3 "Carer SOS — Gwen AgentG-Test" alerts are unread, but **their exception rows no longer exist**. The dashboard shows "SOS & safety alerts 0 — No open alerts" while the bell holds 3 |
| Audit log (`module = NOTIFICATION`) | 1,134 rows in two days, **all** socket connect (603) and disconnect (531), typed `UPDATE`. Not a single read, dismiss or resolve |
| Job runs (24 h) | `late-visit-alert` and `ecm-missed-visit` ran 151 times each. De-duplication held for late-start, via `LateVisitAlertLog`. Nothing ever resolved an alert |

## 3. Findings

Severity:
- **High:** an alert is lost, wrong or contradictory in a way that misleads the office about a person's care.
- **Medium:** staff get noise, the same event twice, or text they cannot act on.
- **Low:** wording, format or minor behaviour.

"Status" is the state on these branches. All file:line references for the original behaviour are at the base `57c5c109`.

---

### NTF-001 — High — A missed-visit alert stays active after the visit is checked in or completed (the reported case) — **Fixed**

**What happens.**
- "Potential missed visit — Margaret Okafor-Test" stays unread and active after the office completes the visit.
- The completion then raises a second alert, "Admin completed visit — …". Staff see two contradictory alerts for one visit.
- Live, 25 alerts on COMPLETED or CANCELLED visits were still active.

**What should happen.** When the condition behind an alert stops being true, the alert is resolved for every recipient with the reason ("Checked in at 14:30"). It stays as history and no longer counts as unread.

**Steps.**
1. Leave a visit unstarted until the ECM scan raises POTENTIAL_MISSED.
2. Record the attendance in the office: Live monitoring → Record visit outcome, or `POST /ecm/visits/:jobId/manual-attendance`.
3. Open the bell.

**Root cause.**
- `ecm-exceptions.service.ts:271-345` (`clearStaleExceptions`) closes the exception as `CLEARED_BY_REEVALUATION`.
- Nothing links a notification to the state of what it reports. The engine has no "resolved" concept at all: `Notification` has no state; `NotificationRecipient` has only `readAt` and `dismissedAt`.
- The only clearing call, `notifications.service.ts:366` `dismissForRecords`, is used in one place (hours approvals, self-approval path).

**Fix (enterprise).**
- **Schema:** `Notification` gains `kind`, `subjectType`, `subjectId`, `dedupeKey`, `resolvedAt`, `resolvedReason` and `resolvedById`. Migration `20270402000000_notification_lifecycle` backfills kind and subject on existing alerts.
- **Engine:** `NotificationsService.resolve()` resolves by ids, by subject plus kinds, or by record. It emits `notification:resolved` and refreshes the unread count. Unread excludes resolved and expired alerts.
- **Reconciler:** `VisitAlertsService.reconcile(jobId)` (`src/notifications/visit-alerts.service.ts`) re-checks every open alert on a visit against the visit's state:
  - check-in time;
  - status (COMPLETED, CANCELLED, CALLED_OFF, removed);
  - exception lifecycle and reset supersession;
  - safeguarding decision.
- **When it runs:**
  - after every evaluation (`syncFromEvaluation`);
  - after exception resolve, close and SOS close;
  - after a new ECM alert;
  - as a five-minute sweep (`ecm-missed-visit` job, `sweepOpen`) for paths that change a visit without calling it.
- **Bell:** shows "Resolved · Checked in at 14:30".

**Evidence (test build :3810, visit `f4feda0c…`, "Q2 — Margaret", start 14:17).**
- Before: "Late visit not started" was resolved as "Escalated to Potential missed visit". "Potential missed visit" and the safeguarding prompt were open. Unread was 2.
- After the office check-in: both resolved with "Checked in at 14:30".
- The ECM trail adds "Potential missed visit cleared: no longer applies after the visit was re-checked".
- Tests: `visit-alerts.service.spec.ts` covers the reported case, escalation, check-in, called off, safeguarding decision, handled in queue, deleted exception, and the still-true case. `notifications.lifecycle.spec.ts` covers resolve and unread.

---

### NTF-002 — High — One not-started visit produces three or four separate office alerts with nothing linking them — **Fixed**

**What happens.** Live example, visit `db3750e8…` (Fatima Al-Rashid, Midday, 13:00):

1. 13:20 "Late visit not started — Fatima Al-Rashid" (WARNING)
2. 14:00 "Potential missed visit — Fatima Al-Rashid" (CRITICAL)
3. 14:00 "Missed visit: safeguarding decision needed" (WARNING)

- All three are unread and separate. The late-start alert still says "now 20+ minutes late" an hour later.
- A late check-in adds a fourth, "Late arrival".
- The three are raised by three independent paths. None knows about the others, and they use different record types (`ScheduledJob`, `EcmException`, `ScheduledJob`), so nothing could group or supersede them.

**What should happen.**
- One visit shows as one entry. A later stage supersedes the earlier one ("not started" → "potential missed" → "confirmed missed").
- The safeguarding decision prompt, which is a different decision for a different audience, sits in the same thread and closes on its own condition.

**Root cause.**
- `late-visit-alert.job.ts:192-209`, `ecm-alert.service.ts:270-291` and `safeguarding-missed-visit-alerts.service.ts:80-90` each call `notifyUsers` with no shared subject.
- `notification-deep-link`/bell rendering is one row per notification (`NotificationList.tsx:31`).

**Fix.**
- Every visit alert carries `subject = ScheduledJob:<id>` and a kind: `visit.late_start`, `ecm.<kind>`, `safeguarding.missed_visit`.
- The reconciler resolves late-start as "Escalated to Potential missed visit" as soon as a POTENTIAL/CONFIRMED_MISSED exception is open.
- The admin bell groups by subject: the current alert on top, earlier ones folded as "Show N earlier alerts about this visit" (`utils/notification-grouping.ts`, `NotificationList.tsx`).

**Evidence.**
- Test build bell (screenshot during the run): one entry "Potential missed visit — Margaret Okafor-NotifReview" with "Hide 5 earlier alerts about this visit". Each earlier entry is greyed "Resolved · …".
- Badge 1, and the dashboard "Missed visits 1" agrees.
- Test: `notification-grouping.test.ts`.

---

### NTF-003 — High — One deactivated recipient, or everyone having muted a type, loses the alert for everyone — **Fixed**

**What happens.**
- `notifyUsers` throws "One or more recipient user ids are invalid" if any recipient is inactive or deleted.
- It throws "No recipients have in-app notifications enabled" if all have muted the type.
- Most recipient lookups read raw `userRole` rows without `isActive`: ECM `managerUserIds`, late-visit, call-off, `resolveManagerUserIds`, document upload, calendar.
- So deactivating one manager silently stops whole alert families for everyone. The callers' catch blocks only log a warning.
- Learning jobs call the hook without a catch, so the loop stops.
- Compliance reminders delete their claim and retry and fail every day.

**What should happen.** System alerts leave out inactive and opted-out users and still reach everyone else. Only a manual send (`POST /notifications`) is strict.

**Root cause.** `notifications.service.ts:131-146`.

**Fix.**
- `notifyUsers` filters to active users, then applies preferences. It returns `{ id: null, skipped: 'NO_RECIPIENTS' }` instead of throwing.
- `strictRecipients: true` keeps the old checks for the manual endpoint.
- Visit-alert recipients come from `VisitAlertsService.officeRecipients`, which selects active users only.

**Evidence.** `notifications.lifecycle.spec.ts`: "leaves out a deactivated manager…", "a manual send stays strict…", "does not send when everyone opted out, and does not throw".

---

### NTF-004 — High — No de-duplication primitive: each path invents its own marker, and some can double-send — **Fixed**

**What happens.**
- Late-start writes its `LateVisitAlertLog` row *after* notifying (`late-visit-alert.job.ts:237`), so two concurrent runs can both notify.
- Safeguarding marks `metadata.safeguardingAlertedAt` even when nothing was sent.
- ECM relies on one-open-exception-per-kind.
- The engine itself has no notion of "this alert is already open".

**What should happen.** At most one *open* notification per event key, enforced by the database. A re-run, retry or race sends nothing new. Once resolved, the same key can alert again (a new delivery after a reset).

**Fix.**
- `Notification.dedupeKey` with a partial unique index, `WHERE "dedupeKey" IS NOT NULL AND "resolvedAt" IS NULL`.
- `notifyUsers` returns the open one (`deduped: true`) and treats a P2002 race as a duplicate.
- Keys:
  - `ecm-exception:<id>`
  - `visit-late-start:<job>:<planned start>`
  - `safeguarding-missed:<job>:<source>`

**Evidence.**
- Test build: three manual re-runs of `late-visit-alert` and `ecm-missed-visit`, on top of the 5-minute crons. Visit `f4feda0c…` still had exactly one notification per kind.
- After a visit reset, exactly one new "Potential missed visit" was raised and the old ones were resolved.
- Tests: "never sends a second alert while one with the same key is open", "treats a race on the open-key index as a duplicate".

---

### NTF-005 — High — SOS alerts point at exceptions that no longer exist; the dashboard and bell contradict each other — **Fixed (cause of the deletion still open, see §6)**

**What happens.**
- Three "Carer SOS — Gwen AgentG-Test" alerts (6 Dec 19:15–19:16) are unread and critical, but the three `EcmException` rows they reference are gone.
- The ECM audit trail for the visit shows them detected, one resolved as "SOS_UNABLE_TO_CONTACT" and two acknowledged.
- The dashboard counts 0 open SOS; the bell shows 3.
- Separately, Administration › Test office alerts › Remove deletes **every user's** test exceptions but only **the caller's** test notifications (`office-test-alerts.service.ts:196-199`). Other admins keep bell entries pointing at deleted exceptions.

**What should happen.** An alert whose record is gone is resolved ("The exception no longer exists"). Removing test alerts removes every bell entry raised for those exceptions.

**Fix.**
- The reconciler resolves dangling ECM alerts.
- `clear()` first collects the test exception ids, then deletes every notification for those ids (all recipients) plus the caller's other test notifications, then the exceptions.

**Evidence.** `visit-alerts.service.spec.ts`: "an alert pointing at a deleted exception is resolved". `office-test-alerts.service.spec.ts`.

---

### NTF-006 — Medium — Alert text: the body repeats the title, the name appears three times, an internal slot code is shown, and there is no date — **Fixed**

**What happens.**
- "Potential missed visit — Margaret Okafor-Test" / "Potential missed visit: Q2 — Margaret (Margaret Okafor-Test). Carer: Amina Yusuf."
- "Late visit not started — Fatima Al-Rashid" / "Midday — Fatima (Fatima Al-Rashid) has not started. Planned start 13:00, now 20+ minutes late." This has no date, and "now 20+ minutes" is frozen.
- "Missed visit: safeguarding decision needed" / "Fatima Al-Rashid's visit (Midday — Fatima) on 7 Dec 2026, 13:00 …" (hard-coded Europe/London).
- When nobody is allocated, the carer is silently left out.

**What should happen.**
- Title: event and client, once.
- Body: only what the title doesn't say:
  - **when**: org date and time format, planned window;
  - **who**: carers, or "No carer allocated";
  - the visit reference staff see in the carer app.
- No slot codes, enum codes or ids. Absolute times.

**Root cause.**
- `ecm-alert-message.util.ts:25,68-70`: `${jobName} (${fullName})`, and the fallback `${title}: ${visit}`.
- `ecm-alert.service.ts:236-264`.
- `late-visit-alert.job.ts:188`.
- `safeguarding-missed-visit-alerts.service.ts:67-86`.
- `jobName` is a rota slot label (`"Q2 — Margaret"`, `"Midday — Fatima"`).

**Fix.**
- One text module, `src/notifications/visit-alert-text.util.ts` (`ecmAlertTitle`, `ecmAlertBody`, `lateStartBody`, `safeguardingMissed*`, `visitWhen`, `carersText`, `clientDisplayName`), used by every visit alert and by the test alerts.
- `ecm-alert-message.util.ts` was removed.
- Example after: "Potential missed visit — Margaret Okafor-Test" / "No check-in yet. Planned 07/12/2026, 17:00–18:00. Carer: Amina Yusuf. Visit VIS-L09-20261207-0002."

**Evidence.**
- `visit-alert-text.util.spec.ts` (11 tests), including a guard that no slot code, enum code or uuid appears.
- Test build bell text as quoted in NTF-001.

---

### NTF-007 — Medium — Office-recorded attendance alerts the person who recorded it, under a misleading title — **Fixed**

**What happens.**
- "Admin completed visit — Margaret Okafor-Test" goes to all 11 office users, including the admin who did it.
- It does not say who recorded it.
- Found live on the test build: recording a check-in with a geofence override also sent the same user "Checked in outside the visit area — …" about their own entry.

**What should happen.**
- "Attendance recorded by the office — <client>" / "<who> recorded the attendance for <carer>. Planned …".
- Sent to the other office users of the branch, never to the person who recorded it. The same applies to the geofence exception their override caused.
- INFO severity.

**Root cause.**
- `ecm-exceptions.service.ts:161-166` (title).
- `ecm-alert.service.ts:270` (no actor exclusion; recipients are a role list).

**Fix.**
- `ecmAlertSeverity()`: MANUAL_ATTENDANCE is INFO.
- `manualAttendanceRecorder()` reads `approvedBy:` from the latest `MANUAL_OFFICE` event.
- `OFFICE_CAUSED_KINDS = {MANUAL_ATTENDANCE, OUTSIDE_GEOFENCE}` exclude the recorder.
- The title comes from `ECM_KIND_LABEL`.

**Evidence.** Test build: after the office check-in the only office user (the actor) received no "Attendance recorded…" alert. The geofence exclusion was added after this run (see §5).

---

### NTF-008 — Medium — Visit alerts go to every office user in the organisation, whatever the branch — **Fixed for visit alerts**

**What happens.**
- ECM and late-start alerts go to every holder of seven office roles, org-wide: 11 recipients per alert live.
- Users with deactivated accounts are included (see NTF-003).

**Fix.**
- `VisitAlertsService.officeRecipients({ locationId, excludeUserIds })`: active users with an office role.
- Company-wide roles (`COMPANY_WIDE_SYSTEM_ROLES`) and users with no branch rows see every branch. Everyone else sees only the visit's branch.
- Used by ECM and late-start alerts. Other hooks are listed in §4.

**Related.** JRY-127 (per-branch recipients) is addressed for late-visit alerts.

---

### NTF-009 — Medium — Safeguarding prompt: says "missed" when it isn't, uses the wrong timezone, is never upgraded and never resolved — **Fixed**

**What happens.**
- The title "Missed visit: safeguarding decision needed" is used even when the source is only "time passed with no check-in".
- Time is hard-coded `Europe/London` via `toLocaleString`.
- Once marked, a later confirmed-missed never updates it, so a WARNING "no check-in" stays beside a CRITICAL ECM "Confirmed missed".
- Recording the decision does not clear it.

**Fix.**
- Title "Visit not checked in: safeguarding decision needed — <client>" vs "Missed visit: …"; org timezone and format.
- `safeguardingAlertedSource` is stored. A NOT_CHECKED_IN alert is replaced (new CRITICAL alert; old one resolved as "Updated: the visit was confirmed missed") when the source becomes confirmed or marked missed.
- `SafeguardingService` decision resolves it as "Safeguarding concern raised" / "Reviewed: no safeguarding concern needed".
- A late check-in resolves only the NOT_CHECKED_IN version. A confirmed miss still needs the decision.

**Evidence.** `safeguarding-missed-visit-alerts.service.spec.ts` (6) and `visit-alerts.service.spec.ts` (decision; confirmed-missed stays open).

---

### NTF-010 — Medium — "Waiting for a decision" notices stay up after the decision — **Fixed for hours approvals, carer sign-up and deletion, call-off and initial assessments**

**What happens.**
- **Hours approvals:**
  - Every approver keeps "Open Hours Approvals to approve or reject" after another approver decides.
  - "Approved automatically" is sent beside the still-open "waiting" notices.
  - Only the self-approval path cleared them.
- **Carer sign-up and deletion:** every reviewer keeps "New carer sign-up … waiting for approval" after one decides.
- **Call-off:** "Call-off visit requested" stays after approve, reject or delete.
- **Initial assessment:** "needs manager review" stays after review.

**Root cause.**
- `employee-hours-approval-notification.hook.ts:339-366` and `:401-410` (resolve only from `employee-hours-approvals.service.ts:302`).
- `carer-signup.service.ts:412-594`.
- `call-off-visits.service.ts:340-460`.
- `initial-assessment-notification.hook.ts:94-160`.

**Fix.**
- **Hours approvals:** `notifyRequesterDecided`, which every decision path calls, and `notifyAutoApproved` resolve the waiting notices ("Approved", "Rejected", "Approved automatically: back within the weekly hours").
- **Carer review:** kinds `carer.signup_review` and `carer.deletion_review` with subject `Employee:<id>`, resolved by each decision.
- **Call-off:** kind `calloff.request`, resolved on approve, reject and delete.
- **IA:** kind `ia.review`, subject submission, resolved on review.

---

### NTF-011 — Medium — Alerts cannot be configured by the organisation; personal preferences miss most types — **Fixed (org-level); channels open**

**What happens.**
- No organisation setting turns an alert kind on or off; the only control is a per-user switch per *type*.
- The per-user list (`ALL_NOTIFICATION_TYPES`, `notifications.service.ts:27-40`) offers 12 of the 26 types. HR, supervision, policy and the reminder types cannot be muted.
- `getMyPreferences` returns email/SMS/push flags that `updateMyPreferences` never saves.

**What should happen.** Under the work rule, every alert kind is configurable in admin settings. Switching off a safety alert is a Manager+ decision with a written reason, and it is audited.

**Fix.**
- **Kind catalogue:** `src/notifications/notification-kinds.ts` holds 28 kinds: visit, ECM, safeguarding, approvals, reset. Each has a label, description, group, `safetyCritical` and default.
- **Org table:** `NotificationKindSetting`.
- **API:** `GET/PATCH /settings/notification-kinds`.
  - Turning off a safety-critical kind needs built-in rank ≥ Manager (`SYSTEM_ROLE_RANK`) and a reason of at least 10 characters.
  - Every change writes `notification_kind_setting_updated` with old and new values and the reason.
- `notifyUsers` skips a disabled kind (`skipped: 'KIND_DISABLED'`).
- **Admin:** Settings › General › Alerts › "Office alerts" (`GeneralSettingsOfficeAlertsPanel.tsx`), grouped Urgent / Visits / Safeguarding / Approvals, each kind marked "Safety alert".
- The per-user list now has every type.
- Email/SMS/push preferences: the channels are not built (see NTF-024), so they were not exposed.

**Evidence.**
- Test build UI: turning off "Carer left the visit area" opened "Why turn off this safety alert? (Manager or above)". "Turn off" stays disabled until there is a reason. The row then reads "Turned off by Super Admin on 07/12/2026 at 15:36: notif-review test: on-call covers this week".
- Audit rows: "Turned off the "Carer left the visit area" alert: notif-review test…" and "Turned on the … alert".
- Tests: kind-settings block in `notifications.lifecycle.spec.ts`.

---

### NTF-012 — Medium — The visit audit trail shows raw codes and logs each alert twice in different words — **Fixed**

**What happens.**
- Visit detail › Immutable audit trail shows "Exception detected: POTENTIAL_MISSED", then "Alert generated: POTENTIAL_MISSED — Potential missed visit".
- For SOS: "Alert generated: CARER_SOS — Carer SOS — Amina Yusuf".
- Other entries: "Exception resolved: CARER_SOS (SOS_UNABLE_TO_CONTACT)", "POTENTIAL_MISSED exception cleared by re-evaluation", "Manual CHECK_IN recorded (PHONE_FAILURE)", "Amendment supersedes event <uuid>", "Missed-visit triage → CONFIRMED_MISSED", "SU/family contact recorded via PHONE (ATTEMPTED)", "Schedule revision v2 (MATERIAL)".
- `EcmAuditTrailPanel.tsx:39` renders `summary` verbatim.

**What should happen.** Labels staff know. "Detected" and "office alerted" stay as two events, because they are different facts (SLA), but neither repeats the other's words.

**Root cause.**
- `ecm-exceptions.service.ts:244,338,941,997,1046,1058,1137`
- `ecm-alert.service.ts:162`
- `ecm-manual-attendance.service.ts:115,245`
- `ecm-missed-triage.service.ts:57`
- `ecm-notification-evidence.service.ts:73`
- `ecm-schedule-version.service.ts:185`

**Fix.**
- `ecmKindLabel()` and `humaniseCode()`, which prefers the configured `ECM_REASON_CODES` label.
- Summaries now read "Potential missed visit detected", "Office alerted: Potential missed visit", "Carer SOS resolved: Unable to contact", "Office recorded the check-in: …", "Office corrected an earlier attendance time (the earlier entry is kept)".
- Existing rows are immutable history and keep their old text.

**Evidence.**
- Test build trail: "Potential missed visit detected", "Office alerted: Potential missed visit", "Checked in outside the visit area detected", "Missing check-out detected", "Potential missed visit cleared: no longer applies after the visit was re-checked".
- The manual-attendance line was fixed after this run.

---

### NTF-013 — Medium — The audit log repeats its own label and is flooded with socket rows — **Fixed**

**What happens.**
- Admin › Audit log shows every row twice in "What happened", for example "Notification Socket Disconnected" / "Notification Socket Disconnected".
- 1,134 socket connect/disconnect rows were written in two days, typed UPDATE, between the real actions.

**Root cause.**
- `audit-log-context.util.ts:211`: the summary fallback starts with the event label, so with no subject it *is* the label.
- `notifications.gateway.ts:101-131` audits every socket open and close.

**Fix.**
- The summary is empty when it would only repeat the label.
- Socket connect/disconnect are debug-logged, not audited. Sign-in and sign-out remain the session record.
- Gateway spec updated.

**Evidence.**
- `audit-log-context.util.spec.ts` ("leaves the summary empty…").
- Test build: no socket rows in `audit.AuditLog` after a full UI session.

---

### NTF-014 — Low — Three names for the same event — **Fixed**

- The exception queue says "Potential missed visit", "Confirmed missed visit", "Missing check-out".
- The test alerts (`office-test-alerts.service.ts:37-39`) say "Possible missed visit", "Missed visit", "Missing clock-out".
- The graphs (`ecm-graph-analytics.service.ts:89-109`) say "Potentially missed", "Admin completed visit", "Missing checkout".
- **Fix:** `ECM_KIND_LABEL` is the single vocabulary. Exception titles, bell titles, audit trail, graphs and test alerts all use it, and "clocked in" became "checked in" in the test-alert descriptions.

### NTF-015 — Low — "Open" links go to today, not the visit's day — **Fixed (new alerts)**

- Hrefs were `/ecm/live?tab=exceptions&period=today&jobId=…`, so an alert from yesterday opens an empty queue.
- **Fix:** `visitAlertHref` → `period=custom&from=<visit day>&to=<visit day>&jobId=…` in the org timezone.

### NTF-016 — Low — Bell panel: no grouping, no resolved state, "Mark all read" tied to the 25 loaded rows, expired alerts counted — **Fixed**

- **Fixes:**
  - Grouping and resolved styling ("Resolved · reason", greyed, no unread highlight).
  - "Mark all read" follows the server unread count.
  - The list loads 50.
  - The socket handles `notification:resolved`.
  - Unread and list exclude expired alerts.
- Files: `NotificationItem.tsx`, `NotificationList.tsx`, `NotificationDropdown.tsx`, `useNotificationSocket.ts`, `notification.types.ts`.

### NTF-017 — Medium — Call-off: the carer is told inside the database transaction; the requester is told about their own request — **Fixed**

- `call-off-visits.service.ts:383-419` sent `notifyJobCalledOff` inside `$transaction`, so a rolled-back approval could still tell a carer their visit was called off.
- The managers' notice went to the requester too.
- The text was "Call-off requested for "Q2 — Margaret": …" with no client or date, and no link.
- **Fix:**
  - Notify after commit.
  - Requester excluded.
  - "Call-off requested — <client>" / "Visit planned <date at time>. Reason: … Approve or reject it in Call-off visits.", href `/call-off-visits`.
  - Inactive managers filtered.

### NTF-018 — Low — Initial assessment: the submitter is notified about their own submission; internal params dumped in metadata — **Fixed**

- `initial-assessment-notification.hook.ts:67,88,157`.
- **Fix:** managers only; metadata carries `serviceUserId` and `href` (`/initial-assessments/review-queue`, or the person's IA page for the reviewed notice).

### NTF-019 — Low — `?unreadOnly=false` and `?includeDismissed=false` are read as true — **Fixed**

- `notification-query.dto.ts:10,43`: `@Type(() => Boolean)` turns the string "false" into `true`.
- **Fix:** a `queryBoolean` transform for all three flags (`includeResolved` is new).

### NTF-020 — Low — Visit reset: the earlier delivery's alerts stay beside the new ones; the notice shows the slot code — **Fixed**

- **What happened:**
  - `visit-delivery-reset.service.ts:665`: "\"Q2 — Margaret\" for … was reset".
  - The reset (JRY-183, from the hotfix) supersedes exceptions and late logs but left their bell entries active.
- **Fix:**
  - The reset resolves late-start, safeguarding and ECM delivery alerts with "Visit reset to planned". SOS and welfare-on-arrival stay open, consistent with the hotfix keeping them as evidence.
  - Notice title "Visit reset to planned — <client>", org date format, kind `visit.reset`.
- **Evidence:** test build. After the reset, the open "Missing check-out" and "Checked in outside the visit area" alerts were resolved with "Visit reset to planned", and one new "Potential missed visit" was raised for the reset visit.

### NTF-021 — Low — Preferences dialog shows "Loading preferencesâ€¦" / "Savingâ€¦" — **Fixed**

- `NotificationPreferencesPanel.tsx:51,141` (UTF-8 mojibake).

### NTF-022 — Low — The carer late push shows the slot code: "You have not clocked in to "Q2 — Margaret"." — **Fixed**

- **Fix:** "Nobody has checked in to your visit with <client> (planned <date, window>)."

---

### Findings NTF-023 to NTF-038 (open after round 1; resolved in round 2, see §7)

These were read in the code by this session; the file:line references were checked. They need separate fix batches, either because another session owns the code (see §6) or because they are a feature, not a defect.

| ID | Sev | Finding | Where | Recommended fix |
|---|---|---|---|---|
| NTF-023 | Medium | Late-start, ECM, safeguarding, allocation-confirmation and rota-impact alerts are all `SCHEDULE_UNALLOCATED_VISIT`. A user who mutes "unallocated visit" mutes all of them (JRY-149, remainder) | `late-visit-alert.job.ts`, `ecm-alert.service.ts`, `safeguarding-missed-visit-alerts.service.ts`, `schedule-allocation-notification.hook.ts:302`, `schedule-lifecycle-notification.hook.ts:108` | Per-user preferences by **kind** (the catalogue now exists), or dedicated types `VISIT_ALERT` / `SAFEGUARDING_ALERT`, with a migration of existing preference rows |
| NTF-024 | Medium | "Email" and "SMS" for ECM and late alerts are log lines; the settings imply they are sent (JRY-127) | `ecm-alert.service.ts` (`[ECM alert EMAIL channel]`), `late-visit-alert.job.ts` | Build the channels through `message-delivery` (kinds `visit-alerts` / `on-call-alerts` are `TO_BUILD`), with the same text module and the kind switch |
| NTF-025 | Medium | Carers get push **and** bell for the same event, worded differently ("visit" vs "allocation"). Push wording for one kind differs across 5 files ("Removed from visit" vs "Visit removed"; "Visit called off" vs "Visit cancelled") | `call-off-visit-notification.hook.ts:75-101`, `schedule-allocation-notification.hook.ts:225-237`, `job-allocations.service.ts:1531`, `schedule-lifecycle-impact.service.ts:658,741`, `scheduled-jobs-housekeeping.service.ts:1872`, `rota-reset.service.ts:486` | One carer-message template per kind, and one channel per audience (carer: push; office: bell) |
| NTF-026 | Medium | Surveys: one notice per named response to every results user, so a 200-person survey sends 200 notices per manager. Titles repeated in bodies; raw ISO dates; none resolved when actions or alerts close | `surveys.service.ts:8177-8184`, `survey-alerts.service.ts:1129-1136`, `survey-reminders.service.ts:975` | Daily digest like the unlinked-answer path; kinds with subject = survey; resolve on close |
| NTF-027 | Medium | Incidents: no href; the review flag reuses `INCIDENT_REPORTED`; the description is cut mid-word at 240 characters; the review notice names the person on a confidential incident while the new-incident notice hides it (JRY-196/205 for missing ones) | `incidents.service.ts:5607-5612`, `incident-review-flag-notification.util.ts` | Href to the incident; own kind for the review flag; one confidentiality rule; word-boundary ellipsis |
| NTF-028 | Medium | Learning: "due soon" is re-sent every day inside the warning window (no claim); no href; carers see the certificate number instead of the course | `learning-jobs.ts:267-284`, `learning-notification.hook.ts:82,108,224` | Claim per assignment and stage; href; course title. The job loop no longer aborts (NTF-003) |
| NTF-029 | Low | Compliance and supervision show "ID 1a2b3c4d" (a UUID fragment) when there is no staff number. Stage reminders pile up (90/60/30/7/expired), none resolved on renewal. "due in 3 days (due 10 Dec)" | `compliance-expiry-reminders.service.ts:241`, `supervision-reminders.service.ts:151` | Name only; kind plus subject = record; supersede the earlier stage; resolve on renewal or booking |
| NTF-030 | Low | Policy acknowledgement notices share `recordId = documentId` across all recipients, so one person's acknowledgement cannot resolve just theirs. Manager summary shows only the reference code | `policy-acknowledgement-notifications.service.ts:171,328,453` | Subject = (document, employee); resolve on acknowledgement; show the title |
| NTF-031 | Low | Calendar "reminder" fires on create **and every update** (including cancel) and has no record id, so it can never be resolved | `service-user-calendar-notification.hook.ts:74`, `service-user-calendar.service.ts:407,494` | Fire at `start − reminderBeforeMinutes` via a job; subject = event; resolve on cancel |
| NTF-032 | Low | Platform costs: raw ISO date in title and body; link stored as `metadata.route`, so the bell cannot open it | `platform-costs-anomaly.service.ts:133,151` | Org date format; `href` |
| NTF-033 | Low | Flash message: the body ("A flash message was updated for X.") says nothing the title doesn't, and never the message (JRY-158 recipients owned by another session) | `flash-message-notification.hook.ts:95-100` | Body = the flash text; kind plus subject = service user; supersede set → updated → cleared |
| NTF-034 | Low | Medication: client named twice (preferred, then full); a routine controlled-drug *given* is WARNING like *missed* | `medication-notification.hook.ts:121-127` | Text module; INFO for controlled-given |
| NTF-035 | Low | Audit log: "Schedule Timeline Viewed" written many times in the same second (one per request) | audit view logging | Collapse identical view events per user, record and minute |
| NTF-036 | Low | Hours approvals: "+3h extra hours" (says hours twice); "0h →" when the previous value is null; module EMPLOYEE vs SERVICE_USER for the same family. Allocation-confirmation and rota-impact notices are never resolved | `employee-hours-approval-notification.hook.ts:112,149,193`, `schedule-allocation-notification.hook.ts:302` | Text pass; kinds plus resolve on confirm |
| NTF-037 | Low | A visit with **no carer allocated** is reported as "Potential missed visit". The real problem is unallocated (live: Edith/Finley "Potential Missed", "Carers · No carers allocated"). The body now says "No carer allocated" | `ecm-exceptions.service.ts` (classification) | A dedicated "Unallocated visit" kind raised before the start |
| NTF-038 | Info | No staff notification exists for CQC statutory-notification deadlines, billing failures or new referrals | `cqc-notifications`, `billing`, `service-user-referrals`, `referral-mailbox` | Product decision; add kinds when built |

## 4. Summary

| Severity | Found | Fixed in this batch | Open |
|---|---|---|---|
| High | 5 | 5 | 0 |
| Medium | 15 | 9 | 6 |
| Low | 17 | 8 | 9 |
| Info | 1 | 0 | 1 |
| **Total** | **38** | **22** | **16** |

| ID | Sev | Status | One line |
|---|---|---|---|
| NTF-001 | High | Fixed | Missed alert stays after check-in/completion (reported case) |
| NTF-002 | High | Fixed | 3–4 unlinked alerts per not-started visit |
| NTF-003 | High | Fixed | One inactive recipient loses the alert for all |
| NTF-004 | High | Fixed | No de-duplication; re-runs and races can repeat |
| NTF-005 | High | Fixed* | SOS alerts point at deleted exceptions; dashboard 0 vs bell 3 |
| NTF-006 | Medium | Fixed | Title repeated in body, name ×3, slot code, no date |
| NTF-007 | Medium | Fixed | Office-recorded attendance alerts the recorder |
| NTF-008 | Medium | Fixed | Visit alerts not branch-scoped |
| NTF-009 | Medium | Fixed | Safeguarding prompt wording, timezone, upgrade, resolve |
| NTF-010 | Medium | Fixed | Decision notices never resolved |
| NTF-011 | Medium | Fixed | No org config per alert kind; prefs miss 14 types |
| NTF-012 | Medium | Fixed | ECM audit trail raw codes and doubled words |
| NTF-013 | Medium | Fixed | Audit log repeats label; socket flood |
| NTF-017 | Medium | Fixed | Call-off notified inside the transaction and to the requester |
| NTF-014 | Low | Fixed | Three vocabularies for one event |
| NTF-015 | Low | Fixed | Links go to "today" |
| NTF-016 | Low | Fixed | Bell: grouping, resolved, mark-all, expired |
| NTF-018 | Low | Fixed | IA submitter self-notified |
| NTF-019 | Low | Fixed | "false" query flags read as true |
| NTF-020 | Low | Fixed | Reset leaves old alerts; slot code |
| NTF-021 | Low | Fixed | Mojibake in preferences |
| NTF-022 | Low | Fixed | Carer late push shows slot code |
| NTF-023…038 | — | Round 2 | 14 fixed, NTF-038 partly fixed, NTF-034 queued: see §7 |

\* The cause of the SOS exception deletion is still open (§6).

## 5. Verification

- **API unit tests** (jest, notifications, ecm, safeguarding, visit-attendance, hours approvals, carer-signup, call-off, initial-assessments, housekeeping, audit-logs, visit-plan-jobs): **87 suites, 661 tests, all pass**.
  - New suites: `notifications.lifecycle.spec.ts` (15), `visit-alerts.service.spec.ts` (9), `visit-alert-text.util.spec.ts` (11).
  - Updated: safeguarding alerts, office test alerts, gateway, audit-log context.
  - `ecm-alert-message.util(.spec)` removed.
- **API type check** (`tsc -p tsconfig.build.json`): no errors in `src/`.
- **Admin:** vitest for notifications and settings, **15 files, 56 tests, pass** (new `notification-grouping.test.ts`). `tsc` reports no errors in the changed files.
- **Live, test build** (:3810 API / :5810 admin, `careadmin_notif_review`), visit "Q2 — Margaret" for "Margaret Okafor-NotifReview", carer "Amina Yusuf-NotifReview":
  1. Crons at 15:30 raised late-start → potential missed (late-start resolved "Escalated to Potential missed visit") and the safeguarding prompt. Unread 2.
  2. Office check-in via `POST /ecm/visits/:id/manual-attendance` → potential missed and safeguarding resolved "Checked in at 14:30". The actor got no "attendance recorded" alert. The audit trail reads in words.
  3. Three re-runs of both jobs → still one notification per kind.
  4. Visit reset → open alerts resolved "Visit reset to planned"; one new potential-missed alert.
  5. Bell UI: one entry per visit, five earlier alerts folded, greyed "Resolved · …", badge 1 matches the dashboard.
  6. Settings UI: safety-alert reason gate, audit rows, and the date format fix (found in this run: the first render showed a raw ISO timestamp).
- **Not verified live:**
  - Branch scoping with a second branch's users (the test DB has one office user). Covered by code and unit tests.
  - The geofence-override exclusion and the reworded manual-attendance trail line were changed after the live run; they are covered by type check and suites.
- **Deployment note.**
  - The migration backfills `kind`/`subject` on existing alerts.
  - On the first `ecm-missed-visit` run after deploy, the sweep resolves stale visit alerts in batches of 200 visits. On `careadmin` that will clear most of today's 261 unread.
  - Users opening the bell will see them as "Resolved · …" history.

## 6. Coordination, and what is still open

- **Owned elsewhere** (recorded in `coordination/ownership.md` by the "Project repositories" session). These wait for this batch:
  - JRY-70 (concern → safeguarding case);
  - JRY-179/180 (SOS outside a visit; SOS routing to on-call and escalation);
  - JRY-158 (flash recipients);
  - JRY-196/205 (incident notifications).
- **JRY-149** is partly done (NTF-003 and the org kind switches). Re-typing as dedicated notification types is open as NTF-023.
- **SOS exceptions deleted (NTF-005).** The only code path that deletes `EcmException` rows is test-alert clear (`context.test = true`). The three SOS rows were real (raised by the QA agent), so they were removed outside the application: a QA reset, script or DB tool. The reconciler now resolves such alerts, but whoever deleted them should be identified. Exceptions are evidence and should never be hard-deleted.
- **Proposed next fix batches (queued, in order):**
  1. **Channels and types:** NTF-023, NTF-024, NTF-025. One carer template per kind; email/SMS through message-delivery; per-user preferences by kind.
  2. **People and compliance:** NTF-028, NTF-029, NTF-030, NTF-036. Kinds, subjects and resolve for learning, compliance, supervision, policy and hours.
  3. **Care records:** NTF-026, NTF-027, NTF-031, NTF-033, NTF-034. Surveys digest, incidents, calendar, flash and medication text. Wait for the JRY-158/196/205 owner.
  4. **Housekeeping:** NTF-032, NTF-035, NTF-037, NTF-038.

## 7. Round 2: resolving NTF-023 to NTF-038 (8–9 Dec 2026)

The user asked for the open findings to be resolved under the work rules, with decisions made here and documented for review.

**How the work was split.** Three commits on the API branch and two on the admin branch:

| Batch | API commit | Admin commit | Findings |
|---|---|---|---|
| 2: channels and types | `507b79b9` (with batch 3) | `26beb1f1` (with batch 3) | NTF-023, 024, 025, plus the allocation-confirmation part of 036 |
| 3: people reminders | `507b79b9` | `26beb1f1` | NTF-028, 029, 030, 036 |
| 4: care records | `dab7b105` | none | NTF-026, 027, 031, 033 |
| 5: housekeeping and gaps | see the final commit | see the final commit | NTF-032, 035, 037, 038 (CQC part) |

Batches 2 and 3 share files, `notification-kinds.ts` and the admin preferences panel, so they are one commit with a combined message.

**Queueing.**
- My file claim was extended in `coordination/ownership.md` and announced to the "Project repositories" session before any file was touched.
- Two items stay queued behind other sessions, not done in parallel:
  - **NTF-034, medication.** `medication-notification.hook.ts` is in that session's active branch `fix-mar-append-only`.
  - **NTF-038, billing failures and new-referral alerts.** Billing and `referral-mailbox` are in the `journey-financial-controls` batch.

### Decisions made (for review)

| # | Decision | Why |
|---|---|---|
| D1 | Personal choices are stored **per alert kind** (`NotificationKindPreference`), and the shared notification types stay as they are. | This removes the cause of JRY-149 for every existing and future kind without migrating types or old rows. Muting "Other rota messages" no longer mutes late, missed or safeguarding alerts. |
| D2 | **Safety alerts always reach the bell.** A user can turn off their sound, email or text, but not the bell itself. Turning one off for everyone stays a Manager+ decision with a reason (round 1). | A carer's SOS or a missed visit must never disappear because one person muted it. The organisation-level gate keeps the Manager+ override rule. |
| D3 | **Email** for visit alerts follows the organisation's existing Dom Care "email" setting, and each person can opt out per alert. **Text** is opt-in per person, sent to the mobile number on their staff record. Both go out once per newly raised alert. | Email was already configured as "on", so it should now really be sent. Texts cost money and interrupt people, so nobody should get them without choosing to. Sending only on a newly raised alert means a re-run never emails twice. On-call routing (JRY-180) is left to its owner. |
| D4 | Carers get **one channel per change**: the Care app push. The bell copy goes only to carers the push could not reach. | The same news arrived twice, worded differently. Falling back to the bell keeps carers without a device informed. |
| D5 | Carer push wording comes from **one template per change**, built from the visit: client, day and time. | Five files used different words for the same event, and all of them showed the slot name. |
| D6 | **Survey answers**: one notice per survey per day that **updates in place** (`refreshOpen`, quiet, shown as new). | One notice per answer to every results user was the volume problem. A daily running count keeps the information without the flood, and matches the existing daily digest for unlinked answers. |
| D7 | The engine **derives a kind and a subject** for any notification that does not give them, from `metadata.eventType` and the record. | Every notice in CareFlow, including ones added later, can then be grouped in the bell and resolved, without editing each sender. |
| D8 | **Calendar**: one "added" notice per event, plus a real reminder at the reminder time, both run by a job. | The old code sent "reminders" on create and on every edit, and never at the reminder time. |
| D9 | One new background job, **`office-reminders`**, every 5 minutes. It covers calendar reminders, visits with no carer, and CQC deadlines. The Azure Function trigger, deploy list and README are updated. | One job instead of three keeps the infrastructure small. The job is in the catalogue, so it shows on the System jobs screen and is logged in `JobRun`. |
| D10 | **"Visit has no carer"** is a safety alert, sent by default 24 hours before the visit. The number of hours is set in Settings › Alerts (1–168). It resolves when a carer is allocated. | An unallocated visit used to surface only as a "potential missed visit" after the start time, which is too late to act on. |
| D11 | **CQC notification deadlines** alert the branch managers 6 hours before the 24-hour target (configurable 1–23) and again when overdue, until the notification is submitted. | Missing a statutory notification is an offence, and nothing in CareFlow warned about it. |
| D12 | **Audit views**: identical view events from the same user, for the same record and route, within 60 seconds are written once. | One page load wrote "Schedule Timeline Viewed" eight times. The access is still recorded. Every other event is always written. |
| D13 | Learning courses get their **own due-soon window** (`LearningSettings.assignmentDueSoonDays`, default 7), shown in Learning settings. | The certificate-expiry window (30 days) was being reused, so carers were told every day for a month. |

### What changed, per finding

**NTF-023: muting a shared type silenced safety alerts.** Fixed (D1, D2).
- **Model and migration:** `NotificationKindPreference` (userId, kind, bell, sound, email, text), migration `20270402020000_notification_kind_preferences`.
- **Engine:** `effectiveFor()` prefers the per-kind choice over the per-type one, and safety kinds are always on the bell.
- **API:** `GET/PATCH /notification-preferences/kinds`. Trying to take a safety alert off your own bell is refused with an explanation.
- **Admin:** Notification preferences has a new "Alerts" section, one row per kind, grouped. Other notification types now show plain names instead of codes such as `SCHEDULE_UNALLOCATED_VISIT`.
- **New kinds:** allocation-confirmation (`schedule.allocation_confirmation`) and rota-impact (`schedule.rota_impact`), so they can be muted on their own.
- **Tests:** `notification-channels.spec.ts`.

**NTF-024: email and text for visit alerts were only log lines.** Fixed (D3).
- `VisitAlertsService.sendChannels()` sends the same title and body as the bell.
  - **Email:** to recipients who have not opted out, with an escaped HTML version and an "Open in CareFlow" link.
  - **Text:** to people who opted in, at their staff-record mobile.
- **Message kinds:** EMAIL `visit-alerts` is now LIVE, and there is a new TEXT `visit-alerts` (LIVE). Administration › Message delivery switches and allowed lists still apply.
- **Callers:** the ECM alert and the late-visit alert, for a newly raised alert only.
- **Tests:** `notification-channels.spec.ts`.

**NTF-025: carers got push and bell copies in different words.** Fixed (D4, D5).
- **Wording:** `carer-push-text.ts` holds the templates: ASSIGNED, REMOVED, CALLED_OFF, CANCELLED, TIME_CHANGED, DETAILS_CHANGED, LEAD_NOW, LEAD_CHANGED. The push hook builds the text from the visit and falls back to a generic message if the visit is gone.
- **Call sites now using a template:** job-allocations (removed, time changed), schedule-lifecycle-impact, scheduled-jobs-housekeeping, scheduled-jobs, rota-reset, visit-plan-date-changes, service-user-over-care, schedule-allocation-notification (assigned, lead), and call-off.
- **Bell copy:** call-off and allocation send it only when no push was delivered.
- **Removed:** `visitAssignPushBody` and its test.
- **Not changed:** two `push.title` sites in `service-user-visit-plans.service.ts` and `visit-plan-date-changes.service.ts` (extra-visit assignment), which build their own text. They are outside this claim and are noted for the next pass.

**NTF-026: survey notices.** Fixed (D6, D7).
- **Answer notices:** one running notice per survey and day, not one per answer.
- **Text:** titles are not repeated in bodies; the follow-up due date uses the org date format; the call-list "phone them by" date is no longer a raw `YYYY-MM-DD`; "Survey sent: some people need a call" names the survey.
- **Reassignment:** reassigning a follow-up resolves the previous role's notice.
- **Reconciler:** `SurveyNoticesReconciler` runs inside the survey job every minute, up to 200 notices per run. It resolves when:
  - a follow-up has an outcome;
  - an action is closed or given to someone else;
  - the event-due or call-list task is done;
  - a later send succeeded after a "not sent" notice;
  - the survey closed (collect-asked and answer-count notices).
- **Tests:** `care-records-notices.spec.ts`, plus updated `surveys.service.spec.ts`, `survey-alerts.service.spec.ts` and `survey-reminders.service.spec.ts`.

**NTF-027: incident notices.** Fixed.
- **Links:** every incident notice now links to `/incidents/:id`.
- **Text:** descriptions are cut at a word, with an ellipsis (`incidentSnippet`).
- **Review flag:**
  - It has its own kind, `incident.review_flag`, in the Safeguarding group.
  - It names the person once, in the title.
  - It never names the person on a confidential incident, the same rule as the new-incident notice.
  - Severity shows as a label ("High"), not the stored code.
- **Lifecycle:** starting a review resolves "new incident" for the other managers ("Review started by …"), and closing the incident resolves all its notices.
- **Out of scope:** the missing incident and action notifications (JRY-196/205) belong to their owner.

**NTF-028: learning.** Fixed (D13).
- **Sending:** one `send()` wrapper gives every learning notice:
  - its kind (`learning.<event>`);
  - its subject (the assignment or certificate);
  - a link (`/learning` for carers; `/learning/assignments` or `/learning/certificates` for managers);
  - a de-duplication key per record and event, so "due soon" is no longer sent every night.
- **Supersession:** overdue resolves due soon; expired resolves expiring; completed late resolves the open due and overdue notices.
- **Resolution:** completing a course resolves its notices. A nightly `reconcileOpen()` resolves notices for completed or removed courses, and for certificates that have been renewed.
- **Text:** the course title is shown, never the certificate number.
- **Setting:** new `assignmentDueSoonDays` (migration `20270402030000_learning_due_soon_window`), shown in admin Learning settings.
- **Tests:** `reminder-lifecycle.spec.ts`, and an updated `learning-notification-expiry.spec.ts`.

**NTF-029: compliance and supervision.** Fixed.
- **Names:** name plus staff number, never an id fragment.
- **Dates:** in the org date format, stated once ("Expires in 30 days, on 05/12/2026"; "Due 14/12/2026 (3 days ago)").
- **Supersession:** each stage resolves the previous one, so there is one current reminder per document or per review.
- **Resolution:** run before each pass, it resolves when:
  - **compliance:** a later expiry date is recorded, or the check is removed;
  - **supervision:** the next due date moved on, or a session is booked.
- **Tests:** `reminder-lifecycle.spec.ts`, plus updated compliance and supervision specs.

**NTF-030: policies.** Fixed.
- One notice per reader (subject `PolicyReader`), resolved when that person acknowledges (in `policy-acknowledgements.service.acknowledge`).
- A reminder replaces the same person's earlier notice.
- **Text:** titles name the policy; bodies say "by when" once and give the reference; the push reads "Read and acknowledge it by …"; the manager summary is titled "Policy overdue: <title>".
- **Tests:** updated `policy-acknowledgement-notifications.service.spec.ts`.

**NTF-031: calendar.** Fixed (D8, D9).
- **Hook:** `service-user-calendar-notification.hook.ts` was rewritten.
  - "Added" is sent once per event, edits update it in place, and cancel or delete resolves it.
  - The person who added the event is not notified.
- **Reminders:** the `office-reminders` job sends them at start minus `reminderBeforeMinutes`, once per event and start time, and resolves them once the event starts, is cancelled or is removed.
- **Recipients:** managers are the client's branch managers (`resolveManagerUserIds`), not the first 20 holders of a role.
- **Tests:** `care-records-notices.spec.ts`.

**NTF-032: platform costs.** Fixed.
- Date in the org format, stated once.
- `metadata.href` replaces `route`, which the bell never followed.
- Own kind: `platform.cost_anomaly`.

**NTF-033: flash messages.** Fixed (text and lifecycle).
- The notice carries the flash message itself, plus "Shown until …".
- One current notice per client: edits update it in place, and clearing resolves it.
- Links to the client.
- **Not changed:** recipients. JRY-158 belongs to the "Project repositories" session.

**NTF-034: medication.** Queued, not changed. The file is in another session's active branch. The fix is ready to apply once that branch lands: use the visit-alert text module, and send controlled-drug "given" at INFO.

**NTF-035: audit log views.** Fixed (D12). The logic is in `audit-logs.service.ts` (`isRepeatView`). Tests: `office-reminders.spec.ts` ("audit log views").

**NTF-036: hours approvals and rota impact.** Fixed.
- **Text:**
  - "Over contract by 3h a week — <name>" and "Extra hours to approve — <name>", replacing the "+3h extra hours" wording.
  - "to be set to 20h" when there was no previous value, instead of "0h →".
  - The name is not repeated in the body.
- **Kinds:** `hours.request`, `hours.decision`, `hours.auto_approved`, `hours.over_care`.
- **Rota-impact notices:** name the person in the title, link to the rota, and are not sent to the person who made the change.
- **Allocation confirmation:**
  - goes to the visit's branch managers, not the person who allocated;
  - links to the visit;
  - one per carer and visit;
  - resolved when confirmed or when the carer is taken off.

**NTF-037: visit with no carer.** Fixed (D10). The new kind `visit.unallocated` is raised by `office-reminders` within the configured hours before the visit. The reconciler resolves it once a carer is allocated ("Carer allocated: Amina Yusuf") or the visit is cancelled. Tests: `office-reminders.spec.ts`.

**NTF-038: missing notifications.** Partly fixed.
- **Added:** CQC statutory-notification deadline alerts (D11), kind `cqc.deadline`, with the hours setting in Settings › Alerts.
- **Queued behind `journey-financial-controls`:** billing-failure and new-referral alerts.
- **Owned by "Project repositories":** incident and action notifications (JRY-196/205).

**Settings with numbers.**
- `NotificationKindSetting.config` holds them (migration `20270402040000_notification_kind_config`).
- Kinds declare their own `params` with limits.
- The settings API validates the values and records them in the audit description, e.g. `Turned on the "Visit has no carer" alert (Hours before the visit: 12)`.
- The admin Office alerts panel shows a number field and Save button per setting.

### Summary after round 2

| Severity | Found | Fixed | Partly fixed | Queued behind another session |
|---|---|---|---|---|
| High | 5 | 5 | 0 | 0 |
| Medium | 15 | 15 | 0 | 0 |
| Low | 17 | 16 | 0 | 1 (NTF-034) |
| Info | 1 | 0 | 1 (NTF-038) | billing and referral parts |
| **Total** | **38** | **36** | **1** | **1** |

### Verification (round 2)

- **API type check** (`tsc -p tsconfig.build.json`): no errors in `src/`.
- **Suites per batch** (results of the runs in this session):
  - Batch 2 (notifications, job-allocations, call-off, ecm, visit-attendance, schedule-lifecycle-impact, scheduled-jobs, housekeeping, visit plans): pass, after updating one spec that asserted the old push title.
  - Batch 3 (learning, employee-compliance, supervision, policies, hours approvals, rota impact, job-allocations, notifications): **574 tests pass**, after updating specs that asserted old wording or lacked the new mocks.
  - Batch 4 (surveys, incidents, calendar, flash, jobs, notifications): **1,486 pass, 2 fail**. Both failures predate this work:
    - `20261212090000_survey_audience_service_users › matches the Prisma model`: the regex expects single spaces, but the schema line is column-aligned in the base commit too.
    - `outside people: sending › honours opt-outs…`: it hard-codes a last-survey date of 10 Nov 2026, which is now more than 4 weeks ago, so the hold-back no longer applies. This is a date-dependent test, not a defect from this batch.
  - Batch 5: `office-reminders.spec.ts`, 4 tests pass.
- **Full API suite:** results in §8.
- **Admin:** type check clean for the changed files; notifications vitest 5 files, 20 tests pass after batch 2.

### Deployment steps

1. Run the migrations: `20270402020000_notification_kind_preferences`, `20270402030000_learning_due_soon_window`, `20270402040000_notification_kind_config`.
2. Deploy the Azure Functions app. The new timer `office-reminders` runs every 5 minutes; the deploy workflow's `EXPECTED_FUNCTIONS` list includes it.
3. Turn on email or text for visit alerts in Dom Care settings, if wanted. Staff then choose per alert in Notification preferences.

## 8. Final verification (9 Dec 2026)

**Full API suite** (`jest`, all 709 suites, on the batch-5 working tree): **6,798 passed, 7 failed, 15 skipped**.

| Failing test | Cause | From this work? |
|---|---|---|
| `notification kind settings › switching off a safety alert…` | The spec expected the old audit `oldValues` shape (batch 5 adds `config`). | Yes; spec updated, all 72 notification tests pass. |
| `outside people: sending › honours opt-outs…` | Hard-coded date (10 Nov 2026), now more than 4 weeks ago. | No; date-dependent. |
| `20261212090000_survey_audience_service_users › matches the Prisma model` | The regex expects single spaces; the schema line is column-aligned in the base commit `57c5c109`. | No |
| `secret column coverage (schema guard)` | `CqcMockInspectionTemplate.contentHash` and `QualityAuditTemplate.contentHash` are in the base schema. | No |
| `Medication OpenAPI contract` (3 tests) | Passes on its own (3/3, 25 s); times out under full-suite load. | No |

The four failures not caused by this work should go to the owners of those areas; they are not changed here.

**Live round-2 checks** on the test build (:3810 / :5810, `careadmin_notif_review`, `notif-review` data):

| Check | Result |
|---|---|
| Unallocated visit starting in 3 h, `office-reminders` cron at 09:30 | "Visit has no carer — Margaret Okafor-NotifReview" / "Planned 09/12/2026, 12:23–13:23. Allocate a carer in the rota." Manual re-runs sent nothing more. |
| Carer allocated, then the missed-visit scan | Resolved "Carer allocated: Amina Yusuf-NotifReview". |
| Late visit with Dom Care email on | Bell alert, and **one** email in the delivery log: `EMAIL visit-alerts admin@careadmin.local SENT "Late visit not started — Margaret Okafor-NotifReview"`. No repeat on re-runs. |
| `PATCH /notification-preferences/kinds` with Carer SOS bell off | Refused: "\"Carer SOS\" is a safety alert and always shows in the bell. You can turn its sound, email or text off; a Manager can switch it off for the organisation in Settings › Alerts." |
| The same for "Rota updated by a change" | Saved (bell and sound off). |
| Settings › Alerts (admin :5810) | Grouped kinds; "Visit has no carer" marked as a safety alert, with "Hours before the visit: 24" and Save. |

Found during the live check and fixed before commit: "Visit has no carer" declared email and text but the job did not send them. It now uses the same Dom Care switches and personal choices as the other visit alerts, with a test.

**Not run live:** the survey, calendar, incident, policy, learning, compliance and supervision paths need people, courses, policies and surveys that the empty test database does not have. They are covered by unit tests only (listed per finding in §7).

## 9. NTF-034 medication, and JRY-229 (9 Dec 2026)

**Queueing.** The "Project repositories" session finished and released `medication-notification.hook.ts` on `fix-mar-append-only` (commit `4381ee4f`, MAR append-only corrections, dose timing, CD stock ledger).
- This branch was rebased onto that commit: `git rebase --onto 4381ee4f 57c5c109`, with no conflicts. A backup of the pre-rebase head is kept as `backup/notif-review-before-stack`.
- **Merge order:** `fix-mar-append-only` must be merged first, then this branch.
- The rebased commits are `f2e032d8`, `d2129dd5`, `96587215` and `c2c5ff81`. They replace `dca4211a`, `507b79b9`, `dab7b105` and `710112ae`.

**NTF-034: medication alerts. Fixed.**
- **Text:** the client is named once, in the title (`clientDisplayName`). The body says what, when and why, for example "Codeine 30mg given at 10:05 on 09/12/2026. Given 1 h after the last dose (minimum gap 4 h)." It no longer repeats the name ("— Doris Clarke").
- **Kinds:** each can be switched in Settings › Alerts and muted per person.

  | Kind | Safety-critical |
  |---|---|
  | `medication.missed` | yes |
  | `medication.refused` | yes |
  | `medication.not_given` | yes |
  | `medication.off_window` | yes |
  | `medication.prn_over_limit` | yes |
  | `medication.stock_discrepancy` | yes |
  | `medication.controlled_given` | no (information) |

- **Severity:**
  - A routine controlled-drug "given" is **INFO**. It is a record to see, and the CD register is where it is recorded.
  - Missed, refused, not given and off-window doses are WARNING, or CRITICAL when the dose is time-critical (unchanged from that branch).
  - A **controlled** PRN dose over its limit is CRITICAL.
- **De-duplication:** one alert per MAR record (`mar-event:<id>`). The stock discrepancy keeps one open alert per medication, updated in place with the latest balance (`cd-stock:<medicationId>`, `refreshOpen`).
- **Corrections:** when a MAR record is corrected (the old one is superseded, JRY-78), the alert about the replaced record is resolved with "The record was corrected". The bell then never shows "missed" for a dose that was in fact given. The check runs inside the hook on the next MAR event for that client, so their MAR files did not need changing.

**JRY-229: three controlled PRN doses, one "Controlled medication given".** Not a de-duplication bug.
- The hook had no de-duplication at all.
- Each of the three doses raised exactly one alert, titled by its most serious part: one "Controlled medication given" and two "PRN given over limit".
- The real defect was that the over-limit titles did not say the drug was controlled. Every medication title now says "(controlled drug)" when it applies, and over-limit controlled doses are CRITICAL.
- One alert per dose remains the design; the CD register holds every dose.

**Tests.**
- New `src/medications/medication-notification.hook.spec.ts` (4 tests), including the three-dose case.
- Medication, medication-administration, employee-app and notifications suites: 60 suites, **386 tests pass**.
- Full suite on the rebased branch: in §10.

## 10. Full suite on the stacked branch (9 Dec 2026)

Full API run (`jest`, 714 suites) on this branch stacked on `fix-mar-append-only` `4381ee4f`, with NTF-034: **6,832 passed, 6 failed, 15 skipped**.

The 6 failures are the four older issues listed in §8:
- survey_audience migration regex;
- outside-people date-dependent test;
- secret-column guard on `contentHash`;
- Medication OpenAPI contract, 3 tests, which time out only under full-suite load. The "Project repositories" session is checking this one.

None comes from this work.

## 11. Medication dose with no visit (JRY-144 / D20, 9 Dec 2026)

**Stacking.** The "Project repositories" branch `fix-mar-append-only` moved on to `9865da62` (JRY-144: dose times matched to visits; `ServiceUserMedication.doseCoverageResolution` and `doseCoverageNote`).
- This branch was rebased onto it (`git rebase --onto 9865da62 4381ee4f`, no conflicts).
- Merge order is unchanged: theirs first.

**The gap.** A regular medicine can be saved with dose times no visit covers. On the MAR these doses show as "NV" and are dropped from due and missed counts, so no carer ever sees them. Nobody was told.

**Decision (D14).** An hourly safety alert, kind `medication.dose_no_visit`, sent from the `office-reminders` job on the first run of each hour. No new trigger is needed.
- **What it checks:** every active regular medicine with scheduled times, using their `assessVisitCoverage` against the person's active visit plan. This also catches doses that become uncovered later, when a visit plan is edited after the medicine was saved.
- **No alert for:**
  - `FAMILY_OR_SELF`, because the office has recorded who gives those doses;
  - a person with no active visit plan, because coverage cannot be judged.
- **Who gets it:** the client's branch managers. One alert per medicine (`dose-no-visit:<medicineId>`), updated in place (`refreshOpen`) when the uncovered times change.
- **Text:** "Medication dose has no visit — Doris Clarke" / "Metformin 500mg at 13:00 (every day). A visit is to be added: <note>. Add a visit at that time or move the dose time." Without a recorded arrangement, the middle sentence reads "No carer will see these doses."
- **Resolved when:** every time falls in a visit; the medicine stops or is removed; or the family or the person is recorded as giving it. The reason is shown in the bell.
- **Settings:** it can be switched in Settings › Alerts (safety alert: Manager+ with a reason) and muted per person, except the bell.

**Tests.**
- `office-reminders.spec.ts`: raised, the family/self exemption, and resolved, plus the earlier 4 tests (7 in total).
- Notifications, medications, medication-schedules, medication-charts, service-user-medications, medication-administration, jobs and visit-plan-jobs suites: 36 suites, **281 tests pass**. The full-suite result in §10 was run before this rebase.

## 12. Re-stacked on `fced3dbf` (9 Dec 2026)

**Rebase.** `fix-mar-append-only` moved on to `fced3dbf`, adding:
- `9ac0453c`: Medication OpenAPI contract timeout fixed.
- `be028d18`: JRY-145, recorded medicine stops.
- `fced3dbf`: JRY-146, the `medication-review-reminders` job.

This branch was rebased onto it (`git rebase --onto fced3dbf 9865da62`) with no conflicts. A backup of the pre-rebase head is kept as `backup/notif-review-before-fced3dbf`. Merge order is unchanged: theirs first.

**Job catalogue.** Both new jobs are kept: their `medication-review-reminders` (hourly at :35) and this branch's `office-reminders`. `job-catalogue.spec.ts` now expects **22 jobs: 17 functions and 5 container jobs**.

**Open item (theirs, not changed here).** The catalogue marks `medication-review-reminders` as an Azure Function, but on their branch it is missing from:
- `functions/src/jobs.ts` (the timer trigger);
- `.github/workflows/deploy-azure-functions.yml` (the deploy list).

As it stands it would never run in production. This was reported to the "Project repositories" session, which owns that job.

**Full suite.** 717 suites: **6,855 passed, 3 failed, 15 skipped**. The 3 failures are the older issues from §8:
- survey_audience migration regex;
- outside-people date-dependent test;
- secret-column guard on `contentHash`.

The Medication OpenAPI timeout is fixed by `9ac0453c`.

## 13. Re-stacked on `d9abffd5`; migrations moved to their own date range (9 Dec 2026)

**Rebase.** `fix-mar-append-only` moved on to `d9abffd5`, adding:
- `fd472d00`: their migrations renamed into `20270401…`;
- `4b47da3b`: main `f8a57cce` merged in (journey task-reset and consent hotfix);
- `d9abffd5`: `medication-review-reminders` gets its Azure Function timer at :30.

This branch was rebased onto it (`git rebase --onto d9abffd5 fced3dbf`). A backup of the pre-rebase head is kept as `backup/notif-review-before-d9abffd5`.

The deploy workflow's function list conflicted twice: in batch 4, where the job was still `calendar-reminders`, and in batch 5, where it became `office-reminders`. Both times both sides were kept. The final list has both `medication-review-reminders` and `office-reminders`.

**Migration date range (decision D15).** Main's hotfix adds `20270309000000_task_reset_consent_void_verification_history`. That has the same timestamp as this branch's first migration, and the journey session asked each branch for its own migration date range. This branch's four migrations are renamed, contents unchanged:

| Old | New |
|---|---|
| `20270309000000_notification_lifecycle` | `20270402000000_notification_lifecycle` |
| `20270309020000_notification_kind_preferences` | `20270402020000_notification_kind_preferences` |
| `20270309030000_learning_due_soon_window` | `20270402030000_learning_due_soon_window` |
| `20270309040000_notification_kind_config` | `20270402040000_notification_kind_config` |

They now sort after main's `20270309…` and the MAR branch's `20270401…`, which matches the merge order.
- **Any database that already applied the old names** must rename its `_prisma_migrations` rows first:
  `UPDATE "_prisma_migrations" SET migration_name = '20270402' || substr(migration_name, 9) WHERE migration_name ~ '^20270309(000000_notification_lifecycle|020000_notification_kind_preferences|030000_learning_due_soon_window|040000_notification_kind_config)$';`
- Only this review's own test database (`careadmin_notif_review`) had them, and it was renamed this way.
- `prisma migrate deploy` then applied the 8 migrations from the other branches on top, and `migrate status` reports the schema up to date.

**Tests.**
- `functions/test/trigger.test.ts`: title corrected to 17 function jobs; the list already had all 17. Functions tests: 14 pass.
- Full API suite (720 suites): **6,875 passed, 3 failed** (the older issues in §12), 15 skipped.
