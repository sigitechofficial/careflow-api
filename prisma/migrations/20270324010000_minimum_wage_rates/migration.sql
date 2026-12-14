-- PAY1 (D42): statutory minimum wage rates, dated and editable (replaces the rates fixed in code).
CREATE TABLE "billing"."MinimumWageRate" (
    "id" UUID NOT NULL,
    "category" TEXT NOT NULL,
    "effectiveFrom" DATE NOT NULL,
    "hourlyRate" DECIMAL(8,2) NOT NULL,
    "note" TEXT,
    "createdById" UUID,
    "updatedById" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "deletedAt" TIMESTAMP(3),
    CONSTRAINT "MinimumWageRate_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "MinimumWageRate_category_effectiveFrom_idx" ON "billing"."MinimumWageRate"("category", "effectiveFrom");
-- One live rate per band and start date.
CREATE UNIQUE INDEX "MinimumWageRate_live_band_date_key" ON "billing"."MinimumWageRate"("category", "effectiveFrom") WHERE "deletedAt" IS NULL;

-- Published rates (gov.uk): April 2024, April 2025, April 2026.
INSERT INTO "billing"."MinimumWageRate" ("id", "category", "effectiveFrom", "hourlyRate", "note", "updatedAt") VALUES
  (gen_random_uuid(), 'AGE_21_AND_OVER', '2024-04-01', 11.44, 'National Living Wage', CURRENT_TIMESTAMP),
  (gen_random_uuid(), 'AGE_18_TO_20',    '2024-04-01',  8.60, NULL, CURRENT_TIMESTAMP),
  (gen_random_uuid(), 'UNDER_18',        '2024-04-01',  6.40, NULL, CURRENT_TIMESTAMP),
  (gen_random_uuid(), 'APPRENTICE',      '2024-04-01',  6.40, NULL, CURRENT_TIMESTAMP),
  (gen_random_uuid(), 'AGE_21_AND_OVER', '2025-04-01', 12.21, 'National Living Wage', CURRENT_TIMESTAMP),
  (gen_random_uuid(), 'AGE_18_TO_20',    '2025-04-01', 10.00, NULL, CURRENT_TIMESTAMP),
  (gen_random_uuid(), 'UNDER_18',        '2025-04-01',  7.55, NULL, CURRENT_TIMESTAMP),
  (gen_random_uuid(), 'APPRENTICE',      '2025-04-01',  7.55, NULL, CURRENT_TIMESTAMP),
  (gen_random_uuid(), 'AGE_21_AND_OVER', '2026-04-01', 12.71, 'National Living Wage', CURRENT_TIMESTAMP),
  (gen_random_uuid(), 'AGE_18_TO_20',    '2026-04-01', 10.85, NULL, CURRENT_TIMESTAMP),
  (gen_random_uuid(), 'UNDER_18',        '2026-04-01',  8.00, NULL, CURRENT_TIMESTAMP),
  (gen_random_uuid(), 'APPRENTICE',      '2026-04-01',  8.00, NULL, CURRENT_TIMESTAMP);
