/**
 * Emulates Prisma's `member.findFirst` over ONE stored membership row: the row
 * comes back only when every field in `where` matches it. A test built on this
 * proves a membership check refuses an Inactive (`isActive: false`) or
 * offboarded (`deactivated: true`) member; asserting the `where` shape alone
 * would not catch a check that simply forgets a flag.
 *
 * Supports plain equality and `{ contains }`. Any other operator or field
 * throws, so a test can never pass by silently skipping a condition.
 */
export interface StoredMembership {
  id: string;
  userId: string;
  organizationId: string;
  role: string;
  deactivated: boolean;
  isActive: boolean;
}

type Where = Record<string, unknown>;

function fieldMatches({ actual, expected }: { actual: unknown; expected: unknown }): boolean {
  if (expected === null || typeof expected !== 'object') {
    return actual === expected;
  }
  const operators = Object.keys(expected);
  if (operators.length === 1 && 'contains' in expected) {
    return typeof actual === 'string' && actual.includes(String(expected.contains));
  }
  throw new Error(`stored-membership mock: unsupported filter ${JSON.stringify(expected)}`);
}

function isMembershipField(key: string): key is keyof StoredMembership {
  return ['id', 'userId', 'organizationId', 'role', 'deactivated', 'isActive'].includes(key);
}

export function matchesMembership({ row, where }: { row: StoredMembership; where: Where }) {
  return Object.entries(where).every(([key, expected]) => {
    if (!isMembershipField(key)) {
      throw new Error(`stored-membership mock: unsupported field "${key}"`);
    }
    return fieldMatches({ actual: row[key], expected });
  });
}

export function findFirstOverMembership<T extends StoredMembership>(row: T) {
  return async ({ where }: { where: Where }): Promise<T | null> =>
    matchesMembership({ row, where }) ? row : null;
}

export function storedMembership(overrides: Partial<StoredMembership> = {}): StoredMembership {
  return {
    id: 'mem_1',
    userId: 'usr_1',
    organizationId: 'org_1',
    role: 'admin',
    deactivated: false,
    isActive: true,
    ...overrides,
  };
}

/** The People Status dropdown's Inactive: `isActive` false, `deactivated` untouched. */
export const INACTIVE = { deactivated: false, isActive: false } as const;

/** Offboarded (removed): both flags set. */
export const OFFBOARDED = { deactivated: true, isActive: false } as const;
