-- FL1 / FL2 / FL4 / BW1 (run 21, D41).

-- FL2: readings the carer can record more than once in a visit (each drink, each turn, each bowel
-- movement). Before this only NEWS2 types allowed it, so a second drink overwrote the first.
ALTER TABLE "service_users"."ObservationType"
  ADD COLUMN "allowsMultipleReadings" BOOLEAN NOT NULL DEFAULT false;

UPDATE "service_users"."ObservationType"
SET "allowsMultipleReadings" = true, "updatedAt" = now()
WHERE "usesNews2" = true
   OR "code" IN ('FLUID_MONITOR', 'BOWEL_MOVEMENT', 'REPOSITIONING', 'MEALS', 'CONTINENCE');

-- FL4: every change to a reading, with what it was before.
CREATE TABLE "service_users"."ServiceUserObservationCorrection" (
  "id" UUID NOT NULL,
  "observationId" UUID NOT NULL,
  "correctedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "correctedByEmployeeId" UUID,
  "correctedByUserId" UUID,
  "reason" TEXT,
  "before" JSONB NOT NULL,
  "after" JSONB NOT NULL,
  CONSTRAINT "ServiceUserObservationCorrection_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "ServiceUserObservationCorrection_observationId_correctedAt_idx"
  ON "service_users"."ServiceUserObservationCorrection"("observationId", "correctedAt");
ALTER TABLE "service_users"."ServiceUserObservationCorrection"
  ADD CONSTRAINT "ServiceUserObservationCorrection_observationId_fkey"
  FOREIGN KEY ("observationId") REFERENCES "service_users"."ServiceUserObservation"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;

-- FL4: corrected readings whose number stayed at the first value while the text changed
-- ("20099999 ml" with numericValue 200). The text is what the carer last entered.
UPDATE "service_users"."ServiceUserObservation" o
SET "numericValue" = (substring(replace(o."payload"->>'value', ',', '') from '-?[0-9]+(?:\.[0-9]+)?'))::numeric,
    "updatedAt" = now()
WHERE o."payload" ? 'correctedAt'
  AND o."payload"->>'value' ~ '^\s*-?[0-9][0-9,]*(\.[0-9]+)?(\s|$)'
  AND (substring(replace(o."payload"->>'value', ',', '') from '-?[0-9]+(?:\.[0-9]+)?'))::numeric < 100000000
  AND o."numericValue" IS DISTINCT FROM (substring(replace(o."payload"->>'value', ',', '') from '-?[0-9]+(?:\.[0-9]+)?'))::numeric;

-- FL1: one fluid contract (payload.fluidInMl / fluidOutMl). Older carer records kept the amount only in
-- value / numericValue (or intakeMl / totalMl / outputMl), so the office chart showed "—" and a 0 balance.
UPDATE "service_users"."ServiceUserObservation" o
SET "payload" = COALESCE(o."payload", '{}'::jsonb)
      || jsonb_build_object('fluidInMl', COALESCE(
           NULLIF(o."payload"->>'intakeMl', '')::numeric,
           NULLIF(o."payload"->>'totalMl', '')::numeric,
           o."numericValue",
           (substring(replace(o."payload"->>'value', ',', '') from '[0-9]+(?:\.[0-9]+)?'))::numeric)),
    "updatedAt" = now()
FROM "service_users"."ObservationType" t
WHERE t."id" = o."observationTypeId" AND t."code" IN ('FLUID_MONITOR', 'FLUID', 'FLUID_INTAKE')
  AND NOT (COALESCE(o."payload", '{}'::jsonb) ? 'fluidInMl')
  AND NOT (COALESCE(o."payload", '{}'::jsonb) ? 'fluidOutMl')
  AND NOT (COALESCE(o."payload", '{}'::jsonb) ? 'outputMl')
  AND COALESCE(
        NULLIF(o."payload"->>'intakeMl', '')::numeric,
        NULLIF(o."payload"->>'totalMl', '')::numeric,
        o."numericValue",
        (substring(replace(o."payload"->>'value', ',', '') from '[0-9]+(?:\.[0-9]+)?'))::numeric) IS NOT NULL;

UPDATE "service_users"."ServiceUserObservation" o
SET "payload" = o."payload" || jsonb_build_object('fluidOutMl', NULLIF(o."payload"->>'outputMl', '')::numeric),
    "updatedAt" = now()
FROM "service_users"."ObservationType" t
WHERE t."id" = o."observationTypeId" AND t."code" IN ('FLUID_MONITOR', 'FLUID', 'FLUID_INTAKE')
  AND o."payload" ? 'outputMl' AND NOT (o."payload" ? 'fluidOutMl')
  AND NULLIF(o."payload"->>'outputMl', '') IS NOT NULL;

-- FL1 / OB-V1: a possible range for one fluid entry (20,099,999 ml was saved). Office-editable.
INSERT INTO "service_users"."ObservationThreshold"
  ("id", "observationTypeId", "serviceUserId", "field", "acceptedLow", "acceptedHigh", "source", "isActive", "createdAt", "updatedAt")
SELECT gen_random_uuid(), t."id", NULL, 'value', 0, 5000, 'Accepted range default (D41)', true, now(), now()
FROM "service_users"."ObservationType" t
WHERE t."code" = 'FLUID_MONITOR'
  AND NOT EXISTS (
    SELECT 1 FROM "service_users"."ObservationThreshold" x
    WHERE x."observationTypeId" = t."id" AND x."serviceUserId" IS NULL AND x."field" = 'value'
  );

-- BW1: loose stools (Bristol 6–7) and blood were stored as normal. Grade the ungraded bowel records.
UPDATE "service_users"."ServiceUserObservation" o
SET "severity" = CASE
      WHEN COALESCE(o."payload"->>'opened', '') <> 'NO' AND (
             upper(COALESCE(o."payload"->>'bristol', '')) IN ('TYPE_6', 'TYPE_7', '6', '7')
             OR upper(COALESCE(o."payload"->>'blood', '')) IN ('FRESH', 'DARK'))
      THEN 'WARNING'::"service_users"."ObservationSeverity"
      ELSE 'NORMAL'::"service_users"."ObservationSeverity" END,
    "payload" = o."payload"
      || jsonb_build_object(
           'appAbnormal', COALESCE(o."payload"->'abnormal', 'false'::jsonb),
           'abnormal', COALESCE(o."payload"->>'opened', '') <> 'NO' AND (
             upper(COALESCE(o."payload"->>'bristol', '')) IN ('TYPE_6', 'TYPE_7', '6', '7')
             OR upper(COALESCE(o."payload"->>'blood', '')) IN ('FRESH', 'DARK')),
           'regradedBy', 'D41'),
    "updatedAt" = now()
FROM "service_users"."ObservationType" t
WHERE t."id" = o."observationTypeId" AND t."code" = 'BOWEL_MOVEMENT'
  AND o."severity" IS NULL AND o."payload" IS NOT NULL
  AND COALESCE(o."payload"->>'outcome', 'recorded') <> 'unable';
