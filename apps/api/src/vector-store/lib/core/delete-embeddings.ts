import { vectorIndex } from './client';
import { organizationFilter, quotedIdList } from './filter';
import { logger } from '../../logger';

export type ChunkedSourceType = 'policy' | 'context' | 'knowledge_base_document';

const RANGE_PAGE_SIZE = 1000;

function requireVectorIndex() {
  if (!vectorIndex) {
    throw new Error('Upstash Vector is not configured');
  }
  return vectorIndex;
}

/**
 * Deletes every chunk of one policy, context entry or knowledge base document.
 *
 * Chunk ids are always `${sourceType}_${sourceId}_chunk${n}` (see
 * `createChunkItems` and the knowledge base processing task), so a paginated
 * id-prefix `range` lists all of them deterministically, whatever the index
 * size. Only chunks whose metadata belongs to `organizationId` are deleted.
 *
 * Throws on failure so callers never report a deletion that did not happen.
 */
export async function deleteSourceEmbeddings({
  organizationId,
  sourceType,
  sourceId,
}: {
  organizationId: string;
  sourceType: ChunkedSourceType;
  sourceId: string;
}): Promise<number> {
  if (!organizationId || !sourceId) {
    throw new Error(
      'organizationId and sourceId are required to delete source embeddings',
    );
  }

  const index = requireVectorIndex();
  // The `_chunk` suffix keeps `kbd_abc` from matching `kbd_abcd`'s chunks
  const prefix = `${sourceType}_${sourceId}_chunk`;

  // List every page before deleting so deletions cannot shift the cursor
  const ids: string[] = [];
  let cursor: string | number = '0';
  do {
    const page = await index.range({
      cursor,
      limit: RANGE_PAGE_SIZE,
      prefix,
      includeMetadata: true,
    });
    for (const vector of page.vectors) {
      if (vector.metadata?.organizationId === organizationId) {
        ids.push(String(vector.id));
      }
    }
    cursor = page.nextCursor;
  } while (cursor);

  let deleted = 0;
  for (let i = 0; i < ids.length; i += RANGE_PAGE_SIZE) {
    const result = await index.delete(ids.slice(i, i + RANGE_PAGE_SIZE));
    deleted += result.deleted;
  }
  return deleted;
}

/**
 * Deletes every policy, context and knowledge base chunk of the organization
 * whose source is not in `liveSourceIds` (deleted documents and context
 * entries, archived or unpublished policies). A server-side metadata filter
 * finds every stale chunk regardless of how many tenants share the index.
 * Manual answers and other vector types (risk, vendor, task) are not touched.
 */
export async function deleteOrphanedOrganizationEmbeddings({
  organizationId,
  liveSourceIds,
}: {
  organizationId: string;
  liveSourceIds: Record<ChunkedSourceType, string[]>;
}): Promise<number> {
  // Upstash filters have no unary NOT, so "not a live source" is written as one
  // `sourceType != T OR sourceId NOT IN (...)` clause per type that has live ids.
  const notLiveClauses = Object.entries(liveSourceIds)
    .filter(([, ids]) => ids.length > 0)
    .map(
      ([sourceType, ids]) =>
        `(sourceType != "${sourceType}" OR sourceId NOT IN (${quotedIdList(ids)}))`,
    );

  const filter = [
    organizationFilter(organizationId),
    `sourceType IN (${quotedIdList(Object.keys(liveSourceIds))})`,
    ...notLiveClauses,
  ].join(' AND ');

  const { deleted } = await requireVectorIndex().delete({ filter });
  return deleted;
}

/**
 * Deletes all embeddings for an organization from the vector database with a
 * metadata-filter delete, so no embedding of the organization is missed.
 */
export async function deleteOrganizationEmbeddings(
  organizationId: string,
): Promise<void> {
  if (!vectorIndex) {
    logger.warn('Upstash Vector is not configured, skipping deletion');
    return;
  }

  if (!organizationId || organizationId.trim().length === 0) {
    logger.warn('Invalid organizationId provided for deletion');
    return;
  }

  const { deleted } = await vectorIndex.delete({
    filter: organizationFilter(organizationId),
  });

  logger.info('Deleted organization embeddings', {
    organizationId,
    deletedCount: deleted,
  });
}
