-- SET-2 (wave 1): the office can let one carer sign in to the Care app outside their shift times until a set
-- time (General settings › Restrict login to shift times). Audited as shift_login_override_set / _cleared.
ALTER TABLE "employees"."EmployeePortalAccount"
  ADD COLUMN "shiftLoginOverrideUntil" TIMESTAMP(3),
  ADD COLUMN "shiftLoginOverrideById" UUID,
  ADD COLUMN "shiftLoginOverrideReason" TEXT;
