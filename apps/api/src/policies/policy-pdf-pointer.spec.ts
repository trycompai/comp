import { Test, type TestingModule } from '@nestjs/testing';
import { PoliciesService } from './policies.service';
import { AttachmentsService } from '../attachments/attachments.service';
import { PolicyPdfRendererService } from '../trust-portal/policy-pdf-renderer.service';
import { TimelinesService } from '../timelines/timelines.service';

jest.mock('@db', () => ({
  db: {
    policy: { findFirst: jest.fn(), findUnique: jest.fn(), update: jest.fn() },
    policyVersion: { findUnique: jest.fn(), update: jest.fn() },
    member: { findMany: jest.fn(), findFirst: jest.fn() },
    $transaction: jest.fn(),
  },
  PolicyStatus: {
    draft: 'draft',
    published: 'published',
    needs_review: 'needs_review',
  },
  BackgroundCheckStatus: {
    completed: 'completed',
    completed_with_flags: 'completed_with_flags',
  },
  FindingType: {},
  Frequency: { monthly: 'monthly', quarterly: 'quarterly', yearly: 'yearly' },
  Prisma: { PrismaClientKnownRequestError: class extends Error {} },
}));

jest.mock('../utils/compliance-filters', () => ({
  filterComplianceMembers: jest.fn(async (members: unknown[]) => members),
}));

jest.mock('../app/s3', () => ({
  BUCKET_NAME: 'test-bucket',
  s3Client: { send: jest.fn() },
  getSignedUrl: jest.fn(),
}));

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { db } = require('@db') as {
  db: {
    policy: { findFirst: jest.Mock; findUnique: jest.Mock; update: jest.Mock };
    policyVersion: { findUnique: jest.Mock; update: jest.Mock };
    member: { findMany: jest.Mock; findFirst: jest.Mock };
    $transaction: jest.Mock;
  };
};

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { s3Client } = require('../app/s3') as { s3Client: { send: jest.Mock } };

describe('PoliciesService policy-level PDF pointer', () => {
  let service: PoliciesService;
  const orgId = 'org_1';
  const policyId = 'pol_1';
  const staleKey = `${orgId}/policies/${policyId}/draft.pdf`;

  beforeEach(async () => {
    jest.clearAllMocks();
    db.$transaction.mockImplementation(
      async (callback: (tx: unknown) => Promise<unknown>) =>
        callback({ policy: db.policy, policyVersion: db.policyVersion }),
    );
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        PoliciesService,
        { provide: AttachmentsService, useValue: {} },
        { provide: PolicyPdfRendererService, useValue: {} },
        { provide: TimelinesService, useValue: {} },
      ],
    }).compile();
    service = module.get(PoliciesService);
  });

  it('refuses a policy-level confirm while the policy is under review', async () => {
    db.policy.findFirst.mockResolvedValue({
      id: policyId,
      status: 'needs_review',
      pdfUrl: null,
      currentVersionId: 'ver_1',
    });

    await expect(
      service.confirmPolicyPdfUploaded(policyId, orgId, { s3Key: staleKey }),
    ).rejects.toThrow(/published or in-review/);
    expect(db.policy.update).not.toHaveBeenCalled();
    expect(s3Client.send).not.toHaveBeenCalled();
  });

  it('acceptChanges resets the pointer to a PDF-less approved version', async () => {
    db.policy.findUnique.mockResolvedValue({
      id: policyId,
      pendingVersionId: 'ver_2',
      approverId: 'mem_approver',
      frequency: 'yearly',
      pdfUrl: staleKey,
      signedBy: [],
      lastPublishedAt: null,
    });
    db.policyVersion.findUnique.mockResolvedValue({
      id: 'ver_2',
      version: 2,
      content: [{ type: 'paragraph' }],
      pdfUrl: null,
    });
    db.member.findFirst.mockResolvedValue({ id: 'mem_caller' });
    db.member.findMany.mockResolvedValue([]);

    await service.acceptChanges(
      policyId,
      orgId,
      { approverId: 'mem_approver' },
      'usr_1',
    );

    const { data } = db.policy.update.mock.calls[0][0];
    expect(data.pdfUrl).toBeNull();
    expect(data.displayFormat).toBe('EDITOR');
  });

  it('setActiveVersion sets the pointer from the version going live', async () => {
    db.policy.findUnique.mockResolvedValue({
      id: policyId,
      pendingVersionId: null,
      frequency: 'yearly',
      pdfUrl: staleKey,
    });
    db.policyVersion.findUnique.mockResolvedValue({
      id: 'ver_3',
      policyId,
      version: 3,
      content: [],
      pdfUrl: 'v3.pdf',
    });

    await service.setActiveVersion(policyId, 'ver_3', orgId);

    const { data } = db.policy.update.mock.calls[0][0];
    expect(data.pdfUrl).toBe('v3.pdf');
    expect(data.displayFormat).toBe('PDF');
  });
});
