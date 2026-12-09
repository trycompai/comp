import type { Prisma } from '@db';

/**
 * Prisma compiles `{ equals, mode: 'insensitive' }` to ILIKE on PostgreSQL,
 * where `%` and `_` are wildcards and `\` is the escape character.
 */
export function escapeLikePattern(value: string): string {
  return value.replace(/[\\%_]/g, (char) => `\\${char}`);
}

export function emailEqualsInsensitive(email: string): Prisma.StringFilter {
  return { equals: escapeLikePattern(email), mode: 'insensitive' };
}
