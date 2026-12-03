import { describe, expect, it } from 'vitest';
import {
  buildOAuthResumePath,
  getSearchParam,
  getSignedOAuthQuery,
  toMagicLinkCallbackURL,
} from './oauth-query';

const SIGNED_QUERY = {
  client_id: 'client_1',
  redirect_uri: 'https://client.example.com/cb',
  response_type: 'code',
  scope: 'openid profile',
  state: 'xyz',
  exp: '1764800000',
  ba_iat: '1764796400000',
  ba_param: [
    'ba_iat',
    'client_id',
    'exp',
    'redirect_uri',
    'response_type',
    'scope',
    'sig',
    'state',
  ],
  sig: 'signature',
};

describe('getSignedOAuthQuery', () => {
  it('returns the whole query when the provider signed it', () => {
    const query = getSignedOAuthQuery(SIGNED_QUERY);

    expect(query).not.toBeNull();
    const params = new URLSearchParams(query ?? '');
    expect(params.get('client_id')).toBe('client_1');
    expect(params.get('state')).toBe('xyz');
    expect(params.get('sig')).toBe('signature');
    expect(params.getAll('ba_param')).toEqual(SIGNED_QUERY.ba_param);
  });

  it.each([
    ['no signature', { client_id: 'client_1' }],
    ['an empty signature', { client_id: 'client_1', sig: '' }],
    ['a repeated signature', { client_id: 'client_1', sig: ['a', 'b'] }],
  ])('returns null for %s', (_label, searchParams) => {
    expect(getSignedOAuthQuery(searchParams)).toBeNull();
  });
});

describe('buildOAuthResumePath', () => {
  it('keeps the authorize parameters and drops the signing metadata', () => {
    expect(buildOAuthResumePath({ ...SIGNED_QUERY, prompt: 'consent' })).toBe(
      '/api/auth/oauth2/authorize?client_id=client_1' +
        '&redirect_uri=https%3A%2F%2Fclient.example.com%2Fcb' +
        '&response_type=code&scope=openid+profile&state=xyz&prompt=consent',
    );
  });

  it('drops a login prompt that the sign-in just satisfied and keeps the rest', () => {
    const path = buildOAuthResumePath({ ...SIGNED_QUERY, prompt: 'login consent' });

    expect(new URLSearchParams(path?.split('?')[1] ?? '').get('prompt')).toBe('consent');
  });

  it('drops the prompt parameter when login was its only value', () => {
    const path = buildOAuthResumePath({ ...SIGNED_QUERY, prompt: 'login' });

    expect(new URLSearchParams(path?.split('?')[1] ?? '').has('prompt')).toBe(false);
  });

  it('drops max_age, which the sign-in has just satisfied', () => {
    // The provider refuses a session created by this sign-in when max_age is 0
    // and sends the browser back to /auth, losing the authorization. It drops
    // max_age itself after a fresh sign-in (utils-*.mjs:805-809,821-824).
    const path = buildOAuthResumePath({ ...SIGNED_QUERY, max_age: '0' });

    expect(new URLSearchParams(path?.split('?')[1] ?? '').has('max_age')).toBe(false);
  });

  it('returns null when the page was not opened by the provider', () => {
    expect(buildOAuthResumePath({ client_id: 'client_1' })).toBeNull();
  });
});

describe('toMagicLinkCallbackURL', () => {
  const PARAMS = {
    ...SIGNED_QUERY,
    redirect_uri: 'https://client.example.test/cb?x=1&y=2',
    state: 'a+b%c&d=e',
  };

  it('is the resume path once the magic-link plugin has decoded it again', () => {
    const resumePath = buildOAuthResumePath(PARAMS);
    if (resumePath === null) throw new Error('the signed query should resume');

    // better-auth 1.7.7 parses the query, then decodeURIComponent()s the whole
    // callbackURL (magic-link/index.mjs:136,162) and parses it as a URL.
    const intended = new URL(resumePath, 'https://api.example.test');
    const actual = new URL(
      decodeURIComponent(toMagicLinkCallbackURL(resumePath)),
      'https://api.example.test',
    );

    expect(actual.pathname).toBe('/api/auth/oauth2/authorize');
    expect(actual.searchParams.get('state')).toBe('a+b%c&d=e');
    expect([...actual.searchParams.keys()]).toEqual([...intended.searchParams.keys()]);
    expect(actual.searchParams.toString()).toBe(intended.searchParams.toString());
  });

  it('leaves a path without a query alone', () => {
    expect(toMagicLinkCallbackURL('/api/auth/oauth2/authorize')).toBe(
      '/api/auth/oauth2/authorize',
    );
  });
});

describe('getSearchParam', () => {
  it('returns a single value', () => {
    expect(getSearchParam({ inviteCode: 'inv_1' }, 'inviteCode')).toBe('inv_1');
  });

  it.each([[{ inviteCode: ['a', 'b'] }], [{ inviteCode: '' }], [{}]])(
    'returns undefined for %p',
    (searchParams) => {
      expect(getSearchParam(searchParams, 'inviteCode')).toBeUndefined();
    },
  );
});
