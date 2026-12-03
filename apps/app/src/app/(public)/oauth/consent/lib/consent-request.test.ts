import { describe, expect, it } from 'vitest';
import { getPendingConsentPath, readConsentRequest } from './consent-request';

const SIGNED_HANDLE = {
  client_id: 'client_1',
  redirect_uri: 'https://client.example.com/cb',
  state: 'xyz',
  exp: '1764800000',
  ba_iat: '1764796400000',
  ba_param: ['ba_iat', 'client_id', 'exp', 'redirect_uri', 'sig', 'state'],
  sig: 'signature',
};

describe('readConsentRequest', () => {
  it('reads the signed authorization query from the 1.7 redirect', () => {
    const request = readConsentRequest(SIGNED_HANDLE);

    expect(request?.kind).toBe('signed');
    expect(request?.kind === 'signed' && new URLSearchParams(request.oauthQuery).get('sig')).toBe(
      'signature',
    );
  });

  it('reads the consent code from the 1.6 redirect', () => {
    expect(readConsentRequest({ consent_code: 'code_1', client_id: 'client_1' })).toEqual({
      kind: 'code',
      consentCode: 'code_1',
    });
  });

  it('refuses a request that carries both handles', () => {
    expect(readConsentRequest({ ...SIGNED_HANDLE, consent_code: 'code_1' })).toBeNull();
  });

  it.each([
    ['an empty signature', { consent_code: 'code_1', sig: '' }],
    ['a repeated signature', { consent_code: 'code_1', sig: ['a', 'b'] }],
  ])('counts %s as a supplied signed handle', (_label, searchParams) => {
    // A malformed signature still means the page was opened as a signed
    // handoff, so a consent code alongside it is ambiguous, never authoritative.
    expect(readConsentRequest(searchParams)).toBeNull();
  });

  it.each([
    ['no handle', { client_id: 'client_1' }],
    ['an empty signature and no code', { sig: '' }],
    ['a repeated signature and no code', { sig: ['a', 'b'] }],
    ['a repeated consent code', { consent_code: ['a', 'b'] }],
    ['an empty consent code', { consent_code: '' }],
  ])('refuses %s', (_label, searchParams) => {
    expect(readConsentRequest(searchParams)).toBeNull();
  });
});

describe('getPendingConsentPath', () => {
  it('passes the signed query URL-encoded', () => {
    const request = readConsentRequest(SIGNED_HANDLE);

    expect(request && getPendingConsentPath(request)).toBe(
      `/v1/auth/oauth-consent?oauth_query=${encodeURIComponent('client_id=client_1&redirect_uri=https%3A%2F%2Fclient.example.com%2Fcb&state=xyz&exp=1764800000&ba_iat=1764796400000&ba_param=ba_iat&ba_param=client_id&ba_param=exp&ba_param=redirect_uri&ba_param=sig&ba_param=state&sig=signature')}`,
    );
  });

  it('passes the consent code URL-encoded', () => {
    expect(getPendingConsentPath({ kind: 'code', consentCode: 'code 1' })).toBe(
      '/v1/auth/oauth-consent?consent_code=code%201',
    );
  });
});
