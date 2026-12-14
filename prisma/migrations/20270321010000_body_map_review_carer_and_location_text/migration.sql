-- BM-R5 (run 19): a carer's update on a body map record names the carer.
ALTER TABLE "service_users"."BodyMapReview" ADD COLUMN "reviewedByEmployeeId" UUID;

-- BM-R6: the location text kept only the carer's own words. Older app saves stored the generated
-- summary ("Back · Sacrum · Centre · Back (48.2%, 51.2%) · sacrum-back"): drop the coordinates, the
-- region id and the parts already held in their own columns (body part, side, view).
UPDATE "service_users"."BodyMapMarker" m
SET "specificLocation" = NULLIF(array_to_string(ARRAY(
      SELECT t FROM unnest(string_to_array(m."specificLocation", ' · ')) WITH ORDINALITY AS u(t, i)
      WHERE btrim(t) <> ''
        AND t !~ '\(\s*[0-9.]+%\s*,\s*[0-9.]+%\s*\)'
        AND t !~ '^[a-z0-9]+(-[a-z0-9]+)+$'
        AND lower(btrim(t)) NOT IN (
          lower(m."bodyPart"), lower(coalesce(m."side"::text, '')), lower(coalesce(m."bodyView"::text, '')),
          'left', 'right', 'centre', 'center', 'front', 'back')
      ORDER BY i), ' · '), '')
WHERE m."specificLocation" ~ '%\s*\)' OR m."specificLocation" ~ '(^| · )[a-z0-9]+(-[a-z0-9]+)+$';
