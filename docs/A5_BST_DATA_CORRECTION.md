# A5 summer-time data correction (one-off)

Decided 14 Dec 2026: "correct only the future summer records".

## What was wrong

Before the A5 admin fix, two admin forms saved the time a person typed as if it were UTC (`${value}:00.000Z`):

| Form | Stored in |
|---|---|
| Employee → Absences | `employees.EmployeeAbsenceRecord.fromDateTime / toDateTime` |
| Special visits | a rota job: `scheduling.ScheduledJob` (`metadata.special = true`), its `ScheduledVisit` and the carer's `JobAllocation`. A visit waiting for a manager is a pending `EmployeeHoursApproval` (`SERVICE_USER_VISIT_OVER_HOURS`, `requestPayload.kind = SPECIAL_VISIT`). |

In British Summer Time the stored time is an hour late: "09:00" typed for a July day was saved as 09:00Z, which is 10:00 in London. Winter times are right, because London is UTC+0 then.

These are **not affected** and are not touched:
- **Service-user absences.** They are saved as a date plus an "HH:mm" text time, never converted. The A5 change there only fixed the date used for "today".
- **Absences made from a holiday booking** (`holidayId` set). The API writes them from the booking; the old form never wrote them.
- **Enquiry and referral times.** They used the browser time zone and are correct on UK computers.

## What the correction does

`src/data-fixes/a5-bst-form-times.ts` (runner: `a5-bst-form-times.run.ts`) reads the stored UTC clock face as the time that was typed. It converts that time the way the fixed forms do: in the organisation time zone (Settings → General), using `combineOperationalDateAndHm`.
- **Summer:** one hour earlier.
- **Winter:** no change.
- **Start and end are converted separately**, so a span across a clock change gets the right offset at each end. For example, Sat 27 Mar 2027 20:00 to Mon 29 Mar 08:00 keeps its winter start and moves only its summer end.

### Which records are changed (all must hold)

1. **Future.** The real start is after the moment the script runs. Anything past, started or ongoing is left alone. Special visits must also not have started: their job status is DRAFT, UNALLOCATED, ALLOCATED or NEEDS_ATTENTION.
2. **Summer.** The conversion changes the value. In London that means British Summer Time.
3. **Saved by the old forms.** The record was last written before `--written-before`, the time the fixed admin went live:
   - **Absences:** `updatedAt` is before the cut-off. Any save through a fixed form after go-live bumps `updatedAt`, so that record is never shifted.
   - **Special visits:** made before the cut-off by the special-visit form (its creation audit row has `source: special_visit`), **and** its times still equal the times it was made with. A visit moved on the rota since then was placed by hand, so it is left alone.
   - **Visits waiting for a manager:** the request was made before the cut-off.
4. **Not already corrected.** Every change writes an audit row (`module SCRIPTS`, `action bst_form_time_corrected`, old and new values, run id). Any record that already has one is skipped. This is checked again inside each record's transaction, and the update only applies if the row still holds the old values.

**Why a cut-off time rather than a marker on the record:** the old forms left nothing on the record to tell their saves apart, and adding a marker now would need the fixed forms to write it (another schema change). The go-live time works with what is already stored:
- **Absences:** `updatedAt`.
- **Special visits:** the creation audit row.
- **Visits waiting for a manager:** the request's `createdAt`.

The audit row is the second guard, and it is what makes a second run a no-op.

**Picking the cut-off:** use the time the admin deploy **started** (UTC), not when it finished.
- An earlier cut-off can only leave some old-form saves uncorrected. They are listed nowhere, and staff can retype them.
- A later cut-off would shift saves made through the fixed form. On the local test, a later cut-off picked up the three fixed-form records.
- The script refuses a cut-off in the future.
- Known limit: someone with the old admin still open in a browser tab after the deploy can keep saving old-style times until they reload. Those saves are after the cut-off, so they are not corrected.

