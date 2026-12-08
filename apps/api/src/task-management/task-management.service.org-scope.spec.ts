import { Test, type TestingModule } from '@nestjs/testing';
import { BadRequestException } from '@nestjs/common';
import { TaskManagementService } from './task-management.service';
import { TaskItemAssignmentNotifierService } from './task-item-assignment-notifier.service';
import { TaskItemMentionNotifierService } from './task-item-mention-notifier.service';
import { TaskItemAuditService } from './task-item-audit.service';
import type { AuthContext } from '../auth/types';

jest.mock('@db', () => ({
  db: {
    taskItem: { create: jest.fn() },
    member: { findFirst: jest.fn() },
    vendor: { findFirst: jest.fn() },
    risk: { findFirst: jest.fn() },
  },
  TaskItemStatus: { todo: 'todo' },
  TaskItemPriority: { medium: 'medium' },
}));

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { db } = require('@db') as {
  db: {
    taskItem: { create: jest.Mock };
    member: { findFirst: jest.Mock };
    vendor: { findFirst: jest.Mock };
    risk: { findFirst: jest.Mock };
  };
};

describe('TaskManagementService.createTaskItem — entity org scoping', () => {
  let service: TaskManagementService;
  const mentionNotifier = { notifyMentionedUsers: jest.fn() };
  const assignmentNotifier = { notifyAssignee: jest.fn() };
  const orgId = 'org_a';

  const sessionAuth: AuthContext = {
    organizationId: orgId,
    authType: 'session',
    isApiKey: false,
    isPlatformAdmin: false,
    userId: 'usr_a',
    userEmail: 'a@example.com',
    userRoles: ['admin'],
  };

  const memberRelation = {
    id: 'mem_a',
    user: { id: 'usr_a', name: 'A', email: 'a@example.com', image: null },
  };

  beforeEach(async () => {
    jest.clearAllMocks();
    db.member.findFirst.mockResolvedValue({ id: 'mem_a', userId: 'usr_a' });
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        TaskManagementService,
        { provide: TaskItemAssignmentNotifierService, useValue: assignmentNotifier },
        { provide: TaskItemMentionNotifierService, useValue: mentionNotifier },
        { provide: TaskItemAuditService, useValue: { logTaskItemCreated: jest.fn() } },
      ],
    }).compile();
    service = module.get(TaskManagementService);
  });

  it.each([
    ['risk', 'rsk_foreign', db.risk],
    ['vendor', 'vnd_foreign', db.vendor],
  ] as const)(
    'rejects a %s id from another organization',
    async (entityType, entityId, model) => {
      model.findFirst.mockResolvedValueOnce(null);

      await expect(
        service.createTaskItem(orgId, sessionAuth, {
          title: 'probe',
          description: 'hi @[B](usr_b)',
          entityType,
          entityId,
        } as never),
      ).rejects.toBeInstanceOf(BadRequestException);

      expect(model.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: entityId, organizationId: orgId } }),
      );
      expect(db.taskItem.create).not.toHaveBeenCalled();
      expect(mentionNotifier.notifyMentionedUsers).not.toHaveBeenCalled();
    },
  );

  it('creates a task item for an entity in the caller organization', async () => {
    db.risk.findFirst.mockResolvedValueOnce({ title: 'Own risk' });
    db.taskItem.create.mockResolvedValueOnce({
      id: 'tski_1',
      title: 'ok',
      description: null,
      status: 'todo',
      priority: 'medium',
      entityType: 'risk',
      entityId: 'rsk_own',
      assignee: null,
      createdBy: memberRelation,
      updatedBy: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    const result = await service.createTaskItem(orgId, sessionAuth, {
      title: 'ok',
      entityType: 'risk',
      entityId: 'rsk_own',
    } as never);

    expect(result.id).toBe('tski_1');
    expect(db.taskItem.create).toHaveBeenCalled();
  });
});
