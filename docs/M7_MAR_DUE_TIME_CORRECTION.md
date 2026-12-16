# M-7: correct the due times of office-recorded doses (one-off)

## What was wrong
The office medication screens saved a dose's due time as if it were UTC: "08:00" on a July day was stored as 08:00Z, which is 09:00 in London. The carer app stored the real time. Winter times are right in both.

## What the release already does, without this script
- New doses store the due day and clock time (`dueDate`, `dueTime`) and the real instant, worked out by the API.
- Old records are read correctly on the MAR chart, the dose lists, the dashboard, the carer app and the family portal (`src/medications/mar-due-time.util.ts`).
- An office screen that was open before the release keeps working. Its records are read as old ones, and this script corrects them.

Known limit until the script has run: lists that pick doses by day can put an old office dose due between 23:00 and 23:59 in summer on the next day. The MAR chart itself is right.

## What the script changes
Only `scheduledDateTime`, `dueDate` and `dueTime`, on current, non-PRN doses the office recorded before the release, where the UTC and organisation clock times differ. Never the time given, outcome, notes or who recorded it.

How it knows a record was saved as UTC:
1. The medicine's own slot time matches the stored UTC clock time.
2. With no slot to compare (blister packs): the record has an office author and no carer-app time. The dry run marks these "Check it".

Left alone: winter records, carer-app records, PRN doses, and replaced or deleted records.

## How to run it
Run it after this API **and** the admin are live, so no old office screen is still saving.
1. Take a database backup.
2. Dry run (changes nothing), in the live API release folder with `DATABASE_URL` as the API uses it:
   ```
   node dist/src/data-fixes/m7-mar-due-times.run.js > m7-dry-run.txt
   ```
   On Azure, run the `migrate` image as a one-off job with the same command.
3. Have a manager check the list. A note "may be recorded twice" means the office and a carer both recorded that dose: check both records on the MAR.
4. Apply: the same command with `--apply`. It prints a run id, which is on every audit entry.
5. Dry run again: it must say `0 to change`.

**To undo one record:** put back `oldValues` from its audit entry (`action = 'mar_due_time_corrected'`).
