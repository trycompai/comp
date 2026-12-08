import type { ResolvedActingUser } from '../auth/acting-user.service';
import type { AuthContext } from '../auth/types';

/** Permission that lets a caller remove another member's comment. */
export const COMMENT_MODERATION_PERMISSION = {
  resource: 'organization',
  action: 'update',
} as const;

const MODERATION_SCOPE = `${COMMENT_MODERATION_PERMISSION.resource}:${COMMENT_MODERATION_PERMISSION.action}`;

/**
 * The comment author as identified by the credential alone: the session user,
 * or for an API key the user its comments are attributed to (the member who
 * created the key, else the organization owner fallback). A service token's
 * `x-user-id` is not an author identity.
 */
export function credentialAuthorId({
  authContext,
  acting,
}: {
  authContext: AuthContext;
  acting?: ResolvedActingUser;
}): string | undefined {
  if (authContext.authType === 'session') return authContext.userId;
  if (authContext.authType !== 'api-key' || !acting) return undefined;
  if (acting.source !== 'api-key-creator' && acting.source !== 'org-owner-fallback') {
    return undefined;
  }
  return acting.userId ?? undefined;
}

/**
 * Whether the credential may delete comments written by other members. Only an
 * API key scoped to organization:update moderates; sessions stay author-only,
 * as before.
 */
export function canModerateComments(authContext: AuthContext): boolean {
  if (authContext.authType !== 'api-key') return false;
  return authContext.apiKeyScopes?.includes(MODERATION_SCOPE) ?? false;
}
