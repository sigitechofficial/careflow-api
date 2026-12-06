-- RP-10: a council / NHS commissioned package can be converted without a private quote, on the
-- commissioner's confirmation (their reference, who commissioned it, the date), recorded on the enquiry.
ALTER TABLE "service_users"."Enquiry"
  ADD COLUMN "commissioningReference" TEXT,
  ADD COLUMN "commissionedBy" TEXT,
  ADD COLUMN "commissioningConfirmedOn" TIMESTAMP(3),
  ADD COLUMN "commissioningNote" TEXT,
  ADD COLUMN "commissioningRecordedAt" TIMESTAMP(3),
  ADD COLUMN "commissioningRecordedById" UUID;
