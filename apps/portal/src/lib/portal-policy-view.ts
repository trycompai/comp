import type { Prisma } from '@db';
import type { portalPolicySelect } from './portal-policy-access';
import type { PortalMember, PortalPolicy } from './portal-policy-types';

type PortalPolicyRow = Prisma.PolicyGetPayload<{ select: typeof portalPolicySelect }>;

/** Builds the client-safe policy view for one member from a portal policy row. */
export function toPortalPolicyView({
  policy,
  memberId,
}: {
  policy: PortalPolicyRow;
  memberId: string;
}): PortalPolicy {
  const version = policy.currentVersion;
  return {
    id: policy.id,
    organizationId: policy.organizationId,
    name: policy.name,
    description: policy.description,
    status: policy.status,
    displayFormat: policy.displayFormat,
    updatedAt: policy.updatedAt,
    content: version ? version.content : policy.content,
    pdfUrl: version ? version.pdfUrl : policy.pdfUrl,
    versionId: version?.id ?? null,
    isAccepted: policy.signedBy.includes(memberId),
  };
}

export function toPortalMember(member: PortalMember): PortalMember {
  return { id: member.id, organizationId: member.organizationId };
}
