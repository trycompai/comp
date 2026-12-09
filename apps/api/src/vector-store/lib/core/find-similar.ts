import { vectorIndex } from './client';
import { organizationFilter } from './filter';
import {
  generateEmbedding,
  batchGenerateEmbeddings,
} from './generate-embedding';
import { logger } from '../../logger';
import {
  MAX_TOP_K,
  queryIndex,
  selectLiveResults,
  type QueryResult,
} from './select-live-results';
import type { RetrievalOptions } from './source-audience';

export interface SimilarContentResult {
  id: string;
  score: number;
  content: string;
  sourceType:
    | 'policy'
    | 'context'
    | 'document_hub'
    | 'attachment'
    | 'manual_answer'
    | 'knowledge_base_document';
  sourceId: string;
  policyName?: string;
  contextQuestion?: string;
  documentName?: string;
  manualAnswerQuestion?: string;
}

/** Validate organization IDs with the shared vector-filter allowlist (GH-043/GH-103). */
export function assertSafeOrganizationId(organizationId: string): void {
  organizationFilter(organizationId);
}

/**
 * Finds similar content using semantic search in Upstash Vector
 * Optimized for RAG (Retrieval-Augmented Generation) answer generation
 *
 * Returns the highest-scoring results above the similarity threshold, capped at
 * MAX_RESULTS so the LLM receives the most relevant organizational data without
 * being flooded by every loosely matching chunk.
 *
 * @param question - The question or query text to search for
 * @param organizationId - Filter results to this organization only
 * @returns Array of similar content results sorted by relevance score (highest first)
 */
export async function findSimilarContent(
  question: string,
  organizationId: string,
  { audience = 'internal' }: RetrievalOptions = {},
): Promise<SimilarContentResult[]> {
  if (!vectorIndex) {
    logger.warn('Upstash Vector is not configured, returning empty results');
    return [];
  }

  if (!question || question.trim().length === 0) {
    return [];
  }

  assertSafeOrganizationId(organizationId);

  try {
    // Generate embedding for the question
    const queryEmbedding = await generateEmbedding(question);

    // Search in Upstash Vector with server-side organization filtering, then keep
    // the highest-scoring chunks of live sources. Without the cap every chunk
    // above the noise floor reaches the LLM and "Show Sources".
    const results = await queryIndex({
      vector: queryEmbedding,
      organizationId,
      audience,
    });
    const [filteredResults] = await selectLiveResults({
      organizationId,
      audience,
      queries: [{ vector: queryEmbedding, results }],
    });

    logger.info('Vector search completed', {
      question: question.substring(0, 100),
      organizationId,
      topK: MAX_TOP_K,
      totalResults: results.length,
      filteredResults: filteredResults.length,
      scoreRange:
        filteredResults.length > 0
          ? {
              min: filteredResults[filteredResults.length - 1]?.score,
              max: filteredResults[0]?.score,
            }
          : null,
    });

    return filteredResults;
  } catch (error) {
    logger.error('Failed to find similar content', {
      question: question.substring(0, 100),
      organizationId,
      error: error instanceof Error ? error.message : 'Unknown error',
    });
    throw error;
  }
}

/**
 * Batch version of findSimilarContent - processes multiple questions efficiently
 * Uses batch embedding generation (1 API call instead of N) for significant speedup
 *
 * For 116 questions:
 * - Regular: 116 embedding API calls (~8-12 seconds)
 * - Batch: 1 embedding API call (~1-2 seconds)
 *
 * @param questions - Array of questions to search for
 * @param organizationId - Filter results to this organization only
 * @returns Array of results arrays, one per question (same order as input)
 */
export async function findSimilarContentBatch(
  questions: string[],
  organizationId: string,
  { audience = 'internal' }: RetrievalOptions = {},
): Promise<SimilarContentResult[][]> {
  if (!vectorIndex) {
    logger.warn('Upstash Vector is not configured, returning empty results');
    return questions.map(() => []);
  }

  if (questions.length === 0) {
    return [];
  }

  assertSafeOrganizationId(organizationId);

  const startTime = Date.now();

  try {
    // Step 1: Generate ALL embeddings in one batch API call (major time savings)
    logger.info('Generating batch embeddings', {
      questionCount: questions.length,
      organizationId,
    });

    const embeddingStartTime = Date.now();
    const embeddings = await batchGenerateEmbeddings(questions);
    const embeddingTime = Date.now() - embeddingStartTime;

    logger.info('Batch embeddings generated', {
      questionCount: questions.length,
      embeddingTimeMs: embeddingTime,
    });

    // Step 2: Query Upstash Vector in parallel for all questions
    const queryStartTime = Date.now();
    const queryResults = await Promise.all(
      embeddings.map(async (embedding, index) => {
        // Skip empty embeddings (from empty questions)
        if (!embedding || embedding.length === 0) {
          return { index, results: [] as QueryResult[] };
        }

        try {
          const results = await queryIndex({
            vector: embedding,
            organizationId,
            audience,
          });
          return { index, results };
        } catch (error) {
          logger.warn('Query failed for question', {
            questionIndex: index,
            question: questions[index]?.substring(0, 50),
            error: error instanceof Error ? error.message : 'Unknown error',
          });
          return { index, results: [] as QueryResult[] };
        }
      }),
    );
    const queryTime = Date.now() - queryStartTime;

    // Step 3: Keep each question's highest-scoring chunks of live sources
    const allFilteredResults = await selectLiveResults({
      organizationId,
      audience,
      queries: queryResults.map(({ index, results }) => ({
        vector: embeddings[index] ?? [],
        results,
      })),
    });

    const totalTime = Date.now() - startTime;

    logger.info('Batch vector search completed', {
      questionCount: questions.length,
      organizationId,
      embeddingTimeMs: embeddingTime,
      queryTimeMs: queryTime,
      totalTimeMs: totalTime,
      avgResultsPerQuestion:
        allFilteredResults.reduce((sum, r) => sum + r.length, 0) /
        questions.length,
    });

    return allFilteredResults;
  } catch (error) {
    logger.error('Failed to find similar content batch', {
      questionCount: questions.length,
      organizationId,
      error: error instanceof Error ? error.message : 'Unknown error',
    });
    throw error;
  }
}
