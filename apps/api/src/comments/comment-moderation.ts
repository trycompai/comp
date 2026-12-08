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
 * or the member who created the API key (the same user its comments are
 * attributed to). A service token's `x-user-id` and the owner fallback of an
 * API key without a recorded creator are not an author identity.
 */
export function credentialAuthorId({
  authContext,
  acting,
}: {
  authContext: AuthContext;
  acting?: ResolvedActingUser;
}): string | undefined {
  if (authContext.authType === 'session') return authContext.userId;
  if (authContext.authType !== 'api-key') return undefined;
  if (acting?.source !== 'api-key-creator') return undefined;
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
