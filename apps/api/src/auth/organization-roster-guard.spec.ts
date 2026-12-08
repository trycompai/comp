// better-auth ships ESM that Jest can't parse; stub only its plumbing so the
// real @trycompai/auth role definitions load.
jest.mock('better-auth', () => ({ betterAuth: jest.fn() }));
jest.mock('better-auth/adapters/prisma', () => ({ prismaAdapter: jest.fn() }));
jest.mock('better-auth/plugins', () => ({}));
jest.mock('better-auth/plugins/access', () => ({
  createAccessControl: () => ({
    newRole: (statements: Record<string, readonly string[]>) => ({
      statements,
    }),
  }),
}));
jest.mock('better-auth/plugins/organization/access', () => ({
  defaultStatements: {},
  ownerAc: { statements: {} },
  adminAc: { statements: {} },
}));

const ROLES: Record<string, string> = {};
const CUSTOM_ROLES = [
  { name: 'People Viewer', permissions: { member: ['read'], app: ['read'] } },
  { name: 'Policy Editor', permissions: { policy: ['update'], app: ['read'] } },
];
const SLUGS: Record<string, string> = { 'other-slug': 'org_other' };

jest.mock('@db', () => ({
  db: {
    member: {
      findMany: jest.fn(
        async ({
          where,
        }: {
          where: { userId: string; organizationId: { in: string[] } };
        }) =>
          where.organizationId.in
            .filter((organizationId) => ROLES[organizationId] !== undefined)
            .map((organizationId) => ({
              organizationId,
              role: ROLES[organizationId],
            })),
      ),
    },
    organizationRole: {
      findMany: jest.fn(
        async ({ where }: { where: { name: { in: string[] } } }) =>
          CUSTOM_ROLES.filter((role) => where.name.in.includes(role.name)),
      ),
    },
    organization: {
      findFirst: jest.fn(async ({ where }: { where: { slug: string } }) =>
        SLUGS[where.slug] ? { id: SLUGS[where.slug] } : null,
      ),
    },
  },
}));

jest.mock('better-auth/api', () => ({
  APIError: class APIError extends Error {
    constructor(
      readonly status: string,
      readonly body: Record<string, unknown>,
    ) {
      super(status);
    }
  },
  getSessionFromCtx: jest.fn(),
}));

import { Logger } from '@nestjs/common';
import {
  assertMemberReadForRosterRoute,
  redactRosterFromFullOrganization,
} from './organization-roster-guard';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { getSessionFromCtx } = require('better-auth/api') as {
  getSessionFromCtx: jest.Mock;
};

type Ctx = Parameters<typeof assertMemberReadForRosterRoute>[0];

const USER = 'usr_me';
const ORG = 'org_active';
const OTHER_ORG = 'org_other';

function context(
  path: string,
  { query, returned }: { query?: unknown; returned?: unknown } = {},
): Ctx {
  return {
    path,
    query,
    body: undefined,
    context: { returned },
  } as unknown as Ctx;
}

async function outcome(ctx: Ctx): Promise<string> {
  try {
    await assertMemberReadForRosterRoute(ctx);
    return 'allowed';
  } catch (error) {
    return (error as { status: string }).status;
  }
}

const ROSTER_ROUTES = [
  '/organization/list-members',
  '/organization/list-invitations',
];

function resetRoles() {
  for (const key of Object.keys(ROLES)) delete ROLES[key];
}

