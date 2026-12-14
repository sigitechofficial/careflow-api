-- MAR records are append-only (JRY-78). A correction creates a new event and stamps the event it
-- replaces; the replaced event stays on file for the audit trail and the legal MAR history.
ALTER TABLE "service_users"."MedicationAdministrationEvent"
  ADD COLUMN "supersededAt" TIMESTAMP(3),
  ADD COLUMN "supersededByEventId" UUID;

CREATE UNIQUE INDEX "MedicationAdministrationEvent_supersededByEventId_key"
  ON "service_users"."MedicationAdministrationEvent"("supersededByEventId");

CREATE INDEX "MedicationAdministrationEvent_supersededAt_idx"
  ON "service_users"."MedicationAdministrationEvent"("supersededAt");

ALTER TABLE "service_users"."MedicationAdministrationEvent"
  ADD CONSTRAINT "MedicationAdministrationEvent_supersededByEventId_fkey"
  FOREIGN KEY ("supersededByEventId") REFERENCES "service_users"."MedicationAdministrationEvent"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

-- An event cannot replace itself, and a replaced event always records when.
ALTER TABLE "service_users"."MedicationAdministrationEvent"
  ADD CONSTRAINT "MedicationAdministrationEvent_supersede_consistent_chk"
  CHECK (
    ("supersededAt" IS NULL AND "supersededByEventId" IS NULL)
    OR ("supersededAt" IS NOT NULL AND "supersededByEventId" IS NOT NULL AND "supersededByEventId" <> "id")
  );

-- Once replaced, a MAR event's recorded content can no longer be changed: only manager review
-- fields may still be written. Protects the legal record from in-place edits by any code path.
CREATE OR REPLACE FUNCTION "service_users"."mar_event_superseded_guard"() RETURNS trigger AS $$
BEGIN
  IF OLD."supersededAt" IS NOT NULL AND (
       NEW."status" IS DISTINCT FROM OLD."status"
    OR NEW."statusCode" IS DISTINCT FROM OLD."statusCode"
    OR NEW."actualDateTime" IS DISTINCT FROM OLD."actualDateTime"
    OR NEW."doseGiven" IS DISTINCT FROM OLD."doseGiven"
    OR NEW."notes" IS DISTINCT FROM OLD."notes"
    OR NEW."reason" IS DISTINCT FROM OLD."reason"
    OR NEW."supersededAt" IS DISTINCT FROM OLD."supersededAt"
    OR NEW."supersededByEventId" IS DISTINCT FROM OLD."supersededByEventId"
    OR NEW."deletedAt" IS DISTINCT FROM OLD."deletedAt"
  ) THEN
    RAISE EXCEPTION 'MAR event % was superseded and cannot be changed', OLD."id"
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "mar_event_superseded_guard"
  BEFORE UPDATE ON "service_users"."MedicationAdministrationEvent"
  FOR EACH ROW EXECUTE FUNCTION "service_users"."mar_event_superseded_guard"();
