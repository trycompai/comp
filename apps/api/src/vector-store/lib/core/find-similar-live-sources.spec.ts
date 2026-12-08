jest.mock('./client', () => ({
  vectorIndex: { query: jest.fn() },
}));
jest.mock('./generate-embedding', () => ({
  generateEmbedding: jest.fn(),
  batchGenerateEmbeddings: jest.fn(),
}));

type Row = { id: string } & Record<string, unknown>;
type Where = Record<string, unknown>;
// In-memory tables: findMany honours `in` and equality.
const tables: Record<string, Row[]> = {};
const matches = (row: Row, where: Where): boolean =>
  Object.entries(where).every(([key, value]) => {
    if (value && typeof value === 'object' && 'in' in value) {
      return (value.in as unknown[]).includes(row[key]);
    }
    return row[key] === value;
  });
const fakeFindMany =
  (table: string) =>
  ({ where }: { where: Where }) =>
    Promise.resolve(
      (tables[table] ?? [])
        .filter((row) => matches(row, where))
        .map(({ id }) => ({ id })),
    );
jest.mock('@db', () => ({
  db: {
    policy: { findMany: fakeFindMany('policy') },
    context: { findMany: fakeFindMany('context') },
    knowledgeBaseDocument: { findMany: fakeFindMany('knowledgeBaseDocument') },
    securityQuestionnaireManualAnswer: {
      findMany: fakeFindMany('securityQuestionnaireManualAnswer'),
    },
  },
}));

import { vectorIndex } from './client';
import {
  generateEmbedding,
  batchGenerateEmbeddings,
} from './generate-embedding';
import { findSimilarContent, findSimilarContentBatch } from './find-similar';

const ORG = 'org_68d3f2f01a2b3c4d5e6f7a8b';
const OTHER_ORG = 'org_99d3f2f01a2b3c4d5e6f7a8b';
const mockQuery = vectorIndex!.query as jest.Mock;

const livePolicy = (id: string) => ({
  id,
  organizationId: ORG,
  status: 'published',
  isArchived: false,
  archivedAt: null,
});

const chunk = (
  id: string,
  score: number,
  sourceType: string,
  sourceId: string,
) => ({
  id,
  score,
  metadata: { content: id, sourceType, sourceId, organizationId: ORG },
});

beforeEach(() => {
  jest.clearAllMocks();
  (generateEmbedding as jest.Mock).mockResolvedValue([0.1, 0.2, 0.3]);
  (batchGenerateEmbeddings as jest.Mock).mockResolvedValue([
    [0.1, 0.2, 0.3],
    [0.3, 0.2, 0.1],
  ]);
  tables.policy = [
    livePolicy('pol_live'),
    { ...livePolicy('pol_archived'), isArchived: true, archivedAt: new Date() },
    { ...livePolicy('pol_draft'), status: 'draft' },
  ];
  tables.context = [{ id: 'ctx_live', organizationId: ORG }];
  tables.knowledgeBaseDocument = [
    { id: 'kbd_live', organizationId: ORG },
    { id: 'kbd_other_org', organizationId: OTHER_ORG },
  ];
  tables.securityQuestionnaireManualAnswer = [
    { id: 'man_live', organizationId: ORG },
  ];
});

describe('removed sources are never retrieved', () => {
  // Highest-scoring chunks belong to removed sources; live chunks rank below.
  const results = [
    chunk('deleted_kb', 0.95, 'knowledge_base_document', 'kbd_deleted'),
    chunk('deleted_ctx', 0.94, 'context', 'ctx_deleted'),
    chunk('archived_pol', 0.93, 'policy', 'pol_archived'),
    chunk('draft_pol', 0.92, 'policy', 'pol_draft'),
    chunk('other_org_kb', 0.91, 'knowledge_base_document', 'kbd_other_org'),
    chunk('deleted_manual', 0.9, 'manual_answer', 'man_deleted'),
    chunk('task_vector', 0.89, 'task', 'tsk_1'),
    // Malformed: no sourceType, but a live policy's id
    { id: 'untyped', score: 0.88, metadata: { sourceId: 'pol_live' } },
    chunk('live_kb', 0.6, 'knowledge_base_document', 'kbd_live'),
    chunk('live_ctx', 0.5, 'context', 'ctx_live'),
    chunk('live_pol', 0.4, 'policy', 'pol_live'),
    chunk('live_manual', 0.3, 'manual_answer', 'man_live'),
  ];
  const expectedIds = ['live_kb', 'live_ctx', 'live_pol', 'live_manual'];

  beforeEach(() => mockQuery.mockResolvedValue(results));

  it('findSimilarContent drops stale chunks before applying the result cap', async () => {
    const found = await findSimilarContent('q', ORG);
    expect(found.map((r) => r.id)).toEqual(expectedIds);
  });

  it('findSimilarContentBatch drops stale chunks for every question', async () => {
    const found = await findSimilarContentBatch(['q1', 'q2'], ORG);
    expect(found.map((perQuestion) => perQuestion.map((r) => r.id))).toEqual([
      expectedIds,
      expectedIds,
    ]);
  });
});

describe('live content ranked below a full window of stale chunks', () => {
  const staleWindow = Array.from({ length: 100 }, (_, i) =>
    chunk(
      `knowledge_base_document_kbd_deleted_chunk${i}`,
      0.9 - i * 0.001,
      'knowledge_base_document',
      'kbd_deleted',
    ),
  );
  const liveChunk = chunk('policy_pol_live_chunk0', 0.5, 'policy', 'pol_live');

  beforeEach(() => {
    // The index honours `sourceId NOT IN (...)`: the stale document drops out.
    mockQuery.mockImplementation(({ filter }: { filter: string }) =>
      Promise.resolve(
        filter.includes('NOT IN ("kbd_deleted")') ? [liveChunk] : staleWindow,
      ),
    );
  });

  it('findSimilarContent re-queries without the stale source', async () => {
    const found = await findSimilarContent('q', ORG);
    expect(found.map((r) => r.id)).toEqual(['policy_pol_live_chunk0']);
  });

  it('findSimilarContentBatch re-queries without the stale source', async () => {
    (batchGenerateEmbeddings as jest.Mock).mockResolvedValue([[0.1]]);
    const [found] = await findSimilarContentBatch(['q'], ORG);
    expect(found.map((r) => r.id)).toEqual(['policy_pol_live_chunk0']);
  });
});
