-- OB-V1 / OB-V2 / OB-V3 (run 20).

-- OB-V1: an accepted (possible) range per reading, separate from the clinical bands. Readings outside it
-- are refused as device or typing errors. Office-editable in Settings › Observation ranges.
ALTER TABLE "service_users"."ObservationThreshold"
  ADD COLUMN "acceptedLow" DECIMAL(12,4),
  ADD COLUMN "acceptedHigh" DECIMAL(12,4);

WITH d(code, field, lo, hi) AS (VALUES
  ('TEMPERATURE', 'value', 25, 45),
  ('PULSE', 'value', 20, 250),
  ('OXYGEN_SATURATION', 'value', 50, 100),
  ('RESPIRATION', 'value', 3, 70),
  ('BLOOD_SUGAR', 'value', 0.5, 50),
  ('BLOOD_PRESSURE', 'systolic', 50, 300),
  ('BLOOD_PRESSURE', 'diastolic', 20, 200),
  ('WEIGHT', 'value', 20, 350),
  ('PAIN', 'value', 0, 10)
)
INSERT INTO "service_users"."ObservationThreshold"
  ("id", "observationTypeId", "serviceUserId", "field", "acceptedLow", "acceptedHigh", "source", "isActive", "createdAt", "updatedAt")
SELECT gen_random_uuid(), t."id", NULL, d.field, d.lo, d.hi, 'Accepted range default (D40)', true, now(), now()
FROM d JOIN "service_users"."ObservationType" t ON t."code" = d.code
WHERE NOT EXISTS (
  SELECT 1 FROM "service_users"."ObservationThreshold" x
  WHERE x."observationTypeId" = t."id" AND x."serviceUserId" IS NULL AND x."field" = d.field
);

UPDATE "service_users"."ObservationThreshold" x
SET "acceptedLow" = d.lo, "acceptedHigh" = d.hi, "updatedAt" = now()
FROM (VALUES
  ('TEMPERATURE', 'value', 25, 45),
  ('PULSE', 'value', 20, 250),
  ('OXYGEN_SATURATION', 'value', 50, 100),
  ('RESPIRATION', 'value', 3, 70),
  ('BLOOD_SUGAR', 'value', 0.5, 50),
  ('BLOOD_PRESSURE', 'systolic', 50, 300),
  ('BLOOD_PRESSURE', 'diastolic', 20, 200)
) AS d(code, field, lo, hi), "service_users"."ObservationType" t
WHERE t."code" = d.code AND x."observationTypeId" = t."id" AND x."serviceUserId" IS NULL
  AND x."field" = d.field AND x."acceptedLow" IS NULL AND x."acceptedHigh" IS NULL;

-- OB-V3: the systolic "normal" range was the NEWS2 zero-score band (111–219), so 210/85 read as normal.
-- Normal 100–150; critical at 90 or below (NEWS2 scores 3) and 180 or above (NICE NG136: same-day review).
-- Only the untouched seed values are changed.
UPDATE "service_users"."ObservationThreshold" x
SET "normalLow" = 100, "normalHigh" = 150, "criticalLow" = 90, "criticalHigh" = 180,
    "source" = 'Normal 100–150; critical ≤90 (NEWS2) or ≥180 (NICE NG136) (D40)', "updatedAt" = now()
FROM "service_users"."ObservationType" t
WHERE t."code" = 'BLOOD_PRESSURE' AND x."observationTypeId" = t."id" AND x."serviceUserId" IS NULL
  AND x."field" = 'systolic' AND x."normalLow" = 111 AND x."normalHigh" = 219;

UPDATE "lookups"."VitalAcceptedRangeCatalog"
SET "min" = 100, "max" = 150, "updatedAt" = now()
WHERE "fieldKey" = 'bpSystolic' AND "min" = 111 AND "max" = 219;

