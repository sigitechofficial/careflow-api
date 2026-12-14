-- RP-22: a visit, charged cancellation or timebank week settlement can be owned by one invoice run
-- only, enforced by unique constraints.

-- CreateEnum
CREATE TYPE "billing"."InvoiceRunClaimKind" AS ENUM ('VISIT', 'LATE_CANCELLATION', 'TIMEBANK_WEEK');

-- CreateTable
CREATE TABLE "billing"."InvoiceRunClaim" (
    "id" UUID NOT NULL,
    "invoiceRunId" UUID NOT NULL,
    "kind" "billing"."InvoiceRunClaimKind" NOT NULL,
    "claimKey" TEXT NOT NULL,
    "visitReconciliationId" UUID,
    "scheduledJobCancellationId" UUID,
    "serviceUserId" UUID NOT NULL,
    "timebankWeekStart" DATE,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "InvoiceRunClaim_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "InvoiceRunClaim_claimKey_key" ON "billing"."InvoiceRunClaim"("claimKey");
CREATE UNIQUE INDEX "InvoiceRunClaim_visitReconciliationId_key" ON "billing"."InvoiceRunClaim"("visitReconciliationId");
CREATE UNIQUE INDEX "InvoiceRunClaim_scheduledJobCancellationId_key" ON "billing"."InvoiceRunClaim"("scheduledJobCancellationId");
CREATE INDEX "InvoiceRunClaim_invoiceRunId_idx" ON "billing"."InvoiceRunClaim"("invoiceRunId");
CREATE INDEX "InvoiceRunClaim_serviceUserId_idx" ON "billing"."InvoiceRunClaim"("serviceUserId");

-- AddForeignKey
ALTER TABLE "billing"."InvoiceRunClaim" ADD CONSTRAINT "InvoiceRunClaim_invoiceRunId_fkey" FOREIGN KEY ("invoiceRunId") REFERENCES "billing"."InvoiceRun"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "billing"."InvoiceRunClaim" ADD CONSTRAINT "InvoiceRunClaim_visitReconciliationId_fkey" FOREIGN KEY ("visitReconciliationId") REFERENCES "billing"."VisitReconciliation"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "billing"."InvoiceRunClaim" ADD CONSTRAINT "InvoiceRunClaim_scheduledJobCancellationId_fkey" FOREIGN KEY ("scheduledJobCancellationId") REFERENCES "scheduling"."ScheduledJobCancellation"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Backfill, most authoritative owner first. Each insert skips keys already claimed.

-- 1. Visits and cancellations already locked into a run.
INSERT INTO "billing"."InvoiceRunClaim" ("id", "invoiceRunId", "kind", "claimKey", "visitReconciliationId", "serviceUserId")
SELECT gen_random_uuid(), vr."includedInInvoiceRunId", 'VISIT', 'VISIT:' || vr."id", vr."id", vr."serviceUserId"
FROM "billing"."VisitReconciliation" vr
WHERE vr."includedInInvoiceRunId" IS NOT NULL
ON CONFLICT DO NOTHING;

INSERT INTO "billing"."InvoiceRunClaim" ("id", "invoiceRunId", "kind", "claimKey", "scheduledJobCancellationId", "serviceUserId")
SELECT gen_random_uuid(), c."includedInInvoiceRunId", 'LATE_CANCELLATION', 'CANCELLATION:' || c."id", c."id", c."serviceUserId"
FROM "scheduling"."ScheduledJobCancellation" c
WHERE c."includedInInvoiceRunId" IS NOT NULL
ON CONFLICT DO NOTHING;

-- 2. Visits and cancellations on run lines not yet locked: the earliest run that has them owns them.
--    A later run with the same visit then fails to lock, naming the visit, until it is recalculated.
INSERT INTO "billing"."InvoiceRunClaim" ("id", "invoiceRunId", "kind", "claimKey", "visitReconciliationId", "serviceUserId")
SELECT gen_random_uuid(), x."invoiceRunId", 'VISIT', 'VISIT:' || x."visitReconciliationId", x."visitReconciliationId", x."serviceUserId"
FROM (
  SELECT DISTINCT ON (l."visitReconciliationId") l."visitReconciliationId", l."invoiceRunId", l."serviceUserId"
  FROM "billing"."InvoiceRunLine" l
  JOIN "billing"."InvoiceRun" r ON r."id" = l."invoiceRunId"
  WHERE l."visitReconciliationId" IS NOT NULL
  ORDER BY l."visitReconciliationId", r."createdAt", r."id"
) x
ON CONFLICT DO NOTHING;

INSERT INTO "billing"."InvoiceRunClaim" ("id", "invoiceRunId", "kind", "claimKey", "scheduledJobCancellationId", "serviceUserId")
SELECT gen_random_uuid(), x."invoiceRunId", 'LATE_CANCELLATION', 'CANCELLATION:' || x."scheduledJobCancellationId", x."scheduledJobCancellationId", x."serviceUserId"
FROM (
  SELECT DISTINCT ON (l."scheduledJobCancellationId") l."scheduledJobCancellationId", l."invoiceRunId", l."serviceUserId"
  FROM "billing"."InvoiceRunLine" l
  JOIN "billing"."InvoiceRun" r ON r."id" = l."invoiceRunId"
  WHERE l."scheduledJobCancellationId" IS NOT NULL
  ORDER BY l."scheduledJobCancellationId", r."createdAt", r."id"
) x
ON CONFLICT DO NOTHING;

-- 3. Timebank week settlements already recorded on lock: the nth CHARGED row of a week is settlement n.
INSERT INTO "billing"."InvoiceRunClaim" ("id", "invoiceRunId", "kind", "claimKey", "serviceUserId", "timebankWeekStart")
SELECT gen_random_uuid(), x."invoiceRunId", 'TIMEBANK_WEEK',
       'TIMEBANK_WEEK:' || x."serviceUserId" || ':' || to_char(x."weekStart", 'YYYY-MM-DD') || ':' || x.n,
       x."serviceUserId", x."weekStart"
FROM (
  SELECT ch."invoiceRunId", ch."serviceUserId", ch."weekStart",
         row_number() OVER (PARTITION BY ch."serviceUserId", ch."weekStart" ORDER BY ch."createdAt", ch."id") AS n
  FROM "billing"."ServiceUserTimebankCharge" ch
  WHERE ch."kind" = 'CHARGED' AND ch."weekStart" IS NOT NULL
) x
ON CONFLICT DO NOTHING;

-- 4. Timebank weeks on runs not yet locked (lines without an exception): the next settlement of the
--    week, owned by the earliest such run.
INSERT INTO "billing"."InvoiceRunClaim" ("id", "invoiceRunId", "kind", "claimKey", "serviceUserId", "timebankWeekStart")
SELECT gen_random_uuid(), x."invoiceRunId", 'TIMEBANK_WEEK',
       'TIMEBANK_WEEK:' || x."serviceUserId" || ':' || to_char(x."timebankWeekStart", 'YYYY-MM-DD') || ':' ||
         ((SELECT count(*) FROM "billing"."ServiceUserTimebankCharge" ch
           WHERE ch."kind" = 'CHARGED' AND ch."serviceUserId" = x."serviceUserId" AND ch."weekStart" = x."timebankWeekStart") + 1),
       x."serviceUserId", x."timebankWeekStart"
FROM (
  SELECT DISTINCT ON (l."serviceUserId", l."timebankWeekStart") l."serviceUserId", l."timebankWeekStart", l."invoiceRunId"
  FROM "billing"."InvoiceRunLine" l
  JOIN "billing"."InvoiceRun" r ON r."id" = l."invoiceRunId"
  WHERE l."lineType" = 'TIMEBANK_HOURS' AND l."timebankWeekStart" IS NOT NULL AND l."exceptionMessage" IS NULL
    AND r."status" IN ('DRAFT', 'CALCULATING', 'EXCEPTION_FOUND', 'READY_FOR_REVIEW', 'APPROVED')
  ORDER BY l."serviceUserId", l."timebankWeekStart", r."createdAt", r."id"
) x
ON CONFLICT DO NOTHING;
