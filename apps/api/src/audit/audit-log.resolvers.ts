import { db } from '@db';
import { RESOURCE_TO_PRISMA_MODEL } from './audit-log.constants';
import type { ChangesRecord, RelationMappingResult } from './audit-log.utils';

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

async function resolveControlNames(
  controlIds: string[],
): Promise<Record<string, string>> {
  if (controlIds.length === 0) return {};
  try {
    const controls = await db.control.findMany({
      where: { id: { in: controlIds } },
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

async function fetchControlIds(
  resource: string,
  parentId: string,
): Promise<string[]> {
  const modelName = RESOURCE_CONTROL_MODELS[resource];
  if (!modelName) return [];
  try {
    const model = (db as unknown as Record<string, { findUnique?: Function }>)[
      modelName
    ];
    if (!model?.findUnique) return [];
    const record = await model.findUnique({
      where: { id: parentId },
      select: { controls: { select: { id: true } } },
    });
    return (
      (record as { controls?: { id: string }[] })?.controls?.map((c) => c.id) ??
      []
    );
  } catch {
    return [];
  }
}

/** Extract the resource name from a URL like /v1/policies/:id/controls */
function extractResourceFromPath(path: string): string {
  const match = path.match(/\/v1\/(\w+)\/[^/]+\/controls/);
  return match?.[1] ?? 'resource';
}

export async function buildRelationMappingChanges(
  path: string,
  method: string,
  requestBody: Record<string, unknown> | undefined,
  entityId: string | undefined,
): Promise<RelationMappingResult | null> {
  // POST /v1/<resource>/:id/controls — mapping new controls
  const mappingMatch = path.match(/\/v1\/\w+\/[^/]+\/controls\/?$/);
  if (
    mappingMatch &&
    method === 'POST' &&
    requestBody?.controlIds &&
    entityId
  ) {
    const resource = extractResourceFromPath(path);
    const newIds = requestBody.controlIds as string[];
    const currentIds = await fetchControlIds(resource, entityId);
    const allIds = [...new Set([...currentIds, ...newIds])];
    const nameMap = await resolveControlNames(allIds);

    const prevDisplay =
      currentIds.length > 0
        ? currentIds.map((id) => nameMap[id] || id).join(', ')
        : 'None';
    const afterIds = [...new Set([...currentIds, ...newIds])];
    const afterDisplay = afterIds.map((id) => nameMap[id] || id).join(', ');

    const singularResource = singularize(resource);

    return {
      changes: { controls: { previous: prevDisplay, current: afterDisplay } },
      description: `Mapped controls to ${singularResource}`,
    };
  }

  // DELETE /v1/<resource>/:id/controls/:controlId — unmapping
  const unmapMatch = path.match(/\/v1\/(\w+)\/([^/]+)\/controls\/([^/]+)\/?$/);
  if (unmapMatch && method === 'DELETE') {
    const resource = unmapMatch[1];
    const parentId = unmapMatch[2];
    const removedControlId = unmapMatch[3];
    const currentIds = await fetchControlIds(resource, parentId);

    const allIds = [...new Set([...currentIds, removedControlId])];
    const nameMap = await resolveControlNames(allIds);

    const prevDisplay =
      currentIds.length > 0
        ? currentIds.map((id) => nameMap[id] || id).join(', ')
        : 'None';
    const afterIds = currentIds.filter((id) => id !== removedControlId);
    const afterDisplay =
      afterIds.length > 0
        ? afterIds.map((id) => nameMap[id] || id).join(', ')
        : 'None';

    const singularResource = singularize(resource);

    return {
      changes: { controls: { previous: prevDisplay, current: afterDisplay } },
      description: `Unmapped control from ${singularResource}`,
    };
  }

  return null;
}

export async function fetchCurrentValues(
  resource: string,
  entityId: string,
  fieldNames: string[],
): Promise<Record<string, unknown> | null> {
  const modelName = RESOURCE_TO_PRISMA_MODEL[resource];
  if (!modelName) return null;

  const model = (db as unknown as Record<string, { findUnique?: Function }>)[
    modelName
  ];
  if (!model?.findUnique) return null;

  const select: Record<string, boolean> = {};
  for (const field of fieldNames) {
    select[field] = true;
  }

  try {
    return await model.findUnique({ where: { id: entityId }, select });
  } catch {
    return null;
  }
}
