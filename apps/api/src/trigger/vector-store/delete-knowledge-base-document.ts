import { logger, tags, task } from '@trigger.dev/sdk';
import { deleteSourceEmbeddings } from '@/vector-store/lib/core/delete-embeddings';

/**
 * Task to delete all embeddings for a Knowledge Base document from vector database.
 * Failures throw so the task is retried and the run is reported as failed.
 */
export const deleteKnowledgeBaseDocumentTask = task({
  id: 'delete-knowledge-base-document-from-vector',
  retry: {
    maxAttempts: 3,
  },
  run: async (payload: { documentId: string; organizationId: string }) => {
    await tags.add([`org:${payload.organizationId}`]);

    const deletedCount = await deleteSourceEmbeddings({
      organizationId: payload.organizationId,
      sourceType: 'knowledge_base_document',
      sourceId: payload.documentId,
    });

    logger.info('Deleted Knowledge Base document embeddings from vector DB', {
      documentId: payload.documentId,
      organizationId: payload.organizationId,
      deletedCount,
    });

    return {
      success: true,
      documentId: payload.documentId,
      deletedCount,
    };
  },
});
