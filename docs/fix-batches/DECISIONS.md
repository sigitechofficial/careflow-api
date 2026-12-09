# Fix batches: decisions taken on the user's behalf

On 7 Dec 2026 the user asked for the logged issues to be resolved without stopping, with the work rule unchanged:
- enterprise fixes at the root cause, no patches;
- every gate configurable in admin settings, with a Manager+ override that needs a reason;
- safe defaults.

Where a choice would normally need the user, the decision is taken here and recorded. Review any line and reverse it if needed; each names what to change.

## Ownership and process

**D1: Split fix ownership by area.**
- "Referral to paying user journey review" keeps the 132 items mapped to its scope (`coordination/jry-rp-crossref.md`), plus its own RP and QA batches.
- "Notification repetition and redundancy review" owns notification, alert-routing and preference code.
- This session takes items outside both: medication and MAR, observations, clinical records, incidents with Duty of Candour and RIDDOR, complaints, and workforce lifecycle.
- The register is `coordination/ownership.md`.

*Why:* three sessions editing the same files in parallel would overwrite each other. This follows the rule to queue overlapping batches, never run them in parallel.

**D2: Each fix batch runs in its own worktree, branch and database.**
- Worktrees `wt/fixes-api` and `wt/fixes-admin`; branch `fix-mar-append-only`; DB `careadmin_fixes`, a copy of `careadmin`; API on :3800.
- Nothing is pushed or merged to `main` without the user's approval.

*Why:* this never disturbs the shared test servers (:3000, :5173) or the other sessions.

## Medication (JRY-78, 79, 80)

**D3: MAR records are append-only; a correction needs a reason. This is not a switchable setting.**
- A different outcome for a recorded scheduled dose creates a new record and marks the original superseded. A DB trigger keeps superseded records read-only.
- The reason (min 10 characters) is always required.

*Why:* the MAR is a legal record (NICE SC1, CQC Regulation 12 and 17). A correction without a trace cannot be defended. This is record-keeping integrity, not a care gate a manager should override, so the gates-with-override rule does not apply.

*To reverse:* add an org setting, but this is not recommended.

**D4: Missed and refused doses always alert the office. The existing setting "Required medication not given" (default on) controls alerts for scheduled doses recorded not given, held or cancelled.**
- Time-critical medicines alert at CRITICAL.

*Why:* the setting existed but nothing read it (JRY-80). Missed and refused already alerted, and switching those off would reduce safety.

**D5: A carer must be clocked in to record a dose (setting `marRequireCheckIn`, default on).**
- The manager route is the office MAR, which records on a carer's behalf with a reason.

*Why:* a dose recorded away from the person cannot be trusted (JRY-79). Consent recording already requires check-in. Defaulting to "on" is the safe choice.

**D6: A dose given outside its window: default "ask for a reason and alert the office" (`marDoseWindowMode = REASON`), not "block". Window 60 minutes for ordinary medicines; a time-critical medicine uses its own tolerance (default 30).**

*Why:* blocking a late dose can harm the person more than recording it late with a reason. The office is alerted, at CRITICAL for time-critical medicines. Organisations that want a hard stop can choose BLOCK; the office then records the dose with a reason.

**D7: Timing is judged on the time the phone recorded the dose, so offline recording still works.**

*Why:* carers record offline and sync later. Trusting device clocks is a wider issue, already logged as JRY-40 and JRY-186 (G-08), and is fixed there.

**D8: Carer outcomes and reasons must come from the governed medication visit-outcome catalogue. Unknown codes are refused.**

*Why:* the catalogue existed (Settings › Visit outcomes) but the carer path did not use it (JRY-80).

**D9: The scheduled dose's own due time is stored, not the visit start.**

*Why:* MAR charts and lateness need the real due time. Matching records to visits uses the visit and schedule, so this changes no matching.

## Carer mobile app (outside this workspace)

**D10: API changes the carer app must handle are listed in each commit message as a "carer app contract".**
- Batch 1:
  - `correctionReason` and 409 `MAR_CORRECTION_REASON_REQUIRED`;
  - `timingExceptionReason` and 409 `MAR_TIMING_REASON_REQUIRED`;
  - 409 `NOT_CHECKED_IN` and `MAR_OUTSIDE_DOSE_WINDOW` on dose recording.

*Why:* the mobile repository is not in this workspace. The API answers are self-describing, so the app can ask for the reason and resend.

## Medicine stock and PRN limits (JRY-81)

**D11: A PRN medicine needs its indication, minimum gap, maximum per dose and maximum in 24 hours (setting `marPrnLimitsRequired`, default on).**
- The check runs when a medicine is created, and on an update only when the update touches the kind or the PRN fields.

*Why:* without limits the carer app cannot warn before an overdose. Checking only PRN-touching updates means older PRN records with missing limits do not block unrelated edits (such as a note); they are fixed the next time someone edits their PRN details.

