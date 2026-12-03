import type { Request } from 'express';
import {
  applyLegacyTokenRequestCompat,
  basicAuthorizationHeader,
  mcpLegacyRequestCompat,
  resolveLegacyRewrite,
} from './mcp-legacy-request.middleware';

function fakeRequest(overrides: Partial<Request>): Request {
  return {
    method: 'GET',
    path: '/',
    url: '/',
    headers: {},
    ...overrides,
  } as Request;
}

describe('resolveLegacyRewrite', () => {
  it.each([
    ['/api/auth/mcp/authorize', '/api/auth/oauth2/authorize'],
    ['/api/auth/mcp/token', '/api/auth/oauth2/token'],
    ['/api/auth/mcp/register', '/api/auth/oauth2/register'],
    ['/api/auth/mcp/userinfo', '/api/auth/oauth2/userinfo'],
    ['/api/auth/mcp/token/', '/api/auth/oauth2/token'],
  ])('rewrites %s', (path, expected) => {
    expect(resolveLegacyRewrite({ path })).toBe(expected);
  });

  it.each([
    '/api/auth/mcp/get-session',
    '/api/auth/oauth2/token',
    '/api/auth/get-session',
    '/api/auth/mcp',
    '/v1/people',
  ])('leaves %s alone', (path) => {
    expect(resolveLegacyRewrite({ path })).toBeNull();
  });
});

describe('mcpLegacyRequestCompat', () => {
  it('rewrites the URL and keeps the query string', () => {
    const req = fakeRequest({
      path: '/api/auth/mcp/authorize',
      url: '/api/auth/mcp/authorize?client_id=abc&state=xyz',
    });
    const next = jest.fn();

    mcpLegacyRequestCompat(req, {} as never, next);

    expect(req.url).toBe('/api/auth/oauth2/authorize?client_id=abc&state=xyz');
    expect(next).toHaveBeenCalledWith();
  });

  it('passes an unrelated request through untouched', () => {
    const req = fakeRequest({
      path: '/api/auth/get-session',
      url: '/api/auth/get-session',
    });
    const next = jest.fn();

    mcpLegacyRequestCompat(req, {} as never, next);

    expect(req.url).toBe('/api/auth/get-session');
    expect(next).toHaveBeenCalledWith();
  });
});

describe('basicAuthorizationHeader', () => {
  it('encodes both halves form-urlencoded, as RFC 6749 §2.3.1 and better-auth expect', () => {
    const header = basicAuthorizationHeader({
      clientId: 'client:1',
      clientSecret: 'se%cret',
    });
    const decoded = Buffer.from(
      header.replace('Basic ', ''),
      'base64',
    ).toString('utf8');
    expect(decoded).toBe('client%3A1:se%25cret');
  });
});

describe('applyLegacyTokenRequestCompat', () => {
  it('moves a posted client secret into a Basic header and deletes it from the body', () => {
    const req = fakeRequest({
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: {
        grant_type: 'authorization_code',
        client_id: 'local-gram-client',
        client_secret: 'local-gram-secret',
        code: 'code_1',
      },
    });

    expect(applyLegacyTokenRequestCompat({ req })).toBe(true);
    expect(req.headers.authorization).toBe(
      basicAuthorizationHeader({
        clientId: 'local-gram-client',
        clientSecret: 'local-gram-secret',
      }),
    );
    expect((req.body as Record<string, unknown>).client_secret).toBeUndefined();
  });

  it('keeps an existing Authorization header and its body secret out of the way', () => {
    const req = fakeRequest({
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        authorization: 'Basic abc',
      },
      body: { client_id: 'client_1', client_secret: 'secret' },
    });

    expect(applyLegacyTokenRequestCompat({ req })).toBe(false);
    expect(req.headers.authorization).toBe('Basic abc');
  });

  it('rewrites a JSON body to a form body so the provider accepts it', () => {
    const req = fakeRequest({
      method: 'POST',
      headers: { 'content-type': 'application/json', 'content-length': '42' },
      body: {
        grant_type: 'refresh_token',
        refresh_token: 'rt',
        client_id: 'c',
      },
    });

    expect(applyLegacyTokenRequestCompat({ req })).toBe(true);
    expect(req.headers['content-type']).toBe(
      'application/x-www-form-urlencoded',
    );
    expect(req.headers['content-length']).toBeUndefined();
  });

  it('ignores a request with no parsed body', () => {
    const req = fakeRequest({ method: 'POST', headers: {} });
    expect(applyLegacyTokenRequestCompat({ req })).toBe(false);
  });
});
