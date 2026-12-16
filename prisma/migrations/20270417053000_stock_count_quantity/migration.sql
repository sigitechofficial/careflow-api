-- M-2: the number of units physically counted. Set on a stock count only, so counts can be told apart from
-- other adjustments. Earlier counts are not changed: they are read from the note the count wrote.
ALTER TABLE "service_users"."MedicationStockRecord" ADD COLUMN "countedQuantity" DECIMAL(12,2);
