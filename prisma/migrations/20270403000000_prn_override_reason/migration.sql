-- MD9 (run 24): a PRN dose over its minimum gap or 24-hour maximum. With PRN_LIMIT_RULE "Allow with a
-- reason" the carer gives the reason here; with "Block" (default) the dose is refused.
ALTER TABLE "service_users"."MedicationAdministrationEvent"
  ADD COLUMN IF NOT EXISTS "prnOverrideReason" VARCHAR(2000);
