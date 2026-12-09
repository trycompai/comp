import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@db/server', () => ({
  db: {
    organization: { findMany: vi.fn() },
    policy: { findMany: vi.fn() },
    task: { findMany: vi.fn() },
  },
}));

vi.mock('@trigger.dev/sdk', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
  schedules: {
    task: (config: { run: (payload: unknown) => Promise<unknown> }) => config,
  },
}));

vi.mock('@novu/api', () => ({
  Novu: class {
    trigger = vi.fn();
  },
}));

vi.mock('@trycompai/email', () => ({
  isUserUnsubscribed: vi.fn(),
  TaskStatusNotificationEmail: () => null,
  PolicyAcknowledgmentDigestEmail: () => null,
  computePolicyAcknowledgmentDigestSubject: vi.fn(),
}));

vi.mock('@trycompai/email/lib/check-unsubscribe', () => ({
  getUnsubscribedEmails: vi.fn(),
}));

vi.mock('@react-email/render', () => ({ render: vi.fn() }));

vi.mock('../../lib/send-email-via-api', () => ({
  sendEmailViaApi: vi.fn(),
  sendBatchEmailViaApi: vi.fn(),
}));

vi.mock('../email/weekly-task-digest-email', () => ({
  sendWeeklyTaskDigestEmailTask: { batchTrigger: vi.fn() },
}));

import { db } from '@db/server';
import { policyAcknowledgmentDigest } from './policy-acknowledgment-digest';
import { policySchedule } from './policy-schedule';
import { taskSchedule } from './task-schedule';
import { weeklyTaskReminder } from './weekly-task-reminder';

const mockDb = db as unknown as {
  organization: { findMany: ReturnType<typeof vi.fn> };
  policy: { findMany: ReturnType<typeof vi.fn> };
  task: { findMany: ReturnType<typeof vi.fn> };
};

type Runnable = { run: (payload: unknown) => Promise<unknown> };
const run = (task: unknown) => (task as Runnable).run({});

const ACTIVE_MEMBER = { deactivated: false, isActive: true };

describe('scheduled notifications select only active members', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockDb.organization.findMany.mockResolvedValue([]);
    mockDb.policy.findMany.mockResolvedValue([]);
    mockDb.task.findMany.mockResolvedValue([]);
  });

  it('weekly task reminder: org gate and recipients require an active member', async () => {
    await run(weeklyTaskReminder);
    const args = mockDb.organization.findMany.mock.calls[0][0];
    expect(args.where.members.some).toMatchObject(ACTIVE_MEMBER);
    expect(args.select.members.where).toEqual(ACTIVE_MEMBER);
  });

  it('policy acknowledgment digest: org gate and recipients require an active member', async () => {
    await run(policyAcknowledgmentDigest);
    const args = mockDb.organization.findMany.mock.calls[0][0];
    expect(args.where.members.some).toMatchObject(ACTIVE_MEMBER);
    expect(args.select.members.where).toEqual(ACTIVE_MEMBER);
  });

  it('policy schedule: Novu recipients require an active member', async () => {
    await run(policySchedule);
    const args = mockDb.policy.findMany.mock.calls[0][0];
    expect(args.include.organization.select.members.where).toEqual(ACTIVE_MEMBER);
  });

  it('task schedule: e-mail and Novu recipients require an active member', async () => {
    await run(taskSchedule);
    const args = mockDb.task.findMany.mock.calls[0][0];
    expect(args.include.organization.select.members.where).toEqual(ACTIVE_MEMBER);
  });
});
