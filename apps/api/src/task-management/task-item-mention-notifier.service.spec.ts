const mockDb = {
  user: { findUnique: jest.fn() },
  member: { findMany: jest.fn() },
  risk: { findUnique: jest.fn() },
  vendor: { findUnique: jest.fn() },
};

jest.mock('@db', () => ({ db: mockDb }));
jest.mock('@trycompai/email', () => ({
  isUserUnsubscribed: jest.fn().mockResolvedValue(false),
}));
jest.mock('../utils/org-participation', () => ({
  orgParticipantMemberWhere: jest.fn().mockResolvedValue({}),
}));
jest.mock('../email/trigger-email', () => ({
  triggerEmail: jest.fn().mockResolvedValue({ id: 'email_1' }),
}));
jest.mock('../email/templates/task-item-mentioned', () => ({
  TaskItemMentionedEmail: () => null,
}));
jest.mock('../notifications/novu.service', () => ({ NovuService: class {} }));

import { TaskItemMentionNotifierService } from './task-item-mention-notifier.service';

describe('TaskItemMentionNotifierService recipients', () => {
  beforeEach(() => jest.clearAllMocks());

  it('only resolves mentioned users from active, non-deactivated members', async () => {
    mockDb.user.findUnique.mockResolvedValue({ id: 'usr_actor', name: 'Actor' });
    mockDb.member.findMany.mockResolvedValue([]);
    const service = new TaskItemMentionNotifierService({ trigger: jest.fn() } as never);

    await service.notifyMentionedUsers({
      organizationId: 'org_1',
      taskItemId: 'ti_1',
      taskTitle: 'Item',
      entityType: 'vendor',
      entityId: 'vnd_1',
      mentionedUserIds: ['usr_inactive'],
      mentionedByUserId: 'usr_actor',
    });

    expect(mockDb.member.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          organizationId: 'org_1',
          deactivated: false,
          isActive: true,
        }),
      }),
    );
  });
});
