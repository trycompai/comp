import { db } from '@db';
import { RESOURCE_TO_PRISMA_MODEL } from './audit-log.constants';
import type { ChangesRecord, RelationMappingResult } from './audit-log.utils';

type FindUniqueModel = { findUnique?: Function };

export async function resolveMemberNames({
  memberIds,
  organizationId,
}: {
  memberIds: string[];
  organizationId: string;
}): Promise<Record<string, string>> {
  if (memberIds.length === 0) return {};
  try {
    const members = await db.member.findMany({
      where: { id: { in: memberIds }, organizationId },
      select: { id: true, user: { select: { name: true } } },
    });
    const map: Record<string, string> = {};
    for (const m of members) {
      map[m.id] = m.user?.name || m.id;
    }
    return map;
  } catch {
    return {};
  }
}

async function resolveControlNames({
  controlIds,
  organizationId,
}: {
  controlIds: string[];
  organizationId: string;
}): Promise<Record<string, string>> {
  if (controlIds.length === 0) return {};
  try {
    const controls = await db.control.findMany({
      where: { id: { in: controlIds }, organizationId },
      select: { id: true, name: true },
    });
    const map: Record<string, string> = {};
    for (const c of controls) {
      map[c.id] = c.name ? `${c.name} (${c.id})` : c.id;
    }
    return map;
  } catch {
    return {};
  }
}

/** Map of resource names to their Prisma models that have a `controls` relation */
const RESOURCE_CONTROL_MODELS: Record<string, string> = {
  policies: 'policy',
  risks: 'risk',
};

/**
 * Singularize a plural resource segment for human-readable audit descriptions.
 * Prefers the known Prisma model name (policies→policy, risks→risk); falls back
 * to English rules ("ies"→"y", else drop trailing "s") so we never emit the
 * naive-strip artifact "policie".
 */
function singularize(resource: string): string {
  const known = RESOURCE_CONTROL_MODELS[resource];
  if (known) return known;
  if (resource.endsWith('ies')) return `${resource.slice(0, -3)}y`;
  return resource.replace(/s$/, '');
}

async function fetchControlIds({
  resource,
  parentId,
  organizationId,
}: {
  resource: string;
  parentId: string;
  organizationId: string;
}): Promise<string[]> {
  const modelName = RESOURCE_CONTROL_MODELS[resource];
  if (!modelName) return [];
  try {
    const model = (db as unknown as Record<string, FindUniqueModel>)[modelName];
    if (!model?.findUnique) return [];
    const record = await model.findUnique({
      where: { id: parentId, organizationId },
      select: {
        controls: { where: { organizationId }, select: { id: true } },
      },
    });
    return (
      (record as { controls?: { id: string }[] })?.controls?.map((c) => c.id) ??
      []
    );
  } catch {
    return [];
  }
}

/**
 * Builds the before/after control list for control mapping routes. `path` must
 * be the request path without its query string; ids come from route params.
 */
export async function buildRelationMappingChanges({
  path,
  method,
  requestBody,
  params,
  organizationId,
}: {
  path: string;
  method: string;
  requestBody: Record<string, unknown> | undefined;
  params: Record<string, string | undefined> | undefined;
  organizationId: string;
}): Promise<RelationMappingResult | null> {
  const parentId = params?.id;
  if (!parentId) return null;

  // POST /v1/<resource>/:id/controls — mapping new controls
  const mappingMatch = path.match(/^\/v1\/(\w+)\/([^/]+)\/controls\/?$/);
  const newIds = requestBody?.controlIds;
  if (
    mappingMatch &&
    mappingMatch[2] === parentId &&
    method === 'POST' &&
    Array.isArray(newIds)
  ) {
    const resource = mappingMatch[1];
    const addedIds = newIds.filter((id): id is string => typeof id === 'string');
    const currentIds = await fetchControlIds({
      resource,
      parentId,
      organizationId,
    });
    const afterIds = [...new Set([...currentIds, ...addedIds])];
    const nameMap = await resolveControlNames({
      controlIds: afterIds,
      organizationId,
    });

    return {
      changes: {
        controls: {
          previous: displayIds({ ids: currentIds, nameMap }),
          current: displayIds({ ids: afterIds, nameMap }),
        },
      },
      description: `Mapped controls to ${singularize(resource)}`,
    };
  }

  // DELETE /v1/<resource>/:id/controls/:controlId — unmapping
  const unmapMatch = path.match(/^\/v1\/(\w+)\/([^/]+)\/controls\/([^/]+)\/?$/);
  const removedControlId = params?.controlId;
  if (
    unmapMatch &&
    method === 'DELETE' &&
    unmapMatch[2] === parentId &&
    removedControlId &&
    unmapMatch[3] === removedControlId
  ) {
    const resource = unmapMatch[1];
    const currentIds = await fetchControlIds({
      resource,
      parentId,
      organizationId,
    });
    const nameMap = await resolveControlNames({
      controlIds: [...new Set([...currentIds, removedControlId])],
      organizationId,
    });
    const afterIds = currentIds.filter((id) => id !== removedControlId);

    return {
      changes: {
        controls: {
          previous: displayIds({ ids: currentIds, nameMap }),
          current: displayIds({ ids: afterIds, nameMap }),
        },
      },
      description: `Unmapped control from ${singularize(resource)}`,
    };
  }

  return null;
}

function displayIds({
  ids,
  nameMap,
}: {
  ids: string[];
  nameMap: Record<string, string>;
}): string {
  if (ids.length === 0) return 'None';
  return ids.map((id) => nameMap[id] || id).join(', ');
}

export async function fetchCurrentValues({
  resource,
  entityId,
  fieldNames,
  organizationId,
}: {
  resource: string;
  entityId: string;
  fieldNames: string[];
  organizationId: string;
}): Promise<Record<string, unknown> | null> {
  const modelName = RESOURCE_TO_PRISMA_MODEL[resource];
  if (!modelName) return null;
  if (modelName === 'organization' && entityId !== organizationId) return null;

  const model = (db as unknown as Record<string, FindUniqueModel>)[modelName];
  if (!model?.findUnique) return null;

  const select: Record<string, boolean> = {};
  for (const field of fieldNames) {
    select[field] = true;
  }

  const where =
    modelName === 'organization'
      ? { id: entityId }
      : { id: entityId, organizationId };

  try {
    return await model.findUnique({ where, select });
  } catch {
    return null;
  }
}
