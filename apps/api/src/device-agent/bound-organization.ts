import type { AuthenticatedRequest } from '../auth/types';

type BoundOrganizationRequest = Pick<
  AuthenticatedRequest,
  'organizationId' | 'isMcpOAuth'
>;

/**
 * The organization a hosted-MCP OAuth token is confined to. Sessions and
 * service tokens may act across all of the user's organizations; API keys
 * cannot reach these routes.
 */
export function boundOrganizationId(
  request: BoundOrganizationRequest,
): string | undefined {
  if (!request.isMcpOAuth) return undefined;
  return request.organizationId;
}
