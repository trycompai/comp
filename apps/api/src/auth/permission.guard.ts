import {
  CanActivate,
  ExecutionContext,
  Injectable,
  ForbiddenException,
  Logger,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { RESTRICTED_ROLES, PRIVILEGED_ROLES } from '@trycompai/auth';
import { permissionsGrant, resolveRolePermissions } from './app-access';
import { auth } from './auth.server';
import { resolveServiceByName } from './service-token.config';
import { AuthenticatedRequest } from './types';

/**
 * Represents a required permission for an endpoint
 */
export interface RequiredPermission {
  resource: string;
  actions: string[];
}

/**
 * Metadata key for storing required permissions on route handlers
 */
export const PERMISSIONS_KEY = 'required_permissions';

/** Metadata key of `@RequireAnyPermission`: any one of these permissions passes. */
export const ANY_PERMISSION_KEY = 'any_of_permissions';

/** Whether `has` grants every permission of at least one of the sets. */
function grantsAnySet(
  sets: RequiredPermission[][],
  has: (resource: string, action: string) => boolean,
): boolean {
  return sets.some((set) =>
    set.every((perm) =>
      perm.actions.every((action) => has(perm.resource, action)),
    ),
  );
}

/** Merge the actions of one permission set into a better-auth permission body. */
function toPermissionBody(set: RequiredPermission[]): Record<string, string[]> {
  const body: Record<string, string[]> = {};
  for (const perm of set) {
    const existing = body[perm.resource];
    body[perm.resource] = existing
      ? [...new Set([...existing, ...perm.actions])]
      : perm.actions;
  }
  return body;
}

/**
 * PermissionGuard - Validates user permissions using better-auth's SDK
 *
 * This guard:
 * 1. Extracts required permissions from route metadata
 * 2. Uses better-auth's hasPermission SDK to validate against role definitions
 * 3. For restricted roles (employee/contractor), also checks assignment access
 *
 * Usage:
 * ```typescript
 * @UseGuards(HybridAuthGuard, PermissionGuard)
 * @RequirePermission('control', 'delete')
 * async deleteControl() { ... }
 * ```
 */
@Injectable()
export class PermissionGuard implements CanActivate {
  private readonly logger = new Logger(PermissionGuard.name);

  constructor(private reflector: Reflector) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    // Get required permissions from route metadata
    const requiredPermissions = this.reflector.getAllAndOverride<
      RequiredPermission[]
    >(PERMISSIONS_KEY, [context.getHandler(), context.getClass()]);

    // No permissions required - allow access
    if (!requiredPermissions || requiredPermissions.length === 0) {
      return true;
    }

    const anyOf = this.reflector.get<RequiredPermission[] | undefined>(
      ANY_PERMISSION_KEY,
      context.getHandler(),
    );
    const permissionSets = anyOf?.length
      ? anyOf.map((perm) => [perm])
      : [requiredPermissions];

    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();

    // API key scope enforcement
    if (request.isApiKey) {
      const scopes = request.apiKeyScopes;

      // Legacy keys (empty scopes): full access until April 20, 2026, then blocked
      if (!scopes || scopes.length === 0) {
        const deprecationDate = new Date('2026-04-20T00:00:00Z');
        if (new Date() >= deprecationDate) {
          this.logger.warn(
            `[PermissionGuard] Legacy API key with empty scopes BLOCKED after deprecation date on ${request.method} ${request.url}.`,
          );
          throw new ForbiddenException(
            'This API key is no longer supported. Please regenerate your API key with explicit scopes.',
          );
        }
        this.logger.warn(
          `[PermissionGuard] Legacy API key with empty scopes used on ${request.method} ${request.url}. This key will stop working after April 20, 2026.`,
        );
        return true;
      }

      // Scoped keys: enforce permissions
      const hasAllPerms = grantsAnySet(permissionSets, (resource, action) =>
        scopes.includes(`${resource}:${action}`),
      );

      if (!hasAllPerms) {
        throw new ForbiddenException('API key lacks required permission scope');
      }
      return true;
    }

    // Service tokens: check scoped permissions (NOT a blanket bypass)
    if (request.isServiceToken) {
      const service = resolveServiceByName(request.serviceName);
      if (!service) {
        throw new ForbiddenException('Unknown service');
      }

      const hasAllPerms = grantsAnySet(permissionSets, (resource, action) =>
        service.permissions.includes(`${resource}:${action}`),
      );

      if (!hasAllPerms) {
        this.logger.warn(
          `[PermissionGuard] Service "${request.serviceName}" denied: missing permission for ${requiredPermissions.map((p) => `${p.resource}:${p.actions.join(',')}`).join('; ')}`,
        );
        throw new ForbiddenException('Service token lacks required permission');
      }

      return true;
    }

    // Platform admins bypass permission checks (full access)
    if (request.isPlatformAdmin) {
      return true;
    }

    const permissionBodies = permissionSets.map(toPermissionBody);

    // MCP OAuth tokens are not better-auth sessions, so `hasPermission` (which
    // resolves a session + active org) can't authorize them. Check the required
    // permissions against the roles HybridAuthGuard already resolved for the
    // bound org. (Mirrors better-auth's union-of-roles semantics.)
    if (request.isMcpOAuth) {
      const perms = await resolveRolePermissions(
        request.organizationId,
        request.userRoles ?? [],
      );
      const granted = grantsAnySet(permissionSets, (resource, action) =>
        permissionsGrant(perms, resource, action),
      );
      if (!granted) {
        this.logger.warn(
          `[PermissionGuard] MCP OAuth access denied for ${request.method} ${request.url}. Required one of: ${JSON.stringify(permissionBodies)}`,
        );
        throw new ForbiddenException('Access denied');
      }
      return true;
    }

    try {
      let hasPermission = false;
      for (const permissionBody of permissionBodies) {
        if (await this.checkPermission(request, permissionBody)) {
          hasPermission = true;
          break;
        }
      }

      if (!hasPermission) {
        this.logger.warn(
          `[PermissionGuard] Access denied for ${request.method} ${request.url}. Required one of: ${JSON.stringify(permissionBodies)}`,
        );
        throw new ForbiddenException('Access denied');
      }

      return true;
    } catch (error) {
      if (error instanceof ForbiddenException) {
        throw error;
      }
      this.logger.error(
        `[PermissionGuard] Error checking permissions for ${request.method} ${request.url}:`,
        error,
      );
      throw new ForbiddenException('Unable to verify permissions');
    }
  }

  /**
   * Check permissions using better-auth's hasPermission SDK.
   * Forwards both authorization and cookie headers so better-auth
   * can resolve the user session (and activeOrganizationId), then
   * checks the required permissions against the role definitions
   * (including dynamic/custom roles stored in the DB).
   */
  private async checkPermission(
    request: AuthenticatedRequest,
    permissions: Record<string, string[]>,
  ): Promise<boolean> {
    const headers = new Headers();

    const authHeader = request.headers['authorization'] as string;
    if (authHeader) {
      headers.set('authorization', authHeader);
    }

    const cookieHeader = request.headers['cookie'] as string;
    if (cookieHeader) {
      headers.set('cookie', cookieHeader);
    }

    if (!authHeader && !cookieHeader) {
      return false;
    }

    // better-auth 1.4.x's `hasPermission` body schema is a discriminated
    // union that requires BOTH keys present, with the unused side set to
    // an explicit `undefined`. zod 4 (which better-auth's plugin uses
    // internally) rejects "key is absent" — only "key is undefined" passes
    // the `z.undefined()` branch. Without the explicit `permission: undefined`,
    // the schema rejects every request with `[body] Invalid input`, the
    // catch in canActivate turns that into a generic "Unable to verify
    // permissions" 403, and EVERY cookie-authenticated request returns 403.
    //
    // Spell the body out via a separate variable so TypeScript's excess-
    // property check (only applied to fresh object literals) doesn't
    // reject the extra `permission` key — the runtime accepts the wider
    // shape per the union schema.
    // Pass the organization HybridAuthGuard validated for this request (it
    // can come from the page URL header), so roles are read from that
    // membership and not from the session's active organization.
    const body = {
      permissions,
      permission: undefined,
      organizationId: request.organizationId || undefined,
    };
    const result = await auth.api.hasPermission({ headers, body });

    return result.success === true;
  }

  /**
   * Check if user has restricted role that requires assignment filtering
   */
  static isRestrictedRole(roles: string[] | null): boolean {
    if (!roles || roles.length === 0) {
      return true; // No roles = restricted
    }

    // If user has any privileged role, they're not restricted
    const privileged: readonly string[] = PRIVILEGED_ROLES;
    const restricted: readonly string[] = RESTRICTED_ROLES;
    const hasPrivilegedRole = roles.some((role) => privileged.includes(role));
    if (hasPrivilegedRole) {
      return false;
    }

    // Check if all roles are restricted
    return roles.every((role) => restricted.includes(role));
  }
}
