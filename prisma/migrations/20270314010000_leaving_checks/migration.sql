-- X18 / D13 / D27: leaving checks are enforced by the office's care policies.
-- Two care-alert kinds: a "No" on a safety check, and a clock-out that sent no checks at all.
ALTER TYPE scheduling."EcmExceptionKind" ADD VALUE IF NOT EXISTS 'LEAVING_SAFETY_CONCERN';
ALTER TYPE scheduling."EcmExceptionKind" ADD VALUE IF NOT EXISTS 'LEAVING_CHECKS_MISSING';

-- The carer's note for each check answered "No" ({ key: note }).
ALTER TABLE "scheduling"."ScheduledVisit"
  ADD COLUMN IF NOT EXISTS "leavingSafeCheckNotes" JSONB;
