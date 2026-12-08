const PROTECTED_SYNC_ROLES = ['owner', 'admin', 'auditor'];

/**
 * Directory syncs never auto-deactivate privileged members: partial or
 * misaligned identity data must not lock the organization out.
 */
export function isProtectedFromSyncDeactivation(role: string): boolean {
  return role
    .split(',')
    .map((r) => r.trim().toLowerCase())
    .some((r) => PROTECTED_SYNC_ROLES.includes(r));
}
