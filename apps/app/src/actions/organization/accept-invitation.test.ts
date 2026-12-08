import { beforeEach, describe, expect, it, vi } from 'vitest';

type ActionHandler = (args: {
  parsedInput: { inviteCode: string };
  ctx: {
    user: { id: string; email: string; emailVerified: boolean };
    session: { activeOrganizationId: string | null };
  };
}) => Promise<unknown>;

type MemberRow = {
  id: string;
  userId: string;
  organizationId: string;
  role: string;
  deactivated: boolean;
  isActive: boolean;
};

const mocks = vi.hoisted(() => ({
  invitationUpdateMany: vi.fn(),
  invitationFindUniqueOrThrow: vi.fn(),
  memberFindFirst: vi.fn(),
  memberCreate: vi.fn(),
  memberUpdate: vi.fn(),
  organizationRoleFindMany: vi.fn(),
  setActiveOrganization: vi.fn(),
  createTrainingVideoEntries: vi.fn(),
}));

vi.mock('../safe-action', () => {
  const builder = {
    metadata: () => builder,
    inputSchema: () => builder,
    action: (handler: ActionHandler) => handler,
  };
  return { authActionClientWithoutOrg: builder };
});

vi.mock('@db/server', () => {
  const client = {
    invitation: {
      updateMany: mocks.invitationUpdateMany,
      findUniqueOrThrow: mocks.invitationFindUniqueOrThrow,
    },
    member: {
      findFirst: mocks.memberFindFirst,
      create: mocks.memberCreate,
      update: mocks.memberUpdate,
    },
    organizationRole: { findMany: mocks.organizationRoleFindMany },
  };
  return {
    db: {
      ...client,
      $transaction: async (fn: (tx: typeof client) => Promise<unknown>) => fn(client),
    },
  };
});

vi.mock('@/utils/auth', () => ({
  auth: { api: { setActiveOrganization: mocks.setActiveOrganization } },
}));

vi.mock('@/lib/db/employee', () => ({
  createTrainingVideoEntries: mocks.createTrainingVideoEntries,
}));

vi.mock('next/cache', () => ({
  revalidatePath: vi.fn(),
  revalidateTag: vi.fn(),
}));

vi.mock('next/headers', () => ({
  headers: vi.fn(async () => new Headers()),
}));

import { completeInvitation } from './accept-invitation';

const runAction = completeInvitation as unknown as ActionHandler;

const ORG = 'org_1';
const INVITER_ID = 'usr_inviter';

function callWith({ emailVerified = true }: { emailVerified?: boolean } = {}) {
  return runAction({
    parsedInput: { inviteCode: 'inv_1' },
    ctx: {
      user: { id: 'user_1', email: 'user@example.com', emailVerified },
      session: { activeOrganizationId: null },
    },
  });
}

/** Members by userId; lookups match every `where` field exactly. */
function storeMembers(rows: MemberRow[]) {
  mocks.memberFindFirst.mockImplementation(async ({ where }: { where: Record<string, unknown> }) => {
    return (
      rows.find((row) =>
        Object.entries(where).every(([key, value]) => row[key as keyof MemberRow] === value),
      ) ?? null
    );
  });
}

function inviter(overrides: Partial<MemberRow> = {}): MemberRow {
  return {
    id: 'mem_inviter',
    userId: INVITER_ID,
    organizationId: ORG,
    role: 'admin',
    deactivated: false,
    isActive: true,
    ...overrides,
  };
}

function invitation(role: string) {
  mocks.invitationFindUniqueOrThrow.mockResolvedValue({
    organizationId: ORG,
    role,
    inviterId: INVITER_ID,
  });
}