**D12: Every medicine has a stock ledger: deliveries add stock, given doses use it, corrections reverse it, and manual movements (returned, destroyed, count correction) need a reason. A controlled drug also needs a witness name.**
- A balance only exists once the register is opened, by a delivery or a count correction.
- The office is alerted at CRITICAL only when a controlled drug's opened register goes negative.
- A count correction takes the number physically counted, and the API records the difference from the ledger in one serializable transaction. A count that matches is still kept, as a confirmed count.
- Reversing a corrected dose nets off the doses used and never opens the register.
- Manual movements are audited as `medication_stock_movement_recorded`, with the balance before and after.

*Why:* stock for ordinary medicines is often not counted, so alerting on them would be noise. A negative controlled-drug balance is a reportable discrepancy (CD register). Ledger rows are tied to the MAR record, so a corrected dose never counts twice.

## Allergy check (JRY-134)

**D13: The drug-class list is kept in code (`medication-allergy-match.util.ts`) until medicines are coded against dm+d (JRY-60).**
- Classes: penicillins (cephalosporins reported as a caution), cephalosporins, NSAIDs, sulfonamides, opioids, tetracyclines and macrolides.
- Matching is on whole words, so "Code" does not match "Codeine".

*Why:* a name-only check missed Amoxicillin for a penicillin allergy. dm+d is the proper long-term source; a hand-kept list in the database would be a second unmanaged copy.

**D14: Adding a medicine that conflicts with a recorded allergy is blocked by default (setting `marAllergyConflictMode`: BLOCK or WARN).**
- Override: the new permission `service_users.medications.allergy_override` (granted to Super Admin, Admin, Registered Manager and Manager), with a reason of at least 10 characters, audited.
- The admin add, blister-pack and edit dialogs show the matched allergies and ask a permitted user for the reason.
- A cross-sensitivity caution (penicillin and cephalosporin) blocks the same way, because the prescriber's confirmation is the reason.

*Why:* follows the gates rule: configurable, safe default, Manager+ override with a reason.

**D15: In a blister pack, if one item is refused for an allergy, the items before it stay in the pack and the user is told which item was not added.**

*Why:* pack items were already saved one by one. Making a pack save atomic is a separate change to the pack API, logged as a follow-up rather than mixed into this one.

## Test environment

**D16: For live tests, the geofence restriction (`domRestrictJobOutsideGeofence`) was turned off on `careadmin_fixes` only.**
- The shared `careadmin` database is unchanged.

*Why:* the test carer is not at the client's address, and check-in is needed to test dose recording.

## Found while testing, logged rather than fixed here

**D17: These were found during the live tests. They are outside this batch's files or owners, so they are logged as follow-ups, not patched here.**
- The carer "Controlled medication given" alert fired once for three controlled-drug doses. The notification session found there was no de-duplication: each dose had one alert, titled by its most serious part (two were "PRN given over limit" without saying "controlled"). It is fixed in their `d7c0dbc6` (stacked on this branch) as JRY-229.
- A liquid dose of "5ml" is counted as 5 units against stock delivered in bottles. The ledger needs a stock unit per medicine (tablets, ml, patches) before liquids can be balanced. Until then, liquid stock counts should be read as ml only when deliveries are also entered in ml.
- The carer client-detail screen marks a medicine time-critical when its name contains "insulin" or "lantus". It should use only the medicine's `timeCritical` flag, which the office sets (the name check is a safety net, but it hides a missing flag from the office).
- Blister-pack items are saved one at a time (see D15). An atomic pack save needs a pack-level API.

## Dose times with no visit (JRY-144)

