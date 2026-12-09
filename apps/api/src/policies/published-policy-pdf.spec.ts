import type { AuthContext } from '../auth/types';
import { PoliciesController } from './policies.controller';
import type { PoliciesService } from './policies.service';
import type { ActingUserResolver } from '../auth/acting-user.service';
import { publishedPolicyFields } from './published-policy-fields';

const mockDb = {
  policy: { findFirst: jest.fn() },
  policyVersion: { findFirst: jest.fn() },
};

jest.mock('@db', () => ({
  ...jest.requireActual('@prisma/client'),
  get db() {
    return mockDb;
  },
}));
jest.mock('@trycompai/auth', () => ({
  statement: {},
  BUILT_IN_ROLE_PERMISSIONS: {},
}));
jest.mock('@trigger.dev/sdk', () => ({ tasks: { trigger: jest.fn() } }));
jest.mock('../auth/auth.server', () => ({ auth: { api: {} } }));
jest.mock('../app/s3', () => ({
  BUCKET_NAME: 'test',
  s3Client: {},
  getSignedUrl: (_client: unknown, command: { input: { Key: string } }) =>
    Promise.resolve(`https://test.invalid/${command.input.Key}`),
}));

const unpublishedUpload = {
  content: ['body'],
  pdfUrl: 'unpublished-upload.pdf',
  currentVersion: { content: ['published'], pdfUrl: null },
};

describe('published policy PDF for portal-only readers', () => {
  const caller: AuthContext = {
    organizationId: 'org_test',
    authType: 'session',
    isApiKey: false,
    isPlatformAdmin: false,
    userId: 'usr_reader',
    userRoles: ['employee'],
  };
  const controller = new PoliciesController(
    {} as PoliciesService,
    {} as ActingUserResolver,
  );
  const previousBucket = process.env.APP_AWS_BUCKET_NAME;

  beforeAll(() => {
    process.env.APP_AWS_BUCKET_NAME = 'test-bucket';
  });
  afterAll(() => {
    if (previousBucket === undefined) delete process.env.APP_AWS_BUCKET_NAME;
    else process.env.APP_AWS_BUCKET_NAME = previousBucket;
  });
  beforeEach(() => {
    mockDb.policy.findFirst.mockResolvedValue(unpublishedUpload);
    mockDb.policyVersion.findFirst.mockResolvedValue(null);
  });

  it('hides a policy-level PDF when the published version has none', () => {
    expect(publishedPolicyFields({ policy: unpublishedUpload }).pdfUrl).toBeNull();
    expect(
      publishedPolicyFields({ policy: unpublishedUpload, excludeContent: true })
        .pdfUrl,
    ).toBeNull();
  });

  it('falls back to the policy PDF for legacy policies without versions', () => {
    expect(
      publishedPolicyFields({
        policy: { pdfUrl: 'legacy.pdf', currentVersion: null },
      }).pdfUrl,
    ).toBe('legacy.pdf');
  });

  it('returns no URL from both PDF endpoints for a scoped reader', async () => {
    const readable = ['pol_eng'];
    const signed = await controller.getPdfSignedUrl(
      'pol_eng', 'org_test', caller, undefined, readable,
    );
    expect(signed.url).toBeNull();
    const plain = await controller.getPdfUrl(
      'pol_eng', 'org_test', caller, undefined, readable,
    );
    expect(plain.url).toBeNull();
  });

  it('keeps the policy PDF for app users', async () => {
    const signed = await controller.getPdfSignedUrl(
      'pol_eng', 'org_test', caller, undefined, undefined,
    );
    expect(signed.url).toBe('https://test.invalid/unpublished-upload.pdf');
    const plain = await controller.getPdfUrl(
      'pol_eng', 'org_test', caller, undefined, undefined,
    );
    expect(plain.url).toBe('https://test.invalid/unpublished-upload.pdf');
  });
});
