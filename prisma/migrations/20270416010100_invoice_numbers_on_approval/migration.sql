-- BL-4: an invoice gets its number when its run is approved, so drafts use none up.
-- Numbers already given stay exactly as they are.
ALTER TABLE "billing"."InvoiceDocument" ALTER COLUMN "invoiceNumber" DROP NOT NULL;
ALTER TABLE "billing"."InvoiceDocument" ALTER COLUMN "sequenceValue" DROP NOT NULL;

-- BL-2: runs longer or shorter than a week were labelled "Week ending ...". Runs still being prepared
-- get the right label; issued invoice runs and locked pay runs are frozen and keep theirs.
UPDATE "billing"."InvoiceRun"
SET "periodLabel" = CASE
  WHEN EXTRACT(DAY FROM "periodStart") = 1
   AND "periodEnd" = (date_trunc('month', "periodStart"::timestamp) + INTERVAL '1 month - 1 day')::date
  THEN to_char("periodStart", 'FMMonth YYYY')
  WHEN "periodEnd" = "periodStart" THEN to_char("periodStart", 'DD Mon YYYY')
  ELSE to_char("periodStart", 'DD Mon YYYY') || ' to ' || to_char("periodEnd", 'DD Mon YYYY')
END
WHERE "periodLabel" LIKE 'Week ending %'
  AND "periodEnd" - "periodStart" <> 6
  AND "status"::text NOT IN ('LOCKED', 'SENT', 'PART_PAID', 'PAID', 'DISPUTED');

UPDATE "billing"."PayrollRun"
SET "periodLabel" = CASE
  WHEN EXTRACT(DAY FROM "periodStart") = 1
   AND "periodEnd" = (date_trunc('month', "periodStart"::timestamp) + INTERVAL '1 month - 1 day')::date
  THEN to_char("periodStart", 'FMMonth YYYY')
  WHEN "periodEnd" = "periodStart" THEN to_char("periodStart", 'DD Mon YYYY')
  ELSE to_char("periodStart", 'DD Mon YYYY') || ' to ' || to_char("periodEnd", 'DD Mon YYYY')
END
WHERE "periodLabel" LIKE 'Week ending %'
  AND "periodEnd" - "periodStart" <> 6
  AND "lockedAt" IS NULL
  AND "status"::text IN ('DRAFT', 'EXCEPTION_FOUND', 'READY_FOR_REVIEW', 'APPROVED');