**D18: A dose time is judged against the visit windows, using the same rule the carer app uses (the due time falls inside the visit's planned start and end).**
- On save, the check uses the active visit plan's enabled weekly slots, because future visits are generated from them. Monthly slots are not counted.
- On the MAR, the check uses each day's real visits (cancelled and called-off visits excluded) up to the last day the rota has been generated. After that day it uses the plan slots.

*Why:* the carer only ever sees doses that fall in a visit, so the MAR must agree with what carers see. Real visits also catch days the rota leaves empty: on the fix DB, Doris has no visits on 12–13 Dec.

**D19: Saving a regular medicine whose dose times no visit covers is blocked by default (setting `marUncoveredDoseMode`: BLOCK or WARN).**
- To save, the user chooses how the doses will be given, "family or the person themselves" or "a visit will be added", and writes a note of at least 10 characters.
- The choice is kept on the medicine (`doseCoverageResolution`, `doseCoverageNote`) and in the audit.
- No manager permission is needed. This is a care arrangement, not an override of a safety check: the doses are still shown, as "No visit" or "Family / self", never as given.
- When the person has no active visit plan, nothing is blocked, because medicines are often set up before the plan is activated.
- The same check runs on the medicine form and on the single-schedule add and edit endpoints.

*Why:* this follows the gates rule (a configurable gate with a safe default) without making a coordinator wait for a manager to record that a family member gives a dose.

**D20: An uncovered dose shows "No visit" (NV) on the MAR, or "Family / self" (FS) when that is the recorded arrangement.**
- It is not counted as due, missed or in MAR completion.
- Today's NV count is in the chart summary (`notOnVisit`). The office can still record an outcome on such a cell, for example F (given by family).
- The office alert is built by the notification session: commit `14b57e10` on `claude/bold-pike-e6c330`, stacked on this branch. It runs hourly, is a safety kind (`medication.dose_no_visit`), goes to branch managers, and is resolved when the times are covered or FAMILY_OR_SELF is recorded.

*Why:* counting doses nobody will give as due made compliance figures false (JRY-145 saw 25%). Hiding them would lose the record of the gap, so they stay visible.

**D21: The schedule preview reuses the save form's schedule item, so the dialog sends one payload shape to both.**

*Why:* the root cause of the "property dose should not exist" 400 was a second, narrower copy of the item DTO.

## Stopping a medicine (JRY-145)

**D22: Every pause, stop, cancel or restart is kept as a row in `MedicationStatusChange`.**
- Each row holds the reason code, notes, who authorised it (role and name), the source reference and the effective time.
- The table is append-only: a database trigger refuses updates and deletes.
- The setting `marStatusChangeDetailsRequired` (default on) requires a reason and a named prescriber. "Entered in error" and "the person declined" are not prescribing decisions, so they need no prescriber. "Other" needs notes.
- Restarting needs the same details as stopping.

*Why:* NICE SC1 expects the reason and the authorising clinician for every change, and a medicine can be paused and restarted many times. Columns on the medicine would keep only the last change. The reason and authoriser lists are kept in code, as the drug classes are (D13), until clinical terminology is managed.

**D23: The effective time may be now or up to 7 days back, never in the future.**
- A stop planned for later uses the medicine's end date, which already ends it on that day.
- A stop dated earlier sets the end date to that time. Doses recorded after it stay on the MAR (append-only); they are not removed.

*Why:* one way to schedule a future stop avoids two competing mechanisms. Seven days covers "the GP stopped it on Monday" without allowing history to be rewritten.

**D24: A dose already recorded on a visit keeps its medicine on that visit's list after the medicine is stopped.**
- The carer sees it tagged "Stopped" (`medicationStatus`), can still correct that record, and cannot record a new dose: 409 `MEDICATION_NOT_ACTIVE`.
- A medicine added today starts today, and its doses before the time it was added are not due (`firstDoseTime`; the user can give a first-dose time instead).

*Why:* a carer who no longer sees a dose they gave may record it again elsewhere. Before this change, recording a new dose on a stopped medicine was accepted. Doses that fell before the prescription existed counted as missed and lowered MAR completion.

## Carer mobile app contract (batch 2)

- 409 `MEDICATION_NOT_ACTIVE` when recording a new dose on a medicine that is not active.
- Items carry `medicationStatus` and a "Stopped" or "Paused" tag.

## Medication reviews (JRY-146)

**D25: A medication review records the clinician who carried it out (GP, pharmacist, nurse prescriber or other prescriber) and their name. It also records the findings, the changes made, the medicines concerned and the next review date.**
- The review date cannot be in the future. The next review must be after the review and after today.
- With no next date, it is the review date plus `medicationReviewIntervalDays` (Settings › Reviews & reminders, default 180).
- The existing `reviewedById` (a staff member) stays optional: the review is a clinician's, not the office's.
- Changes to the medicines themselves are still made on each medicine (stop, start, dose), where they get their own history (D22). The review records why.

*Why:* this follows NICE SC1. The JRY-146 repro (a past next date with no reviewer) is now refused. The 180-day default reflects six-monthly review for people with care and support needs; organisations can set it from 7 to 730 days.

**D26: Medication reviews join the shared review-reminder framework.**
- New subject `MEDICATION_REVIEW` in ReviewReminderLog, and an hourly job `medication-review-reminders` at :30 (Azure Function timer `0 30 * * * *` and deploy workflow entry).
- Only each person's latest review counts.
- Due soon is INFO, overdue is WARNING, sent to the key worker, named nurse and branch managers. Overdue reviews repeat every `reminderRepeatDays`.
- Turned on or off with `medicationReviewRemindersEnabled`.

*Why:* care plans and assessments already use this framework, so the reminders behave the same and are sent exactly once each.
- Not built: a reminder for people on medicines who have never had a review. There is no due date to anchor it to. This is logged as a follow-up for the medication dashboard.
