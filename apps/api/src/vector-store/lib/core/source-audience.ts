/**
 * Who the answer is for. `external` answers leave the organization (trust-access
 * token holders), so they may only draw from content the organization authored
 * for outsiders: published policies and its own questionnaire manual answers.
 * Context Hub entries, knowledge-base documents and other uploads stay internal.
 */
export type RetrievalAudience = 'internal' | 'external';

export const EXTERNAL_SOURCE_TYPES = ['policy', 'manual_answer'] as const;

export interface RetrievalOptions {
  audience?: RetrievalAudience;
}

/** Extra Upstash filter clause for the audience, empty for internal callers. */
export function audienceFilter(audience: RetrievalAudience = 'internal'): string {
  if (audience === 'internal') return '';
  const types = EXTERNAL_SOURCE_TYPES.map((type) => `"${type}"`).join(', ');
  return ` AND sourceType IN (${types})`;
}

/** Defensive post-filter in case the index ignores or mis-applies the filter. */
export function isAllowedForAudience({
  sourceType,
  audience = 'internal',
}: {
  sourceType: string;
  audience?: RetrievalAudience;
}): boolean {
  if (audience === 'internal') return true;
  return (EXTERNAL_SOURCE_TYPES as readonly string[]).includes(sourceType);
}
