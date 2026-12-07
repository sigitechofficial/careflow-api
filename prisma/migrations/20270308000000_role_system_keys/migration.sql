-- QA-V4-001: roles are recognised by an immutable system key, never by their editable name.
--
-- Before this migration the application decided company-wide scope and the Super Admin bypass by the
-- role NAME, and PATCH /roles/:id let anyone holding roles.manage (Branch Admin included) rename or
-- switch off any role. Renaming one's own role to "Admin" gave company-wide access; renaming or
-- switching off "Super Admin" locked every administrator out.
--
-- 1. identity.Role.systemKey: stable key of each built-in role, backfilled here by canonical name.
--    The application now uses only this key for privilege (RequestUser.roleKeys).
-- 2. Role names are unique case-insensitively (Role_name_ci_key), so no role can take a built-in
--    role's name (e.g. "admin" or " Super Admin ").
-- 3. Trigger identity.role_system_guard: a built-in role's key and name never change, it cannot be
--    switched off, soft-deleted or deleted, and a system key is only ever assigned by a migration or
--    the seed (session setting careflow.assign_system_role_key = 'on', transaction-local).

-- AlterTable
ALTER TABLE "identity"."Role" ADD COLUMN IF NOT EXISTS "systemKey" VARCHAR(64);

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "Role_systemKey_key" ON "identity"."Role"("systemKey");

-- Backfill: every seeded built-in role, by its canonical name (src/common/auth/system-roles.ts).
UPDATE "identity"."Role" r
SET "systemKey" = v."key"
FROM (VALUES
  ('SUPER_ADMIN', 'Super Admin'),
  ('ADMIN', 'Admin'),
  ('BRANCH_ADMIN', 'Branch Admin'),
  ('MASTER_STAFF_ALLOCATION', 'Master Staff Allocation'),
  ('STAFF_ALLOCATION', 'Staff Allocation'),
  ('REGISTERED_MANAGER', 'Registered Manager'),
  ('MANAGER', 'Manager'),
  ('CARE_COORDINATOR', 'Care Coordinator'),
  ('HR', 'HR'),
  ('SENIOR_CARER_NURSE', 'Senior Carer/Nurse'),
  ('CARER_DOMESTIC', 'Carer/Domestic'),
  ('CQC_INSPECTOR', 'CQC Inspector'),
  ('PAYROLL_APPROVER', 'Payroll Approver'),
  ('ACCOUNTANT', 'Accountant'),
  ('PRIVACY_OFFICER', 'Privacy Officer'),
  ('INDEPENDENT_REVIEWER', 'Independent reviewer')
) AS v("key", "name")
WHERE r."name" = v."name"
  AND r."systemKey" IS NULL
  AND NOT EXISTS (SELECT 1 FROM "identity"."Role" x WHERE x."systemKey" = v."key");

-- A built-in role is always on and never deleted (restores any that were switched off by name).
UPDATE "identity"."Role" SET "isActive" = true, "deletedAt" = NULL, "deletedById" = NULL
WHERE "systemKey" IS NOT NULL AND ("isActive" = false OR "deletedAt" IS NOT NULL);

-- Case-insensitive duplicates (e.g. a custom "admin" next to the built-in "Admin") are renamed so
-- the unique index can be created: the built-in role, else the oldest, keeps the name.
WITH ranked AS (
  SELECT "id", "name",
         ROW_NUMBER() OVER (
           PARTITION BY lower(btrim("name"))
           ORDER BY ("systemKey" IS NULL), "createdAt", "id"
         ) AS rn
  FROM "identity"."Role"
)
UPDATE "identity"."Role" r
SET "name" = btrim(r."name") || ' (renamed ' || left(r."id"::text, 8) || ')',
    "updatedAt" = NOW()
FROM ranked
WHERE ranked."id" = r."id" AND ranked.rn > 1;

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "Role_name_ci_key" ON "identity"."Role"(lower(btrim("name")));

CREATE OR REPLACE FUNCTION "identity"."role_system_guard"() RETURNS trigger AS $$
DECLARE
  assigning boolean := coalesce(current_setting('careflow.assign_system_role_key', true), '') = 'on';
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD."systemKey" IS NOT NULL THEN
      RAISE EXCEPTION 'CF_ROLE_SYSTEM_LOCKED: built-in role % (%) cannot be deleted', OLD."name", OLD."systemKey"
        USING ERRCODE = 'check_violation';
    END IF;
    RETURN OLD;
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW."systemKey" IS NOT NULL AND NOT assigning THEN
      RAISE EXCEPTION 'CF_ROLE_SYSTEM_KEY: a system key is only assigned by a migration or the seed'
        USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;

  -- UPDATE
  IF OLD."systemKey" IS NOT NULL THEN
    IF NEW."systemKey" IS DISTINCT FROM OLD."systemKey" THEN
      RAISE EXCEPTION 'CF_ROLE_SYSTEM_LOCKED: the system key of role % cannot change', OLD."name"
        USING ERRCODE = 'check_violation';
    END IF;
    IF NEW."name" IS DISTINCT FROM OLD."name" THEN
      RAISE EXCEPTION 'CF_ROLE_SYSTEM_LOCKED: built-in role % (%) cannot be renamed', OLD."name", OLD."systemKey"
        USING ERRCODE = 'check_violation';
    END IF;
    IF NEW."isActive" = false OR NEW."deletedAt" IS NOT NULL THEN
      RAISE EXCEPTION 'CF_ROLE_SYSTEM_LOCKED: built-in role % (%) cannot be switched off or deleted', OLD."name", OLD."systemKey"
        USING ERRCODE = 'check_violation';
    END IF;
  ELSIF NEW."systemKey" IS NOT NULL AND NOT assigning THEN
    RAISE EXCEPTION 'CF_ROLE_SYSTEM_KEY: a system key is only assigned by a migration or the seed'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "role_system_guard" ON "identity"."Role";
CREATE TRIGGER "role_system_guard"
BEFORE INSERT OR UPDATE OR DELETE ON "identity"."Role"
FOR EACH ROW EXECUTE FUNCTION "identity"."role_system_guard"();

-- Report any built-in role that could not be keyed (renamed before this migration): the seed helper
-- ensureSystemRoleKeys cannot fix it by name either; an administrator must restore the canonical name.
DO $$
DECLARE missing text;
BEGIN
  SELECT string_agg(v.k, ', ') INTO missing
  FROM (VALUES ('SUPER_ADMIN'), ('ADMIN')) AS v(k)
  WHERE NOT EXISTS (SELECT 1 FROM "identity"."Role" r WHERE r."systemKey" = v.k);
  IF missing IS NOT NULL AND EXISTS (SELECT 1 FROM "identity"."Role") THEN
    RAISE NOTICE 'QA-V4-001: no role carries system key(s) %; check identity.Role names', missing;
  END IF;
END $$;
