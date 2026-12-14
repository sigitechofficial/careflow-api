-- RP-07: quote approval and private rates go through the RP-37 maker / checker mechanism; rates are
-- versioned with effective dates and never edited in place once they price anything.
--
-- 1. Permissions (additive):
--    - crm.quotes.approve: approve a quotation someone else drafted or submitted. Given to the roles that
--      run the pipeline as managers today: every role holding crm.manage together with the care-start
--      override (managers), and the named Super Admin, Admin, Registered Manager and Manager roles when
--      they hold crm.manage. Coordinators keep drafting and submitting.
--    - billing.rates.approve: approve a change to charge card rates or standard quote rates made by
--      someone else. Given to every role holding billing.charge_cards.manage today.
-- 2. Standard quote rates (QuoteStandardRate) become versions: version, effective date, status
--    (ACTIVE / PENDING_APPROVAL / REJECTED / WITHDRAWN / SUPERSEDED), who made and who approved each, and
--    the approval request. Existing active rows become version 1, in force from the day they were last
--    changed; rows already switched off become WITHDRAWN.
-- 3. Charge card rates: ChargeCardVersion (one row per version: effective date, note, maker, approver,
--    request) and ChargeCardRule.version / supersededAt. Every existing card gets version 1 in force from
--    its own effective date and its rules become version 1. A trigger keeps superseded rules unchanged.

INSERT INTO "identity"."Permission" ("id", "key", "description", "isActive", "createdAt", "updatedAt")
SELECT gen_random_uuid(), v.key, v.description, true, NOW(), NOW()
FROM (VALUES
  ('crm.quotes.approve', 'Approve a quotation drafted or submitted by someone else (maker / checker)'),
  ('billing.rates.approve', 'Approve a change to charge card rates or standard quote rates made by someone else (maker / checker)')
) AS v(key, description)
WHERE NOT EXISTS (SELECT 1 FROM "identity"."Permission" p WHERE p."key" = v.key);

INSERT INTO "identity"."RolePermission" ("id", "roleId", "permissionId", "createdAt")
SELECT gen_random_uuid(), r."id", np."id", NOW()
FROM "identity"."Role" r
JOIN "identity"."Permission" np ON np."key" = 'crm.quotes.approve'
WHERE r."deletedAt" IS NULL
  AND EXISTS (
    SELECT 1 FROM "identity"."RolePermission" rp JOIN "identity"."Permission" p ON p."id" = rp."permissionId"
    WHERE rp."roleId" = r."id" AND p."key" = 'crm.manage'
  )
  AND (
    r."name" IN ('Super Admin', 'Admin', 'Registered Manager', 'Manager')
    OR EXISTS (
      SELECT 1 FROM "identity"."RolePermission" rp JOIN "identity"."Permission" p ON p."id" = rp."permissionId"
      WHERE rp."roleId" = r."id" AND p."key" = 'service_users.care_start.override'
    )
  )
  AND NOT EXISTS (SELECT 1 FROM "identity"."RolePermission" x WHERE x."roleId" = r."id" AND x."permissionId" = np."id");

INSERT INTO "identity"."RolePermission" ("id", "roleId", "permissionId", "createdAt")
SELECT gen_random_uuid(), rp."roleId", np."id", NOW()
FROM "identity"."RolePermission" rp
JOIN "identity"."Permission" op ON op."id" = rp."permissionId" AND op."key" = 'billing.charge_cards.manage'
JOIN "identity"."Role" r ON r."id" = rp."roleId" AND r."deletedAt" IS NULL
JOIN "identity"."Permission" np ON np."key" = 'billing.rates.approve'
WHERE NOT EXISTS (SELECT 1 FROM "identity"."RolePermission" x WHERE x."roleId" = rp."roleId" AND x."permissionId" = np."id");

-- Standard quote rates as versions.
ALTER TABLE "service_users"."QuoteStandardRate"
  ADD COLUMN "version" INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN "effectiveFrom" DATE,
  ADD COLUMN "status" VARCHAR(20) NOT NULL DEFAULT 'ACTIVE',
  ADD COLUMN "createdById" UUID,
  ADD COLUMN "approvedById" UUID,
  ADD COLUMN "approvedAt" TIMESTAMP(3),
  ADD COLUMN "approvalRequestId" UUID,
  ADD COLUMN "supersededAt" TIMESTAMP(3);

UPDATE "service_users"."QuoteStandardRate"
SET "effectiveFrom" = "updatedAt"::date,
    "status" = CASE WHEN "isActive" THEN 'ACTIVE' ELSE 'WITHDRAWN' END,
    "createdById" = "updatedById";

