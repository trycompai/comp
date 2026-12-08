import { db, type Prisma } from '@db';

/**
 * Policies whose content may be embedded and used to answer questions: the
 * same set the organization sync embeds (published and not archived).
 */
export const LIVE_POLICY_WHERE = {
  status: 'published',
  isArchived: false,
  archivedAt: null,
} satisfies Prisma.PolicyWhereInput;

interface SourceRef {
  sourceType: string;
  sourceId: string;
}

const sourceKey = ({ sourceType, sourceId }: SourceRef) =>
  `${sourceType}:${sourceId}`;

/**
 * Drops chunks whose source is no longer live for the organization: deleted KB
 * documents, context entries and manual answers, archived or unpublished
 * policies, sources of other organizations and unknown source types.
 * Embedding cleanup is asynchronous, so the index can still hold chunks of
 * removed content; they must never reach an answer prompt or its sources list.
 */
export async function filterLiveSources<T extends SourceRef>({
  organizationId,
  results,
}: {
  organizationId: string;
  results: T[];
}): Promise<T[]> {
  if (results.length === 0) return [];

  const idsOf = (sourceType: string) => [
    ...new Set(
      results
        .filter((r) => r.sourceType === sourceType && r.sourceId)
        .map((r) => r.sourceId),
    ),
  ];
  const where = (sourceType: string) => ({
    id: { in: idsOf(sourceType) },
    organizationId,
  });
  const select = { id: true } as const;

  const [policies, contexts, kbDocuments, manualAnswers] = await Promise.all([
    db.policy.findMany({
      where: { ...where('policy'), ...LIVE_POLICY_WHERE },
      select,
    }),
    db.context.findMany({ where: where('context'), select }),
    db.knowledgeBaseDocument.findMany({
      where: where('knowledge_base_document'),
      select,
    }),
    db.securityQuestionnaireManualAnswer.findMany({
      where: where('manual_answer'),
      select,
    }),
  ]);

  const live = new Set([
    ...policies.map(({ id }) => sourceKey({ sourceType: 'policy', sourceId: id })),
    ...contexts.map(({ id }) =>
      sourceKey({ sourceType: 'context', sourceId: id }),
    ),
    ...kbDocuments.map(({ id }) =>
      sourceKey({ sourceType: 'knowledge_base_document', sourceId: id }),
    ),
    ...manualAnswers.map(({ id }) =>
      sourceKey({ sourceType: 'manual_answer', sourceId: id }),
    ),
  ]);

  return results.filter((r) => live.has(sourceKey(r)));
}
