/**
 * The client credentials a legacy MCP request presents, read the way 1.6 read
 * them.
 *
 * 1.6 accepted the client id and secret in an `Authorization: Basic` header
 * (RFC 6749 §2.3.1: both halves form-urlencoded) or in the request body, and
 * refused a request whose body client id disagreed with the header
 * (@better-auth 1.6.23 dist/plugins/mcp/index.mjs:269-278). 1.7.7 accepts both
 * shapes too but does not compare the two ids
 * (@better-auth/oauth-provider 1.7.7 dist/utils-D6Hp4Qd_.mjs:728-745), so the
 * legacy refresh adoption does that comparison itself before it treats the
 * caller as the token's client.
 *
 * An `Authorization` header that is not a well-formed Basic credential yields
 * no credentials here rather than an error: the provider rejects it on its own
 * (@better-auth/oauth-provider 1.7.7 dist/utils-D6Hp4Qd_.mjs:578-590), and
 * until then nothing may be written.
 */

export interface PresentedClientCredentials {
  clientId: string | null;
  clientSecret: string | null;
  /** The Basic header and the body name different clients. */
  conflict: boolean;
}

const BASIC_PREFIX = /^Basic +/i;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function nonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

export function parseBasicClientCredentials({
  authorization,
}: {
  authorization: string | null | undefined;
}): { clientId: string; clientSecret: string } | null {
  if (!authorization || !BASIC_PREFIX.test(authorization)) return null;

  const decoded = Buffer.from(
    authorization.replace(BASIC_PREFIX, '').trim(),
    'base64',
  ).toString('utf8');
  const separator = decoded.indexOf(':');
  if (separator === -1) return null;

  const rawClientId = decoded.slice(0, separator);
  const rawClientSecret = decoded.slice(separator + 1);
  if (rawClientId.length === 0 || rawClientSecret.length === 0) return null;

  try {
    // decodeURIComponent only: a client that base64s a raw `id:secret` (curl
    // -u, the MCP SDK) can carry a literal `+`, and a form decoder would turn
    // it into a space and fail the secret comparison.
    return {
      clientId: decodeURIComponent(rawClientId),
      clientSecret: decodeURIComponent(rawClientSecret),
    };
  } catch {
    return null;
  }
}

/**
 * The client the request authenticates as: the Basic header when there is one,
 * otherwise the body. `conflict` marks a request whose two ids disagree, which
 * 1.6 refused and 1.7 does not compare.
 */
export function resolvePresentedClientCredentials({
  headers,
  body,
}: {
  headers?: Headers | undefined;
  body: unknown;
}): PresentedClientCredentials {
  const basic = parseBasicClientCredentials({
    authorization: headers?.get('authorization'),
  });
  const record = isRecord(body) ? body : {};
  const bodyClientId = nonEmptyString(record['client_id']);

  return {
    clientId: basic?.clientId ?? bodyClientId,
    clientSecret:
      basic?.clientSecret ?? nonEmptyString(record['client_secret']),
    conflict:
      basic !== null &&
      bodyClientId !== null &&
      basic.clientId !== bodyClientId,
  };
}
