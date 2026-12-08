type Vector = { id: string; metadata: Record<string, string> };

// In-memory Upstash index shared by several organizations. `range` pages by
// id prefix and `delete` accepts ids or the filters this module builds.
const store = new Map<string, Vector>();
const fakeIndex = {
  range: jest.fn(
    async ({
      cursor,
      limit,
      prefix,
    }: {
      cursor: string | number;
      limit: number;
      prefix: string;
    }) => {
      const ids = [...store.keys()].filter((id) => id.startsWith(prefix)).sort();
      const start = Number(cursor);
      const vectors = ids.slice(start, start + limit).map((id) => store.get(id));
      const next = start + limit;
      return { vectors, nextCursor: next < ids.length ? String(next) : '' };
    },
  ),
  delete: jest.fn(async (args: string[] | { filter: string }) => {
    const ids = Array.isArray(args) ? args : [];
    let deleted = 0;
    for (const id of ids) if (store.delete(id)) deleted++;
    return { deleted };
  }),
};
jest.mock('./client', () => ({ vectorIndex: fakeIndex }));

import {
  deleteOrganizationEmbeddings,
  deleteOrphanedOrganizationEmbeddings,
  deleteSourceEmbeddings,
} from './delete-embeddings';

const ORG = 'org_68d3f2f01a2b3c4d5e6f7a8b';
const OTHER_ORG = 'org_99d3f2f01a2b3c4d5e6f7a8b';

function addChunks({
  organizationId,
  sourceType,
  sourceId,
  count,
}: {
  organizationId: string;
  sourceType: string;
  sourceId: string;
  count: number;
}) {
  for (let i = 0; i < count; i++) {
    const id = `${sourceType}_${sourceId}_chunk${i}`;
    store.set(id, { id, metadata: { organizationId, sourceType, sourceId } });
  }
}

const remainingFor = (sourceId: string) =>
  [...store.values()].filter((v) => v.metadata.sourceId === sourceId);

beforeEach(() => {
  jest.clearAllMocks();
  store.clear();
  // >100 vectors per org across several orgs and sources
  for (const org of [ORG, OTHER_ORG, 'org_77d3f2f01a2b3c4d5e6f7a8b']) {
    const suffix = org.slice(4, 8);
    addChunks({ organizationId: org, sourceType: 'policy', sourceId: `pol_${suffix}`, count: 150 });
    addChunks({ organizationId: org, sourceType: 'context', sourceId: `ctx_${suffix}`, count: 120 });
  }
});

describe('deleteSourceEmbeddings', () => {
  it('removes every chunk of a large document, across range pages, and nothing else', async () => {
    addChunks({ organizationId: ORG, sourceType: 'knowledge_base_document', sourceId: 'kbd_abc', count: 2500 });
    // Same prefix without the `_chunk` boundary must survive
    addChunks({ organizationId: ORG, sourceType: 'knowledge_base_document', sourceId: 'kbd_abcd', count: 3 });
    const before = store.size;

    const deleted = await deleteSourceEmbeddings({
      organizationId: ORG,
      sourceType: 'knowledge_base_document',
      sourceId: 'kbd_abc',
    });

    expect(deleted).toBe(2500);
    expect(remainingFor('kbd_abc')).toHaveLength(0);
    expect(remainingFor('kbd_abcd')).toHaveLength(3);
    expect(store.size).toBe(before - 2500);
    expect(fakeIndex.range.mock.calls.length).toBeGreaterThan(1);
  });

  it('never deletes chunks whose metadata belongs to another organization', async () => {
    addChunks({ organizationId: OTHER_ORG, sourceType: 'context', sourceId: 'ctx_shared', count: 110 });

    const deleted = await deleteSourceEmbeddings({
      organizationId: ORG,
      sourceType: 'context',
      sourceId: 'ctx_shared',
    });

    expect(deleted).toBe(0);
    expect(remainingFor('ctx_shared')).toHaveLength(110);
  });

  it('removes all chunks of an archived policy and of a deleted context entry', async () => {
    await deleteSourceEmbeddings({ organizationId: ORG, sourceType: 'policy', sourceId: 'pol_68d3' });
    await deleteSourceEmbeddings({ organizationId: ORG, sourceType: 'context', sourceId: 'ctx_68d3' });

    expect(remainingFor('pol_68d3')).toHaveLength(0);
    expect(remainingFor('ctx_68d3')).toHaveLength(0);
    expect(remainingFor('pol_99d3')).toHaveLength(150);
  });

  it('propagates vector store failures instead of reporting success', async () => {
    fakeIndex.range.mockRejectedValueOnce(new Error('upstash down'));
    await expect(
      deleteSourceEmbeddings({ organizationId: ORG, sourceType: 'policy', sourceId: 'pol_68d3' }),
    ).rejects.toThrow('upstash down');
  });
});

describe('deleteOrphanedOrganizationEmbeddings', () => {
  it('sweeps non-live chunked sources of the org with one metadata filter', async () => {
    await deleteOrphanedOrganizationEmbeddings({
      organizationId: ORG,
      liveSourceIds: {
        policy: ['pol_1', 'pol_2'],
        context: [],
        knowledge_base_document: ['kbd_1'],
      },
    });

    expect(fakeIndex.delete).toHaveBeenCalledWith({
      filter:
        `organizationId = "${ORG}"` +
        ' AND sourceType IN ("policy", "context", "knowledge_base_document")' +
        ' AND (sourceType != "policy" OR sourceId NOT IN ("pol_1", "pol_2"))' +
        ' AND (sourceType != "knowledge_base_document" OR sourceId NOT IN ("kbd_1"))',
    });
  });

  it('rejects source ids that could alter the filter', async () => {
    await expect(
      deleteOrphanedOrganizationEmbeddings({
        organizationId: ORG,
        liveSourceIds: { policy: ['x") OR ("1'], context: [], knowledge_base_document: [] },
      }),
    ).rejects.toThrow('Invalid source id for vector filter');
    expect(fakeIndex.delete).not.toHaveBeenCalled();
  });
});

describe('deleteOrganizationEmbeddings', () => {
  it('deletes by organization metadata filter, not similarity search', async () => {
    await deleteOrganizationEmbeddings(ORG);
    expect(fakeIndex.delete).toHaveBeenCalledWith({
      filter: `organizationId = "${ORG}"`,
    });
  });
});
