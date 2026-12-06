-- RP-23: audit action recorded when a run is approved with its exception lines taken off it.
ALTER TYPE "billing"."InvoiceRunAuditAction" ADD VALUE 'EXCEPTIONS_EXCLUDED';
