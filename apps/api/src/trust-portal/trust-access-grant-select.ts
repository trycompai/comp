import type { Prisma } from '@db';

/**
 * Grant fields safe for trust:read responses. The access token and its expiry
 * are excluded: the token is the reviewer's portal password and is handed out
 * only by the trust:update access-link and resend flows.
 */
export const GRANT_READ_SELECT = {
  id: true,
  accessRequestId: true,
  subjectEmail: true,
  status: true,
  expiresAt: true,
  issuedByMemberId: true,
  revokedAt: true,
  revokedByMemberId: true,
  revokeReason: true,
  createdAt: true,
  updatedAt: true,
} satisfies Prisma.TrustAccessGrantSelect;
