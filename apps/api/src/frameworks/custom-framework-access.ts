import { permissionsGrant, resolveRolePermissions } from '../auth/app-access';
import { resolveServiceByName } from '../auth/service-token.config';
import type { AuthContext } from '../auth/types';

const FRAMEWORK_READ = 'framework:read';

/**
 * Whether the caller may see the custom frameworks of `authContext.organizationId`.
 * The guard only sets that id for a verified tenant (API key, service token or
 * an active Member row); access then needs `framework:read`, resolved the way
 * PermissionGuard resolves it for each auth type.
 */
export async function canReadCustomFrameworks(
  authContext: AuthContext,
): Promise<boolean> {
  const { organizationId } = authContext;
  if (!organizationId) return false;

  if (authContext.isApiKey) {
    return authContext.apiKeyScopes?.includes(FRAMEWORK_READ) ?? false;
  }

  if (authContext.isServiceToken) {
    const service = resolveServiceByName(authContext.serviceName);
    return service?.permissions.includes(FRAMEWORK_READ) ?? false;
  }

  if (!authContext.memberId) return false;
  if (authContext.isPlatformAdmin) return true;

  const permissions = await resolveRolePermissions(
    organizationId,
    authContext.userRoles ?? [],
  );
  return permissionsGrant(permissions, 'framework', 'read');
}
