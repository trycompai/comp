import { getSearchParam, getSignedOAuthQuery, type SearchParams } from '@/utils/oauth-query';

/**
 * How the browser arrived at the consent page.
 *
 * `signed`: better-auth 1.7 redirected with the signed authorization query, so
 * the request is read and answered with `oauth_query`.
 * `code`: better-auth 1.6 redirected with an opaque consent code.
 */
export type ConsentRequest =
  { kind: 'signed'; oauthQuery: string } | { kind: 'code'; consentCode: string };

/**
 * Reads the single handle the consent page was opened with. Returns null when
 * the page carries neither handle, or both (which is never legitimate).
 */
export function readConsentRequest(searchParams: SearchParams): ConsentRequest | null {
  const signedQuery = getSignedOAuthQuery(searchParams);
  const carriesConsentCode = searchParams.consent_code !== undefined;

  if (signedQuery && carriesConsentCode) return null;
  if (signedQuery) return { kind: 'signed', oauthQuery: signedQuery };

  const consentCode = getSearchParam(searchParams, 'consent_code');
  return consentCode ? { kind: 'code', consentCode } : null;
}

/** API path that loads the pending authorization for a consent request. */
export function getPendingConsentPath(request: ConsentRequest): string {
  const parameter =
    request.kind === 'signed'
      ? `oauth_query=${encodeURIComponent(request.oauthQuery)}`
      : `consent_code=${encodeURIComponent(request.consentCode)}`;
  return `/v1/auth/oauth-consent?${parameter}`;
}
