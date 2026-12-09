const OWNER_ADMIN_ROLES = new Set(['owner', 'admin']);

/** Exact, case-sensitive match of each comma-separated role token. */
export function hasOwnerOrAdminRole(roleString: string | null | undefined): boolean {
  if (!roleString) return false;
  return roleString
    .split(',')
    .map((role) => role.trim())
    .some((role) => OWNER_ADMIN_ROLES.has(role));
}
