import type { Member, Policy } from '@db';

/** The member fields client components need: identifiers only. */
export type PortalMember = Pick<Member, 'id' | 'organizationId'>;

/**
 * Only published employee-facing fields may cross the server/client boundary.
 * Content and PDF are the published version's; acknowledgment is a boolean for
 * the viewing member, never the list of other members who signed.
 */
export type PortalPolicy = Pick<
  Policy,
  'id' | 'organizationId' | 'name' | 'description' | 'status' | 'displayFormat' | 'updatedAt'
> & {
  content: Policy['content'];
  pdfUrl: string | null;
  versionId: string | null;
  isAccepted: boolean;
};
