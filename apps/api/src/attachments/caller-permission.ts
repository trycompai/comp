import { permissionsGrant, resolveRolePermissions } from '../auth/app-access';
import { resolveServiceByName } from '../auth/service-token.config';
import type { AuthContext } from '../auth/types';

/**
 * Whether the caller holds `resource:action`, with PermissionGuard's
 * precedence (platform admin, API key scopes, service token, roles). API keys
 * without scopes get nothing: PermissionGuard no longer admits them.
 */
export async function callerHasPermission({
  authContext,
  resource,
  action,
}: {
  authContext: AuthContext;
  resource: string;
  action: string;
}): Promise<boolean> {
  if (authContext.isPlatformAdmin) return true;
  const permission = `${resource}:${action}`;
  if (authContext.isApiKey) {
    return authContext.apiKeyScopes?.includes(permission) ?? false;
  }
  if (authContext.isServiceToken) {
    const service = resolveServiceByName(authContext.serviceName);
    return service?.permissions.includes(permission) ?? false;
  }
  const permissions = await resolveRolePermissions(
    authContext.organizationId,
    authContext.userRoles ?? [],
  );
  return permissionsGrant(permissions, resource, action);
}
