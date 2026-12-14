-- RC14: care-policy settings (admin-set values of catalogue rules, per level).
CREATE TYPE "identity"."CarePolicyLevel" AS ENUM ('ORGANISATION', 'BRANCH', 'SERVICE_USER');

CREATE TABLE "identity"."CarePolicySetting" (
    "id" UUID NOT NULL,
    "ruleKey" VARCHAR(80) NOT NULL,
    "level" "identity"."CarePolicyLevel" NOT NULL,
    "scopeKey" VARCHAR(64) NOT NULL,
    "value" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "updatedById" UUID,

    CONSTRAINT "CarePolicySetting_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "CarePolicySetting_ruleKey_level_scopeKey_key" ON "identity"."CarePolicySetting"("ruleKey", "level", "scopeKey");
CREATE INDEX "CarePolicySetting_level_scopeKey_idx" ON "identity"."CarePolicySetting"("level", "scopeKey");
