-- "_ControlToPolicy": "A" = Control.id, "B" = Policy.id.
-- A link between a control and a policy of different organizations is invalid.
DELETE FROM "_ControlToPolicy" cp
USING "Control" c, "Policy" p
WHERE cp."A" = c."id"
  AND cp."B" = p."id"
  AND c."organizationId" <> p."organizationId";
