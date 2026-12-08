// Fake invitation table for cancel-removed-member-invitations.spec.ts. The
// `-fixtures-spec.ts` suffix keeps it out of the build (tsconfig.build.json
// excludes `**/*spec.ts`) without jest running it as a suite (testRegex wants
// `.spec.ts`).

export interface InvitationRow {
  id: string;
  organizationId: string;
  email: string;
  inviterId: string | null;
  status: string;
  createdAt: Date;
}

type Condition = Record<string, unknown>;

const escapeRegExp = (text: string) =>
  text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Postgres ILIKE: `%` is any run, `_` any one character, `\` escapes the next
 * one. Prisma sends an insensitive `equals` as ILIKE without escaping, so the
 * fake treats the value as a pattern too.
 */
const ilikeToRegExp = (pattern: string): RegExp => {
  let source = '';
  for (let i = 0; i < pattern.length; i++) {
    const char = pattern[i];
    if (char === '\\' && i + 1 < pattern.length) {
      source += escapeRegExp(pattern[++i]);
    } else if (char === '%') {
      source += '.*';
    } else if (char === '_') {
      source += '.';
    } else {
      source += escapeRegExp(char);
    }
  }
  return new RegExp(`^${source}$`, 'is');
};

/** Only the operators the helpers use; anything else throws. */
const matchesField = ({
  value,
  condition,
}: {
  value: unknown;
  condition: unknown;
}): boolean => {
  if (condition === undefined) return true;
  if (condition === null || typeof condition !== 'object') {
    return value === condition;
  }
  const { equals, mode, in: oneOf, not, lt, ...rest } = condition as Condition;
  if (Object.keys(rest).length > 0) {
    throw new Error(`Fake db cannot evaluate ${JSON.stringify(condition)}`);
  }
  if (Array.isArray(oneOf)) return oneOf.includes(value);
  if (lt instanceof Date) {
    return value instanceof Date && value.getTime() < lt.getTime();
  }
  if (typeof not === 'string') return value !== not;
  if (typeof equals !== 'string') {
    throw new Error(`Fake db cannot evaluate ${JSON.stringify(condition)}`);
  }
  if (mode === 'insensitive') {
    return typeof value === 'string' && ilikeToRegExp(equals).test(value);
  }
  return value === equals;
};

const matchesWhere = ({
  row,
  where,
}: {
  row: InvitationRow;
  where: Condition;
}): boolean =>
  Object.entries(where).every(([field, condition]) => {
    if (field === 'OR') {
      return (condition as Condition[]).some((clause) =>
        matchesWhere({ row, where: clause }),
      );
    }
    return matchesField({
      value: row[field as keyof InvitationRow],
      condition,
    });
  });

/** Reads and writes over `rows` that apply the query's own filter. */
export const invitationTable = (rows: InvitationRow[]) => ({
  findMany: ({ where, select }: { where: Condition; select: Condition }) =>
    Promise.resolve(
      rows
        .filter((row) => matchesWhere({ row, where }))
        .map((row) =>
          Object.fromEntries(
            Object.keys(select).map((key) => [
              key,
              row[key as keyof InvitationRow],
            ]),
          ),
        ),
    ),
  updateMany: ({
    where,
    data,
  }: {
    where: Condition;
    data: Partial<InvitationRow>;
  }) => {
    const matched = rows.filter((row) => matchesWhere({ row, where }));
    for (const row of matched) Object.assign(row, data);
    return Promise.resolve({ count: matched.length });
  },
});

export const invitationRow = (
  fields: Partial<InvitationRow> & Pick<InvitationRow, 'id' | 'email'>,
): InvitationRow => ({
  organizationId: 'org_1',
  inviterId: 'usr_admin',
  status: 'pending',
  createdAt: new Date('2026-01-01T00:00:00Z'),
  ...fields,
});
