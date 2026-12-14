-- C8: care plan forms can be left out of the enquiry care-needs picker (admin findings, 14 Dec 2026).
ALTER TABLE "care_pathway"."CarePathwayForm" ADD COLUMN "offeredAsCareNeed" BOOLEAN NOT NULL DEFAULT true;
