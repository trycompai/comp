import { AuditLogEntityType } from '@db';
import { AuthenticatedRequest } from '../auth/types';
import {
  COMMENT_ENTITY_TYPE_MAP,
  FILE_PAYLOAD_KEYS,
  MAX_AUDIT_STRING_LENGTH,
  MEMBER_REF_FIELDS,
  SENSITIVE_KEYS,
  SENSITIVE_KEY_PATTERN,
} from './audit-log.constants';

export type AuditContextOverride = {
  entityType: AuditLogEntityType;
  entityId: string;
  description: string;
};

export type ChangesRecord = Record<
  string,
  { previous: unknown; current: unknown }
>;

export type RelationMappingResult = {
  changes: ChangesRecord;
  description: string;
};

/**
 * The request path without query string or fragment. Audit labels must only
 * depend on the route that ran, never on caller-appended URL text.
 */
export function stripQuery(url: string): string {
  return url.split(/[?#]/)[0];
}

export function extractCommentContext(
  url: string,
  method: string,
  requestBody: Record<string, unknown> | undefined,
): AuditContextOverride | null {
  if (!/^\/v1\/comments(\/[^/]+)?\/?$/.test(stripQuery(url))) return null;

  if (method === 'POST' && requestBody) {
    const bodyEntityType = requestBody.entityType as string | undefined;
    const bodyEntityId = requestBody.entityId as string | undefined;
    if (bodyEntityType && bodyEntityId) {
      const mappedType = COMMENT_ENTITY_TYPE_MAP[bodyEntityType];
      if (mappedType) {
        return {
          entityType: mappedType,
          entityId: bodyEntityId,
          description: `Commented on ${bodyEntityType}`,
        };
      }
    }
  }

  if (method === 'DELETE') {
    return {
      entityType: null as unknown as AuditLogEntityType,
      entityId: null as unknown as string,
      description: 'Deleted comment',
    };
  }

  return null;
}

/**
 * Detects action sub-endpoints (e.g. trigger-assessment) on resources
 * and returns a human-readable description instead of the generic
 * "Created <resource>" that the POST method would produce.
 */
export function extractActionDescription(
  path: string,
  method: string,
): string | null {
  if (method !== 'POST') return null;

  const pathWithoutQuery = stripQuery(path);

  if (/\/vendors\/[^/]+\/trigger-assessment\/?$/.test(pathWithoutQuery))
    return 'Triggered vendor risk assessment';

  return null;
}

/**
 * Detects download/export GET endpoints and returns a human-readable
 * description. Returns null for non-download endpoints.
 */
export function extractDownloadDescription(
  path: string,
  method: string,
): string | null {
  if (method !== 'GET') return null;

  const pathWithoutQuery = stripQuery(path);

  if (/\/pdf\/signed-url\/?$/.test(pathWithoutQuery))
    return 'Downloaded policy PDF';
  if (/\/download-all\/?$/.test(pathWithoutQuery))
    return 'Downloaded all policies PDF';
  if (/\/evidence\/automation\/[^/]+\/pdf\/?$/.test(pathWithoutQuery))
    return 'Exported automation evidence PDF';
  if (/\/evidence\/export\/?$/.test(pathWithoutQuery))
    return 'Exported task evidence';
  if (/\/evidence-export\/all\/?$/.test(pathWithoutQuery))
    return 'Exported all organization evidence';

  return null;
}

/**
 * Detects version and approval endpoints and builds a description
 * that includes the version number from the response body.
 */
export function extractVersionDescription(
  url: string,
  method: string,
  responseBody: unknown,
  requestBody?: Record<string, unknown>,
): string | null {
  const path = stripQuery(url);
  // Only match policy version paths, not automation version paths
  const isPolicyVersionPath = /\/policies\/[^/]+\/versions(?:\/|$)/.test(path);
  const isApprovalPath = /\/(accept|deny)-changes\/?$/.test(path);

  if (!isPolicyVersionPath && !isApprovalPath) return null;

  const versionNum = extractVersionNumber(responseBody);
  const suffix = versionNum ? ` version ${versionNum}` : '';

  // POST /v1/policies/:id/accept-changes
  if (/\/accept-changes\/?$/.test(path) && method === 'POST') {
    return `Approved and published policy${suffix}`;
  }

  // POST /v1/policies/:id/deny-changes
  if (/\/deny-changes\/?$/.test(path) && method === 'POST') {
    return 'Denied policy changes';
  }

  if (/\/versions\/publish\/?$/.test(path) && method === 'POST') {
    return `Published policy${suffix}`;
  }

  if (/\/versions\/[^/]+\/activate\/?$/.test(path) && method === 'POST') {
    return `Activated policy${suffix}`;
  }

  if (
    /\/versions\/[^/]+\/submit-for-approval\/?$/.test(path) &&
    method === 'POST'
  ) {
    return `Submitted policy${suffix} for approval`;
  }

  if (/\/versions\/?$/.test(path) && method === 'POST') {
    return `Created policy${suffix}`;
  }

  // PATCH /v1/policies/:id/versions/:versionId (edit content)
  if (/\/versions\/[^/]+\/?$/.test(path) && method === 'PATCH') {
    return `Updated policy${suffix} content`;
  }

  if (/\/versions\/[^/]+\/?$/.test(path) && method === 'DELETE') {
    const deletedVersion = extractDeletedVersionNumber(responseBody);
    const delSuffix = deletedVersion ? ` version ${deletedVersion}` : '';
    return `Deleted policy${delSuffix}`;
  }

  return null;
}

function extractVersionNumber(responseBody: unknown): number | null {
  if (!responseBody || typeof responseBody !== 'object') return null;
  const body = responseBody as Record<string, unknown>;
  if (typeof body.version === 'number') return body.version;
  if (body.data && typeof body.data === 'object') {
    const data = body.data as Record<string, unknown>;
    if (typeof data.version === 'number') return data.version;
  }
  return null;
}

function extractDeletedVersionNumber(responseBody: unknown): number | null {
  if (!responseBody || typeof responseBody !== 'object') return null;
  const body = responseBody as Record<string, unknown>;
  if (typeof body.deletedVersion === 'number') return body.deletedVersion;
  if (body.data && typeof body.data === 'object') {
    const data = body.data as Record<string, unknown>;
    if (typeof data.deletedVersion === 'number') return data.deletedVersion;
  }
  return null;
}

/**
 * Detects policy-specific actions (regenerate, archive/restore) and returns
 * a human-readable description. Returns null for non-matching endpoints.
 */
export function extractPolicyActionDescription(
  url: string,
  method: string,
  requestBody: Record<string, unknown> | undefined,
): string | null {
  const path = stripQuery(url);
  // POST /v1/policies/:id/regenerate or /v1/tasks/:id/regenerate
  if (/\/regenerate\/?$/.test(path) && method === 'POST') {
    return path.includes('/tasks/')
      ? 'Regenerated evidence'
      : 'Regenerated policy';
  }

  // POST /v1/tasks/:id/approve
  if (/\/tasks\/[^/]+\/approve\/?$/.test(path) && method === 'POST') {
    return 'Approved evidence';
  }

  // POST /v1/tasks/:id/reject
  if (/\/tasks\/[^/]+\/reject\/?$/.test(path) && method === 'POST') {
    return 'Rejected evidence';
  }

  // POST /v1/tasks/:id/submit-for-review
  if (/\/submit-for-review\/?$/.test(path) && method === 'POST') {
    return 'Submitted evidence for review';
  }

  // Attachment CRUD — /v1/tasks/:taskId/attachments[/:attachmentId]
  if (/\/attachments(\/[^/]+)?\/?$/.test(path) && !/(download)/.test(path)) {
    if (method === 'POST') return 'Uploaded attachment';
    if (method === 'DELETE') return 'Deleted attachment';
  }

  // Custom automation version — /v1/tasks/:taskId/automations/:automationId/versions
  if (/\/automations\/[^/]+\/versions\/?$/.test(path) && method === 'POST') {
    const version = requestBody?.version;
    const suffix = typeof version === 'number' ? ` v${version}` : '';
    return `Published custom automation${suffix}`;
  }

  // Custom automation CRUD — /v1/tasks/:taskId/automations[/:automationId]
  if (
    /\/tasks\/[^/]+\/automations(\/[^/]+)?\/?$/.test(path) &&
    !/(runs|versions)/.test(path)
  ) {
    if (method === 'POST') return 'Created custom automation';
    if (method === 'PATCH') {
      if (requestBody && 'isEnabled' in requestBody) {
        return requestBody.isEnabled
          ? 'Enabled custom automation'
          : 'Disabled custom automation';
      }
      if (requestBody && 'evaluationCriteria' in requestBody) {
        return 'Updated automation evaluation criteria';
      }
      return 'Updated custom automation';
    }
    if (method === 'DELETE') return 'Deleted custom automation';
  }

  // Browser automation CRUD — /v1/browserbase/automations[/:automationId]
  if (/\/browserbase\/automations(\/[^/]+)?\/?$/.test(path)) {
    if (method === 'POST') return 'Created browser automation';
    if (method === 'PATCH') return 'Updated browser automation';
    if (method === 'DELETE') return 'Deleted browser automation';
  }

  const pathWithoutQuery = path;

  // POST /v1/policies/:id/pdf (upload)
  if (/\/pdf\/?$/.test(pathWithoutQuery) && method === 'POST') {
    return 'Uploaded policy PDF';
  }

  // DELETE /v1/policies/:id/pdf (delete)
  if (/\/pdf\/?$/.test(pathWithoutQuery) && method === 'DELETE') {
    return 'Deleted policy PDF';
  }

  // PATCH /v1/policies/:id with isArchived field
  if (
    method === 'PATCH' &&
    /\/policies\/[^/]+\/?$/.test(pathWithoutQuery) &&
    requestBody &&
    'isArchived' in requestBody
  ) {
    return requestBody.isArchived ? 'Archived policy' : 'Restored policy';
  }

  return null;
}

/**
 * Detects finding-specific actions and builds a human-readable description.
 * (Role prefix intentionally omitted — the activity entry already shows the
 * actor's name, so "Admin" / "Auditor" labels looked redundant and noisy.)
 */
export function extractFindingDescription(
  path: string,
  method: string,
  resource: string,
  _userRoles?: string[],
): string | null {
  if (resource !== 'finding') return null;

  switch (method) {
    case 'POST':
      return 'created a finding';
    case 'PATCH':
    case 'PUT':
      return 'updated a finding';
    case 'DELETE':
      return 'deleted a finding';
    default:
      return null;
  }
}

export function buildDescription(
  _method: string,
  action: string,
  resource: string,
): string {
  switch (action) {
    case 'create':
      return `Created ${resource}`;
    case 'read':
      return `Viewed ${resource}`;
    case 'update':
      return `Updated ${resource}`;
    case 'delete':
      return `Deleted ${resource}`;
    default: {
      const capitalizedAction =
        action.charAt(0).toUpperCase() + action.slice(1);
      return `${capitalizedAction} ${resource}`;
    }
  }
}

function isSensitiveKey(key: string): boolean {
  return SENSITIVE_KEYS.has(key) || SENSITIVE_KEY_PATTERN.test(key);
}

function truncateString(value: string): string {
  if (value.length <= MAX_AUDIT_STRING_LENGTH) return value;
  return `${value.slice(0, MAX_AUDIT_STRING_LENGTH)}… [truncated, ${value.length} characters]`;
}

/**
 * Bounds a value stored whole in an audit change: long strings are truncated
 * and an object or array longer than the limit once serialized is replaced by
 * a size note.
 */
export function boundAuditValue(value: unknown): unknown {
  if (typeof value === 'string') return truncateString(value);
  if (!value || typeof value !== 'object' || value instanceof Date) {
    return value;
  }
  const length = JSON.stringify(value)?.length ?? 0;
  return length > MAX_AUDIT_STRING_LENGTH
    ? `[omitted, ${length} characters]`
    : value;
}

function sanitizeValue(key: string, value: unknown): unknown {
  if (isSensitiveKey(key)) return '[REDACTED]';
  if (typeof value === 'string') return truncateString(value);
  if (value instanceof Date) return value.toISOString();
  // Arrays are logged rather than summarized, so a secret in a generically-named
  // field inside an array element (e.g. `extraFields: [{ label, value }]`) would
  // otherwise land in the log verbatim. Keep primitive elements (ids, scopes,
  // tags) but summarize object/array elements as '[Object]' — the same way a
  // nested object is hidden below.
  if (Array.isArray(value)) return value.map(summarizeArrayItem);
  if (value && typeof value === 'object') return '[Object]';
  return value;
}

function summarizeArrayItem(item: unknown): unknown {
  if (typeof item === 'string') return truncateString(item);
  if (item instanceof Date) return item.toISOString();
  if (item && typeof item === 'object') return '[Object]';
  return item;
}

export function buildChanges(
  body: Record<string, unknown>,
  previousValues: Record<string, unknown> | null,
  memberNames: Record<string, string>,
): ChangesRecord | null {
  const changes: ChangesRecord = {};

  for (const [key, newValue] of Object.entries(body)) {
    if (FILE_PAYLOAD_KEYS.has(key)) continue;
    const previousRaw = previousValues?.[key];

    if (previousValues && String(previousRaw) === String(newValue)) continue;

    const displayLabel = MEMBER_REF_FIELDS[key];
    if (displayLabel) {
      const prevId = previousRaw ? String(previousRaw) : null;
      const newId = newValue ? String(newValue) : null;
      const prevName = prevId ? memberNames[prevId] : null;
      const newName = newId ? memberNames[newId] : null;
      changes[displayLabel] = {
        previous: prevName
          ? truncateString(`${prevName} (${prevId})`)
          : 'Unassigned',
        current: newName
          ? truncateString(`${newName} (${newId})`)
          : 'Unassigned',
      };
      continue;
    }

    const sanitizedNew = sanitizeValue(key, newValue);
    const sanitizedPrev = previousValues
      ? sanitizeValue(key, previousRaw)
      : null;
    changes[key] = { previous: sanitizedPrev, current: sanitizedNew };
  }

  return Object.keys(changes).length > 0 ? changes : null;
}

export function extractEntityId(
  request: AuthenticatedRequest,
  method: string,
  responseBody: unknown,
): string | null {
  const params = (request as any).params;
  const paramId = params?.id || params?.taskId || params?.submissionId;
  if (paramId) return paramId;

  if (method === 'POST' && responseBody && typeof responseBody === 'object') {
    const body = responseBody as Record<string, unknown>;
    if (typeof body.id === 'string') return body.id;
    if (body.data && typeof body.data === 'object') {
      const data = body.data as Record<string, unknown>;
      if (typeof data.id === 'string') return data.id;
    }
  }

  return null;
}