describe('assertMemberReadForRosterRoute', () => {
  beforeEach(() => {
    resetRoles();
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    getSessionFromCtx.mockResolvedValue({
      user: { id: USER },
      session: { activeOrganizationId: ORG },
    });
  });

  it.each([
    ['employee'],
    ['contractor'],
    ['Policy Editor'],
    ['employee,contractor'],
  ])('refuses %s on the roster routes', async (role) => {
    ROLES[ORG] = role;
    for (const path of ROSTER_ROUTES) {
      await expect(outcome(context(path))).resolves.toBe('FORBIDDEN');
    }
  });

  it.each([
    ['owner'],
    ['admin'],
    ['auditor'],
    ['People Viewer'],
    ['employee,auditor'],
  ])('lets %s read the roster routes', async (role) => {
    ROLES[ORG] = role;
    for (const path of ROSTER_ROUTES) {
      await expect(outcome(context(path))).resolves.toBe('allowed');
    }
  });

  it('refuses when the caller has no active membership in the org', async () => {
    await expect(
      outcome(context('/organization/list-members')),
    ).resolves.toBe('FORBIDDEN');
  });

  it('checks an explicitly named organization, not only the active one', async () => {
    ROLES[ORG] = 'admin';
    ROLES[OTHER_ORG] = 'employee';

    await expect(
      outcome(
        context('/organization/list-members', {
          query: { organizationId: OTHER_ORG },
        }),
      ),
    ).resolves.toBe('FORBIDDEN');
    await expect(
      outcome(
        context('/organization/list-members', {
          query: { organizationSlug: 'other-slug' },
        }),
      ),
    ).resolves.toBe('FORBIDDEN');
  });

  it('checks only the named organization when one is given, like better-auth', async () => {
    ROLES[ORG] = 'employee';
    ROLES[OTHER_ORG] = 'admin';

    for (const path of ROSTER_ROUTES) {
      await expect(
        outcome(context(path, { query: { organizationId: OTHER_ORG } })),
      ).resolves.toBe('allowed');
    }
    await expect(
      outcome(
        context('/organization/list-members', {
          query: { organizationSlug: 'other-slug' },
        }),
      ),
    ).resolves.toBe('allowed');
  });

  it('checks the slug over the id on list-members, and ignores a slug on list-invitations', async () => {
    ROLES[ORG] = 'admin';
    ROLES[OTHER_ORG] = 'employee';

    await expect(
      outcome(
        context('/organization/list-members', {
          query: { organizationId: ORG, organizationSlug: 'other-slug' },
        }),
      ),
    ).resolves.toBe('FORBIDDEN');
    await expect(
      outcome(
        context('/organization/list-invitations', {
          query: { organizationId: OTHER_ORG, organizationSlug: 'acme' },
        }),
      ),
    ).resolves.toBe('FORBIDDEN');
  });

  it('refuses a member without member:read asking for another user’s role', async () => {
    ROLES[ORG] = 'employee';
    const path = '/organization/get-active-member-role';

    await expect(outcome(context(path))).resolves.toBe('allowed');
    await expect(
      outcome(context(path, { query: { userId: USER } })),
    ).resolves.toBe('allowed');
    await expect(
      outcome(context(path, { query: { userId: 'usr_owner' } })),
    ).resolves.toBe('FORBIDDEN');

    ROLES[ORG] = 'admin';
    await expect(
      outcome(context(path, { query: { userId: 'usr_owner' } })),
    ).resolves.toBe('allowed');
  });

  it('leaves the caller’s own routes alone', async () => {
    ROLES[ORG] = 'employee';
    await expect(
      outcome(context('/organization/get-active-member')),
    ).resolves.toBe('allowed');
  });

  it('refuses unauthenticated callers', async () => {
    getSessionFromCtx.mockResolvedValue(null);
    await expect(
      outcome(context('/organization/list-members')),
    ).resolves.toBe('UNAUTHORIZED');
  });
});

describe('redactRosterFromFullOrganization', () => {
  const FULL = {
    id: ORG,
    name: 'Acme',
    slug: 'acme',
    members: [
      { id: 'mem_me', userId: USER, role: 'employee' },
      { id: 'mem_owner', userId: 'usr_owner', role: 'owner' },
    ],
    invitations: [{ id: 'inv_1', email: 'new@acme.test', role: 'admin' }],
  };

  beforeEach(() => {
    resetRoles();
    getSessionFromCtx.mockResolvedValue({ user: { id: USER } });
  });

  it('keeps only the caller’s own row and no invitations without member:read', async () => {
    ROLES[ORG] = 'employee';

    await expect(
      redactRosterFromFullOrganization(
        context('/organization/get-full-organization', { returned: FULL }),
      ),
    ).resolves.toEqual({
      id: ORG,
      name: 'Acme',
      slug: 'acme',
      members: [{ id: 'mem_me', userId: USER, role: 'employee' }],
      invitations: [],
    });
  });

  it('leaves the response alone for members who can read the roster', async () => {
    ROLES[ORG] = 'People Viewer';

    await expect(
      redactRosterFromFullOrganization(
        context('/organization/get-full-organization', { returned: FULL }),
      ),
    ).resolves.toBeNull();
  });

  it('ignores other routes', async () => {
    await expect(
      redactRosterFromFullOrganization(
        context('/organization/list', { returned: [] }),
      ),
    ).resolves.toBeNull();
  });
});
