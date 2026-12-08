-- Records whether the organization added its custom domain to the shared
-- trust-portal provider project, or proved DNS control of it. Only a claimed
-- domain may be removed from the project when the organization replaces it.
ALTER TABLE "Trust" ADD COLUMN "domainClaimed" BOOLEAN NOT NULL DEFAULT false;

-- A verified domain passed the compai-domain-verification=<organizationId> TXT
-- check, so the organization controls it. Unverified legacy rows stay
-- unclaimed: they may have adopted a domain the organization never added.
UPDATE "Trust" SET "domainClaimed" = true
WHERE "domain" IS NOT NULL AND "domainVerified" = true;
