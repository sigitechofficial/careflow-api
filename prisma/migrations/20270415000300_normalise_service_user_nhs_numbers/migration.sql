-- SU-2: store NHS numbers as their 10 digits ("943 476 5919" -> "9434765919"), so the duplicate
-- checks and searches see one form. Only values that are exactly 10 digits once spaces and dashes
-- are removed are changed; anything else is left for the office to correct on the record.
UPDATE "service_users"."ServiceUser"
SET "nhsNumber" = REGEXP_REPLACE("nhsNumber", '[\s-]', '', 'g')
WHERE "nhsNumber" IS NOT NULL
  AND "nhsNumber" <> REGEXP_REPLACE("nhsNumber", '[\s-]', '', 'g')
  AND REGEXP_REPLACE("nhsNumber", '[\s-]', '', 'g') ~ '^[0-9]{10}$';
