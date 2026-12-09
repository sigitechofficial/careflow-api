-- RC15 (OB1, OB2, OB8): the server grades every observation and decides the escalation.
-- Before this, the app sent abnormal/critical flags computed from invented bands
-- (accepted range ± 7.5 / 15 %) and the server stored them; nothing alerted the office.

CREATE TYPE "service_users"."ObservationSeverity" AS ENUM ('NORMAL', 'WARNING', 'CRITICAL');

ALTER TABLE "service_users"."ServiceUser"
  ADD COLUMN "news2Spo2Scale2" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE "service_users"."ServiceUserObservation"
  ADD COLUMN "severity" "service_users"."ObservationSeverity",
  ADD COLUMN "news2Band" VARCHAR(16),
  ADD COLUMN "escalationAlertId" UUID;

CREATE TABLE "service_users"."ObservationThreshold" (
    "id" UUID NOT NULL,
    "observationTypeId" UUID NOT NULL,
    "serviceUserId" UUID,
    "field" VARCHAR(32) NOT NULL DEFAULT 'value',
    "normalLow" DECIMAL(12,4),
    "normalHigh" DECIMAL(12,4),
    "criticalLow" DECIMAL(12,4),
    "criticalHigh" DECIMAL(12,4),
    "source" TEXT,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "createdById" UUID,
    "updatedById" UUID,
    CONSTRAINT "ObservationThreshold_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "ObservationThreshold_serviceUserId_idx" ON "service_users"."ObservationThreshold"("serviceUserId");
CREATE UNIQUE INDEX "ObservationThreshold_observationTypeId_serviceUserId_field_key"
  ON "service_users"."ObservationThreshold"("observationTypeId", "serviceUserId", "field");
-- NULLs are distinct in a unique index: one organisation default per type and field.
CREATE UNIQUE INDEX "ObservationThreshold_org_default_key"
  ON "service_users"."ObservationThreshold"("observationTypeId", "field") WHERE "serviceUserId" IS NULL;
ALTER TABLE "service_users"."ObservationThreshold" ADD CONSTRAINT "ObservationThreshold_observationTypeId_fkey"
  FOREIGN KEY ("observationTypeId") REFERENCES "service_users"."ObservationType"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "service_users"."ObservationThreshold" ADD CONSTRAINT "ObservationThreshold_serviceUserId_fkey"
  FOREIGN KEY ("serviceUserId") REFERENCES "service_users"."ServiceUser"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Organisation defaults (adults). Normal range and critical values follow the NEWS2
-- single-parameter scoring (RCP 2017): outside the 0-score range = WARNING, the 3-score
-- range = CRITICAL. Diastolic and blood glucose are not in NEWS2; common community
-- thresholds are used. Every value can be changed by the organisation (Settings ›
-- Observations) and per client (usual-parameter bands; clinician critical overrides).
INSERT INTO "service_users"."ObservationThreshold"
  ("id", "observationTypeId", "field", "normalLow", "normalHigh", "criticalLow", "criticalHigh", "source", "updatedAt")
SELECT gen_random_uuid(), t.id, v.field, v.nl, v.nh, v.cl, v.ch, v.src, now()
FROM (VALUES
  ('TEMPERATURE',       'value',     36.1, 38.0, 35.0, 39.1, 'NEWS2 single-parameter scoring (RCP 2017)'),
  ('OXYGEN_SATURATION', 'value',     96,   NULL, 91,   NULL, 'NEWS2 SpO2 Scale 1 (RCP 2017)'),
  ('PULSE',             'value',     51,   90,   40,   131,  'NEWS2 single-parameter scoring (RCP 2017)'),
  ('RESPIRATION',       'value',     12,   20,   8,    25,   'NEWS2 single-parameter scoring (RCP 2017)'),
  ('BLOOD_PRESSURE',    'systolic',  111,  219,  90,   220,  'NEWS2 single-parameter scoring (RCP 2017)'),
  ('BLOOD_PRESSURE',    'diastolic', 60,   90,   40,   120,  'Common community thresholds (not part of NEWS2)'),
  ('BLOOD_SUGAR',       'value',     4.0,  11.0, 3.0,  20.0, 'Common community thresholds (hypo < 4, severe hypo <= 3 mmol/L)')
) AS v(code, field, nl, nh, cl, ch, src)
JOIN "service_users"."ObservationType" t ON t.code = v.code;
