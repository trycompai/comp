import { db } from '@db';
import type { AttachmentsService } from '../attachments/attachments.service';
import type { NdaPdfService } from './nda-pdf.service';
import type { PolicyPdfRendererService } from './policy-pdf-renderer.service';
import type { TrustEmailService } from './email.service';
import type { TrustCustomFrameworkService } from './trust-custom-framework.service';
import { publishedPolicyPdfSource } from './published-policy-pdf';
import { TrustAccessService } from './trust-access.service';

jest.mock('@trigger.dev/sdk', () => ({ tasks: { trigger: jest.fn() } }));

jest.mock('@db', () => ({
  db: { policy: { findFirst: jest.fn() } },
  Prisma: {},
  TrustFramework: {},
}));

jest.mock('../app/s3', () => ({
  APP_AWS_ORG_ASSETS_BUCKET: 'org-assets',
  s3Client: { send: jest.fn() },
  getSignedUrl: jest.fn(),
}));

const mockDb = db as unknown as { policy: { findFirst: jest.Mock } };

const publishedContent = [{ type: 'paragraph', text: 'published' }];
const draftPdfKey = 'org_1/policies/pol_1/v2-draft.pdf';

describe('publishedPolicyPdfSource', () => {
  it('ignores Policy.pdfUrl when the published version has no PDF (draft upload on the mirror)', () => {
    expect(
      publishedPolicyPdfSource({
        content: [],
        pdfUrl: draftPdfKey,
        currentVersion: { content: publishedContent, pdfUrl: null },
      }),
    ).toEqual({ content: publishedContent, pdfUrl: null });
  });

  it("serves the published version's own PDF", () => {
    expect(
      publishedPolicyPdfSource({
        content: [],
        pdfUrl: draftPdfKey,
        currentVersion: { content: publishedContent, pdfUrl: 'v1.pdf' },
      }).pdfUrl,
    ).toBe('v1.pdf');
  });

  it('uses Policy.pdfUrl only for legacy rows with no current version', () => {
    expect(
      publishedPolicyPdfSource({
        content: publishedContent,
        pdfUrl: 'legacy.pdf',
        currentVersion: null,
      }),
    ).toEqual({ content: publishedContent, pdfUrl: 'legacy.pdf' });
  });
});

describe('TrustAccessService.downloadPolicyByAccessToken published PDF source', () => {
  const getObjectBuffer = jest.fn();
  const renderPoliciesPdfBuffer = jest.fn(() => Buffer.from('rendered'));
  const watermarkExistingPdf = jest.fn(async (buf: Buffer) => buf);

  const service = new TrustAccessService(
    { watermarkExistingPdf } as unknown as NdaPdfService,
    {} as unknown as TrustEmailService,
    {
      getObjectBuffer,
      uploadToS3: jest.fn(async () => 'key'),
      getPresignedDownloadUrlWithFilename: jest.fn(async () => 'https://signed'),
    } as unknown as AttachmentsService,
    { renderPoliciesPdfBuffer } as unknown as PolicyPdfRendererService,
    {} as unknown as TrustCustomFrameworkService,
  );

  beforeEach(() => {
    jest.clearAllMocks();
    jest
      .spyOn(
        service as unknown as { validateAccessToken: () => Promise<unknown> },
        'validateAccessToken',
      )
      .mockResolvedValue({
        id: 'grant_1',
        subjectEmail: 'visitor@example.com',
        accessRequest: {
          organizationId: 'org_1',
          name: 'Visitor',
          organization: { primaryColor: null },
        },
      });
  });

  it('renders published content instead of a draft PDF left in Policy.pdfUrl', async () => {
    mockDb.policy.findFirst.mockResolvedValue({
      id: 'pol_1',
      name: 'Access Control',
      content: [],
      pdfUrl: draftPdfKey,
      currentVersion: { content: publishedContent, pdfUrl: null },
    });

    await service.downloadPolicyByAccessToken('tok', 'pol_1');

    expect(getObjectBuffer).not.toHaveBeenCalled();
    expect(renderPoliciesPdfBuffer).toHaveBeenCalledWith(
      [{ name: 'Access Control', content: publishedContent }],
      undefined,
      null,
    );
  });
});
