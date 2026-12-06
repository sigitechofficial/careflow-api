-- RP-29: a weekly / monthly invoice run leaves out people invoiced on the other cadence. Each calculation now
-- records who was left out (people with approved visits in the run's period), shown as a notice on the run.
-- Additive: null until a run is calculated again.
ALTER TABLE "billing"."InvoiceRun" ADD COLUMN "cadenceExclusions" JSONB;
