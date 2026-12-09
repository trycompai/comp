jest.mock('@db', () => ({
  db: {
    member: { count: jest.fn() },
    session: { deleteMany: jest.fn() },
  },
}));

import { db } from '@db';
import { revokeMemberSessions } from './revoke-member-sessions';

const mockDb = db as unknown as {
  member: { count: jest.Mock };
  session: { deleteMany: jest.Mock };
};

describe('revokeMemberSessions', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockDb.session.deleteMany.mockResolvedValue({ count: 0 });
  });

  it('ends only sessions in the removing org while the user is active elsewhere', async () => {
    mockDb.member.count.mockResolvedValue(1);

    await revokeMemberSessions({ userId: 'usr_1', organizationId: 'org_a' });

    expect(mockDb.member.count).toHaveBeenCalledWith({
      where: {
        userId: 'usr_1',
        organizationId: { not: 'org_a' },
        deactivated: false,
        isActive: true,
      },
    });
    expect(mockDb.session.deleteMany).toHaveBeenCalledTimes(1);
    expect(mockDb.session.deleteMany).toHaveBeenCalledWith({
      where: {
        userId: 'usr_1',
        activeOrganizationId: 'org_a',
        deviceAgent: false,
        deviceAgentFor: { none: {} },
      },
    });
  });

  it('ends every session when this was the last active membership', async () => {
    mockDb.member.count.mockResolvedValue(0);

    await revokeMemberSessions({ userId: 'usr_1', organizationId: 'org_a' });

    expect(mockDb.session.deleteMany).toHaveBeenCalledWith({
      where: { userId: 'usr_1' },
    });
  });
});
