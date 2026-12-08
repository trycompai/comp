import { permissionsGrant, resolveRolePermissions } from '../../auth/app-access';
import { resolveServiceByName } from '../../auth/service-token.config';
import type { AuthContext } from '../../auth/types';

const SECRET_READ = 'secret:read';

/**
 * Whether the caller holds `secret:read`, with PermissionGuard's precedence
 * (platform admin, API key scopes, service token, roles).
 */
export async function canReadSecrets(ctx: AuthContext): Promise<boolean> {
  if (ctx.isPlatformAdmin) return true;

  if (ctx.isApiKey) {
    const scopes = ctx.apiKeyScopes;
    // Legacy keys (empty scopes) keep full access until the guard's cutoff;
    // the guard already blocks them past the deprecation date.
    if (!scopes || scopes.length === 0) return true;
    return scopes.includes(SECRET_READ);
  }

  if (ctx.isServiceToken) {
    const service = resolveServiceByName(ctx.serviceName);
    return service?.permissions.includes(SECRET_READ) ?? false;
  }

  const perms = await resolveRolePermissions(
    ctx.organizationId,
    ctx.userRoles ?? [],
  );
  return permissionsGrant(perms, 'secret', 'read');
}
