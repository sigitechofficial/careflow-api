-- RP-41: key-safe (door) codes are stored encrypted and shown masked. Seeing one in plain text in the office
-- app now needs service_users.key_safe.reveal, and every reveal is logged. Create the permission and give it
-- to the roles that can already change a service user's address (they could see the code until now), so
-- nobody loses access they had; an administrator can narrow it from Roles & responsibilities.
-- The codes themselves are encrypted by the API (the key is application configuration, not SQL): at start-up
-- (ServiceUserAddressesService) and with `npm run security:encrypt-key-safe-codes`. Additive only.

INSERT INTO "identity"."Permission" ("id", "key", "description", "isActive", "createdAt", "updatedAt")
SELECT gen_random_uuid(), 'service_users.key_safe.reveal',
       'See a service user''s key-safe code in plain text (every reveal is logged)',
       true, NOW(), NOW()
WHERE NOT EXISTS (SELECT 1 FROM "identity"."Permission" p WHERE p."key" = 'service_users.key_safe.reveal');

INSERT INTO "identity"."RolePermission" ("id", "roleId", "permissionId", "createdAt")
SELECT gen_random_uuid(), rp."roleId", reveal."id", NOW()
FROM "identity"."RolePermission" rp
JOIN "identity"."Permission" upd ON upd."id" = rp."permissionId" AND upd."key" = 'service_users.address.update'
JOIN "identity"."Permission" reveal ON reveal."key" = 'service_users.key_safe.reveal'
WHERE NOT EXISTS (
  SELECT 1 FROM "identity"."RolePermission" x WHERE x."roleId" = rp."roleId" AND x."permissionId" = reveal."id"
);
