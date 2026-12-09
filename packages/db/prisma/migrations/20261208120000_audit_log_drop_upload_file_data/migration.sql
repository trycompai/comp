-- Audit rows of inline (base64) uploads stored the whole file under
-- data.changes.fileData, readable by any app:read caller of GET /v1/audit-logs.
-- The API no longer writes it; remove it from existing rows. The file name,
-- type and other recorded fields stay.
UPDATE "AuditLog"
SET "data" = "data" #- '{changes,fileData}'
WHERE "data" -> 'changes' ? 'fileData';

-- The API now truncates stored strings at 2000 characters and replaces longer
-- structured values with a size note. Bound the previous/current values of
-- existing rows the same way. Values already bounded are left as they are, so
-- the migration can run again safely.
CREATE OR REPLACE FUNCTION pg_temp.bound_audit_value(value jsonb)
RETURNS jsonb
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT CASE
    WHEN value IS NULL THEN NULL
    WHEN jsonb_typeof(value) = 'string' THEN
      CASE
        WHEN length(value #>> '{}') <= 2000 THEN value
        WHEN (value #>> '{}') LIKE '%… [truncated, % characters]' THEN value
        ELSE to_jsonb(
          left(value #>> '{}', 2000)
            || '… [truncated, ' || length(value #>> '{}') || ' characters]'
        )
      END
    WHEN jsonb_typeof(value) IN ('object', 'array')
      AND length(value::text) > 2000
      THEN to_jsonb('[omitted, ' || length(value::text) || ' characters]')
    ELSE value
  END
$$;

CREATE OR REPLACE FUNCTION pg_temp.bound_audit_change(change jsonb)
RETURNS jsonb
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT CASE
    WHEN jsonb_typeof(change) <> 'object' THEN pg_temp.bound_audit_value(change)
    ELSE (
      SELECT coalesce(jsonb_object_agg(key, pg_temp.bound_audit_value(value)), '{}'::jsonb)
      FROM jsonb_each(change)
    )
  END
$$;

UPDATE "AuditLog"
SET "data" = jsonb_set(
  "data",
  '{changes}',
  (
    SELECT jsonb_object_agg(key, pg_temp.bound_audit_change(value))
    FROM jsonb_each("data" -> 'changes')
  )
)
WHERE jsonb_typeof("data" -> 'changes') = 'object'
  AND length(("data" -> 'changes')::text) > 2000
  AND "data" -> 'changes' IS DISTINCT FROM (
    SELECT jsonb_object_agg(key, pg_temp.bound_audit_change(value))
    FROM jsonb_each("data" -> 'changes')
  );