ALTER TABLE "service_users"."QuoteStandardRate" ALTER COLUMN "effectiveFrom" SET NOT NULL;
ALTER TABLE "service_users"."QuoteStandardRate"
  ADD CONSTRAINT "QuoteStandardRate_status_check"
  CHECK ("status" IN ('ACTIVE', 'PENDING_APPROVAL', 'REJECTED', 'WITHDRAWN', 'SUPERSEDED'));
CREATE INDEX "QuoteStandardRate_locationId_status_effectiveFrom_idx"
  ON "service_users"."QuoteStandardRate"("locationId", "status", "effectiveFrom");

-- A rate version is never edited: only its status (and the approval stamp) moves.
CREATE OR REPLACE FUNCTION "service_users"."protect_quote_standard_rate"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'RATE_HISTORY: a standard rate version cannot be deleted (%)', OLD."id" USING ERRCODE = 'CF001';
  END IF;
  IF NEW."hourlyRate" IS DISTINCT FROM OLD."hourlyRate"
     OR NEW."rates"::text IS DISTINCT FROM OLD."rates"::text
     OR NEW."effectiveFrom" IS DISTINCT FROM OLD."effectiveFrom"
     OR NEW."locationId" IS DISTINCT FROM OLD."locationId"
     OR NEW."version" IS DISTINCT FROM OLD."version" THEN
    RAISE EXCEPTION 'RATE_HISTORY: a standard rate version cannot be changed; save a new version (%)', OLD."id" USING ERRCODE = 'CF001';
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS "protect_quote_standard_rate" ON "service_users"."QuoteStandardRate";
CREATE TRIGGER "protect_quote_standard_rate"
  BEFORE UPDATE OR DELETE ON "service_users"."QuoteStandardRate"
  FOR EACH ROW EXECUTE FUNCTION "service_users"."protect_quote_standard_rate"();

-- Charge card rate versions.
CREATE TABLE "billing"."ChargeCardVersion" (
    "id" UUID NOT NULL,
    "chargeCardId" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "effectiveFrom" DATE NOT NULL,
    "changeNote" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdById" UUID,
    "approvedById" UUID,
    "approvedAt" TIMESTAMP(3),
    "approvalRequestId" UUID,
    CONSTRAINT "ChargeCardVersion_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "ChargeCardVersion_chargeCardId_version_key" ON "billing"."ChargeCardVersion"("chargeCardId", "version");
ALTER TABLE "billing"."ChargeCardVersion"
  ADD CONSTRAINT "ChargeCardVersion_chargeCardId_fkey" FOREIGN KEY ("chargeCardId")
  REFERENCES "billing"."ChargeCard"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "billing"."ChargeCardRule"
  ADD COLUMN "version" INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN "supersededAt" TIMESTAMP(3);
CREATE INDEX "ChargeCardRule_chargeCardId_version_idx" ON "billing"."ChargeCardRule"("chargeCardId", "version");

INSERT INTO "billing"."ChargeCardVersion" ("id", "chargeCardId", "version", "effectiveFrom", "changeNote", "createdAt", "createdById")
SELECT gen_random_uuid(), c."id", 1, c."effectiveFrom", 'Rates as they were when versioning started (RP-07)', c."createdAt", c."createdById"
FROM "billing"."ChargeCard" c
WHERE NOT EXISTS (SELECT 1 FROM "billing"."ChargeCardVersion" v WHERE v."chargeCardId" = c."id");

-- Superseded rules are history: never changed or deleted (a card deleted by a test reset takes them with it).
CREATE OR REPLACE FUNCTION "billing"."protect_superseded_charge_rule"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF OLD."supersededAt" IS NOT NULL AND NOT "billing"."careflow_financial_reset_allowed"() THEN
    IF TG_OP = 'DELETE' AND NOT EXISTS (SELECT 1 FROM "billing"."ChargeCard" c WHERE c."id" = OLD."chargeCardId") THEN
      RETURN OLD;
    END IF;
    RAISE EXCEPTION 'RATE_HISTORY: rates of an earlier charge card version cannot be changed or deleted' USING ERRCODE = 'CF001';
  END IF;
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS "protect_superseded_charge_rule" ON "billing"."ChargeCardRule";
CREATE TRIGGER "protect_superseded_charge_rule"
  BEFORE UPDATE OR DELETE ON "billing"."ChargeCardRule"
  FOR EACH ROW EXECUTE FUNCTION "billing"."protect_superseded_charge_rule"();
