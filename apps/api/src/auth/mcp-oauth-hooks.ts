import { getSessionFromCtx } from 'better-auth/api';
import { adoptLegacyRefreshToken } from './mcp-refresh-adoption';

type AuthEndpointContext = Parameters<typeof getSessionFromCtx>[0];

export const OAUTH_AUTHORIZE_PATH = '/oauth2/authorize';
export const OAUTH_TOKEN_PATH = '/oauth2/token';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/**
 * Sends every authorization request through the consent screen.
 *
 * 1.6 did the same by setting `prompt=consent` on `/mcp/authorize`, and this
 * keeps the product behaviour: a user always sees which client asks for which
 * scopes, even for a client that already has a consent row. 1.7 honours it in
 * the authorize endpoint (@better-auth/oauth-provider 1.7.7
 * dist/authorize-K1WHCNih.mjs:5674 `if (promptSet?.has("consent")) return
 * redirectWithPromptCode(ctx, opts, "consent", …)`), and the consent and login
 * continuations strip the `consent`/`login` prompt before they re-enter
 * authorize (`:120-133` and `:4477`), so the screen appears once per flow and
 * not in a loop.
 *
 * RETURNED, not mutated: better-auth runs a before hook on a shallow copy of
 * the context and merges only what the hook returns under `context`
 * (better-auth 1.7.7 dist/api/dispatch.mjs:64-110, `runBeforeHooks`), so
 * assigning `ctx.query` would be discarded.
 */
function forceConsentPrompt(ctx: AuthEndpointContext): {
  context: { query: Record<string, unknown> };
} {
  const query = isRecord(ctx.query) ? ctx.query : {};
  return { context: { query: { ...query, prompt: 'consent' } } };
}

/**
 * Adopts a refresh token issued by a 1.6 instance before the provider looks it
 * up. See mcp-refresh-adoption.ts.
 */
async function adoptLegacyRefreshGrant(
  ctx: AuthEndpointContext,
): Promise<void> {
  const body = isRecord(ctx.body) ? ctx.body : {};
  if (body.grant_type !== 'refresh_token') return;

  const refreshToken = body.refresh_token;
  const clientId = body.client_id;
  if (typeof refreshToken !== 'string' || typeof clientId !== 'string') return;

  await adoptLegacyRefreshToken({ refreshToken, clientId });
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
export async function mcpOAuthBeforeHook(
  ctx: AuthEndpointContext,
): Promise<{ context: { query: Record<string, unknown> } } | void> {
  if (ctx.path === OAUTH_AUTHORIZE_PATH) {
    // The consent and continue endpoints re-enter the authorize endpoint
    // through `dispatchAuthEndpoint`, which runs these hooks again
    // (better-auth 1.7.7 dist/api/dispatch.mjs:173-205). Those dispatches carry
    // the signed query in the body and have already dropped the `consent`
    // prompt — forcing it again would send the user back to the consent page
    // in a loop.
    const body = isRecord(ctx.body) ? ctx.body : {};
    if (typeof body.oauth_query === 'string') return;
    return forceConsentPrompt(ctx);
  }

  if (ctx.path === OAUTH_TOKEN_PATH) {
    await adoptLegacyRefreshGrant(ctx);
  }
}
