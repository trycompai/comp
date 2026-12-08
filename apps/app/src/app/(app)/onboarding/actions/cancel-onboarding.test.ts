import { beforeEach, describe, expect, it, vi } from 'vitest';

type ActionHandler = (args: {
  parsedInput: { organizationId: string };
  ctx: Record<string, unknown>;
}) => Promise<unknown>;

const mocks = vi.hoisted(() => ({
  memberFindFirst: vi.fn(),
  organizationDelete: vi.fn(),
  getSession: vi.fn(),
  setActiveOrganization: vi.fn(),
}));

vi.mock('@/actions/safe-action', () => {
  const builder = {
    inputSchema: () => builder,
    metadata: () => builder,
    action: (handler: ActionHandler) => handler,
  };
  return { authActionClientWithoutOrg: builder };
});

vi.mock('@db/server', () => ({
  db: {
    member: { findFirst: mocks.memberFindFirst },
    organization: { delete: mocks.organizationDelete },
  },
}));

vi.mock('@/utils/auth', () => ({
  auth: {
    api: { getSession: mocks.getSession, setActiveOrganization: mocks.setActiveOrganization },
  },
}));

vi.mock('next/headers', () => ({ headers: async () => new Headers() }));

import { cancelOnboarding } from './cancel-onboarding';

const ORG = 'org_new';
const FALLBACK = 'org_old';
const run = () =>
  (cancelOnboarding as unknown as ActionHandler)({
    parsedInput: { organizationId: ORG },
    ctx: {},
  });

// The stored row is returned for the owner lookup whenever its role passes the
// query's role filter, so the action's own check is what is under test.
function storeMember(role: string) {
  mocks.memberFindFirst.mockImplementation(
    async ({ where }: { where: { organizationId: unknown; role?: { contains: string } } }) => {
      if (typeof where.organizationId !== 'string') return { organizationId: FALLBACK };
      if (where.role && !role.includes(where.role.contains)) return null;
      return { role, organization: { onboardingCompleted: false } };
    },
  );
}

describe('cancelOnboarding', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getSession.mockResolvedValue({ user: { id: 'usr_1' } });
  });

  it.each(['owner', 'Data owner,owner', 'admin, owner'])(
    'lets a member whose roles are %j delete the organization',
    async (role) => {
      storeMember(role);

      await expect(run()).resolves.toEqual({ success: true, fallbackOrgId: FALLBACK });
      expect(mocks.organizationDelete).toHaveBeenCalledWith({ where: { id: ORG } });
    },
  );

  // A substring match let custom roles named "... owner" pass as the owner.
  it.each(['Data owner', 'Policy owner,admin', 'owners'])(
    'refuses a member whose roles are %j and deletes nothing',
    async (role) => {
      storeMember(role);

      await expect(run()).resolves.toEqual({
        success: false,
        error: 'Only the owner can cancel onboarding.',
      });
      expect(mocks.setActiveOrganization).not.toHaveBeenCalled();
      expect(mocks.organizationDelete).not.toHaveBeenCalled();
    },
  );
});
