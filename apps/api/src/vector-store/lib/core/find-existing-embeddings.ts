import { vectorIndex } from './client';
import { generateEmbedding } from './generate-embedding';
import { logger } from '../../logger';

export type SourceType =
  | 'policy'
  | 'context'
  | 'manual_answer'
  | 'knowledge_base_document';

export interface ExistingEmbedding {
  id: string;
  sourceId: string;
  sourceType: SourceType;
  updatedAt?: string;
}

/**
 * Best-effort listing of an organization's embeddings, used only to skip
 * re-embedding sources that are already up to date. A top-K similarity query
 * cannot list every chunk, so never use this to decide what to delete: use
 * `deleteSourceEmbeddings` / `deleteOrphanedOrganizationEmbeddings` instead.
 */
export async function findAllOrganizationEmbeddings(
  organizationId: string,
): Promise<Map<string, ExistingEmbedding[]>> {
  if (!vectorIndex) {
    logger.warn('Upstash Vector is not configured, returning empty map');
    return new Map();
  }

  if (!organizationId || organizationId.trim().length === 0) {
    return new Map();
  }

  try {
    const queryEmbedding = await generateEmbedding(organizationId);
    const results = await vectorIndex.query({
      vector: queryEmbedding,
      topK: 100,
      includeMetadata: true,
    });

    // Filter by organizationId and valid source types
    const validSourceTypes = [
      'policy',
      'context',
      'manual_answer',
      'knowledge_base_document',
    ];
    const orgResults = results
      .filter((result) => {
        const metadata = result.metadata as Record<string, unknown> | undefined;
        return (
          metadata?.organizationId === organizationId &&
          validSourceTypes.includes(metadata?.sourceType as string)
        );
      })
      .map((result) => {
        const metadata = result.metadata as Record<string, unknown>;
        return {
          id: String(result.id),
          sourceId: (metadata?.sourceId as string) || '',
          sourceType: metadata?.sourceType as SourceType,
          updatedAt: metadata?.updatedAt as string | undefined,
        };
      });

    // Group by sourceId
    const groupedBySourceId = new Map<string, ExistingEmbedding[]>();

    for (const embedding of orgResults) {
      const existing = groupedBySourceId.get(embedding.sourceId) || [];
      existing.push(embedding);
      groupedBySourceId.set(embedding.sourceId, existing);
    }

    logger.info('Found existing embeddings for organization', {
      organizationId,
      totalEmbeddings: orgResults.length,
      uniqueSources: groupedBySourceId.size,
    });

    return groupedBySourceId;
  } catch (error) {
    logger.error('Failed to find existing embeddings', {
      organizationId,
      error: error instanceof Error ? error.message : 'Unknown error',
    });
    return new Map();
  }
}
