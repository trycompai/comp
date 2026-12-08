/**
 * Upstash Vector filter DSL does not support bound parameters, so the
 * organizationId must be validated before interpolation. Organization IDs are
 * prefixed CUIDs (`org_` + lowercase alphanumeric), so anything containing
 * quotes, whitespace or filter operators is rejected outright.
 */
const ORGANIZATION_ID_PATTERN = /^org_[a-z0-9]{16,32}$/;

/**
 * Builds an Upstash Vector metadata filter scoping the query to one
 * organization. Throws on any value that is not a well-formed organization ID
 * so an attacker-controlled value can never alter the filter expression.
 */
export function organizationFilter(organizationId: string): string {
  if (!ORGANIZATION_ID_PATTERN.test(organizationId)) {
    throw new Error('Invalid organizationId for vector filter');
  }
  return `organizationId = "${organizationId}"`;
}

/** Source ids are prefixed CUIDs; anything else must never reach a filter string. */
const SOURCE_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * Builds a quoted, comma-separated id list for an Upstash `IN` / `NOT IN`
 * clause. Throws on any id that could alter the filter expression.
 */
export function quotedIdList(ids: Iterable<string>): string {
  return [...ids]
    .map((id) => {
      if (!SOURCE_ID_PATTERN.test(id)) {
        throw new Error('Invalid source id for vector filter');
      }
      return `"${id}"`;
    })
    .join(', ');
}
