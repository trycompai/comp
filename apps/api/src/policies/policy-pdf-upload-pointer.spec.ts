import { Test, TestingModule } from '@nestjs/testing';
import { db } from '@db';
import { HybridAuthGuard } from '../auth/hybrid-auth.guard';
import { PermissionGuard } from '../auth/permission.guard';
import { ActingUserResolver } from '../auth/acting-user.service';
import type { AuthContext } from '../auth/types';
import { PoliciesController } from './policies.controller';
import { PoliciesService } from './policies.service';

jest.mock('../auth/auth.server', () => ({
  auth: { api: { getSession: jest.fn() } },
}));

jest.mock('@trycompai/auth', () => ({
  statement: { policy: ['create', 'read', 'update', 'delete'] },
  BUILT_IN_ROLE_PERMISSIONS: {},
}));

jest.mock('@db', () => ({
  db: {
    policy: { findFirst: jest.fn(), update: jest.fn() },
    policyVersion: { findFirst: jest.fn(), update: jest.fn() },
    $transaction: jest.fn(),
  },
  Frequency: { monthly: 'monthly', quarterly: 'quarterly', yearly: 'yearly' },
  PolicyStatus: { draft: 'draft', published: 'published' },
  BackgroundCheckStatus: { completed: 'completed', completed_with_flags: 'completed_with_flags' },
  FindingType: {},
  FindingStatus: {},
  PhaseCompletionType: {},
  TimelinePhaseStatus: {},
  TimelineStatus: {},
}));

jest.mock('@aws-sdk/client-s3', () => ({
  S3Client: jest.fn().mockImplementation(() => ({ send: jest.fn() })),
  PutObjectCommand: jest.fn(),
  DeleteObjectCommand: jest.fn(),
}));

jest.mock('@trigger.dev/sdk', () => ({
  auth: { createPublicToken: jest.fn() },
  tasks: { trigger: jest.fn() },
}));

jest.mock('@ai-sdk/openai', () => ({ openai: jest.fn() }));

jest.mock('ai', () => ({
  streamText: jest.fn(),
  convertToModelMessages: jest.fn(),
}));

const mockDb = db as unknown as {
  policy: { findFirst: jest.Mock; update: jest.Mock };
  policyVersion: { findFirst: jest.Mock; update: jest.Mock };
  $transaction: jest.Mock;
};

const authContext: AuthContext = {
  organizationId: 'org_1',
  authType: 'session',
  isApiKey: false,
  isPlatformAdmin: false,
  userId: 'usr_1',
  userEmail: 'a@example.com',
  userRoles: ['admin'],
};

const file = {
  buffer: Buffer.from('%PDF'),
  originalname: 'p.pdf',
  mimetype: 'application/pdf',
} as Express.Multer.File;

describe('PoliciesController PDF writers keep Policy.pdfUrl on the current version', () => {
  let controller: PoliciesController;

  beforeEach(async () => {
    jest.clearAllMocks();
    process.env.APP_AWS_BUCKET_NAME = 'bucket';
    const guard = { canActivate: jest.fn().mockReturnValue(true) };
    const module: TestingModule = await Test.createTestingModule({
      controllers: [PoliciesController],
      providers: [
        { provide: PoliciesService, useValue: {} },
        { provide: ActingUserResolver, useValue: { resolve: jest.fn() } },
      ],
    })
      .overrideGuard(HybridAuthGuard)
      .useValue(guard)
      .overrideGuard(PermissionGuard)
      .useValue(guard)
      .compile();
    controller = module.get(PoliciesController);
    mockDb.policyVersion.update.mockReturnValue('versionUpdate');
    mockDb.policy.update.mockReturnValue('policyUpdate');
    mockDb.$transaction.mockResolvedValue([]);
  });

  function givenPolicy(params: { status: string; versionId: string }) {
    mockDb.policy.findFirst.mockResolvedValue({
      id: 'pol_1',
      status: params.status,
      pdfUrl: 'org_1/policies/pol_1/published.pdf',
      currentVersionId: 'ver_current',
      pendingVersionId: null,
    });
    mockDb.policyVersion.findFirst.mockResolvedValue({
      id: params.versionId,
      pdfUrl: null,
      version: 2,
    });
  }

  const upload = (versionId: string) =>
    controller.uploadPolicyPdf('pol_1', file, { versionId }, 'org_1', authContext);
  const remove = (versionId: string) =>
    controller.deletePolicyPdf('pol_1', 'org_1', authContext, versionId);

  it('upload to a non-current draft version of a published policy leaves Policy.pdfUrl', async () => {
    givenPolicy({ status: 'published', versionId: 'ver_draft' });
    await upload('ver_draft');
    expect(mockDb.policy.update).not.toHaveBeenCalled();
    expect(mockDb.$transaction).toHaveBeenCalledWith(['versionUpdate']);
  });

  it('upload to the current version syncs Policy.pdfUrl', async () => {
    givenPolicy({ status: 'draft', versionId: 'ver_current' });
    await upload('ver_current');
    expect(mockDb.policy.update).toHaveBeenCalledWith({
      where: { id: 'pol_1' },
      data: { pdfUrl: expect.stringContaining('org_1/policies/pol_1/v2-'), displayFormat: 'PDF' },
    });
  });

  it('upload on a draft policy still syncs Policy.pdfUrl for a non-current version', async () => {
    givenPolicy({ status: 'draft', versionId: 'ver_draft' });
    await upload('ver_draft');
    expect(mockDb.$transaction).toHaveBeenCalledWith(['versionUpdate', 'policyUpdate']);
  });

  it('upload to the current version of a published policy is still rejected', async () => {
    givenPolicy({ status: 'published', versionId: 'ver_current' });
    await expect(upload('ver_current')).rejects.toThrow('published version');
    expect(mockDb.$transaction).not.toHaveBeenCalled();
  });

  it('delete on a non-current draft version of a published policy leaves Policy.pdfUrl', async () => {
    givenPolicy({ status: 'published', versionId: 'ver_draft' });
    mockDb.policyVersion.findFirst.mockResolvedValue({ id: 'ver_draft', pdfUrl: 'k' });
    await remove('ver_draft');
    expect(mockDb.policy.update).not.toHaveBeenCalled();
    expect(mockDb.$transaction).toHaveBeenCalledWith(['versionUpdate']);
  });

  it('delete on the current version syncs Policy.pdfUrl', async () => {
    givenPolicy({ status: 'draft', versionId: 'ver_current' });
    mockDb.policyVersion.findFirst.mockResolvedValue({ id: 'ver_current', pdfUrl: 'k' });
    await remove('ver_current');
    expect(mockDb.policy.update).toHaveBeenCalledWith({
      where: { id: 'pol_1' },
      data: { pdfUrl: null, displayFormat: 'EDITOR' },
    });
  });
});
