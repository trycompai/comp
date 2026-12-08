const mockFindUnique = jest.fn();
jest.mock('@db', () => ({
  db: { organization: { findUnique: mockFindUnique } },
}));

const mockSend = jest.fn();
jest.mock('@aws-sdk/client-sts', () => ({
  STSClient: jest.fn().mockImplementation(() => ({ send: mockSend })),
  AssumeRoleCommand: jest.fn().mockImplementation((input: unknown) => ({
    input,
  })),
}));

import { AWSSecurityService } from './aws-security.service';
import { AwsExternalIdNotBoundError } from '../../integration-platform/utils/aws-external-id-binding';

const ROLE_ARN = 'arn:aws:iam::123456789012:role/CompAudit';

const credsWith = (externalId: string) => ({
  roleArn: ROLE_ARN,
  remediationRoleArn: 'arn:aws:iam::123456789012:role/CompRemediation',
  externalId,
  regions: ['us-east-1'],
});

describe('AWSSecurityService External ID binding', () => {
  const service = new AWSSecurityService();

  beforeEach(() => {
    jest.clearAllMocks();
    process.env.SECURITY_HUB_ROLE_ASSUMER_ARN =
      'arn:aws:iam::999999999999:role/roleAssumer';
    mockSend.mockResolvedValue({
      Credentials: {
        AccessKeyId: 'AKIA',
        SecretAccessKey: 'secret',
        SessionToken: 'token',
      },
    });
    mockFindUnique.mockImplementation(
      ({ where }: { where: { id: string } }) =>
        Promise.resolve(where.id === 'org_a' ? { id: 'org_a' } : null),
    );
  });

  describe("connection in org B holding org A's id", () => {
    const creds = credsWith('org_a');

    it('refuses the scan before STS', async () => {
      await expect(
        service.scanSecurityFindings(creds, {}, undefined, 'comp_scanners', 'org_b'),
      ).rejects.toThrow(AwsExternalIdNotBoundError);
      expect(mockSend).not.toHaveBeenCalled();
    });

    it('refuses the check session before STS', async () => {
      await expect(
        service.resolveRoleSession(creds, {}, 'org_b'),
      ).rejects.toThrow(AwsExternalIdNotBoundError);
      expect(mockSend).not.toHaveBeenCalled();
    });

    it('refuses remediation before STS', async () => {
      await expect(
        service.assumeRemediationRole(creds, 'us-east-1', 'org_b'),
      ).rejects.toThrow(AwsExternalIdNotBoundError);
      expect(mockSend).not.toHaveBeenCalled();
    });

    it('refuses service detection before STS', async () => {
      await expect(
        service.detectActiveServices(creds, {}, 'org_b'),
      ).rejects.toThrow(AwsExternalIdNotBoundError);
      expect(mockSend).not.toHaveBeenCalled();
    });
  });

  it("assumes with the org's own id", async () => {
    await expect(
      service.resolveRoleSession(credsWith('org_b'), {}, 'org_b'),
    ).resolves.toEqual({
      accessKeyId: 'AKIA',
      secretAccessKey: 'secret',
      sessionToken: 'token',
    });
    expect(mockSend).toHaveBeenCalledTimes(2);
    expect(mockFindUnique).not.toHaveBeenCalled();
  });

  it('assumes with a legacy custom External ID', async () => {
    await expect(
      service.assumeRemediationRole(
        credsWith('legacy-custom'),
        'us-east-1',
        'org_b',
      ),
    ).resolves.toMatchObject({ accessKeyId: 'AKIA' });
    expect(mockSend).toHaveBeenCalledTimes(2);
  });

  it('assumes with an org-like value that is no organization', async () => {
    await expect(
      service.resolveRoleSession(credsWith('org_unknown'), {}, 'org_b'),
    ).resolves.toMatchObject({ accessKeyId: 'AKIA' });
    expect(mockSend).toHaveBeenCalledTimes(2);
  });
});
