import { TaskItemMentionNotifierService } from './task-item-mention-notifier.service';
import type { NovuService } from '../notifications/novu.service';

jest.mock('@db', () => ({
  db: {
    user: { findUnique: jest.fn() },
    member: { findMany: jest.fn() },
    risk: { findFirst: jest.fn() },
    vendor: { findFirst: jest.fn() },
  },
}));
jest.mock('../utils/org-participation', () => ({
  orgParticipantMemberWhere: jest.fn().mockResolvedValue({}),
}));
jest.mock('@trycompai/email', () => ({
  isUserUnsubscribed: jest.fn().mockResolvedValue(false),
}));
jest.mock('../email/trigger-email', () => ({
  triggerEmail: jest.fn().mockResolvedValue({ id: 'email_1' }),
}));
jest.mock('../email/templates/task-item-mentioned', () => ({
  TaskItemMentionedEmail: jest.fn().mockReturnValue(null),
}));

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { db } = require('@db') as {
  db: {
    user: { findUnique: jest.Mock };
    member: { findMany: jest.Mock };
    risk: { findFirst: jest.Mock };
    vendor: { findFirst: jest.Mock };
  };
};
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { triggerEmail } = require('../email/trigger-email') as {
  triggerEmail: jest.Mock;
};

describe('TaskItemMentionNotifierService — entity org scoping', () => {
  const novu = { trigger: jest.fn() };
  const service = new TaskItemMentionNotifierService(
    novu as unknown as NovuService,
  );
  const params = {
    organizationId: 'org_a',
    taskItemId: 'tski_1',
    taskTitle: 'probe',
    entityId: 'rsk_foreign',
    entityType: 'risk',
    mentionedUserIds: ['usr_b'],
    mentionedByUserId: 'usr_a',
  };

  beforeEach(() => {
    jest.clearAllMocks();
    db.user.findUnique.mockResolvedValue({ id: 'usr_a', name: 'A' });
    db.member.findMany.mockResolvedValue([
      { user: { id: 'usr_b', name: 'B', email: 'b@example.com' } },
    ]);
  });

  it.each([
    ['risk', 'rsk_foreign', db.risk],
    ['vendor', 'vnd_foreign', db.vendor],
  ] as const)(
    'sends nothing when the stored %s id is not in the organization',
    async (entityType, entityId, model) => {
      model.findFirst.mockResolvedValueOnce(null);

      await service.notifyMentionedUsers({ ...params, entityType, entityId });

      expect(model.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: entityId, organizationId: 'org_a' } }),
      );
      expect(triggerEmail).not.toHaveBeenCalled();
      expect(novu.trigger).not.toHaveBeenCalled();
    },
  );

  it('notifies for an entity in the organization', async () => {
    db.risk.findFirst.mockResolvedValueOnce({ title: 'Own risk' });

    await service.notifyMentionedUsers({ ...params, entityId: 'rsk_own' });

    expect(triggerEmail).toHaveBeenCalledTimes(1);
    expect(novu.trigger).toHaveBeenCalledTimes(1);
  });
});
