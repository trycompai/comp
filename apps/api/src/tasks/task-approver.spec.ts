jest.mock('@db', () => ({
  ...jest.requireActual('@prisma/client'),
  db: {
    task: { findFirst: jest.fn(), update: jest.fn() },
    organization: { findUnique: jest.fn() },
    member: { findFirst: jest.fn(), findMany: jest.fn() },
    frameworkInstance: { findMany: jest.fn() },
    auditLog: { create: jest.fn() },
  },
}));

jest.mock('../frameworks/frameworks-timeline.helper', () => ({
  checkAutoCompletePhases: jest.fn().mockResolvedValue(undefined),
}));

jest.mock('@trycompai/auth', () => ({
  statement: { task: ['create', 'read', 'update', 'delete'] },
  BUILT_IN_ROLE_PERMISSIONS: {},
}));

jest.mock('../auth/auth.server', () => ({
  auth: { api: { getSession: jest.fn() } },
}));

import { Test } from '@nestjs/testing';
import { BadRequestException } from '@nestjs/common';
import { db, TaskStatus } from '@db';
import { TaskNotifierService } from './task-notifier.service';
import { TimelinesService } from '../timelines/timelines.service';
import { TasksService } from './tasks.service';
import { resolveMemberNames } from '../audit/audit-log.resolvers';

const taskFindFirst = db.task.findFirst as jest.Mock;
const taskUpdate = db.task.update as jest.Mock;
const memberFindFirst = db.member.findFirst as jest.Mock;
const memberFindMany = db.member.findMany as jest.Mock;
const orgFindUnique = db.organization.findUnique as jest.Mock;

const ORG_ID = 'org_1';
const TASK_ID = 'tsk_1';
const USER_ID = 'usr_1';

const existingTask = {
  id: TASK_ID,
  title: 'Task',
  status: TaskStatus.todo,
  assigneeId: null,
  approverId: null,
  frequency: null,
  organization: { evidenceApprovalEnabled: true },
};

describe('Task approver scoping', () => {
  let service: TasksService;

  beforeEach(async () => {
    jest.clearAllMocks();
    const moduleRef = await Test.createTestingModule({
      providers: [
        TasksService,
        {
          provide: TaskNotifierService,
          useValue: { notifyStatusChange: jest.fn(), notifyAssigneeChange: jest.fn() },
        },
        { provide: TimelinesService, useValue: {} },
      ],
    }).compile();
    service = moduleRef.get(TasksService);
    taskUpdate.mockResolvedValue({ id: TASK_ID });
    orgFindUnique.mockResolvedValue({ isInternal: false });
  });

  describe('updateTask approverId', () => {
    it('refuses a member of another organization and writes nothing', async () => {
      taskFindFirst.mockResolvedValue(existingTask);
      memberFindFirst.mockImplementation(({ where }) =>
        Promise.resolve(
          where.id === 'mem_foreign' && where.organizationId === 'org_2'
            ? { id: 'mem_foreign', user: { role: 'user' } }
            : null,
        ),
      );

      await expect(
        service.updateTask(ORG_ID, TASK_ID, { approverId: 'mem_foreign' }, USER_ID),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(memberFindFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'mem_foreign', organizationId: ORG_ID, deactivated: false },
        }),
      );
      expect(taskUpdate).not.toHaveBeenCalled();
    });

    it('refuses a platform admin and writes nothing', async () => {
      taskFindFirst.mockResolvedValue(existingTask);
      memberFindFirst.mockResolvedValue({ id: 'mem_admin', user: { role: 'admin' } });

      await expect(
        service.updateTask(ORG_ID, TASK_ID, { approverId: 'mem_admin' }, USER_ID),
      ).rejects.toThrow('Cannot assign a platform admin as approver');
      expect(taskUpdate).not.toHaveBeenCalled();
    });

    it('accepts an active member of the organization', async () => {
      taskFindFirst.mockResolvedValue(existingTask);
      memberFindFirst.mockResolvedValue({ id: 'mem_ok', user: { role: 'user' } });

      await service.updateTask(ORG_ID, TASK_ID, { approverId: 'mem_ok' }, USER_ID);

      expect(taskUpdate.mock.calls[0][0].data.approverId).toBe('mem_ok');
    });

    it('still lets the caller clear the approver', async () => {
      taskFindFirst.mockResolvedValue({ ...existingTask, approverId: 'mem_ok' });

      await service.updateTask(ORG_ID, TASK_ID, { approverId: null }, USER_ID);

      expect(memberFindFirst).not.toHaveBeenCalledWith(
        expect.objectContaining({ where: expect.objectContaining({ id: null }) }),
      );
      expect(taskUpdate.mock.calls[0][0].data.approverId).toBeNull();
    });
  });

  describe('getTask', () => {
    beforeEach(() => {
      (db.frameworkInstance.findMany as jest.Mock).mockResolvedValue([]);
    });

    it('selects a minimal approver projection, never the full User row', async () => {
      taskFindFirst.mockResolvedValue({ id: TASK_ID, description: '', approver: null });

      await service.getTask(ORG_ID, TASK_ID);

      const approverArg = taskFindFirst.mock.calls[0][0].include.approver;
      expect(approverArg.select.user).toEqual({
        select: { id: true, name: true, email: true, image: true },
      });
    });

    it('drops an approver that belongs to another organization', async () => {
      taskFindFirst.mockResolvedValue({
        id: TASK_ID,
        description: '',
        approver: { id: 'mem_foreign', organizationId: 'org_2', user: { name: 'X' } },
      });

      const task = await service.getTask(ORG_ID, TASK_ID);

      expect(task.approver).toBeNull();
    });

    it('keeps an approver of the requesting organization', async () => {
      const approver = { id: 'mem_ok', organizationId: ORG_ID, user: { name: 'Y' } };
      taskFindFirst.mockResolvedValue({ id: TASK_ID, description: '', approver });

      const task = await service.getTask(ORG_ID, TASK_ID);

      expect(task.approver).toEqual(approver);
    });
  });

  describe('audit member-name resolver', () => {
    it('only resolves members of the requesting organization', async () => {
      memberFindMany.mockResolvedValue([]);

      await resolveMemberNames({ memberIds: ['mem_foreign'], organizationId: ORG_ID });

      expect(memberFindMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: { in: ['mem_foreign'] }, organizationId: ORG_ID },
        }),
      );
    });
  });
});
