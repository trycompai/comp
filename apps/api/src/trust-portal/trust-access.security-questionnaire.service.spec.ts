import { db } from '@db';
import { TrustAccessService } from './trust-access.service';

jest.mock('@db', () => ({
  db: {
    trust: {
      findUnique: jest.fn(),
      findFirst: jest.fn(),
    },
  },
  Prisma: {},
  TrustFramework: {},
}));

jest.mock('../app/s3', () => ({
  APP_AWS_ORG_ASSETS_BUCKET: 'org-assets',
  s3Client: { send: jest.fn() },
  getSignedUrl: jest.fn(),
}));

const mockDb = db as unknown as {
  trust: { findUnique: jest.Mock; findFirst: jest.Mock };
};

type Deps = ConstructorParameters<typeof TrustAccessService>;

describe('TrustAccessService.getPublicSecurityQuestionnaireEnabled', () => {
  const service = new TrustAccessService(
    {} as Deps[0],
    {} as Deps[1],
    {} as Deps[2],
    {} as Deps[3],
    {} as Deps[4],
  );

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('resolves by friendlyUrl first', async () => {
    mockDb.trust.findFirst.mockResolvedValue({
      securityQuestionnaireEnabled: false,
    });

    const result = await service.getPublicSecurityQuestionnaireEnabled('acme');

    expect(result).toBe(false);
    expect(mockDb.trust.findFirst).toHaveBeenCalledTimes(1);
    expect(mockDb.trust.findFirst).toHaveBeenNthCalledWith(1, {
      where: { friendlyUrl: 'acme', status: 'published' },
      select: { securityQuestionnaireEnabled: true },
    });
  });

  it('falls back to organizationId when friendlyUrl does not match', async () => {
    mockDb.trust.findFirst
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ securityQuestionnaireEnabled: false });

    const result =
      await service.getPublicSecurityQuestionnaireEnabled('org_123');

    expect(result).toBe(false);
    expect(mockDb.trust.findFirst).toHaveBeenNthCalledWith(2, {
      where: { organizationId: 'org_123', status: 'published' },
      select: { securityQuestionnaireEnabled: true },
    });
  });

  it('returns true when the flag is enabled', async () => {
    mockDb.trust.findFirst.mockResolvedValue({
      securityQuestionnaireEnabled: true,
    });

    await expect(
      service.getPublicSecurityQuestionnaireEnabled('acme'),
    ).resolves.toBe(true);
  });

  it('defaults to disabled when the portal cannot be resolved', async () => {
    mockDb.trust.findFirst.mockResolvedValue(null);

    await expect(
      service.getPublicSecurityQuestionnaireEnabled('unknown'),
    ).resolves.toBe(false);
  });
});

describe('TrustAccessService.isSecurityQuestionnaireEnabledForOrganization', () => {
  const service = new TrustAccessService(
    {} as Deps[0],
    {} as Deps[1],
    {} as Deps[2],
    {} as Deps[3],
    {} as Deps[4],
  );

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('is off for an organization without a trust row', async () => {
    mockDb.trust.findUnique.mockResolvedValue(null);

    await expect(
      service.isSecurityQuestionnaireEnabledForOrganization('org_1'),
    ).resolves.toBe(false);
  });

  it('is on only when the organization turned it on', async () => {
    mockDb.trust.findUnique.mockResolvedValue({
      securityQuestionnaireEnabled: true,
    });

    await expect(
      service.isSecurityQuestionnaireEnabledForOrganization('org_1'),
    ).resolves.toBe(true);
  });
});
