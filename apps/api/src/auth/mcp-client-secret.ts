import { symmetricDecrypt, symmetricEncrypt } from 'better-auth/crypto';

/**
 * Client-secret storage for the 1.7 OAuth provider.
 *
 * WHY NOT A HASH
 * --------------
 * The provider runs with `disableJwtPlugin: true`, so it signs an id_token
 * HS256 *with the client secret* and therefore has to decrypt the stored value
 * (@better-auth/oauth-provider 1.7.7 dist/authorize-K1WHCNih.mjs:4224 rejects a
 * hashed store outright: "unable to store hashed secrets because id tokens will
 * be signed with secret"; the signing read is in the same file's
 * `createUserTokens`).
 *
 * The encryption key is the better-auth secret (`ctx.context.secretConfig` is
 * the plain SECRET_KEY unless a `secrets` array is configured), so a value
 * written here is exactly what the provider's own `storeClientSecret` produces.
 *
 * LEGACY VALUES
 * -------------
 * 1.6 stored client secrets in plaintext in `oauth_application`. The migration
 * copies them with the `legacy-plain:` marker below, which `decrypt` accepts, so
 * an existing MCP client keeps its secret without a boot-time rewrite.
 */

export const LEGACY_PLAINTEXT_PREFIX = 'legacy-plain:';

export async function encryptMcpClientSecret({
  plaintext,
  secretKey = process.env.SECRET_KEY ?? '',
}: {
  plaintext: string;
  secretKey?: string;
}): Promise<string> {
  if (secretKey.length === 0) {
    throw new Error('SECRET_KEY is required to encrypt an MCP client secret');
  }
  return symmetricEncrypt({ key: secretKey, data: plaintext });
}

export async function decryptMcpClientSecret({
  storedSecret,
  secretKey = process.env.SECRET_KEY ?? '',
}: {
  storedSecret: string;
  secretKey?: string;
}): Promise<string> {
  if (storedSecret.startsWith(LEGACY_PLAINTEXT_PREFIX)) {
    return storedSecret.slice(LEGACY_PLAINTEXT_PREFIX.length);
  }
  if (secretKey.length === 0) {
    throw new Error('SECRET_KEY is required to decrypt an MCP client secret');
  }
  return symmetricDecrypt({ key: secretKey, data: storedSecret });
}

/** The shape the provider's `storeClientSecret` option accepts. */
export const mcpClientSecretStore = {
  encrypt: (plaintext: string): Promise<string> =>
    encryptMcpClientSecret({ plaintext }),
  decrypt: (storedSecret: string): Promise<string> =>
    decryptMcpClientSecret({ storedSecret }),
};
