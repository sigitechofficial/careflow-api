-- RP-42: service user files are private storage. They are no longer served as public static files; API
-- responses reference them by short-lived signed links built from the stored value "/uploads/<area>/<file>".
-- Stored values written in another form (an absolute URL to this API, or the "/files/uploads/" mount) would no
-- longer resolve, so normalise them to the stored form. Files stay where they are. Idempotent; touches only
-- values that point at a private service user area.

DO $$
DECLARE
  target text[];
  targets text[][] := ARRAY[
    ARRAY['service_users', 'ServiceUser', 'profilePhotoUrl'],
    ARRAY['service_users', 'ServiceUserPhoto', 'fileUrl'],
    ARRAY['service_users', 'ServiceUserDocumentRecord', 'fileUrl'],
    ARRAY['service_users', 'ServiceUserDolsRecord', 'certificateUrl'],
    ARRAY['service_users', 'ServiceUserDomCare', 'contractDocumentUrl'],
    ARRAY['service_users', 'ServiceUserInitialAssessment', 'assessmentPictureUrl'],
    ARRAY['service_users', 'InitialAssessmentAttachment', 'fileUrl'],
    ARRAY['service_users', 'ServiceUserInventoryItem', 'itemPhotoUrl'],
    ARRAY['service_users', 'ServiceUserLegalAuthority', 'documentUrl'],
    ARRAY['service_users', 'ServiceUserLegalDocument', 'dnacprCertificateUrl'],
    ARRAY['service_users', 'ServiceUserLegalDocument', 'lpaFinanceCertificateUrl'],
    ARRAY['service_users', 'ServiceUserLegalDocument', 'lpaHealthCertificateUrl'],
    ARRAY['service_users', 'ServiceUserLiveInContractDocument', 'fileUrl'],
    ARRAY['service_users', 'ServiceUserObservationPhoto', 'fileUrl'],
    ARRAY['service_users', 'BodyMapPhoto', 'fileUrl'],
    ARRAY['incidents', 'IncidentAttachment', 'fileUrl']
  ];
  pattern text := '^(https?://[^/]+)?(/api)?(/files)?/uploads/((service-users|body-map|employee-app-observations|employee-app-incidents)/.*)$';
BEGIN
  FOREACH target SLICE 1 IN ARRAY targets LOOP
    IF EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = target[1] AND table_name = target[2] AND column_name = target[3]
    ) THEN
      EXECUTE format(
        'UPDATE %I.%I SET %I = regexp_replace(%I, $p$%s$p$, ''/uploads/\4'') WHERE %I ~ $p$%s$p$ AND %I !~ ''^/uploads/''',
        target[1], target[2], target[3], target[3], pattern, target[3], pattern, target[3]
      );
    END IF;
  END LOOP;
END $$;
