import { getSessionFromCtx } from 'better-auth/api';
import { resolvePresentedClientCredentials } from './mcp-client-credentials';
import { adoptLegacyRefreshToken } from './mcp-refresh-adoption';

type AuthEndpointContext = Parameters<typeof getSessionFromCtx>[0];

export const OAUTH_AUTHORIZE_PATH = '/oauth2/authorize';
export const OAUTH_TOKEN_PATH = '/oauth2/token';

/** 1.6 answered an authorize request without `scope` with `openid` alone. */
const DEFAULT_AUTHORIZE_SCOPE = 'openid';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/**
 * The authorization parameters of the request, from the same place 1.7 reads
 * them: the body of an initial POST, the query otherwise
 * (@better-auth/oauth-provider 1.7.7 dist/authorize-K1WHCNih.mjs:5326-5329,
 * `getAuthorizationRequestParameters`). An initial POST ignores `ctx.query`
 * completely, so patching only the query would leave a POST unprotected.
 */
function authorizeParameters(ctx: AuthEndpointContext): {
  source: 'body' | 'query';
  parameters: Record<string, unknown>;
} {
  if (String(ctx.method).toUpperCase() === 'POST') {
    return { source: 'body', parameters: isRecord(ctx.body) ? ctx.body : {} };
  }
  return { source: 'query', parameters: isRecord(ctx.query) ? ctx.query : {} };
}

function isMissingScope(value: unknown): boolean {
  return typeof value !== 'string' || value.trim().length === 0;
}

/**
 * Sends every externally started authorization request through the consent
 * screen.
 *
 * 1.6 did the same by setting `prompt=consent` on `/mcp/authorize`, and this
 * keeps the product behaviour: a user always sees which client asks for which
 * scopes, even for a client that already has a consent row. 1.7 honours it in
 * the authorize endpoint (@better-auth/oauth-provider 1.7.7
 * dist/authorize-K1WHCNih.mjs:5665 `if (promptSet?.has("consent")) return
 * redirectWithPromptCode(ctx, opts, "consent", …)`), and the consent and login
 * continuations strip the `consent`/`login` prompt before they re-enter
 * authorize (`:120-133` and `:4477`), so the screen appears once per flow and
 * not in a loop.
 *
 * `scope` is filled in here as well: 1.7 substitutes the client's whole scope
 * list for a missing `scope` (`:5593-5595`), which would widen a 1.6 request
 * that asked for nothing from `openid` to profile, email and offline access.
 * 1.6 defaulted to `openid` (1.6.23 dist/plugins/mcp/authorize.mjs:14-15,69).
 *
 * RETURNED, not mutated: better-auth runs a before hook on a shallow copy of
 * the context and merges only what the hook returns under `context`
 * (better-auth 1.7.7 dist/api/dispatch.mjs:64-110, `runBeforeHooks`), so
 * assigning `ctx.query` would be discarded.
 */
function forceConsentAndScope(ctx: AuthEndpointContext): {
  context: {
    body?: Record<string, unknown>;
    query?: Record<string, unknown>;
  };
} {
  const { source, parameters } = authorizeParameters(ctx);
  const patched: Record<string, unknown> = {
    ...parameters,
    prompt: 'consent',
  };
  if (isMissingScope(parameters['scope']))
    patched['scope'] = DEFAULT_AUTHORIZE_SCOPE;

  return {
    context: source === 'body' ? { body: patched } : { query: patched },
  };
}

/**
 * Whether this authorize dispatch is the provider resuming a flow it started.
 *
 * The consent and continue endpoints call `dispatchAuthEndpoint` on their own
 * authorize endpoint, which carries a server-owned `authorizeSettings` field
 * that no request can set (@better-auth/oauth-provider 1.7.7
 * dist/authorize-K1WHCNih.mjs:4393-4399). Those dispatches have already
 * dropped the `consent` prompt, and forcing it again sends the user back to
 * the consent page in a loop. A body string such as `oauth_query` cannot tell
 * the two apart: a client can send one too, and the provider's signature hook
 * only runs for a non-empty value (`:4447-4453`).
 */
function isInternalAuthorizeDispatch(ctx: AuthEndpointContext): boolean {
  const serverOwned = ctx as unknown as { authorizeSettings?: unknown };
  return serverOwned.authorizeSettings !== undefined;
}

/**
 * Adopts a refresh token issued by a 1.6 instance before the provider looks it
 * up. See mcp-refresh-adoption.ts.
 */
async function adoptLegacyRefreshGrant(
  ctx: AuthEndpointContext,
): Promise<void> {
  const body = isRecord(ctx.body) ? ctx.body : {};
  if (body['grant_type'] !== 'refresh_token') return;

  const refreshToken = body['refresh_token'];
  if (typeof refreshToken !== 'string' || refreshToken.length === 0) return;

  const presented = resolvePresentedClientCredentials({
    headers: ctx.headers,
    body,
  });
  if (presented.conflict || presented.clientId === null) return;

  await adoptLegacyRefreshToken({
    refreshToken,
    clientId: presented.clientId,
    clientSecret: presented.clientSecret,
  });
}

/**
 * better-auth before-hook for the hosted-MCP OAuth flow.
 *
 * What is NOT here any more, and why 1.7 enforces it itself:
 * - Client registration is refused while dynamic registration is off
 *   (@better-auth/oauth-provider 1.7.7 dist/authorize-K1WHCNih.mjs:1722).
 * - A consent submission must carry a signed authorization query or it is
 *   rejected with `invalid_signature` (`:4436-4440`, the plugin's own before
 *   hook), and it requires a session (`sessionMiddleware`, `:4535`); the
 *   consent row is written for that session's user (`:86-118`). The 1.6
 *   `consent_code` owner check has nothing to compare against.
 * - A token request can only exchange a code that the authorize endpoint
 *   issued, and that endpoint issues one only after a consent row covers the
 *   requested scopes and resources (`:5689-5714`). The 1.6 grant-approved
 *   re-check at the token endpoint is therefore redundant.
 */
export async function mcpOAuthBeforeHook(ctx: AuthEndpointContext): Promise<{
  context: { body?: Record<string, unknown>; query?: Record<string, unknown> };
} | void> {
  if (ctx.path === OAUTH_AUTHORIZE_PATH) {
    if (isInternalAuthorizeDispatch(ctx)) return;
    return forceConsentAndScope(ctx);
  }

  if (ctx.path === OAUTH_TOKEN_PATH) {
    await adoptLegacyRefreshGrant(ctx);
  }
}
