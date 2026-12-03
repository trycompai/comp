/**
 * Round-trips a provider-signed authorization query through the app's parsing,
 * so the API's `verifyOAuthQueryParams` accepts what the consent page sends.
 * The signing helpers are the ones better-auth's oauth-provider uses
 * (node_modules/@better-auth/oauth-provider/dist/{signed-query,utils}-*.mjs).
 */
import { verifyOAuthQueryParams } from '@better-auth/oauth-provider';
import { makeSignature } from 'better-auth/crypto';
import { describe, expect, it } from 'vitest';
import { buildOAuthResumePath, getSignedOAuthQuery, type SearchParams } from './oauth-query';

const SECRET = 'section-03-test-secret';

const ORIGINAL_AUTHORIZE_PARAMS = {
  client_id: 'client_1',
  redirect_uri: 'https://client.example.com/cb?x=1&y=2',
  response_type: 'code',
  scope: 'openid profile email',
  state: 'state+with/special=chars',
};

function canonicalize(params: URLSearchParams): string {
  const canonical = new URLSearchParams();
  const entries = [...params.entries()].sort(([keyA, valueA], [keyB, valueB]) => {
    if (keyA < keyB) return -1;
    if (keyA > keyB) return 1;
    if (valueA < valueB) return -1;
    if (valueA > valueB) return 1;
    return 0;
  });
  for (const [key, value] of entries) canonical.append(key, value);
  return canonical.toString();
}

async function buildSignedQuery(original: Record<string, string>): Promise<string> {
  const params = new URLSearchParams(original);
  params.set('exp', String(Math.floor(Date.now() / 1000) + 600));
  params.set('ba_iat', String(Date.now()));
  for (const name of [...new Set([...params.keys(), 'ba_param'])].sort()) {
    params.append('ba_param', name);
  }
  const signature = await makeSignature(canonicalize(params), SECRET);
  params.set('sig', signature);
  return params.toString();
}

/** The shape Next.js hands a page as `searchParams`. */
function toSearchParams(query: string): SearchParams {
  const searchParams: SearchParams = {};
  for (const [key, value] of new URLSearchParams(query)) {
    const existing = searchParams[key];
    if (existing === undefined) searchParams[key] = value;
    else searchParams[key] = Array.isArray(existing) ? [...existing, value] : [existing, value];
  }
  return searchParams;
}

describe('signed authorization query', () => {
  it('re-serializes the query so the API still verifies the signature', async () => {
    const signedQuery = await buildSignedQuery(ORIGINAL_AUTHORIZE_PARAMS);
    const forwarded = getSignedOAuthQuery(toSearchParams(signedQuery));

    expect(forwarded).not.toBeNull();
    await expect(verifyOAuthQueryParams(forwarded ?? '', SECRET)).resolves.toBe(true);
  });

  it('does not verify a query it re-serialized after tampering', async () => {
    const signedQuery = await buildSignedQuery(ORIGINAL_AUTHORIZE_PARAMS);
    const tampered = toSearchParams(signedQuery);
    tampered.client_id = 'client_2';

    const forwarded = getSignedOAuthQuery(tampered);
    await expect(verifyOAuthQueryParams(forwarded ?? '', SECRET)).resolves.toBe(false);
  });

  it('keeps the authorize parameters byte-identical in the resume path', async () => {
    const signedQuery = await buildSignedQuery(ORIGINAL_AUTHORIZE_PARAMS);
    const resumePath = buildOAuthResumePath(toSearchParams(signedQuery));

    const params = new URLSearchParams(resumePath?.split('?')[1] ?? '');
    expect(params.get('state')).toBe('state+with/special=chars');
    expect(params.get('redirect_uri')).toBe('https://client.example.com/cb?x=1&y=2');
    expect(params.get('scope')).toBe('openid profile email');
    expect(params.get('response_type')).toBe('code');
    expect(params.has('sig')).toBe(false);
  });
});
