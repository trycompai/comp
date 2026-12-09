-- Organization.logo is an S3 key that is presigned only when it sits under the
-- organization's own prefix. Clear values that no signer will use, so a
-- foreign key cannot be acted on by a later purge or a future reader.
UPDATE "Organization"
SET "logo" = NULL
WHERE "logo" IS NOT NULL
  AND LEFT("logo", LENGTH("id") + 1) <> "id" || '/';
