-- S-3: which roles are listed as rows on the rota board. Office roles start hidden; the office changes this in
-- Settings > General > Dom Care. Anyone with a visit that day is always shown.
ALTER TABLE "lookups"."EmployeeRoleLookup" ADD COLUMN "showOnRotaBoard" BOOLEAN NOT NULL DEFAULT true;

UPDATE "lookups"."EmployeeRoleLookup"
SET "showOnRotaBoard" = false
WHERE lower(trim("name")) IN (
  'office administrator', 'administrator', 'office manager', 'staff allocator', 'operations manager',
  'registered manager', 'branch manager', 'human resources', 'hr', 'hr manager', 'accountant'
);
