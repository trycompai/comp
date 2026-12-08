/**
 * The organization a page URL names (`/<orgId>/...`, `/onboarding/<orgId>`,
 * `/upgrade/<orgId>`, `/setup/loading/<orgId>`).
 *
 * API calls made for a page send it as `X-Organization-Id`, so they act on the
 * organization the user is looking at. Without it the API uses the session's
 * active organization, which another tab can switch. The API still requires an
 * active membership in the named organization.
 */
export function organizationIdFromPath(pathname: string): string | undefined {
  return pathname.match(
    /^\/(?:onboarding\/|upgrade\/|setup\/loading\/)?(org_[A-Za-z0-9]+)(?:\/|$)/,
  )?.[1];
}

/**
 * Request header the proxy sets from the page URL for server-side API calls.
 * The proxy overwrites any value the browser sent. The proxy does not run on
 * `/api/*` routes: there, page code sends the header itself (for example
 * publish-all). Either way the API acts on it only for an active member.
 */
export const URL_ORGANIZATION_HEADER = 'x-url-organization-id';
