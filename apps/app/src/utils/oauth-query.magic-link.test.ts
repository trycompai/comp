/**
 * The real better-auth 1.7.7 magic-link plugin, end to end: the resume path
 * built here goes into the emailed callbackURL and comes back out of the verify
 * redirect unchanged.
 *
 * This pins the workaround in `toMagicLinkCallbackURL`. 1.7.7's verify endpoint
 * decodes the callbackURL one extra time (magic-link/index.mjs:136,162), which
 * is why the callback carries an extra encoding layer. When a later better-auth
 * removes that decode (upstream 1.7.8, #11174), this test fails — then delete
 * the extra layer, not the test.
 */
import { betterAuth } from 'better-auth';
import { memoryAdapter } from 'better-auth/adapters/memory';
import { magicLink } from 'better-auth/plugins';
import { describe, expect, it } from 'vitest';
import {
  buildOAuthResumePath,
  toMagicLinkCallbackURL,
  type SearchParams,
} from './oauth-query';

const BASE_URL = 'https://api.example.test';
const SECRET = 'section-04-magic-link-round-trip-secret';

const AUTHORIZE_PARAMS: SearchParams = {
  client_id: 'client_1',
  redirect_uri: 'https://client.example.test/cb?x=1&y=2',
  response_type: 'code',
  scope: 'openid profile',
  state: 'a+b%c&d=e',
  prompt: 'consent',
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

function createAuth(emailed: string[]) {
  return betterAuth({
    baseURL: BASE_URL,
    secret: SECRET,
    database: memoryAdapter({ user: [], session: [], account: [], verification: [] }),
    plugins: [
      magicLink({
        storeToken: 'hashed',
        sendMagicLink: async ({ url }) => {
          emailed.push(url);
        },
      }),
    ],
  });
}

async function requestMagicLink(auth: ReturnType<typeof createAuth>, callbackURL: string) {
  return auth.handler(
    new Request(`${BASE_URL}/api/auth/sign-in/magic-link`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: BASE_URL },
      body: JSON.stringify({ email: 'worker@acme.test', callbackURL }),
    }),
  );
}

describe('magic-link sign-in resumes the authorize request', () => {
  it('returns the browser to the intended authorize path', async () => {
    const emailed: string[] = [];
    const auth = createAuth(emailed);
    const resumePath = buildOAuthResumePath(AUTHORIZE_PARAMS);
    if (resumePath === null) throw new Error('the signed query should resume');

    const signIn = await requestMagicLink(auth, toMagicLinkCallbackURL(resumePath));
    expect(signIn.status).toBe(200);
    expect(emailed).toHaveLength(1);

    const verify = await auth.handler(new Request(emailed[0]));
    expect(verify.status).toBe(302);

    const location = verify.headers.get('location') ?? '';
    const resumed = new URL(location);
    expect(resumed.pathname).toBe('/api/auth/oauth2/authorize');
    expect(resumed.searchParams.get('state')).toBe('a+b%c&d=e');
    expect(resumed.searchParams.get('redirect_uri')).toBe(
      'https://client.example.test/cb?x=1&y=2',
    );
    expect(resumed.searchParams.get('scope')).toBe('openid profile');
    expect(resumed.searchParams.get('prompt')).toBe('consent');
    expect(resumed.searchParams.has('sig')).toBe(false);

    // Byte-for-byte the resume path, modulo the space/plus spelling the URL
    // serializer normalizes: same path, same parameters, same values, in order.
    const intended = new URL(resumePath, BASE_URL);
    expect(resumed.pathname).toBe(intended.pathname);
    expect(resumed.searchParams.toString()).toBe(intended.searchParams.toString());
  });
});
