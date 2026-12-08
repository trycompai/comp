import { db } from '@db';
import { LIVE_POLICY_WHERE } from '../core/filter-live-sources';
import { deleteSourceEmbeddings } from '../core/delete-embeddings';
import { extractTextFromPolicy } from '../utils/extract-policy-text';
import { logger } from '../../logger';
import type { ExistingEmbedding } from '../core/find-existing-embeddings';
import {
  needsUpdate,
  createChunkItems,
  upsertChunks,
  initSyncStats,
  type SyncStats,
} from './sync-utils';

const POLICY_BATCH_SIZE = 100;

interface PolicyData {
  id: string;
  name: string;
  description: string | null;
  content: unknown;
  organizationId: string;
  updatedAt: Date;
}

/**
 * Fetch all published policies for an organization
 * Uses currentVersion.content for versioned policies, falls back to policy.content
 */
export async function fetchPolicies(
  organizationId: string,
): Promise<PolicyData[]> {
  const policies = await db.policy.findMany({
    where: { organizationId, ...LIVE_POLICY_WHERE },
    select: {
      id: true,
      name: true,
      description: true,
      content: true,
      organizationId: true,
      updatedAt: true,
      currentVersion: {
        select: {
          content: true,
        },
      },
    },
  });

  // Map to use currentVersion.content when available
  return policies.map((policy) => ({
    id: policy.id,
    name: policy.name,
    description: policy.description,
    content: policy.currentVersion?.content ?? policy.content,
    organizationId: policy.organizationId,
    updatedAt: policy.updatedAt,
  }));
}

interface SyncSingleResult {
  status: 'created' | 'updated' | 'skipped';
  lastEmbeddingId: string | null;
}

/**
 * Sync a single policy's embeddings
 */
async function syncSinglePolicy(
  policy: PolicyData,
  existingEmbeddings: ExistingEmbedding[],
  organizationId: string,
): Promise<SyncSingleResult> {
  const policyUpdatedAt = policy.updatedAt.toISOString();

  // Check if policy needs update
  if (!needsUpdate(existingEmbeddings, policyUpdatedAt)) {
    return { status: 'skipped', lastEmbeddingId: null };
  }

  // Delete every old chunk (the existing list is best-effort, and a shorter
  // text would otherwise leave stale trailing chunks behind)
  await deleteSourceEmbeddings({
    organizationId,
    sourceType: 'policy',
    sourceId: policy.id,
  });

  // Create new embeddings
  const policyText = extractTextFromPolicy(
    policy as Parameters<typeof extractTextFromPolicy>[0],
  );

  if (!policyText || policyText.trim().length === 0) {
    return { status: 'skipped', lastEmbeddingId: null };
  }

  const chunkItems = createChunkItems(
    policyText,
    policy.id,
    'policy',
    organizationId,
    policyUpdatedAt,
    'policy',
    { policyName: policy.name },
  );

  if (chunkItems.length === 0) {
    return { status: 'skipped', lastEmbeddingId: null };
  }

  await upsertChunks(chunkItems);

  // Return the last chunk's ID for verification
  const lastEmbeddingId = chunkItems[chunkItems.length - 1]?.id ?? null;
  const status = existingEmbeddings.length === 0 ? 'created' : 'updated';

  return { status, lastEmbeddingId };
}

/**
 * Sync all policies for an organization
 */
export async function syncPolicies(
  organizationId: string,
  existingEmbeddingsMap: Map<string, ExistingEmbedding[]>,
): Promise<SyncStats> {
  const policies = await fetchPolicies(organizationId);

  logger.info('Found policies to sync', {
    organizationId,
    count: policies.length,
  });

  const stats = initSyncStats(policies.length);

  // Process policies in parallel batches
  for (let i = 0; i < policies.length; i += POLICY_BATCH_SIZE) {
    const batch = policies.slice(i, i + POLICY_BATCH_SIZE);

    await Promise.all(
      batch.map(async (policy) => {
        try {
          const policyEmbeddings = existingEmbeddingsMap.get(policy.id) || [];
          const result = await syncSinglePolicy(
            policy,
            policyEmbeddings,
            organizationId,
          );

          if (result.status === 'created') stats.created++;
          else if (result.status === 'updated') stats.updated++;
          else stats.skipped++;

          // Track the last upserted embedding ID
          if (result.lastEmbeddingId) {
            stats.lastUpsertedEmbeddingId = result.lastEmbeddingId;
          }
        } catch (error) {
          logger.error('Failed to sync policy', {
            policyId: policy.id,
            error: error instanceof Error ? error.message : 'Unknown error',
          });
          stats.failed++;
        }
      }),
    );
  }

  logger.info('Policies sync completed', {
    organizationId,
    ...stats,
  });

  return stats;
}
