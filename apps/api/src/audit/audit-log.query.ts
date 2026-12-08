import { AuditLogEntityType, Prisma } from '@db';
import { statement } from '@trycompai/auth';
import { permissionsGrant, resolveRolePermissions } from '../auth/app-access';
import { resolveServiceByName } from '../auth/service-token.config';
import type { AuthContext } from '../auth/types';

/**
 * The read permission behind each record type, for rows that do not name an
 * RBAC resource themselves (rows written outside the interceptor, platform
 * admin rows labelled `admin`).
 */
const ENTITY_TYPE_READ_RESOURCE: Record<AuditLogEntityType, string> = {
  organization: 'organization',
  framework: 'framework',
  requirement: 'framework',
  control: 'control',
  policy: 'policy',
  task: 'task',
  people: 'member',
  risk: 'risk',
  vendor: 'vendor',
  tests: 'integration',
  integration: 'integration',
  trust: 'trust',
  finding: 'finding',
  pentest: 'pentest',
};

type Permission = { resource: string; action: string };

/**
 * Whether the caller may perform `resource:action`, with PermissionGuard's
 * precedence (platform admin, API key scopes, service token, roles). API keys
 * without scopes get nothing: PermissionGuard no longer admits them.
 */
async function canPerform({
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

/**
 * What a caller must hold to see a row's content: read on the row's resource.
 * A row that names no RBAC resource and has no record type counts as
 * organization-wide history, which only admins read (organization:update).
 */
function payloadPermissionOf({
  data,
  entityType,
}: {
  data: Prisma.JsonObject;
  entityType: AuditLogEntityType | null;
}): Permission {
  const resource = data.resource;
  if (
    typeof resource === 'string' &&
    Object.prototype.hasOwnProperty.call(statement, resource)
  ) {
    return { resource, action: 'read' };
  }
  if (entityType) {
    return { resource: ENTITY_TYPE_READ_RESOURCE[entityType], action: 'read' };
  }
  return { resource: 'organization', action: 'update' };
}

/**
 * The `data` keys a caller without read on the row's resource still sees: how
 * the change was made, never what it contained. An allowlist, because services
 * that write their own rows put content in any key. `path` is left out: it is
 * the request URL, query string included.
 */
const METADATA_KEYS = [
  'method',
  'resource',
  'permission',
  'impersonatedBy',
  'via',
] as const;

/**
 * Reduces rows the caller may not read the content of (see
 * {@link payloadPermissionOf}) to metadata: the description and every `data`
 * key outside {@link METADATA_KEYS} are dropped. The audit log itself needs
 * only `app:read`, so without this a role denied e.g. `trust:read` would read
 * that content here. The row itself (who acted, when, on what record) stays.
 */
export async function withoutUnreadablePayload<
  T extends {
    data: Prisma.JsonValue;
    description: string | null;
    entityType: AuditLogEntityType | null;
  },
>({
  logs,
  authContext,
}: {
  logs: T[];
  authContext: AuthContext;
}): Promise<T[]> {
  const granted = new Map<string, Promise<boolean>>();
  const can = ({ resource, action }: Permission) => {
    const key = `${resource}:${action}`;
    let result = granted.get(key);
    if (!result) {
      result = canPerform({ authContext, resource, action });
      granted.set(key, result);
    }
    return result;
  };

  return Promise.all(
    logs.map(async (log) => {
      const { entityType } = log;
      const data =
        log.data && typeof log.data === 'object' && !Array.isArray(log.data)
          ? log.data
          : {};
      if (await can(payloadPermissionOf({ data, entityType }))) return log;
      const metadata: Prisma.JsonObject = {};
      for (const key of METADATA_KEYS) {
        if (data[key] !== undefined) metadata[key] = data[key];
      }
      // The app shows a null description as "<actor> made a change".
      return { ...log, description: null, data: metadata };
    }),
  );
}
