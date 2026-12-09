import { Test, type TestingModule } from '@nestjs/testing';
import { PoliciesService } from './policies.service';
import { AttachmentsService } from '../attachments/attachments.service';
import { PolicyPdfRendererService } from '../trust-portal/policy-pdf-renderer.service';
import { TimelinesService } from '../timelines/timelines.service';
import { publishedPolicyPdfSource } from '../trust-portal/published-policy-pdf';

jest.mock('@db', () => ({
  db: {
    policy: { findFirst: jest.fn(), findMany: jest.fn(), update: jest.fn() },
    policyVersion: { findFirst: jest.fn(), update: jest.fn() },
    member: { findMany: jest.fn(), findFirst: jest.fn() },
    auditLog: { createMany: jest.fn() },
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

type Row = { id: string; pdfUrl: string | null };
type PolicyRow = Row & {
  status: string;
  content: string;
  currentVersionId: string | null;
};

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { db } = require('@db') as {
  db: {
    policy: { findFirst: jest.Mock; findMany: jest.Mock; update: jest.Mock };
    policyVersion: { findFirst: jest.Mock; update: jest.Mock };
    member: { findMany: jest.Mock; findFirst: jest.Mock };
    $transaction: jest.Mock;
  };
};

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { s3Client } = require('../app/s3') as { s3Client: { send: jest.Mock } };

describe('Policy PDF survives the draft upload then publish flow', () => {
  let service: PoliciesService;
  const orgId = 'org_1';
  const policyId = 'pol_1';
  const key = (name: string) => `${orgId}/policies/${policyId}/${name}`;
  let policy: PolicyRow;
  let versions: Map<string, Row & { content: string }>;

  const trustSource = () => {
    const current = policy.currentVersionId
      ? versions.get(policy.currentVersionId) ?? null
      : null;
    return publishedPolicyPdfSource({
      content: policy.content,
      pdfUrl: policy.pdfUrl,
      currentVersion: current,
    });
  };

  beforeEach(async () => {
    jest.clearAllMocks();
    policy = {
      id: policyId,
      status: 'draft',
      content: 'policy content',
      pdfUrl: null,
      currentVersionId: 'ver_1',
    };
    versions = new Map([
      ['ver_1', { id: 'ver_1', pdfUrl: null, content: 'v1 content' }],
    ]);

    db.policy.findFirst.mockImplementation(async () => ({ ...policy }));
    db.policy.findMany.mockImplementation(async () =>
      policy.status === 'draft'
        ? [
            {
              ...policy,
              name: 'Policy',
              frequency: 'yearly',
              currentVersion: policy.currentVersionId
                ? versions.get(policy.currentVersionId)
                : null,
              versions: [...versions.values()],
            },
          ]
        : [],
    );
    db.policy.update.mockImplementation(
      async ({ data }: { data: Partial<PolicyRow> }) => {
        Object.assign(policy, data);
      },
    );
    db.policyVersion.findFirst.mockImplementation(
      async ({ where }: { where: { id: string } }) =>
        versions.get(where.id) ?? null,
    );
    db.policyVersion.update.mockImplementation(
      async ({
        where,
        data,
      }: {
        where: { id: string };
        data: { pdfUrl: string | null };
      }) => {
        const row = versions.get(where.id);
        if (row) row.pdfUrl = data.pdfUrl;
      },
    );
    db.$transaction.mockImplementation(async (ops: Promise<unknown>[]) =>
      Promise.all(ops),
    );
    db.member.findMany.mockResolvedValue([]);
    s3Client.send.mockResolvedValue({});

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

  it('a policy-level confirm on a draft also binds the PDF to the current version', async () => {
    await service.confirmPolicyPdfUploaded(policyId, orgId, {
      s3Key: key('upload.pdf'),
    });

    expect(policy.pdfUrl).toBe(key('upload.pdf'));
    expect(versions.get('ver_1')?.pdfUrl).toBe(key('upload.pdf'));
  });

  it('publishAll copies Policy.pdfUrl into a PDF-less current version, so trust serves it', async () => {
    policy.pdfUrl = key('legacy.pdf');

    await service.publishAll(orgId);

    expect(policy.status).toBe('published');
    expect(versions.get('ver_1')?.pdfUrl).toBe(key('legacy.pdf'));
    expect(trustSource().pdfUrl).toBe(key('legacy.pdf'));
  });

  it('publishAll does not publish a PDF owned by another draft version', async () => {
    policy.pdfUrl = key('v2.pdf');
    versions.set('ver_2', { id: 'ver_2', pdfUrl: key('v2.pdf'), content: 'v2' });

    await service.publishAll(orgId);

    expect(versions.get('ver_1')?.pdfUrl).toBeNull();
    expect(trustSource()).toEqual({ content: 'v1 content', pdfUrl: null });
  });

  it('a draft-version upload on a published policy never changes what trust serves', async () => {
    policy.status = 'published';
    versions.get('ver_1')!.pdfUrl = key('published.pdf');
    versions.set('ver_2', { id: 'ver_2', pdfUrl: null, content: 'v2' });
    const before = trustSource();

    await service.confirmPolicyPdfUploaded(policyId, orgId, {
      s3Key: key('v2-draft.pdf'),
      versionId: 'ver_2',
    });

    expect(versions.get('ver_2')?.pdfUrl).toBe(key('v2-draft.pdf'));
    expect(trustSource()).toEqual(before);
    expect(before.pdfUrl).toBe(key('published.pdf'));
  });

  it.each(['published', 'needs_review'])(
    'refuses a policy-level upload URL while %s',
    async (status) => {
      policy.status = status;
      await expect(
        service.generatePolicyPdfUploadUrl(policyId, orgId, {
          fileName: 'p.pdf',
          fileType: 'application/pdf',
        }),
      ).rejects.toThrow(/published or in-review/);
    },
  );
});
