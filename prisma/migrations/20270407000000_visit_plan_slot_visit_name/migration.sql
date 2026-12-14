-- A2: a visit keeps its own name (e.g. "Morning call" from the accepted quote).
ALTER TABLE "service_users"."VisitPlanSlot" ADD COLUMN "visitName" TEXT;
