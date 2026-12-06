-- RP-06 data correction: enquiries with more than one ACCEPTED quote version.
--
-- Run ONCE, before migration 20270305060000_one_accepted_quote, on any database where its
-- pre-check stops with "enquiries have more than one ACCEPTED quote version". That migration
-- never chooses the agreement in force on its own; this script records the choice explicitly.
--
-- Rule used: the version that actually drove care and billing is the agreement in force
-- (it built the care package and/or was carried into billing). Every other ACCEPTED version on
-- the same enquiry is marked SUPERSEDED, with a timeline event and an audit row, the same way
-- the app now supersedes an earlier agreement. The quotation holding the kept version becomes
-- the enquiry's current quotation.
--
-- careadmin, 2026-12-07 (both are test records, created on 2026-12-06 before RP-06 existed):
--   ENQ-2026-0003 AgentF-Test Quoteperson: keep 12c41a70 (V2, GBP 262.50/wk, built the care package);
--                 supersede 8bf0bd6e (accepted 6 s later on another quotation, drove nothing).
--   ENQ-2026-0005 ReverifyB-Test Quoteclient: keep c5697098 (GBP 91.00/wk, built the care package
--                 and was carried into billing); supersede ab015576 and 6307de65 (drove nothing).
--
-- Approved by the product owner on 2026-12-07. The script checks the exact state first and
-- changes nothing if any row differs from what was reviewed.

BEGIN;

DO $$
DECLARE
  fixes CONSTANT jsonb := '[
    {"keep": "12c41a70-abe3-4895-b860-76e83b44ef6e", "supersede": ["8bf0bd6e-8e0d-47a1-bdc0-e268bdc8918d"]},
    {"keep": "c5697098-ddc7-4b7b-9434-53e4360d23a9", "supersede": ["ab015576-7e81-4a17-8017-725241f7122a", "6307de65-95a7-4990-bd73-0aa5fe168008"]}
  ]';
  f jsonb;
  old_id uuid;
  keep_id uuid;
  keep_label text;
  old_label text;
  enq uuid;
  keep_quotation uuid;
  n int;
BEGIN
  FOR f IN SELECT * FROM jsonb_array_elements(fixes) LOOP
    keep_id := (f->>'keep')::uuid;

    SELECT q."enquiryId", q."id", q."quotationNumber" || ' V' || v."versionNumber"
      INTO enq, keep_quotation, keep_label
      FROM "service_users"."EnquiryQuotationVersion" v
      JOIN "service_users"."EnquiryQuotation" q ON q."id" = v."quotationId"
     WHERE v."id" = keep_id AND v."status" = 'ACCEPTED';
    IF enq IS NULL THEN
      RAISE EXCEPTION 'RP-06 fix: version % is not ACCEPTED any more; review again before running', keep_id;
    END IF;

    -- Every other ACCEPTED version on this enquiry must be in the reviewed supersede list.
    SELECT count(*) INTO n
      FROM "service_users"."EnquiryQuotationVersion" v
      JOIN "service_users"."EnquiryQuotation" q ON q."id" = v."quotationId"
     WHERE q."enquiryId" = enq AND v."status" = 'ACCEPTED' AND v."id" <> keep_id
       AND NOT (v."id"::text IN (SELECT jsonb_array_elements_text(f->'supersede')));
    IF n > 0 THEN
      RAISE EXCEPTION 'RP-06 fix: enquiry % has % ACCEPTED version(s) that were not reviewed', enq, n;
    END IF;

    FOR old_id IN SELECT jsonb_array_elements_text(f->'supersede')::uuid LOOP
      SELECT q."quotationNumber" || ' V' || v."versionNumber" INTO old_label
        FROM "service_users"."EnquiryQuotationVersion" v
        JOIN "service_users"."EnquiryQuotation" q ON q."id" = v."quotationId"
       WHERE v."id" = old_id AND v."status" = 'ACCEPTED' AND q."enquiryId" = enq;
      IF old_label IS NULL THEN
        RAISE EXCEPTION 'RP-06 fix: version % is not an ACCEPTED version of enquiry %', old_id, enq;
      END IF;

      UPDATE "service_users"."EnquiryQuotationVersion"
         SET "status" = 'SUPERSEDED', "statusChangedAt" = now(), "updatedAt" = now()
       WHERE "id" = old_id;

      INSERT INTO "service_users"."EnquiryEvent" ("id", "enquiryId", "action", "note", "userId", "at", "quotationVersionId")
      VALUES (gen_random_uuid(), enq, 'Accepted quote superseded',
              old_label || ' replaced by ' || keep_label || ' (data correction for RP-06: the agreement that built the care package is the one in force)',
              NULL, now(), old_id);

      INSERT INTO "audit"."AuditLog" ("id", "userId", "action", "module", "recordType", "recordId", "description",
                                      "oldValues", "newValues", "metadata", "status", "eventType", "createdAt")
      VALUES (gen_random_uuid(), NULL, 'enquiry_quote_status_changed', 'CRM', 'EnquiryQuotationVersion', old_id::text,
              'Accepted quote ' || old_label || ' superseded by ' || keep_label || ' (RP-06 data correction)',
              '{"status": "ACCEPTED"}'::jsonb,
              jsonb_build_object('status', 'SUPERSEDED', 'supersededBy', keep_id),
              jsonb_build_object('source', 'prisma/scripts/data-fixes/2026-12-07-rp06-duplicate-accepted-quotes.sql',
                                 'approvedBy', 'product owner', 'approvedOn', '2026-12-07'),
              'SUCCESS', 'UPDATE', now());
      old_label := NULL;
    END LOOP;

    -- The quotation holding the agreement in force is the enquiry's current quotation.
    UPDATE "service_users"."EnquiryQuotation"
       SET "isCurrent" = ("id" = keep_quotation), "updatedAt" = now()
     WHERE "enquiryId" = enq AND "deletedAt" IS NULL
       AND "isCurrent" IS DISTINCT FROM ("id" = keep_quotation);

    enq := NULL;
  END LOOP;
END $$;

COMMIT;
