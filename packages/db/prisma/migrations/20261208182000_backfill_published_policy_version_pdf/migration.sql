-- Published policies whose PDF was attached at policy level while draft kept it
-- only on Policy.pdfUrl. Trust readers serve the current version's own PDF, so
-- move that PDF onto the current version. A pdfUrl that another version of the
-- policy owns is a draft-version upload and must stay unpublished.
UPDATE "PolicyVersion" AS pv
SET "pdfUrl" = p."pdfUrl"
FROM "Policy" AS p
WHERE p."currentVersionId" = pv."id"
  AND p."status" = 'published'
  AND p."displayFormat" = 'PDF'
  AND p."pdfUrl" IS NOT NULL
  AND btrim(p."pdfUrl") <> ''
  AND pv."pdfUrl" IS NULL
  AND NOT EXISTS (
    SELECT 1
    FROM "PolicyVersion" AS other
    WHERE other."policyId" = p."id"
      AND other."pdfUrl" = p."pdfUrl"
  );
