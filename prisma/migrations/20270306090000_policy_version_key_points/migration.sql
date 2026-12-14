-- Key points for staff, shown first in the carer app before the complete policy (10 Dec 2026).
-- Shape: { "intro": string | null, "points": string[] }. Optional; null = show the complete policy.
ALTER TABLE "policies"."PolicyVersion" ADD COLUMN "keyPoints" JSONB;
