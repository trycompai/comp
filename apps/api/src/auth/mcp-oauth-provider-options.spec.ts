jest.mock('better-auth/crypto', () => ({
  symmetricEncrypt: ({ data }: { key: string; data: string }) =>
    Promise.resolve(`encrypted:${data}`),
  symmetricDecrypt: ({ data }: { key: string; data: string }) =>
    Promise.resolve(data.replace(/^encrypted:/, '')),
}));

import {
  decryptMcpClientSecret,
  encryptMcpClientSecret,
  LEGACY_PLAINTEXT_PREFIX,
} from './mcp-client-secret';
import {
  buildMcpOAuthProviderOptions,
  MCP_OAUTH_MODEL_NAMES,
  resolveMcpOAuthIssuer,
  resolveMcpOAuthPages,
  resolveMcpResource,
} from './mcp-oauth-provider-options';

describe('resolveMcpResource', () => {
  it('prefers MCP_RESOURCE_URL', () => {
    expect(
      resolveMcpResource({
        env: {
          MCP_RESOURCE_URL: 'https://mcp.trycomp.ai',
          BASE_URL: 'https://api.trycomp.ai',
        },
      }),
    ).toBe('https://mcp.trycomp.ai');
  });

  it('falls back to BASE_URL, which is what the 1.6 provider advertised', () => {
    expect(
      resolveMcpResource({ env: { BASE_URL: 'https://api.trycomp.ai/' } }),
    ).toBe('https://api.trycomp.ai');
  });

  it('falls back to the local API when nothing is configured', () => {
    expect(resolveMcpResource({ env: {} })).toBe('http://localhost:3333');
  });
});

describe('resolveMcpOAuthIssuer', () => {
  it('is the auth base path on BASE_URL, as better-auth computes ctx.baseURL', () => {
    expect(
      resolveMcpOAuthIssuer({ env: { BASE_URL: 'https://api.trycomp.ai' } }),
    ).toBe('https://api.trycomp.ai/api/auth');
  });
});

describe('resolveMcpOAuthPages', () => {
  it('uses the app URL for the sign-in and consent pages', () => {
    expect(
      resolveMcpOAuthPages({ env: { NEXT_PUBLIC_APP_URL: 'https://app.x' } }),
    ).toEqual({
      loginPage: 'https://app.x/auth',
      consentPage: 'https://app.x/oauth/consent',
    });
  });

  it('lets MCP_OAUTH_LOGIN_PAGE override the sign-in page only', () => {
    expect(
      resolveMcpOAuthPages({
        env: {
          NEXT_PUBLIC_APP_URL: 'https://app.x',
          MCP_OAUTH_LOGIN_PAGE: 'https://app.x/sign-in',
        },
      }),
    ).toEqual({
      loginPage: 'https://app.x/sign-in',
      consentPage: 'https://app.x/oauth/consent',
    });
  });
});

describe('buildMcpOAuthProviderOptions', () => {
  const options = buildMcpOAuthProviderOptions({
    env: {
      BASE_URL: 'https://api.trycomp.ai',
      NEXT_PUBLIC_APP_URL: 'https://app.trycomp.ai',
    },
  });

  it('serves the app pages and the resolved resource', () => {
    expect(options.loginPage).toBe('https://app.trycomp.ai/auth');
    expect(options.consentPage).toBe('https://app.trycomp.ai/oauth/consent');
    expect(options.resource).toBe('https://api.trycomp.ai');
  });

  it('keeps the 1.6 scopes and token lifetimes', () => {
    expect(options.scopes).toEqual([
      'openid',
      'profile',
      'email',
      'offline_access',
    ]);
    expect(options.accessTokenExpiresIn).toBe(3600);
    expect(options.refreshTokenExpiresIn).toBe(604800);
    expect(options.idTokenExpiresIn).toBe(3600);
    expect(options.codeExpiresIn).toBe(600);
    expect(options.refreshTokenReuseInterval).toBe(0);
  });

  it('issues opaque tokens and stores them and the client secret safely', () => {
    expect(options.disableJwtPlugin).toBe(true);
    expect(options.storeTokens).toBe('hashed');
    expect(options.storeClientSecret).toEqual({
      encrypt: expect.any(Function),
      decrypt: expect.any(Function),
    });
  });

  it('keeps registration off and no user able to create a client', async () => {
    expect(options.allowDynamicClientRegistration).toBe(false);
    expect(options.allowUnauthenticatedClientRegistration).toBe(false);
    expect(
      await options.clientPrivileges?.({
        headers: new Headers(),
        action: 'create',
      }),
    ).toBe(false);
  });

  it('does not require per-client resource links and advertises no DPoP', () => {
    expect(options.enforcePerClientResources).toBe(false);
    expect(options.dpop?.signingAlgorithms).toEqual([]);
  });

  it('seeds the resource as an object with an explicit scope allowlist', () => {
    expect(options.resources).toEqual([
      {
        identifier: 'https://api.trycomp.ai',
        name: 'Comp AI MCP',
        allowedScopes: ['openid', 'profile', 'email', 'offline_access'],
      },
    ]);
  });

  it('maps every provider model onto its 1.7 table', () => {
    expect(options.schema).toBe(MCP_OAUTH_MODEL_NAMES);
    expect(MCP_OAUTH_MODEL_NAMES.oauthAccessToken.modelName).toBe(
      'OauthAccessTokenV2',
    );
    expect(MCP_OAUTH_MODEL_NAMES.oauthConsent.modelName).toBe('OauthConsentV2');
  });
});

describe('client secret storage', () => {
  it('decrypts a value it encrypted', async () => {
    const stored = await encryptMcpClientSecret({
      plaintext: 'secret',
      secretKey: 'k'.repeat(32),
    });
    expect(stored).toBe('encrypted:secret');
    await expect(
      decryptMcpClientSecret({
        storedSecret: stored,
        secretKey: 'k'.repeat(32),
      }),
    ).resolves.toBe('secret');
  });

  it('accepts a secret copied from 1.6 behind the legacy marker', async () => {
    await expect(
      decryptMcpClientSecret({
        storedSecret: `${LEGACY_PLAINTEXT_PREFIX}local-gram-secret`,
      }),
    ).resolves.toBe('local-gram-secret');
  });

  it('refuses to encrypt or decrypt a real ciphertext without SECRET_KEY', async () => {
    await expect(
      encryptMcpClientSecret({ plaintext: 'secret', secretKey: '' }),
    ).rejects.toThrow('SECRET_KEY');
    await expect(
      decryptMcpClientSecret({
        storedSecret: 'encrypted:secret',
        secretKey: '',
      }),
    ).rejects.toThrow('SECRET_KEY');
  });
});
