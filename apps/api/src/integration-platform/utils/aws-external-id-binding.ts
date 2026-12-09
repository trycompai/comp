import { BadRequestException } from '@nestjs/common';
import { db } from '@db';

export class AwsExternalIdNotBoundError extends Error {
  constructor(organizationId: string) {
    super(
      `This AWS connection's External ID belongs to another Comp AI organization. Set the External ID to your organization ID (${organizationId}) in the role's trust policy and on the connection.`,
    );
    this.name = 'AwsExternalIdNotBoundError';
  }
}

/**
 * Refuses to assume a customer role with an External ID that is another
 * organization's id, so a connection in org B cannot reuse org A's role ARN
 * and External ID (confused deputy). Call it before every STS AssumeRole with
 * the organizationId of the connection row.
 *
 * Legacy connections may hold a custom External ID that the customer chose
 * (earlier setup text allowed it); those stay allowed.
 */
export async function assertAwsExternalIdBoundToOrg({
  externalId,
  organizationId,
}: {
  externalId: string;
  organizationId: string;
}): Promise<void> {
  const value = externalId.trim();
  if (value === organizationId) return;
  if (!value.startsWith('org_')) return;

  const otherOrg = await db.organization.findUnique({
    where: { id: value },
    select: { id: true },
  });
  if (otherOrg) throw new AwsExternalIdNotBoundError(organizationId);
}

/**
 * Run before handing stored credentials to the manifest checks: the package
 * has no database, so this is where another org's id is refused for checks.
 */
export async function assertCheckCredentialsBoundToOrg({
  providerSlug,
  credentials,
  organizationId,
}: {
  providerSlug: string;
  credentials: Record<string, unknown>;
  organizationId: string;
}): Promise<void> {
  if (providerSlug !== 'aws') return;
  const { externalId } = credentials;
  if (typeof externalId !== 'string' || externalId.trim() === '') return;
  try {
    await assertAwsExternalIdBoundToOrg({ externalId, organizationId });
  } catch (error) {
    if (error instanceof AwsExternalIdNotBoundError) {
      throw new BadRequestException(error.message);
    }
    throw error;
  }
}
