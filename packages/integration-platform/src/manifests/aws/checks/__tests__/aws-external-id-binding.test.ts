import { describe, expect, it } from 'bun:test';
import { assumeAwsSession } from '../shared';

const ctxFor = (organizationId: string, externalId: string) =>
  ({
    organizationId,
    credentials: {
      roleArn: 'arn:aws:iam::123456789012:role/x',
      externalId,
      regions: ['us-east-1'],
    },
  }) as unknown as Parameters<typeof assumeAwsSession>[0];

// Without SECURITY_HUB_ROLE_ASSUMER_ARN the in-runtime fallback fails before
// any STS call, so that error proves the External ID check passed.
const withoutRoleAssumer = async (run: () => Promise<void>) => {
  const prev = process.env.SECURITY_HUB_ROLE_ASSUMER_ARN;
  delete process.env.SECURITY_HUB_ROLE_ASSUMER_ARN;
  try {
    await run();
  } finally {
    if (prev !== undefined) process.env.SECURITY_HUB_ROLE_ASSUMER_ARN = prev;
  }
};

describe('assumeAwsSession External ID binding', () => {
  it('leaves org-shaped ids to the DB-backed API check (legacy custom org_ values)', async () => {
    await withoutRoleAssumer(async () => {
      await expect(
        assumeAwsSession(ctxFor('org_b', 'org_legacy_custom')),
      ).rejects.toThrow(/SECURITY_HUB_ROLE_ASSUMER_ARN/);
    });
  });

  it("lets the org's own id through", async () => {
    await withoutRoleAssumer(async () => {
      await expect(
        assumeAwsSession(ctxFor('org_b', 'org_b')),
      ).rejects.toThrow(/SECURITY_HUB_ROLE_ASSUMER_ARN/);
    });
  });

  it('lets a legacy custom External ID through', async () => {
    await withoutRoleAssumer(async () => {
      await expect(
        assumeAwsSession(ctxFor('org_b', 'legacy-custom')),
      ).rejects.toThrow(/SECURITY_HUB_ROLE_ASSUMER_ARN/);
    });
  });
});
