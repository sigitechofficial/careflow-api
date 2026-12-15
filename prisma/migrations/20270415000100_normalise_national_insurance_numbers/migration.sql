-- W-3: store National Insurance numbers in one form (capitals, no spaces), so the duplicate
-- check sees "qq 12 34 56 c" and "QQ123456C" as the same number. Blank values become NULL.
UPDATE "employees"."EmployeeEmployment"
SET "nationalInsuranceNo" = NULLIF(UPPER(REGEXP_REPLACE("nationalInsuranceNo", '\s', '', 'g')), '')
WHERE "nationalInsuranceNo" IS NOT NULL
  AND "nationalInsuranceNo" IS DISTINCT FROM NULLIF(UPPER(REGEXP_REPLACE("nationalInsuranceNo", '\s', '', 'g')), '');
