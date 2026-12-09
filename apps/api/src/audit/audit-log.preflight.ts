import { MEMBER_REF_FIELDS } from './audit-log.constants';
import {
  buildRelationMappingChanges,
  fetchCurrentValues,
  resolveMemberNames,
} from './audit-log.resolvers';

/**
 * Reads what the audit row needs from before the mutation runs. Every lookup
 * is scoped to the organization the auth guard resolved for the request.
 */
export async function runAuditPreflight({
  routePath,
  method,
  resource,
  requestBody,
  params,
  organizationId,
  updateFieldNames,
}: {
  routePath: string;
  method: string;
  resource: string;
  requestBody: Record<string, unknown> | undefined;
  params: Record<string, string> | undefined;
  organizationId: string;
  updateFieldNames: string[] | null;
}) {
  const entityId = params?.id;
  const previousValues =
    updateFieldNames && entityId
      ? await fetchCurrentValues({
          resource,
          entityId,
          fieldNames: updateFieldNames,
          organizationId,
        })
      : null;

  const memberIds = new Set<string>();
  if (requestBody) {
    for (const field of Object.keys(MEMBER_REF_FIELDS)) {
      const newVal = requestBody[field];
      if (typeof newVal === 'string' && newVal) memberIds.add(newVal);
      const prevVal = previousValues?.[field];
      if (typeof prevVal === 'string' && prevVal) memberIds.add(prevVal);
    }
  }
  const memberNames = await resolveMemberNames({
    memberIds: [...memberIds],
    organizationId,
  });

  const relationMappingResult = await buildRelationMappingChanges({
    path: routePath,
    method,
    requestBody,
    params,
    organizationId,
  });

  return { previousValues, memberNames, relationMappingResult };
}