-- OB-V2: readings saved before server grading carry the app's flags. Grade them with the server's
-- thresholds (client rows over organisation rows; the client's usual range as normal), keep the app's
-- flags as appAbnormal / appCritical.
WITH rd AS (
  SELECT o."id", o."serviceUserId", o."observationTypeId", t."code",
    CASE WHEN t."code" = 'BLOOD_PRESSURE'
      THEN COALESCE(CASE WHEN o."payload"->>'systolic' ~ '^\s*-?[0-9]+(\.[0-9]+)?\s*$' THEN (o."payload"->>'systolic')::numeric END, o."numericValue")
      ELSE o."numericValue" END AS v1,
    CASE WHEN t."code" = 'BLOOD_PRESSURE' AND o."payload"->>'diastolic' ~ '^\s*-?[0-9]+(\.[0-9]+)?\s*$'
      THEN (o."payload"->>'diastolic')::numeric END AS v2
  FROM "service_users"."ServiceUserObservation" o
  JOIN "service_users"."ObservationType" t ON t."id" = o."observationTypeId"
  WHERE o."severity" IS NULL AND o."deletedAt" IS NULL AND t."code" <> 'NEWS2'
    AND COALESCE(o."payload"->>'outcome', 'recorded') = 'recorded'
),
graded AS (
  SELECT rd."id",
    GREATEST(
      CASE WHEN rd.v1 IS NULL OR f1."field" IS NULL THEN -1
           WHEN f1."criticalLow" IS NOT NULL AND rd.v1 <= f1."criticalLow" THEN 2
           WHEN f1."criticalHigh" IS NOT NULL AND rd.v1 >= f1."criticalHigh" THEN 2
           WHEN COALESCE(u."lowerBand", f1."normalLow") IS NOT NULL AND rd.v1 < COALESCE(u."lowerBand", f1."normalLow") THEN 1
           WHEN COALESCE(u."upperBand", f1."normalHigh") IS NOT NULL AND rd.v1 > COALESCE(u."upperBand", f1."normalHigh") THEN 1
           ELSE 0 END,
      CASE WHEN rd.v2 IS NULL OR f2."field" IS NULL THEN -1
           WHEN f2."criticalLow" IS NOT NULL AND rd.v2 <= f2."criticalLow" THEN 2
           WHEN f2."criticalHigh" IS NOT NULL AND rd.v2 >= f2."criticalHigh" THEN 2
           WHEN f2."normalLow" IS NOT NULL AND rd.v2 < f2."normalLow" THEN 1
           WHEN f2."normalHigh" IS NOT NULL AND rd.v2 > f2."normalHigh" THEN 1
           ELSE 0 END
    ) AS g
  FROM rd
  LEFT JOIN LATERAL (
    SELECT * FROM "service_users"."ObservationThreshold" h
    WHERE h."observationTypeId" = rd."observationTypeId" AND h."isActive"
      AND h."field" = CASE WHEN rd."code" = 'BLOOD_PRESSURE' THEN 'systolic' ELSE 'value' END
      AND (h."serviceUserId" IS NULL OR h."serviceUserId" = rd."serviceUserId")
    ORDER BY h."serviceUserId" NULLS LAST LIMIT 1
  ) f1 ON true
  LEFT JOIN LATERAL (
    SELECT * FROM "service_users"."ObservationThreshold" h
    WHERE h."observationTypeId" = rd."observationTypeId" AND h."isActive" AND h."field" = 'diastolic'
      AND (h."serviceUserId" IS NULL OR h."serviceUserId" = rd."serviceUserId")
    ORDER BY h."serviceUserId" NULLS LAST LIMIT 1
  ) f2 ON true
  LEFT JOIN LATERAL (
    SELECT p."lowerBand", p."upperBand" FROM "service_users"."ServiceUserUsualParameter" p
    WHERE p."serviceUserId" = rd."serviceUserId" AND p."observationTypeId" = rd."observationTypeId"
      AND p."enabled" AND rd."code" <> 'BLOOD_PRESSURE'
    LIMIT 1
  ) u ON true
)
UPDATE "service_users"."ServiceUserObservation" o
SET "severity" = (CASE g.g WHEN 2 THEN 'CRITICAL' WHEN 1 THEN 'WARNING' ELSE 'NORMAL' END)::"service_users"."ObservationSeverity",
    "payload" = COALESCE(o."payload", '{}'::jsonb)
      || jsonb_build_object(
           'appAbnormal', COALESCE(o."payload"->'appAbnormal', o."payload"->'abnormal', 'false'::jsonb),
           'appCritical', COALESCE(o."payload"->'appCritical', o."payload"->'critical', 'false'::jsonb),
           'abnormal', g.g >= 1,
           'critical', g.g = 2,
           'serverSeverity', CASE g.g WHEN 2 THEN 'CRITICAL' WHEN 1 THEN 'WARNING' ELSE 'NORMAL' END,
           'regradedBy', 'D40')
FROM graded g
WHERE g."id" = o."id" AND g.g >= 0;
