-- RP-13 / RP-14: one onboarding care package per admission, and conversion side effects that are
-- never lost.
--
-- 1. ServiceUserVisitPlan."onboarding": the draft care package a new admission starts from (made from
--    the accepted quote, or from the initial assessment when there is no quote). At most one DRAFT
--    onboarding package per person (partial unique index); a second source merges into it.
--    Existing drafts made from a quote or an initial assessment become the onboarding draft (the newest
--    one per person when there are several; the integration database had one).
-- 2. ConversionSideEffect: the outbox for what conversion sets off after its transaction (the draft
--    initial assessment, the draft care package). Written in the conversion transaction, run straight
--    after it, retried by the conversion-side-effects job with back-off, and FAILED (visible, with the
--    error, retry on demand) after 5 attempts. One row per conversion and kind.

ALTER TABLE "service_users"."ServiceUserVisitPlan" ADD COLUMN "onboarding" BOOLEAN NOT NULL DEFAULT false;

UPDATE "service_users"."ServiceUserVisitPlan" p SET "onboarding" = true
WHERE p."id" IN (
  SELECT DISTINCT ON ("serviceUserId") "id" FROM "service_users"."ServiceUserVisitPlan"
  WHERE "status" = 'DRAFT' AND "deletedAt" IS NULL
    AND ("sourceEnquiryQuotationVersionId" IS NOT NULL OR "sourceSubmissionId" IS NOT NULL)
  ORDER BY "serviceUserId", "createdAt" DESC
);

CREATE UNIQUE INDEX "ServiceUserVisitPlan_one_onboarding_draft"
  ON "service_users"."ServiceUserVisitPlan" ("serviceUserId")
  WHERE "onboarding" AND "status" = 'DRAFT' AND "deletedAt" IS NULL;

CREATE TYPE "service_users"."ConversionSideEffectKind" AS ENUM ('INITIAL_ASSESSMENT_DRAFT', 'CARE_PACKAGE_DRAFT');
CREATE TYPE "service_users"."ConversionSideEffectStatus" AS ENUM ('PENDING', 'DONE', 'FAILED');

CREATE TABLE "service_users"."ConversionSideEffect" (
  "id" UUID NOT NULL,
  "enquiryId" UUID NOT NULL,
  "serviceUserId" UUID NOT NULL,
  "kind" "service_users"."ConversionSideEffectKind" NOT NULL,
  "quotationVersionId" UUID,
  "status" "service_users"."ConversionSideEffectStatus" NOT NULL DEFAULT 'PENDING',
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "lastError" TEXT,
  "resultId" UUID,
  "nextAttemptAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "createdById" UUID,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "completedAt" TIMESTAMP(3),
  CONSTRAINT "ConversionSideEffect_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "ConversionSideEffect_enquiryId_serviceUserId_kind_key" ON "service_users"."ConversionSideEffect" ("enquiryId", "serviceUserId", "kind");
CREATE INDEX "ConversionSideEffect_status_nextAttemptAt_idx" ON "service_users"."ConversionSideEffect" ("status", "nextAttemptAt");
CREATE INDEX "ConversionSideEffect_serviceUserId_idx" ON "service_users"."ConversionSideEffect" ("serviceUserId");
ALTER TABLE "service_users"."ConversionSideEffect" ADD CONSTRAINT "ConversionSideEffect_enquiryId_fkey" FOREIGN KEY ("enquiryId") REFERENCES "service_users"."Enquiry"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "service_users"."ConversionSideEffect" ADD CONSTRAINT "ConversionSideEffect_serviceUserId_fkey" FOREIGN KEY ("serviceUserId") REFERENCES "service_users"."ServiceUser"("id") ON DELETE CASCADE ON UPDATE CASCADE;
