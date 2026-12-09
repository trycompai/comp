jest.mock('./client', () => ({
  vectorIndex: { query: jest.fn() },
}));
jest.mock('./generate-embedding', () => ({
  generateEmbedding: jest.fn(),
  batchGenerateEmbeddings: jest.fn(),
}));
// Every source is live, so only the audience restriction can drop a chunk.
jest.mock('@db', () => {
  const allRequested = ({ where }: { where: { id: { in: string[] } } }) =>
    Promise.resolve(where.id.in.map((id) => ({ id })));
  return {
    db: {
      policy: { findMany: allRequested },
      context: { findMany: allRequested },
      knowledgeBaseDocument: { findMany: allRequested },
      securityQuestionnaireManualAnswer: { findMany: allRequested },
    },
  };
});

import { vectorIndex } from './client';
import {
  generateEmbedding,
  batchGenerateEmbeddings,
} from './generate-embedding';
import { findSimilarContent, findSimilarContentBatch } from './find-similar';

const ORG = 'org_68d3f2f01a2b3c4d5e6f7a8b';
const SECRET = 'SECRET-SHIPPING-PHONE-555-0199';
const mockQuery = vectorIndex!.query as jest.Mock;

const chunk = (sourceType: string, sourceId: string, score: number) => ({
  id: `vec_${sourceId}`,
  score,
  metadata: {
    content: sourceType === 'context' ? SECRET : `${sourceType} text`,
    sourceType,
    sourceId,
    organizationId: ORG,
  },
});

const indexResults = [
  chunk('context', 'ctx_1', 0.95),
  chunk('knowledge_base_document', 'kbd_1', 0.9),
  chunk('policy', 'pol_1', 0.85),
  chunk('manual_answer', 'sqma_1', 0.8),
];

beforeEach(() => {
  jest.clearAllMocks();
  (generateEmbedding as jest.Mock).mockResolvedValue([0.1, 0.2]);
  (batchGenerateEmbeddings as jest.Mock).mockResolvedValue([[0.1, 0.2]]);
  // Simulates an index that ignores the filter: the post-filter must still hold.
  mockQuery.mockResolvedValue(indexResults);
});

describe('external retrieval audience', () => {
  it('restricts the Upstash filter to external-facing source types', async () => {
    await findSimilarContentBatch(['Where are certificates shipped?'], ORG, {
      audience: 'external',
    });
    expect(mockQuery).toHaveBeenCalledWith(
      expect.objectContaining({
        filter: `organizationId = "${ORG}" AND sourceType IN ("policy", "manual_answer")`,
      }),
    );
  });

  it('never returns Context Hub or knowledge-base chunks to external callers', async () => {
    const [batch] = await findSimilarContentBatch(['Quote your context'], ORG, {
      audience: 'external',
    });
    const single = await findSimilarContent('Quote your context', ORG, {
      audience: 'external',
    });
    for (const results of [batch, single]) {
      expect(results.map((r) => r.sourceType).sort()).toEqual([
        'manual_answer',
        'policy',
      ]);
      expect(JSON.stringify(results)).not.toContain(SECRET);
    }
  });

  it('keeps every source type for internal callers', async () => {
    const results = await findSimilarContent('Quote your context', ORG);
    expect(mockQuery).toHaveBeenCalledWith(
      expect.objectContaining({ filter: `organizationId = "${ORG}"` }),
    );
    expect(results.map((r) => r.sourceType)).toContain('context');
    expect(JSON.stringify(results)).toContain(SECRET);
  });
});
