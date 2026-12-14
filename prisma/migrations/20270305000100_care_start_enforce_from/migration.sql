-- RP-12: the care-start readiness policy takes effect today for an organisation that already exists.
-- People already Active whose care started before today keep their visits on the rota while their
-- readiness gaps are shown (stopping care already being delivered would put them at risk); every new
-- start, care package activation and change to Active is checked from now on. An administrator can
-- clear or move the date in Settings > Care start readiness. Additive: a saved date is kept.
UPDATE "identity"."OrganisationGeneralSettings"
SET "careStartReadinessPolicy" = COALESCE("careStartReadinessPolicy", '{}'::jsonb)
      || jsonb_build_object('enforceFrom', to_char(CURRENT_DATE, 'YYYY-MM-DD'))
WHERE NOT (COALESCE("careStartReadinessPolicy", '{}'::jsonb) ? 'enforceFrom');
