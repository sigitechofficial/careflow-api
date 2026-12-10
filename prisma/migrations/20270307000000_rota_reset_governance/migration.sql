-- RP-90: rota reset is a governed manager action, not a developer wipe.
--
-- The developer route POST /visit-plans/dev/clear-visit-plans-and-rota deleted every branch's visit plans,
-- visits, allocations and runs for anyone with an everyday scheduling permission, and the per-person
-- POST /service-users/:id/visit-plans/dev/clear-visit-plans-and-rota hard-deleted one person's rota,
-- worked and invoiced visits included. Both routes are removed. One person's rota is now reset by
-- POST /service-users/:id/visit-plans/rota-reset, which only removes future, unworked visits (soft delete)
-- and draft or unstarted plans, needs a reason, and is audited.
--
-- 1. Organisation settings (Settings > General > Dom Care), changed only by people who can edit General settings:
--    domRotaResetEnabled      allow rota reset at all; OFF by default, so existing organisations are protected.
--    domRotaResetNoticeHours  visits starting within this many hours from now are always kept (default 24).
--
-- 2. Permissions, granted to Super Admin, Admin, Registered Manager and Manager:
--    scheduling.rota.reset           reset one person's rota while the setting allows it.
--    scheduling.rota.reset.override  the manager override: reset with an override reason while the setting is off.
--    Coordinators and other everyday scheduling roles get neither. Additive only; an organisation can give either
--    permission to another role in Roles & permissions.

-- AlterTable
ALTER TABLE "identity"."OrganisationGeneralSettings"
  ADD COLUMN IF NOT EXISTS "domRotaResetEnabled" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS "domRotaResetNoticeHours" INTEGER NOT NULL DEFAULT 24;

INSERT INTO "identity"."Permission" ("id", "key", "description", "isActive", "createdAt", "updatedAt")
SELECT gen_random_uuid(), v."key", v."description", true, NOW(), NOW()
FROM (VALUES
  ('scheduling.rota.reset',
   'Reset one person''s rota: remove their future, unworked visits and draft or unstarted plans (reason required; only while Settings > Dom Care allows rota reset)'),
  ('scheduling.rota.reset.override',
   'Manager override: reset one person''s rota with an override reason while rota reset is turned off in Settings > Dom Care')
) AS v("key", "description")
WHERE NOT EXISTS (SELECT 1 FROM "identity"."Permission" p WHERE p."key" = v."key");

INSERT INTO "identity"."RolePermission" ("id", "roleId", "permissionId", "createdAt")
SELECT gen_random_uuid(), r."id", p."id", NOW()
FROM "identity"."Role" r
JOIN "identity"."Permission" p ON p."key" IN ('scheduling.rota.reset', 'scheduling.rota.reset.override')
WHERE r."deletedAt" IS NULL
  AND r."name" IN ('Super Admin', 'Admin', 'Registered Manager', 'Manager')
  AND NOT EXISTS (
    SELECT 1 FROM "identity"."RolePermission" x WHERE x."roleId" = r."id" AND x."permissionId" = p."id"
  );
