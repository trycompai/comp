-- Marks catalogue rows whose name or website a tenant chose. Existing rows keep
-- their current visibility; no row is rewritten.
ALTER TABLE "GlobalVendors" ADD COLUMN "tenantSubmitted" BOOLEAN NOT NULL DEFAULT false;
