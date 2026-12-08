import { BadRequestException } from '@nestjs/common';
import { PoliciesService } from './policies.service';
import type { AttachmentsService } from '../attachments/attachments.service';
import type { PolicyPdfRendererService } from '../trust-portal/policy-pdf-renderer.service';
import type { TimelinesService } from '../timelines/timelines.service';

jest.mock('@db', () => ({
  db: {
    policy: { create: jest.fn(), update: jest.fn(), findFirst: jest.fn() },
    member: { findFirst: jest.fn() },
    $transaction: jest.fn(),
  },
  PolicyStatus: { draft: 'draft', published: 'published', needs_review: 'needs_review' },
  Frequency: { monthly: 'monthly', quarterly: 'quarterly', yearly: 'yearly' },
  BackgroundCheckStatus: { completed: 'completed', completed_with_flags: 'completed_with_flags' },
  FindingType: { soc2: 'soc2', iso27001: 'iso27001', hipaa: 'hipaa', gdpr: 'gdpr', cloud_security: 'cloud_security', vendor: 'vendor', other: 'other' },
  Prisma: {},
}));

jest.mock('../utils/compliance-filters', () => ({
  filterComplianceMembers: jest.fn(async (members: unknown[]) => members),
}));

jest.mock('../app/s3', () => ({
  BUCKET_NAME: 'b',
  s3Client: { send: jest.fn() },
  getSignedUrl: jest.fn(),
}));

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { db } = require('@db') as {
  db: {
    policy: { create: jest.Mock; update: jest.Mock; findFirst: jest.Mock };
    member: { findFirst: jest.Mock };
    $transaction: jest.Mock;
  };
};

const service = new PoliciesService(
  {} as unknown as AttachmentsService,
  {} as unknown as PolicyPdfRendererService,
  {} as unknown as TimelinesService,
);

describe('PoliciesService member scoping', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    db.member.findFirst.mockResolvedValue(null);
  });

  it('create rejects an approverId from another organization', async () => {
    await expect(
      service.create('org_a', {
        name: 'P',
        content: [],
        approverId: 'mem_other_org',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(db.member.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          id: 'mem_other_org',
          organizationId: 'org_a',
          deactivated: false,
        },
      }),
    );
    expect(db.$transaction).not.toHaveBeenCalled();
  });

  it('updateById rejects an assigneeId from another organization', async () => {
    await expect(
      service.updateById('pol_1', 'org_a', { assigneeId: 'mem_other_org' }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(db.$transaction).not.toHaveBeenCalled();
  });

  it('updateById rejects an approverId from another organization', async () => {
    await expect(
      service.updateById('pol_1', 'org_a', { approverId: 'mem_other_org' }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(db.$transaction).not.toHaveBeenCalled();
  });

  it('updateById lets null unassign without a member lookup', async () => {
    db.$transaction.mockResolvedValue({ id: 'pol_1', name: 'P' });
    await service
      .updateById('pol_1', 'org_a', {
        assigneeId: null as unknown as string,
        approverId: null as unknown as string,
      })
      .catch(() => undefined);
    expect(db.member.findFirst).not.toHaveBeenCalled();
    expect(db.$transaction).toHaveBeenCalled();
  });

  it('updateById keeps an unchanged stored assignee without a member lookup', async () => {
    db.policy.findFirst.mockResolvedValueOnce({ assigneeId: 'mem_deactivated', approverId: null });
    db.$transaction.mockResolvedValue({ id: 'pol_1', name: 'P' });
    await service
      .updateById('pol_1', 'org_a', { assigneeId: 'mem_deactivated', department: 'it' } as never)
      .catch(() => undefined);
    expect(db.policy.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'pol_1', organizationId: 'org_a' } }),
    );
    expect(db.member.findFirst).not.toHaveBeenCalled();
    expect(db.$transaction).toHaveBeenCalled();
  });

  it('findById drops an approver that belongs to another organization', async () => {
    db.policy.findFirst.mockResolvedValue({
      id: 'pol_1',
      name: 'P',
      organizationId: 'org_a',
      approver: { id: 'mem_x', organizationId: 'org_b', user: { name: 'X' } },
    });
    const result = await service.findById('pol_1', 'org_a');
    expect(result.approver).toBeNull();
    const select = db.policy.findFirst.mock.calls[0][0].select;
    expect(select.approver.select.user.select).toEqual({
      id: true,
      name: true,
      email: true,
      image: true,
    });
  });
});
