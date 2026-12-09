import { vectorIndex } from './client';
import { organizationFilter, quotedIdList } from './filter';
import { logger } from '../../logger';
import { filterLiveSources } from './filter-live-sources';
import type { SimilarContentResult } from './find-similar';
import {
  audienceFilter,
  isAllowedForAudience,
  type RetrievalAudience,
} from './source-audience';

// Minimum similarity threshold - results below this are considered noise
// Set to 0.2 for maximum recall while filtering obvious noise
const MIN_SIMILARITY_SCORE = 0.2;

// Maximum results to fetch from Upstash Vector (their limit is 1000, but 100 is practical)
export const MAX_TOP_K = 100;

// Maximum distinct chunks returned to the answer generator. Upstash hands back up
// to MAX_TOP_K candidates above the 0.2 noise floor, but feeding all of them to the
// LLM floods "Show Sources" with every loosely matching policy (21-24 per question,
// CS-594) and dilutes the prompt. Keep only the highest-scoring chunks. Mirrors the
// app-side findSimilarContent limit used by the same auto-answer flow.
const MAX_RESULTS = 5;

export interface QueryResult {
  id: string | number;
  score: number;
  metadata?: unknown;
}

function readString(
  metadata: Record<string, unknown> | undefined,
  key: string,
): string | undefined {
  const value = metadata?.[key];
  return typeof value === 'string' ? value : undefined;
}

function toSimilarContentResult(result: QueryResult): SimilarContentResult {
  const metadata =
    result.metadata && typeof result.metadata === 'object'
      ? (result.metadata as Record<string, unknown>)
      : undefined;
  return {
    id: String(result.id),
    score: result.score,
    content: readString(metadata, 'content') || '',
    // A missing type stays unknown so `filterLiveSources` rejects the chunk
    sourceType: (readString(metadata, 'sourceType') ??
      '') as SimilarContentResult['sourceType'],
    sourceId: readString(metadata, 'sourceId') || '',
    policyName: readString(metadata, 'policyName'),
    contextQuestion: readString(metadata, 'contextQuestion'),
    documentName: readString(metadata, 'documentName'),
    manualAnswerQuestion: readString(metadata, 'manualAnswerQuestion'),
  };
}

/** Top-K search restricted to the organization, optionally skipping sources. */
export function queryIndex({
  vector,
  organizationId,
  excludeSourceIds = [],
  audience = 'internal',
}: {
  vector: number[];
  organizationId: string;
  excludeSourceIds?: string[];
  audience?: RetrievalAudience;
}): Promise<QueryResult[]> {
  if (!vectorIndex) {
    throw new Error('Upstash Vector is not configured');
  }
  const excludeSources =
    excludeSourceIds.length > 0
      ? ` AND sourceId NOT IN (${quotedIdList(excludeSourceIds)})`
      : '';
  return vectorIndex.query({
    vector,
    topK: MAX_TOP_K,
    includeMetadata: true,
    filter: `${organizationFilter(organizationId)}${audienceFilter(audience)}${excludeSources}`,
  });
}

/** Live chunks of each query, with one liveness lookup for all queries. */
async function keepLive({
  organizationId,
  resultsPerQuery,
  audience,
}: {
  organizationId: string;
  resultsPerQuery: QueryResult[][];
  audience: RetrievalAudience;
}): Promise<SimilarContentResult[][]> {
  const mapped = resultsPerQuery.map((results) =>
    results
      .map(toSimilarContentResult)
      .filter(({ sourceType }) => isAllowedForAudience({ sourceType, audience })),
  );
  const liveIds = new Set(
    (await filterLiveSources({ organizationId, results: mapped.flat() })).map(
      (result) => result.id,
    ),
  );
  return mapped.map((results) => results.filter((r) => liveIds.has(r.id)));
}

const aboveThreshold = (results: SimilarContentResult[]) =>
  results.filter((result) => result.score >= MIN_SIMILARITY_SCORE);

/**
 * Turns raw top-K results into the answer context of each query: drops chunks
 * of removed sources (see `filterLiveSources`) and noise, then keeps the
 * MAX_RESULTS highest-scoring chunks.
 *
 * When stale chunks fill a whole top-K window above the noise floor, live
 * content can rank just below it, so that query is re-run once without the
 * stale sources.
 */
export async function selectLiveResults({
  organizationId,
  queries,
  audience = 'internal',
}: {
  organizationId: string;
  queries: Array<{ vector: number[]; results: QueryResult[] }>;
  audience?: RetrievalAudience;
}): Promise<SimilarContentResult[][]> {
  const live = await keepLive({
    organizationId,
    resultsPerQuery: queries.map(({ results }) => results),
    audience,
  });

  const retryIndexes: number[] = [];
  const retryResults = await Promise.all(
    queries.map(async ({ vector, results }, index) => {
      const windowFull =
        results.length === MAX_TOP_K &&
        (results[results.length - 1]?.score ?? 0) >= MIN_SIMILARITY_SCORE;
      if (!windowFull || aboveThreshold(live[index]).length >= MAX_RESULTS) {
        return null;
      }

      const liveIds = new Set(live[index].map((result) => result.id));
      const staleSourceIds = [
        ...new Set(
          results
            .map(toSimilarContentResult)
            .filter((result) => !liveIds.has(result.id) && result.sourceId)
            .map((result) => result.sourceId),
        ),
      ];
      if (staleSourceIds.length === 0) return null;

      try {
        const retried = await queryIndex({
          vector,
          organizationId,
          excludeSourceIds: staleSourceIds,
          audience,
        });
        retryIndexes.push(index);
        return retried;
      } catch (error) {
        logger.warn('Retry query without stale sources failed', {
          organizationId,
          error: error instanceof Error ? error.message : 'Unknown error',
        });
        return null;
      }
    }),
  );

  if (retryIndexes.length > 0) {
    const retriedLive = await keepLive({
      organizationId,
      resultsPerQuery: retryIndexes.map((index) => retryResults[index] ?? []),
      audience,
    });
    retryIndexes.forEach((index, i) => {
      live[index] = retriedLive[i];
    });
  }

  return live.map((results) => aboveThreshold(results).slice(0, MAX_RESULTS));
}
