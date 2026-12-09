-- Each organization's own vendor research result. Nullable, no backfill.
ALTER TABLE "Vendor" ADD COLUMN "riskAssessmentData" JSONB;
ALTER TABLE "Vendor" ADD COLUMN "riskAssessmentVersion" TEXT;
ALTER TABLE "Vendor" ADD COLUMN "riskAssessmentUpdatedAt" TIMESTAMP(3);