describe('completeInvitation', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.invitationUpdateMany.mockResolvedValue({ count: 1 });
    invitation('employee');
    storeMembers([inviter()]);
    mocks.memberCreate.mockResolvedValue({ id: 'mem_1' });
    mocks.organizationRoleFindMany.mockResolvedValue([]);
  });

  it('requires a verified email address', async () => {
    await expect(callWith({ emailVerified: false })).rejects.toThrow(
      'Verify your email address to accept this invitation',
    );
    expect(mocks.invitationUpdateMany).not.toHaveBeenCalled();
    expect(mocks.memberCreate).not.toHaveBeenCalled();
  });

  it('claims only a pending, unexpired invitation for the caller email, then joins', async () => {
    await expect(callWith()).resolves.toEqual({
      success: true,
      data: { accepted: true, organizationId: ORG },
    });

    const claim = mocks.invitationUpdateMany.mock.calls[0]?.[0];
    expect(claim.where).toEqual({
      id: 'inv_1',
      status: 'pending',
      email: 'user@example.com',
      expiresAt: { gt: expect.any(Date) },
    });
    expect(claim.data).toEqual({ status: 'accepted' });
    expect(mocks.memberCreate).toHaveBeenCalledWith({
      data: { userId: 'user_1', organizationId: ORG, role: 'employee', department: 'none' },
    });
  });

  it('refuses an expired, used, revoked or foreign invitation without touching members', async () => {
    mocks.invitationUpdateMany.mockResolvedValue({ count: 0 });

    await expect(callWith()).rejects.toThrow();

    expect(mocks.memberCreate).not.toHaveBeenCalled();
    expect(mocks.memberUpdate).not.toHaveBeenCalled();
  });

  it.each([
    ['removed', { deactivated: true, isActive: false }],
    ['Inactive', { deactivated: false, isActive: false }],
  ])('refuses an invitation whose inviter was %s', async (_label, flags) => {
    storeMembers([inviter(flags)]);

    await expect(callWith()).rejects.toThrow();

    expect(mocks.memberCreate).not.toHaveBeenCalled();
  });

  it('refuses an invitation whose inviter was demoted below the invited role', async () => {
    invitation('admin');
    storeMembers([inviter({ role: 'employee' })]);

    await expect(callWith()).rejects.toThrow();

    expect(mocks.memberCreate).not.toHaveBeenCalled();
  });

  it('lets a partial member-access inviter grant any existing custom role, like the People API', async () => {
    invitation('auditor-plus');
    storeMembers([inviter({ role: 'auditor' })]);
    mocks.organizationRoleFindMany.mockResolvedValue([
      { name: 'auditor-plus', permissions: { member: ['delete'] } },
    ]);

    await expect(callWith()).resolves.toMatchObject({ success: true });
    expect(mocks.memberCreate).toHaveBeenCalled();
  });

  it('refuses a custom role that no longer exists', async () => {
    invitation('auditor-plus');
    storeMembers([inviter({ role: 'auditor' })]);

    await expect(callWith()).rejects.toThrow();
    expect(mocks.memberCreate).not.toHaveBeenCalled();
  });

  it('refuses a privileged built-in role from a partial member-access inviter', async () => {
    invitation('admin');
    storeMembers([inviter({ role: 'auditor' })]);

    await expect(callWith()).rejects.toThrow();
    expect(mocks.memberCreate).not.toHaveBeenCalled();
  });

  it('lets a partial member-access inviter grant employee and contractor', async () => {
    invitation('employee,contractor');
    storeMembers([inviter({ role: 'auditor' })]);

    await expect(callWith()).resolves.toMatchObject({ success: true });
  });

  it('refuses an inviter without member:create', async () => {
    storeMembers([inviter({ role: 'employee' })]);

    await expect(callWith()).rejects.toThrow();
    expect(mocks.memberCreate).not.toHaveBeenCalled();
  });

  it.each(['admin', 'owner'])('lets a full member-access inviter grant %s, like the People API', async (role) => {
    invitation(role);
    storeMembers([inviter({ role: 'admin' })]);

    await expect(callWith()).resolves.toMatchObject({ success: true });
    expect(mocks.memberCreate).toHaveBeenCalled();
  });

  it('lets an owner invite an admin', async () => {
    invitation('admin');
    storeMembers([inviter({ role: 'owner' })]);

    await expect(callWith()).resolves.toMatchObject({ success: true });
    expect(mocks.memberCreate).toHaveBeenCalled();
  });

  it('reactivates a removed member with only the invited roles, like the People API', async () => {
    storeMembers([
      inviter(),
      {
        id: 'mem_old',
        userId: 'user_1',
        organizationId: ORG,
        role: 'admin',
        deactivated: true,
        isActive: false,
      },
    ]);

    await expect(callWith()).resolves.toMatchObject({ success: true });

    expect(mocks.memberUpdate).toHaveBeenCalledWith({
      where: { id: 'mem_old' },
      data: { deactivated: false, isActive: true, role: 'employee' },
    });
  });
});
