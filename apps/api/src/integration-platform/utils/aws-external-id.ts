import { HttpException, HttpStatus } from '@nestjs/common';

/**
 * The External ID an AWS connection may be saved with.
 *
 * Every customer's trust policy names the same AWS principal, so the External
 * ID is the only thing tying a role to one org (confused deputy). It only holds
 * if a caller cannot pick it, so the server binds it to the caller's org:
 *
 * - New connection: the org's own id (also the default when omitted).
 * - Credential update: unchanged (omitted, or re-sent as the stored value, which
 *   the configure form round-trips) or moved to the org's own id.
 *
 * Stored values are left alone: earlier setup text let customers choose their
 * own External ID and their trust policies name that value.
 */
export function resolveAwsExternalId({
  organizationId,
  supplied,
  stored,
}: {
  organizationId: string;
  supplied: unknown;
  stored?: unknown;
}): string {
  const suppliedValue = typeof supplied === 'string' ? supplied.trim() : '';
  const storedValue = typeof stored === 'string' ? stored.trim() : '';

  if (!suppliedValue) return storedValue || organizationId;
  if (suppliedValue === organizationId) return organizationId;
  if (storedValue && suppliedValue === storedValue) return storedValue;

  throw new HttpException(
    `External ID must be your Comp AI organization ID (${organizationId}). Use it as the sts:ExternalId condition in the role's trust policy.`,
    HttpStatus.BAD_REQUEST,
  );
}