### What else is changed with the record, and what to refresh

**Special visits:** the record is the rota visit. The script moves these together:
- the job;
- its visit row (when its times match the job);
- the carer's allocation;
- a pending carer-hours request for that visit (its own copy of start and end, used to put the carer on it on approval).

The rota board, carer app, weekly-hours totals and pay read these live, so **nothing needs refreshing**.

A few smaller effects of special-visit moves:
- **Typed for 23:00–23:59:** such a visit showed on the next day. It moves back to the day it was typed for, and the dry run notes it.
- **Schedule batch:** the visit's schedule batch (a grouping by UTC day) is not moved.
- **Timebank week:** a timebank reservation keeps its week. The week can only differ for a visit typed for Sunday 23:00–23:59.

**Visits waiting for a manager:** the request is corrected (date, start/end, HH:mm and the saved form values), so approving it makes the visit at the right time.

**Absences:** absences are checked **live** when a carer is put on a visit (allocation rules), and by pay, reports and the carer app. Visits already given out are **not re-checked**. For each corrected absence, the dry run lists the carer's visits that:
- the corrected absence **now covers**: reallocate these by hand on the rota;
- sat only inside the old, wrong hour: the absence no longer covers them.

## How to run it in production

Run it **with the deploy, not before**: once both the fixed admin and this API release are live.

1. Note the time the admin deploy started, in UTC (for example `2026-12-20T18:30:00Z`).
2. Take a database backup, the same way as before a migration.
3. **Dry run** (changes nothing). Run it from the live API release folder, with `DATABASE_URL` as the API uses it:
   ```
   node dist/src/data-fixes/a5-bst-form-times.run.js --written-before 2026-12-20T18:30:00Z > a5-dry-run.txt
   ```
   - **Allforcare VPS:** run it in the live release folder on the server.
   - **Azure:** run the `migrate` image as a one-off job with this command; it contains `dist`.
   - **From a checkout:** `npx ts-node --transpile-only src/data-fixes/a5-bst-form-times.run.ts …`

   Each record is listed as `CHANGE` or `LEAVE`, with the record id, the person, the old and new time (in London time and UTC), why a record is left, and notes about rota visits.
4. Have the list checked. Then **apply** with the same cut-off:
   ```
   node dist/src/data-fixes/a5-bst-form-times.run.js --written-before 2026-12-20T18:30:00Z --apply
   ```
   It prints a run id; every audit row from this run carries it.
5. Run the dry run again. It must show `0 to change`.
6. Act on the "Rota:" notes: reallocate any visit a corrected absence now covers.

**To undo one record:** set the old values back from its audit row (`action = 'bst_form_time_corrected'`, `oldValues`).

## Verified locally (careadmin_admin_fixes, 14 Dec 2026)

The test records were made through the API the way the old forms sent them: typed time + `Z`. Carer: Amina Yusuf. Service user: Abeeha Journey. All are labelled "Abeeha test".

| Record | Typed | Result |
|---|---|---|
| Future July absence | 15 Jul 2027 09:00–17:00 | 09:00Z–17:00Z → 08:00Z–16:00Z |
| Future July special visit (job, visit, allocation) | 15 Jul 2027 18:00–19:00 | 18:00Z–19:00Z → 17:00Z–18:00Z |
| Absence across the March clock change | 27 Mar 20:00 – 29 Mar 08:00 | start kept, end 08:00Z → 07:00Z |
| Future July morning absence | 16 Jul 2027 09:00–12:00 | → 08:00Z–11:00Z. The dry run noted the carer's 09:15 visit, saved through the fixed form, which the corrected absence now covers. |
| Future January absence and special visit | 20 Jan 2027 | unchanged |
| Past July absence and special visit | 10 Jul 2026 | unchanged |
| Absence and special visits saved after the cut-off (real UTC) | Jul 2027 | unchanged |

Each change has its audit row. A second `--apply` changed nothing.
