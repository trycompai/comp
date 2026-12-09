export interface InviteRedirectInput {
  organizations?: unknown[] | null;
  pendingInvitation: { id: string } | null;
}

/**
 * Where the app layout sends a signed-in user with a pending invitation, or
 * null to let the page render. Someone else's invitation never blocks a user
 * who already has an active organization; only users without one are routed
 * to it, and they can decline it there.
 */
export function resolveInviteRedirect({
  me,
  path,
}: {
  me: InviteRedirectInput | null | undefined;
  path: string;
}): string | null {
  const invitation = me?.pendingInvitation;
  if (!invitation) return null;
  if ((me.organizations?.length ?? 0) > 0) return null;

  const target = `/invite/${invitation.id}`;
  const normalizedPath = path.replace(/\/([a-z]{2})\//, '/');
  return normalizedPath.startsWith(target) ? null : target;
}
