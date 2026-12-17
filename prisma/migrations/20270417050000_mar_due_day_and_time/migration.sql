-- M-7: a dose's due day and clock time, as the organisation reads them. Empty on records saved before this
-- release: those are read by src/medications/mar-due-time.util.ts and corrected only by the M-7 data script.
ALTER TABLE "service_users"."MedicationAdministrationEvent"
  ADD COLUMN "dueDate" DATE,
  ADD COLUMN "dueTime" VARCHAR(5);
