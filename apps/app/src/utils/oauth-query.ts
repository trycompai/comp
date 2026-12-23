/**
 * Helpers for the signed OAuth authorization query that better-auth's
 * oauth-provider appends when it redirects the browser to the login or consent
 * page (1.7+).
 *
 * The query carries the original authorize parameters plus `exp`, `ba_iat`, a
 * repeated `ba_param` list naming the signed parameters and `sig`; `ba_pl` is
 * added when the provider cleared a post-login prompt for one session. See
 * node_modules/@better-auth/oauth-provider/dist/signed-query-*.mjs and
 * authorize-*.mjs (redirectWithPromptCode / signParams).
 *
 * 1.6 and older redirected with an opaque `consent_code` instead, which the
 * consent page still has to accept while an old API is deployed.
 */

export type SearchParams = Record<string, string | string[] | undefined>;

const AUTHORIZE_PATH = '/api/auth/oauth2/authorize';

/** Parameters that only exist to sign and scope the handoff, not the request. */
const SIGNED_QUERY_METADATA_PARAMS = ['exp', 'ba_iat', 'ba_pl', 'ba_param'];

export function getSearchParam(searchParams: SearchParams, name: string): string | undefined {
  const value = searchParams[name];
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

/**
 * The signed query string (without the leading `?`) when the page was opened
 * by the provider, otherwise null.
 */
export function getSignedOAuthQuery(searchParams: SearchParams): string | null {
  if (!getSearchParam(searchParams, 'sig')) return null;
  return serialize(searchParams, () => true);
}

/**
 * Path, relative to the API origin, that re-runs the pending authorization.
 *
 * Used as the sign-in callbackURL on the login page: once the browser holds a
 * session, authorize either issues the code or redirects to the consent page.
 * Only the original authorize parameters are kept, and the requirements a
 * fresh sign-in has just satisfied — a `login` prompt and `max_age` — are
 * dropped the same way the provider drops them when it resumes the request
 * itself. Keeping `max_age` would fail the age test for the session the
 * sign-in just created (a `max_age=0` request can never pass it) and send the
 * browser back to /auth with the authorization lost.
 */
export function buildOAuthResumePath(searchParams: SearchParams): string | null {
  if (!getSignedOAuthQuery(searchParams)) return null;
  const query = serialize(
    searchParams,
    (key) => key !== 'sig' && !SIGNED_QUERY_METADATA_PARAMS.includes(key),
  );
  const params = new URLSearchParams(query);
  removePromptValue(params, 'login');
  params.delete('max_age');
  const resumeQuery = params.toString();
  return resumeQuery ? `${AUTHORIZE_PATH}?${resumeQuery}` : AUTHORIZE_PATH;
}

function serialize(searchParams: SearchParams, keep: (key: string) => boolean): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(searchParams)) {
    if (value === undefined || !keep(key)) continue;
    for (const item of Array.isArray(value) ? value : [value]) {
      params.append(key, item);
    }
  }
  return params.toString();
}

function removePromptValue(params: URLSearchParams, prompt: string): void {
  const prompts = params.get('prompt')?.split(' ') ?? [];
  const remaining = prompts.filter((value) => value !== prompt);
  if (remaining.length === prompts.length) return;
  if (remaining.length > 0) {
    params.set('prompt', remaining.join(' '));
    return;
  }
  params.delete('prompt');
}
