import { db } from '@db';
import { TrustAccessService } from './trust-access.service';
import { GRANT_READ_SELECT } from './trust-access-grant-select';

jest.mock('@db', () => ({
  db: {
    trustAccessRequest: { findFirst: jest.fn() },
    trustAccessGrant: { updateMany: jest.fn(), findMany: jest.fn() },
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
  trustAccessRequest: { findFirst: jest.Mock };
  trustAccessGrant: { updateMany: jest.Mock; findMany: jest.Mock };
};

describe('TrustAccessService grant reads (trust:read)', () => {
  type Deps = ConstructorParameters<typeof TrustAccessService>;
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

  it('never selects the grant access token', () => {
    expect(GRANT_READ_SELECT).not.toHaveProperty('accessToken');
    expect(GRANT_READ_SELECT).not.toHaveProperty('accessTokenExpiresAt');
  });

  it('listGrants selects only allow-listed grant fields', async () => {
    mockDb.trustAccessGrant.findMany.mockResolvedValue([]);

    await service.listGrants('org_1');

    const args = mockDb.trustAccessGrant.findMany.mock.calls[0][0];
    expect(args.include).toBeUndefined();
    expect(args.select).toMatchObject(GRANT_READ_SELECT);
    expect(args.select).not.toHaveProperty('accessToken');
  });

  it('getAccessRequest embeds the grant without its access token', async () => {
    mockDb.trustAccessRequest.findFirst.mockResolvedValue({ id: 'tar_1' });

    await service.getAccessRequest('org_1', 'tar_1');

    const args = mockDb.trustAccessRequest.findFirst.mock.calls[0][0];
    expect(args.include.grant).toEqual({ select: GRANT_READ_SELECT });
  });
});
